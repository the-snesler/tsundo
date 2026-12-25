import { PASSWORD_MAX_LENGTH, type AuthUser } from "@tsundo/shared";
import type { Context } from "hono";
import type { Kysely } from "kysely";
import { createHash, randomBytes } from "node:crypto";
import { db as defaultDb } from "../db/index.js";
import type { Database } from "../db/types.js";
import { toAuthUser } from "./accounts.js";

const TOKEN_BYTES = 32;

interface SessionMeta {
  userAgent: string | null;
}

/** Signs the user out everywhere, then starts one new session. */
export async function replaceSessions(
  database: Kysely<Database>,
  userId: string,
  meta: SessionMeta,
): Promise<string> {
  await database
    .updateTable("auth_sessions")
    .set({ revoked_at: Date.now() })
    .where("user_id", "=", userId)
    .where("revoked_at", "is", null)
    .execute();
  return createSession(database, userId, meta);
}

export async function createSession(
  database: Kysely<Database>,
  userId: string,
  meta: SessionMeta,
): Promise<string> {
  const token = randomBytes(TOKEN_BYTES).toString("base64url");
  const now = Date.now();
  await database
    .insertInto("auth_sessions")
    .values({
      id: randomBytes(16).toString("hex"),
      user_id: userId,
      token_hash: hashToken(token),
      created_at: now,
      last_seen_at: now,
      user_agent: meta.userAgent,
      revoked_at: null,
    })
    .execute();
  return token;
}

export async function sessionUser(
  database: Kysely<Database>,
  token: string,
): Promise<AuthUser | null> {
  return (await validateSession(database, token))?.user ?? null;
}

/** An active session and the user it belongs to, or null. */
export async function validateSession(
  database: Kysely<Database>,
  token: string,
): Promise<{ id: string; user: AuthUser } | null> {
  const session = await database
    .selectFrom("auth_sessions")
    .innerJoin("users", "users.id", "auth_sessions.user_id")
    .select([
      "auth_sessions.id as session_id",
      "users.id",
      "users.username",
      "users.is_admin",
    ])
    .where("auth_sessions.token_hash", "=", hashToken(token))
    .where("auth_sessions.revoked_at", "is", null)
    .executeTakeFirst();
  if (!session) return null;

  await database
    .updateTable("auth_sessions")
    .set({ last_seen_at: Date.now() })
    .where("id", "=", session.session_id)
    .execute();
  return { id: session.session_id, user: toAuthUser(session) };
}

/**
 * Whether a session that was valid earlier still is. Long-lived responses ask
 * again before sending more: the session may have been revoked, or the user
 * deleted, by another request or by the CLI in another process.
 */
export async function isSessionActive(
  sessionId: string,
  database: Kysely<Database> = defaultDb,
): Promise<boolean> {
  const row = await database
    .selectFrom("auth_sessions")
    .innerJoin("users", "users.id", "auth_sessions.user_id")
    .select("auth_sessions.id")
    .where("auth_sessions.id", "=", sessionId)
    .where("auth_sessions.revoked_at", "is", null)
    .executeTakeFirst();
  return !!row;
}

export async function revokeSession(
  database: Kysely<Database>,
  token: string,
): Promise<void> {
  await database
    .updateTable("auth_sessions")
    .set({ revoked_at: Date.now() })
    .where("token_hash", "=", hashToken(token))
    .where("revoked_at", "is", null)
    .execute();
}

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function readToken(c: Context): string | null {
  const header = c.req.header("authorization");
  if (header?.startsWith("Bearer ")) return header.slice("Bearer ".length);
  return c.req.query("token") ?? null;
}

export function metaFromContext(c: Context): SessionMeta {
  return { userAgent: c.req.header("user-agent") ?? null };
}

/** The username and password in a request body, or null without both. */
export async function readCredentials(c: Context): Promise<{
  username: string;
  password: string;
} | null> {
  const body = await c.req.json<Record<string, unknown>>().catch(() => null);
  const username =
    typeof body?.username === "string"
      ? normalizeUsername(body.username)
      : null;
  const password =
    typeof body?.password === "string" &&
    body.password.length <= PASSWORD_MAX_LENGTH
      ? body.password
      : "";
  return username && password ? { username, password } : null;
}

function normalizeUsername(username: string): string | null {
  const trimmed = username.trim();
  return trimmed.length > 0 && trimmed.length <= 64 ? trimmed : null;
}
