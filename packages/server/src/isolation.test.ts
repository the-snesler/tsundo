import { createHash } from "node:crypto";
import type { Hono } from "hono";
import type { Kysely } from "kysely";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_IMPORT_POLICY,
  type AuthUser,
  type ReplicatedLibraryItem,
} from "@tsundo/shared";
import { FakeOidcProvider } from "./auth/fakeOidcProvider.js";
import type { Database } from "./db/types.js";
import type * as TitlesModule from "./metadata/itemTitles.js";
import type * as ReleaseModule from "./metadata/releaseRefresh.js";
import type * as NotificationsModule from "./notifications/worker.js";
import type * as StreamModule from "./sync/stream.js";
import type * as ProgressModule from "./tv/progress.js";
import type { ImportService } from "./imports/service.js";

/**
 * Two users against the real app: whatever Alice has, Bob must neither see
 * nor change. The users hold the same item ids on purpose, so a query that
 * forgets its user finds a row to leak.
 */
process.env.DATABASE_URL = "sqlite://:memory:";
// Every request comes from its own address, so none runs into a rate limit.
process.env.TRUST_PROXY = "1";
let requests = 0;
process.env.REGISTRATION = "open";

interface Account {
  token: string;
  user: AuthUser;
}
let app: Hono;
let db: Kysely<Database>;
let imports: ImportService;
let stream: typeof StreamModule;
let progress: typeof ProgressModule;
let titles: typeof TitlesModule;
let release: typeof ReleaseModule;
let notifications: typeof NotificationsModule;
let alice: Account;
let bob: Account;
const provider = new FakeOidcProvider();

const sha256 = (value: string) =>
  createHash("sha256").update(value).digest("hex");

async function call(
  account: Account | null,
  method: string,
  path: string,
  body?: unknown,
) {
  return app.request(path, {
    method,
    headers: {
      "x-forwarded-for": `test-${requests++}`,
      ...(account ? { authorization: `Bearer ${account.token}` } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}
async function json<T = unknown>(...args: Parameters<typeof call>) {
  const response = await call(...args);
  expect(response.ok, `${args[1]} ${args[2]}: ${response.status}`).toBe(true);
  return (await response.json()) as T;
}

function item(
  id: string,
  patch: Partial<ReplicatedLibraryItem> = {},
): ReplicatedLibraryItem {
  const [mediaType, sourceId] = id.split(":") as [
    ReplicatedLibraryItem["mediaType"],
    string,
  ];
  return {
    id,
    mediaType,
    sourceId,
    title: id,
    status: "finished",
    progressFormat: "percent",
    progressValue: null,
    platforms: [],
    storefront: null,
    rating: null,
    excitement: null,
    completions: [],
    notes: "",
    watchedEpisodes: {},
    activity: [],
    addedAt: 1,
    updatedAt: 1,
    _deleted: false,
    ...patch,
  };
}
const syncPath = (account: Account, route: "push" | "pull" | "stream") =>
  `/api/sync/library_items/${route}?user=${account.user.id}`;
const push = (
  account: Account,
  doc: ReplicatedLibraryItem,
  assumedMasterState: ReplicatedLibraryItem | null = null,
) =>
  json<ReplicatedLibraryItem[]>(account, "POST", syncPath(account, "push"), [
    { newDocumentState: doc, assumedMasterState },
  ]);
const pull = (account: Account, checkpoint: { seq: number } | null = null) =>
  json<{
    documents: ReplicatedLibraryItem[];
    checkpoint: { seq: number } | null;
  }>(account, "POST", syncPath(account, "pull"), { checkpoint });
const library = async (account: Account) =>
  new Map((await pull(account)).documents.map((doc) => [doc.id, doc]));

/** Records what each user's stream carries while `run` runs. */
async function broadcasts(run: () => Promise<unknown>) {
  const events = {
    alice: [] as StreamModule.SyncEvent[],
    bob: [] as StreamModule.SyncEvent[],
  };
  const stops = [
    stream.onChange("library_items", alice.user.id, (e) =>
      events.alice.push(e),
    ),
    stream.onChange("library_items", bob.user.id, (e) => events.bob.push(e)),
  ];
  try {
    await run();
  } finally {
    for (const stop of stops) stop();
  }
  return events;
}

/** Opens the account's stream and collects what arrives. */
const openStream = async (account: Account) => {
  const response = await app.request(
    `${syncPath(account, "stream")}&token=${account.token}`,
  );
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let text = "";
  const done = (async () => {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) return;
      text += decoder.decode(chunk.value, { stream: true });
    }
  })();
  return {
    text: () => text,
    done,
    close: async () => {
      await reader.cancel();
      await done;
    },
  };
};

beforeAll(async () => {
  const dbModule = await import("./db/index.js");
  await dbModule.initDb();
  db = dbModule.db;
  stream = await import("./sync/stream.js");
  progress = await import("./tv/progress.js");
  titles = await import("./metadata/itemTitles.js");
  release = await import("./metadata/releaseRefresh.js");
  notifications = await import("./notifications/worker.js");
  const { ImportService } = await import("./imports/service.js");
  imports = new ImportService(
    db,
    async (_source, config) => ({
      items: [
        {
          mediaType: "movie",
          sourceId: "500",
          status: "finished",
          title: `Imported by ${config.apiKey}`,
        },
      ],
      skipped: 0,
      warnings: [],
    }),
    async () => {},
  );
  await provider.start();
  Object.assign(process.env, {
    OIDC_ISSUER: provider.issuer,
    OIDC_CLIENT_ID: provider.clientId,
    OIDC_CLIENT_SECRET: provider.clientSecret,
    OIDC_LABEL: "Test SSO",
    PUBLIC_URL: "http://localhost",
  });
  // Notification routes capture fetch when mounted: nothing here goes online.
  const { fetch } = globalThis;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (...args: Parameters<typeof fetch>) =>
      String(args[0]).startsWith(provider.issuer)
        ? fetch(...args)
        : new Response("OK"),
    ),
  );
  const { createApp } = await import("./app.js");
  app = createApp(imports);

  alice = await json<Account>(null, "POST", "/api/auth/setup", {
    username: "Alice",
    password: "alice-password",
  });
  bob = await json<Account>(null, "POST", "/api/auth/signup", {
    username: "Bob",
    password: "bobs-password",
  });
  expect(bob.user).toMatchObject({ username: "Bob", isAdmin: false });
  expect(bob.user.id).not.toBe(alice.user.id);
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await provider.stop();
});

describe("route coverage", () => {
  it("knows every route, so a new one must be placed here and tested", () => {
    const routes = new Set(
      app.routes
        .filter((route) => route.method !== "ALL")
        .map((route) => `${route.method} ${route.path}`),
    );
    const userScoped = [
      "GET /api/settings",
      "PATCH /api/settings",
      "GET /api/settings/calendar",
      "POST /api/settings/calendar",
      "DELETE /api/settings/calendar",
      "GET /api/settings/logbook-feed",
      "POST /api/settings/logbook-feed",
      "PATCH /api/settings/logbook-feed",
      "DELETE /api/settings/logbook-feed",
      "GET /api/settings/notifications",
      "PUT /api/settings/notifications",
      "POST /api/settings/notifications/test",
      "GET /api/imports",
      "GET /api/imports/defaults",
      "PUT /api/imports/defaults",
      "PUT /api/imports/:source",
      "DELETE /api/imports/:source",
      "POST /api/imports/:source/run",
      "POST /api/imports/:source/preview",
      "GET /api/imports/:source/links",
      "PUT /api/imports/:source/links/:externalId",
      "DELETE /api/imports/:source/links/:externalId",
      "POST /api/sync/library_items/pull",
      "POST /api/sync/library_items/push",
      "GET /api/sync/library_items/stream",
    ];
    const ownCredential = [
      "GET /api/auth/status",
      "POST /api/auth/setup",
      "POST /api/auth/signup",
      "POST /api/auth/login",
      "POST /api/auth/logout",
      "POST /api/auth/password",
      "POST /api/auth/username",
      "GET /api/auth/account",
      "POST /api/auth/oidc/start",
      "GET /api/auth/oidc/authorize",
      "GET /api/auth/oidc/callback",
      "POST /api/auth/oidc/exchange",
      "POST /api/auth/oidc/create",
      "POST /api/auth/oidc/login",
      "DELETE /api/auth/oidc/link",
      "GET /api/calendar/feed/:token/library.ics",
      "GET /api/public/logbook/:token",
    ];
    // Only what a user has published, by their username.
    const published = ["GET /api/public/profile/:username"];
    // The shared catalog and images hold nothing of any user's.
    const catalog = [
      "GET /health",
      "GET /api/images/:size/:id",
      ...["games", "movies", "tv", "books"].flatMap((medium) => [
        `GET /api/${medium}`,
        `GET /api/${medium}/search`,
      ]),
      "GET /api/games/by-slug/:slug",
      ...["movies", "tv", "books", "people"].map(
        (medium) => `GET /api/${medium}/by-id/:id`,
      ),
      "GET /api/movies/by-id/:id/watch",
      "GET /api/tv/by-id/:id/watch",
      "GET /api/tv/runtimes",
      "GET /api/tv/schedule",
    ];
    expect([...routes].sort()).toEqual(
      [...userScoped, ...ownCredential, ...published, ...catalog].sort(),
    );
  });
});

describe("sync", () => {
  it("keeps copies of the same item apart through push, pull and conflicts", async () => {
    const hers = item("game:1", { notes: "Alice's notes", rating: 5 });
    const his = item("game:1", { notes: "Bob's notes", rating: 1 });
    expect(await push(alice, hers)).toEqual([]);
    expect((await pull(bob)).documents).toEqual([]);
    // Not a conflict: Bob has no such item.
    expect(await push(bob, his)).toEqual([]);
    // A real one returns his own master, never hers.
    expect(await push(bob, item("game:1", { updatedAt: 9 }))).toEqual([his]);
    const deleted = { ...his, _deleted: true, updatedAt: 10 };
    expect(await push(bob, deleted, his)).toEqual([]);
    expect((await library(alice)).get("game:1")).toEqual(hers);
    expect((await library(bob)).get("game:1")).toEqual(deleted);
  });

  it("does not let one user's checkpoint skip another's changes", async () => {
    const { checkpoint } = await pull(bob);
    await push(alice, item("game:2"));
    expect((await pull(bob, checkpoint)).documents).toEqual([]);
    await push(bob, item("game:3"));
    expect((await pull(bob, checkpoint)).documents.map((d) => d.id)).toEqual([
      "game:3",
    ]);
  });

  it("streams a push only to its own user over SSE", async () => {
    const [hers, his] = await Promise.all([openStream(alice), openStream(bob)]);
    try {
      await vi.waitFor(() => {
        expect(hers.text()).toContain("ping");
        expect(his.text()).toContain("ping");
      });
      await push(alice, item("game:10", { notes: "for Alice" }));
      await push(bob, item("game:11", { notes: "for Bob" }));
      await vi.waitFor(() => {
        expect(hers.text()).toContain("for Alice");
        expect(his.text()).toContain("for Bob");
      });
      expect(hers.text()).not.toContain("for Bob");
      expect(his.text()).not.toContain("for Alice");
    } finally {
      await Promise.all([hers.close(), his.close()]);
    }
  });
});

describe("sync sessions", () => {
  it("syncs a browser database only with its own user's session", async () => {
    const before = await library(bob);
    // Alice's database, by a tab whose session is Bob's (or that does not say).
    for (const query of [`?user=${alice.user.id}`, ""]) {
      const base = "/api/sync/library_items";
      const push = await call(bob, "POST", `${base}/push${query}`, [
        { newDocumentState: item("game:66"), assumedMasterState: null },
      ]);
      const pull = await call(bob, "POST", `${base}/pull${query}`, {});
      const stream = await call(bob, "GET", `${base}/stream${query}`);
      expect([push.status, pull.status, stream.status]).toEqual(
        query ? [409, 409, 409] : [400, 400, 400],
      );
    }
    expect(await library(bob)).toEqual(before);
    expect((await library(alice)).has("game:66")).toBe(false);
  });

  it("sends nothing more on a stream once its session is revoked", async () => {
    const other = await json<Account>(null, "POST", "/api/auth/login", {
      username: "bob",
      password: "bobs-password",
    });
    const [revoked, live] = await Promise.all([
      openStream(other),
      openStream(bob),
    ]);
    try {
      await vi.waitFor(() => {
        expect(revoked.text()).toContain("ping");
        expect(live.text()).toContain("ping");
      });
      // Straight in the database, as the CLI does from another process.
      await db
        .updateTable("auth_sessions")
        .set({ revoked_at: 1 })
        .where("token_hash", "=", sha256(other.token))
        .execute();
      await push(bob, item("game:12", { notes: "after the revocation" }));
      await vi.waitFor(() =>
        expect(live.text()).toContain("after the revocation"),
      );
      // The server ends it rather than leaving it silent.
      await revoked.done;
      expect(revoked.text()).not.toContain("after the revocation");
    } finally {
      await Promise.all([revoked.close(), live.close()]);
    }
  });
});

describe("accounts and settings", () => {
  it("keeps preferences apart", async () => {
    await json(alice, "PATCH", "/api/settings", { libraryTheme: "oak" });
    expect(await json(bob, "GET", "/api/settings")).toMatchObject({
      username: "Bob",
      libraryTheme: "classic",
    });
    expect(await json(alice, "GET", "/api/settings")).toMatchObject({
      username: "Alice",
      libraryTheme: "oak",
    });
  });

  it("changes only the caller's credentials and revokes only their sessions", async () => {
    const taken = await call(bob, "POST", "/api/auth/username", {
      currentPassword: "bobs-password",
      newUsername: "ALICE",
    });
    expect(taken.status).toBe(409);
    const old = bob;
    bob = await json<Account>(bob, "POST", "/api/auth/password", {
      currentPassword: "bobs-password",
      newPassword: "bob-password",
    });
    expect((await call(old, "GET", "/api/settings")).status).toBe(401);
    bob = await json<Account>(bob, "POST", "/api/auth/username", {
      currentPassword: "bob-password",
      newUsername: "Bobby",
    });
    expect(bob.user).toEqual({
      id: bob.user.id,
      username: "Bobby",
      isAdmin: false,
    });
    expect(await json(alice, "GET", "/api/auth/status")).toEqual({
      setupRequired: false,
      authenticated: true,
      user: alice.user,
      registrationOpen: true,
      ssoLabel: "Test SSO",
    });
    // Alice's password still signs her in; it no longer opens Bob's account.
    await json(null, "POST", "/api/auth/login", {
      username: "alice",
      password: "alice-password",
    });
    const wrong = await call(null, "POST", "/api/auth/login", {
      username: "bobby",
      password: "alice-password",
    });
    expect(wrong.status).toBe(401);
  });

  it("logs out only the caller", async () => {
    const session = await json<Account>(null, "POST", "/api/auth/login", {
      username: "bobby",
      password: "bob-password",
    });
    await json(session, "POST", "/api/auth/logout");
    expect((await call(session, "GET", "/api/settings")).status).toBe(401);
    expect((await call(bob, "GET", "/api/settings")).status).toBe(200);
    expect((await call(alice, "GET", "/api/settings")).status).toBe(200);
  });
});

describe("single sign-on", () => {
  /** Signs in at the provider as `sub` and returns what the client trades in. */
  async function signIn(sub: string, by: Account | null) {
    provider.user = { sub, email: `${sub}@example.com` };
    const { url, verifier } = await json<{ url: string; verifier: string }>(
      by,
      "POST",
      "/api/auth/oidc/start",
      {
        intent: by ? "link" : "login",
        currentPassword: by === alice ? "alice-password" : "bob-password",
      },
    );
    const authorize = await app.request(url);
    const atProvider = await fetch(authorize.headers.get("location")!, {
      redirect: "manual",
    });
    const callback = await app.request(atProvider.headers.get("location")!, {
      headers: { cookie: authorize.headers.get("set-cookie")!.split(";")[0] },
    });
    const hash = new URL(callback.headers.get("location")!).hash.slice(1);
    return { code: new URLSearchParams(hash).get("sso"), verifier };
  }
  const account = (by: Account) =>
    json<{ sso: object }>(by, "GET", "/api/auth/account");
  const exchange = "/api/auth/oidc/exchange";

  it("links, signs in and unlinks only the caller", async () => {
    const hers = await signIn("hers", alice);
    // Not even with everything but her session.
    expect((await call(bob, "POST", exchange, hers)).status).toBe(400);
    await json(alice, "POST", exchange, await signIn("hers", alice));
    expect((await account(bob)).sso).toMatchObject({
      linked: false,
      email: null,
    });
    // Her identity is not his to take; his own is.
    const stolen = await signIn("hers", bob);
    expect((await call(bob, "POST", exchange, stolen)).status).toBe(409);
    await json(bob, "POST", exchange, await signIn("his", bob));

    for (const [sub, { user }] of [
      ["hers", alice],
      ["his", bob],
    ] as const)
      expect(
        await json(null, "POST", exchange, await signIn(sub, null)),
      ).toMatchObject({ user });

    await json(bob, "DELETE", "/api/auth/oidc/link");
    expect((await account(bob)).sso).toMatchObject({ linked: false });
    expect((await account(alice)).sso).toMatchObject({
      linked: true,
      email: "hers@example.com",
    });
  });

  it("creates an account that starts out empty", async () => {
    const { choose } = await json<{ choose: { ticket: string } }>(
      null,
      "POST",
      exchange,
      await signIn("carol", null),
    );
    const carol = await json<Account>(null, "POST", "/api/auth/oidc/create", {
      ticket: choose.ticket,
      username: "Carol",
    });
    expect(carol.user).toMatchObject({ username: "Carol", isAdmin: false });
    await push(alice, item("game:70"));
    expect((await pull(carol)).documents).toEqual([]);
  });
});

describe("token feeds", () => {
  it.each(["calendar", "logbook-feed"])(
    "serves and revokes only the token owner's %s",
    async (feed) => {
      const id = feed === "calendar" ? "movie:21" : "movie:22";
      const completions = ["2026-01-01"];
      await push(alice, item(id, { title: "Alice's film", completions }));
      await push(bob, item(id, { title: "Bob's film", completions }));
      const path = `/api/settings/${feed}`;
      const hers = await json<{ path: string }>(alice, "POST", path);
      expect(await json(bob, "GET", path)).toMatchObject({ enabled: false });
      const his = await json<{ path: string }>(bob, "POST", path);
      const read = async (url: string) => (await app.request(url)).text();
      expect(await read(hers.path)).toContain("Alice's film");
      expect(await read(hers.path)).not.toContain("Bob's film");
      expect(await read(his.path)).toContain("Bob's film");
      expect(await read(his.path)).not.toContain("Alice's film");
      await json(bob, "DELETE", path);
      expect((await app.request(his.path)).status).toBe(404);
      expect((await app.request(hers.path)).status).toBe(200);
      expect(await json(alice, "GET", path)).toMatchObject({ enabled: true });
    },
  );
});

describe("profiles", () => {
  it("publishes, shows and hides only the caller's own", async () => {
    const path = "/api/settings/logbook-feed";
    const completions = ["2026-01-01"];
    for (const account of [alice, bob])
      await push(
        account,
        item("movie:23", { title: `Film of ${account.user.id}`, completions }),
      );
    await json(alice, "DELETE", path);
    await json(bob, "POST", path);
    const profile = (name: string) =>
      call(null, "GET", `/api/public/profile/${name}`);
    const publicProfile = async (account: Account) =>
      (await json<{ publicProfile: boolean }>(account, "GET", "/api/settings"))
        .publicProfile;

    expect((await profile("alice")).status).toBe(404);
    expect(await publicProfile(alice)).toBe(false);
    expect(await publicProfile(bob)).toBe(true);
    const hide = { profileEnabled: false };
    expect((await call(alice, "PATCH", path, hide)).status).toBe(409);

    await json(alice, "POST", path);
    const hers = await (await profile("alice")).text();
    const his = await (await profile("bobby")).text();
    expect(hers).toContain(`Film of ${alice.user.id}`);
    expect(hers).not.toContain(`Film of ${bob.user.id}`);
    expect(his).toContain(`Film of ${bob.user.id}`);
    expect(his).not.toContain(`Film of ${alice.user.id}`);

    await json(alice, "PATCH", path, hide);
    expect((await profile("alice")).status).toBe(404);
    expect((await profile("bobby")).status).toBe(200);
  });
});

describe("imports", () => {
  const path = "/api/imports/trakt";
  const connect = (account: Account, apiKey: string) =>
    json(account, "PUT", path, {
      enabled: true,
      schedule: "0 3 * * *",
      account: apiKey,
      baseUrl: "",
      apiKey,
    });
  const connection = async (account: Account) =>
    (await json<{ source: string }[]>(account, "GET", "/api/imports")).find(
      (row) => row.source === "trakt",
    );
  const settled = (account: Account) =>
    vi.waitFor(async () =>
      expect(await connection(account)).toMatchObject({
        running: false,
        previewing: false,
      }),
    );

  it("keeps connections, defaults and previews apart", async () => {
    await connect(alice, "alice-key");
    expect(await connection(bob)).toMatchObject({
      hasApiKey: false,
      account: "",
    });
    expect((await call(bob, "POST", `${path}/run`)).status).toBe(400);
    await connect(bob, "bob-key");
    await json(alice, "PUT", "/api/imports/defaults", {
      ...DEFAULT_IMPORT_POLICY,
      addNew: false,
    });
    expect(await json(bob, "GET", "/api/imports/defaults")).toEqual(
      DEFAULT_IMPORT_POLICY,
    );
    await json(bob, "POST", `${path}/preview`);
    await settled(bob);
    expect(await connection(bob)).toMatchObject({
      lastPreview: { added: { completed: { count: 1 } } },
    });
    expect(await connection(alice)).toMatchObject({ lastPreview: null });
    await json(alice, "PUT", "/api/imports/defaults", DEFAULT_IMPORT_POLICY);
    // Only the caller's previews go stale with their defaults.
    expect(await connection(bob)).toMatchObject({
      lastPreview: expect.anything() as unknown,
    });
  });

  it("writes a run to its own user only, then a tick to each", async () => {
    const manual = await broadcasts(async () => {
      await json(bob, "POST", `${path}/run`);
      await settled(bob);
    });
    expect(manual.alice).toEqual([]);
    expect(manual.bob).toHaveLength(1);
    expect((await library(alice)).has("movie:500")).toBe(false);
    expect((await library(bob)).get("movie:500")?.title).toBe(
      "Imported by bob-key",
    );
    const scheduled = await broadcasts(() =>
      imports.tick(new Date("2026-10-17T03:00:00Z")),
    );
    expect(scheduled.bob).toEqual([]);
    expect(scheduled.alice).toHaveLength(1);
    expect((await library(alice)).get("movie:500")?.title).toBe(
      "Imported by alice-key",
    );
  });

  it("moves a status by the user's own import history, not another's", async () => {
    // Alice's source already reported "finished" for this title. Bob's never
    // has, so for him it is news and moves his item along.
    await db
      .deleteFrom("import_items")
      .where("user_id", "=", bob.user.id)
      .execute();
    const his = (await library(bob)).get("movie:500")!;
    await push(bob, { ...his, status: "active", updatedAt: Date.now() }, his);
    await imports.run(bob.user.id, "trakt");
    expect((await library(bob)).get("movie:500")?.status).toBe("finished");
  });

  it("matches books against the user's own shelf only", async () => {
    const { GoodreadsBookMatcher } = await import("./imports/bookLinks.js");
    await sql`INSERT INTO book_metadata (goodreads_id, name, authors, fetched_at)
      VALUES (61, 'Emma', '["Jane Austen"]', 1)`.execute(db);
    await push(alice, item("book:61"));
    const match = (account: Account) =>
      new GoodreadsBookMatcher(
        db,
        account.user.id,
        "bookorbit",
        async () => [],
      ).match(
        { externalId: "61", title: "Emma", authors: ["Jane Austen"] },
        async () => ({ goodreadsId: null, isbn: null }),
      );
    expect(await match(bob)).toMatchObject({ goodreadsId: null });
    expect(await match(alice)).toMatchObject({ goodreadsId: 61 });
    await db
      .deleteFrom("import_book_links")
      .where("external_id", "=", "61")
      .execute();
  });

  it("keeps book matches apart and disconnects only the caller", async () => {
    const { GoodreadsBookMatcher } = await import("./imports/bookLinks.js");
    const book = { externalId: "7", title: "Dune", authors: ["F. Herbert"] };
    const match = (account: Account, goodreadsId: number) =>
      new GoodreadsBookMatcher(db, account.user.id, "bookorbit", async () => [
        {
          goodreadsId,
          name: "Dune",
          authors: ["F. Herbert"],
        } as never,
      ]).match(book, async () => ({ goodreadsId: null, isbn: null }));
    const links = "/api/imports/bookorbit/links";
    expect(await match(alice, 1)).toMatchObject({ goodreadsId: 1 });
    expect(await json(bob, "GET", links)).toEqual([]);
    expect((await call(bob, "DELETE", `${links}/7`)).status).toBe(404);
    expect(
      (await call(bob, "PUT", `${links}/7`, { goodreadsId: 3 })).status,
    ).toBe(404);
    expect(await match(bob, 2)).toMatchObject({ goodreadsId: 2 });
    await json(bob, "PUT", `${links}/7`, { goodreadsId: 3 });
    expect(await json(alice, "GET", links)).toMatchObject([{ goodreadsId: 1 }]);
    await json(bob, "DELETE", `${links}/7`);
    expect(await json(alice, "GET", links)).toHaveLength(1);
    await json(bob, "DELETE", "/api/imports/bookorbit");
    expect(await json(alice, "GET", links)).toHaveLength(1);

    await json(bob, "DELETE", path);
    expect(await connection(bob)).toMatchObject({ hasApiKey: false });
    expect(await connection(alice)).toMatchObject({ hasApiKey: true });
    const ledger = await db
      .selectFrom("import_items")
      .select("user_id")
      .execute();
    expect(ledger).toEqual([{ user_id: alice.user.id }]);
  });
});

describe("workers", () => {
  it("updates each user's show by their own progress and tells only them", async () => {
    const now = Date.parse("2026-11-11T12:00:00Z");
    await sql`INSERT INTO tv_metadata (tmdb_id, name, fetched_at, last_episode, aired_episodes)
      VALUES (7, 'Show', ${now}, ${JSON.stringify({
        seasonNumber: 1,
        episodeNumber: 2,
        name: "",
        airDate: "2026-11-01",
        stillPath: null,
        episodeType: "finale",
      })}, 2)`.execute(db);
    const show = (patch: Partial<ReplicatedLibraryItem>) =>
      item("tv:7", { status: "active", ...patch });
    const all = { s1e1: "2026-10-20", s1e2: "2026-11-02" };
    await push(alice, show({ watchedEpisodes: all, notes: "hers" }));
    await push(bob, show({ watchedEpisodes: { s1e1: "2026-10-20" } }));
    const log = vi.spyOn(console, "info").mockImplementation(() => {});
    const first = await broadcasts(() =>
      progress.runTvProgressPass(db, { now }),
    );
    expect(first.bob).toEqual([]);
    expect(first.alice).toHaveLength(1);
    expect((await library(alice)).get("tv:7")?.status).toBe("finished");
    const his = (await library(bob)).get("tv:7")!;
    expect(his.status).toBe("active");

    // Bob's state is remembered separately, so his own edge still fires.
    await push(bob, { ...his, watchedEpisodes: all, updatedAt: 2 }, his);
    const only = (account: Account) =>
      progress.runTvProgressPass(db, {
        now,
        only: { userId: account.user.id, itemIds: ["tv:7"] },
      });
    expect(await only(alice)).toEqual([]);
    const second = await broadcasts(() => only(bob));
    log.mockRestore();
    expect(second.alice).toEqual([]);
    expect(second.bob).toHaveLength(1);
    expect((await library(alice)).get("tv:7")?.notes).toBe("hers");
  });

  it("titles both users' items from one lookup, each told of their own", async () => {
    await push(alice, item("book:31", { title: "", notes: "hers" }));
    await push(bob, item("book:31", { title: "", notes: "his" }));
    await push(bob, item("book:32", { title: "", notes: "his" }));
    const fetched: number[][] = [];
    const events = await broadcasts(() =>
      titles.runItemTitlePass(db, [
        {
          mediaType: "book",
          async fetchMissingCards(_database, ids) {
            fetched.push(ids);
            for (const id of ids)
              await sql`INSERT INTO book_metadata (goodreads_id, name, fetched_at)
                VALUES (${id}, ${`Book ${id}`}, 1)`.execute(db);
          },
        },
      ]),
    );
    expect(fetched).toEqual([[31, 32]]);
    const seen = (list: StreamModule.SyncEvent[]) =>
      list.map((event) =>
        (event.documents as ReplicatedLibraryItem[]).map((doc) => [
          doc.title,
          doc.notes,
        ]),
      );
    expect(seen(events.alice)).toEqual([[["Book 31", "hers"]]]);
    expect(seen(events.bob)).toEqual([
      [
        ["Book 31", "his"],
        ["Book 32", "his"],
      ],
    ]);
    // Each event is checkpointed at that user's own latest write.
    for (const [account, [event]] of [
      [alice, events.alice],
      [bob, events.bob],
    ] as const)
      expect(event.checkpoint).toEqual((await pull(account)).checkpoint);
  });

  it("refreshes a title both users planned once", async () => {
    for (const account of [alice, bob])
      await push(account, item("movie:41", { status: "wishlisted" }));
    const refresh = vi.fn(async () => 0);
    await release.runReleaseRefreshCycle(db, [{ mediaType: "movie", refresh }]);
    expect(refresh).toHaveBeenCalledExactlyOnceWith(
      db,
      [41],
      expect.any(Number),
    );
  });

  it("reminds each user of a shared release once, through their own service", async () => {
    const now = Date.parse("2026-10-17T09:00:00Z");
    await sql`INSERT INTO movie_metadata (tmdb_id, name, fetched_at, release_date)
      VALUES (41, 'Shared film', 1, '2026-10-17')`.execute(db);
    const path = "/api/settings/notifications";
    const configure = (account: Account, host: string) =>
      json(account, "PUT", path, {
        enabled: true,
        endpoint: `http://${host}`,
        destinations: `ntfy://${host}/topic`,
        daysBefore: 0,
      });
    await configure(alice, "alice.example");
    expect(await json(bob, "GET", path)).toMatchObject({
      enabled: false,
      endpoint: "",
      destinationsConfigured: false,
    });
    // Omitted destinations keep the caller's saved ones; Bob has none, and
    // must not pick up hers.
    const omitted = await call(bob, "PUT", path, {
      enabled: true,
      endpoint: "http://bob.example",
      daysBefore: 0,
    });
    expect(omitted.status).toBe(400);
    const send = vi.fn<typeof fetch>(async (url) =>
      String(url).includes("alice")
        ? new Response("no", { status: 503 })
        : new Response("OK"),
    );
    await notifications.runNotificationCycle(db, now, send);
    expect(send).toHaveBeenCalledTimes(1);
    // Hers failed and is waiting to retry; his is still due.
    await configure(bob, "bob.example");
    await notifications.runNotificationCycle(db, now + 1000, send);
    await notifications.runNotificationCycle(db, now + 2000, send);
    expect(send.mock.calls.map(([url]) => url)).toEqual([
      "http://alice.example/notify/",
      "http://bob.example/notify/",
    ]);
    expect(JSON.stringify(send.mock.calls[1])).not.toContain("alice");
    expect(await json(alice, "GET", path)).toMatchObject({
      pending: 1,
      lastSentAt: null,
    });
    expect(await json(bob, "GET", path)).toMatchObject({
      pending: 0,
      lastSentAt: now + 1000,
    });
  });

  it("retries, gives up on and prunes only the user's own reminders", async () => {
    // Both users hold the same delivery id, due now; hers waits because she
    // has turned reminders off.
    const now = Date.parse("2026-10-17T10:00:00Z");
    const mine = (account: Account) =>
      db
        .updateTable("notification_deliveries")
        .where("user_id", "=", account.user.id);
    const deliveries = () =>
      db
        .selectFrom("notification_deliveries")
        .select(["user_id", "attempts", "sent_at", "last_error"])
        .where("event_date", "=", "2026-10-17")
        .execute();
    const byUser = async () =>
      new Map(
        (await deliveries()).map(({ user_id, ...row }) => [user_id, row]),
      );
    await mine(alice)
      .set({
        attempts: 4,
        sent_at: null,
        next_attempt_at: now,
        last_error: "hers",
      })
      .execute();
    await mine(bob)
      .set({ attempts: 1, sent_at: null, next_attempt_at: now })
      .execute();
    const old = (await db
      .selectFrom("notification_deliveries")
      .selectAll()
      .where("user_id", "=", alice.user.id)
      .executeTakeFirst())!;
    await db
      .insertInto("notification_deliveries")
      .values({ ...old, id: "old", attempts: 5, event_date: "2020-01-01" })
      .execute();
    const path = "/api/settings/notifications";
    await db
      .updateTable("notification_settings")
      .set({ enabled: 0 })
      .where("user_id", "=", alice.user.id)
      .execute();

    const fail = vi.fn<typeof fetch>(
      async () => new Response("no", { status: 503 }),
    );
    await notifications.runNotificationCycle(db, now, fail);
    expect(fail).toHaveBeenCalledTimes(1);
    const hers = { attempts: 4, sent_at: null, last_error: "hers" };
    expect(await byUser()).toEqual(
      new Map([
        [alice.user.id, hers],
        [
          bob.user.id,
          {
            attempts: 2,
            sent_at: null,
            last_error: "Apprise returned HTTP 503",
          },
        ],
      ]),
    );
    expect(await json(alice, "GET", path)).toMatchObject({
      pending: 1,
      failed: 1,
    });
    expect(await json(bob, "GET", path)).toMatchObject({ failed: 0 });

    // Bob drops the film: his reminder is cancelled, hers is not touched.
    const film = (await library(bob)).get("movie:41")!;
    await push(bob, { ...film, status: "dropped", updatedAt: 2 }, film);
    const ok = vi.fn<typeof fetch>(async () => new Response("OK"));
    await notifications.runNotificationCycle(db, now + 3_600_000, ok);
    expect(ok).not.toHaveBeenCalled();
    const after = await byUser();
    expect(after.get(alice.user.id)).toEqual(hers);
    expect(after.get(bob.user.id)?.last_error).toContain("cancelled");
  });

  it("limits test notifications per user", async () => {
    const path = "/api/settings/notifications/test";
    const send = vi.mocked(fetch);
    send.mockClear();
    const statuses = [];
    for (const account of [alice, alice, bob])
      statuses.push((await call(account, "POST", path)).status);
    expect(statuses).toEqual([200, 429, 200]);
    // Each goes to the caller's own server and destinations.
    const sent = send.mock.calls.map(([url, init]) => [
      url,
      (JSON.parse(init!.body as string) as { urls: string[] }).urls,
    ]);
    expect(sent).toEqual([
      ["http://alice.example/notify/", ["ntfy://alice.example/topic"]],
      ["http://bob.example/notify/", ["ntfy://bob.example/topic"]],
    ]);
  });
});
