import { describe, expect, it } from "vitest";
import { trustworthyPath } from "@/lib/section-path";

const s = (code: string | null, title: string | null = null) => ({ code, title });

describe("trustworthyPath", () => {
  it("drops the links the numbering contradicts (the real Water Features path)", () => {
    // As stored: 13.3.7 under 13.3.0 Methodology under 01 APPENDIX.
    const path = [s("01", "APPENDIX"), s("13.3.0", "Methodology"), s("13.3.7", "Water Features")];
    expect(trustworthyPath(path)).toEqual([s("13.3.7", "Water Features")]);
  });

  it("keeps ancestors whose number is a prefix", () => {
    const path = [s("13", "Landscape"), s("13.3", "Planting"), s("13.3.7", "Water Features")];
    expect(trustworthyPath(path)).toEqual(path);
  });

  it("does not take 1.1 as the parent of 1.10", () => {
    expect(trustworthyPath([s("1.1"), s("1.10")])).toEqual([s("1.10")]);
  });

  it("keeps unnumbered headings, which have nothing to check against", () => {
    const path = [s(null, "Part A"), s("CC2.2", "Energy")];
    expect(trustworthyPath(path)).toEqual(path);
  });

  it("always keeps the leaf, and an empty path stays empty", () => {
    expect(trustworthyPath([s("13.3.0", "Methodology")])).toEqual([s("13.3.0", "Methodology")]);
    expect(trustworthyPath([])).toEqual([]);
  });
});
