// The vector leg of the browse search, pinned against the database.
//
// What it buys is the case the lexical leg cannot reach: a question that
// shares no word with the passage that answers it. The fixture is built so
// that the lexical leg finds nothing at all -- no tsquery lexeme, no OR
// lexeme, no ILIKE substring in common -- and the only way the right page can
// come back first is by meaning.
//
// Same fixture discipline as queries.test.ts: arch_test is shared, so the
// document slug is tag-namespaced and every search is scoped to it.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { withAccount } from "@/lib/db";
import { embedQuery, toVectorLiteral } from "@/lib/embed";
import { listKnowledgeItems } from "@/lib/queries";
import { TEST_ACCOUNT_ID } from "../support";

const tag = randomUUID().slice(0, 8);
const slug = `web-semantic-${tag}`;

// Three pages. The first answers the query by meaning only; the second is
// unrelated; the third has no embedding at all, as a chunk does between
// ingest and tools/embed_chunks.py.
const PAGES = [
  "Teaching spaces need generous glazing so pupils can work by sunlight for most of the school day.",
  "Car park drainage gullies shall be cleaned annually by the facilities management contractor.",
  "Fire stopping to service penetrations must be inspected before ceilings are closed up.",
];
const QUERY = "classroom daylight";

let documentId: string;

beforeAll(async () => {
  const vectors = await Promise.all(PAGES.slice(0, 2).map((t) => embedQuery(t)));
  documentId = await withAccount(TEST_ACCOUNT_ID, async (client) => {
    const doc = (
      await client.query(
        `INSERT INTO source_document (slug, title, doc_kind, sha256)
         VALUES ($1, 'semantic fixture', 'framework', $2) RETURNING id::text`,
        [slug, (randomUUID() + randomUUID()).replace(/-/g, "")],
      )
    ).rows[0].id as string;
    for (const [index, text] of PAGES.entries()) {
      await client.query(
        `INSERT INTO source_page (document_id, page_index, printed_page_label,
                                  content_status, text)
         VALUES ($1, $2, $3, 'real', $4)`,
        [doc, index, `p${index}`, text],
      );
      await client.query(
        `INSERT INTO chunk (document_id, page_from, ordinal, text, content_status, embedding)
         VALUES ($1, $2, 0, $3, 'real', $4::vector)`,
        [doc, index, text, vectors[index] ? toVectorLiteral(vectors[index]) : null],
      );
    }
    return doc;
  });
}, 60_000);

afterAll(async () => {
  await withAccount(TEST_ACCOUNT_ID, async (client) => {
    await client.query(`DELETE FROM source_document WHERE slug = $1`, [slug]);
  });
});

describe("the vector leg", () => {
  test("finds a page that shares no word with the query, and ranks it first", async () => {
    const { items, semantic } = await listKnowledgeItems(TEST_ACCOUNT_ID, {
      documentSlug: slug,
      q: QUERY,
    });
    expect(semantic).toBe(true);
    expect(items[0]?.id).toBe(`${documentId}:0`);
  });

  test("never returns a chunk that has no embedding and no keyword match", async () => {
    const { items } = await listKnowledgeItems(TEST_ACCOUNT_ID, {
      documentSlug: slug,
      q: QUERY,
    });
    expect(items.map((i) => i.id)).not.toContain(`${documentId}:2`);
  });

  test("still finds the unembedded page by keyword", async () => {
    // The lexical leg is not replaced, only joined: a chunk embed_chunks has
    // not reached yet is still searchable by its words.
    const { items } = await listKnowledgeItems(TEST_ACCOUNT_ID, {
      documentSlug: slug,
      q: "penetrations",
    });
    expect(items[0]?.id).toBe(`${documentId}:2`);
  });

  test("returns its score as a number", async () => {
    const { items } = await listKnowledgeItems(TEST_ACCOUNT_ID, {
      documentSlug: slug,
      q: QUERY,
    });
    expect(typeof items[0]?.score).toBe("number");
  });
});
