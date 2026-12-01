// What the item page shows an architect beyond the item itself, pinned:
// the figures on the pages it cites, the section breadcrumb above it, and the
// passage that matched the search they arrived from.
//
// The decisions under test, each one easy to undo by accident:
//   * figures come from CITED pages only -- an asset elsewhere in the same
//     document is not this item's figure
//   * figures are in page order, then reading order, with no-bbox ones last
//   * an asset with neither an image nor a description is not shown
//   * bbox comes back as numbers, not the strings pg uses for numeric
//   * the breadcrumb is root first and walks parent_id, not the ltree path
//   * the matched passage is the item's best chunk by the search's own
//     ranking, with the same markers the browse snippet uses
//
// Same fixture discipline as queries.test.ts: arch_test is shared, so
// everything is tag-namespaced and the document cascade cleans it up.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { withAccount } from "@/lib/db";
import { embedQuery, toVectorLiteral } from "@/lib/embed";
import { getKnowledgeItem, getMatchedPassage } from "@/lib/queries";
import { TEST_ACCOUNT_ID } from "../support";

const tag = randomUUID().slice(0, 8);
const slug = `web-item-detail-${tag}`;
// A word that exists nowhere else, so the lexical leg can only match the one
// chunk that carries it.
const TOKEN = `cisternzq${tag}`;

const CHUNKS = [
  { page: 1, text: "Ventilation louvres on the north facade must be acoustically lined where they face the playground." },
  { page: 2, text: `Rainwater from the roof is collected in a ${TOKEN} below the service yard and reused for WC flushing.` },
  { page: 3, text: "Cycle stores should be covered, lit and overlooked from the main entrance of the building." },
];

type Ids = {
  itemWithNode: string;
  itemWithoutNode: string;
  upper: string;
  lower: string;
  noBbox: string;
  useless: string;
  page2Fig: string;
  uncitedFig: string;
};
let ids: Ids;

beforeAll(async () => {
  const vectors = await Promise.all(CHUNKS.map((c) => embedQuery(c.text)));
  ids = await withAccount(TEST_ACCOUNT_ID, async (client) => {
    const one = async (sql: string, params: unknown[] = []) =>
      (await client.query(sql, params)).rows[0];

    const doc = (
      await one(
        `INSERT INTO source_document (slug, title, doc_kind, sha256)
         VALUES ($1, 'item detail fixture', 'framework', $2) RETURNING id::text`,
        [slug, (randomUUID() + randomUUID()).replace(/-/g, "")],
      )
    ).id as string;

    const pages: string[] = [];
    for (const index of [0, 1, 2, 3]) {
      pages.push(
        (
          await one(
            `INSERT INTO source_page (document_id, page_index, printed_page_label,
                                      content_status, text)
             VALUES ($1, $2, $3, 'real', $4) RETURNING id::text`,
            [doc, index, `p${index}`, `page ${index}`],
          )
        ).id,
      );
    }

    // Three levels, root -> chapter -> section. The paths are deliberately
    // the same label at two levels, which a path-prefix lookup would trip on
    // and parent_id does not.
    const root = (
      await one(
        `INSERT INTO doc_node (document_id, node_kind, code, title, path)
         VALUES ($1, 'chapter', '5', 'Water', 'water'::ltree) RETURNING id::text`,
        [doc],
      )
    ).id;
    const mid = (
      await one(
        `INSERT INTO doc_node (document_id, parent_id, node_kind, code, title, path)
         VALUES ($1, $2, 'section', '5.1', 'Rainwater', 'water.water'::ltree) RETURNING id::text`,
        [doc, root],
      )
    ).id;
    const leaf = (
      await one(
        `INSERT INTO doc_node (document_id, parent_id, node_kind, code, title, path)
         VALUES ($1, $2, 'subsection', '5.1.2', 'Harvesting', 'water.water.harvest'::ltree)
         RETURNING id::text`,
        [doc, mid],
      )
    ).id;

    const item = async (title: string, nodeId: string | null) =>
      (
        await one(
          `INSERT INTO knowledge_item (document_id, node_id, item_type, title, statement,
                                       content_status, review_status)
           VALUES ($1, $2, 'guidance', $3, $3, 'real', 'pending') RETURNING id::text`,
          [doc, nodeId, title],
        )
      ).id as string;
    const itemWithNode = await item("with node", leaf);
    const itemWithoutNode = await item("without node", null);

    // Page 1 is cited twice on purpose: a join on citation would double every
    // figure on it. Page 0 and page 3 are not cited by itemWithNode.
    await client.query(
      `INSERT INTO citation (knowledge_item_id, document_id, page_index, printed_page_label)
       VALUES ($1, $3, 2, 'p2'), ($1, $3, 1, 'p1'), ($1, $3, 1, 'p1'),
              ($2, $3, 0, 'p0')`,
      [itemWithNode, itemWithoutNode, doc],
    );

    const asset = async (
      page: string,
      code: string,
      bbox: number[] | null,
      opts: { image?: boolean; desc?: boolean } = { image: true, desc: true },
    ) =>
      (
        await one(
          `INSERT INTO source_asset (page_id, code, caption, vlm_description, vlm_model,
                                     image_key, bbox)
           VALUES ($1, $2, $3, $4, $5, $6, $7::numeric[]) RETURNING id::text`,
          [
            page,
            code,
            `caption ${code}`,
            opts.desc ? `description ${code}` : null,
            opts.desc ? "test-vlm" : null,
            opts.image ? `fixture/${tag}/${code}.webp` : null,
            bbox,
          ],
        )
      ).id as string;

    // Inserted out of reading order, so an ORDER BY that falls back to
    // insertion or id order is caught.
    const noBbox = await asset(pages[1], "no-bbox", null);
    const lower = await asset(pages[1], "lower", [50.5, 400.25, 300, 600]);
    const useless = await asset(pages[1], "useless", [0, 10, 10, 20], {});
    const upper = await asset(pages[1], "upper", [72, 100.75, 500, 300]);
    const page2Fig = await asset(pages[2], "page2", [72, 72, 500, 300], { image: false, desc: true });
    // Same document, page not cited by itemWithNode.
    const uncitedFig = await asset(pages[3], "uncited", [72, 72, 500, 300]);

    for (const [i, c] of CHUNKS.entries()) {
      await client.query(
        `INSERT INTO chunk (document_id, knowledge_item_id, page_from, ordinal, text,
                            content_status, embedding)
         VALUES ($1, $2, $3, $4, $5, 'real', $6::vector)`,
        [doc, itemWithNode, c.page, i, c.text, toVectorLiteral(vectors[i])],
      );
    }

    return { itemWithNode, itemWithoutNode, upper, lower, noBbox, useless, page2Fig, uncitedFig };
  });
}, 60_000);

afterAll(async () => {
  await withAccount(TEST_ACCOUNT_ID, async (client) => {
    await client.query(`DELETE FROM source_document WHERE slug = $1`, [slug]);
  });
});

describe("figures on the item's cited pages", () => {
  test("come from cited pages only, each once", async () => {
    const item = await getKnowledgeItem(TEST_ACCOUNT_ID, ids.itemWithNode);
    const figIds = item!.figures.map((f) => f.id);
    expect(figIds).not.toContain(ids.uncitedFig);
    expect(figIds).toHaveLength(new Set(figIds).size);
  });

  test("are in page order, then reading order, with no bbox last", async () => {
    const item = await getKnowledgeItem(TEST_ACCOUNT_ID, ids.itemWithNode);
    expect(item!.figures.map((f) => f.id)).toEqual([
      ids.upper,
      ids.lower,
      ids.noBbox,
      ids.page2Fig,
    ]);
    expect(item!.figures.map((f) => [f.page_index, f.printed_page_label])).toEqual([
      [1, "p1"],
      [1, "p1"],
      [1, "p1"],
      [2, "p2"],
    ]);
  });

  test("exclude an asset with neither an image nor a description", async () => {
    const item = await getKnowledgeItem(TEST_ACCOUNT_ID, ids.itemWithNode);
    expect(item!.figures.map((f) => f.id)).not.toContain(ids.useless);
  });

  test("return bbox as numbers", async () => {
    const item = await getKnowledgeItem(TEST_ACCOUNT_ID, ids.itemWithNode);
    const upper = item!.figures.find((f) => f.id === ids.upper)!;
    expect(upper.bbox).toEqual([72, 100.75, 500, 300]);
    expect(upper.bbox!.every((n) => typeof n === "number")).toBe(true);
    expect(item!.figures.find((f) => f.id === ids.noBbox)!.bbox).toBeNull();
  });

  test("carry the asset's own columns", async () => {
    const item = await getKnowledgeItem(TEST_ACCOUNT_ID, ids.itemWithNode);
    const fig = item!.figures.find((f) => f.id === ids.page2Fig)!;
    expect(fig).toMatchObject({
      code: "page2",
      caption: "caption page2",
      vlm_description: "description page2",
      vlm_model: "test-vlm",
      image_key: null,
    });
    expect(typeof fig.page_id).toBe("string");
  });

  test("are empty when no cited page has any", async () => {
    const item = await getKnowledgeItem(TEST_ACCOUNT_ID, ids.itemWithoutNode);
    expect(item!.figures).toEqual([]);
  });
});

describe("section_path", () => {
  test("is the node and its ancestors, root first", async () => {
    const item = await getKnowledgeItem(TEST_ACCOUNT_ID, ids.itemWithNode);
    expect(item!.section_path).toEqual([
      { code: "5", title: "Water" },
      { code: "5.1", title: "Rainwater" },
      { code: "5.1.2", title: "Harvesting" },
    ]);
    // The old fields still describe the leaf.
    expect(item!.node_code).toBe("5.1.2");
    expect(item!.node_title).toBe("Harvesting");
  });

  test("is empty when the item has no node", async () => {
    const item = await getKnowledgeItem(TEST_ACCOUNT_ID, ids.itemWithoutNode);
    expect(item!.section_path).toEqual([]);
  });
});

describe("getMatchedPassage", () => {
  test("picks the chunk that carries the keyword, with its page", async () => {
    const passage = await getMatchedPassage(TEST_ACCOUNT_ID, ids.itemWithNode, TOKEN);
    expect(passage).not.toBeNull();
    expect(passage!.page_index).toBe(2);
    expect(passage!.printed_page_label).toBe("p2");
    expect(passage!.snippet).toContain(`[[${TOKEN}]]`);
    // The page view link needs the source_page id, not the index: the same
    // page as the figure the fixture put on page 2.
    const item = await getKnowledgeItem(TEST_ACCOUNT_ID, ids.itemWithNode);
    const page2 = item!.figures.find((f) => f.id === ids.page2Fig)!;
    expect(page2.page_index).toBe(2);
    expect(passage!.page_id).toBe(page2.page_id);
  });

  test("falls back to OR-of-lexemes when no chunk has every word", async () => {
    const passage = await getMatchedPassage(
      TEST_ACCOUNT_ID,
      ids.itemWithNode,
      `${TOKEN} zebracrossingabsent`,
    );
    expect(passage!.page_index).toBe(2);
    expect(passage!.snippet).toContain(`[[${TOKEN}]]`);
  });

  test("returns null for a blank query", async () => {
    expect(await getMatchedPassage(TEST_ACCOUNT_ID, ids.itemWithNode, "   ")).toBeNull();
    expect(await getMatchedPassage(TEST_ACCOUNT_ID, ids.itemWithNode, "")).toBeNull();
  });

  test("returns null for an item with no chunks", async () => {
    expect(await getMatchedPassage(TEST_ACCOUNT_ID, ids.itemWithoutNode, TOKEN)).toBeNull();
  });
});
