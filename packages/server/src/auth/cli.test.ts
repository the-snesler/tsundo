import type { ReplicatedLibraryItem } from "@tsundo/shared";
import type { Hono } from "hono";
import { sql, type Kysely } from "kysely";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Database } from "../db/types.js";
import { userTables } from "./accounts.js";
import { runCli } from "./cli.js";
import type { AuthTokenResponse } from "./index.js";

/** The CLI against the database file of a server that is up: its commands
 *  open a connection of their own, as another process would. */
const dataDir = mkdtempSync(join(tmpdir(), "tsundo-cli-"));
delete process.env.DATABASE_URL;
process.env.DATA_DIR = dataDir;
process.env.REGISTRATION = "open";

let app: Hono;
let db: Kysely<Database>;
let sam: AuthTokenResponse;
let eve: AuthTokenResponse;

async function cli(args: string[], stdin = "") {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCli(args, {
    print: (line) => out.push(line),
    printError: (line) => err.push(line),
    readStdin: async () => stdin,
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}
const post = (path: string, body: unknown, token?: string) =>
  app.request(path, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
async function account(path: string, username: string) {
  const { createApp } = await import("../app.js");
  // A fresh app each time: its rate limits are not what is tested here.
  app = createApp();
  const response = await post(`/api/auth/${path}`, {
    username,
    password: "old-password",
  });
  expect(response.ok).toBe(true);
  return (await response.json()) as AuthTokenResponse;
}
const signedIn = async ({ token }: AuthTokenResponse) =>
  (
    await app.request("/api/settings", {
      headers: { authorization: `Bearer ${token}` },
    })
  ).status === 200;
const count = async (table: string, userId: string) =>
  Number(
    (
      await sql<{ n: number }>`SELECT COUNT(*) AS n FROM ${sql.table(table)}
        WHERE user_id = ${userId}`.execute(db)
    ).rows[0].n,
  );

/** Puts a row into any table with a user_id, making up its other columns. */
async function insertRow(table: string, userId: string) {
  const { rows: columns } = await sql<{ name: string; type: string }>`
    SELECT name, type FROM pragma_table_info(${table})`.execute(db);
  const values = columns.map(({ name, type }) =>
    name === "user_id"
      ? userId
      : /int|real/i.test(type)
        ? 1
        : `${name}-${userId}`,
  );
  await sql`INSERT INTO ${sql.table(table)}
    (${sql.join(columns.map(({ name }) => sql.ref(name)))})
    VALUES (${sql.join(values)})`.execute(db);
}

beforeAll(async () => {
  const module = await import("../db/index.js");
  await module.initDb();
  db = module.db;
  sam = await account("setup", "Sam");
});
beforeEach(async () => {
  await db.deleteFrom("users").where("id", "!=", sam.user.id).execute();
  eve = await account("signup", "Eve");
});
afterAll(async () => {
  await db.destroy();
  rmSync(dataDir, { recursive: true });
});

describe("list-users and usage", () => {
  it("lists every account", async () => {
    const { code, out } = await cli(["list-users"]);
    expect(code).toBe(0);
    expect(out.split("\n")).toHaveLength(2);
    expect(out).toMatch(/^Sam\tadmin\t0 items/);
    expect(out).toContain(`Eve\tuser\t0 items`);
    expect(out).toContain(`${eve.user.id}\tpassword`);
    // As one who only uses single sign-on.
    await db
      .updateTable("users")
      .set({ password_hash: null })
      .where("id", "=", eve.user.id)
      .execute();
    expect((await cli(["list-users"])).out).toContain(
      `${eve.user.id}\tno login`,
    );
    await insertRow("user_identities", eve.user.id);
    expect((await cli(["list-users"])).out).toContain(`${eve.user.id}\tsso`);
  });

  it("explains itself instead of guessing", async () => {
    for (const args of [
      [],
      ["reset-password"],
      ["delete-user", "Eve", "Sam", "--yes"],
      ["delete-user", "Eve", "--force"],
      ["nonsense"],
    ]) {
      const { code, err } = await cli(args);
      expect(code).toBe(1);
      expect(err).toContain("list-users");
    }
    expect(await cli(["delete-user", "nobody", "--yes"])).toMatchObject({
      code: 1,
      err: 'There is no user "nobody".',
    });
    expect((await cli(["list-users"])).out.split("\n")).toHaveLength(2);
  });

  it("never creates or upgrades a database", async () => {
    const empty = mkdtempSync(join(tmpdir(), "tsundo-cli-"));
    process.env.DATA_DIR = empty;
    try {
      expect((await cli(["list-users"])).err).toContain("No database at");
      expect(readdirSync(empty)).toEqual([]);
    } finally {
      process.env.DATA_DIR = dataDir;
      rmSync(empty, { recursive: true });
    }
    const last = await db
      .selectFrom("migrations")
      .selectAll()
      .orderBy("id", "desc")
      .limit(1)
      .executeTakeFirstOrThrow();
    await db.deleteFrom("migrations").where("id", "=", last.id).execute();
    try {
      expect((await cli(["list-users"])).err).toContain("another version");
    } finally {
      await db.insertInto("migrations").values(last).execute();
    }
  });
});

describe("reset-password", () => {
  const login = async (password: string) =>
    (await post("/api/auth/login", { username: "eve", password })).status;

  it("prints a new password and revokes only that user's sessions", async () => {
    const { code, out } = await cli(["reset-password", "EVE"]);
    expect(code).toBe(0);
    const password = /New password: (\S+)/.exec(out)![1];
    expect(await signedIn(eve)).toBe(false);
    expect(await signedIn(sam)).toBe(true);
    expect(await login("old-password")).toBe(401);
    expect(await login(password)).toBe(200);
  });

  it("reads a chosen password without echoing it", async () => {
    const args = ["reset-password", "eve", "--password-stdin"];
    expect((await cli(args, "short\n")).code).toBe(1);
    expect(await signedIn(eve)).toBe(true);
    const { code, out } = await cli(args, "chosen password\n");
    expect(code).toBe(0);
    expect(out).not.toContain("chosen password");
    expect(await login("chosen password")).toBe(200);
  });
});

describe("delete-user", () => {
  it("needs --yes", async () => {
    const { code, err } = await cli(["delete-user", "eve"]);
    expect(code).toBe(1);
    expect(err).toContain("--yes");
    expect(await signedIn(eve)).toBe(true);
  });

  it("clears every table with a user_id, for that user only, for good", async () => {
    const tables = await userTables(db);
    expect(tables).toEqual(
      expect.arrayContaining(["auth_sessions", "library_items"]),
    );
    for (const table of tables)
      for (const { user } of [sam, eve])
        if (!(await count(table, user.id))) await insertRow(table, user.id);

    const { code } = await cli(["delete-user", "eve", "--yes"]);
    expect(code).toBe(0);
    for (const table of tables) {
      expect(await count(table, eve.user.id), table).toBe(0);
      expect(await count(table, sam.user.id), table).toBeGreaterThan(0);
      // Work the server had under way must not bring rows back. A new table
      // fails here until its migration calls refuseDeletedUsers.
      await expect(insertRow(table, eve.user.id), table).rejects.toThrow(
        "this user was deleted",
      );
    }
    expect(await signedIn(eve)).toBe(false);
    expect(await signedIn(sam)).toBe(true);
    const { out } = await cli(["list-users"]);
    expect(out).not.toContain("Eve");
  });

  it("leaves the running server's sync intact for everybody else", async () => {
    const push = async (user: AuthTokenResponse, id: string) => {
      const doc: ReplicatedLibraryItem = {
        id,
        mediaType: "movie",
        sourceId: id.split(":")[1],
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
      };
      const response = await post(
        `/api/sync/library_items/push?user=${user.user.id}`,
        [{ newDocumentState: doc, assumedMasterState: null }],
        user.token,
      );
      expect(await response.json()).toEqual([]);
    };
    const pull = async (checkpoint: unknown) =>
      (await (
        await post(
          `/api/sync/library_items/pull?user=${sam.user.id}`,
          { checkpoint },
          sam.token,
        )
      ).json()) as { documents: { id: string }[]; checkpoint: unknown };
    await db.deleteFrom("library_items").execute();
    await push(sam, "movie:1");
    const { checkpoint } = await pull(null);
    // The highest seq goes away with Eve; Sam's next write must still be
    // newer than what he has seen, now and after a restart.
    await push(eve, "movie:2");
    await cli(["delete-user", "eve", "--yes"]);
    await push(sam, "movie:3");
    const next = await pull(checkpoint);
    expect(next.documents.map((doc) => doc.id)).toEqual(["movie:3"]);
    const { initDb } = await import("../db/index.js");
    await initDb();
    await push(sam, "movie:4");
    expect(
      (await pull(next.checkpoint)).documents.map((doc) => doc.id),
    ).toEqual(["movie:4"]);
  });
});
