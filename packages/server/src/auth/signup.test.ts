import BetterSqlite3 from "better-sqlite3";
import { Hono } from "hono";
import { Kysely, SqliteDialect } from "kysely";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { runMigrations } from "../db/migrations.js";
import type { Database } from "../db/types.js";
import type * as AuthModule from "./index.js";

process.env.DATABASE_URL = "sqlite://:memory:";
let auth: typeof AuthModule;
let database: Kysely<Database>;

beforeAll(async () => {
  auth = await import("./index.js");
});
beforeEach(async () => {
  database = new Kysely<Database>({
    dialect: new SqliteDialect({ database: new BetterSqlite3(":memory:") }),
  });
  await runMigrations(database);
});
afterEach(async () => {
  await database.destroy();
});

/** A server over the shared database, with rate limits of its own. */
function server(registrationOpen: boolean) {
  const app = new Hono();
  auth.registerAuthRoutes(app, database, { registrationOpen });
  return {
    status: async () => (await app.request("/api/auth/status")).json(),
    post: (path: string, username: string, password = "long-enough") =>
      app.request(`/api/auth/${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ username, password }),
      }),
  };
}
const usernames = async () =>
  (await database.selectFrom("users").select("username").execute()).map(
    (row) => row.username,
  );

describe("REGISTRATION", () => {
  it("defaults to closed and rejects anything but closed and open", () => {
    expect(auth.parseRegistration(undefined)).toBe(false);
    expect(auth.parseRegistration("")).toBe(false);
    expect(auth.parseRegistration("closed")).toBe(false);
    expect(auth.parseRegistration("open")).toBe(true);
    for (const value of ["true", "Open", "invite"])
      expect(() => auth.parseRegistration(value)).toThrow("REGISTRATION");
  });

  it("refuses sign-ups while closed, but not the first account", async () => {
    const closed = server(false);
    expect((await closed.post("signup", "eve")).status).toBe(403);
    expect((await closed.post("setup", "sam")).status).toBe(201);
    expect((await closed.post("signup", "eve")).status).toBe(403);
    expect(await closed.status()).toMatchObject({ registrationOpen: false });
    expect(await server(true).status()).toMatchObject({
      registrationOpen: true,
    });
    expect(await usernames()).toEqual(["sam"]);
  });

  it("leaves the first account, the admin, to setup", async () => {
    expect((await server(true).post("signup", "eve")).status).toBe(409);
    expect(await usernames()).toEqual([]);
  });
});

describe("signing up", () => {
  beforeEach(async () => {
    expect((await server(false).post("setup", "Sam")).status).toBe(201);
  });

  it("creates an ordinary account that is signed in", async () => {
    const response = await server(true).post("signup", " Eve-2 ");
    expect(response.status).toBe(201);
    const body = (await response.json()) as AuthModule.AuthTokenResponse;
    expect(body.user).toEqual({
      id: expect.stringMatching(/^[a-f0-9]{32}$/) as string,
      username: "Eve-2",
      isAdmin: false,
    });
    expect(body.token).toBeTruthy();
    expect((await server(true).post("login", "eve-2")).status).toBe(200);
  });

  it("gives a name to one of several racing sign-ups, whatever its case", async () => {
    expect((await server(true).post("signup", "SAM")).status).toBe(409);
    const app = server(true);
    const statuses = (
      await Promise.all(
        ["eve", "Eve", "EVE", "eVe"].map((name) => app.post("signup", name)),
      )
    ).map((response) => response.status);
    expect(statuses.sort()).toEqual([201, 409, 409, 409]);
    expect(await usernames()).toHaveLength(2);
    expect(
      await database.selectFrom("auth_sessions").select("id").execute(),
    ).toHaveLength(2);
  });

  it("applies the rules for new names and passwords", async () => {
    for (const name of ["e", "x".repeat(33), "two words", "é-accent", "a.b"])
      expect((await server(true).post("signup", name)).status, name).toBe(400);
    expect((await server(true).post("signup", "eve", "7-chars")).status).toBe(
      400,
    );
    expect(
      (await server(true).post("signup", "eve", "x".repeat(1025))).status,
    ).toBe(400);
    expect(await usernames()).toEqual(["Sam"]);
  });

  it("still signs in accounts older than those rules", async () => {
    await database
      .updateTable("users")
      .set({ username: "J. Doe é", username_key: "j. doe é" })
      .execute();
    expect((await server(false).post("login", "j. doe É")).status).toBe(200);
  });

  it("is rate limited", async () => {
    const app = server(true);
    for (let i = 0; i < 5; i++) await app.post("signup", "x");
    const blocked = await app.post("signup", "eve");
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("retry-after")).toBeTruthy();
  });
});
