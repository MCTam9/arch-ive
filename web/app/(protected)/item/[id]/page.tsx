import { Fragment } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireSession } from "@/lib/session";
import { getKnowledgeItem, getMatchedPassage, type ItemDetail, type ItemFigure } from "@/lib/queries";
import { BACK_FROM, backLink, backParams, browseHref, href, type BackFrom } from "@/lib/links";
import { first, type RawSearchParams } from "@/lib/params";
import {
  captionTitle,
  cleanSectionTitle,
  firstSentence,
  isCaptionLabel,
  proseOnly,
  toBlocks,
  type TextBlock,
} from "@/lib/clean-text";
import { trustworthyPath } from "@/lib/section-path";
import { worthShowing } from "@/lib/passage";
import { Mono, CiteRef } from "@/components/mono";
import { DraftWrapper, StatusFlag } from "@/components/draft-wrapper";
import { GeneratedFlag } from "@/components/generated-mark";
import { Highlighted } from "@/components/highlighted";
import { LevelBadge } from "@/components/level-badge";
import { PageScan } from "@/components/page-scan";
import { CopyReference } from "@/components/copy-reference";
import { DataLabel, Section } from "@/components/ui";

export const dynamic = "force-dynamic";

// The page an architect lands on from a search result.
//
// It used to be laid out for data review: database headings, the raw text
// cut off mid-word and then repeated in full under "Payload › Body", and the
// figures on the cited page visible only as a full-page scan at the bottom.
// The order now follows what the reader came for -- what the guidance says,
// where it sits, why it matched, the drawings, how to cite it -- and the
// reviewer's view of the record is still here, folded away at the end.

export default async function ItemPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<RawSearchParams>;
}) {
  const session = await requireSession();
  const { id } = await params;
  const sp = await searchParams;
  const q = first(sp, "q")?.trim() || undefined;

  // Concurrent: the passage lookup embeds the query, which is the slow half,
  // and it needs nothing from the item. For an id that does not exist it
  // finds no chunks and returns null, so notFound() below still decides.
  const [item, passage] = await Promise.all([
    getKnowledgeItem(session.accountId, id),
    q ? getMatchedPassage(session.accountId, id, q) : Promise.resolve(null),
  ]);
  if (!item) notFound();

  // An item is reachable from browse, the matrix and the review queue. The
  // back link used to say "browse" and go to unfiltered browse from all three.
  // Through first(): ?ret=a&ret=b would otherwise hand backLink an array,
  // which fails safePath's startsWith and degrades the back link for no
  // stated reason.
  const from = first(sp, "from");
  const ret = first(sp, "ret");
  const back = backLink(from, ret);
  // Links on to a page view carry the same trail, so its back link returns to
  // wherever this item was reached from rather than to unfiltered browse.
  const trail = BACK_FROM.includes(from as BackFrom) ? backParams(from as BackFrom, ret) : {};
  const pageHref = (pageId: string, asset?: string) => href(`/page/${pageId}`, { ...trail, asset });

  const docLabel = item.document_title ?? item.document_slug;
  const sections = trustworthyPath(item.section_path)
    .map((s) => ({ code: s.code?.trim() || null, title: cleanSectionTitle(s.code, s.title) }))
    .filter((s) => s.code || s.title);

  // Guidance keeps its full text in body_md; statement is a truncated copy of
  // it, which is how the page came to show the same words twice. Every other
  // type's statement is the whole text.
  const bodyMd = item.payload?.body_md;
  const mainText = item.item_type === "guidance" && typeof bodyMd === "string" && bodyMd.trim() ? bodyMd : item.statement;
  const allBlocks = mainText ? toBlocks(mainText) : [];
  // Captions point at drawings; in the prose they point at nothing the reader
  // can see there. They move to the Figures section, named as what the text
  // refers to.
  const captions = allBlocks.flatMap((b) => (b.kind === "label" && isCaptionLabel(b.text) ? [captionTitle(b.text)] : []));
  const blocks = allBlocks.filter((b) => !(b.kind === "label" && isCaptionLabel(b.text)));

  const matched = passage && worthShowing(passage.snippet, q, item.title, mainText) ? passage : null;

  const reference = citationText(item, sections);

  return (
    <div style={{ maxWidth: "80ch", margin: "0 auto", padding: "var(--s-6)", overflowWrap: "anywhere" }}>
      <Link href={back.href} className="font-mono link" style={{ fontSize: "var(--fs-sm)" }}>
        &larr; back to {back.label}
      </Link>

      <nav aria-label="Location in document" style={{ margin: "var(--s-4) 0 var(--s-2) 0" }}>
        <ol
          className="font-mono"
          style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexWrap: "wrap", gap: "var(--s-1) var(--s-2)", fontSize: "var(--fs-sm)" }}
        >
          <li>
            <Link href={browseHref({ document: item.document_slug })} className="link">
              {docLabel}
            </Link>
          </li>
          {sections.map((s, i) => (
            <li key={i} className="text-muted" style={{ display: "flex", gap: "var(--s-2)" }}>
              <span aria-hidden="true">&rsaquo;</span>
              <span>
                {s.code && <Mono>{s.code}</Mono>}
                {s.code && s.title ? " " : ""}
                {s.title && <span className="font-body">{s.title}</span>}
              </span>
            </li>
          ))}
        </ol>
      </nav>

      <h1 className="font-display" style={{ fontSize: "var(--fs-h1)", margin: "0 0 var(--s-2) 0" }}>
        {item.title || "(untitled)"}
      </h1>
      <DataLabel>{item.item_type.replace(/_/g, " ")}</DataLabel>

      {matched && q && (
        <aside
          aria-label="Matched passage"
          className="card"
          style={{ marginTop: "var(--s-5)", padding: "var(--s-3) var(--s-4)", borderLeft: "var(--border-width-strong) solid var(--accent-strong)" }}
        >
          <div style={{ display: "flex", gap: "var(--s-2)", alignItems: "center", flexWrap: "wrap", marginBottom: "var(--s-2)" }}>
            <DataLabel>Matches your search</DataLabel>
            <Mono className="text-muted" style={{ fontSize: "var(--fs-micro)" }}>
              &ldquo;{q}&rdquo;
            </Mono>
            {/* The excerpt is source text like the body below, so a draft
                item's excerpt is flagged too -- it sits outside the hatch. */}
            <StatusFlag status={item.content_status} />
          </div>
          <p className="font-body" style={{ margin: 0, fontSize: "var(--fs-sm)" }}>
            <Highlighted text={proseOnly(matched.snippet)} />
          </p>
          {matched.page_index != null && (
            <p style={{ margin: "var(--s-2) 0 0" }}>
              {matched.page_id ? (
                <Link href={pageHref(matched.page_id)} className="font-mono link" style={{ fontSize: "var(--fs-sm)" }}>
                  {pageLabel(matched.printed_page_label, matched.page_index)}
                </Link>
              ) : (
                <Mono className="text-muted" style={{ fontSize: "var(--fs-sm)" }}>
                  {pageLabel(matched.printed_page_label, matched.page_index)}
                </Mono>
              )}
            </p>
          )}
        </aside>
      )}

      <div style={{ marginTop: "var(--s-6)" }}>
        <DraftWrapper status={item.content_status}>
          {item.summary && (
            <p className="font-body text-muted" style={{ fontSize: "var(--fs-sm)", margin: "0 0 var(--s-4) 0" }}>
              {item.summary}
            </p>
          )}
          {blocks.length > 0 ? (
            <TextBlocks blocks={blocks} />
          ) : (
            <p className="font-body text-muted" style={{ margin: 0 }}>
              No text recorded for this item.
            </p>
          )}
        </DraftWrapper>
      </div>

      {(item.item_type === "requirement" || item.item_type === "benchmark") && item.payload && (
        <KeyFacts itemType={item.item_type} payload={item.payload} />
      )}

      {(item.figures.length > 0 || captions.length > 0) && (
        <Section title="Figures">
          {captions.length > 0 && (
            <p className="font-body text-muted" style={{ margin: "0 0 var(--s-3)", fontSize: "var(--fs-sm)" }}>
              The text refers to {captions.length === 1 ? "" : "these: "}
              {captions.map((c, i) => (
                <Fragment key={i}>
                  {i > 0 && "; "}
                  <span style={{ color: "var(--text)" }}>{c}</span>
                </Fragment>
              ))}
              {item.figures.length === 0 ? ". It was not extracted as an image; see the source page." : "."}
            </p>
          )}
          {/* Said once for the grid, not under every picture: the same
              sentence three times is the part of a card people learn to skip,
              and then they skip the flag too. */}
          {item.figures.some((f) => f.vlm_description && f.vlm_model) && (
            <p className="font-body text-muted" style={{ margin: "0 0 var(--s-3)", fontSize: "var(--fs-micro)" }}>
              Descriptions are written by a model from each image, not taken from the document.
            </p>
          )}
          {item.figures.length > 0 && <ul
            style={{
              listStyle: "none",
              margin: 0,
              padding: 0,
              display: "grid",
              // Two columns at this page's width, one on a phone, without a
              // media query: a column narrower than 260px (or the screen) is
              // never made, so the grid drops to one before a figure gets
              // too small to read.
              gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 260px), 1fr))",
              gap: "var(--s-4)",
            }}
          >
            {item.figures.map((f) => (
              <li key={f.id}>
                <FigureCard figure={f} documentLabel={docLabel} href={pageHref(f.page_id, f.id)} />
              </li>
            ))}
          </ul>}
        </Section>
      )}

      {item.scopes.length > 0 && (
        <Section title="Scope applicability">
          <div style={{ display: "grid", gridTemplateColumns: "auto auto minmax(0, 1fr)", gap: "var(--s-1) var(--s-4)" }}>
            {item.scopes.map((s, i) => (
              <Fragment key={i}>
                <span className="font-body" style={{ fontSize: "var(--fs-sm)" }}>
                  {s.title}
                </span>
                <Mono style={{ fontSize: "var(--fs-sm)" }} className={s.applies ? "" : "text-muted"}>
                  {s.target_text ?? (s.applies ? "applies" : "n/a")}
                </Mono>
                <span className="text-muted font-body" style={{ fontSize: "var(--fs-sm)" }}>
                  {s.note ?? ""}
                </span>
              </Fragment>
            ))}
          </div>
        </Section>
      )}

      {item.terms.length > 0 && (
        <Section title="Facets">
          <div style={{ display: "flex", gap: "var(--s-2)", flexWrap: "wrap" }}>
            {/* These are links now. They looked exactly like the filter chips
                on browse and did nothing, which made every record a dead end
                rather than a route back into the corpus. Only the three
                taxonomies browse can filter on become links; the rest stay
                labels, because a link that filters nothing is worse than
                plain text. */}
            {item.terms.map((t, i) => {
              const filterable = t.taxonomy_id === "topic" || t.taxonomy_id === "scale" || t.taxonomy_id === "level";
              const label = (
                <>
                  <span className="text-muted">{t.taxonomy_id}</span> {t.label}
                </>
              );
              // Same class, same geometry; only the element differs. The two
              // used to be told apart by a background fill alone, which is not
              // something you can see you are about to click — the hover state
              // on `a.chip` is now the whole difference.
              return filterable ? (
                <Link
                  key={i}
                  href={browseHref({ [t.taxonomy_id]: t.id })}
                  className="chip chip-filled font-body"
                >
                  {label}
                </Link>
              ) : (
                <span key={i} className="chip font-body">
                  {label}
                </span>
              );
            })}
          </div>
        </Section>
      )}

      <Section title="Source">
        {item.citations.length === 0 ? (
          <p className="text-muted font-body">No citation recorded for this item.</p>
        ) : (
          <>
            <ul style={{ listStyle: "none", padding: 0, margin: "0 0 var(--s-3) 0", display: "flex", flexDirection: "column", gap: "var(--s-1)" }}>
              {item.citations.map((c, i) => (
                <li key={i} style={{ display: "flex", flexWrap: "wrap", gap: "var(--s-1) var(--s-3)", alignItems: "baseline" }}>
                  <CiteRef
                    documentSlug={c.document_title ?? c.document_slug}
                    pageIndex={c.page_index}
                    printedPageLabel={c.printed_page_label}
                  />
                  {c.page_id && (
                    <Link href={pageHref(c.page_id)} className="font-mono link" style={{ fontSize: "var(--fs-sm)" }}>
                      open page
                    </Link>
                  )}
                </li>
              ))}
            </ul>
            <CopyReference text={reference} />
            {/* The page this record came from. Folded, because a full-page
                scan above the fold of a phone is a screen of image before the
                reader reaches anything they can act on -- and the figures
                that matter are already cut out above. */}
            <details style={{ marginTop: "var(--s-4)" }}>
              <summary className="font-mono link" style={{ fontSize: "var(--fs-sm)", cursor: "pointer" }}>
                Show source {item.citations.length === 1 ? "page" : "pages"}
              </summary>
              <div style={{ display: "flex", flexDirection: "column", gap: "var(--s-3)", marginTop: "var(--s-3)" }}>
                {item.citations.map((c, i) => (
                  <PageScan
                    key={i}
                    imageKey={c.page_image_key}
                    documentLabel={c.document_title ?? c.document_slug}
                    pageIndex={c.page_index}
                    widthPt={c.width_pt}
                    heightPt={c.height_pt}
                  />
                ))}
              </div>
            </details>
          </>
        )}
      </Section>

      {/* The reviewer's view: the record as stored. Kept, because the review
          queue links here and "what exactly did the extractor write" is a
          question this page still has to answer -- just not first. */}
      <details style={{ marginTop: "var(--s-8)", borderTop: "var(--border-width) solid var(--border)", paddingTop: "var(--s-3)" }}>
        <summary className="font-display" style={{ fontSize: "var(--fs-label)", cursor: "pointer" }}>
          Record details
        </summary>
        <div style={{ display: "grid", gridTemplateColumns: "auto minmax(0, 1fr)", gap: "var(--s-2) var(--s-4)", marginTop: "var(--s-3)" }}>
          <FieldRow label="Node">
            <Mono>{item.node_code ?? "—"}</Mono> <span className="font-body">{item.node_title ?? ""}</span>
          </FieldRow>
          <FieldRow label="Review status">
            <Mono>{item.review_status}</Mono>
          </FieldRow>
          <FieldRow label="Content status">
            <Mono>{item.content_status}</Mono>
          </FieldRow>
        </div>
        <div style={{ marginTop: "var(--s-4)" }}>
          <PayloadTable itemType={item.item_type} payload={item.payload} />
        </div>
      </details>
    </div>
  );
}

/** "p. 37" when the document printed a number on the page, "PDF p. 12"
 *  otherwise. The two differ by the front matter, and passing a PDF index off
 *  as a printed page number sends a reader to the wrong page of the paper copy. */
function pageLabel(printed: string | null, pdfIndex: number | null): string {
  if (printed) return `p. ${printed}`;
  return pdfIndex != null ? `PDF p. ${pdfIndex}` : "";
}

/** The line an architect pastes into a report:
 *  "Multifamily typology catalogue, §13.3.7 Water Features, p. 37". */
function citationText(item: ItemDetail, sections: { code: string | null; title: string | null }[]): string {
  const parts: string[] = [item.document_title ?? item.document_slug];
  const leaf = sections[sections.length - 1];
  if (leaf) parts.push([leaf.code ? `§${leaf.code}` : null, leaf.title].filter(Boolean).join(" "));

  const printed = [...new Set(item.citations.map((c) => c.printed_page_label).filter((p): p is string => !!p))];
  const unprinted = [
    ...new Set(item.citations.filter((c) => !c.printed_page_label && c.page_index != null).map((c) => c.page_index)),
  ];
  if (printed.length) parts.push(`${printed.length > 1 ? "pp." : "p."} ${printed.join(", ")}`);
  if (unprinted.length) parts.push(`PDF ${unprinted.length > 1 ? "pp." : "p."} ${unprinted.join(", ")}`);
  return parts.join(", ");
}

/** The cleaned text, in the shapes it was written in. Labels are the running
 *  headers and captions the PDF text layer mashed into the prose; they are
 *  kept, because they are text from the document, but set as small labels so
 *  they stop reading as part of a sentence. */
function TextBlocks({ blocks }: { blocks: TextBlock[] }) {
  return (
    // Proportional face and a shorter measure: this is the one block on the
    // site that is read line by line rather than scanned. Labels inside keep
    // their own mono DataLabel style.
    <div className="font-prose" style={{ fontSize: "var(--fs-body)", maxWidth: "66ch" }}>
      {blocks.map((b, i) => {
        if (b.kind === "label") {
          return (
            <DataLabel key={i} style={{ display: "block", margin: `${i === 0 ? 0 : "var(--s-5)"} 0 var(--s-2) 0` }}>
              {b.text}
            </DataLabel>
          );
        }
        if (b.kind === "list") {
          return (
            <ul key={i} style={{ margin: "0 0 var(--s-4) 0", paddingLeft: "var(--s-5)" }}>
              {b.items.map((it, j) => (
                <li key={j} style={{ marginBottom: "var(--s-1)" }}>
                  {it}
                </li>
              ))}
            </ul>
          );
        }
        return (
          <p key={i} style={{ margin: "0 0 var(--s-4) 0" }}>
            {b.text}
          </p>
        );
      })}
    </div>
  );
}

function FigureCard({ figure: f, documentLabel, href: link }: { figure: ItemFigure; documentLabel: string; href: string }) {
  const page = pageLabel(f.printed_page_label, f.page_index);
  const box = f.bbox && f.bbox.length === 4 ? f.bbox : null;
  // The crop is cut from the bbox, so its shape is known before it loads and
  // the grid does not jump as images arrive. "auto" first: once the image is
  // in, its own shape wins -- a bbox that ran off the page (some start above
  // y = 0) was clipped when the crop was cut, and forcing the bbox's ratio
  // would stretch it.
  const ratio =
    box && box[2] > box[0] && box[3] > box[1] ? `auto ${box[2] - box[0]} / ${box[3] - box[1]}` : undefined;
  const description = f.vlm_description?.trim() || null;

  return (
    <figure className="card" style={{ margin: 0, padding: "var(--s-3)", display: "flex", flexDirection: "column", gap: "var(--s-3)", height: "100%" }}>
      {f.image_key && (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={`/api/page-image/${f.image_key}`}
          alt={description ?? `Figure from ${documentLabel}, ${page}`}
          loading="lazy"
          decoding="async"
          style={{
            width: "100%",
            height: "auto",
            aspectRatio: ratio,
            display: "block",
            border: "var(--border-width) solid var(--border)",
            background: "var(--surface-sunken)",
          }}
        />
      )}
      <figcaption style={{ display: "flex", flexDirection: "column", gap: "var(--s-2)" }}>
        {/* The flag on every card, the explanation once above the grid. The
            description opens with what the picture is; the remaining
            sentences are detail that used to outweigh the guidance itself,
            so they fold. */}
        {description && <Description text={description} model={f.vlm_model} />}
        <Link href={link} className="font-mono link" style={{ fontSize: "var(--fs-sm)" }}>
          {page || "open page"}
        </Link>
      </figcaption>
    </figure>
  );
}

function Description({ text, model }: { text: string; model: string | null }) {
  const { first, rest } = firstSentence(text);
  return (
    <div>
      <GeneratedFlag model={model} />
      <p className="font-body" style={{ margin: "var(--s-2) 0 0", fontSize: "var(--fs-sm)" }}>
        {first}
      </p>
      {rest && (
        <details style={{ marginTop: "var(--s-1)" }}>
          <summary className="font-mono link" style={{ fontSize: "var(--fs-micro)", cursor: "pointer" }}>
            more
          </summary>
          <p className="font-body text-muted" style={{ margin: "var(--s-1) 0 0", fontSize: "var(--fs-sm)" }}>
            {rest}
          </p>
        </details>
      )}
    </div>
  );
}

const COMPARATOR: Record<string, string> = { lt: "<", lte: "≤", gt: ">", gte: "≥", eq: "=" };

const text = (v: unknown): string | null =>
  v === null || v === undefined || (typeof v === "string" && !v.trim()) ? null : String(v).trim();

/** "≤ 95 l/p/day". numeric comes back from pg as a string, so it is shown as
 *  written rather than reformatted. */
function quantity(comparator: unknown, value: string | null, unit: string | null): string | null {
  if (!value) return null;
  const op = typeof comparator === "string" ? COMPARATOR[comparator] : undefined;
  return [op, value, unit].filter(Boolean).join(" ");
}

/** The fields a designer acts on, under names a designer uses. The full
 *  record, column names and all, is in Record details at the bottom. */
function KeyFacts({ itemType, payload: p }: { itemType: "requirement" | "benchmark"; payload: Record<string, unknown> }) {
  const unit = text(p.unit);
  const rows: { label: string; value: React.ReactNode }[] = [];

  if (itemType === "requirement") {
    const target = text(p.target_text);
    if (target) rows.push({ label: "Target", value: <span className="font-body">{target}</span> });
    const parsed = quantity(p.comparator, text(p.target_value), unit);
    if (parsed) rows.push({ label: "Threshold", value: <Mono>{parsed}</Mono> });
    if (p.level_ordinal != null || text(p.level_code)) {
      rows.push({
        label: "Level",
        value: (
          <span style={{ display: "inline-flex", gap: "var(--s-2)", alignItems: "center", flexWrap: "wrap" }}>
            <LevelBadge ordinal={(p.level_ordinal as number | null) ?? null} code={text(p.level_code)} />
            {text(p.level_name) && <span className="font-body">{text(p.level_name)}</span>}
          </span>
        ),
      });
    }
    const crit = [text(p.criterion_code), text(p.criterion_title)];
    if (crit[0] || crit[1]) {
      rows.push({
        label: "Criterion",
        value: (
          <span>
            {crit[0] && <Mono>{crit[0]}</Mono>}
            {crit[0] && crit[1] ? " " : ""}
            {crit[1] && <span className="font-body">{crit[1]}</span>}
          </span>
        ),
      });
    }
    const metric = text(p.metric_name);
    if (metric) rows.push({ label: "Metric", value: <span className="font-body">{metric}</span> });
    if (p.is_deliverable === true) {
      rows.push({ label: "Deliverable", value: <span className="font-body">{text(p.deliverable_name) ?? "Yes"}</span> });
    }
  } else {
    const min = text(p.value_min);
    const max = text(p.value_max);
    const value =
      min || max
        ? [min && max ? `${min}–${max}` : min ? `≥ ${min}` : `≤ ${max}`, unit].filter(Boolean).join(" ")
        : quantity(p.comparator, text(p.value_numeric), unit);
    const written = text(p.value_text);
    if (value) rows.push({ label: "Value", value: <Mono style={{ fontSize: "var(--fs-mono-lg)" }}>{value}</Mono> });
    // The source's own wording, when parsing changed it: "6-7 storeys ~ 2:1
    // F.A.R." parsed to "2 ratio" loses the part a designer would quote.
    const squash = (s: string) => s.replace(/\s+/g, "").toLowerCase();
    if (written && (!value || squash(written) !== squash(value))) {
      rows.push({ label: value ? "As written" : "Value", value: <Mono>{written}</Mono> });
    }
    const metric = text(p.metric_name);
    if (metric) rows.push({ label: "Metric", value: <span className="font-body">{metric}</span> });
    const use = text(p.building_use_id);
    if (use) rows.push({ label: "Building use", value: <span className="font-body">{use.replace(/_/g, " ")}</span> });
    const year = text(p.target_year);
    if (year) rows.push({ label: "Target year", value: <Mono>{year}</Mono> });
    const caveat = text(p.caveat_text);
    if (caveat) rows.push({ label: "Caveat", value: <span className="font-body">{caveat}</span> });
    // A placeholder number read as a target is exactly the failure the draft
    // stamp exists for, so it gets the same stamp rather than a "true".
    if (p.is_placeholder === true) {
      rows.push({
        label: "Status",
        value: (
          <span style={{ display: "inline-flex", gap: "var(--s-2)", alignItems: "center", flexWrap: "wrap" }}>
            <span className="status-stamp font-display" style={{ fontSize: "var(--fs-label)", padding: "1px var(--s-1)" }}>
              PLACEHOLDER
            </span>
            <span className="font-body text-muted" style={{ fontSize: "var(--fs-sm)" }}>
              Not a real target; the source marks this value as a placeholder.
            </span>
          </span>
        ),
      });
    }
  }

  if (rows.length === 0) return null;
  return (
    <Section title="Key facts">
      <dl style={{ display: "grid", gridTemplateColumns: "auto minmax(0, 1fr)", gap: "var(--s-2) var(--s-4)", margin: 0 }}>
        {rows.map((r) => (
          <Fragment key={r.label}>
            <dt>
              <DataLabel>{r.label}</DataLabel>
            </dt>
            <dd style={{ margin: 0 }}>{r.value}</dd>
          </Fragment>
        ))}
      </dl>
    </Section>
  );
}

const LABELS: Record<string, string> = {
  requirement_kind: "Kind",
  target_text: "Target",
  target_value: "Target (parsed)",
  unit: "Unit",
  comparator: "Comparator",
  is_deliverable: "Deliverable?",
  deliverable_name: "Deliverable",
  parsed_ok: "Parsed OK?",
  level_ordinal: "Level ordinal",
  level_code: "Level",
  level_name: "Level name",
  criterion_code: "Criterion",
  criterion_title: "Criterion title",
  metric_name: "Metric",
  scope: "Scope",
  value_numeric: "Value (parsed)",
  value_min: "Value min",
  value_max: "Value max",
  value_text: "Value",
  is_placeholder: "Placeholder value?",
  caveat_text: "Caveat",
  building_use_id: "Building use",
  target_year: "Target year",
  region_id: "Region",
  standard_id: "Standard",
  baseline_relative_pct: "Baseline relative %",
  body_md: "Body",
  legend_tokens: "Legend tokens",
  disclaimer: "Disclaimer",
  pattern_kind: "Pattern kind",
  code: "Code",
  name: "Name",
  term: "Term",
  definition: "Definition",
  category: "Category",
  gate: "Gate",
  reports_to: "Reports to",
  qualifications: "Qualifications",
  template_kind: "Template kind",
  engine: "Engine",
  slug: "Slug",
};

function PayloadTable({ itemType, payload }: { itemType: string; payload: Record<string, unknown> | null }) {
  if (!payload) return <p className="text-muted font-body">No {itemType} record found.</p>;

  // body_md is the main text at the top of the page; repeating it here is
  // the duplication this page was rebuilt to remove.
  const entries = Object.entries(payload).filter(
    ([k, v]) =>
      v !== null && v !== undefined && k !== "knowledge_item_id" && k !== "level_ordinal" && k !== "body_md",
  );
  if (entries.length === 0) return <p className="text-muted font-body">Empty payload.</p>;

  return (
    <div style={{ display: "grid", gridTemplateColumns: "auto minmax(0, 1fr)", gap: "var(--s-2) var(--s-4)" }}>
      {entries.map(([key, value]) => (
        <FieldRow key={key} label={LABELS[key] ?? key}>
          {key === "level_code" ? (
            <LevelBadge ordinal={(payload.level_ordinal as number) ?? null} code={value as string} />
          ) : (
            renderValue(value)
          )}
        </FieldRow>
      ))}
    </div>
  );
}

function FieldRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <>
      <DataLabel style={{ alignSelf: "center" }}>{label}</DataLabel>
      <div>{children}</div>
    </>
  );
}

function renderValue(value: unknown) {
  if (typeof value === "boolean") {
    return <Mono>{value ? "true" : "false"}</Mono>;
  }
  if (Array.isArray(value)) {
    return <Mono>{value.join(", ") || "—"}</Mono>;
  }
  if (typeof value === "object") {
    return <Mono>{JSON.stringify(value)}</Mono>;
  }
  return <Mono>{String(value)}</Mono>;
}
