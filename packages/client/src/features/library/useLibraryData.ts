import type {
  LibraryItem,
  TvDetail as TvDetailDto,
  TvSeason,
} from "@tsundo/shared";
import { NON_FINISHED_STATUSES, STATUS_META_GROUP } from "@tsundo/shared";
import type { RxDocument } from "rxdb";
import { useEffect, useMemo, useState } from "react";
import { authFetch } from "../../auth";
import { subscribeCardCaches, type CardMeta } from "../../db/cardCache";
import type { TsundoDatabase } from "../../db/database";
import { refreshCardCaches } from "../../db/refreshCards";

/** Any card-cache doc a library item might have metadata for. All four
 *  share the `${mediaType}:${sourceId}` id convention, so they can live in
 *  one map keyed by `LibraryItem.id`/`doc.id`. */
export type { CardMeta } from "../../db/cardCache";

export interface LibraryData {
  items: RxDocument<LibraryItem>[];
  cards: Map<string, CardMeta>;
  tvCatalogs: Map<string, TvSeason[]>;
}

/** Last-known library snapshot, kept outside React state so a remount (e.g.
 *  navigating away to an item's detail page and back) can render the grid on
 *  its very first paint instead of flashing empty while RxDB's subscription
 *  reconnects — required for the view transition back to Library to find a
 *  cover box to morph into, since the browser only pairs elements present
 *  when it snapshots the new DOM, not whatever arrives a tick later. */
let cachedItems: RxDocument<LibraryItem>[] = [];
let cachedCards: Map<string, CardMeta> = new Map();
let cachedTvCatalogs: Map<string, TvSeason[]> = new Map();
/** The database the snapshot came from. Each user's shelf and the guest one live in
 *  separate databases, so a sign-out must never paint a user's items. */
let cachedDb: TsundoDatabase | null = null;

function resetSnapshotFor(db: TsundoDatabase): void {
  if (cachedDb === db) return;
  cachedDb = db;
  cachedItems = [];
  cachedCards = new Map();
  cachedTvCatalogs = new Map();
}

function sameDocs<T>(a: readonly T[], b: readonly T[]): boolean {
  return a.length === b.length && a.every((doc, index) => doc === b[index]);
}

/** Cards arrive as RxDocuments, whose `toJSON()` (which `JSON.stringify`
 *  calls) leaves out revision and write-time metadata. */
function sameCard(a: CardMeta | undefined, b: CardMeta): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

/** Replaces every entry under `prefix` (a media type's `"<type>:"` id
 *  namespace) with a fresh snapshot from that type's collection, leaving
 *  the other three media types' entries untouched. */
function mergeCards(
  prev: Map<string, CardMeta>,
  prefix: string,
  found: readonly CardMeta[],
): Map<string, CardMeta> {
  // Keep the old map when nothing changed, so the shelf skips a whole
  // re-render. The refresh on mount re-upserts every card, which gives RxDB
  // new document instances even for identical data, so compare contents.
  let previousCount = 0;
  for (const key of prev.keys()) if (key.startsWith(prefix)) previousCount++;
  if (
    previousCount === found.length &&
    found.every((doc) => sameCard(prev.get(doc.id), doc))
  ) {
    return prev;
  }
  const next = new Map(prev);
  for (const key of next.keys()) {
    if (key.startsWith(prefix)) next.delete(key);
  }
  for (const doc of found) next.set(doc.id, doc);
  return next;
}

/** Owns every piece of reactive/async state the library grid renders from:
 *  the non-finished-item RxDB subscription, the four local card-cache
 *  subscriptions, the HTTP metadata refresh on mount, and the in-progress
 *  TV catalog fetch (for next-episode previews). Module-level caches back
 *  each piece of state so a remount reuses the last snapshot instead of
 *  flashing empty (see `cachedItems` above). */
export function useLibraryData(db: TsundoDatabase): LibraryData {
  resetSnapshotFor(db);
  const [items, setItems] = useState<RxDocument<LibraryItem>[]>(cachedItems);
  const [cards, setCards] = useState<Map<string, CardMeta>>(cachedCards);
  const [tvCatalogs, setTvCatalogs] =
    useState<Map<string, TvSeason[]>>(cachedTvCatalogs);

  useEffect(() => {
    const sub = db.library_items
      .find({ selector: { status: { $in: [...NON_FINISHED_STATUSES] } } })
      .$.subscribe((found) => {
        // The first emission after a remount usually repeats the cached
        // snapshot (RxDB reuses unchanged document instances). Skipping it
        // avoids re-rendering every card while the view transition back to
        // the library is still animating.
        if (sameDocs(cachedItems, found)) return;
        cachedItems = [...found];
        setItems(cachedItems);
      });
    return () => sub.unsubscribe();
  }, [db]);

  const idsKey = useMemo(
    () => [...new Set(items.map((item) => item.id))].sort().join(","),
    [items],
  );

  useEffect(
    () =>
      subscribeCardCaches(
        db,
        idsKey ? idsKey.split(",") : [],
        (prefix, found) => {
          const next = mergeCards(cachedCards, prefix, found);
          if (next === cachedCards) return;
          cachedCards = next;
          setCards(cachedCards);
        },
      ),
    [db, idsKey],
  );

  const inProgressTvIds = useMemo(
    () =>
      [
        ...new Set(
          items
            .filter(
              (i) =>
                i.mediaType === "tv" &&
                STATUS_META_GROUP[i.status] === "in-progress",
            )
            .map((i) => i.sourceId),
        ),
      ].sort(),
    [items],
  );
  const tvCatalogKey = inProgressTvIds.join(",");

  useEffect(() => {
    void refreshCardCaches(db, items);
    // idsKey is the stable dependency; items only matter via their ids.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [db, idsKey]);

  useEffect(() => {
    let active = true;
    // The view-transition cache should not retain catalogs for shows that
    // left this shelf, even after many detail-page visits.
    const referenced = new Set(inProgressTvIds.map((id) => `tv:${id}`));
    if ([...cachedTvCatalogs.keys()].some((id) => !referenced.has(id))) {
      cachedTvCatalogs = new Map(
        [...cachedTvCatalogs].filter(([id]) => referenced.has(id)),
      );
      setTvCatalogs(cachedTvCatalogs);
    }
    for (const id of inProgressTvIds) {
      if (cachedTvCatalogs.has(`tv:${id}`)) continue;
      void authFetch(`/api/tv/by-id/${encodeURIComponent(id)}`)
        .then((res) => (res.ok ? (res.json() as Promise<TvDetailDto>) : null))
        .then((meta) => {
          if (!active || !meta) return;
          cachedTvCatalogs = new Map(cachedTvCatalogs).set(
            `tv:${meta.tmdbId}`,
            meta.seasons,
          );
          setTvCatalogs(cachedTvCatalogs);
        })
        .catch(() => {});
    }
    return () => {
      active = false;
    };
    // tvCatalogKey is the stable dep; inProgressTvIds is derived from it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tvCatalogKey]);

  return { items, cards, tvCatalogs };
}
