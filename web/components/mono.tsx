// Rule 1: every number, unit, code and cell value renders in the mono face —
// never the bitmap display face, and never plain body prose either, so a
// misread ('<95 l/p/day' vs '<95' with the unit lost in body text) can't
// happen. Route every data value through this.
export function Mono({
  children,
  className = "",
  style,
}: {
  children: React.ReactNode;
  className?: string;
  style?: React.CSSProperties;
}) {
  return (
    <span className={`font-mono ${className}`} style={style}>
      {children}
    </span>
  );
}

/** A citation reference: document slug + PDF page + printed page, all mono.
 *
 *  Spelled and sized like every other page reference in the app -- "p. 37"
 *  for the printed page, "PDF p. 12" for the index, at --fs-sm -- so the
 *  reference on a browse card, the page view and the item page's Source list
 *  reads the same as the item page's own page links and the copied citation.
 *  It was "pdf p12 · p37" at body size, beside "p. 37" at --fs-sm. */
export function CiteRef({
  documentSlug,
  pageIndex,
  printedPageLabel,
}: {
  documentSlug: string;
  pageIndex?: number | null;
  printedPageLabel?: string | null;
}) {
  return (
    <Mono className="text-muted" style={{ fontSize: "var(--fs-sm)" }}>
      {documentSlug}
      {pageIndex != null ? ` · PDF p. ${pageIndex}` : ""}
      {printedPageLabel ? ` · p. ${printedPageLabel}` : ""}
    </Mono>
  );
}
