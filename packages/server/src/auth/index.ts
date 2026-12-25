import {
  credentialsProblem,
  passwordProblem,
  USERNAME_PATTERN,
  USERNAME_RULE,
  type AccountInfo,
  type AuthUser,
} from "@tsundo/shared";
import type { Hono, MiddlewareHandler } from "hono";
import type { Kysely } from "kysely";
import { db as defaultDb } from "../db/index.js";
import type { Database } from "../db/types.js";
import { createRateLimit, isPublicCatalogRequest } from "../security.js";
import {
  createFirstUser,
  createUser,
  getPasswordHash,
  hasUsers,
  isUniqueConstraintError,
  USERNAME_TAKEN,
  usernameKey,
  verifyLogin,
} from "./accounts.js";
import { linkedAccount } from "./identities.js";
import type { OidcConfig } from "./oidc.js";
import { hashPassword, verifyPassword } from "./passwords.js";
import {
  createSession,
  metaFromContext,
  readCredentials,
  readToken,
  replaceSessions,
  revokeSession,
  sessionUser,
  validateSession,
} from "./sessions.js";
import { registerSsoRoutes } from "./ssoRoutes.js";

export interface AuthStatus {
  setupRequired: boolean;
  authenticated: boolean;
  /** Null when not authenticated. */
  user: AuthUser | null;
  /** Whether anyone may sign up. The first account is made by setup either way. */
  registrationOpen: boolean;
  /** What to call single sign-on; null when the server has none. */
  ssoLabel: string | null;
}

export interface AuthTokenResponse {
  token: string;
  user: AuthUser;
}

interface ChangePasswordBody {
  currentPassword?: unknown;
  newPassword?: unknown;
}

interface ChangeUsernameBody {
  currentPassword?: unknown;
  newUsername?: unknown;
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
  options: {
    trustProxy?: boolean;
    registrationOpen?: boolean;
    oidc?: OidcConfig | null;
  } = {},
): void {
  const { trustProxy, registrationOpen = false, oidc = null } = options;
  for (const paths of [
    // One quota: both try a username and password.
    ["login", "oidc/login"],
    ["setup"],
    ["signup"],
    ["password"],
    ["username"],
  ]) {
    const checkLimit = createRateLimit({ limit: 5, trustProxy });
    for (const path of paths)
      app.use(`/api/auth/${path}`, async (c, next) => {
        if (c.req.method !== "POST") return next();
        const limited = checkLimit(c);
        if (limited) return limited;
        return next();
      });
  }
  if (oidc) registerSsoRoutes(app, database, { config: oidc, trustProxy });

  app.get("/api/auth/status", async (c) => {
    const token = readToken(c);
    const setupRequired = !(await hasUsers(database));
    const user = token ? await sessionUser(database, token) : null;
    return c.json<AuthStatus>({
      setupRequired,
      authenticated: !!user,
      user,
      registrationOpen,
      ssoLabel: oidc?.label ?? null,
    });
  });

  app.get("/api/auth/account", async (c) => {
    const token = readToken(c);
    const user = token ? await sessionUser(database, token) : null;
    if (!user) return c.json({ error: "unauthorized" }, 401);
    return c.json<AccountInfo>({
      hasPassword: (await getPasswordHash(database, user.id)) !== null,
      sso: oidc && {
        label: oidc.label,
        ...(await linkedAccount(database, user.id, oidc.issuer)),
      },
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
      await hashPassword(credentials.password),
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
    const problem = passwordProblem(newPassword);
    if (problem) return c.json({ error: problem }, 400);

    const currentHash = await getPasswordHash(database, user.id);
    const nextHash = await hashPassword(newPassword);
    const updated =
      (await allowsChange(currentHash, currentPassword)) &&
      (await database
        .updateTable("users")
        .set({ password_hash: nextHash, updated_at: Date.now() })
        .where("id", "=", user.id)
        // Somebody may have set a first password meanwhile.
        .where("password_hash", currentHash === null ? "is" : "=", currentHash)
        .executeTakeFirst());
    if (!updated || updated.numUpdatedRows === 0n)
      return c.json({ error: "invalid password" }, 403);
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
    if (!USERNAME_PATTERN.test(newUsername))
      return c.json({ error: USERNAME_RULE }, 400);

    const currentHash = await getPasswordHash(database, user.id);
    if (!(await allowsChange(currentHash, currentPassword)))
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

/** Whether the credentials may be changed. Without a password, as for someone
 *  who only uses single sign-on, there is none to ask for. */
async function allowsChange(
  currentHash: string | null,
  currentPassword: string,
): Promise<boolean> {
  return currentHash === null || verifyPassword(currentPassword, currentHash);
}
