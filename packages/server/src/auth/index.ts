import {
  credentialsProblem,
  DEFAULT_LIBRARY_THEME,
  PASSWORD_MAX_LENGTH,
  passwordProblem,
  USERNAME_PATTERN,
  USERNAME_RULE,
  type AuthUser,
} from "@tsundo/shared";
import type { Context, Hono, MiddlewareHandler } from "hono";
import { sql, type Kysely } from "kysely";
import { createHash, randomBytes } from "node:crypto";
import { db as defaultDb } from "../db/index.js";
import type { Database } from "../db/types.js";
import { createRateLimit, isPublicCatalogRequest } from "../security.js";
import { usernameKey } from "./accounts.js";
import { hashPassword, verifyPassword } from "./passwords.js";

const TOKEN_BYTES = 32;

const USERNAME_TAKEN = "That username is already taken.";

export interface AuthStatus {
  setupRequired: boolean;
  authenticated: boolean;
  /** Null when not authenticated. */
  user: AuthUser | null;
  /** Whether anyone may sign up. The first account is made by setup either way. */
  registrationOpen: boolean;
}

export interface AuthTokenResponse {
  token: string;
  user: AuthUser;
}

interface ChangePasswordBody {
  currentPassword?: unknown;
  newPassword?: unknown;
}

interface CredentialsBody {
  username?: unknown;
  password?: unknown;
}

interface ChangeUsernameBody {
  currentPassword?: unknown;
  newUsername?: unknown;
}

interface SessionMeta {
  userAgent: string | null;
}

/** Reads `REGISTRATION`: anything but closed (the default) or open is a mistake. */
export function parseRegistration(value: string | undefined): boolean {
  if (!value || value === "closed") return false;
  if (value === "open") return true;
  throw new Error(
    `REGISTRATION must be "closed" or "open", not ${JSON.stringify(value)}`,
  );
}

export function registerAuthRoutes(
  app: Hono,
  database: Kysely<Database> = defaultDb,
  options: { trustProxy?: boolean; registrationOpen?: boolean } = {},
): void {
  const registrationOpen = options.registrationOpen ?? false;
  for (const path of ["login", "setup", "signup", "password", "username"]) {
    const checkLimit = createRateLimit({
      limit: 5,
      trustProxy: options.trustProxy,
    });
    app.use(`/api/auth/${path}`, async (c, next) => {
      if (c.req.method !== "POST") return next();
      const limited = checkLimit(c);
      if (limited) return limited;
      return next();
    });
  }
  app.get("/api/auth/status", async (c) => {
    const token = readToken(c);
    const setupRequired = !(await hasUsers(database));
    const user = token ? await sessionUser(database, token) : null;
    return c.json<AuthStatus>({
      setupRequired,
      authenticated: !!user,
      user,
      registrationOpen,
    });
  });

  app.post("/api/auth/setup", async (c) => {
    const credentials = await readCredentials(c);
    if (!credentials) {
      return c.json({ error: "username and password are required" }, 400);
    }
    if (await hasUsers(database)) {
      return c.json({ error: "setup is already complete" }, 409);
    }
    const problem = credentialsProblem(
      credentials.username,
      credentials.password,
    );
    if (problem) return c.json({ error: problem }, 400);
    const user = await createFirstUser(
      database,
      credentials.username,
      credentials.password,
    );
    if (!user) return c.json({ error: "setup is already complete" }, 409);
    const token = await createSession(database, user.id, metaFromContext(c));
    return c.json<AuthTokenResponse>({ token, user }, 201);
  });

  app.post("/api/auth/signup", async (c) => {
    if (!registrationOpen)
      return c.json({ error: "Sign-up is closed on this server." }, 403);
    // The first account is the admin, which only setup creates.
    if (!(await hasUsers(database)))
      return c.json({ error: "Set up the first account instead." }, 409);
    const credentials = await readCredentials(c);
    if (!credentials) {
      return c.json({ error: "username and password are required" }, 400);
    }
    const problem = credentialsProblem(
      credentials.username,
      credentials.password,
    );
    if (problem) return c.json({ error: problem }, 400);
    const user = await createUser(
      database,
      credentials.username,
      credentials.password,
    );
    if (!user) return c.json({ error: USERNAME_TAKEN }, 409);
    const token = await createSession(database, user.id, metaFromContext(c));
    return c.json<AuthTokenResponse>({ token, user }, 201);
  });

  app.post("/api/auth/login", async (c) => {
    const credentials = await readCredentials(c);
    if (!credentials) {
      return c.json({ error: "username and password are required" }, 400);
    }
    const user = await verifyLogin(
      database,
      credentials.username,
      credentials.password,
    );
    if (!user) return c.json({ error: "invalid credentials" }, 401);
    const token = await createSession(database, user.id, metaFromContext(c));
    return c.json<AuthTokenResponse>({ token, user });
  });

  app.post("/api/auth/logout", async (c) => {
    const token = readToken(c);
    if (!token) return c.json({ error: "unauthorized" }, 401);
    await revokeSession(database, token);
    return c.json({ ok: true });
  });

  app.post("/api/auth/password", async (c) => {
    const token = readToken(c);
    const user = token ? await sessionUser(database, token) : null;
    if (!user) return c.json({ error: "unauthorized" }, 401);

    const body = await c.req.json<ChangePasswordBody>().catch(() => null);
    const currentPassword =
      typeof body?.currentPassword === "string" ? body.currentPassword : "";
    const newPassword =
      typeof body?.newPassword === "string" ? body.newPassword : "";
    if (!currentPassword || !newPassword) {
      return c.json(
        { error: "currentPassword and newPassword are required" },
        400,
      );
    }
    const problem = passwordProblem(newPassword);
    if (problem) return c.json({ error: problem }, 400);

    if (!(await checkPassword(database, user.id, currentPassword)))
      return c.json({ error: "invalid password" }, 403);
    await database
      .updateTable("users")
      .set({
        password_hash: await hashPassword(newPassword),
        updated_at: Date.now(),
      })
      .where("id", "=", user.id)
      .execute();
    const nextToken = await replaceSessions(
      database,
      user.id,
      metaFromContext(c),
    );
    return c.json<AuthTokenResponse>({ token: nextToken, user });
  });

  app.post("/api/auth/username", async (c) => {
    const token = readToken(c);
    const user = token ? await sessionUser(database, token) : null;
    if (!user) return c.json({ error: "unauthorized" }, 401);

    const body = await c.req.json<ChangeUsernameBody>().catch(() => null);
    const currentPassword =
      typeof body?.currentPassword === "string" ? body.currentPassword : "";
    const newUsername =
      typeof body?.newUsername === "string" ? body.newUsername.trim() : "";
    if (!currentPassword || !newUsername) {
      return c.json(
        { error: "currentPassword and newUsername are required" },
        400,
      );
    }
    if (!USERNAME_PATTERN.test(newUsername))
      return c.json({ error: USERNAME_RULE }, 400);

    if (!(await checkPassword(database, user.id, currentPassword)))
      return c.json({ error: "invalid password" }, 403);
    try {
      await database
        .updateTable("users")
        .set({
          username: newUsername,
          username_key: usernameKey(newUsername),
          updated_at: Date.now(),
        })
        .where("id", "=", user.id)
        .execute();
    } catch (err) {
      if (isUniqueConstraintError(err))
        return c.json({ error: USERNAME_TAKEN }, 409);
      throw err;
    }
    const nextToken = await replaceSessions(
      database,
      user.id,
      metaFromContext(c),
    );
    return c.json<AuthTokenResponse>({
      token: nextToken,
      user: { ...user, username: newUsername },
    });
  });
}

export function createAuthMiddleware(
  database: Kysely<Database> = defaultDb,
  options: { publicCatalog?: boolean; trustProxy?: boolean } = {},
): MiddlewareHandler {
  const checkCatalogLimit = createRateLimit({
    limit: 10,
    trustProxy: options.trustProxy,
  });
  return async (c, next) => {
    if (c.req.path.startsWith("/api/auth/")) {
      return next();
    }

    const token = readToken(c);
    if (
      options.publicCatalog &&
      isPublicCatalogRequest(c.req.method, c.req.path)
    ) {
      if (token) {
        const session = await validateSession(database, token);
        if (!session) return c.json({ error: "unauthorized" }, 401);
        c.set("user", session.user);
        c.set("sessionId", session.id);
        return next();
      }

      const query = c.req.query("q");
      if (query && query.length > 200) {
        return c.json(
          { error: "Search queries must be 200 characters or fewer" },
          400,
        );
      }
      let cost = 1;
      if (/^\/api\/(games|movies|tv|books)$/.test(c.req.path)) {
        const raw = c.req.query("ids") ?? "";
        const ids = raw ? raw.split(",").map((id) => id.trim()) : [];
        if (
          ids.length > 10 ||
          ids.some(
            (id) => !/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id)),
          )
        ) {
          return c.json(
            {
              error:
                "Anonymous card requests accept at most 10 positive numeric ids",
            },
            400,
          );
        }
        // A batch may trigger one upstream call per id, so it consumes that
        // many units from the same quota as searches and detail pages.
        cost = Math.max(1, new Set(ids).size);
      }
      const limited = checkCatalogLimit(c, cost);
      if (limited) return limited;
      return next();
    }
    if (!token) return c.json({ error: "unauthorized" }, 401);

    const session = await validateSession(database, token);
    if (!session) return c.json({ error: "unauthorized" }, 401);
    c.set("user", session.user);
    c.set("sessionId", session.id);

    return next();
  };
}

/**
 * Creates the first account, an admin, or returns null when any account
 * exists. The check and the insert are one statement, so of two racing
 * setups exactly one wins.
 */
async function createFirstUser(
  database: Kysely<Database>,
  username: string,
  password: string,
): Promise<AuthUser | null> {
  // Data left without its account (its row deleted by hand to redo setup)
  // belongs to whoever sets the instance up again. Integrations count too:
  // otherwise a feed or import would live on where nobody can turn it off.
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
async function createUser(
  database: Kysely<Database>,
  username: string,
  password: string,
): Promise<AuthUser | null> {
  const id = randomBytes(16).toString("hex");
  const now = Date.now();
  const result = await database
    .insertInto("users")
    .values({
      id,
      username,
      username_key: usernameKey(username),
      password_hash: await hashPassword(password),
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

async function verifyLogin(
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

async function checkPassword(
  database: Kysely<Database>,
  userId: string,
  password: string,
): Promise<boolean> {
  const row = await database
    .selectFrom("users")
    .select("password_hash")
    .where("id", "=", userId)
    .executeTakeFirst();
  return (
    !!row?.password_hash && (await verifyPassword(password, row.password_hash))
  );
}

/** Signs the user out everywhere, then starts one new session. */
async function replaceSessions(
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

async function createSession(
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

async function hasUsers(database: Kysely<Database>): Promise<boolean> {
  const row = await database
    .selectFrom("users")
    .select("id")
    .limit(1)
    .executeTakeFirst();
  return !!row;
}

async function sessionUser(
  database: Kysely<Database>,
  token: string,
): Promise<AuthUser | null> {
  return (await validateSession(database, token))?.user ?? null;
}

/** An active session and the user it belongs to, or null. */
async function validateSession(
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

function toAuthUser(row: {
  id: string;
  username: string;
  is_admin: number;
}): AuthUser {
  return { id: row.id, username: row.username, isAdmin: row.is_admin === 1 };
}

async function revokeSession(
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

function readToken(c: Context): string | null {
  const header = c.req.header("authorization");
  if (header?.startsWith("Bearer ")) return header.slice("Bearer ".length);
  return c.req.query("token") ?? null;
}

async function readCredentials(c: Context): Promise<{
  username: string;
  password: string;
} | null> {
  const body = await c.req.json<CredentialsBody>().catch(() => null);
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

function metaFromContext(c: Context): SessionMeta {
  return { userAgent: c.req.header("user-agent") ?? null };
}

function isUniqueConstraintError(err: unknown): boolean {
  return err instanceof Error && /unique|constraint/i.test(err.message);
}
