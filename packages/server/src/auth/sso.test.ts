import {
  SSO_ERRORS,
  type AccountInfo,
  type AuthUser,
  type SsoChoice,
  type SsoError,
  type SsoStart,
} from "@tsundo/shared";
import BetterSqlite3 from "better-sqlite3";
import { Hono } from "hono";
import { Kysely, SqliteDialect } from "kysely";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { runMigrations } from "../db/migrations.js";
import type { Database } from "../db/types.js";
import { FakeOidcProvider } from "./fakeOidcProvider.js";
import type * as AuthModule from "./index.js";
import { parseOidcConfig, type OidcConfig } from "./oidc.js";
import { OneTimeStore } from "./oneTimeStore.js";

process.env.DATABASE_URL = "sqlite://:memory:";
let auth: typeof AuthModule;
let database: Kysely<Database>;
let provider: FakeOidcProvider;
let app: Hono;
let config: OidcConfig;
let log: ReturnType<typeof vi.spyOn>;

const APP = "https://tsundo.example.com";
const PASSWORD = "long-enough";

interface Session {
  token: string;
  user: AuthUser;
}
interface Exchanged extends Partial<Session> {
  choose?: SsoChoice;
  linked?: boolean;
  error?: string;
}

/** A server with rate limits and pending sign-ins of its own. */
function serve() {
  app = new Hono();
  auth.registerAuthRoutes(app, database, { oidc: config });
}
beforeAll(async () => {
  auth = await import("./index.js");
});
beforeEach(async () => {
  database = new Kysely<Database>({
    dialect: new SqliteDialect({ database: new BetterSqlite3(":memory:") }),
  });
  await runMigrations(database);
  provider = new FakeOidcProvider();
  await provider.start();
  config = parseOidcConfig({
    OIDC_ISSUER: provider.issuer,
    OIDC_CLIENT_ID: provider.clientId,
    OIDC_CLIENT_SECRET: provider.clientSecret,
    OIDC_LABEL: "authentik",
    PUBLIC_URL: APP,
  })!;
  serve();
  log = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(async () => {
  vi.useRealTimers();
  log.mockRestore();
  await provider.stop();
  await database.destroy();
});

async function call(method: string, path: string, body?: object, by?: Session) {
  const response = await app.request(`/api/auth/${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      ...(by ? { authorization: `Bearer ${by.token}` } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: response.status, body: (await response.json()) as unknown };
}
async function ok<T>(...args: Parameters<typeof call>): Promise<T> {
  const { status, body } = await call(...args);
  expect(status, JSON.stringify(body)).toBeLessThan(300);
  return body as T;
}
const credentials = (username: string) => ({ username, password: PASSWORD });
const setup = (username = "Sam") =>
  ok<Session>("POST", "setup", credentials(username));

/** One browser's cookies. */
class Browser {
  readonly cookies = new Map<string, string>();
  readonly setCookies: string[] = [];

  /** Navigates within the server, and returns where it redirects to. */
  async open(url: string): Promise<string> {
    const { pathname, search } = new URL(url);
    // The host a proxy talks to, which must not end up anywhere.
    const response = await app.request(
      `http://internal:3001${pathname}${search}`,
      {
        headers: {
          cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; "),
        },
      },
    );
    for (const header of response.headers.getSetCookie()) {
      this.setCookies.push(header);
      const [, name, value] = /^([^=]+)=([^;]*)/.exec(header)!;
      if (value) this.cookies.set(name, value);
      else this.cookies.delete(name);
    }
    expect(response.status).toBe(302);
    return response.headers.get("location")!;
  }

  /** Follows a sign-in up to the provider's redirect back to the server. */
  async toCallback(startUrl: string): Promise<string> {
    const atProvider = await this.open(startUrl);
    expect(atProvider).toContain(provider.issuer);
    const response = await fetch(atProvider, { redirect: "manual" });
    return response.headers.get("location")!;
  }
}

const start = (by?: Session) =>
  ok<SsoStart>(
    "POST",
    "oidc/start",
    { intent: by ? "link" : "login", currentPassword: PASSWORD },
    by,
  );
/** The fragment the client is opened with. */
function fragment(location: string) {
  const url = new URL(location);
  expect(url.origin + url.pathname).toBe(`${APP}/`);
  expect(url.search).toBe("");
  return new URLSearchParams(url.hash.slice(1));
}
async function arrive(by?: Session, browser = new Browser()) {
  const { url, verifier } = await start(by);
  const result = fragment(await browser.open(await browser.toCallback(url)));
  return { code: result.get("sso"), error: result.get("sso_error"), verifier };
}
async function exchange(by?: Session) {
  const { code, error, verifier } = await arrive(by);
  expect(error).toBeNull();
  return call("POST", "oidc/exchange", { code, verifier }, by);
}
async function choice(): Promise<SsoChoice> {
  const { status, body } = await exchange();
  expect(status).toBe(200);
  return (body as Exchanged).choose!;
}
const create = async (username: string) =>
  ok<Session>("POST", "oidc/create", {
    ticket: (await choice()).ticket,
    username,
  });
const failsWith = async (reason: SsoError) => {
  expect((await arrive()).error).toBe(reason);
  expect(await sessions()).toBe(1);
};
const sessions = async () =>
  (await database.selectFrom("auth_sessions").select("id").execute()).length;
const identities = () =>
  database
    .selectFrom("user_identities")
    .select(["issuer", "subject", "user_id"])
    .execute();
const logged = () => log.mock.calls.flat().join("\n");

describe("configuration", () => {
  const complete = {
    OIDC_ISSUER: "https://auth.example.com/application/o/tsundo/",
    OIDC_CLIENT_ID: "id",
    OIDC_CLIENT_SECRET: "secret",
    PUBLIC_URL: "https://tsundo.example.com/",
  };

  it("is off without settings, and refuses a partial or wrong one", () => {
    expect(parseOidcConfig({})).toBeNull();
    expect(parseOidcConfig({ OIDC_ISSUER: "", PUBLIC_URL: APP })).toBeNull();
    for (const name of Object.keys(complete))
      expect(() => parseOidcConfig({ ...complete, [name]: "" })).toThrow(name);
    expect(() => parseOidcConfig({ OIDC_LABEL: "authentik" })).toThrow(
      "OIDC_ISSUER, OIDC_CLIENT_ID, OIDC_CLIENT_SECRET, PUBLIC_URL",
    );
    for (const [name, value] of [
      ["OIDC_ISSUER", "auth.example.com"],
      [
        "OIDC_ISSUER",
        `${complete.OIDC_ISSUER}.well-known/openid-configuration`,
      ],
      ["PUBLIC_URL", "tsundo.example.com"],
      ["PUBLIC_URL", "https://example.com/tsundo"],
      ["PUBLIC_URL", "javascript:alert(1)"],
    ])
      expect(() => parseOidcConfig({ ...complete, [name]: value })).toThrow(
        name,
      );
  });

  it("returns to the client's own origin when that is separate", () => {
    expect(parseOidcConfig(complete)).toMatchObject({
      issuer: complete.OIDC_ISSUER,
      label: "SSO",
      publicUrl: APP,
      appOrigin: APP,
    });
    expect(
      parseOidcConfig({ ...complete, CORS_ORIGIN: "https://app.example.com" }),
    ).toMatchObject({ publicUrl: APP, appOrigin: "https://app.example.com" });
  });

  it("reports its label, and has no routes when off", async () => {
    expect(await ok("GET", "status")).toMatchObject({ ssoLabel: "authentik" });
    app = new Hono();
    auth.registerAuthRoutes(app, database);
    expect(await ok("GET", "status")).toMatchObject({ ssoLabel: null });
    const response = await app.request("/api/auth/oidc/start", {
      method: "POST",
    });
    expect(response.status).toBe(404);
  });
});

describe("logging in", () => {
  it("leaves the first account to setup", async () => {
    expect(await call("POST", "oidc/start", {})).toEqual({
      status: 409,
      body: { error: SSO_ERRORS.setup },
    });
  });

  it("asks a newcomer, creates an account, then signs in to it", async () => {
    await setup();
    provider.user = {
      sub: "abc",
      preferred_username: "eve",
      email: "eve@example.com",
    };
    const { ticket, ...rest } = await choice();
    expect(rest).toEqual({ label: "authentik", username: "eve" });
    expect(await sessions()).toBe(1);
    const created = await ok<Session>("POST", "oidc/create", {
      ticket,
      username: "Eve",
    });
    expect(created.user).toMatchObject({ username: "Eve", isAdmin: false });
    expect(await ok("GET", "status", undefined, created)).toMatchObject({
      authenticated: true,
      user: created.user,
    });
    expect(await identities()).toEqual([
      { issuer: provider.issuer, subject: "abc", user_id: created.user.id },
    ]);
    // The ticket is spent.
    expect(
      (await call("POST", "oidc/create", { ticket, username: "Eve2" })).status,
    ).toBe(410);

    // Whatever else the provider changes, the subject is who they are.
    provider.user = {
      sub: "abc",
      preferred_username: "sam",
      email: "new@example.com",
    };
    expect((await exchange()).body).toMatchObject({ user: created.user });
    expect(await ok("GET", "account", undefined, created)).toEqual({
      hasPassword: false,
      sso: { label: "authentik", linked: true, email: "new@example.com" },
    } satisfies AccountInfo);
  });

  it("never matches accounts by email or name", async () => {
    await setup();
    const shared = { preferred_username: "Sam", email: "a@example.com" };
    provider.user = { sub: "one", ...shared };
    await create("one");
    provider.user = { sub: "two", ...shared, email_verified: true };
    expect((await choice()).username).toBe("Sam-2");
  });

  it("asks again about a taken or invalid name, with the same ticket", async () => {
    await setup();
    const { ticket } = await choice();
    const attempt = (username: string) =>
      call("POST", "oidc/create", { ticket, username });
    expect((await attempt("SAM")).status).toBe(409);
    expect((await attempt("not a name")).status).toBe(400);
    expect((await attempt("eve")).status).toBe(201);
  });

  it("creates one account when two tabs choose at once", async () => {
    await setup();
    const tickets = [await choice(), await choice()];
    const statuses = await Promise.all(
      tickets.map(async ({ ticket }, i) => {
        const body = { ticket, username: `eve-${i}` };
        return (await call("POST", "oidc/create", body)).status;
      }),
    );
    expect(statuses.sort()).toEqual([201, 410]);
    expect(
      await database.selectFrom("users").select("id").execute(),
    ).toHaveLength(2);
  });

  it.each([
    ["Zoë Müller", "Zoe-Muller"],
    ["sam.smith@example.com", "sam-smith"],
    // Too short to be valid is no help.
    ["-_-", ""],
    ["日本", ""],
    ["x".repeat(40), "x".repeat(32)],
    [42, ""],
  ])("suggests a valid username for %j", async (preferred, expected) => {
    await setup("Somebody");
    provider.user = { sub: "s", preferred_username: preferred };
    const { username } = await choice();
    expect(username).toBe(expected);
  });

  it("links an existing account by its password", async () => {
    const sam = await setup();
    const { ticket } = await choice();
    const attempt = (body: object) =>
      call("POST", "oidc/login", { ticket, ...body });
    expect(
      (await attempt({ username: "sam", password: "wrong-one" })).status,
    ).toBe(401);
    expect(await identities()).toEqual([]);
    const linked = await attempt(credentials("sam"));
    expect(linked).toMatchObject({ status: 200, body: { user: sam.user } });
    expect((await attempt(credentials("sam"))).status).toBe(410);
    expect((await exchange()).body).toMatchObject({ user: sam.user });
  });

  it("shares the login rate limit when linking by password", async () => {
    await setup();
    const { ticket } = await choice();
    for (let i = 0; i < 3; i++)
      await call("POST", "login", { username: "sam", password: "wrong" });
    const statuses = [];
    for (let i = 0; i < 3; i++)
      statuses.push(
        (
          await call("POST", "oidc/login", {
            ticket,
            username: "sam",
            password: "wrong",
          })
        ).status,
      );
    expect(statuses).toEqual([401, 401, 429]);
    expect((await call("POST", "login", credentials("sam"))).status).toBe(429);
  });

  it("asks userinfo only for claims the id token lacks, and checks its sub", async () => {
    await setup("Somebody");
    provider.user = { sub: "s", preferred_username: "in-token" };
    await choice();
    expect(provider.requests).not.toContain("GET userinfo");
    provider.user = { sub: "s" };
    provider.userinfo = { sub: "s", preferred_username: "from-userinfo" };
    expect((await choice()).username).toBe("from-userinfo");
    provider.userinfo = { sub: "other", preferred_username: "mallory" };
    expect((await choice()).username).toBe("");
  });

  it("uses HTTP Basic with a provider that offers nothing else", async () => {
    await setup();
    provider.metadata = { token_endpoint_auth_methods_supported: undefined };
    // The fake takes the secret from the body only, so it says no.
    await failsWith("misconfigured");
    expect(logged()).toContain("invalid_client");
  });
});

describe("a flow belongs to the browser and tab that began it", () => {
  beforeEach(async () => {
    await setup();
  });

  it("sets a cookie scripts and other sites cannot use, and removes it", async () => {
    const browser = new Browser();
    await arrive(undefined, browser);
    const [set, removed] = browser.setCookies;
    for (const part of [
      "HttpOnly",
      "Secure",
      "SameSite=Lax",
      "Path=/api/auth/oidc",
      "Max-Age=600",
    ])
      expect(set).toContain(part);
    expect(removed).toContain("Max-Age=0");
    expect(browser.cookies.size).toBe(0);
    config = { ...config, publicUrl: "http://localhost:5173" };
    serve();
    await browser.open((await start()).url);
    expect(browser.setCookies.at(-1)).not.toContain("Secure");
  });

  it("refuses a callback in another browser, for good", async () => {
    const victim = new Browser();
    const attacker = new Browser();
    const callback = await attacker.toCallback((await start()).url);
    expect(fragment(await victim.open(callback)).get("sso_error")).toBe(
      "expired",
    );
    // Even one with a sign-in of its own under way.
    await victim.open((await start()).url);
    const other = await attacker.toCallback((await start()).url);
    expect(fragment(await victim.open(other)).get("sso_error")).toBe("expired");
    expect(fragment(await attacker.open(callback)).get("sso_error")).toBe(
      "expired",
    );
    // Knowing the cookie's name is not enough.
    const own = new Browser();
    const last = await own.toCallback((await start()).url);
    for (const name of own.cookies.keys()) own.cookies.set(name, "guess");
    expect(fragment(await own.open(last)).get("sso_error")).toBe("expired");
    expect(provider.requests).not.toContain("POST token");
  });

  it("refuses a second browser at the first step", async () => {
    const { url } = await start();
    await new Browser().open(url);
    expect(fragment(await new Browser().open(url)).get("sso_error")).toBe(
      "expired",
    );
  });

  it("gives the outcome only to the tab with the verifier, once", async () => {
    const mine = await arrive();
    const theirs = await arrive();
    // An attacker's code opened by a victim, whose tab has another verifier.
    const stolen = { code: mine.code, verifier: theirs.verifier };
    expect((await call("POST", "oidc/exchange", stolen)).status).toBe(400);
    // A wrong guess burns the code.
    expect((await call("POST", "oidc/exchange", mine)).status).toBe(400);
    expect((await call("POST", "oidc/exchange", theirs)).status).toBe(200);
    expect((await call("POST", "oidc/exchange", theirs)).status).toBe(400);
  });

  it("lets two tabs of one browser sign in at once", async () => {
    const browser = new Browser();
    const [a, b] = [await start(), await start()];
    const backA = await browser.toCallback(a.url);
    const backB = await browser.toCallback(b.url);
    for (const callback of [backA, backB])
      expect(fragment(await browser.open(callback)).get("sso")).toBeTruthy();
  });

  it("refuses unknown and replayed states and codes", async () => {
    const browser = new Browser();
    const callback = await browser.toCallback((await start()).url);
    const forged = new URL(callback);
    forged.searchParams.set("state", "guess");
    expect(fragment(await browser.open(forged.href)).get("sso_error")).toBe(
      "expired",
    );
    const cookies = new Map(browser.cookies);
    expect(fragment(await browser.open(callback)).get("sso")).toBeTruthy();
    for (const [name, value] of cookies) browser.cookies.set(name, value);
    expect(fragment(await browser.open(callback)).get("sso_error")).toBe(
      "expired",
    );
    // The provider's code, replayed into another flow.
    const next = new URL(await browser.toCallback((await start()).url));
    next.searchParams.set("code", new URL(callback).searchParams.get("code")!);
    expect(fragment(await browser.open(next.href)).get("sso_error")).toBe(
      "failed",
    );
  });

  it("expires flows, codes and tickets", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const later = (ms: number) => vi.setSystemTime(Date.now() + ms);
    const browser = new Browser();
    const callback = await browser.toCallback((await start()).url);
    later(10 * 60_000);
    expect(fragment(await browser.open(callback)).get("sso_error")).toBe(
      "expired",
    );
    const { code, verifier } = await arrive();
    later(60_000);
    expect(
      (await call("POST", "oidc/exchange", { code, verifier })).status,
    ).toBe(400);
    const { ticket } = await choice();
    later(10 * 60_000);
    for (const path of ["oidc/create", "oidc/login"])
      expect(
        await call("POST", path, { ticket, ...credentials("sam") }),
      ).toEqual({ status: 410, body: { error: SSO_ERRORS.expired } });
  });

  it("bounds what is pending", () => {
    const store = new OneTimeStore<number>({ ttlMs: 1000, max: 3 });
    const keys = [1, 2, 3, 4].map((n) => store.add(n));
    expect(keys.map((key) => store.get(key))).toEqual([null, 2, 3, 4]);
    expect(store.take(keys[1])).toBe(2);
    expect(store.take(keys[1])).toBeNull();
  });
});

describe("checking the provider's answer", () => {
  beforeEach(async () => {
    await setup();
  });

  it.each<[string, (now: number) => object]>([
    ["nonce", () => ({ nonce: "another" })],
    ["nonce", () => ({ nonce: undefined })],
    // The issuer without its slash is a different one.
    ["iss", () => ({ iss: provider.issuer.replace(/\/$/, "") })],
    ["aud", () => ({ aud: "another-client" })],
    ["exp", (now) => ({ exp: now - 60 })],
    ["sub", () => ({ sub: undefined })],
  ])("refuses a wrong %s", async (_claim, change) => {
    provider.claims = (claims) => ({
      ...claims,
      ...change(Math.floor(Date.now() / 1000)),
    });
    await failsWith("failed");
  });

  it("refuses a signature by an unpublished key", async () => {
    provider.forgeSignature = true;
    await failsWith("failed");
  });

  it("refuses an unsigned id token, or none", async () => {
    const answer = (extra: object) => () =>
      Response.json({ access_token: "a", token_type: "bearer", ...extra });
    provider.tokenResponse = answer({});
    await failsWith("failed");
    const part = (value: object) =>
      Buffer.from(JSON.stringify(value)).toString("base64url");
    const now = Math.floor(Date.now() / 1000);
    provider.tokenResponse = answer({
      id_token: `${part({ alg: "none" })}.${part({ iss: provider.issuer, aud: provider.clientId, sub: "s", iat: now, exp: now + 60 })}.`,
    });
    await failsWith("failed");
  });

  it("tells a refusal from a broken setup", async () => {
    provider.authorizeError = "access_denied";
    await failsWith("denied");
    provider.authorizeError = "invalid_scope";
    await failsWith("misconfigured");
    provider.authorizeError = "temporarily_unavailable";
    await failsWith("unavailable");
  });

  it("logs what is wrong without secrets, codes or tokens", async () => {
    provider.claims = (claims) => ({ ...claims, nonce: "wrong" });
    const { url, verifier } = await start();
    const browser = new Browser();
    const callback = new URL(await browser.toCallback(url));
    await browser.open(callback.href);
    expect(logged()).toContain("nonce");
    for (const secret of [
      callback.searchParams.get("code")!,
      callback.searchParams.get("state")!,
      verifier,
      provider.clientSecret,
      "access-token",
      "eyJ",
    ])
      expect(logged()).not.toContain(secret);
  });

  it("logs neither a broken body nor what a visitor puts in the callback", async () => {
    const { url } = await start();
    const browser = new Browser();
    const callback = new URL(await browser.toCallback(url));
    const original = globalThis.fetch;
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (...args) =>
        (args[1]?.method ?? "GET") === "POST"
          ? new Response('{"access_token":SECRETTOK', {
              headers: { "content-type": "application/json" },
            })
          : original(...args),
      );
    try {
      await browser.open(callback.href);
    } finally {
      fetch.mockRestore();
    }
    expect(logged()).toContain("not valid JSON");
    expect(logged()).not.toContain("SECRET");

    const second = new URL(await browser.toCallback((await start()).url));
    second.searchParams.delete("code");
    second.searchParams.set("error", "bad\u001b[2Jnews\u009b");
    await browser.open(second.href);
    expect(logged()).toContain("bad [2Jnews");
    expect(logged()).not.toContain("\u001b");
    expect(logged()).not.toContain("\u009b");
  });
});

describe("a provider in trouble", () => {
  const startFails = async (reason: SsoError) => {
    expect(await call("POST", "oidc/start", {})).toEqual({
      status: 502,
      body: { error: SSO_ERRORS[reason] },
    });
  };
  beforeEach(async () => {
    await setup();
  });

  it("is asked again once it is back, and passwords work meanwhile", async () => {
    await provider.stop();
    await startFails("unavailable");
    expect((await call("POST", "login", credentials("sam"))).status).toBe(200);
    await provider.start();
    expect((await choice()).label).toBe("authentik");
    // Discovered once from here on.
    provider.requests.length = 0;
    await choice();
    expect(provider.requests).not.toContain("GET openid-configuration");
  });

  it("can go away in the middle of a sign-in", async () => {
    const browser = new Browser();
    const callback = await browser.toCallback((await start()).url);
    await provider.stop();
    expect(fragment(await browser.open(callback)).get("sso_error")).toBe(
      "unavailable",
    );
  });

  it("counts as down when it answers with a server error", async () => {
    provider.status = 503;
    await startFails("unavailable");
    expect(logged()).toContain("HTTP 503");
    provider.status = 404;
    await startFails("misconfigured");
    expect(logged()).toContain("HTTP 404");
  });

  it("must sign with a published key, as authentik does once given one", async () => {
    provider.metadata = { id_token_signing_alg_values_supported: ["HS256"] };
    provider.algorithm = "HS256";
    expect((await arrive()).error).toBe("misconfigured");
    expect(logged()).toContain("HS256");
  });

  it("must publish exactly the configured issuer", async () => {
    config = { ...config, issuer: provider.issuer.replace(/\/$/, "") };
    serve();
    await startFails("misconfigured");
    expect(logged()).toContain(`set OIDC_ISSUER to exactly ${provider.issuer}`);
    provider.metadata = { issuer: "https://elsewhere.example.com/" };
    config = { ...config, issuer: provider.issuer };
    serve();
    await startFails("misconfigured");
  });
});

describe("linking in settings", () => {
  let sam: Session;
  beforeEach(async () => {
    sam = await setup();
  });
  const account = (by: Session) =>
    ok<AccountInfo>("GET", "account", undefined, by);

  it("links, signs in either way, and unlinks", async () => {
    provider.user = { sub: "s", email: "sam@example.com" };
    expect(await exchange(sam)).toEqual({
      status: 200,
      body: { linked: true },
    });
    expect(await account(sam)).toEqual({
      hasPassword: true,
      sso: { label: "authentik", linked: true, email: "sam@example.com" },
    });
    expect((await exchange()).body).toMatchObject({ user: sam.user });
    await ok("POST", "login", credentials("sam"));

    await ok("DELETE", "oidc/link", undefined, sam);
    expect(await account(sam)).toMatchObject({
      sso: { linked: false, email: null },
    });
    expect((await exchange()).body).toHaveProperty("choose");
  });

  it("needs the session of the user who asked, at both ends", async () => {
    const body = { intent: "link" };
    expect((await call("POST", "oidc/start", body)).status).toBe(401);
    const eve = await create("eve");
    provider.user = { sub: "another" };
    // Nobody signed in, or someone else, when the browser comes back.
    for (const by of [undefined, eve]) {
      const { code, verifier } = await arrive(sam);
      const { status } = await call(
        "POST",
        "oidc/exchange",
        { code, verifier },
        by,
      );
      expect(status).toBe(by ? 400 : 401);
    }
    // And a link never turns into a sign-in.
    expect(await identities()).toHaveLength(1);
    expect(await sessions()).toBe(2);
  });

  it("takes the password too, within the login rate limit", async () => {
    const attempt = async (currentPassword?: string) =>
      (
        await call(
          "POST",
          "oidc/start",
          { intent: "link", currentPassword },
          sam,
        )
      ).status;
    expect(await attempt()).toBe(403);
    expect(await attempt("wrong")).toBe(403);
    expect(await attempt(PASSWORD)).toBe(200);
    for (let i = 0; i < 2; i++) await call("POST", "login", {});
    expect(await attempt(PASSWORD)).toBe(429);
    // Logging in this way takes no password, so it goes on.
    await start();
  });

  it("forgets the logins of an account removed by hand", async () => {
    provider.user = { sub: "old" };
    await exchange(sam);
    // Its data goes to whoever sets up again; its way in does not.
    await database
      .insertInto("calendar_subscription")
      .values({ user_id: sam.user.id, token_hash: "h", created_at: 1 })
      .execute();
    await database.deleteFrom("users").execute();
    serve();
    const next = await setup("Next");
    expect(next.user.id).toBe(sam.user.id);
    expect(await identities()).toEqual([]);
    expect((await exchange()).body).toHaveProperty("choose");
  });

  it("does not turn a login into a link for whoever is signed in", async () => {
    const { code, verifier } = await arrive();
    const { body } = await call(
      "POST",
      "oidc/exchange",
      { code, verifier },
      sam,
    );
    expect(body).toHaveProperty("choose");
    expect(await identities()).toEqual([]);
  });

  it("keeps one user per identity and one identity per user", async () => {
    provider.user = { sub: "eve" };
    const eve = await create("eve");
    const taken = await exchange(sam);
    expect(taken.status).toBe(409);
    expect((taken.body as Exchanged).error).toContain("another account");
    provider.user = { sub: "other" };
    const second = await exchange(eve);
    expect(second.status).toBe(409);
    expect((second.body as Exchanged).error).toContain("already linked");
    const { ticket } = await choice();
    await exchange(sam);
    provider.user = { sub: "third" };
    const third = await choice();
    for (const [used, status] of [
      [ticket, 200],
      [third.ticket, 409],
    ] as const) {
      const body = { ticket: used, ...credentials("sam") };
      expect((await call("POST", "oidc/login", body)).status).toBe(status);
    }
    expect(await identities()).toHaveLength(2);
  });
});

describe("an account without a password", () => {
  let eve: Session;
  beforeEach(async () => {
    await setup();
    eve = await create("eve");
  });

  it("changes its name freely, and sets a password before unlinking", async () => {
    expect((await call("DELETE", "oidc/link", undefined, eve)).status).toBe(
      409,
    );
    expect(await identities()).toHaveLength(1);
    // No password opens it.
    for (const password of ["", "null", PASSWORD])
      expect(
        (await call("POST", "login", { username: "eve", password })).status,
      ).not.toBe(200);
    eve = await ok("POST", "username", { newUsername: "evelyn" }, eve);
    expect(eve.user.username).toBe("evelyn");
    expect(
      (await call("POST", "password", { newPassword: "short" }, eve)).status,
    ).toBe(400);
    eve = await ok("POST", "password", { newPassword: PASSWORD }, eve);
    await ok("POST", "login", credentials("evelyn"));

    // From now on it is asked for.
    for (const [path, body] of [
      ["username", { newUsername: "eve" }],
      ["password", { newPassword: "something-else" }],
    ] as const)
      expect((await call("POST", path, body, eve)).status).toBe(403);
    await ok("DELETE", "oidc/link", undefined, eve);
    expect(await identities()).toEqual([]);
  });

  it("takes one first password when two are set at once", async () => {
    const statuses = await Promise.all(
      ["password-one", "password-two"].map(
        async (newPassword) =>
          (await call("POST", "password", { newPassword }, eve)).status,
      ),
    );
    expect(statuses.filter((status) => status === 200)).toHaveLength(1);
  });

  it("gets back in by the command line's reset once SSO is off", async () => {
    const { resetPassword } = await import("./accounts.js");
    app = new Hono();
    auth.registerAuthRoutes(app, database);
    expect(await ok("GET", "account", undefined, eve)).toEqual({
      hasPassword: false,
      sso: null,
    });
    await resetPassword(database, eve.user.id, PASSWORD);
    await ok("POST", "login", credentials("eve"));
  });
});
