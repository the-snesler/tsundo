import type { AuthUser } from "@tsundo/shared";
import type { Kysely } from "kysely";
import type { Database } from "../db/types.js";
import { createUser, toAuthUser, usernameKey } from "./accounts.js";
import type { Identity } from "./oidc.js";

export type LinkResult = "linked" | "identity taken" | "user has another";

/** The user an identity signs in, by issuer and subject and nothing else. */
export async function findLinkedUser(
  database: Kysely<Database>,
  identity: Identity,
): Promise<AuthUser | null> {
  const row = await database
    .selectFrom("user_identities")
    .innerJoin("users", "users.id", "user_identities.user_id")
    .select(["users.id", "username", "is_admin"])
    .where("issuer", "=", identity.issuer)
    .where("subject", "=", identity.subject)
    .executeTakeFirst();
  if (!row) return null;
  await saveEmail(database, row.id, identity);
  return toAuthUser(row);
}

/** Links an identity to an account; linking the same two again is fine. */
export async function linkIdentity(
  database: Kysely<Database>,
  userId: string,
  identity: Identity,
): Promise<LinkResult> {
  const { issuer, subject } = identity;
  await database
    .insertInto("user_identities")
    .values({ issuer, subject, user_id: userId, created_at: Date.now() })
    .onConflict((oc) => oc.doNothing())
    .execute();
  const owner = await database
    .selectFrom("user_identities")
    .select("user_id")
    .where("issuer", "=", issuer)
    .where("subject", "=", subject)
    .executeTakeFirst();
  if (!owner) return "user has another";
  if (owner.user_id !== userId) return "identity taken";
  await saveEmail(database, userId, identity);
  return "linked";
}

class Unlinkable extends Error {}

/** Creates an account without a password that the identity signs in to. */
export async function createLinkedUser(
  database: Kysely<Database>,
  username: string,
  identity: Identity,
): Promise<AuthUser | "name taken" | "identity taken"> {
  try {
    return await database.transaction().execute(async (trx) => {
      const user = await createUser(trx, username, null);
      if (!user) return "name taken";
      if ((await linkIdentity(trx, user.id, identity)) !== "linked")
        throw new Unlinkable(); // Takes the account back as well.
      return user;
    });
  } catch (error) {
    if (error instanceof Unlinkable) return "identity taken";
    throw error;
  }
}

/** Removes the user's identity, unless they have no password to fall back on. */
export async function unlinkIdentity(
  database: Kysely<Database>,
  userId: string,
  issuer: string,
): Promise<boolean> {
  return database.transaction().execute(async (trx) => {
    const updated = await trx
      .updateTable("users")
      .set({ email: null })
      .where("id", "=", userId)
      .where("password_hash", "is not", null)
      .executeTakeFirst();
    if (updated.numUpdatedRows === 0n) return false;
    await trx
      .deleteFrom("user_identities")
      .where("user_id", "=", userId)
      .where("issuer", "=", issuer)
      .execute();
    return true;
  });
}

/** Whether the user is linked at this issuer, and the email it gave. */
export async function linkedAccount(
  database: Kysely<Database>,
  userId: string,
  issuer: string,
): Promise<{ linked: boolean; email: string | null }> {
  const row = await database
    .selectFrom("user_identities")
    .innerJoin("users", "users.id", "user_identities.user_id")
    .select("email")
    .where("user_id", "=", userId)
    .where("issuer", "=", issuer)
    .executeTakeFirst();
  return { linked: !!row, email: row?.email ?? null };
}

async function saveEmail(
  database: Kysely<Database>,
  userId: string,
  { email }: Identity,
): Promise<void> {
  if (email)
    await database
      .updateTable("users")
      .set({ email })
      .where("id", "=", userId)
      .execute();
}

/** Their name at the provider bent to the rules for usernames, with a number
 *  when it is taken; "" when nothing usable is left. */
export async function suggestUsername(
  database: Kysely<Database>,
  identity: Identity,
): Promise<string> {
  const base = (identity.username ?? identity.email ?? "")
    .replace(/@.*$/, "")
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/[^A-Za-z0-9_-]+/g, "-")
    .replace(/^-+/, "")
    .slice(0, 32)
    .replace(/-+$/, "");
  if (base.length < 2) return "";
  const names = [
    base,
    ...[2, 3, 4, 5, 6, 7, 8, 9].map((n) => `${base.slice(0, 30)}-${n}`),
  ];
  const taken = await database
    .selectFrom("users")
    .select("username_key")
    .where("username_key", "in", names.map(usernameKey))
    .execute();
  const keys = new Set(taken.map((row) => row.username_key));
  return names.find((name) => !keys.has(usernameKey(name))) ?? "";
}
