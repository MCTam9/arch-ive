// Data access for the browse / item / matrix / ingest routes. Every function
// takes an accountId and runs inside withAccount() (lib/db.ts) so RLS scopes
// it correctly. Column lists are explicit and come from constants in this
// file: the app used to ask information_schema which columns existed on every
// request, to tolerate a `requirement.scope` column that never landed.
import type { PoolClient } from "pg";
import { withAccount } from "./db";
import { embedQuery, toVectorLiteral } from "./embed";

// item_type is a fixed Postgres enum (db/schema.sql) — safe to hardcode, and
// cheaper than round-tripping pg_enum on every facet-option request.
export const ITEM_TYPES = [
  "requirement",
  "benchmark",
  "guidance",
  "pattern",
  "template",
  "definition",
  "process_step",
  "role",
] as const;
export type ItemType = (typeof ITEM_TYPES)[number];

export type TaxonomyTerm = { id: string; label: string; n: number };
export type DocumentOption = {
  slug: string;
  title: string | null;
  doc_kind: string;
  n: number;
};

export type FacetOptions = {
  documents: DocumentOption[];
  topics: TaxonomyTerm[];
  scales: TaxonomyTerm[];
  levels: TaxonomyTerm[];
};

// One statement, not four. `Promise.all` over a single PoolClient is not
// parallelism — node-postgres sends one statement per connection at a time —
// so this used to cost four sequential round-trips, which with the function
// on one continent and the database on another was most of the browse page's
// latency.
//
// Each option also carries `n`, how many items actually carry it. Coverage is
// very uneven (topic tags 487 of 771 items, stage tags 10), and an option that
// can only ever return an empty list is worse than no option at all.
export async function getFacetOptions(accountId: string): Promise<FacetOptions> {
  return withAccount(accountId, async (client) => {
    const { rows } = await client.query<{ facets: FacetOptions }>(`
      WITH terms AS (
        -- Subtree counts, from v_term_item_count (db/schema.sql). Topic is an
        -- ltree hierarchy and selecting a parent filters by the whole subtree,
        -- so a direct count on a parent promises 17 and delivers 53. The
        -- correlated subquery that said so was written out here, again in
        -- getHomeSummary, and a third time as the filter in
        -- listKnowledgeItems -- three copies that had to be kept in step by
        -- hand. The view is built from the same subtree join the filter now
        -- calls, so the advertised count and the result cannot disagree, and
        -- it excludes rejected items for the same reason browse does.
        SELECT taxonomy_id, term_id AS id, label, path, ordinal,
               item_count AS n
          FROM v_term_item_count
         WHERE taxonomy_id IN ('topic', 'scale', 'level')
      ), docs AS (
        SELECT sd.slug, sd.title, sd.doc_kind::text AS doc_kind,
               count(ki.id)::int AS n
          FROM source_document sd
          LEFT JOIN knowledge_item ki ON ki.document_id = sd.id
         WHERE sd.is_current
         GROUP BY sd.slug, sd.title, sd.doc_kind
      )
      SELECT json_build_object(
        'documents', coalesce((
          SELECT json_agg(json_build_object(
                   'slug', slug, 'title', title, 'doc_kind', doc_kind, 'n', n)
                 ORDER BY slug) FROM docs), '[]'::json),
        'topics', coalesce((
          SELECT json_agg(json_build_object('id', id, 'label', label, 'n', n)
                 ORDER BY path NULLS LAST, ordinal)
            FROM terms WHERE taxonomy_id = 'topic'), '[]'::json),
        'scales', coalesce((
          SELECT json_agg(json_build_object('id', id, 'label', label, 'n', n)
                 ORDER BY ordinal)
            FROM terms WHERE taxonomy_id = 'scale'), '[]'::json),
        'levels', coalesce((
          SELECT json_agg(json_build_object('id', id, 'label', label, 'n', n)
                 ORDER BY ordinal)
            FROM terms WHERE taxonomy_id = 'level'), '[]'::json)
      ) AS facets
    `);
    return rows[0].facets;
  });
}

export type HomeSummary = {
  topics: TaxonomyTerm[];
  itemTypes: { id: string; n: number }[];
  totals: { items: number; documents: number; pages: number; figures: number };
};

// The home page in one round-trip, for the same reason getFacetOptions is one
// statement -- and more so: this is the page that wakes the database from idle
// on the free tier, so it is the one whose latency a visitor actually feels.
//
// Two dimensions, deliberately. Topic has the breadth (11 top-level terms) but
// covers only 487 of 771 items, so a topic grid on its own silently hides the
// rest -- most of one large document, which carries scale and building-use
// tags but no topic. item_type is on the row itself, so every item has exactly
// one and the second row closes the gap. Both map 1:1 onto filters that
// already exist, so a tile is just a browse URL.
export async function getHomeSummary(accountId: string): Promise<HomeSummary> {
  return withAccount(accountId, async (client) => {
    const { rows } = await client.query<{ summary: HomeSummary }>(`
      WITH tops AS (
        -- The same subtree counts the browse facets show, out of the same
        -- view. A tile here is a browse URL, so the number on the tile and
        -- the number the filter returns have to be one number, not two
        -- expressions that agree today.
        SELECT term_id AS id, label, ordinal, path, item_count AS n
          FROM v_term_item_count
         WHERE taxonomy_id = 'topic' AND parent_id IS NULL
      )
      SELECT json_build_object(
        'topics', coalesce((
          SELECT json_agg(json_build_object('id', id, 'label', label, 'n', n)
                 ORDER BY n DESC, ordinal)
            FROM tops WHERE n > 0), '[]'::json),
        'itemTypes', coalesce((
          SELECT json_agg(t ORDER BY (t->>'n')::int DESC)
            FROM (
              SELECT json_build_object('id', item_type::text, 'n', count(*)::int) AS t
                FROM v_retrievable_item GROUP BY item_type
            ) s), '[]'::json),
        'totals', json_build_object(
          'items',     (SELECT count(*)::int FROM v_retrievable_item),
          -- Source material, not retrievable content -- no tile links pages or
          -- documents to a filtered list, so these two stay on the base
          -- tables rather than the retrieval-policy views.
          'documents', (SELECT count(*)::int FROM source_document WHERE is_current),
          'pages',     (SELECT count(*)::int FROM source_page),
          -- Same view the search reads (v_retrievable_chunk), so this count
          -- cannot drift from what the index holds -- the arithmetic that used
          -- to justify 784 by hand (898 described, 1,763 assets, 114
          -- decorative) was a second copy of a rule the view already states.
          'figures',   (SELECT count(*)::int FROM v_retrievable_chunk WHERE asset_id IS NOT NULL)
        )
      ) AS summary
    `);
    return rows[0].summary;
  });
}

export type BrowseResults = {
  items: BrowseItem[];
  total: number;
  /** How many page and figure matches an item-only facet hid. Counted in the
   *  same statement as the results, so the sentence the page prints is never a
   *  guess. */
  suppressed: number;
  kindCounts: Partial<Record<ResultKind, number>>;
  /** Whether the vector leg contributed any results. False when there was no
   *  query, when the embedding model could not load, or when nothing in scope
   *  has an embedding -- in each case the ranking was keywords alone, and the
   *  page says so rather than leaving the reader to wonder why a
   *  loosely-worded question found nothing. */
  semantic: boolean;
};

export type PageAsset = {
  id: string;
  image_key: string | null;
  /** [x0, y0, x1, y1] in PDF points, top-left origin — the same space as the
   *  page's width_pt/height_pt, so an overlay is four percentages. */
  bbox: number[] | null;
  vlm_description: string | null;
  vlm_model: string | null;
};

export type SourcePageDetail = {
  id: string;
  page_index: number;
  printed_page_label: string | null;
  text: string | null;
  page_image_key: string | null;
  width_pt: number | null;
  height_pt: number | null;
  content_status: string;
  document_slug: string;
  document_title: string | null;
  assets: PageAsset[];
};

/** One page, its scan and the figures on it.
 *
 *  Search can return a page's raw text or a figure's description, and neither
 *  is a knowledge_item, so neither has an /item/[id] to land on. This is where
 *  they go: the scan is the answer to "where did that come from", and for a
 *  figure it is the only way to check a generated description against the
 *  thing it describes.
 */
export async function getSourcePage(
  accountId: string,
  pageId: string,
): Promise<SourcePageDetail | null> {
  return withAccount(accountId, async (client) => {
    const { rows } = await client.query<SourcePageDetail>(
      `SELECT p.id::text, p.page_index, p.printed_page_label, p.text,
              p.page_image_key, p.width_pt::float8, p.height_pt::float8,
              p.content_status::text AS content_status,
              d.slug AS document_slug, d.title AS document_title,
              coalesce((
                SELECT json_agg(json_build_object(
                         'id', a.id::text, 'image_key', a.image_key,
                         'bbox', a.bbox, 'vlm_description', a.vlm_description,
                         'vlm_model', a.vlm_model)
                       ORDER BY a.bbox[2], a.bbox[1])
                  FROM source_asset a
                 WHERE a.page_id = p.id AND a.image_key IS NOT NULL
              ), '[]'::json) AS assets
         FROM source_page p
         JOIN source_document d ON d.id = p.document_id
        WHERE p.id = $1`,
      [pageId],
    );
    return rows[0] ?? null;
  });
}

export type BrowseFilters = {
  documentSlug?: string;
  itemType?: string;
  topicId?: string;
  scaleId?: string;
  levelId?: string;
  q?: string;
};

/** 'item' is an extracted knowledge_item; 'page' is the raw text of a page no
 *  item was extracted from; 'figure' is a model-written description of a
 *  cropped figure. The last one is not something the document says, which is
 *  why it carries its model with it wherever it is rendered. */
export type ResultKind = "item" | "page" | "figure";

export type BrowseItem = {
  id: string;
  kind: ResultKind;
  /** figure only -- the asset whose description this is */
  asset_id?: string | null;
  /** figure only -- provenance, and the reason the card must stamp it */
  vlm_model?: string | null;
  /** page and figure -- where the result lives, for the /page/[id] link */
  page_id?: string | null;
  item_type: string;
  title: string | null;
  statement: string | null;
  summary: string | null;
  /** The status to stamp the card with: the chunk's own placeholder status
   *  when it has one, otherwise the item's. A figure description on a page
   *  marked 'wip' is work in progress even though its own column says 'real'. */
  content_status: string;
  review_status: string;
  /** Whether anything about this result is lorem/template/wip/draft. Browse
   *  labels placeholder content rather than hiding it -- only `rejected` is
   *  excluded, and the view does that. */
  is_placeholder?: boolean;
  document_slug: string;
  document_title: string | null;
  doc_kind: string;
  page_index: number | null;
  printed_page_label: string | null;
  /** Relevance, only when a query was given. Null in document order. */
  score: number | null;
  /** The matching chunk text with [[…]] around the hits. */
  snippet: string | null;
  total?: number;
};

export const BROWSE_PAGE_SIZE = 25;

/** Browse results: ranked when there is a query, document order when not.
 *
 *  The search box used to run `title ILIKE '%q%' OR statement ILIKE ... OR
 *  summary ILIKE ...` and then sort alphabetically by document slug — so
 *  typing changed which rows appeared but never which came first, and body
 *  text that lives in `chunk` and not in those three columns was unfindable.
 *
 *  This ranks against the GIN-indexed `chunk.tsv`, the same index
 *  `tools/search.py` uses. Three legs, each tried only when the one before it
 *  found nothing, all inside a single statement:
 *
 *    1. `websearch_to_tsquery` — phrases, negation, stemming.
 *    2. OR-of-lexemes. Measured on this corpus: "embodied carbon 2030" matches
 *       0 chunks under AND and 95 under OR, because no single chunk contains
 *       all three terms. Without this fallback most real queries return
 *       nothing, which is how a search feature comes to look broken.
 *    3. ILIKE, which is the only leg that finds a code fragment or a prefix
 *       that no tsquery will lex.
 *
 *  Those three legs together are the lexical leg. Beside it runs a vector
 *  leg: the query embedded by lib/embed.ts with the same bge-small model that
 *  embedded the corpus, nearest 200 chunks by cosine. The two are fused per
 *  chunk by reciprocal rank fusion, k = 60, as `tools/search.py` does -- that
 *  is what lets a loosely-worded question find a passage that shares none of
 *  its words. If the model cannot load, the vector leg is skipped, the result
 *  says `semantic: false`, and the page labels the ranking keyword-only.
 *  RRF keeps the lexical leg's own order among lexical-only results, so the
 *  fusion never reorders two keyword matches that the vector leg missed.
 *
 *  A search reaches all three kinds of chunk: the 771 derived from knowledge
 *  items, the 398 derived from pages no item was extracted from, and the 784
 *  figure descriptions. It used to inner-join knowledge_item, which excluded
 *  the last two -- so a benchmark table that exists only as a picture could
 *  not be found by searching for the numbers in it. The unfiltered list is
 *  still items only: it is a catalogue of what was extracted, and the facet
 *  counts beside it describe exactly that.
 *
 *  Both paths read a retrieval-policy view rather than the base tables, so
 *  what a reader may be shown is decided once, in db/schema.sql, where
 *  tools/search.py and tools/mcp_server.py read the same answer. What that
 *  buys here: rejected items are gone from browse and from search, and the
 *  page-text floor is enforced without this file restating it. What it
 *  deliberately does not do is hide placeholder content -- the web shows it
 *  with its status stamped on the card, which is the only way a reviewer
 *  finds it. MCP takes the opposite default from the same columns.
 */
export async function listKnowledgeItems(
  accountId: string,
  filters: BrowseFilters,
  opts: { limit?: number; offset?: number } = {},
): Promise<BrowseResults> {
  const limit = Math.min(opts.limit ?? BROWSE_PAGE_SIZE, 100);
  const offset = Math.max(opts.offset ?? 0, 0);
  // Outside the transaction: the first call in an instance loads the model,
  // and a connection should not sit checked out while it does.
  let queryVector: string | null = null;
  if (filters.q) {
    try {
      queryVector = toVectorLiteral(await embedQuery(filters.q));
    } catch (err) {
      console.error("listKnowledgeItems: embedding failed, searching by keyword only", err);
    }
  }
  return withAccount(accountId, async (client) => {
    const conditions: string[] = [];
    const params: unknown[] = [];
    const push = (sql: string, value: unknown) => {
      params.push(value);
      conditions.push(sql.replace("?", `$${params.length}`));
    };

    // Document is the only filter that means anything for all three kinds --
    // every chunk has a document_id. The other four hang off knowledge_item
    // and item_term, and a page or figure chunk cannot satisfy them or fail
    // them; the predicate is simply undefined for it. So they are tracked
    // separately: applied as a predicate for items, and counted as a
    // suppression for everything else, which the page then says out loud.
    const itemOnly: string[] = [];
    const pushItemOnly = (sql: string, value: unknown) => {
      params.push(value);
      itemOnly.push(sql.replace("?", `$${params.length}`));
    };

    // Unqualified column names, on purpose: v_retrievable_item and
    // v_retrievable_chunk both expose `document_slug`, `item_type` and
    // `knowledge_item_id`, so one predicate string is valid against the
    // unranked path and the ranked one alike -- which is the same reason
    // tools/search.py takes its item column as a parameter.
    if (filters.documentSlug) push("document_slug = ?", filters.documentSlug);
    // coalesce is load-bearing. A page or figure chunk has no item_type, so
    // the bare comparison is NULL for it, `NOT ok` on a NULL is NULL, and the
    // `suppressed` CTE never counted it: filtering browse by item type hid
    // every page and figure match *and* reported `suppressed: 0` -- the one
    // count whose whole job is to explain that disappearance. item_has_term()
    // is deliberately non-strict for the same reason (db/schema.sql).
    if (filters.itemType)
      pushItemOnly("coalesce(item_type = ?::item_type, false)", filters.itemType);
    // A term matches its whole ltree subtree -- choosing a top-level topic
    // used to return only the items tagged on the parent itself, 17 of 53.
    // That rule is written once now, in item_has_term(); tools/search.py calls
    // the same function. The hand-copied EXISTS that used to sit here drifted
    // from the Python one twice (fdd3448, then 115e851 fixing it again here).
    if (filters.topicId) pushItemOnly("item_has_term(knowledge_item_id, ?)", filters.topicId);
    if (filters.scaleId) pushItemOnly("item_has_term(knowledge_item_id, ?)", filters.scaleId);
    if (filters.levelId) pushItemOnly("item_has_term(knowledge_item_id, ?)", filters.levelId);

    // The unranked path lists items and nothing else, so there the two sets
    // are simply concatenated -- no kind can be suppressed from a list that
    // only ever held one.
    const allConditions = [...conditions, ...itemOnly];
    const where = allConditions.length ? `WHERE ${allConditions.join(" AND ")}` : "";

    if (!filters.q) {
      params.push(limit, offset);
      // v_retrievable_item, not knowledge_item: the view already excludes
      // rejected rows and carries the document columns and the item's first
      // citation (one LATERAL ... LIMIT 1, so a four-page item is still one
      // row). The document join and the citation LATERAL that stood here were
      // that view, restated.
      const { rows } = await client.query(
        `SELECT id, item_type::text AS item_type, title, statement, summary,
                content_status::text AS content_status,
                review_status::text AS review_status,
                document_slug, document_title, doc_kind::text AS doc_kind,
                page_index, printed_page_label,
                'item'::text AS kind, is_placeholder,
                NULL::float8 AS score, NULL::text AS snippet,
                count(*) OVER ()::int AS total
           FROM v_retrievable_item
           ${where}
          ORDER BY document_slug, item_type, title NULLS LAST
          LIMIT $${params.length - 1} OFFSET $${params.length}`,
        params,
      );
      const total = rows[0]?.total ?? 0;
      return {
        items: rows as BrowseItem[],
        total,
        suppressed: 0,
        kindCounts: { item: total },
        semantic: false,
      };
    }

    // The document predicate has to apply inside the ranking legs, not after
    // them: rank-then-filter would return an empty page whenever the top
    // matches happened to miss the chosen document.
    params.push(filters.q);
    const q = `$${params.length}`;
    params.push(`%${filters.q}%`);
    const like = `$${params.length}`;
    params.push(queryVector);
    const vec = `$${params.length}::vector`;
    params.push(limit, offset);
    const limitP = `$${params.length - 1}`;
    const offsetP = `$${params.length}`;

    // Only the document predicate narrows the base set; the item-only ones
    // ride along as `ok` so what they hide can still be counted. The
    // page-text floor used to be ANDed in here, which meant this list was
    // never empty -- it is now, whenever no document is chosen, so a bare
    // `WHERE` is a syntax error waiting to happen.
    const baseWhere = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
    const itemOk = itemOnly.length ? `(${itemOnly.join(" AND ")})` : "true";

    const { rows } = await client.query(
      `
      WITH base AS (
        SELECT c.chunk_id, c.tsv, c.embedding, c.text, c.document_id, c.page_from,
               c.knowledge_item_id AS item_id, c.asset_id,
               -- What counts as one result. An item groups all of its chunks;
               -- a figure is its own; a page groups the windows it was split
               -- into, so a long page returns once, scored by its best window,
               -- instead of flooding the list with its own fragments.
               -- Grouping used to be on item_id alone, which gave a chunk with
               -- no item nowhere to live -- not filtered out, simply keyless.
               coalesce(c.knowledge_item_id::text, c.asset_id::text,
                        c.document_id::text || ':' || c.page_from) AS result_id,
               -- The view's own verdict, not a CASE rebuilt here. Same three
               -- kinds MCP names.
               c.result_kind AS kind,
               -- Carried, not filtered on. The web SHOWS placeholder content
               -- with its status stamped on the card -- that is what makes a
               -- reviewer able to find it. Only 'rejected' is excluded, and
               -- v_retrievable_chunk has already done that, along with the
               -- page-text floor.
               c.is_placeholder, c.placeholder_status,
               -- Non-items can never satisfy an item-only facet. Carried as a
               -- flag rather than a WHERE so the ones it hides can be counted.
               ${itemOk} AS ok
          FROM v_retrievable_chunk c
         ${baseWhere}
      ),
      -- OR-of-lexemes, built in SQL so there is no client-side tokenising to
      -- keep in step with the 'english' dictionary.
      or_query AS (
        SELECT NULLIF(string_agg(lexeme, ' | '), '')::tsquery AS tsq
          FROM unnest(to_tsvector('english', ${q})) AS lexeme
      ),
      fts AS (
        SELECT b.*, ts_rank(b.tsv, websearch_to_tsquery('english', ${q})) AS rank
          FROM base b
         WHERE b.tsv @@ websearch_to_tsquery('english', ${q})
      ),
      fts_or AS (
        SELECT b.*, ts_rank(b.tsv, o.tsq) AS rank
          FROM base b CROSS JOIN or_query o
         WHERE NOT EXISTS (SELECT 1 FROM fts)
           AND o.tsq IS NOT NULL AND b.tsv @@ o.tsq
      ),
      literal AS (
        SELECT b.*, 0.0::float4 AS rank
          FROM base b
         WHERE NOT EXISTS (SELECT 1 FROM fts)
           AND NOT EXISTS (SELECT 1 FROM fts_or)
           AND b.text ILIKE ${like}
      ),
      lexical AS (
        SELECT chunk_id, rank FROM fts
        UNION ALL SELECT chunk_id, rank FROM fts_or
        UNION ALL SELECT chunk_id, rank FROM literal
      ),
      lexical_ranked AS (
        SELECT chunk_id, row_number() OVER (ORDER BY rank DESC, chunk_id) AS rnk,
               true AS lexical
          FROM lexical
      ),
      -- Nearest 200 by cosine distance, the same cut tools/search.py makes.
      -- A scan of the base set rather than the HNSW index: the base set is a
      -- filtered view, and at a few thousand chunks the scan is cheap. A NULL
      -- vector (the model did not load) leaves this leg empty and the search
      -- purely lexical.
      vector_ranked AS (
        SELECT chunk_id, row_number() OVER (ORDER BY dist, chunk_id) AS rnk,
               false AS lexical
          FROM (SELECT b.chunk_id, b.embedding <=> ${vec} AS dist
                  FROM base b
                 WHERE ${vec} IS NOT NULL AND b.embedding IS NOT NULL
                 ORDER BY dist, b.chunk_id
                 LIMIT 200) v
      ),
      -- Reciprocal rank fusion, k = 60. float8 so pg hands back a number,
      -- not the string it uses for numeric. RRF scores tie by construction:
      -- the best keyword match and the nearest vector both score 1/61 when
      -- each is found by one leg only. \`lexical\` breaks that tie toward the
      -- chunk that contains the words asked for, which is the one a reader
      -- typing an exact term means.
      fused AS (
        SELECT chunk_id, sum(1.0 / (60 + rnk))::float8 AS rank,
               bool_or(lexical) AS lexical
          FROM (SELECT * FROM lexical_ranked UNION ALL SELECT * FROM vector_ranked) r
         GROUP BY chunk_id
      ),
      hits AS (
        SELECT b.*, f.rank, f.lexical FROM base b JOIN fused f USING (chunk_id)
      ),
      -- One row per result, scored by its best chunk. max(), not sum(): summing
      -- would rank a long item above a precise one for being long.
      per_result AS (
        SELECT result_id, item_id, asset_id, kind, document_id, ok,
               max(rank) AS score,
               bool_or(lexical) AS lexical,
               -- Aggregates, never GROUP BY keys. Chunk-level status varies
               -- within one item -- a figure description sitting on a WIP page
               -- is a placeholder, the item text beside it is not -- and
               -- grouping on the status would split that one item into two
               -- result rows, each with half its chunks.
               bool_or(is_placeholder) AS is_placeholder,
               (array_agg(placeholder_status)
                  FILTER (WHERE placeholder_status IS NOT NULL))[1] AS placeholder_status,
               (array_agg(text      ORDER BY rank DESC))[1] AS best_text,
               (array_agg(page_from ORDER BY rank DESC))[1] AS page_from
          FROM hits
         GROUP BY result_id, item_id, asset_id, kind, document_id, ok
      ),
      suppressed AS (
        SELECT count(*)::int AS n FROM per_result WHERE NOT ok AND kind <> 'item'
      ),
      kinds AS (
        SELECT coalesce(json_object_agg(kind, n), '{}'::json) AS counts
          FROM (SELECT kind, count(*)::int AS n FROM per_result WHERE ok GROUP BY kind) s
      ),
      page AS (
        SELECT p.*, count(*) OVER ()::int AS total
          FROM per_result p
         WHERE p.ok
         ORDER BY p.score DESC, p.lexical DESC, p.result_id
         LIMIT ${limitP} OFFSET ${offsetP}
      )
      SELECT pg.result_id AS id,
             pg.kind,
             pg.asset_id::text AS asset_id,
             sp.id::text AS page_id,
             a.vlm_model,
             -- The card's type label. A page or figure has no item_type and
             -- must not borrow one, so it shows what it is instead.
             coalesce(ki.item_type::text, pg.kind) AS item_type,
             ki.title, ki.statement, ki.summary,
             -- The chunk's verdict first, the item's column second. 141 figure
             -- chunks carry content_status 'real' while sitting on a page
             -- marked 'wip', and reading the item's column alone renders a
             -- description of unfinished work as finished fact. The card is
             -- stamped, not withheld -- see the base CTE.
             coalesce(pg.placeholder_status::text, ki.content_status::text, 'real')
               AS content_status,
             ki.review_status::text AS review_status,
             pg.is_placeholder,
             d.slug AS document_slug, d.title AS document_title,
             d.doc_kind::text AS doc_kind,
             coalesce(ki.page_index, sp.page_index) AS page_index,
             coalesce(ki.printed_page_label, sp.printed_page_label) AS printed_page_label,
             pg.score, pg.total, sup.n AS suppressed, kc.counts AS kind_counts,
             -- Whether the vector leg found anything at all. A query vector
             -- is not enough: against a database whose chunk.embedding is
             -- empty the leg returns nothing, and the header must not then
             -- claim the ranking used meaning.
             (SELECT count(*) FROM vector_ranked)::int AS vector_hits,
             -- StartSel/StopSel are plain markers, split in the page. Returning
             -- HTML here would mean dangerouslySetInnerHTML on corpus text.
             ts_headline('english', pg.best_text,
                         websearch_to_tsquery('english', ${q}),
                         'MaxFragments=1,MaxWords=28,MinWords=10,StartSel=[[,StopSel=]]') AS snippet
        -- The counts drive, the page hangs off them. Backwards-looking, and
        -- deliberate: the suppressed and kinds CTEs always return exactly one
        -- row, so this statement does too even when nothing matched -- and
        -- "nothing matched, because your topic filter hid 4 figures" is
        -- precisely the case where that sentence is worth reading. Driving
        -- from the page CTE would return zero rows and lose the explanation,
        -- which is the one message that page most needs. The price
        -- is one phantom row when the page is empty, dropped in the caller.
        FROM suppressed sup
        CROSS JOIN kinds kc
        LEFT JOIN page pg ON true
        -- The browse surface, not the table: it brings the item's first
        -- citation with it, so the citation LATERAL that used to hang off the
        -- bottom of this statement is gone. source_document stays because a
        -- page or figure result has no item to carry it.
        LEFT JOIN v_retrievable_item ki ON ki.id = pg.item_id
        LEFT JOIN source_document d ON d.id = pg.document_id
        LEFT JOIN source_asset a ON a.id = pg.asset_id
        LEFT JOIN source_page sp
               ON sp.document_id = pg.document_id AND sp.page_index = pg.page_from
       ORDER BY pg.score DESC, pg.lexical DESC, pg.result_id
      `,
      params,
    );
    return {
      items: rows.filter((r) => r.id !== null) as BrowseItem[],
      total: rows[0]?.total ?? 0,
      suppressed: rows[0]?.suppressed ?? 0,
      kindCounts: rows[0]?.kind_counts ?? {},
      semantic: (rows[0]?.vector_hits ?? 0) > 0,
    };
  });
}

// ── item detail ────────────────────────────────────────────────────────

const SUBTYPE_TABLES: Record<ItemType, { table: string; columns: string[] }> = {
  requirement: {
    table: "requirement",
    columns: [
      "requirement_kind",
      "criterion_id",
      "rating_level_id",
      "metric_id",
      "target_value",
      "target_text",
      "unit_id",
      "comparator",
      "is_deliverable",
      "deliverable_name",
      "parsed_ok",
    ],
  },
  benchmark: {
    table: "benchmark",
    columns: [
      "metric_id",
      "value_numeric",
      "value_min",
      "value_max",
      "value_text",
      "unit_id",
      "comparator",
      "is_placeholder",
      "caveat_text",
      "building_use_id",
      "target_year",
      "region_id",
      "standard_id",
      "baseline_relative_pct",
    ],
  },
  guidance: {
    table: "guidance",
    columns: ["body_md", "figure_ids", "legend_tokens", "disclaimer"],
  },
  pattern: {
    table: "pattern",
    columns: ["pattern_kind", "code", "name", "parent_pattern_id", "attributes"],
  },
  definition: { table: "definition", columns: ["term", "definition", "category"] },
  process_step: {
    table: "process_step",
    columns: ["code", "ordinal", "gate", "responsible_role_id"],
  },
  role: {
    table: "role",
    columns: ["code", "name", "reports_to", "qualifications"],
  },
  template: {
    table: "template",
    columns: ["template_kind", "engine", "slug"],
  },
};

export type ItemDetail = {
  id: string;
  item_type: string;
  title: string | null;
  statement: string | null;
  summary: string | null;
  content_status: string;
  review_status: string;
  document_slug: string;
  document_title: string | null;
  doc_kind: string;
  node_title: string | null;
  node_code: string | null;
  payload: Record<string, unknown> | null;
  citations: {
    /** Null when the cited page has no source_page row (no render). */
    page_id: string | null;
    page_index: number | null;
    printed_page_label: string | null;
    document_slug: string;
    document_title: string | null;
    page_image_key: string | null;
    width_pt: number | null;
    height_pt: number | null;
  }[];
  terms: { id: string; taxonomy_id: string; label: string }[];
  // per-scope applicability (e.g. "Design-Build Contractor", "Main
  // Contractor") for requirement items — see requirement_scope /
  // requirement_scope_applicability in db/schema.sql. Populated only when
  // those tables exist (tableExists() guard below) and carry rows for this
  // item; otherwise empty, never an error.
  scopes: { title: string; code: string | null; applies: boolean; target_text: string | null; note: string | null }[];
  /** Every figure on a page this item cites, in page then reading order.
   *  Linked by page rather than by guidance.figure_ids, which is empty for
   *  every guidance item in the corpus -- the page is the only link the
   *  extractor actually recorded. */
  figures: ItemFigure[];
  /** The item's doc_node and its ancestors, root first -- the breadcrumb.
   *  Empty when the item has no node. node_code/node_title above are its
   *  last element, kept because other readers already use them. */
  section_path: { code: string | null; title: string | null }[];
};

export type ItemFigure = {
  id: string;
  page_id: string;
  page_index: number;
  printed_page_label: string | null;
  code: string | null;
  caption: string | null;
  vlm_description: string | null;
  vlm_model: string | null;
  image_key: string | null;
  /** [x0, y0, x1, y1] in PDF points, top-left origin, as on PageAsset. */
  bbox: number[] | null;
};

/** Reads knowledge_item, not v_retrievable_item, deliberately: this is a
 *  direct link by id and a rejected item must still render, because the review
 *  queue links straight to /item/[id]. MCP's get_citation reads the base table
 *  for the same reason. */
export async function getKnowledgeItem(
  accountId: string,
  id: string,
): Promise<ItemDetail | null> {
  return withAccount(accountId, async (client) => {
    const base = await client.query(
      `
      SELECT ki.id, ki.item_type::text AS item_type, ki.title, ki.statement, ki.summary,
             ki.content_status::text AS content_status, ki.review_status::text AS review_status,
             d.slug AS document_slug, d.title AS document_title, d.doc_kind::text AS doc_kind,
             n.title AS node_title, n.code AS node_code
      FROM knowledge_item ki
      JOIN source_document d ON d.id = ki.document_id
      LEFT JOIN doc_node n ON n.id = ki.node_id
      WHERE ki.id = $1
      `,
      [id],
    );
    const row = base.rows[0];
    if (!row) return null;

    const itemType = row.item_type as ItemType;
    let payload: Record<string, unknown> | null = null;

    if (itemType === "requirement") {
      const { rows } = await client.query(
        `
        SELECT r.requirement_kind::text AS requirement_kind, r.target_text, r.target_value,
               u.symbol AS unit, r.comparator::text AS comparator, r.is_deliverable,
               r.deliverable_name, r.parsed_ok,
               rl.ordinal AS level_ordinal, rl.code AS level_code, rl.name AS level_name,
               c.code AS criterion_code, coalesce(c.title_primary, c.title_alt) AS criterion_title,
               m.name AS metric_name
        FROM requirement r
        LEFT JOIN unit u ON u.id = r.unit_id
        LEFT JOIN rating_level rl ON rl.id = r.rating_level_id
        LEFT JOIN criterion c ON c.id = r.criterion_id
        LEFT JOIN metric m ON m.id = r.metric_id
        WHERE r.knowledge_item_id = $1
        `,
        [id],
      );
      payload = rows[0] ?? null;
    } else if (itemType === "benchmark") {
      const { rows } = await client.query(
        `
        SELECT b.value_numeric, b.value_min, b.value_max, b.value_text,
               u.symbol AS unit, b.comparator::text AS comparator, b.is_placeholder,
               b.caveat_text, b.building_use_id, b.target_year, b.region_id,
               b.standard_id, b.baseline_relative_pct, m.name AS metric_name
        FROM benchmark b
        LEFT JOIN unit u ON u.id = b.unit_id
        LEFT JOIN metric m ON m.id = b.metric_id
        WHERE b.knowledge_item_id = $1
        `,
        [id],
      );
      payload = rows[0] ?? null;
    } else {
      // Column lists come from the constant above, not from
      // information_schema. The old version asked the database which columns
      // existed on every item page — two `information_schema` probes on every
      // cold lambda — to tolerate a `requirement.scope` column that was never
      // added and never will be: the scope dimension landed as the
      // requirement_scope / requirement_scope_applicability tables instead.
      // If a column is ever added, add it here in the same change.
      const subtype = SUBTYPE_TABLES[itemType];
      if (subtype) {
        const cols = subtype.columns.map((c) => `t.${c}`).join(", ");
        const { rows } = await client.query(
          `SELECT ${cols} FROM ${subtype.table} t WHERE t.knowledge_item_id = $1`,
          [id],
        );
        payload = rows[0] ?? null;
      }
    }

    const citations = await client.query(
      // The scan comes along with the citation: this used to render only in
      // the review queue, so deciding an item was also the act of hiding the
      // page it was extracted from.
      `SELECT p.id::text AS page_id, c.page_index, c.printed_page_label, d.slug AS document_slug,
              d.title AS document_title,
              p.page_image_key, p.width_pt, p.height_pt
       FROM citation c
       JOIN source_document d ON d.id = c.document_id
       LEFT JOIN source_page p
              ON p.document_id = c.document_id AND p.page_index = c.page_index
       WHERE c.knowledge_item_id = $1
       ORDER BY c.page_index NULLS LAST`,
      [id],
    );

    const terms = await client.query(
      // tt.id comes along so the item page can link each facet back into a
      // filtered browse — the chips used to be inert text.
      `SELECT tt.id, tt.taxonomy_id, tt.label
       FROM item_term it JOIN taxonomy_term tt ON tt.id = it.term_id
       WHERE it.knowledge_item_id = $1
       ORDER BY tt.taxonomy_id`,
      [id],
    );

    // No tableExists() guard: requirement_scope_applicability is in
    // db/schema.sql and on every database. The guard was a round trip whose
    // answer was always yes.
    let scopes: ItemDetail["scopes"] = [];
    if (itemType === "requirement") {
      const { rows } = await client.query(
        `SELECT rs.title, rs.code, rsa.applies, rsa.target_text, rsa.note
         FROM requirement_scope_applicability rsa
         JOIN requirement_scope rs ON rs.id = rsa.scope_id
         WHERE rsa.knowledge_item_id = $1
         ORDER BY rs.ordinal, rs.title`,
        [id],
      );
      scopes = rows;
    }

    const figures = await client.query<ItemFigure>(
      // EXISTS rather than a join on citation: an item can cite the same page
      // twice, and a join would show each figure on it twice.
      //
      // bbox is cast to float8[] because pg hands numeric[] back as strings;
      // getSourcePage gets numbers by going through json_agg, which this
      // query does not.
      //
      // Reading order is top-to-bottom, then left-to-right: bbox[2] is y0 and
      // bbox[1] is x0 (Postgres arrays are 1-based), the same order
      // getSourcePage uses. An asset with neither an image nor a description
      // is dropped -- about half the table is decorative rules and logos the
      // extractor saw and the describer skipped, and a figure card with
      // nothing in it is noise.
      `SELECT a.id::text AS id, p.id::text AS page_id, p.page_index,
              p.printed_page_label, a.code, a.caption,
              a.vlm_description, a.vlm_model, a.image_key,
              a.bbox::float8[] AS bbox
         FROM source_page p
         JOIN source_asset a ON a.page_id = p.id
        WHERE EXISTS (SELECT 1 FROM citation c
                       WHERE c.knowledge_item_id = $1
                         AND c.document_id = p.document_id
                         AND c.page_index = p.page_index)
          AND (a.image_key IS NOT NULL OR a.vlm_description IS NOT NULL)
        ORDER BY p.page_index, a.bbox[2] NULLS LAST, a.bbox[1] NULLS LAST, a.id`,
      [id],
    );

    const sectionPath = await client.query<{ code: string | null; title: string | null }>(
      // parent_id, not the ltree path. path is built from slugged titles, not
      // ids, and 37 (document, path) pairs in the corpus are shared by two
      // different nodes -- an ancestor lookup by path prefix would pick up
      // the wrong sibling's parent. parent_id is unambiguous. The depth cap
      // only exists so a cycle written by a bad ingest ends the query rather
      // than the request.
      `WITH RECURSIVE up AS (
         SELECT n.id, n.parent_id, n.code, n.title, 0 AS depth
           FROM knowledge_item ki
           JOIN doc_node n ON n.id = ki.node_id
          WHERE ki.id = $1
         UNION ALL
         SELECT n.id, n.parent_id, n.code, n.title, up.depth + 1
           FROM doc_node n
           JOIN up ON n.id = up.parent_id
          WHERE up.depth < 32
       )
       SELECT code, title FROM up ORDER BY depth DESC`,
      [id],
    );

    return {
      ...row,
      payload,
      citations: citations.rows,
      terms: terms.rows,
      scopes,
      figures: figures.rows,
      section_path: sectionPath.rows,
    } as ItemDetail;
  });
}

export type MatchedPassage = {
  snippet: string;
  /** The source_page row, so the passage can link to its page view. Null
   *  when the chunk's page was never rendered into source_page. */
  page_id: string | null;
  page_index: number | null;
  printed_page_label: string | null;
};

/** The passage of one item that best matches a search, for the item page to
 *  open on when it is reached from a result.
 *
 *  Ranked the way listKnowledgeItems ranks, restricted to this item's chunks:
 *  websearch tsquery, then OR-of-lexemes, then ILIKE as the lexical leg; the
 *  query embedding as the vector leg; fused by RRF k = 60 with ties going to
 *  the lexical hit. If it ranked any other way, the passage highlighted here
 *  could disagree with the snippet on the card the reader just clicked.
 *
 *  Reads v_retrievable_chunk, so a rejected item has no passage -- consistent
 *  with search, which would never have linked to it with a query.
 */
export async function getMatchedPassage(
  accountId: string,
  itemId: string,
  q: string,
): Promise<MatchedPassage | null> {
  const query = q.trim();
  if (!query) return null;
  // Outside the transaction, for the same reason as listKnowledgeItems: a
  // cold model load should not hold a connection checked out.
  let queryVector: string | null = null;
  try {
    queryVector = toVectorLiteral(await embedQuery(query));
  } catch (err) {
    console.error("getMatchedPassage: embedding failed, matching by keyword only", err);
  }
  return withAccount(accountId, async (client) => {
    const { rows } = await client.query<MatchedPassage>(
      `
      WITH base AS (
        SELECT c.chunk_id, c.tsv, c.embedding, c.text, c.document_id, c.page_from
          FROM v_retrievable_chunk c
         WHERE c.knowledge_item_id = $1
      ),
      ws AS (SELECT websearch_to_tsquery('english', $2) AS tsq),
      or_query AS (
        SELECT NULLIF(string_agg(lexeme, ' | '), '')::tsquery AS tsq
          FROM unnest(to_tsvector('english', $2)) AS lexeme
      ),
      fts AS (
        SELECT b.chunk_id, ts_rank(b.tsv, w.tsq) AS rank
          FROM base b CROSS JOIN ws w
         WHERE b.tsv @@ w.tsq
      ),
      fts_or AS (
        SELECT b.chunk_id, ts_rank(b.tsv, o.tsq) AS rank
          FROM base b CROSS JOIN or_query o
         WHERE NOT EXISTS (SELECT 1 FROM fts)
           AND o.tsq IS NOT NULL AND b.tsv @@ o.tsq
      ),
      literal AS (
        SELECT b.chunk_id, 0.0::float4 AS rank
          FROM base b
         WHERE NOT EXISTS (SELECT 1 FROM fts)
           AND NOT EXISTS (SELECT 1 FROM fts_or)
           AND b.text ILIKE $3
      ),
      lexical_ranked AS (
        SELECT chunk_id, row_number() OVER (ORDER BY rank DESC, chunk_id) AS rnk,
               true AS lexical
          FROM (SELECT * FROM fts UNION ALL SELECT * FROM fts_or
                UNION ALL SELECT * FROM literal) l
      ),
      vector_ranked AS (
        SELECT chunk_id, row_number() OVER (ORDER BY dist, chunk_id) AS rnk,
               false AS lexical
          FROM (SELECT b.chunk_id, b.embedding <=> $4::vector AS dist
                  FROM base b
                 WHERE $4::vector IS NOT NULL AND b.embedding IS NOT NULL) v
      ),
      fused AS (
        SELECT chunk_id, sum(1.0 / (60 + rnk))::float8 AS rank,
               bool_or(lexical) AS lexical
          FROM (SELECT * FROM lexical_ranked UNION ALL SELECT * FROM vector_ranked) r
         GROUP BY chunk_id
      ),
      -- An item whose chunks match neither leg still has a passage: its first
      -- chunk. The reader arrived from a search result, so something on this
      -- item matched -- most likely its title, which is not chunk text -- and
      -- an unhighlighted opening beats no passage at all.
      best AS (
        SELECT b.*
          FROM base b
          LEFT JOIN fused f USING (chunk_id)
         ORDER BY f.rank DESC NULLS LAST, f.lexical DESC NULLS LAST,
                  b.page_from NULLS LAST, b.chunk_id
         LIMIT 1
      )
      SELECT
        -- Highlight with the tsquery that actually matched. When the AND form
        -- found nothing and the OR form ranked this chunk, highlighting with
        -- the AND form would mark nothing. Same StartSel/StopSel markers as
        -- the browse snippet, split in the page rather than rendered as HTML.
        ts_headline('english', bt.text,
                    CASE WHEN bt.tsv @@ w.tsq THEN w.tsq
                         WHEN o.tsq IS NOT NULL THEN o.tsq
                         ELSE w.tsq END,
                    'MaxFragments=2,MaxWords=40,MinWords=15,StartSel=[[,StopSel=]]')
          AS snippet,
        sp.id::text AS page_id,
        bt.page_from AS page_index,
        sp.printed_page_label
        FROM best bt
        CROSS JOIN ws w
        CROSS JOIN or_query o
        LEFT JOIN source_page sp
               ON sp.document_id = bt.document_id AND sp.page_index = bt.page_from
      `,
      [itemId, query, `%${query}%`, queryVector],
    );
    return rows[0] ?? null;
  });
}

// ── matrix ────────────────────────────────────────────────────────────

export type FrameworkOption = { slug: string; name: string; rating_scale_id: string | null };

export async function listFrameworks(accountId: string): Promise<FrameworkOption[]> {
  return withAccount(accountId, (client) =>
    client
      .query<FrameworkOption>(
        `SELECT slug, name, rating_scale_id::text AS rating_scale_id FROM framework ORDER BY slug`,
      )
      .then((r) => r.rows),
  );
}

export type MatrixLevel = { id: string; ordinal: number; code: string | null; name: string | null };
export type MatrixCriterion = { id: string; code: string | null; title: string; ordinal: number };
export type MatrixCell = {
  knowledge_item_id: string;
  statement: string | null;
  target_text: string | null;
  unit: string | null;
  comparator: string;
  is_deliverable: boolean;
  content_status: string;
  review_status: string;
  page_index: number | null;
};

export async function getMatrixDocuments(
  accountId: string,
  frameworkSlug: string,
): Promise<DocumentOption[]> {
  return withAccount(accountId, (client) =>
    client
      .query<DocumentOption>(
        `
        -- v_retrievable_item, so a document whose only requirements for this
        -- framework were rejected stops offering itself as a filter.
        SELECT DISTINCT ki.document_slug AS slug, ki.document_title AS title,
               ki.doc_kind::text AS doc_kind
        FROM framework f
        JOIN criterion c ON c.framework_id = f.id
        JOIN requirement r ON r.criterion_id = c.id
        JOIN v_retrievable_item ki ON ki.id = r.knowledge_item_id
        WHERE f.slug = $1
        ORDER BY slug
`,
        [frameworkSlug],
      )
      .then((r) => r.rows),
  );
}

export type MatrixRow = {
  criterion: MatrixCriterion;
  // cells[i] holds the requirements sitting at levels[i]: same length, same
  // order, always present. The page indexes it; it does not rebuild a key.
  cells: MatrixCell[][];
  // requirement.rating_level_id is nullable, and a requirement can also point
  // at a level belonging to another scale. Both used to be dropped on the
  // floor — the old Map was keyed `${criterion}::${level}` and "…::null" is a
  // key nothing ever looked up, so a whole framework without a rating scale
  // (masterplan-sustainability: 64 of 64 requirements) rendered as an empty
  // sheet. They are collected here instead, and the page gives them a column.
  //
  // That framework is no longer the example: it has been wired to the ladder
  // its own volumes define and all 64 now sit at a level. This stays because
  // nullable means nullable — an extractor that reads a code it cannot grade
  // still has somewhere to put it, and the column appears only when used.
  unassigned: MatrixCell[];
};

export type Matrix = {
  levels: MatrixLevel[];
  rows: MatrixRow[];
  // Whether any row has unassigned requirements — the one place that decides
  // the extra column exists, so the header and the body cannot disagree.
  hasUnassigned: boolean;
};

type MatrixCellRow = MatrixCell & { criterion_id: string; rating_level_id: string | null };

export async function getMatrix(
  accountId: string,
  frameworkSlug: string,
  documentSlug?: string,
): Promise<Matrix> {
  return withAccount(accountId, async (client) => {
    const fw = await client.query(
      `SELECT id, rating_scale_id FROM framework WHERE slug = $1`,
      [frameworkSlug],
    );
    const framework = fw.rows[0];
    if (!framework) return { levels: [], rows: [], hasUnassigned: false };

    const levels = await client.query<MatrixLevel>(
      `SELECT id, ordinal, code, name FROM rating_level WHERE scale_id = $1 ORDER BY ordinal`,
      [framework.rating_scale_id],
    );

    const criteriaParams: unknown[] = [framework.id];
    let docJoin = "";
    if (documentSlug) {
      docJoin = `AND EXISTS (
        SELECT 1 FROM requirement r2
        JOIN v_retrievable_item ki2 ON ki2.id = r2.knowledge_item_id
        WHERE r2.criterion_id = c.id AND ki2.document_slug = $2
      )`;
      criteriaParams.push(documentSlug);
    }
    const criteria = await client.query<MatrixCriterion>(
      `SELECT c.id, c.code, coalesce(c.title_primary, c.title_alt, c.code) AS title, c.ordinal
       FROM criterion c
       WHERE c.framework_id = $1 ${docJoin}
       ORDER BY c.path NULLS LAST, c.ordinal, c.code`,
      criteriaParams,
    );

    // The sheet filter has to reach the CELLS, not just the criteria. It used
    // to narrow only the rows, so picking a sheet kept every other sheet's
    // requirements inside those rows — the table looked filtered and was not.
    const cellsParams: unknown[] = [framework.id];
    let cellDocFilter = "";
    if (documentSlug) {
      cellsParams.push(documentSlug);
      cellDocFilter = `AND ki.document_slug = $${cellsParams.length}`;
    }

    // v_retrievable_item supplies the document columns and the first citation
    // and drops rejected requirements, so a cell a reviewer has thrown out
    // stops being rendered as something the framework requires. The document
    // join and the citation LATERAL it replaces were that view, by hand.
    const cellsRes = await client.query<MatrixCellRow>(
      `
      SELECT r.criterion_id::text AS criterion_id, r.rating_level_id::text AS rating_level_id,
             ki.id::text AS knowledge_item_id, ki.statement,
             r.target_text, u.symbol AS unit, r.comparator::text AS comparator,
             r.is_deliverable, ki.content_status::text AS content_status,
             ki.review_status::text AS review_status,
             ki.page_index
      FROM requirement r
      JOIN v_retrievable_item ki ON ki.id = r.knowledge_item_id
      JOIN criterion c ON c.id = r.criterion_id
      LEFT JOIN unit u ON u.id = r.unit_id
      WHERE c.framework_id = $1 ${cellDocFilter}
      -- Deterministic within a cell, so the assembled result can be compared
      -- or snapshotted. Unordered, two runs put the same requirements in a
      -- different order for no reason a reader could explain.
      ORDER BY ki.page_index NULLS LAST, ki.id
      `,
      cellsParams,
    );

    // The pivot happens here, once, behind the interface. It used to happen
    // half here and half in matrix/page.tsx, joined by a `${criterion}::${level}`
    // string convention no type described: get the template literal wrong and
    // every lookup missed, `?? []` turned each miss into an em-dash, and a
    // fully-populated matrix rendered as an empty table with no error anywhere.
    const rowAt = new Map(criteria.rows.map((c, i) => [c.id, i] as const));
    const levelAt = new Map(levels.rows.map((l, i) => [l.id, i] as const));
    const rows: MatrixRow[] = criteria.rows.map((criterion) => ({
      criterion,
      // Every intersection exists as an empty array. A criterion/level pair
      // with no requirements is a fact the query knows, not a lookup miss the
      // caller has to guess the meaning of.
      cells: levels.rows.map(() => []),
      unassigned: [],
    }));

    for (const row of cellsRes.rows) {
      const { criterion_id, rating_level_id, ...cell } = row;
      const r = rowAt.get(criterion_id);
      // Only when the sheet filter narrowed the criteria but not the cells;
      // both carry the same filter, so this is belt and braces.
      if (r === undefined) continue;
      const l = rating_level_id === null ? undefined : levelAt.get(rating_level_id);
      if (l === undefined) rows[r].unassigned.push(cell);
      else rows[r].cells[l].push(cell);
    }

    return {
      levels: levels.rows,
      rows,
      hasUnassigned: rows.some((r) => r.unassigned.length > 0),
    };
  });
}

// ── ingest ────────────────────────────────────────────────────────────

export type IngestJob = {
  id: string;
  source_path: string;
  original_filename: string;
  state: string;
  lane: string;
  doc_kind_guess: string | null;
  classification_confidence: number | null;
  document_id: string | null;
  attempts: number;
  last_error: string | null;
  discovered_at: string;
  updated_at: string;
};

// No job_id: a stage arrives inside the job it belongs to, so the column that
// existed only to join the two flat lists back together has nothing left to do.
export type IngestStageRun = {
  stage: string;
  status: string;
  started_at: string;
  finished_at: string | null;
  duration_ms: number | null;
  error: string | null;
};

export type IngestJobWithStages = IngestJob & { stages: IngestStageRun[] };

export async function listIngestJobs(
  accountId: string,
): Promise<{ jobs: IngestJobWithStages[] }> {
  return withAccount(accountId, async (client) => {
    // One query, grouped where the rows are. The second query used to read
    // ingest_stage_run whole — no WHERE, no LIMIT, no join — while the jobs
    // above it stopped at 200, so every stage of every job past the limit was
    // fetched and then dropped by a `get ?? [] / push / set` loop in the page.
    // The LATERAL is scoped to the 200 jobs actually returned.
    const jobs = await client.query<IngestJobWithStages>(
      `
      WITH j AS (
        SELECT id, source_path, original_filename, state, lane,
               doc_kind_guess, classification_confidence,
               document_id, attempts, last_error, discovered_at, updated_at
        FROM ingest_job
        ORDER BY updated_at DESC
        LIMIT 200
      )
      SELECT j.id::text, j.source_path, j.original_filename,
             j.state::text AS state, j.lane::text AS lane,
             j.doc_kind_guess::text AS doc_kind_guess, j.classification_confidence,
             j.document_id::text AS document_id, j.attempts, j.last_error,
             j.discovered_at::text AS discovered_at, j.updated_at::text AS updated_at,
             coalesce(s.stages, '[]'::json) AS stages
      FROM j
      LEFT JOIN LATERAL (
        SELECT json_agg(
                 json_build_object(
                   'stage', r.stage::text,
                   'status', r.status::text,
                   'started_at', r.started_at::text,
                   'finished_at', r.finished_at::text,
                   'duration_ms', r.duration_ms,
                   'error', r.error
                 ) ORDER BY r.started_at
               ) AS stages
        FROM ingest_stage_run r
        WHERE r.job_id = j.id
      ) s ON true
      ORDER BY j.updated_at DESC
      `,
    );
    return { jobs: jobs.rows };
  });
}

export type { PoolClient };

// ── review queue ──────────────────────────────────────────────────────────

export type ReviewItem = {
  id: string;
  item_type: string;
  title: string | null;
  statement: string | null;
  content_status: string;
  extraction_confidence: number | null;
  document_slug: string;
  document_title: string | null;
  review_status: string;
  page_index: number | null;
  printed_page_label: string | null;
  page_image_key: string | null;
  width_pt: number | null;
  height_pt: number | null;
  total?: number;
};

export const REVIEW_STATUSES = ["pending", "approved", "rejected", "all"] as const;
export type ReviewFilter = (typeof REVIEW_STATUSES)[number];

/** Items in the review queue, lowest confidence first — the ones most likely
 *  to be wrong are the ones worth a reviewer's time.
 *
 *  Filterable by status rather than hardcoded to 'pending', because the page
 *  scan renders only here: approving an item used to remove the only place in
 *  the app where its source page could be seen.
 *
 *  Reads knowledge_item, not v_retrievable_item, deliberately: this queue
 *  filters review_status itself and must go on seeing rejected rows, which is
 *  the one surface where they belong. */
export async function listReviewQueue(
  accountId: string,
  opts: { document?: string; status?: ReviewFilter; limit?: number; offset?: number } = {},
): Promise<{ items: ReviewItem[]; total: number }> {
  const limit = Math.min(opts.limit ?? 25, 100);
  const offset = opts.offset ?? 0;
  const status: ReviewFilter = REVIEW_STATUSES.includes(opts.status as ReviewFilter)
    ? (opts.status as ReviewFilter)
    : "pending";
  return withAccount(accountId, async (client) => {
    // The status is validated against the literal list above and never
    // interpolated from raw input.
    const where: string[] = status === "all" ? ["true"] : [`k.review_status = '${status}'`];
    const params: unknown[] = [];
    if (opts.document) {
      params.push(opts.document);
      where.push(`d.slug = $${params.length}`);
    }
    const clause = where.join(" AND ");

    // One statement, not two: `count(*) OVER ()` on the windowed set gives the
    // pre-LIMIT total alongside the page, so the header count and the rows
    // come back together instead of costing a second round trip.
    //
    // width_pt/height_pt come along so the page scan can reserve its space
    // before it loads. They are populated for all 806 pages, in three
    // geometries, and without them every image reflows its row on decode.
    const rows = await client.query(
      `SELECT k.id, k.item_type::text, k.title, k.statement,
              k.content_status::text, k.extraction_confidence,
              k.review_status::text AS review_status,
              d.slug AS document_slug, d.title AS document_title,
              c.page_index, c.printed_page_label,
              p.page_image_key, p.width_pt, p.height_pt,
              count(*) OVER ()::int AS total
         FROM knowledge_item k
         JOIN source_document d ON d.id = k.document_id
         LEFT JOIN LATERAL (
           SELECT page_index, printed_page_label FROM citation
            WHERE knowledge_item_id = k.id ORDER BY page_index LIMIT 1
         ) c ON true
         LEFT JOIN source_page p
                ON p.document_id = k.document_id AND p.page_index = c.page_index
        WHERE ${clause}
        ORDER BY k.extraction_confidence NULLS FIRST, k.id
        LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset],
    );
    if (rows.rows.length > 0) {
      return { items: rows.rows as ReviewItem[], total: rows.rows[0].total as number };
    }
    // An empty page past the end carries no window row, so the total is
    // unknown — and reporting 0 would hide the "previous" link and strand the
    // reader. Only this rare path pays for a second statement.
    if (offset === 0) return { items: [], total: 0 };
    const totalRes = await client.query(
      `SELECT count(*)::int AS n FROM knowledge_item k
         JOIN source_document d ON d.id = k.document_id
        WHERE ${clause}`,
      params,
    );
    return { items: [], total: totalRes.rows[0].n as number };
  });
}

/** Record a reviewer's decision and log who made it. Editors and owners only;
 *  the caller enforces role, this enforces the audit trail. */
export async function recordReview(
  accountId: string,
  itemId: string,
  decision: "approved" | "rejected" | "pending",
): Promise<void> {
  await withAccount(accountId, async (client) => {
    await client.query(
      // $1 is the enum and $2 is the reset flag, deliberately not the same
      // placeholder twice: `SET review_status = $1 ... CASE WHEN $1 = 'pending'`
      // made Postgres deduce $1 as both review_status and text and fail the
      // statement with 42P08 "inconsistent types deduced for parameter $1".
      //
      // reviewed_at goes back to NULL on reopen: a reopened item has not been
      // decided, and leaving a timestamp there says it has.
      `UPDATE knowledge_item
          SET review_status = $1,
              reviewed_at = CASE WHEN $2 THEN NULL ELSE now() END
        WHERE id = $3`,
      [decision, decision === "pending", itemId],
    );
    await client.query(
      `INSERT INTO audit_log (account_id, action, knowledge_item_id)
       VALUES ($1, $2, $3)`,
      [accountId, `review:${decision}`, itemId],
    );
  });
}
