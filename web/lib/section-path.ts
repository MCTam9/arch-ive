// Which ancestors of an item's section can be shown as its location.
//
// doc_node.parent_id is the extractor's guess, and for numbered documents it
// is often wrong in a way the numbers themselves expose: "13.3.7 Water
// Features" hangs under "13.3.0 Methodology", which hangs under "01 APPENDIX"
// -- a chapter that starts 130 pages AFTER its supposed child. 60 of the 580
// parent links between numbered sections disagree with the numbering.
//
// So a breadcrumb trusts the numbers over the links: an ancestor whose code
// is not a numeric prefix of the section below it is dropped, and so is an
// "x.y.0" node. Those are the introduction pages of section x.y ("13.3.0
// Methodology"), not a container: showing one as the parent tells the reader
// that Water Features is part of a methodology chapter. Unnumbered nodes
// (headings with no code) are kept -- there is nothing to check them against.

export type Section = { code: string | null; title: string | null };

const NUMBERED = /^\d+(?:\.\d+)*$/;

/** The section path, root first, with ancestors the numbering contradicts
 *  removed. The leaf (the item's own section) is always kept. */
export function trustworthyPath(path: Section[]): Section[] {
  if (path.length === 0) return path;
  const kept: Section[] = [path[path.length - 1]];
  for (let i = path.length - 2; i >= 0; i--) {
    const node = path[i];
    const below = kept[0];
    const code = node.code?.trim() ?? "";
    const belowCode = below.code?.trim() ?? "";
    if (NUMBERED.test(code)) {
      if (/\.0$/.test(code)) continue;
      if (NUMBERED.test(belowCode) && !belowCode.startsWith(`${code}.`)) continue;
    }
    kept.unshift(node);
  }
  return kept;
}
