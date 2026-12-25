import {
  episodeKey,
  libraryItemDocSchema,
  tvFinishedMoment,
  tvWatchState,
  type ItemStatus,
  type ReplicatedLibraryItem,
  type TvMetadata,
  type TvWatchState,
} from "@tsundo/shared";
import type { Kysely } from "kysely";
import { db as defaultDb } from "../db/index.js";
import { nextRev } from "../db/sequence.js";
import type { Database } from "../db/types.js";
import { isCardFresh } from "../metadata/freshness.js";
import { refreshCards } from "../metadata/releaseRefresh.js";
import { libraryItemRowToDoc, upsertLibraryItem } from "../sync/row.js";
import { recordServerActivity } from "../imports/merge.js";
import { emitChanges, type Change } from "../sync/stream.js";
import { withCollectionWriteLock } from "../sync/writeQueue.js";
import { tvMetadataCollection } from "./routes.js";

/** TMDB card fetches per pass. One `/tv/{id}` call each (~100ms throttle),
 *  so an hourly pass covers ~1,200 shows a day. */
export const TV_PROGRESS_REFRESH_LIMIT = 50;

/** The only statuses the pass moves between; paused, dropped and planned
 *  shows are the user's call. */
const TRACKED: ItemStatus[] = ["active", "finished"];

export interface TvProgressDecision {
  /** Remembered per item; the status only changes when this does. */
  stateKey: string;
  state: TvWatchState;
  /** The status (and completions) to write, or null to leave it. */
  patch: Pick<ReplicatedLibraryItem, "status" | "completions"> | null;
}

/**
 * Latest UTC day the watcher is known to have finished or watched anything.
 * Only compared against TMDB air dates, which are days with no zone either,
 * so the UTC day of an instant is close enough here.
 */
function lastWatchDay(item: ReplicatedLibraryItem): string | null {
  const days = [
    ...item.completions,
    ...Object.entries(item.watchedEpisodes)
      .filter(([key, moment]) => moment && !key.startsWith("s0e"))
      .map(([, moment]) => moment),
  ]
    .map((moment) => moment.slice(0, 10))
    .sort();
  return days.at(-1) ?? null;
}

/**
 * The status the shared rule implies for a tracked show:
 * - active → finished once the season is over (completion: the moment the
 *   latest aired episode was watched);
 * - finished → active when the show is caught-up-but-airing (it was marked
 *   Watched mid-season), or behind on an episode that aired after the
 *   watcher's last known activity (new episodes). Without any known day, a
 *   finished show that is "behind" was just marked Watched without
 *   ticking episodes, so it stays put.
 */
export function decideTvStatus(
  item: ReplicatedLibraryItem,
  card: TvMetadata,
  today: string,
): TvProgressDecision | null {
  const state = tvWatchState(item.watchedEpisodes, card, today);
  const last = card.lastEpisodeToAir;
  if (!state || !last) return null;
  const stateKey = `${state}@${episodeKey(last.seasonNumber, last.episodeNumber)}`;
  let patch: TvProgressDecision["patch"] = null;
  if (item.status === "active" && state === "season-over") {
    const finished = tvFinishedMoment(item.watchedEpisodes, card);
    patch = {
      status: "finished",
      completions:
        finished && !item.completions.includes(finished)
          ? [...item.completions, finished].sort().slice(-100)
          : item.completions,
    };
  } else if (item.status === "finished") {
    const since = lastWatchDay(item);
    if (
      state === "caught-up" ||
      (state === "behind" && since !== null && last.airDate > since)
    )
      patch = { status: "active", completions: item.completions };
  }
  return { stateKey, state, patch };
}

export interface TvProgressChange {
  userId: string;
  id: string;
  name: string;
  from: ItemStatus;
  to: ItemStatus;
  state: TvWatchState;
}

export interface TvProgressOptions {
  now?: number;
  /** Limit the pass to these items of one user (e.g. a just-imported batch);
   *  without it the pass covers every user. */
  only?: { userId: string; itemIds: string[] };
  refreshLimit?: number;
  shouldStop?: () => boolean;
}

/**
 * One bounded pass over every user's shows: refresh the stalest TV cards of
 * active/finished ones (once per show, however many users track it), apply
 * {@link decideTvStatus} per user, and sync any status changes to clients.
 *
 * Edge-triggered: each item's last seen state lives in `tv_progress`, and a
 * status is only written when that state changes (a new episode airs, a
 * finale lands, the grace period lapses). A status the user picks by hand
 * therefore sticks until the show itself moves on.
 */
export async function runTvProgressPass(
  database: Kysely<Database> = defaultDb,
  {
    now = Date.now(),
    only,
    refreshLimit = TV_PROGRESS_REFRESH_LIMIT,
    shouldStop = () => false,
  }: TvProgressOptions = {},
): Promise<TvProgressChange[]> {
  if (only?.itemIds.length === 0) return [];
  let query = database
    .selectFrom("library_items")
    .selectAll()
    .where("media_type", "=", "tv")
    .where("deleted", "=", 0)
    .where("status", "in", TRACKED);
  if (only)
    query = query
      .where("user_id", "=", only.userId)
      .where("id", "in", only.itemIds);
  const rows = await query.execute();
  const tmdbIds = [
    ...new Set(
      rows
        .map((row) => Number(row.source_id))
        .filter((id) => Number.isSafeInteger(id) && id > 0),
    ),
  ];
  if (tmdbIds.length === 0) return [];

  let cards = await tvMetadataCollection.fetchCachedCards(database, tmdbIds);
  const due = tmdbIds
    .map((id) => ({ id, fetchedAt: cards.get(id)?.fetchedAt ?? 0 }))
    .filter(({ id }) => {
      const cached = cards.get(id);
      return (
        !cached ||
        !isCardFresh(tvMetadataCollection, cached.card, cached.fetchedAt, now)
      );
    })
    .sort((a, b) => a.fetchedAt - b.fetchedAt || a.id - b.id)
    .slice(0, refreshLimit)
    .map(({ id }) => id);
  if (due.length > 0 && !shouldStop()) {
    try {
      await refreshCards(database, tvMetadataCollection, due);
      cards = await tvMetadataCollection.fetchCachedCards(database, tmdbIds);
    } catch (error) {
      // Decide from whatever is cached; stale cards catch up next pass.
      console.error(
        "[tv-progress] could not refresh TV cards from TMDB:",
        error instanceof Error ? error.message : error,
      );
    }
  }
  if (shouldStop()) return [];

  const today = new Date(now).toISOString().slice(0, 10);
  let seenQuery = database.selectFrom("tv_progress").selectAll();
  if (only) seenQuery = seenQuery.where("user_id", "=", only.userId);
  const itemKey = (userId: string, itemId: string) => `${userId}|${itemId}`;
  const seen = new Map(
    (await seenQuery.execute()).map((record) => [
      itemKey(record.user_id, record.item_id),
      record.state_key,
    ]),
  );
  const pending = rows.filter((row) => {
    const card = cards.get(Number(row.source_id))?.card;
    const decision = card
      ? decideTvStatus(libraryItemRowToDoc(row), card, today)
      : null;
    return (
      decision && seen.get(itemKey(row.user_id, row.id)) !== decision.stateKey
    );
  });
  if (pending.length === 0) return [];

  const changes: TvProgressChange[] = [];
  const written: Change[] = [];
  await withCollectionWriteLock("library_items", async () => {
    await database.transaction().execute(async (trx) => {
      for (const { user_id: userId, id, source_id } of pending) {
        // Re-read under the lock: a client push may have landed meanwhile.
        const row = await trx
          .selectFrom("library_items")
          .selectAll()
          .where("user_id", "=", userId)
          .where("id", "=", id)
          .executeTakeFirst();
        const card = cards.get(Number(source_id))!.card;
        if (!row || row.deleted || !TRACKED.includes(row.status as ItemStatus))
          continue;
        const current = libraryItemRowToDoc(row);
        const decision = decideTvStatus(current, card, today);
        if (!decision) continue;
        if (decision.patch) {
          const updatedAt = Math.max(now, current.updatedAt + 1);
          const doc = recordServerActivity(
            libraryItemDocSchema.parse({
              ...current,
              ...decision.patch,
              updatedAt,
            }),
            current,
            updatedAt,
            "tv-progress",
          );
          const seq = nextRev("library_items");
          await upsertLibraryItem(trx, userId, doc, seq);
          written.push({ userId, doc, seq });
          changes.push({
            userId,
            id,
            name: card.name,
            from: current.status,
            to: doc.status,
            state: decision.state,
          });
        }
        await trx
          .insertInto("tv_progress")
          .values({
            user_id: userId,
            item_id: id,
            state_key: decision.stateKey,
            evaluated_at: now,
          })
          .onConflict((oc) =>
            oc.columns(["user_id", "item_id"]).doUpdateSet({
              state_key: decision.stateKey,
              evaluated_at: now,
            }),
          )
          .execute();
      }
    });
    emitChanges("library_items", written);
  });
  for (const change of changes)
    console.info(
      `[tv-progress] ${change.name} (${change.id}, user ${change.userId}): ${change.from} -> ${change.to} (${change.state})`,
    );
  return changes;
}
