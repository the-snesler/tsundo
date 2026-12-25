import { DEFAULT_LIBRARY_THEME, type AuthUser } from "@tsundo/shared";
import type { Kysely } from "kysely";
import { sql } from "kysely";
import { randomBytes } from "node:crypto";
import type { Database } from "../db/types.js";
import { hashPassword, verifyPassword } from "./passwords.js";

export const USERNAME_TAKEN = "That username is already taken.";

/** Usernames are unique by this, so "Sam" and "sam" are one account. */
export function usernameKey(username: string): string {
  return username.toLowerCase();
}

export interface Account {
  id: string;
  username: string;
  isAdmin: boolean;
  hasPassword: boolean;
  /** Issuers of the single sign-on identities linked to the account. */
  issuers: string[];
  createdAt: number;
  /** Library items, not counting deleted ones. */
  items: number;
}

/** Every account, oldest first. */
export async function listAccounts(
  database: Kysely<Database>,
): Promise<Account[]> {
  const identities = await database
    .selectFrom("user_identities")
    .select(["user_id", "issuer"])
    .execute();
  const rows = await database
    .selectFrom("users")
    .select((eb) => [
      "id",
      "username",
      "is_admin",
      "password_hash",
      "created_at",
      eb
        .selectFrom("library_items")
        .select((e) => e.fn.countAll<number>().as("count"))
        .whereRef("library_items.user_id", "=", "users.id")
        .where("deleted", "=", 0)
        .as("items"),
    ])
    .orderBy("created_at")
    .orderBy("id")
    .execute();
  return rows.map((row) => ({
    id: row.id,
    username: row.username,
    isAdmin: row.is_admin === 1,
    hasPassword: row.password_hash !== null,
    issuers: identities
      .filter((identity) => identity.user_id === row.id)
      .map((identity) => identity.issuer),
    createdAt: row.created_at,
    items: Number(row.items ?? 0),
  }));
}

export async function findAccount(
  database: Kysely<Database>,
  username: string,
): Promise<{ id: string; username: string } | null> {
  const row = await database
    .selectFrom("users")
    .select(["id", "username"])
    .where("username_key", "=", usernameKey(username.trim()))
    .executeTakeFirst();
  return row ?? null;
}

/** Sets a new password and signs the user out everywhere. */
export async function resetPassword(
  database: Kysely<Database>,
  userId: string,
  password: string,
): Promise<void> {
  // Hashed first: it is slow, and the transaction holds the write lock.
  const passwordHash = await hashPassword(password);
  const now = Date.now();
  await database.transaction().execute(async (trx) => {
    await trx
      .updateTable("users")
      .set({ password_hash: passwordHash, updated_at: now })
      .where("id", "=", userId)
      .execute();
    await trx
      .updateTable("auth_sessions")
      .set({ revoked_at: now })
      .where("user_id", "=", userId)
      .where("revoked_at", "is", null)
      .execute();
  });
}

/** Tables holding rows of users, by the convention that those have a
 *  `user_id`. Read from the schema, so a new table cannot be forgotten. */
export async function userTables(
  database: Kysely<Database>,
): Promise<string[]> {
  const { rows } = await sql<{ name: string }>`
    SELECT m.name FROM sqlite_master m, pragma_table_info(m.name) c
    WHERE m.type = 'table' AND c.name = 'user_id'
    ORDER BY m.name`.execute(database);
  return rows.map((row) => row.name);
}

/**
 * Deletes an account with everything it owns; returns how many rows each
 * table lost. The id goes into `deleted_users`, whose triggers refuse new rows
 * for it: a running server may be in the middle of an import for this user,
 * and must not write their library back.
 */
export async function deleteAccount(
  database: Kysely<Database>,
  userId: string,
): Promise<Map<string, number>> {
  return database.transaction().execute(async (trx) => {
    await trx
      .insertInto("deleted_users")
      .values({ id: userId, deleted_at: Date.now() })
      .execute();
    const removed = new Map<string, number>();
    for (const table of await userTables(trx)) {
      const result =
        await sql`DELETE FROM ${sql.table(table)} WHERE user_id = ${userId}`.execute(
          trx,
        );
      removed.set(table, Number(result.numAffectedRows ?? 0));
    }
    await trx.deleteFrom("users").where("id", "=", userId).execute();
    return removed;
  });
}

/**
 * Creates the first account, an admin, or returns null when any account
 * exists. The check and the insert are one statement, so of two racing
 * setups exactly one wins.
 */
export async function createFirstUser(
  database: Kysely<Database>,
  username: string,
  password: string,
): Promise<AuthUser | null> {
  // Data left without its account (its row deleted by hand to redo setup)
  // belongs to whoever sets the instance up again. Integrations count too:
  // otherwise a feed or import would live on where nobody can turn it off.
  // Logins do not: an old one must not open the new account, nor stay taken.
  await sql`DELETE FROM user_identities
    WHERE user_id NOT IN (SELECT id FROM users)`.execute(database);
  const orphan = await sql<{ user_id: string }>`
    SELECT user_id FROM library_items
    UNION ALL SELECT user_id FROM import_connections
    UNION ALL SELECT user_id FROM calendar_subscription
    UNION ALL SELECT user_id FROM logbook_feed
    UNION ALL SELECT user_id FROM notification_settings
    LIMIT 1`.execute(database);
  const id = orphan.rows[0]?.user_id ?? randomBytes(16).toString("hex");
  const now = Date.now();
  const passwordHash = await hashPassword(password);
  const result = await sql`
    INSERT INTO users (id, username, username_key, password_hash, is_admin,
      library_theme, show_progress_bars, separate_wishlist, created_at,
      updated_at)
    SELECT ${id}, ${username}, ${usernameKey(username)}, ${passwordHash}, 1,
      ${DEFAULT_LIBRARY_THEME}, 0, 0, ${now}, ${now}
    WHERE NOT EXISTS (SELECT 1 FROM users)`.execute(database);
  return Number(result.numAffectedRows) === 1
    ? { id, username, isAdmin: true }
    : null;
}

/**
 * Creates an ordinary account, or returns null when the name is taken. The
 * unique username_key decides, so of two racing sign-ups exactly one wins.
 */
export async function createUser(
  database: Kysely<Database>,
  username: string,
  passwordHash: string | null,
): Promise<AuthUser | null> {
  const id = randomBytes(16).toString("hex");
  const now = Date.now();
  const result = await database
    .insertInto("users")
    .values({
      id,
      username,
      username_key: usernameKey(username),
      password_hash: passwordHash,
      email: null,
      is_admin: 0,
      library_theme: DEFAULT_LIBRARY_THEME,
      show_progress_bars: 0,
      separate_wishlist: 0,
      created_at: now,
      updated_at: now,
    })
    .onConflict((oc) => oc.column("username_key").doNothing())
    .executeTakeFirst();
  return Number(result.numInsertedOrUpdatedRows) === 1
    ? { id, username, isAdmin: false }
    : null;
}

export async function verifyLogin(
  database: Kysely<Database>,
  username: string,
  password: string,
): Promise<AuthUser | null> {
  const row = await database
    .selectFrom("users")
    .select(["id", "username", "is_admin", "password_hash"])
    .where("username_key", "=", usernameKey(username))
    .executeTakeFirst();
  if (!row?.password_hash) return null;
  if (!(await verifyPassword(password, row.password_hash))) return null;
  return toAuthUser(row);
}

/** Whether the credentials may be changed. Without a password, as for someone
 *  who only uses single sign-on, there is none to ask for. */
export async function allowsChange(
  currentHash: string | null,
  currentPassword: string,
): Promise<boolean> {
  return currentHash === null || verifyPassword(currentPassword, currentHash);
}

export async function getPasswordHash(
  database: Kysely<Database>,
  userId: string,
): Promise<string | null> {
  const row = await database
    .selectFrom("users")
    .select("password_hash")
    .where("id", "=", userId)
    .executeTakeFirst();
  return row?.password_hash ?? null;
}

export async function hasUsers(database: Kysely<Database>): Promise<boolean> {
  const row = await database
    .selectFrom("users")
    .select("id")
    .limit(1)
    .executeTakeFirst();
  return !!row;
}

export function toAuthUser(row: {
  id: string;
  username: string;
  is_admin: number;
}): AuthUser {
  return { id: row.id, username: row.username, isAdmin: row.is_admin === 1 };
}

export function isUniqueConstraintError(err: unknown): boolean {
  return err instanceof Error && /unique|constraint/i.test(err.message);
}
