"use client";

// The one interactive piece of the item page. An architect citing guidance in
// a report wants the line they would type anyway -- document, section, page --
// and retyping it from three places on the screen is where the page number
// goes wrong.
//
// The state is spoken as well as shown: a button whose label silently changes
// tells a screen reader nothing, so the result also goes to a live region.
// Failure is a state of its own rather than a quiet no-op, because the
// clipboard API is refused outright on an insecure origin and by some
// embedded browsers, and "nothing happened" is indistinguishable from "it
// worked" until the paste comes up empty.

import { useEffect, useState } from "react";

type CopyState = "idle" | "copied" | "failed";

const LABEL: Record<CopyState, string> = {
  idle: "Copy reference",
  copied: "Copied",
  failed: "Copy failed",
};

export function CopyReference({ text }: { text: string }) {
  const [state, setState] = useState<CopyState>("idle");

  useEffect(() => {
    if (state === "idle") return;
    const t = setTimeout(() => setState("idle"), 2000);
    return () => clearTimeout(t);
  }, [state]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setState("copied");
    } catch {
      setState("failed");
    }
  }

  return (
    <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "var(--s-3)" }}>
      <button type="button" onClick={copy} className="btn btn-secondary btn-sm font-display">
        {LABEL[state]}
      </button>
      <span className="sr-only" aria-live="polite">
        {state === "idle" ? "" : LABEL[state]}
      </span>
      {/* The text itself, so the reader can see what they are about to paste
          and select it by hand when the clipboard refuses. */}
      <span className="font-mono text-muted" style={{ fontSize: "var(--fs-sm)", overflowWrap: "anywhere" }}>
        {text}
      </span>
    </div>
  );
}
