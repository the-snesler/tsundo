import {
  createRxDatabase,
  type RxCollection,
  type RxDatabase,
  type RxJsonSchema,
} from "rxdb";
import { getRxStorageMemory } from "rxdb/plugins/storage-memory";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { adoptStoredSession, SESSION_KEY, startSession } from "../session";
import { databaseName } from "../userScope";
import { startReplication, stopReplication } from "./replication";

interface Item {
  id: string;
  notes: string;
}
type Database = RxDatabase<{ library_items: RxCollection<Item> }>;
const schema: RxJsonSchema<Item> = {
  version: 0,
  primaryKey: "id",
  type: "object",
  properties: {
    id: { type: "string", maxLength: 100 },
    notes: { type: "string" },
  },
  required: ["id", "notes"],
};

const alice = { token: "alice-token", userId: "alice" };
const bob = { token: "bob-token", userId: "bob" };

interface Request {
  route: string;
  user: string | null;
  token: string | null;
  body: string;
}
let requests: Request[];
let streams: { url: string; closed: boolean }[];
let respond: (request: Request) => Promise<Response>;
let databases: Database[];

async function openDatabase(userId: string): Promise<Database> {
  const db: Database = await createRxDatabase({
    name: databaseName(userId),
    storage: getRxStorageMemory(),
    multiInstance: false,
  });
  await db.addCollections({ library_items: { schema } });
  databases.push(db);
  return db;
}
const pushes = (id: string) =>
  requests.filter((r) => r.route === "push" && r.body.includes(id));

beforeEach(() => {
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  });
  const target = Object.assign(new EventTarget(), {
    location: { origin: "https://tsundo.example" },
  });
  vi.stubGlobal("window", target);
  adoptStoredSession();
  requests = [];
  streams = [];
  databases = [];
  respond = async ({ route }) =>
    Response.json(route === "push" ? [] : { documents: [], checkpoint: null });
  vi.stubGlobal("fetch", async (input: string, init: RequestInit) => {
    const url = new URL(input, "https://tsundo.example");
    const request = {
      route: url.pathname.split("/").at(-1)!,
      user: url.searchParams.get("user"),
      token: new Headers(init.headers).get("authorization"),
      body: String(init.body),
    };
    requests.push(request);
    return respond(request);
  });
  vi.stubGlobal(
    "EventSource",
    class {
      stream: { url: string; closed: boolean };
      constructor(url: string) {
        this.stream = { url, closed: false };
        streams.push(this.stream);
      }
      close() {
        this.stream.closed = true;
      }
    },
  );
});
afterEach(async () => {
  stopReplication();
  for (const db of databases) await db.remove();
  vi.unstubAllGlobals();
});

describe("replication is bound to one user", () => {
  it("refuses a database that is not the session's", async () => {
    const db = await openDatabase("alice");
    const guest = await openDatabase("guest");
    expect(() => startReplication(db, bob)).toThrow("another user");
    expect(() => startReplication(guest, bob)).toThrow("another user");
    expect(requests).toEqual([]);
    expect(streams).toEqual([]);
  });

  it("keeps sending as its own user after another tab signs somebody else in", async () => {
    startSession(alice);
    const db = await openDatabase("alice");
    startReplication(db, alice);
    await vi.waitFor(() => expect(streams).toHaveLength(1));
    // The storage event has not arrived yet, but storage already says Bob.
    localStorage.setItem(SESSION_KEY, JSON.stringify(bob));
    await db.library_items.insert({ id: "movie:1", notes: "Alice's" });
    await vi.waitFor(() => expect(pushes("movie:1")).toHaveLength(1));
    // Not even once this tab itself has moved on.
    startSession(bob);
    await db.library_items.insert({ id: "movie:2", notes: "Alice's" });
    await vi.waitFor(() => expect(pushes("movie:2")).toHaveLength(1));
    for (const { user, token } of requests)
      expect([user, token]).toEqual(["alice", "Bearer alice-token"]);
    expect(streams[0].url).toContain("user=alice&token=alice-token");
  });

  it("sends nothing once stopped, even when stopped before it began", async () => {
    const db = await openDatabase("alice");
    startReplication(db, alice)();
    await db.library_items.insert({ id: "movie:1", notes: "" });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(requests).toEqual([]);
    expect(streams).toEqual([]);

    const stop = startReplication(db, alice);
    await vi.waitFor(() => expect(pushes("movie:1")).toHaveLength(1));
    stop();
    expect(streams[0].closed).toBe(true);
    await db.library_items.insert({ id: "movie:2", notes: "" });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(pushes("movie:2")).toEqual([]);
  });

  it("replaces one user's replication with the next's", async () => {
    const hers = await openDatabase("alice");
    const his = await openDatabase("bob");
    startReplication(hers, alice);
    await vi.waitFor(() => expect(streams).toHaveLength(1));
    startReplication(his, bob);
    await vi.waitFor(() => expect(streams).toHaveLength(2));
    expect(streams.map((stream) => stream.closed)).toEqual([true, false]);
    await hers.library_items.insert({ id: "movie:1", notes: "" });
    await his.library_items.insert({ id: "movie:2", notes: "" });
    await vi.waitFor(() => expect(pushes("movie:2")).toHaveLength(1));
    expect(pushes("movie:1")).toEqual([]);
    expect(pushes("movie:2")[0].token).toBe("Bearer bob-token");
  });

  it("pushes an edit interrupted by a new token again with that token", async () => {
    const db = await openDatabase("alice");
    const hanging = Promise.withResolvers<Response>();
    respond = async ({ route }) =>
      route === "push"
        ? hanging.promise
        : Response.json({ documents: [], checkpoint: null });
    startReplication(db, alice);
    await db.library_items.insert({ id: "movie:1", notes: "" });
    await vi.waitFor(() => expect(pushes("movie:1")).toHaveLength(1));
    respond = async ({ route }) =>
      Response.json(
        route === "push" ? [] : { documents: [], checkpoint: null },
      );
    startReplication(db, { ...alice, token: "alice-token-2" });
    hanging.resolve(new Response(null, { status: 401 }));
    await vi.waitFor(() => expect(pushes("movie:1")).toHaveLength(2));
    expect(pushes("movie:1")[1].token).toBe("Bearer alice-token-2");
  });
});
