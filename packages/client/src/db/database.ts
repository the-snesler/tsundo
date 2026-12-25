import type { LibraryItem } from "@tsundo/shared";
import { recordItemActivity } from "@tsundo/shared";
import type { BookCardDoc } from "./bookCards";
import type { GameCardDoc } from "./gameCards";
import type { MovieCardDoc } from "./movieCards";
import type { TvCardDoc } from "./tvCards";
import {
  addRxPlugin,
  randomToken,
  createRxDatabase,
  type RxCollection,
  type RxDatabase,
} from "rxdb";
import { RxDBDevModePlugin } from "rxdb/plugins/dev-mode";
import { RxDBMigrationSchemaPlugin } from "rxdb/plugins/migration-schema";
import { getRxStorageDexie } from "rxdb/plugins/storage-dexie";
import { wrappedValidateAjvStorage } from "rxdb/plugins/validate-ajv";
import { collections } from "./collections";
import { startCardCacheLifecycle } from "./cardCache";
import { databaseName, GUEST_SCOPE, type UserScope } from "../userScope";

addRxPlugin(RxDBMigrationSchemaPlugin);

if (import.meta.env.DEV) {
  addRxPlugin(RxDBDevModePlugin);
}

// The dev-mode plugin requires the storage to be wrapped in a schema
// validator (error DVM1). In prod we skip the validator for performance —
// the dev-mode plugin is never registered there either.
const storage = import.meta.env.DEV
  ? wrappedValidateAjvStorage({ storage: getRxStorageDexie() })
  : getRxStorageDexie();

export type LibraryItemCollection = RxCollection<LibraryItem>;
export interface TsundoCollections {
  library_items: LibraryItemCollection;
  game_metadata: RxCollection<GameCardDoc>;
  movie_metadata: RxCollection<MovieCardDoc>;
  tv_metadata: RxCollection<TvCardDoc>;
  book_metadata: RxCollection<BookCardDoc>;
}
export type TsundoDatabase = RxDatabase<TsundoCollections>;

const open = new Map<UserScope, Promise<TsundoDatabase>>();
/** Settles once every database closed so far has let go of its name. */
let closing: Promise<unknown> = Promise.resolve();

/**
 * The database of a user, replicated to their account, or of the guest shelf,
 * which never leaves the browser. Separate databases mean signing out never
 * exposes a library, and nobody's items can reach another's account.
 *
 * Memoized per scope: RxDB throws if a database of the same name is created
 * twice. Opening one closes any other user's, for two reasons: RxDB allows 16
 * collections at once and each database has five; and only one tab syncs a
 * database, so a tab that has signed out must not keep that role from others.
 */
export function getDatabase(scope: UserScope): Promise<TsundoDatabase> {
  const others = [...open].filter(
    ([other]) => other !== scope && other !== GUEST_SCOPE,
  );
  for (const [other, database] of others) {
    open.delete(other);
    const closed = database.then((db) => db.close()).catch(() => {});
    closing = Promise.all([closing, closed]);
  }
  const existing = open.get(scope);
  if (existing) return existing;

  // Waits for earlier closes too: this very database may still be closing.
  const promise = closing.then(() => createDatabase(databaseName(scope)));
  open.set(scope, promise);
  // A failure must not stick: the next caller tries again.
  promise.catch(() => {
    if (open.get(scope) === promise) open.delete(scope);
  });
  return promise;
}

async function createDatabase(name: string): Promise<TsundoDatabase> {
  const db = await createRxDatabase<TsundoCollections>({
    name,
    storage,
    multiInstance: true,
    eventReduce: true,
  });
  await db.addCollections(collections);
  db.library_items.preInsert((data) => {
    if (data.activity.length === 0)
      recordItemActivity(data, undefined, Date.now(), randomToken(24));
  }, false);
  db.library_items.preSave((data, previous) => {
    recordItemActivity(data, previous, Date.now(), randomToken(24));
  }, false);
  const stopCardCacheLifecycle = startCardCacheLifecycle(db);
  db.onClose.push(async () => stopCardCacheLifecycle());
  return db;
}
