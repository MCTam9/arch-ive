import { describe, expect, it } from "vitest";
import { worthShowing } from "@/lib/passage";

const BODY =
  "LANDSCAPE Water plays a vital role histori- cally in the Arabian garden and great subtlety was required. Water should re- circulate. Saltwater features should be considered for coastal areas.";

describe("worthShowing", () => {
  it("hides the excerpt when the search names the section itself", () => {
    // The case from the screenshot: "Water Features" opening Water Features.
    expect(worthShowing("[[Water]] plays a vital role", "water features", "Water Features", BODY)).toBe(false);
  });

  it("hides an excerpt that is just the opening of the text below", () => {
    const snippet = "LANDSCAPE Water plays a vital role historically in the [[Arabian]] garden and great subtlety";
    expect(worthShowing(snippet, "arabian", "Water Features", BODY)).toBe(false);
  });

  it("shows a passage from further in that the search actually hit", () => {
    expect(worthShowing("[[Saltwater]] features should be considered for coastal areas.", "saltwater coast", "Water Features", BODY)).toBe(true);
  });

  it("never shows an unmarked excerpt or one with no query", () => {
    expect(worthShowing("Saltwater features should be considered", "saltwater", "Water Features", BODY)).toBe(false);
    expect(worthShowing("[[Saltwater]] features", undefined, "Water Features", BODY)).toBe(false);
  });
});
