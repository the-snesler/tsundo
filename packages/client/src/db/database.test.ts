import { afterAll, describe, expect, it, vi } from "vitest";

// Node has no IndexedDB; the lifecycle under test is the same.
vi.mock("rxdb/plugins/storage-dexie", async () => {
  const { getRxStorageMemory } = await import("rxdb/plugins/storage-memory");
  return { getRxStorageDexie: () => getRxStorageMemory() };
});
vi.mock("./cardCache", () => ({ startCardCacheLifecycle: () => () => {} }));

const { getDatabase } = await import("./database");

afterAll(async () => {
  await (await getDatabase("guest")).close();
});

describe("getDatabase", () => {
  // First, because it takes a tab that has not opened the guest shelf before.
  it("reopens a database that is still closing", async () => {
    await getDatabase("alice");
    const guest = getDatabase("guest");
    const again = getDatabase("alice");
    expect((await again).closed).toBe(false);
    expect((await guest).closed).toBe(false);
  });

  it("keeps the names existing browsers already use", async () => {
    // Renaming one would orphan the library stored under it.
    expect((await getDatabase("owner")).name).toBe("tsundodb");
    expect((await getDatabase("guest")).name).toBe("tsundodb-guest");
    expect((await getDatabase("alice")).name).toBe("tsundodb-alice");
  });

  it("closes a user's database when another opens, but keeps the guest's", async () => {
    const guest = await getDatabase("guest");
    const alice = await getDatabase("alice");
    const bob = await getDatabase("bob");
    expect(alice.closed).toBe(true);
    expect(guest.closed).toBe(false);
    expect(await getDatabase("bob")).toBe(bob);
  });

  it("closes a user's database on returning to an already open guest shelf", async () => {
    const guest = await getDatabase("guest");
    const alice = await getDatabase("alice");
    expect(await getDatabase("guest")).toBe(guest);
    await vi.waitFor(() => expect(alice.closed).toBe(true));
  });
});
