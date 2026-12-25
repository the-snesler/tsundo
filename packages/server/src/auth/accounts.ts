import type { Kysely } from "kysely";
import { sql } from "kysely";
import type { Database } from "../db/types.js";
import { hashPassword } from "./passwords.js";

/** Usernames are unique by this, so "Sam" and "sam" are one account. */
export function usernameKey(username: string): string {
  return username.toLowerCase();
}

export interface Account {
  id: string;
  username: string;
  isAdmin: boolean;
  createdAt: number;
  /** Library items, not counting deleted ones. */
  items: number;
}

/** Every account, oldest first. */
export async function listAccounts(
  database: Kysely<Database>,
): Promise<Account[]> {
  const rows = await database
    .selectFrom("users")
    .select((eb) => [
      "id",
      "username",
      "is_admin",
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
