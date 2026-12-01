// Fetch the query-embedding model into web/models/, pinned and verified.
//
// The web search embeds the query with the same model tools/embed_chunks.py
// used for the corpus, BAAI/bge-small-en-v1.5, through its ONNX export
// (Xenova/bge-small-en-v1.5). The fp16 weights, not fp32 or q8: measured
// against sentence-transformers on the Python side, fp16 gave cosine 1.0000
// on every test query at half the size of fp32 (64 MB vs 129 MB); q8 drifted
// to 0.997.
//
// Why fetched at build and not at request time: a Vercel function's
// filesystem is read-only outside /tmp, and a cold start that first pulls
// 64 MB from huggingface.co makes search depend on a third party being up.
// Fetched here, the files ride inside the function bundle
// (outputFileTracingIncludes in next.config.ts) and the runtime never goes
// to the network -- lib/embed.ts sets allowRemoteModels = false.
//
// Runs as prebuild, predev and pretest. Skips files already present with the
// right hash, so after the first run it costs one hash of 64 MB.
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, rename, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO = "Xenova/bge-small-en-v1.5";
// Pinned commit. Moving it means re-running the parity check against the
// Python model (web/tests/unit/embed.test.ts) before trusting the ranking.
const REVISION = "ea104dacec62c0de699686887e3f920caeb4f3e3";
// A list of records, not a { filename: hash } map: gitleaks' generic-api-key
// rule reads `"tokenizer.json": "<64 hex chars>"` as a token assignment and
// fails the secrets job. With the hash under its own `sha256` key, nothing
// named like a credential is assigned a high-entropy value.
const FILES = [
  { name: "config.json", sha256: "fa73f90bf92c8cace1fbcb709626306f2bdbc9ea3e5b5f94b440df9b6aa56350" },
  { name: "tokenizer.json", sha256: "d241a60d5e8f04cc1b2b3e9ef7a4921b27bf526d9f6050ab90f9267a1f9e5c66" },
  { name: "tokenizer_config.json", sha256: "9261e7d79b44c8195c1cada2b453e55b00aeb81e907a6664974b4d7776172ab3" },
  { name: "onnx/model_fp16.onnx", sha256: "4d76223b73a3fd708f009a93a830a6ed5e536b07c77d3c812ba7b35a4988d767" },
];

const webRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const modelDir = path.join(webRoot, "models", REPO);

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const h = createHash("sha256");
    createReadStream(file)
      .on("data", (d) => h.update(d))
      .on("error", reject)
      .on("end", () => resolve(h.digest("hex")));
  });
}

async function present(file, expected) {
  try {
    await stat(file);
  } catch {
    return false;
  }
  return (await sha256File(file)) === expected;
}

for (const { name, sha256: expected } of FILES) {
  const dest = path.join(modelDir, name);
  if (await present(dest, expected)) continue;

  const url = `https://huggingface.co/${REPO}/resolve/${REVISION}/${name}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`fetch_model: ${url} returned ${res.status}`);
  const body = Buffer.from(await res.arrayBuffer());
  const actual = createHash("sha256").update(body).digest("hex");
  if (actual !== expected) {
    throw new Error(`fetch_model: ${name} hashed ${actual}, expected ${expected}`);
  }
  await mkdir(path.dirname(dest), { recursive: true });
  // Write-then-rename, so an interrupted download never leaves a truncated
  // file under the real name.
  await writeFile(`${dest}.part`, body);
  await rename(`${dest}.part`, dest);
  console.log(`fetch_model: ${name} (${body.length} bytes)`);
}
