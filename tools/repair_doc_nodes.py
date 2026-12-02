"""Move a document's items onto its bookmark tree, in place, keeping everything else.

    python3 -m tools.repair_doc_nodes --document typology-multifamily        # dry run
    python3 -m tools.repair_doc_nodes --document typology-multifamily --yes

Why this exists. typology-multifamily came out of ingest with two doc_node
trees. `build_structure` wrote one from the PDF bookmarks -- ordinal = TOC
index, nesting from bookmark levels, correct. `write_extraction` wrote a
second from the extractor's own TOC nodes, keyed on a `code` the extractor
read off each entry's start page. That code was shared by every entry starting
on the page (a section and its first subsection) and by every chapter divider
(each prints the tab "01"), and the writer upserts on code, so entries merged:
every chapter became one node titled "01 APPENDIX", subsections hung under
their own siblings, and every item pointed into that tree. The breadcrumb for
Water Features read "01 APPENDIX > 13.3.0 Methodology > 13.3.7 Water Features".

The extractor is fixed. `tools/reextract.py --yes` would rebuild the tree, but
it deletes and re-inserts every knowledge_item -- new ids, every review
decision back to pending, item_term / item_stage / chunks / embeddings gone.
This tool repairs without that:

1. Run the (fixed) extractor in memory, exactly as reextract's dry run does.
   Nothing is written by the extractor or by `write_extraction`.
2. Match each stored knowledge_item to an extracted item on
   (item_type, title, cited pages). The extracted item's `node_ref` names the
   TOC entry it belongs to; the extraction node's ordinal is that entry's
   bookmark index, which is the ordinal `build_structure` gave the bookmark
   node. Titles and start pages are checked, not assumed.
3. In one transaction: give each bookmark node the extractor's code, repoint
   knowledge_item.node_id and every other reference to the old nodes
   (chunk.node_id, external_reference.from_node_id -- ON DELETE CASCADE, so it
   must move first -- and resolved_node_id), then delete the old nodes nothing
   points at any more.

Only `node_id` changes on an item. Ids, review status, facets, stage links,
chunks and embeddings are untouched. Idempotent: a second run finds nothing to
do. Refuses (changes nothing) when any item is unmatched or ambiguous, or the
bookmark tree cannot be identified one-to-one -- an incomplete repair would
leave items on nodes it then deletes.
"""
from __future__ import annotations

import argparse
from collections import defaultdict
from typing import Any

from tools import db
from tools.env import load_env

_REFS = (
    ("knowledge_item", "node_id"),
    ("chunk", "node_id"),
    ("external_reference", "from_node_id"),
    ("external_reference", "resolved_node_id"),
)


class RepairRefused(RuntimeError):
    pass


def _norm(title: str | None) -> str:
    return " ".join((title or "").split())


def _bookmark_nodes(conn, document_id: str, extraction_nodes: list) -> dict[int, dict]:
    """ordinal -> the build_structure (bookmark) node at that TOC index.

    build_structure labels each path segment `<code-or-title>_<ordinal>`;
    write_extraction labels a coded node from its code alone. That suffix is
    what tells the two trees apart once both exist, and after a repair (when
    the bookmark nodes carry codes too) it still picks the same rows."""
    rows = db.all_rows(
        conn,
        """SELECT id, parent_id, code, title, ordinal, page_from, path::text AS path
             FROM doc_node WHERE document_id = %s""",
        (document_id,),
    )
    by_ordinal: dict[int, list[dict]] = defaultdict(list)
    for r in rows:
        label = r["path"].rsplit(".", 1)[-1] if r["path"] else ""
        if label.endswith(f"_{r['ordinal']}"):
            by_ordinal[r["ordinal"]].append(r)

    out: dict[int, dict] = {}
    problems: list[str] = []
    for n in extraction_nodes:
        cands = [r for r in by_ordinal.get(n.ordinal, [])
                 if _norm(r["title"]) == _norm(n.title) and r["page_from"] == n.page_from]
        if len(cands) != 1:
            problems.append(f"TOC entry {n.ordinal} {n.title!r} p{n.page_from}: "
                            f"{len(cands)} matching bookmark node(s)")
            continue
        out[n.ordinal] = cands[0]
    if problems:
        raise RepairRefused("bookmark tree does not line up with the extraction:\n  "
                            + "\n  ".join(problems[:20]))
    ids = {r["id"] for r in out.values()}
    stray = [r for r in out.values() if r["parent_id"] and r["parent_id"] not in ids]
    if stray:
        raise RepairRefused(f"{len(stray)} bookmark node(s) hang under a non-bookmark node "
                            "(deleting the old tree would cascade into them)")
    return out


def _item_key(item_type: str, title: str | None, pages) -> tuple:
    return (item_type, _norm(title), tuple(sorted(set(p for p in pages if p is not None))))


def plan(conn, slug: str) -> dict[str, Any]:
    from tools import reextract

    work = reextract.plan(conn, slug)
    if not work:
        raise RepairRefused(f"no current document {slug!r}")
    entry = work[0]
    if entry["skip"]:
        raise RepairRefused(f"cannot run the extractor: {entry['skip']}")
    ex = entry["extraction"]
    document_id = entry["document_id"]

    ordinal_by_ref = {n.ref: n.ordinal for n in ex.nodes if n.ref}
    code_by_ordinal = {n.ordinal: n.code for n in ex.nodes}
    bookmark = _bookmark_nodes(conn, document_id, ex.nodes)
    bookmark_ids = {r["id"] for r in bookmark.values()}

    # extracted items: key -> set of target ordinals (None = no node)
    targets: dict[tuple, set] = defaultdict(set)
    for it in ex.items:
        key = _item_key(it.item_type, it.title, [c.page_index for c in it.citations])
        targets[key].add(ordinal_by_ref.get(it.node_ref) if it.node_ref else None)

    stored = db.all_rows(
        conn,
        """SELECT k.id, k.item_type::text AS item_type, k.title, k.node_id,
                  array_agg(c.page_index) FILTER (WHERE c.id IS NOT NULL) AS pages
             FROM knowledge_item k LEFT JOIN citation c ON c.knowledge_item_id = k.id
            WHERE k.document_id = %s
            GROUP BY k.id""",
        (document_id,),
    )
    moves: list[tuple[str, str | None, str | None]] = []  # (item id, old node, new node)
    unmatched, ambiguous = [], []
    for k in stored:
        key = _item_key(k["item_type"], k["title"], k["pages"] or [])
        ords = targets.get(key)
        if not ords:
            unmatched.append(f"{k['item_type']} {k['title']!r} pages={list(key[2])}")
            continue
        if len(ords) > 1:
            ambiguous.append(f"{k['item_type']} {k['title']!r}: TOC entries {sorted(ords, key=str)}")
            continue
        (ordinal,) = ords
        new_node = bookmark[ordinal]["id"] if ordinal is not None else None
        if new_node != k["node_id"]:
            moves.append((k["id"], k["node_id"], new_node))
    if unmatched or ambiguous:
        raise RepairRefused(
            f"{len(unmatched)} stored item(s) match no extracted item, {len(ambiguous)} match "
            "extracted items on different nodes -- refusing a partial repair:\n  "
            + "\n  ".join((unmatched + ambiguous)[:20])
        )

    code_sets = [(bookmark[o]["id"], bookmark[o]["code"], c)
                 for o, c in sorted(code_by_ordinal.items()) if bookmark[o]["code"] != c]

    old_nodes = db.all_rows(
        conn, "SELECT id, code, ordinal FROM doc_node WHERE document_id = %s AND NOT (id = ANY(%s))",
        (document_id, list(bookmark_ids)),
    )
    # Fallback map for references that are not item placements (chunks
    # without an item, external references): the old node's code names the
    # bookmark node that now carries it, else the same TOC ordinal.
    by_code = {c: bookmark[o]["id"] for o, c in code_by_ordinal.items() if c}
    fallback = {o["id"]: by_code.get(o["code"]) or (bookmark[o["ordinal"]]["id"]
                                                     if o["ordinal"] in bookmark else None)
                for o in old_nodes}
    return {
        "document_id": document_id, "slug": slug, "extraction": ex,
        "stored_items": len(stored), "item_moves": moves, "code_sets": code_sets,
        "old_nodes": old_nodes, "fallback": fallback, "bookmark_ids": bookmark_ids,
    }


def apply(conn, p: dict[str, Any]) -> dict[str, int]:
    d = p["document_id"]
    out: dict[str, int] = {}
    for node_id, _old, code in p["code_sets"]:
        conn.execute("UPDATE doc_node SET code = %s WHERE id = %s", (code, node_id))
    out["codes_set"] = len(p["code_sets"])

    for item_id, _old, new in p["item_moves"]:
        conn.execute("UPDATE knowledge_item SET node_id = %s WHERE id = %s", (new, item_id))
    out["items_repointed"] = len(p["item_moves"])

    # An item's chunk sits on the item's node; keep them in step.
    out["item_chunks_repointed"] = conn.execute(
        """UPDATE chunk ch SET node_id = k.node_id
             FROM knowledge_item k
            WHERE ch.knowledge_item_id = k.id AND k.document_id = %s
              AND ch.node_id IS DISTINCT FROM k.node_id""",
        (d,),
    ).rowcount

    # Anything else still pointing at an old node -- before the delete, since
    # external_reference.from_node_id cascades.
    old_ids = [o["id"] for o in p["old_nodes"]]
    for table, col in _REFS:
        n = 0
        rows = db.all_rows(conn, f"SELECT id, {col} AS node FROM {table} WHERE {col} = ANY(%s)", (old_ids,))
        for r in rows:
            target = p["fallback"].get(r["node"])
            if target is None:
                raise RepairRefused(f"{table}.{col} on row {r['id']} points at an old node with "
                                    "no bookmark counterpart")
            conn.execute(f"UPDATE {table} SET {col} = %s WHERE id = %s", (target, r["id"]))
            n += 1
        out[f"other_{table}_{col}_repointed"] = n

    still = sum(db.scalar(conn, f"SELECT count(*) FROM {t} WHERE {c} = ANY(%s)", (old_ids,))
                for t, c in _REFS)
    if still:
        raise RepairRefused(f"{still} reference(s) to old nodes remain; not deleting")
    out["old_nodes_deleted"] = conn.execute(
        "DELETE FROM doc_node WHERE document_id = %s AND NOT (id = ANY(%s))",
        (d, list(p["bookmark_ids"])),
    ).rowcount
    return out


def _print_plan(p: dict[str, Any]) -> None:
    moves = p["item_moves"]
    print(f"{p['slug']}: {p['stored_items']} stored item(s), all matched to the extraction")
    print(f"  bookmark nodes to receive a code : {len(p['code_sets'])}")
    print(f"  items to repoint                 : {len(moves)}")
    print(f"  old (non-bookmark) nodes to drop : {len(p['old_nodes'])}")
    for item_id, old, new in moves[:5]:
        print(f"    item {item_id}: {old} -> {new}")
    if len(moves) > 5:
        print(f"    ... {len(moves) - 5} more")


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--document", required=True, help="document slug")
    ap.add_argument("--yes", action="store_true", help="write; without it this is a dry run")
    args = ap.parse_args()

    load_env()
    with db.connect() as conn:
        try:
            with conn.transaction():
                p = plan(conn, args.document)
                _print_plan(p)
                nothing = not (p["item_moves"] or p["code_sets"] or p["old_nodes"])
                if nothing:
                    print("nothing to do")
                    return 0
                result = apply(conn, p)
                for k, v in result.items():
                    print(f"  {k:38} {v}")
                if not args.yes:
                    print("dry run: rolled back (re-run with --yes to write)")
                    raise _DryRun
        except _DryRun:
            return 0
        except RepairRefused as exc:
            print(f"repair_doc_nodes: refused, nothing written -- {exc}")
            return 1
    print("written")
    return 0


class _DryRun(Exception):
    pass


if __name__ == "__main__":
    raise SystemExit(main())
