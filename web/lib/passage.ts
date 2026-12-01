import { lead, proseOnly } from "./clean-text";

/** Whether "Matches your search" says anything the page does not already.
 *
 *  Every item is one chunk, so the excerpt is always this item's own text,
 *  and two cases make it pure repetition: the search named the section itself
 *  (searching "water features" lands on Water Features -- the title already
 *  answers "why this result"), or the excerpt is the opening of the text that
 *  follows directly below it. It also needs a mark: the search can match the
 *  title alone, and an unhighlighted excerpt under "matches your search"
 *  would be a claim the page cannot back. */
export function worthShowing(snippet: string, q: string | undefined, title: string | null, mainText: string | null): boolean {
  if (!q || !snippet.includes("[[")) return false;
  const words = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const titleWords = new Set(words(title ?? ""));
  const qWords = words(q);
  if (qWords.length > 0 && qWords.every((w) => titleWords.has(w) || titleWords.has(w.replace(/s$/, "")))) return false;
  const opening = words(lead(mainText ?? "", 200)).slice(0, 12).join(" ");
  const excerpt = words(proseOnly(snippet.replace(/\[\[|\]\]/g, ""))).join(" ");
  return !(opening && excerpt.startsWith(opening));
}
