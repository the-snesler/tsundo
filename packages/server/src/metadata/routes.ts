import type { Hono } from "hono";
import type { Kysely } from "kysely";
import {
  enqueueCoverHashes,
  resolveCoverHashes,
} from "../covers/coverHashes.js";
import type { Database } from "../db/types.js";
import type { MetadataCollection } from "./collection.js";
import { isCardFresh } from "./freshness.js";
import { metadataRevalidator, type Revalidator } from "./revalidate.js";

export function parseIds(raw: string): number[] {
  return raw
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .map((part) => Number(part))
    .filter((id) => Number.isInteger(id));
}

/**
 * Mounts a medium's search / batch-by-ids / detail-by-key routes against the
 * shared cache-first orchestration: id parsing, TTL freshness checks with
 * stale-while-revalidate background refreshes (`./revalidate.ts`), ordered
 * batch assembly, invalid-numeric-id 400s, and not-found 404s all
 * live here so every medium (games, movies, tv, books) gets identical HTTP
 * behaviour from a table-specific descriptor.
 */
/**
 * Copies of `items` carrying their cover's cached ThumbHash as `coverHash`
 * (null when none yet). With `queueMissing`, unhashed covers are handed to
 * the background hasher; the response never waits for them.
 */
async function withCoverHashes<T>(
  database: Kysely<Database>,
  items: readonly T[],
  coverKey: (item: T) => string | null,
  queueMissing: boolean,
): Promise<T[]> {
  const keys = items.map(coverKey);
  const { hashes, missing } = await resolveCoverHashes(
    database,
    keys.filter((key): key is string => key !== null),
  );
  if (queueMissing) enqueueCoverHashes(missing);
  return items.map((item, index) => {
    const key = keys[index];
    return { ...item, coverHash: (key && hashes.get(key)) ?? null };
  });
}

export function registerMetadataRoutes<
  TCard,
  TDetail extends TCard,
  TDetailKey = number,
  TSearch = unknown,
>(
  app: Hono,
  database: Kysely<Database>,
  collection: MetadataCollection<TCard, TDetail, TDetailKey, TSearch>,
  revalidator: Revalidator = metadataRevalidator,
): void {
  const { basePath, detail } = collection;
  const cardCoverKey = (card: TCard) => collection.coverKey(card);

  const isFresh = (card: TCard, fetchedAt: number, now: number) =>
    isCardFresh(collection, card, fetchedAt, now);

  app.get(`${basePath}/search`, async (c) => {
    const q = c.req.query("q");
    if (!q || q.trim().length === 0) {
      return c.json({ error: "q is required" }, 400);
    }
    const results = await collection.search(q);
    return c.json(
      await withCoverHashes(
        database,
        results,
        (result) => collection.searchCoverKey(result),
        false,
      ),
    );
  });

  app.get(basePath, async (c) => {
    const idsParam = c.req.query("ids");
    const ids = idsParam ? parseIds(idsParam) : [];
    if (ids.length === 0) return c.json<TCard[]>([]);

    const now = Date.now();
    const cachedRows = await collection.fetchCachedCards(database, ids);
    const cards = new Map<number, TCard>();
    const staleIds: number[] = [];
    for (const [id, row] of cachedRows) {
      cards.set(id, row.card);
      if (!isFresh(row.card, row.fetchedAt, now)) staleIds.push(id);
    }

    // Stale-while-revalidate: a stale row is served as it is and refetched
    // in the background, so a slow upstream (Goodreads paces itself at about
    // a second per book) never holds up the response. The new copy reaches
    // the client on its next refresh.
    revalidator.refresh(
      `${basePath} cards`,
      staleIds,
      (id) => `${basePath}/card/${id}`,
      (stale) => collection.fetchMissingCards(database, stale),
    );

    // Ids with no row at all have nothing to serve, so they wait.
    const missingIds = ids.filter((id) => !cards.has(id));
    if (missingIds.length > 0) {
      try {
        const fetched = await collection.fetchMissingCards(
          database,
          missingIds,
        );
        for (const card of fetched) cards.set(collection.cardId(card), card);
      } catch (error) {
        console.error(
          `[metadata] ${basePath} fetch failed; serving cached cards:`,
          error instanceof Error ? error.message : error,
        );
      }
    }

    const results: TCard[] = [];
    for (const id of ids) {
      const card = cards.get(id);
      if (card) results.push(card);
    }
    return c.json(await withCoverHashes(database, results, cardCoverKey, true));
  });

  app.get(`${basePath}/${detail.path}`, async (c) => {
    const raw = c.req.param(detail.param);
    const key = raw === undefined ? undefined : detail.parseKey(raw);
    if (key === undefined) {
      return c.json({ error: "invalid id" }, 400);
    }

    const respond = async (found: TDetail) => {
      const [withHash] = await withCoverHashes(
        database,
        [found],
        cardCoverKey,
        true,
      );
      return c.json(withHash);
    };

    const cached = await detail.fetchCached(database, key);
    // A card-only row has no detail tier yet, so it waits like a miss.
    if (cached && cached.detailFetchedAt !== null) {
      if (!isFresh(cached.detail, cached.detailFetchedAt, Date.now())) {
        // Stale-while-revalidate, as for cards. A failed refetch or one that
        // finds nothing (removed upstream) leaves the stale copy in place.
        revalidator.refresh(
          `${basePath} detail`,
          [key],
          (k) => `${basePath}/detail/${String(k)}`,
          async () => {
            const fresh = await detail.fetchFromSource(key);
            if (fresh) await detail.upsert(database, fresh);
          },
        );
      }
      return respond(cached.detail);
    }

    const fetched = await detail.fetchFromSource(key);
    if (!fetched) return c.json({ error: "not found" }, 404);
    await detail.upsert(database, fetched);
    return respond(fetched);
  });
}
