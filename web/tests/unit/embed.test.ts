// The web's query vector must live in the same space as the corpus vectors,
// or the vector leg ranks noise with total confidence. The corpus was embedded
// by tools/embed_chunks.py (sentence-transformers, fp32); the web runs the
// ONNX fp16 export through transformers.js. Those are different runtimes and
// different precisions, so "same model" is a claim to check, not assume.
//
// fixtures/bge_reference.json holds the Python side's vectors for three
// queries. Regenerate it from the repo root if the model ever changes:
//   .venv/bin/python -c "from tools.embed_chunks import _load_model; ..."
// (see the generated_by field in the file).
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { EMBED_DIM, embedQuery, toVectorLiteral } from "@/lib/embed";

const reference = JSON.parse(
  readFileSync(new URL("./fixtures/bge_reference.json", import.meta.url), "utf8"),
) as { texts: string[]; vectors: number[][] };

const dot = (a: number[], b: number[]) => a.reduce((s, x, i) => s + x * b[i], 0);

describe("query embedding", () => {
  test.each(reference.texts.map((t, i) => [t, i] as const))(
    "matches the Python model on %j",
    async (text, i) => {
      const vec = await embedQuery(text);
      expect(vec).toHaveLength(EMBED_DIM);
      // Measured at 1.0000 for fp16; q8 weights land near 0.997, so this
      // bound is what would catch someone swapping in the smaller file.
      expect(dot(vec, reference.vectors[i])).toBeGreaterThan(0.9995);
    },
    60_000,
  );

  test("is unit length, so cosine distance in pgvector means what it says", async () => {
    const vec = await embedQuery("ventilation rates");
    expect(Math.sqrt(dot(vec, vec))).toBeCloseTo(1, 5);
  });

  test("serialises to pgvector's text form", () => {
    expect(toVectorLiteral([0.5, -1, 2e-7])).toBe("[0.5,-1,2e-7]");
  });
});
