import {
  SSO_ERRORS,
  USERNAME_PATTERN,
  USERNAME_RULE,
  type SsoChoice,
  type SsoError,
  type SsoStart,
} from "@tsundo/shared";
import type { Context, Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { Kysely } from "kysely";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { Database } from "../db/types.js";
import { createRateLimit } from "../security.js";
import {
  allowsChange,
  getPasswordHash,
  hasUsers,
  USERNAME_TAKEN,
  verifyLogin,
} from "./accounts.js";
import {
  createLinkedUser,
  findLinkedUser,
  linkIdentity,
  suggestUsername,
  unlinkIdentity,
  type LinkResult,
} from "./identities.js";
import {
  OidcProvider,
  SsoFailure,
  type AuthorizationChecks,
  type Identity,
  type OidcConfig,
} from "./oidc.js";
import { OneTimeStore } from "./oneTimeStore.js";
import {
  createSession,
  metaFromContext,
  readCredentials,
  readToken,
  sessionUser,
} from "./sessions.js";

/** Long enough to sign in at the provider, with a second factor. */
const FLOW_MS = 10 * 60_000;
/** The client collects the outcome as soon as it loads. */
const CODE_MS = 60_000;
/** To pick a username, or remember a password. */
const TICKET_MS = 10 * 60_000;
const MAX_PENDING = 5_000;

const BASE = "/api/auth/oidc";

/** What the browser tab that started a sign-in is entitled to. */
interface Origin {
  /** Held by that tab only, never in a URL. */
  verifier: string;
  /** The signed-in user who asked to link an identity; null to log in. */
  linkTo: string | null;
}

interface Flow extends Origin, AuthorizationChecks {
  url: string;
  /** The cookie of the browser sent to the provider, once it has been. */
  browser: string | null;
}

/**
 * Single sign-on. A sign-in passes through these steps:
 *
 * 1. `start`, by the client: remembers the flow, answers with a `verifier` for
 *    that tab to keep.
 * 2. `authorize`, by navigation: sets a cookie, goes on to the provider.
 * 3. `callback`, from the provider: needs that cookie; checks the answer and
 *    returns to the client with a one-time code in the URL fragment.
 * 4. `exchange`, by the client: the code and the verifier together get a
 *    session, a linked identity, or a ticket for step 5.
 * 5. `create` or `login`: the ticket becomes a new account, or is linked to the
 *    one whose password is given.
 *
 * Nothing is decided before step 4, so a link to any step that is passed on to
 * somebody else is worthless: the browser that signed in at the provider has
 * the code, the tab that started has the verifier, and linking also takes the
 * session of the user who asked for it.
 */
export function registerSsoRoutes(
  app: Hono,
  database: Kysely<Database>,
  {
    config,
    trustProxy,
    checkLoginLimit,
  }: {
    config: OidcConfig;
    trustProxy?: boolean;
    /** The quota for trying passwords, shared with ordinary logins. */
    checkLoginLimit: ReturnType<typeof createRateLimit>;
  },
): void {
  const provider = new OidcProvider(config);
  const flows = new OneTimeStore<Flow>({ ttlMs: FLOW_MS, max: MAX_PENDING });
  const outcomes = new OneTimeStore<Origin & { identity: Identity }>({
    ttlMs: CODE_MS,
    max: MAX_PENDING,
  });
  const tickets = new OneTimeStore<Identity>({
    ttlMs: TICKET_MS,
    max: MAX_PENDING,
  });
  const secure = config.publicUrl.startsWith("https:");
  const cookiePath = { path: BASE, secure };

  for (const path of ["start", "exchange", "create"]) {
    const checkLimit = createRateLimit({ limit: 20, trustProxy });
    app.use(`${BASE}/${path}`, async (c, next) => {
      if (c.req.method !== "POST") return next();
      return checkLimit(c) ?? next();
    });
  }
  app.use(`${BASE}/*`, async (c, next) => {
    await next();
    c.header("Cache-Control", "no-store");
    c.header("Referrer-Policy", "no-referrer");
  });

  const refuse = (
    c: Context,
    reason: SsoError,
    status: 400 | 409 | 410 | 502,
  ) => c.json({ error: SSO_ERRORS[reason] }, status);
  const toClient = (c: Context, outcome: Record<string, string>) =>
    c.redirect(
      `${config.appOrigin}/#${new URLSearchParams(outcome).toString()}`,
    );
  const caller = async (c: Context) => {
    const token = readToken(c);
    return token ? sessionUser(database, token) : null;
  };
  const signIn = async (c: Context, userId: string) =>
    createSession(database, userId, metaFromContext(c));

  app.post(`${BASE}/start`, async (c) => {
    const field = await readBody(c);
    const linking = field("intent") === "link";
    const user = linking ? await caller(c) : null;
    if (linking && !user) return c.json({ error: "unauthorized" }, 401);
    // Another way in, which outlives a new password: like any change of
    // credentials it takes the current one, not just an open session.
    const hash = user && (await getPasswordHash(database, user.id));
    if (hash) {
      const limited = checkLoginLimit(c);
      if (limited) return limited;
      if (!(await allowsChange(hash, field("currentPassword"))))
        return c.json({ error: "invalid password" }, 403);
    }
    if (!(await hasUsers(database))) return refuse(c, "setup", 409);
    let trip;
    try {
      trip = await provider.begin();
    } catch (error) {
      if (error instanceof SsoFailure) return refuse(c, error.reason, 502);
      throw error;
    }
    const verifier = randomBytes(32).toString("base64url");
    flows.add(
      { ...trip, verifier, linkTo: user?.id ?? null, browser: null },
      trip.state,
    );
    const query = new URLSearchParams({ state: trip.state });
    return c.json<SsoStart>({
      url: `${config.publicUrl}${BASE}/authorize?${query}`,
      verifier,
      returnOrigin: config.appOrigin,
    });
  });

  // A navigation of its own, because a separately hosted client could not have
  // the cookie set by a fetch.
  app.get(`${BASE}/authorize`, (c) => {
    const flow = flows.get(c.req.query("state") ?? "");
    if (!flow || flow.browser) return toClient(c, { sso_error: "expired" });
    flow.browser = randomBytes(32).toString("base64url");
    setCookie(c, cookieName(flow.state), flow.browser, {
      ...cookiePath,
      httpOnly: true,
      // Still sent when the provider navigates back here.
      sameSite: "Lax",
      maxAge: FLOW_MS / 1000,
    });
    return c.redirect(flow.url);
  });

  app.get(`${BASE}/callback`, async (c) => {
    const flow = flows.take(c.req.query("state") ?? "");
    const cookie = flow && getCookie(c, cookieName(flow.state));
    if (!flow?.browser || !cookie || !sameSecret(cookie, flow.browser))
      return toClient(c, { sso_error: "expired" });
    deleteCookie(c, cookieName(flow.state), cookiePath);
    try {
      const identity = await provider.finish(new URL(c.req.url).search, flow);
      const { verifier, linkTo } = flow;
      return toClient(c, { sso: outcomes.add({ verifier, linkTo, identity }) });
    } catch (error) {
      if (!(error instanceof SsoFailure)) throw error;
      return toClient(c, { sso_error: error.reason });
    }
  });

  app.post(`${BASE}/exchange`, async (c) => {
    const field = await readBody(c);
    const outcome = outcomes.take(field("code"));
    if (!outcome || !sameSecret(field("verifier"), outcome.verifier))
      return refuse(c, "expired", 400);
    const { identity, linkTo } = outcome;

    if (linkTo) {
      const user = await caller(c);
      if (!user) return c.json({ error: "unauthorized" }, 401);
      if (user.id !== linkTo) return refuse(c, "expired", 400);
      const result = await linkIdentity(database, user.id, identity);
      return result === "linked"
        ? c.json({ linked: true })
        : c.json({ error: linkProblem(result, config.label) }, 409);
    }

    const user = await findLinkedUser(database, identity);
    if (user) return c.json({ token: await signIn(c, user.id), user });
    if (!(await hasUsers(database))) return refuse(c, "setup", 409);
    return c.json<{ choose: SsoChoice }>({
      choose: {
        ticket: tickets.add(identity),
        label: config.label,
        username: await suggestUsername(database, identity),
      },
    });
  });

  app.post(`${BASE}/create`, async (c) => {
    const field = await readBody(c);
    const ticket = field("ticket");
    const identity = tickets.get(ticket);
    if (!identity) return refuse(c, "expired", 410);
    const name = field("username").trim();
    if (!USERNAME_PATTERN.test(name))
      return c.json({ error: USERNAME_RULE }, 400);
    if (!(await hasUsers(database))) return refuse(c, "setup", 409);
    const user = await createLinkedUser(database, name, identity);
    if (user === "name taken") return c.json({ error: USERNAME_TAKEN }, 409);
    tickets.take(ticket);
    // Another tab was faster; the identity has an account by now.
    if (user === "identity taken") return refuse(c, "expired", 410);
    return c.json({ token: await signIn(c, user.id), user }, 201);
  });

  app.post(`${BASE}/login`, async (c) => {
    const limited = checkLoginLimit(c);
    if (limited) return limited;
    const ticket = (await readBody(c))("ticket");
    const identity = tickets.get(ticket);
    if (!identity) return refuse(c, "expired", 410);
    const credentials = await readCredentials(c);
    const user =
      credentials &&
      (await verifyLogin(database, credentials.username, credentials.password));
    if (!user) return c.json({ error: "invalid credentials" }, 401);
    const result = await linkIdentity(database, user.id, identity);
    if (result !== "linked")
      return c.json({ error: linkProblem(result, config.label) }, 409);
    tickets.take(ticket);
    return c.json({ token: await signIn(c, user.id), user });
  });

  app.delete(`${BASE}/link`, async (c) => {
    const user = await caller(c);
    if (!user) return c.json({ error: "unauthorized" }, 401);
    return (await unlinkIdentity(database, user.id, config.issuer))
      ? c.json({ ok: true })
      : c.json(
          {
            error: `Set a password first. ${config.label} is your only way to log in.`,
          },
          409,
        );
  });
}

/** One per flow, so that two tabs can be signing in at once. */
const cookieName = (state: string) => `tsundo_sso_${state.slice(0, 12)}`;

function linkProblem(
  result: Exclude<LinkResult, "linked">,
  label: string,
): string {
  return result === "identity taken"
    ? `That ${label} login already belongs to another account here.`
    : `This account is already linked to a different ${label} login.`;
}

/** Reads the body's string fields by name; a missing one is "". */
async function readBody(c: Context): Promise<(name: string) => string> {
  const body = await c.req.json<Record<string, unknown>>().catch(() => null);
  return (name) => {
    const value = body?.[name];
    return typeof value === "string" ? value : "";
  };
}

function sameSecret(a: string, b: string): boolean {
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(a), digest(b));
}
