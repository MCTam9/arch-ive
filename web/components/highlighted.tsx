/** ts_headline marks matches with [[…]]; render them as <mark> without ever
 *  putting corpus text through dangerouslySetInnerHTML.
 *
 *  Shared by the browse card and the item page's matched passage: the reader
 *  clicks a highlighted snippet and lands on the same words highlighted the
 *  same way, so the two must not drift. */
export function Highlighted({ text }: { text: string }) {
  return (
    <>
      {text.split(/\[\[|\]\]/).map((part, i) =>
        i % 2 === 1 ? (
          <mark key={i} style={{ background: "var(--accent-surface)", color: "var(--text)" }}>
            {part}
          </mark>
        ) : (
          <span key={i}>{part}</span>
        ),
      )}
    </>
  );
}
