"""Fills the recursive `doc_node` tree for one document.

Three strategies, cheapest/most-reliable first:

1. **Bookmarks.** `doc.get_toc()` when it exists -- one document in the
   corpus carries 261 entries of it. A PowerPoint export's outline is one
   entry per slide, so decks use this path too, just with `node_kind='slide'`.
2. **Heading detection.** Three documents ship with no bookmarks at all.
   Headings there are recovered from `page.get_text("dict")`: a span
   noticeably larger than the page's body-text size, plus the numeric
   section codes (`1.1.`, `3.2.4.1.`) and criterion codes (`RE2.1`, `PC4.2`)
   this corpus uses, found at line starts.
3. **Fixed shapes.** Crib sheets are two panels (reference + level matrix);
   xlsx workbooks are one node per sheet.

ltree labels only accept `[A-Za-z0-9_]`, so every code is sanitised (dots ->
underscores) and suffixed with a running counter to keep paths unique per
document even when two headings sanitise to the same text.
"""
from __future__ import annotations

import re
from collections import Counter
from pathlib import Path
from typing import Any

import openpyxl
import pymupdf
import psycopg

from tools import db
from tools.write_extraction import rebuild_paths

_NUMERIC_CODE_RE = re.compile(r"^(\d{1,2}(?:\.\d{1,3}){1,4})\.?\s+\S")
_ALPHA_CODE_RE = re.compile(r"^([A-Z]{2,4}\d+(?:\.\d+)+)\b\s*\S?")
_LEADING_CODE_RE = re.compile(r"^([A-Za-z]{0,4}\d+(?:[.\-]\d+)*)\.?\s+")
_SANITIZE_RE = re.compile(r"[^A-Za-z0-9_]+")


def build_structure(conn: psycopg.Connection, document_id: str, path: Path) -> int:
    """Fill doc_node from bookmarks or heading detection. Returns node count."""
    path = Path(path)
    conn.execute("DELETE FROM doc_node WHERE document_id = %s", (document_id,))

    if path.suffix.lower() == ".xlsx":
        return _build_from_sheets(conn, document_id, path)

    row = db.one(conn, "SELECT doc_kind FROM source_document WHERE id = %s", (document_id,))
    doc_kind = row["doc_kind"] if row else "unknown"

    with pymupdf.open(path) as doc:
        if doc_kind == "crib_sheet":
            return _build_crib_panels(conn, document_id, doc)

        toc = _safe_toc(doc)
        if doc_kind == "deck" and toc:
            return _build_slides(conn, document_id, toc)
        if toc:
            n = _build_from_toc(conn, document_id, doc, toc)
        else:
            n = _build_from_headings(conn, document_id, doc)
        repair_numbered_parents(conn, document_id)
        return n


# ── shared node writer ───────────────────────────────────────────────────


def _insert_node(conn: psycopg.Connection, *, document_id: str, parent_id: str | None,
                  node_kind: str, code: str | None, title: str | None, title_alt: str | None,
                  ordinal: int, page_from: int | None, page_to: int | None,
                  ltree_path: str, text: str | None = None) -> str:
    return db.one(
        conn,
        """INSERT INTO doc_node
                (document_id, parent_id, node_kind, code, title, title_alt,
                 ordinal, page_from, page_to, path, text)
           VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s::ltree, %s)
           RETURNING id""",
        (document_id, parent_id, node_kind, code, title, title_alt,
         ordinal, page_from, page_to, ltree_path, text),
    )["id"]


def _sanitize(label: str | None) -> str:
    if not label:
        return "n"
    cleaned = _SANITIZE_RE.sub("_", label.strip()).strip("_")
    return cleaned or "n"


# ── xlsx: one node per sheet ──────────────────────────────────────────────


def _build_from_sheets(conn: psycopg.Connection, document_id: str, path: Path) -> int:
    wb = openpyxl.load_workbook(path, read_only=True)
    try:
        count = 0
        for ordinal, name in enumerate(wb.sheetnames):
            _insert_node(
                conn, document_id=document_id, parent_id=None, node_kind="sheet",
                code=name, title=name, title_alt=None, ordinal=ordinal,
                page_from=None, page_to=None,
                ltree_path=f"{_sanitize(name)}_{ordinal}",
            )
            count += 1
        return count
    finally:
        wb.close()


# ── crib sheets: fixed 2-panel shape ─────────────────────────────────────


def _build_crib_panels(conn: psycopg.Connection, document_id: str, doc: "pymupdf.Document") -> int:
    titles = ["Reference", "Level matrix"]
    count = 0
    for i in range(doc.page_count):
        title = titles[i] if i < len(titles) else f"Panel {i + 1}"
        _insert_node(
            conn, document_id=document_id, parent_id=None, node_kind="panel",
            code=None, title=title, title_alt=None, ordinal=i,
            page_from=i + 1, page_to=i + 1, ltree_path=f"panel_{i}",
        )
        count += 1
    return count


# ── decks: one node per slide, from the PowerPoint-exported outline ──────


def _build_slides(conn: psycopg.Connection, document_id: str, toc: list) -> int:
    count = 0
    for ordinal, (_level, title, page) in enumerate(toc):
        clean_title = re.sub(r"^Slide\s*\d+:\s*", "", title or "").strip() or title
        _insert_node(
            conn, document_id=document_id, parent_id=None, node_kind="slide",
            code=f"slide-{ordinal + 1}", title=clean_title, title_alt=None,
            ordinal=ordinal, page_from=page, page_to=page,
            ltree_path=f"slide_{ordinal}",
        )
        count += 1
    return count


# ── bookmark-derived tree ─────────────────────────────────────────────────

_LEVEL_KIND = {1: "chapter", 2: "section"}


def _kind_for_level(level: int) -> str:
    return _LEVEL_KIND.get(level, "subsection")


def _build_from_toc(conn: psycopg.Connection, document_id: str, doc: "pymupdf.Document",
                     toc: list) -> int:
    parent_at: dict[int, str] = {}
    path_at: dict[int, str] = {}
    entries: list[tuple[str, int, int]] = []  # (node_id, level, page)

    for ordinal, (level, title, page) in enumerate(toc):
        title = (title or "").strip()
        code = _leading_code(title)
        seg = f"{_sanitize(code or title)}_{ordinal}"
        parent_level = level - 1
        parent_id = parent_at.get(parent_level)
        parent_path = path_at.get(parent_level, "")
        full_path = f"{parent_path}.{seg}" if parent_path else seg

        node_id = _insert_node(
            conn, document_id=document_id, parent_id=parent_id, node_kind=_kind_for_level(level),
            code=code, title=title or None, title_alt=None, ordinal=ordinal,
            page_from=max(page, 1), page_to=None, ltree_path=full_path,
        )
        parent_at[level] = node_id
        path_at[level] = full_path
        for stale in [lv for lv in parent_at if lv > level]:
            del parent_at[stale]
            del path_at[stale]
        entries.append((node_id, level, max(page, 1)))

    _fill_page_to(conn, entries, doc.page_count)
    return len(toc)


def _leading_code(title: str) -> str | None:
    m = _LEADING_CODE_RE.match(title)
    return m.group(1) if m else None


def _fill_page_to(conn: psycopg.Connection, entries: list[tuple[str, int, int]], last_page: int) -> None:
    """page_to = one before the next entry at the same-or-shallower level, else the doc's last page."""
    for i, (node_id, level, page_from) in enumerate(entries):
        page_to = last_page
        for _node_id2, level2, page_from2 in entries[i + 1:]:
            if level2 <= level:
                page_to = max(page_from, page_from2 - 1)
                break
        conn.execute("UPDATE doc_node SET page_to = %s WHERE id = %s", (page_to, node_id))


# ── no bookmarks: font-size + section-code heading detection ─────────────


def _dominant_font_size(doc: "pymupdf.Document", sample_pages: int = 12) -> float:
    n = doc.page_count
    step = max(1, n // sample_pages)
    sizes: Counter[float] = Counter()
    for i in range(0, n, step):
        try:
            d = doc[i].get_text("dict")
        except Exception:
            continue
        for block in d.get("blocks", []):
            for line in block.get("lines", []):
                for span in line.get("spans", []):
                    text = span["text"].strip()
                    if text:
                        sizes[round(span["size"], 1)] += len(text)
    if not sizes:
        return 10.0
    return sizes.most_common(1)[0][0]


def _line_text_and_stats(line: dict) -> tuple[str, float, bool]:
    spans = line.get("spans", [])
    text = "".join(s["text"] for s in spans).strip()
    max_size = max((s["size"] for s in spans), default=0.0)
    bold = any(any(k in s.get("font", "") for k in ("Bold", "Black", "SemiBold")) for s in spans)
    return text, max_size, bold


_JUNK_LINE_RE = re.compile(r"^[\d.,%*\s\-–—]+$")  # bare figures/percentages, not titles


def _drop_furniture(
    candidates: list[tuple[int, int, str | None, str]],
) -> list[tuple[int, int, str | None, str]]:
    """Discard styled text that is page furniture rather than structure.

    Big bold type is not the same thing as a heading. In practice it also picks
    up repeated table column headers, glossary acronyms and cover-page credit
    blocks, which between them outnumbered the real sections roughly ten to one.
    A candidate carrying a section code is always kept -- the code is evidence.
    An uncoded one has to earn its place.
    """
    seen: Counter[str] = Counter()
    for _, _, code, title in candidates:
        if code is None:
            seen[title.strip().casefold()] += 1

    kept: list[tuple[int, int, str | None, str]] = []
    used_codes: set[str] = set()
    for page, level, code, title in candidates:
        text = title.strip()
        if code is not None:
            # A section code identifies one place in a document. Repeats are
            # cross-references and checklist rows citing it -- notably the
            # strategy codes, which are requirements, not structure. Those
            # belong to the compliance extractor; keep only first sight here.
            if code in used_codes:
                continue
            used_codes.add(code)
            kept.append((page, level, code, title))
            continue
        # A real chapter title does not appear three times in one book.
        if seen[text.casefold()] >= 3:
            continue
        words = text.split()
        # Glossary entries: a lone short token, usually an acronym.
        if len(words) == 1 and (len(text) <= 6 or text.isupper()):
            continue
        # Body-text fragments that merely happened to be set in bold. A heading
        # starts cleanly and does not trail off mid-clause.
        if not (text[0].isupper() or text[0].isdigit()):
            continue
        if text.endswith((",", ";", ":")) or text.rstrip().endswith(" the"):
            continue
        kept.append((page, level, code, title))
    return kept


def _build_from_headings(conn: psycopg.Connection, document_id: str, doc: "pymupdf.Document") -> int:
    body_size = _dominant_font_size(doc)
    size_threshold = body_size + 1.5
    big_threshold = body_size + 5

    candidates: list[tuple[int, int, str | None, str]] = []  # (page, level, code, title)
    for i in range(doc.page_count):
        try:
            d = doc[i].get_text("dict")
        except Exception:
            continue
        for block in d.get("blocks", []):
            # Chapter-style headings often wrap across several same-style lines
            # inside one text block (design copy, not prose) -- merge those
            # runs into a single node instead of one fragment per line.
            buffer: list[str] = []

            def flush() -> None:
                if not buffer:
                    return
                joined = " ".join(buffer)
                buffer.clear()
                if 3 <= len(joined) <= 140 and not _JUNK_LINE_RE.match(joined):
                    candidates.append((i + 1, 1, None, joined))

            for line in block.get("lines", []):
                text, max_size, bold = _line_text_and_stats(line)
                if not text or _JUNK_LINE_RE.match(text):
                    flush()
                    continue
                numeric_m = _NUMERIC_CODE_RE.match(text)
                alpha_m = _ALPHA_CODE_RE.match(text)
                if numeric_m and max_size >= size_threshold and len(text) <= 140:
                    flush()
                    code = numeric_m.group(1)
                    level = min(code.count(".") + 1, 4)
                    candidates.append((i + 1, level, code, text))
                elif alpha_m and max_size >= size_threshold and len(text) <= 140:
                    flush()
                    candidates.append((i + 1, 2, alpha_m.group(1), text))
                elif bold and max_size >= big_threshold:
                    buffer.append(text)
                else:
                    flush()
            flush()

    candidates = _drop_furniture(candidates)

    if not candidates:
        # last resort: never leave a document with zero structure
        _insert_node(
            conn, document_id=document_id, parent_id=None, node_kind="volume",
            code=None, title=None, title_alt=None, ordinal=0,
            page_from=1, page_to=doc.page_count, ltree_path="doc",
        )
        return 1

    parent_at: dict[int, str] = {}
    path_at: dict[int, str] = {}
    entries: list[tuple[str, int, int]] = []

    for ordinal, (page, level, code, title) in enumerate(candidates):
        seg = f"{_sanitize(code or title)}_{ordinal}"
        parent_level = level - 1
        parent_id = parent_at.get(parent_level)
        parent_path = path_at.get(parent_level, "")
        full_path = f"{parent_path}.{seg}" if parent_path else seg

        node_id = _insert_node(
            conn, document_id=document_id, parent_id=parent_id, node_kind=_kind_for_level(level),
            code=code, title=title, title_alt=None, ordinal=ordinal,
            page_from=page, page_to=None, ltree_path=full_path,
        )
        parent_at[level] = node_id
        path_at[level] = full_path
        for stale in [lv for lv in parent_at if lv > level]:
            del parent_at[stale]
            del path_at[stale]
        entries.append((node_id, level, page))

    _fill_page_to(conn, entries, doc.page_count)
    return len(candidates)


# ── numbering beats nesting ──────────────────────────────────────────────
#
# Both builders above take the parent from a nesting level: the bookmark depth
# the PDF's author happened to set, or a level guessed from the code's dot
# count. Neither is guaranteed. framework-vol-a10-smart-city's detected
# headings hang "2.7.4 Process" under "3.4" -- a link the section numbers
# printed on the page contradict, and the reader sees as a wrong breadcrumb.
#
# The printed number is the stronger evidence, so where a node's number and
# its parent's number disagree, the number wins: the parent becomes the
# closest earlier node whose number is a proper prefix ("13.3.7" -> "13.3" or
# "13.3.0"). Trailing ".0" segments are ignored for the comparison because
# this corpus numbers a section's introduction page "13.3.0" -- the nearest
# thing to a "13.3" node it has. Unnumbered nodes, and numbered nodes whose
# parent does not contradict them, are left exactly as built.
#
# A zero-padded bare number ("01", "03") is not a section number. It is the
# tab a chapter divider prints, and typology-multifamily prints "01" on every
# chapter's divider. Read as a number, it made the chapter a contradicting
# parent of all its own sections, and this repair would have pulled 132 of
# them out of correct chapters. Those codes count as unnumbered here.

_NUMBERED_RE = re.compile(r"^\d+(?:\.\d+)*$")


def _number_key(code: str | None) -> tuple[str, ...] | None:
    """("13", "3", "7") for "13.3.7"; trailing zero segments dropped, so
    "13.3.0" -> ("13", "3"). None for anything that is not a plain number,
    and for a zero-padded chapter tab ("01") -- see the note above."""
    if not code:
        return None
    c = code.strip().rstrip(".")
    if not _NUMBERED_RE.match(c):
        return None
    if "." not in c and len(c) > 1 and c.startswith("0"):
        return None
    segs = c.split(".")
    while len(segs) > 1 and segs[-1].strip("0") == "":
        segs.pop()
    return tuple(segs)


def _is_proper_prefix(a: tuple[str, ...], b: tuple[str, ...]) -> bool:
    return len(a) < len(b) and b[: len(a)] == a


def repair_numbered_parents(conn: psycopg.Connection, document_id: str, *, dry_run: bool = False) -> list[dict]:
    """Re-parent numbered nodes whose parent's number contradicts their own,
    then rebuild ltree paths so they follow parent_id again. Node ids never
    change, so knowledge_item.node_id and everything else pointing here stay
    valid. Idempotent. Returns one dict per move."""
    nodes = db.all_rows(
        conn,
        """SELECT id, parent_id, code, title, ordinal FROM doc_node
           WHERE document_id = %s ORDER BY ordinal, id""",
        (document_id,),
    )
    by_id = {n["id"]: n for n in nodes}
    keys = {n["id"]: _number_key(n["code"]) for n in nodes}

    moves: list[dict] = []
    for n in nodes:
        key = keys[n["id"]]
        parent = by_id.get(n["parent_id"]) if n["parent_id"] else None
        if key is None or parent is None:
            continue
        pkey = keys[parent["id"]]
        if pkey is None or _is_proper_prefix(pkey, key):
            continue  # unnumbered parent, or one the numbering agrees with

        # The closest earlier node whose number contains this one's.
        best = None
        for m in nodes:
            if m["ordinal"] >= n["ordinal"]:
                break
            mkey = keys[m["id"]]
            if mkey is not None and _is_proper_prefix(mkey, key):
                if best is None or len(mkey) >= len(keys[best["id"]]):
                    best = m
        if best is None:
            # Nothing in the document contains this number. Climb out of the
            # contradicting branch to its first unnumbered ancestor (the
            # volume or a titled part), or to the top.
            up = parent
            while up is not None and keys[up["id"]] is not None:
                up = by_id.get(up["parent_id"]) if up["parent_id"] else None
            best = up
        new_parent = best["id"] if best else None
        if new_parent == n["parent_id"]:
            continue
        moves.append({
            "code": n["code"], "title": n["title"],
            "from": parent["code"], "to": best["code"] if best else None,
        })
        n["parent_id"] = new_parent

    if not dry_run and moves:
        for n in nodes:
            conn.execute("UPDATE doc_node SET parent_id = %s WHERE id = %s AND parent_id IS DISTINCT FROM %s",
                         (n["parent_id"], n["id"], n["parent_id"]))
        # Paths follow parent_id: each node keeps its own last label, under
        # its (possibly new) parent's path.
        rebuild_paths(conn, document_id)
    return moves


def _main() -> int:
    import argparse

    ap = argparse.ArgumentParser(description="Repair doc_node parents that contradict the section numbering.")
    ap.add_argument("--repair-parents", action="store_true", required=True)
    ap.add_argument("--document", help="document slug; all current documents when omitted")
    ap.add_argument("--dry-run", action="store_true", help="report the moves, change nothing")
    args = ap.parse_args()

    with db.transaction() as conn:
        docs = db.all_rows(
            conn,
            "SELECT id, slug FROM source_document WHERE (%s::text IS NULL OR slug = %s) ORDER BY slug",
            (args.document, args.document),
        )
        total = 0
        for d in docs:
            moves = repair_numbered_parents(conn, d["id"], dry_run=args.dry_run)
            total += len(moves)
            if moves:
                print(f"{d['slug']}: {len(moves)} re-parented")
                for m in moves[:8]:
                    print(f"    {m['code']} {(m['title'] or '')[:40]!r}: {m['from']} -> {m['to']}")
                if len(moves) > 8:
                    print(f"    ... {len(moves) - 8} more")
        # dry_run never writes (repair_numbered_parents only UPDATEs when it is
        # False), so there is nothing to roll back -- and an explicit rollback()
        # inside db.transaction() raises.
        print(f"{'would re-parent' if args.dry_run else 're-parented'} {total} node(s)")
    return 0


def _safe_toc(doc: "pymupdf.Document") -> list:
    try:
        return doc.get_toc() or []
    except Exception:
        return []


if __name__ == "__main__":
    raise SystemExit(_main())
