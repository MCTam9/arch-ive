import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Next writes its own CLAUDE.md and AGENTS.md into web/ on every dev run.
  // The repo already has a CLAUDE.md at the root defining how this project is
  // built; a second, framework-generated one two directories down is noise at
  // best and contradicts it at worst.
  agentRules: false,

  // The search embeds its query in-process (lib/embed.ts). transformers.js
  // loads onnxruntime-node's native binding at runtime, which a bundler
  // cannot inline, so both stay external and are traced as files instead.
  serverExternalPackages: ["@huggingface/transformers", "onnxruntime-node"],

  // Listed by hand because file tracing cannot see them:
  //  - the model weights, read from disk by path. scripts/fetch_model.mjs
  //    puts them there during prebuild.
  //  - onnxruntime-node, which transformers.js loads through createRequire().
  //    Traced without this, the build succeeds and the deployed search
  //    silently degrades to keyword-only. Only the linux x64 binary: that is
  //    what a Vercel function runs on.
  outputFileTracingIncludes: {
    "/browse": [
      "./models/**/*",
      "./node_modules/onnxruntime-node/package.json",
      "./node_modules/onnxruntime-node/dist/**/*",
      "./node_modules/onnxruntime-node/bin/napi-v6/linux/x64/**/*",
      "./node_modules/onnxruntime-common/**/*",
    ],
  },
  // onnxruntime-node ships binaries for every platform (~290 MB). A Vercel
  // function runs on linux x64 only; tracing the rest would push the bundle
  // past the function size limit for nothing.
  outputFileTracingExcludes: {
    "/browse": [
      "./node_modules/onnxruntime-node/bin/napi-v6/darwin/**/*",
      "./node_modules/onnxruntime-node/bin/napi-v6/win32/**/*",
      "./node_modules/onnxruntime-node/bin/napi-v6/linux/arm64/**/*",
    ],
  },
};

export default nextConfig;
