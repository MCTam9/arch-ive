import { describe, expect, it } from "vitest";
import {
  captionTitle,
  cleanSectionTitle,
  dehyphenate,
  firstSentence,
  isCaptionLabel,
  lead,
  proseOnly,
  toBlocks,
  type TextBlock,
} from "@/lib/clean-text";

// Verbatim start of a real guidance item: every artifact the module exists for
// in one paragraph.
const WATER =
  "LANDSCAPE Water plays a vital role histori- cally in the Arabian garden and great subtlety was required to create sophisticated composi- tions due to the scarcity of this precious liquid. Any wasteful use of water should be avoided. Water features are allowed in all landscape projects, provid- ing a design review is conducted to ensure that the features are carefully considered and water conservation is maximized. Water features integrated into the landscape area can bring multiple benefits, such as: • Psychological cooling effects • Micro-climate temperature reduction, particularly with wind interaction • Funneling of water to vege- tated areas • Masking urban noise PLANTING + WATER USAGE WATER FEATURES FIGURE 13.3.7.1 WATER FEATURE OBJECTIVES WF-02 WF-05 WF-07 WF-03 WF-06 WF-01 WF-04 Water features should serve multiple purposes, such as runnels that cool adjacent walkway zones as well as direct water to planted areas. Water should re- circulate. The amount of water used should be the minimum required to still be effective.";

// Bullet glyphs (and dashes used as bullets) become list structure rather than
// text, so the invariant is checked on everything else.
const isBulletOnly = (t: string) => /^[•▪◦●■▸►–-]+$/u.test(t);
const words = (s: string) =>
  s.replace(/[•▪◦●■▸►]/gu, " ").split(/\s+/).filter((t) => t && !isBulletOnly(t));

function blockWords(blocks: TextBlock[]): string[] {
  return blocks.flatMap((b) => (b.kind === "list" ? b.items.flatMap(words) : words(b.text)));
}

/** The "never drop text" contract: same tokens, same order, none twice. */
function expectNoTokenDropped(raw: string) {
  expect(blockWords(toBlocks(raw))).toEqual(words(dehyphenate(raw)));
}

const labels = (blocks: TextBlock[]) =>
  blocks.filter((b) => b.kind === "label").map((b) => (b as { text: string }).text);
const prose = (blocks: TextBlock[]) =>
  blocks
    .filter((b) => b.kind === "paragraph")
    .map((b) => (b as { text: string }).text)
    .join(" ");

describe("dehyphenate", () => {
  it("joins line-break hyphens", () => {
    expect(dehyphenate("histori- cally")).toBe("historically");
    expect(dehyphenate("re- circulate")).toBe("recirculate");
    expect(dehyphenate("vege-\ntated")).toBe("vegetated");
  });

  it("leaves real compounds, codes and numbers alone", () => {
    const s = "multi-story Micro-climate WF-02 13.3.7.1 U-value 5-10 m";
    expect(dehyphenate(s)).toBe(s);
  });

  it("keeps a suspended hyphen before a conjunction", () => {
    expect(dehyphenate("low- and high-rise")).toBe("low- and high-rise");
    expect(dehyphenate("pre- or post-occupancy")).toBe("pre- or post-occupancy");
    expect(dehyphenate("ground- to roof-level")).toBe("ground- to roof-level");
  });

  it("does not join a code split across a space", () => {
    // Uppercase on the left: not a wrapped lowercase word.
    expect(dehyphenate("WF- 02")).toBe("WF- 02");
  });
});

describe("toBlocks on the water-features item", () => {
  const blocks = toBlocks(WATER);

  it("lifts the running header to a label", () => {
    expect(blocks[0]).toEqual({ kind: "label", text: "LANDSCAPE" });
  });

  it("keeps the list's introduction in the paragraph before it", () => {
    expect(blocks[1].kind).toBe("paragraph");
    expect((blocks[1] as { text: string }).text).toMatch(/such as:$/);
    expect(blocks[2]).toEqual({
      kind: "list",
      items: [
        "Psychological cooling effects",
        "Micro-climate temperature reduction, particularly with wind interaction",
        "Funneling of water to vegetated areas",
        "Masking urban noise",
      ],
    });
  });

  it("separates the section label from the figure caption and its codes", () => {
    expect(labels(blocks)).toEqual([
      "LANDSCAPE",
      "PLANTING + WATER USAGE WATER FEATURES",
      "FIGURE 13.3.7.1 WATER FEATURE OBJECTIVES WF-02 WF-05 WF-07 WF-03 WF-06 WF-01 WF-04",
    ]);
  });

  it("ends on the prose after the figure", () => {
    const last = blocks[blocks.length - 1];
    expect(last.kind).toBe("paragraph");
    expect((last as { text: string }).text).toMatch(/^Water features should serve/);
  });

  it("joins the hyphenation and keeps no capitals in the prose", () => {
    const p = prose(blocks);
    for (const w of ["historically", "compositions", "providing", "recirculate"]) {
      expect(p).toContain(w);
    }
    expect(p).not.toMatch(/\b[A-Z]{2,}\b/);
    expect(p).not.toContain("•");
  });

  it("drops no token", () => {
    expectNoTokenDropped(WATER);
  });
});

describe("toBlocks label heuristic", () => {
  it("leaves acronyms in prose", () => {
    const raw =
      "Projects in the UK should target BREEAM Excellent or LEED Gold. HVAC plant must be sized to the U-value of the envelope, and CO2 sensors fitted.";
    expect(toBlocks(raw)).toEqual([{ kind: "paragraph", text: raw }]);
  });

  it("leaves an acronym with punctuation in prose even beside a capital word", () => {
    const raw = "Follow the guidance used in the UK. HVAC sizing follows CIBSE.";
    expect(labels(toBlocks(raw))).toEqual([]);
  });

  it("leaves a standard plus a year in prose", () => {
    const raw = "Comply with BREEAM 2018 throughout.";
    expect(labels(toBlocks(raw))).toEqual([]);
  });

  it("does not treat a pair of short acronyms as a header", () => {
    expect(labels(toBlocks("Applies across UK EU markets."))).toEqual([]);
  });

  it("finds a header in the middle of prose", () => {
    const blocks = toBlocks("Shade the facade. SOLAR CONTROL External louvres are preferred.");
    expect(blocks).toEqual([
      { kind: "paragraph", text: "Shade the facade." },
      { kind: "label", text: "SOLAR CONTROL" },
      { kind: "paragraph", text: "External louvres are preferred." },
    ]);
  });

  it("does not take a leading acronym followed by lowercase as a header", () => {
    expect(labels(toBlocks("BREEAM requires a pre-assessment."))).toEqual([]);
  });
});

describe("toBlocks lists and paragraphs", () => {
  it("spills the prose that follows a list's last item back into a paragraph", () => {
    const raw =
      "Benefits include: • Shade • Lower cooling loads Shading devices should be integrated with the facade design.";
    expect(toBlocks(raw)).toEqual([
      { kind: "paragraph", text: "Benefits include:" },
      { kind: "list", items: ["Shade", "Lower cooling loads"] },
      { kind: "paragraph", text: "Shading devices should be integrated with the facade design." },
    ]);
  });

  it("does not split an item at a proper noun", () => {
    const raw = "Examples: • Courtyards in the Arabian garden • Shaded walkways";
    expect(toBlocks(raw)[1]).toEqual({
      kind: "list",
      items: ["Courtyards in the Arabian garden", "Shaded walkways"],
    });
  });

  it("treats a dash as a bullet only after a colon or at a line start", () => {
    const raw = "Walls – especially east-facing ones – need shading.";
    expect(toBlocks(raw)).toEqual([{ kind: "paragraph", text: raw }]);

    const listed = toBlocks("Provide:\n– shade\n– water");
    expect(listed).toEqual([
      { kind: "paragraph", text: "Provide:" },
      { kind: "list", items: ["shade", "water"] },
    ]);
  });

  it("splits on blank lines and sentence-ending newlines, not on wrapped lines", () => {
    const raw = "First paragraph wraps\nacross a line.\nSecond starts here.\n\nThird.";
    expect(toBlocks(raw)).toEqual([
      { kind: "paragraph", text: "First paragraph wraps across a line." },
      { kind: "paragraph", text: "Second starts here." },
      { kind: "paragraph", text: "Third." },
    ]);
  });

  it("drops no token on assorted shapes", () => {
    for (const raw of [
      "Provide:\n– shade\n– water",
      "•Glued bullet ▪ another • last one Then prose follows here.",
      "A UK HVAC SYSTEMS note: 13.3 FIGURE 2 PLAN + SECTION & DETAIL",
      "WF-02 WF-05\n\nTABLE 4.1 LIMITS 12 Values apply.",
    ]) {
      expectNoTokenDropped(raw);
    }
  });

  it("returns nothing for empty or whitespace input", () => {
    expect(toBlocks("")).toEqual([]);
    expect(toBlocks("  \n\t \n ")).toEqual([]);
  });
});

describe("lead", () => {
  it("returns short prose whole, without labels", () => {
    expect(lead("SOLAR CONTROL Use louvres.")).toBe("Use louvres.");
  });

  it("cuts at a sentence boundary within the budget", () => {
    const out = lead(WATER, 230);
    expect(out).toBe(
      "Water plays a vital role historically in the Arabian garden and great subtlety was required to create sophisticated compositions due to the scarcity of this precious liquid. Any wasteful use of water should be avoided.",
    );
    expect(out.length).toBeLessThanOrEqual(230);
  });

  it("contains no label text and inlines the list", () => {
    const out = lead(WATER, 5000);
    expect(out).not.toMatch(/LANDSCAPE|FIGURE|WF-0|PLANTING/);
    expect(out).toContain(
      "such as: Psychological cooling effects; Micro-climate temperature reduction, particularly with wind interaction; Funneling of water to vegetated areas; Masking urban noise.",
    );
  });

  it("cuts an over-long first sentence at a word boundary, never mid-word", () => {
    const sentence =
      "Water features integrated into the landscape area can bring multiple benefits to occupants and neighbours alike.";
    const source = words(sentence);
    for (let max = 10; max < sentence.length; max += 7) {
      const out = lead(sentence, max);
      expect(out.endsWith("…")).toBe(true);
      expect(out.length).toBeLessThanOrEqual(max);
      const kept = out.slice(0, -1).split(" ");
      // Every word kept is a whole source word (bar punctuation trimmed off the last).
      kept.forEach((w, k) => {
        if (k < kept.length - 1) expect(w).toBe(source[k]);
        else expect(source[k].startsWith(w) && /^[,;:]?$/.test(source[k].slice(w.length))).toBe(true);
      });
    }
  });

  it("does not treat an abbreviation as a sentence end", () => {
    const out = lead("Use local stone, e.g. limestone, for all walls. Then render.", 50);
    expect(out).toBe("Use local stone, e.g. limestone, for all walls.");
  });

  it("returns empty for empty, whitespace or label-only input", () => {
    expect(lead("")).toBe("");
    expect(lead("   \n ")).toBe("");
    expect(lead("WATER FEATURES FIGURE 13.3.7.1")).toBe("");
  });
});

// Real doc_node rows: the title repeats its code, often with the PDF's tab.
describe("cleanSectionTitle", () => {
  it("strips a leading copy of the code and the whitespace after it", () => {
    expect(cleanSectionTitle("2.7.4", "2.7.4. \tProcess")).toBe("Process");
    expect(cleanSectionTitle("3.2.4.2", "3.2.4.2.\t EXECUTION")).toBe("EXECUTION");
    expect(cleanSectionTitle("3.8.6", "3.8.6 Open Data")).toBe("Open Data");
  });

  it("leaves a title alone when it does not repeat the code", () => {
    expect(cleanSectionTitle("6.3.4", "Roof Terraces")).toBe("Roof Terraces");
    expect(cleanSectionTitle(null, "2. Requirements and Considerations")).toBe(
      "2. Requirements and Considerations",
    );
  });

  it("only strips the whole code, not a longer number that starts with it", () => {
    expect(cleanSectionTitle("1.1", "1.10 Roofs")).toBe("1.10 Roofs");
    expect(cleanSectionTitle("CC2", "CC2.2 Transit")).toBe("CC2.2 Transit");
  });

  it("collapses whitespace and joins line-break hyphens", () => {
    expect(cleanSectionTitle(null, "Figure 1.1:\t The 5 Capitals  Model")).toBe(
      "Figure 1.1: The 5 Capitals Model",
    );
    expect(cleanSectionTitle("4.2", "4.2 Land- scape   Strategy")).toBe("Landscape Strategy");
  });

  it("returns null when nothing but the code (or nothing at all) is left", () => {
    expect(cleanSectionTitle("CC2.2", "CC2.2")).toBeNull();
    expect(cleanSectionTitle("5", "5.")).toBeNull();
    expect(cleanSectionTitle("5", null)).toBeNull();
    expect(cleanSectionTitle(null, "  \t ")).toBeNull();
  });

  it("treats the code as literal text, not a pattern", () => {
    // "." in a regex would match any character and strip "1x2".
    expect(cleanSectionTitle("1.2", "1x2 Courtyards")).toBe("1x2 Courtyards");
  });
});

describe("captions", () => {
  const CAPTION = "FIGURE 13.3.7.1 WATER FEATURE OBJECTIVES WF-02 WF-05 WF-07 WF-03 WF-06 WF-01 WF-04";

  it("tells a caption from a running header", () => {
    expect(isCaptionLabel(CAPTION)).toBe(true);
    expect(isCaptionLabel("TABLE 3.4 SOLUTION MATRIX")).toBe(true);
    expect(isCaptionLabel("PLANTING + WATER USAGE WATER FEATURES")).toBe(false);
  });

  it("drops the legend codes and turns the shouting down", () => {
    expect(captionTitle(CAPTION)).toBe("Figure 13.3.7.1 water feature objectives");
  });

  it("the real example yields exactly one caption", () => {
    const labels = toBlocks(WATER).flatMap((b) => (b.kind === "label" ? [b.text] : []));
    expect(labels.filter(isCaptionLabel)).toHaveLength(1);
  });
});

describe("proseOnly", () => {
  it("drops labels so a header never opens a sentence", () => {
    const p = proseOnly(WATER);
    expect(p.startsWith("Water plays a vital role historically")).toBe(true);
    expect(p).not.toMatch(/LANDSCAPE|FIGURE|WF-0/);
  });
});

describe("firstSentence", () => {
  it("splits at the first sentence end", () => {
    expect(firstSentence("Photograph of a rill. It runs downhill.")).toEqual({
      first: "Photograph of a rill.",
      rest: "It runs downhill.",
    });
  });

  it("does not split at an abbreviation", () => {
    expect(firstSentence("A fountain, e.g. a tiered one, in a plaza.").rest).toBe("");
  });

  it("returns the whole text when there is no break", () => {
    expect(firstSentence("  A rill  ")).toEqual({ first: "A rill", rest: "" });
  });
});
