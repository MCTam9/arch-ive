// Query embedding for the web search's vector leg.
//
// The corpus was embedded by tools/embed_chunks.py with BAAI/bge-small-en-v1.5
// through sentence-transformers. A query vector is only comparable to those if
// it comes from the same model with the same pooling, so this runs the ONNX
// export of that model in-process: CLS pooling, L2-normalised, no query
// instruction prefix -- exactly what tools/search.py's _embed_query does.
// web/tests/unit/embed.test.ts pins the parity.
//
// Nothing leaves the function. The weights are fetched at build time by
// scripts/fetch_model.mjs and bundled; remote loading is switched off here so
// a missing file fails loudly instead of quietly downloading at request time.
import path from "node:path";
import type { FeatureExtractionPipeline } from "@huggingface/transformers";

export const EMBED_MODEL = "Xenova/bge-small-en-v1.5";
export const EMBED_DIM = 384;

let _pipeline: Promise<FeatureExtractionPipeline> | null = null;

function loadPipeline(): Promise<FeatureExtractionPipeline> {
  if (!_pipeline) {
    _pipeline = (async () => {
      const { env, pipeline } = await import("@huggingface/transformers");
      env.localModelPath = path.join(process.cwd(), "models");
      env.allowRemoteModels = false;
      env.useFSCache = false;
      return (await pipeline("feature-extraction", EMBED_MODEL, {
        dtype: "fp16",
      })) as FeatureExtractionPipeline;
    })();
    // A failed load is not cached: the next search tries again rather than
    // being stuck lexical-only for the life of the instance.
    _pipeline.catch(() => {
      _pipeline = null;
    });
  }
  return _pipeline;
}

/** The query as a 384-d unit vector. Throws if the model cannot load. */
export async function embedQuery(text: string): Promise<number[]> {
  const extract = await loadPipeline();
  const out = await extract(text, { pooling: "cls", normalize: true });
  const vec = Array.from(out.data as Float32Array);
  if (vec.length !== EMBED_DIM) {
    throw new Error(`embedQuery: expected ${EMBED_DIM} dimensions, got ${vec.length}`);
  }
  return vec;
}

/** pgvector's text form, for a `$n::vector` parameter. */
export function toVectorLiteral(vec: number[]): string {
  return `[${vec.join(",")}]`;
}
