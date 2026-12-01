// Readable text from PDF extraction.
//
// guidance.body_md and knowledge_item.statement are what the PDF text layer
// gave us: line-break hyphens left in ("histori- cally"), bullets inlined as
// "•", and every running header, section label and figure caption on the page
// mashed into the sentence it happened to sit next to. Re-extracting would fix
// it at the source but means re-running the pipeline over every document, so
// the page cleans it on the way out instead. Everything here is display-only:
// it never changes what is stored, and it never drops a word, because a
// cleaner that silently loses a clause from a regulation is worse than an ugly
// one.

export type TextBlock =
  | { kind: "paragraph"; text: string }
  | { kind: "list"; items: string[] }
  | { kind: "label"; text: string }; // an ALL-CAPS run (running header, section label, figure label/code list) lifted out of the prose

// A hyphen at the end of a lowercase fragment, then whitespace (the line
// break the PDF flattened), then a lowercase continuation. Requiring the
// whitespace is what keeps "multi-story" and "Micro-climate" intact; requiring
// lowercase on both sides keeps codes ("WF- 02") and numbers out. The one
// lowercase case that is not a line break is a suspended hyphen ("low- and
// high-rise", "pre- or post-"), so the conjunctions that follow one are excluded.
const LINE_BREAK_HYPHEN =
  /(\p{Ll})-(?:[ \t]+|[ \t]*\r?\n[ \t]*)(?!(?:and|or|to|nor|but|und)\b)(?=\p{Ll})/gu;

/** Join line-break hyphenation: "histori- cally" -> "historically". Must NOT join real hyphenated compounds
 *  or ranges: "multi-story", "Micro-climate", "WF-02", "13.3.7.1", "low- and high-rise" (suspended hyphen before "and"/"or"/"to" stays). */
export function dehyphenate(s: string): string {
  return s.replace(LINE_BREAK_HYPHEN, "$1");
}

// Glyphs that are only ever bullets. "–" and "-" are bullets only in some
// positions (see isDashBullet) because they are also prose punctuation.
const BULLET_GLYPHS = "•▪◦●■▸►";
const BULLET_GLYPH = new RegExp(`^[${BULLET_GLYPHS}]$`, "u");
const DASH = /^[–-]$/u;

type Token = { text: string; paraBreak: boolean; lineStart: boolean };

/** Split into whitespace tokens, remembering where lines and paragraphs began.
 *
 *  A blank line is always a paragraph break. A single newline is one only when
 *  the line before it ended a sentence: PDF text wraps mid-sentence far more
 *  often than it breaks between paragraphs, so treating every newline as a
 *  break would chop sentences in half. */
function tokenize(text: string): Token[] {
  // Glued bullets ("•Psychological") would otherwise be one token and read as
  // prose; giving the glyph its own token is what lets the list be found.
  const spaced = text.replace(new RegExp(`([${BULLET_GLYPHS}])`, "gu"), " $1 ");
  const tokens: Token[] = [];
  const paragraphs = spaced.split(/\r?\n[ \t]*\r?\n\s*/);
  for (const para of paragraphs) {
    const lines = para.split(/\r?\n/);
    let first = true;
    for (let li = 0; li < lines.length; li++) {
      const words = lines[li].split(/\s+/).filter(Boolean);
      const prev = tokens[tokens.length - 1];
      const sentenceEndedLine = li > 0 && prev !== undefined && /[.!?:]["'”’)]?$/u.test(prev.text);
      words.forEach((w, wi) => {
        tokens.push({
          text: w,
          paraBreak: first || (wi === 0 && sentenceEndedLine),
          lineStart: wi === 0,
        });
        first = false;
      });
    }
  }
  if (tokens.length) tokens[0].paraBreak = false;
  return tokens;
}

// ---- Label detection -------------------------------------------------------
//
// The rule: a label is a maximal run of label-eligible tokens that contains at
// least two "counting" tokens, at least one of which is "strong".
//   eligible  = caps word | dotted number | plain number | connector (+ & / | –)
//   caps word = no lowercase, at least two letters, starts with a capital,
//               may carry digits and - / & ' inside (FEATURES, WF-02, CO2) and
//               a trailing colon (NOTE:). Not "A" or "I": those start sentences.
//   counting  = caps word | dotted number (13.3.7.1). Plain numbers ride along
//               but do not count, so "LEED 4" or "BREEAM 2018" in a sentence
//               stays prose.
//   strong    = caps word of 3+ letters, a code with a digit (WF-02), or a
//               dotted number — so a pair of short acronyms ("UK EU") is not one.
// A run may not start with a plain number or connector, and trailing
// connectors are given back to the prose.
//
// Tokens carrying sentence punctuation (. , ; ! ?) or brackets are never
// eligible: headers and captions don't carry them, while an acronym in prose
// very often does ("…in the UK."), so this is the cheapest way to keep
// "BREEAM", "LEED", "HVAC", "U-value" in their sentences.
//
// Separately, a single caps word of 4+ letters at the very start of the text,
// followed by a capitalised word, is a running header ("LANDSCAPE Water plays
// …"). Elsewhere a lone caps word is far more likely an acronym, so it stays.
//
// A run is split before FIGURE/TABLE/… so a section label and the figure
// caption that follows it come out as two labels, not one wall of capitals.

const CAPS_WORD = /^\p{Lu}[\p{Lu}\d'’/&-]*:?$/u;
const DOTTED = /^\d+(?:\.\d+)+$/;
const INT = /^\d+\p{Lu}?$/u;
const CONNECTOR = /^[+&/|–]$/u;
const CAPTION_START = /^(?:FIGURE|FIG|TABLE|DIAGRAM|PLATE|IMAGE|MAP|CHART):?$/;

const letters = (t: string) => (t.match(/\p{L}/gu) ?? []).length;
const isCapsWord = (t: string) => CAPS_WORD.test(t) && letters(t) >= 2;
const isCounting = (t: string) => isCapsWord(t) || DOTTED.test(t);
const isEligible = (t: string) => isCounting(t) || INT.test(t) || CONNECTOR.test(t);
const isStrong = (t: string) =>
  DOTTED.test(t) || (isCapsWord(t) && (letters(t) >= 3 || /\d/.test(t)));

/** The run of label tokens starting at i, as [start, end) ranges (one per
 *  label after caption splitting), and the index after the whole run. Returns
 *  null when tokens[i] does not start a label. `runEnd` is still meaningful
 *  then: a failed run is skipped as a unit, so its tail can't be re-tried as a
 *  shorter run and turn "UK HVAC SYSTEMS" into prose + a label. */
function scanLabel(
  tokens: Token[],
  i: number,
): { labels: [number, number][] | null; runEnd: number } {
  const t = tokens[i].text;
  if (!isCapsWord(t) && !DOTTED.test(t)) return { labels: null, runEnd: i + 1 };

  let end = i;
  // A paragraph break ends a run: two headers on separate paragraphs are two labels.
  while (end < tokens.length && isEligible(tokens[end].text) && (end === i || !tokens[end].paraBreak)) end++;
  while (end > i && CONNECTOR.test(tokens[end - 1].text)) end--;

  const run = tokens.slice(i, end).map((x) => x.text);
  const counting = run.filter(isCounting).length;
  if (counting >= 2 && run.some(isStrong)) {
    const labels: [number, number][] = [];
    let start = i;
    for (let k = i + 1; k < end; k++) {
      if (CAPTION_START.test(tokens[k].text)) {
        labels.push([start, k]);
        start = k;
      }
    }
    labels.push([start, end]);
    return { labels, runEnd: end };
  }

  // The lone running header at the very start of the text.
  if (i === 0 && run.length === 1 && letters(t) >= 4 && /^\p{Lu}\p{Ll}/u.test(tokens[1]?.text ?? "")) {
    return { labels: [[0, 1]], runEnd: 1 };
  }
  return { labels: null, runEnd: end };
}

// ---- Lists -----------------------------------------------------------------

/** "–"/"-" alone is a bullet at the start of a line, right after a colon, or
 *  once a list has started. Mid-sentence it is a dash ("walls – especially
 *  east-facing – need…") and must stay in the prose. */
function isDashBullet(tokens: Token[], i: number, inList: boolean): boolean {
  if (!DASH.test(tokens[i].text)) return false;
  if (inList || tokens[i].lineStart) return true;
  const prev = tokens[i - 1];
  return prev !== undefined && prev.text.endsWith(":");
}

/** Where the prose after a list starts, inside what was collected as its last
 *  item. PDF text has no end-of-list marker, so "• Masking urban noise Water
 *  features should serve…" collects the following paragraph into the item.
 *  Either a sentence end with more text after it, or a capitalised word not
 *  following a comma/colon whose remainder reads as a sentence (4+ words,
 *  ending in a full stop). The remainder test is what stops a proper noun
 *  ("…in the Arabian garden") from splitting an item. */
function lastItemSplit(item: string[]): number {
  for (let j = 1; j < item.length; j++) {
    if (/[.!?]["'”’)]?$/u.test(item[j - 1])) return j;
    const titled = /^\p{Lu}\p{Ll}/u.test(item[j]);
    if (titled && !/[,;:(]$/.test(item[j - 1])) {
      const rest = item.slice(j);
      if (rest.length >= 4 && rest.some((w) => /[.!?]["'”’)]?$/u.test(w))) return j;
    }
  }
  return item.length;
}

/** Whole text -> ordered blocks. Bullets ("•", "▪", "–" used as bullets) become a list block; the sentence introducing the list
 *  stays in the preceding paragraph. ALL-CAPS runs of 2+ words (or 1 word of 4+ letters at the very start, like "LANDSCAPE"),
 *  including any figure numbers / short codes (WF-02, 13.3.7.1) embedded in them, become label blocks. Paragraphs are split
 *  sensibly (on existing blank lines/newlines if present; otherwise keep prose together, but do split around labels/lists).
 *  Never drop text: every non-whitespace token of the input (after dehyphenation) must appear in exactly one block, in order.
 *  The one exception is the bullet glyphs themselves, which become list structure. */
export function toBlocks(raw: string): TextBlock[] {
  const tokens = tokenize(dehyphenate(raw ?? ""));
  const blocks: TextBlock[] = [];
  let para: string[] = [];
  let items: string[][] | null = null;

  const flushPara = () => {
    if (para.length) blocks.push({ kind: "paragraph", text: para.join(" ") });
    para = [];
  };
  const flushList = () => {
    if (!items) return;
    const kept = items.filter((it) => it.length);
    items = null;
    if (!kept.length) return;
    const last = kept[kept.length - 1];
    const cut = lastItemSplit(last);
    const spill = last.splice(cut);
    blocks.push({ kind: "list", items: kept.filter((it) => it.length).map((it) => it.join(" ")) });
    para = spill;
  };

  for (let i = 0; i < tokens.length; ) {
    const tok = tokens[i];
    if (tok.paraBreak) {
      flushList();
      flushPara();
    }

    const { labels, runEnd } = scanLabel(tokens, i);
    if (labels) {
      flushList();
      flushPara();
      for (const [s, e] of labels) {
        blocks.push({ kind: "label", text: tokens.slice(s, e).map((x) => x.text).join(" ") });
      }
      i = runEnd;
      continue;
    }

    if (BULLET_GLYPH.test(tok.text) || isDashBullet(tokens, i, items !== null)) {
      if (!items) {
        flushPara();
        items = [];
      }
      items.push([]);
      i++;
      continue;
    }

    // Not a label: the whole (failed) run goes to the prose as one piece.
    // (scanLabel stops a run at a paragraph break, so none can hide inside it.)
    for (let k = i; k < runEnd; k++) {
      if (items) items[items.length - 1].push(tokens[k].text);
      else para.push(tokens[k].text);
    }
    i = runEnd;
  }
  flushList();
  flushPara();
  return blocks;
}

// A sentence ends at . ! ? (optionally closed by a quote or bracket) when the
// next word starts with a capital or a digit. Requiring the capital is what
// keeps "e.g. a" and "approx. half" from counting.
const SENTENCE_END = /[.!?]["'”’)]?(?=\s+["'“‘(]?[\p{Lu}\d])/gu;

/** Prose only (labels removed, dehyphenated, lists inlined), cut at a sentence boundary at or before maxChars;
 *  if the first sentence alone exceeds maxChars, cut at a word boundary and append "…". Never cut mid-word. */
export function lead(raw: string, maxChars = 280): string {
  const parts: string[] = [];
  for (const b of toBlocks(raw)) {
    if (b.kind === "paragraph") parts.push(b.text);
    else if (b.kind === "list") {
      // Items rarely carry their own punctuation; "; " keeps them distinct
      // when read as one sentence after the "such as:" that introduced them.
      const joined = b.items.join("; ");
      parts.push(/[.!?]$/.test(joined) ? joined : `${joined}.`);
    }
  }
  const text = parts.join(" ").replace(/\s+/g, " ").trim();
  if (text.length <= maxChars) return text;

  let best = 0;
  for (const m of text.matchAll(SENTENCE_END)) {
    const end = m.index + m[0].length;
    if (end > maxChars) break;
    best = end;
  }
  if (best > 0) return text.slice(0, best);

  // One sentence longer than the budget. Leave room for the ellipsis, back off
  // to the last space, and drop punctuation that would dangle before "…".
  const window = text.slice(0, maxChars);
  let cut = window.lastIndexOf(" ");
  if (cut <= 0) {
    // A single word longer than the budget: showing it whole beats cutting it.
    cut = text.indexOf(" ");
    if (cut < 0) return text;
  }
  return `${text.slice(0, cut).replace(/[\s,;:–-]+$/u, "")}…`;
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A doc_node title fit for a breadcrumb, or null when nothing is left.
 *
 *  The extractor took titles straight from the heading line, so many carry
 *  their own number again and the tab the PDF put after it
 *  ("3.8.6. \tOpen Data" under code "3.8.6"). The breadcrumb shows the code
 *  next to the title, so that copy is stripped -- but only a whole-code
 *  prefix: "1.10 Roofs" under code "1.1" is a different number, not a copy.
 *  A title that was nothing but its code ("CC2.2") comes back null, and the
 *  caller shows the code alone. */
export function cleanSectionTitle(code: string | null, title: string | null): string | null {
  if (!title) return null;
  let t = dehyphenate(title).replace(/\s+/g, " ").trim();
  const c = code?.trim();
  if (c) t = t.replace(new RegExp(`^${escapeRegExp(c)}[.:)]?(?:\\s+|$)`), "").trim();
  return t || null;
}

/** A label that is a figure or table caption ("FIGURE 13.3.7.1 WATER FEATURE
 *  OBJECTIVES WF-02 …") rather than a running header. In the body text a
 *  caption points at a drawing the reader cannot see there, and its trailing
 *  code list (WF-01 … WF-07) is the drawing's legend, meaningless without it.
 *  The page lifts captions out of the prose and lists them with the figures. */
export function isCaptionLabel(label: string): boolean {
  return CAPTION_START.test(label.trim().split(/\s+/)[0] ?? "");
}

/** A caption fit to read: the legend codes after the title dropped, and the
 *  shouting turned down ("Figure 13.3.7.1 Water feature objectives"). The
 *  number keeps its case and digits; only words are lowered. */
export function captionTitle(label: string): string {
  const kept: string[] = [];
  for (const tok of label.trim().split(/\s+/)) {
    // A legend code: letters, a hyphen, digits. Everything from the first one
    // on is the drawing's key, not its title.
    if (kept.length > 1 && /^[A-Z]{1,5}-?\d+[A-Z]?$/.test(tok)) break;
    kept.push(tok);
  }
  return kept
    .map((t, i) => (/\d/.test(t) ? t : i === 0 ? t[0] + t.slice(1).toLowerCase() : t.toLowerCase()))
    .join(" ");
}

/** Prose only, labels removed, in one line -- for an excerpt that must not
 *  read a running header ("LANDSCAPE") as the first word of a sentence. */
export function proseOnly(raw: string): string {
  return toBlocks(raw)
    .flatMap((b) => (b.kind === "paragraph" ? [b.text] : b.kind === "list" ? [b.items.join("; ")] : []))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

/** The first sentence, or the whole text when there is no sentence break. A
 *  figure description opens with what the picture is ("Photograph of a
 *  narrow water rill…"); the rest is detail for whoever wants it. */
export function firstSentence(text: string): { first: string; rest: string } {
  const t = text.replace(/\s+/g, " ").trim();
  for (const m of t.matchAll(SENTENCE_END)) {
    const end = m.index + m[0].length;
    return { first: t.slice(0, end), rest: t.slice(end).trim() };
  }
  return { first: t, rest: "" };
}
