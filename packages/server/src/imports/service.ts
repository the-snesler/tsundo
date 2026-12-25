import {
  DEFAULT_IMPORT_POLICY,
  IMPORT_SOURCES,
  importBucket,
  type BookLinkSource,
  type ImportBookLink,
  type ImportBucket,
  type ImportConnection,
  type ImportPolicy,
  type ImportPreview,
  type ImportPreviewGroup,
  type ImportSource,
  type ImportResult,
  type ImportConnectionInput,
  type ReplicatedLibraryItem,
} from "@tsundo/shared";
import type { Kysely } from "kysely";
import { z } from "zod";
import type { Database, ImportConnectionsTable } from "../db/types.js";
import { nextRev } from "../db/sequence.js";
import { cachedItemTitles } from "../metadata/itemTitles.js";
import { libraryItemRowToDoc, upsertLibraryItem } from "../sync/row.js";
import { emitChanges, type Change } from "../sync/stream.js";
import { runTvProgressPass } from "../tv/progress.js";
import { withCollectionWriteLock } from "../sync/writeQueue.js";
import { parseCron } from "./cron.js";
import {
  GoodreadsBookMatcher,
  listBookLinks,
  resetBookLink,
  setBookLink,
} from "./bookLinks.js";
import { mergeImportedItem } from "./merge.js";
import { entryFilter, importPolicySchema, readPolicy } from "./policy.js";
import { IMPORT_ADAPTERS, fetchSource, sourceDefaults } from "./sources.js";
import type {
  EntryFilter,
  ImportedItem,
  SourceConfig,
  SourceData,
} from "./types.js";

export type SourceLoader = (
  source: ImportSource,
  config: SourceConfig,
  wants: EntryFilter,
  userId: string,
) => Promise<SourceData>;

/** Runs after a successful import with the user's imported TV item ids. */
export type TvProgressHook = (
  database: Kysely<Database>,
  userId: string,
  itemIds: string[],
) => Promise<unknown>;

/** A large import may bring hundreds of shows with no cached card yet. */
const IMPORT_TV_REFRESH_LIMIT = 300;

const defaultTvProgress: TvProgressHook = (database, userId, itemIds) =>
  runTvProgressPass(database, {
    only: { userId, itemIds },
    refreshLimit: IMPORT_TV_REFRESH_LIMIT,
  });

const inputSchema = z
  .object({
    enabled: z.boolean(),
    schedule: z.string().trim().max(100),
    account: z.string().trim().max(200),
    baseUrl: z.string().trim().max(2000),
    apiKey: z.string().trim().max(2000).optional(),
    accessToken: z.string().trim().max(4000).optional(),
    policy: importPolicySchema.nullable().optional(),
  })
  .strict();

const PREVIEW_SAMPLES = 8;

const INTERRUPTED =
  "Import interrupted by a server restart. Run it again or wait for the next scheduled time.";

/** `import_connections.running`: which job holds the source, whether it is
 *  at work or still queued behind other imports. */
const IDLE = 0;
const IMPORTING = 1;
const PREVIEWING = 2;
type JobState = typeof IMPORTING | typeof PREVIEWING;

/** What applying a source's items under a policy does, before writing. */
interface ImportPlan {
  /** Keyed by item id: two source entries can resolve to the same title. */
  writes: Map<
    string,
    { doc: ReplicatedLibraryItem; existed: boolean; item: ImportedItem }
  >;
  /** The source status of every item the policy let through, for the ledger. */
  seen: Map<string, string>;
  /** Items already up to date, or deleted in the library. */
  unchanged: number;
  filtered: number;
  /** TV items in the library after the import, for the progress check. */
  tvIds: Set<string>;
}

export function publicConnection(
  row: ImportConnectionsTable,
): ImportConnection {
  return {
    source: row.source as ImportSource,
    enabled: row.enabled === 1,
    schedule: row.schedule,
    account: row.account,
    baseUrl: row.base_url,
    hasApiKey: !!row.api_key,
    hasAccessToken: !!row.access_token,
    policy: readPolicy(row.policy),
    running: row.running === IMPORTING,
    previewing: row.running === PREVIEWING,
    lastRunAt: row.last_run_at,
    lastError: row.last_error,
    lastResult: row.last_result
      ? (JSON.parse(row.last_result) as ImportResult)
      : null,
    lastPreview: row.last_preview
      ? (JSON.parse(row.last_preview) as ImportPreview)
      : null,
  };
}

function emptyConnection(
  userId: string,
  source: ImportSource,
): ImportConnectionsTable {
  return {
    user_id: userId,
    source,
    enabled: 0,
    schedule: "",
    account: "",
    base_url: "",
    api_key: "",
    access_token: "",
    running: IDLE,
    last_slot: null,
    last_run_at: null,
    last_error: null,
    last_result: null,
    policy: null,
    last_preview: null,
  };
}

/**
 * Applies the policy to a source's items against the user's library. Reads only:
 * the caller writes the plan inside its transaction, or summarizes it.
 */
async function planImport(
  db: Kysely<Database>,
  userId: string,
  source: ImportSource,
  items: ImportedItem[],
  policy: ImportPolicy,
  now: number,
): Promise<ImportPlan> {
  const wants = entryFilter(source, policy);
  const ledger = new Map(
    (
      await db
        .selectFrom("import_items")
        .select(["item_id", "status"])
        .where("user_id", "=", userId)
        .where("source", "=", source)
        .execute()
    ).map((row) => [row.item_id, row.status]),
  );
  const plan: ImportPlan = {
    writes: new Map(),
    seen: new Map(),
    unchanged: 0,
    filtered: 0,
    tvIds: new Set(),
  };
  for (const item of items) {
    if (!wants(item)) {
      plan.filtered++;
      continue;
    }
    const id = `${item.mediaType}:${item.sourceId}`;
    const pending = plan.writes.get(id);
    const row = pending
      ? undefined
      : await db
          .selectFrom("library_items")
          .selectAll()
          .where("user_id", "=", userId)
          .where("id", "=", id)
          .executeTakeFirst();
    const current = pending?.doc ?? (row ? libraryItemRowToDoc(row) : null);
    if (current?._deleted) {
      plan.unchanged++;
      continue;
    }
    if (current ? !policy.updateExisting : !policy.addNew) {
      plan.filtered++;
      continue;
    }
    const doc = mergeImportedItem(item, current, now, {
      // Edge-triggered: only a status change in the source moves the item,
      // so a status set by hand sticks until the source moves on.
      updateStatus: policy.updateStatuses && ledger.get(id) !== item.status,
    });
    plan.seen.set(id, item.status);
    if (item.mediaType === "tv") plan.tvIds.add(id);
    if (!doc) {
      plan.unchanged++;
      continue;
    }
    plan.writes.set(id, {
      doc,
      existed: pending ? pending.existed : !!current,
      item,
    });
  }
  // A new item takes the cached card's name over the source's, since that
  // is what the client shows once the card loads; the source's title is
  // the fallback. An existing item keeps its title unless it has none.
  const untitled = [...plan.writes.values()].filter(
    (write) => !write.existed || !write.doc.title,
  );
  const cached = await cachedItemTitles(
    db,
    untitled.map((write) => write.doc),
  );
  for (const write of untitled) {
    const title = cached.get(write.doc.id);
    if (title) write.doc = { ...write.doc, title };
  }
  return plan;
}

function previewGroups(
  plan: ImportPlan,
  existed: boolean,
): Partial<Record<ImportBucket, ImportPreviewGroup>> {
  const groups: Partial<Record<ImportBucket, ImportPreviewGroup>> = {};
  for (const write of plan.writes.values()) {
    if (write.existed !== existed) continue;
    const group = (groups[importBucket(write.item.status)] ??= {
      count: 0,
      samples: [],
    });
    group.count++;
    if (group.samples.length < PREVIEW_SAMPLES)
      group.samples.push(write.item.title ?? write.doc.id);
  }
  return groups;
}

/**
 * Runs imports one at a time, across every user and source, in the order they
 * were asked for: they share throttled upstreams (IGDB, Goodreads) and the
 * library write lock. Each user's source holds at most one place in the queue.
 */
export class ImportService {
  private stopping = false;
  /** Settles once every job queued so far has finished. Never rejects. */
  private tail: Promise<void> = Promise.resolve();
  /** The user's sources that are queued or running, by {@link jobKey}. */
  private readonly pending = new Map<string, JobState>();
  /** Scheduled slots that came up while a preview held the source, by
   *  {@link jobKey}. Queued as imports once the preview is done. */
  private readonly deferredSlots = new Map<string, number>();
  private readonly loadSource: SourceLoader;

  constructor(
    private readonly database: Kysely<Database>,
    loadSource?: SourceLoader,
    private readonly tvProgress: TvProgressHook = defaultTvProgress,
  ) {
    this.loadSource =
      loadSource ??
      ((source, config, wants, userId) =>
        fetchSource(
          source,
          config,
          {
            ...sourceDefaults,
            // A fresh matcher per run reloads links and the library index.
            books: new GoodreadsBookMatcher(database, userId, "bookorbit"),
          },
          wants,
        ));
  }

  /** Whether the user's source is queued or running. */
  isPending(userId: string, source: ImportSource): boolean {
    return this.pending.has(jobKey(userId, source));
  }

  /**
   * Lets the running import finish and turns every queued one away, marked as
   * interrupted. Should the process exit first, `resetInterrupted` marks
   * whatever is left on the next start.
   */
  async stop(): Promise<void> {
    this.stopping = true;
    await this.tail;
  }

  async disconnect(userId: string, source: ImportSource): Promise<void> {
    if (this.isPending(userId, source))
      throw new Error("Wait for the current import to finish.");
    await this.database.transaction().execute(async (trx) => {
      await trx
        .deleteFrom("import_connections")
        .where("user_id", "=", userId)
        .where("source", "=", source)
        .execute();
      // Matches belong to one source server; a new connection starts fresh.
      await trx
        .deleteFrom("import_book_links")
        .where("user_id", "=", userId)
        .where("source", "=", source)
        .execute();
      await trx
        .deleteFrom("import_items")
        .where("user_id", "=", userId)
        .where("source", "=", source)
        .execute();
    });
  }

  listBookLinks(
    userId: string,
    source: BookLinkSource,
  ): Promise<ImportBookLink[]> {
    return listBookLinks(this.database, userId, source);
  }

  /** Takes effect on the next import run. */
  setBookLink(
    userId: string,
    source: BookLinkSource,
    externalId: string,
    goodreadsId: number | null,
  ): Promise<ImportBookLink | null> {
    return setBookLink(this.database, userId, source, externalId, goodreadsId);
  }

  resetBookLink(
    userId: string,
    source: BookLinkSource,
    externalId: string,
  ): Promise<boolean> {
    return resetBookLink(this.database, userId, source, externalId);
  }

  async list(userId: string): Promise<ImportConnection[]> {
    const rows = await this.database
      .selectFrom("import_connections")
      .selectAll()
      .where("user_id", "=", userId)
      .execute();
    return IMPORT_SOURCES.map((source) =>
      publicConnection(
        rows.find((row) => row.source === source) ??
          emptyConnection(userId, source),
      ),
    );
  }

  /** The policy every one of the user's sources without its own follows. */
  async defaults(userId: string): Promise<ImportPolicy> {
    const row = await this.database
      .selectFrom("import_settings")
      .select("policy")
      .where("user_id", "=", userId)
      .executeTakeFirst();
    return readPolicy(row?.policy ?? null) ?? DEFAULT_IMPORT_POLICY;
  }

  async saveDefaults(userId: string, input: unknown): Promise<ImportPolicy> {
    const policy = importPolicySchema.parse(input);
    const value = { policy: JSON.stringify(policy) };
    await this.database.transaction().execute(async (trx) => {
      await trx
        .insertInto("import_settings")
        .values({ user_id: userId, ...value })
        .onConflict((oc) => oc.column("user_id").doUpdateSet(value))
        .execute();
      // Previews of sources following the defaults no longer apply.
      await trx
        .updateTable("import_connections")
        .set({ last_preview: null })
        .where("user_id", "=", userId)
        .where("policy", "is", null)
        .execute();
    });
    return policy;
  }

  async save(
    userId: string,
    source: ImportSource,
    input: ImportConnectionInput,
  ): Promise<ImportConnection> {
    const parsed = inputSchema.parse(input);
    if (parsed.schedule) parseCron(parsed.schedule);
    const current =
      (await this.database
        .selectFrom("import_connections")
        .selectAll()
        .where("user_id", "=", userId)
        .where("source", "=", source)
        .executeTakeFirst()) ?? emptyConnection(userId, source);
    if (current.running !== IDLE || this.isPending(userId, source))
      throw new Error(
        "Wait for the current import to finish before changing this connection.",
      );
    const config = IMPORT_ADAPTERS[source].normalizeConfig(
      {
        account: parsed.account,
        baseUrl: parsed.baseUrl.replace(/\/+$/, ""),
        apiKey: parsed.apiKey ?? current.api_key,
        accessToken: parsed.accessToken ?? current.access_token,
      },
      {
        account: current.account,
        baseUrl: current.base_url,
        apiKey: current.api_key,
        accessToken: current.access_token,
      },
    );
    // Only what the user edits: the job columns belong to `job`.
    const settings = {
      enabled: parsed.enabled ? 1 : 0,
      schedule: parsed.schedule,
      account: config.account,
      base_url: config.baseUrl,
      api_key: config.apiKey,
      access_token: config.accessToken,
      policy:
        parsed.policy === undefined
          ? current.policy
          : parsed.policy && JSON.stringify(parsed.policy),
      // An error or preview from the previous settings no longer describes
      // this connection.
      last_error: null,
      last_preview: null,
    };
    await this.database
      .insertInto("import_connections")
      .values({ ...current, ...settings })
      .onConflict((oc) =>
        oc.columns(["user_id", "source"]).doUpdateSet(settings),
      )
      .execute();
    return publicConnection({ ...current, ...settings });
  }

  /** Queues an import; resolves with its result once it has run. */
  run(
    userId: string,
    source: ImportSource,
    slot?: number,
  ): Promise<ImportResult> {
    return this.job(userId, source, IMPORTING, slot, async (data, policy) => {
      const result: ImportResult = {
        added: 0,
        updated: 0,
        skipped: data.skipped,
        filtered: data.filtered ?? 0,
        warnings: data.warnings.slice(0, 20),
      };
      const written: Change[] = [];
      let tvIds: string[] = [];
      // Fetching sources stays outside the write queue. Only the library
      // transaction and its checkpoint publication serialize with client pushes.
      await withCollectionWriteLock("library_items", async () => {
        // One transaction: malformed rows cannot leave a partially imported library.
        await this.database.transaction().execute(async (trx) => {
          const now = Date.now();
          const plan = await planImport(
            trx,
            userId,
            source,
            data.items,
            policy,
            now,
          );
          result.skipped += plan.unchanged;
          result.filtered = (result.filtered ?? 0) + plan.filtered;
          tvIds = [...plan.tvIds];
          for (const { doc, existed } of plan.writes.values()) {
            const seq = nextRev("library_items");
            await upsertLibraryItem(trx, userId, doc, seq);
            if (existed) result.updated++;
            else result.added++;
            written.push({ userId, doc, seq });
          }
          for (const [itemId, status] of plan.seen) {
            const seen = {
              user_id: userId,
              source,
              item_id: itemId,
              status,
              seen_at: now,
            };
            await trx
              .insertInto("import_items")
              .values(seen)
              .onConflict((oc) =>
                oc.columns(["user_id", "source", "item_id"]).doUpdateSet({
                  status,
                  seen_at: now,
                }),
              )
              .execute();
          }
        });
        emitChanges("library_items", written);
      });
      // Imported episode history only says "watching"; finish shows whose
      // season is over now rather than at the next hourly pass. Best effort:
      // the import itself already succeeded.
      if (tvIds.length)
        await this.tvProgress(this.database, userId, tvIds).catch(
          (error: unknown) =>
            console.error(
              `[imports] ${source} TV progress check failed:`,
              error instanceof Error ? error.message : error,
            ),
        );
      return {
        value: result,
        // The library changed under any earlier preview.
        fields: { last_result: JSON.stringify(result), last_preview: null },
      };
    });
  }

  /** Runs the source and the policy without writing; stored as `lastPreview`. */
  preview(userId: string, source: ImportSource): Promise<ImportPreview> {
    return this.job(
      userId,
      source,
      PREVIEWING,
      undefined,
      async (data, policy) => {
        const plan = await planImport(
          this.database,
          userId,
          source,
          data.items,
          policy,
          Date.now(),
        );
        const preview: ImportPreview = {
          at: Date.now(),
          added: previewGroups(plan, false),
          updated: previewGroups(plan, true),
          filtered: (data.filtered ?? 0) + plan.filtered,
          skipped: data.skipped + plan.unchanged,
          warnings: data.warnings.slice(0, 20),
        };
        return {
          value: preview,
          fields: { last_preview: JSON.stringify(preview) },
        };
      },
    );
  }

  /**
   * Claims the source, waits its turn, loads the source under its effective
   * policy, and hands the data to `work`, recording the outcome on the
   * connection. The claim comes before the wait, so a queued source already
   * shows as running and its settings cannot change underneath it.
   */
  private async job<T>(
    userId: string,
    source: ImportSource,
    state: JobState,
    slot: number | undefined,
    work: (
      data: SourceData,
      policy: ImportPolicy,
    ) => Promise<{ value: T; fields: Partial<ImportConnectionsTable> }>,
  ): Promise<T> {
    if (this.stopping) throw new Error("Server is shutting down.");
    const key = jobKey(userId, source);
    if (this.pending.has(key))
      throw new Error("This source is already being imported.");
    // Up to the first await this is synchronous, so the queue is in call order.
    this.pending.set(key, state);
    const turn = this.tail;
    const { promise: done, resolve: finish } = Promise.withResolvers<void>();
    this.tail = turn.then(() => done);
    let claimed = false;
    try {
      const claim = await this.updateConnection(userId, source)
        .set({ running: state, last_error: null })
        .where("running", "=", IDLE)
        // Two overlapping ticks must not run one slot twice.
        .$if(slot !== undefined, (query) =>
          query.where((eb) =>
            eb.or([eb("last_slot", "is", null), eb("last_slot", "!=", slot!)]),
          ),
        )
        .executeTakeFirst();
      if (Number(claim.numUpdatedRows) !== 1)
        throw new Error(
          "Save the source connection first, or wait for its running import.",
        );
      claimed = true;
      await turn;
      if (this.stopping) throw new ImportInterruptedError(INTERRUPTED);
      await this.updateConnection(userId, source)
        .set({
          ...(state === IMPORTING ? { last_run_at: Date.now() } : {}),
          ...(slot === undefined ? {} : { last_slot: slot }),
          running: state,
        })
        .execute();
      const row = await this.database
        .selectFrom("import_connections")
        .selectAll()
        .where("user_id", "=", userId)
        .where("source", "=", source)
        .executeTakeFirstOrThrow();
      const policy = readPolicy(row.policy) ?? (await this.defaults(userId));
      const data = await this.loadSource(
        source,
        {
          account: row.account,
          baseUrl: row.base_url,
          apiKey: row.api_key,
          accessToken: row.access_token,
        },
        entryFilter(source, policy),
        userId,
      );
      const { value, fields } = await work(data, policy);
      await this.updateConnection(userId, source)
        .set({
          ...fields,
          running: IDLE,
          last_error: null,
          ...(data.account ? { account: data.account.slice(0, 200) } : {}),
        })
        .execute();
      return value;
    } catch (error) {
      // Stored errors are deliberately terse; the log carries the detail
      // (source responses are logged in full by `sourceJson`).
      if (error instanceof ImportInterruptedError) {
        await this.updateConnection(userId, source)
          .set({ running: IDLE, last_error: error.message })
          .execute();
      } else if (claimed) {
        console.error(
          `[imports] ${source} ${state === PREVIEWING ? "preview" : "import"} failed for user ${userId}:`,
          error instanceof Error ? (error.stack ?? error.message) : error,
        );
        await this.updateConnection(userId, source)
          .set({
            running: IDLE,
            last_error:
              error instanceof Error &&
              /^(Steam|Trakt|BookOrbit|Source|IGDB)/.test(error.message)
                ? error.message.slice(0, 500)
                : "Import failed. Check source connectivity and credentials, then try again.",
          })
          .execute();
      }
      throw error;
    } finally {
      this.pending.delete(key);
      finish();
      const deferred = this.deferredSlots.get(key);
      this.deferredSlots.delete(key);
      if (deferred !== undefined)
        void this.run(userId, source, deferred).catch(() => {});
    }
  }

  private updateConnection(userId: string, source: ImportSource) {
    return this.database
      .updateTable("import_connections")
      .where("user_id", "=", userId)
      .where("source", "=", source);
  }

  /**
   * Queues every import due this minute, for every user, and resolves once
   * they have run. Ticks may overlap: a slot is queued the minute it comes
   * up, even while a long import of another user or source is running. A
   * source held by a preview imports after it, without being waited for. One
   * already importing needs no second run.
   */
  async tick(now = new Date()): Promise<void> {
    if (this.stopping) return;
    const slot = Math.floor(now.getTime() / 60_000);
    const rows = await this.database
      .selectFrom("import_connections")
      .selectAll()
      .where("enabled", "=", 1)
      .execute();
    const due = rows.filter(
      (row) =>
        row.schedule && row.last_slot !== slot && parseCron(row.schedule)(now),
    );
    await Promise.all(
      due.map(async (row) => {
        const source = row.source as ImportSource;
        const key = jobKey(row.user_id, source);
        if (this.pending.get(key) === PREVIEWING)
          this.deferredSlots.set(key, slot);
        else await this.run(row.user_id, source, slot).catch(() => {});
      }),
    );
  }

  /** On startup, before any job: whatever is still marked did not finish. */
  async resetInterrupted(): Promise<void> {
    await this.database
      .updateTable("import_connections")
      .set({ running: IDLE, last_error: INTERRUPTED })
      .where("running", "!=", IDLE)
      .execute();
  }
}

/** Turned away from the queue by a shutdown, before it started. */
class ImportInterruptedError extends Error {}

const jobKey = (userId: string, source: ImportSource) => `${source}:${userId}`;
