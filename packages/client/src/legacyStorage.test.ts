import { describe, expect, it } from "vitest";
import { migrateLegacyStorage, migrateToUserScopes } from "./legacyStorage";

function memoryStorage(initial: Record<string, string>): Storage {
  const map = new Map(Object.entries(initial));
  return {
    get length() {
      return map.size;
    },
    key: (i) => [...map.keys()][i] ?? null,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
    clear: () => map.clear(),
  };
}

function entries(storage: Storage): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i)!;
    out[key] = storage.getItem(key)!;
  }
  return out;
}

describe("migrateLegacyStorage", () => {
  it("moves shelfie.* and shelfie:* keys to the tsundo prefix", () => {
    const storage = memoryStorage({
      "shelfie.authToken": "tok",
      "shelfie:planned-order": '["game:1"]',
      unrelated: "keep",
    });
    migrateLegacyStorage(storage);
    expect(entries(storage)).toEqual({
      unrelated: "keep",
      "tsundo.authToken": "tok",
      "tsundo:planned-order": '["game:1"]',
    });
  });

  it("never overwrites a tsundo key that already exists", () => {
    const storage = memoryStorage({
      "shelfie.authToken": "old",
      "tsundo.authToken": "new",
    });
    migrateLegacyStorage(storage);
    expect(entries(storage)).toEqual({ "tsundo.authToken": "new" });
  });

  it("leaves look-alike keys without a separator alone", () => {
    const storage = memoryStorage({ shelfiedb: "x" });
    migrateLegacyStorage(storage);
    expect(entries(storage)).toEqual({ shelfiedb: "x" });
  });
});

describe("migrateToUserScopes", () => {
  it("gives the only account's preferences and session their new places", () => {
    const storage = memoryStorage({
      "tsundo.authToken": "tok",
      "tsundo.username": "sam",
      "tsundo.cachedSettings": '{"libraryTheme":"oak"}',
      "tsundo:planned-sort": "manual",
      "tsundo:planned-order": '["game:1"]',
      "tsundo:list-view:up-next": '{"view":"list"}',
      "tsundo:tv-episode-view": "list",
    });
    migrateToUserScopes(storage);
    const migrated = {
      "tsundo.session": '{"token":"tok","userId":null}',
      "tsundo.username": "sam",
      "tsundo:owner:settings": '{"libraryTheme":"oak"}',
      "tsundo:owner:planned-sort": "manual",
      "tsundo:owner:planned-order": '["game:1"]',
      "tsundo:owner:list-view:up-next": '{"view":"list"}',
      "tsundo:tv-episode-view": "list",
    };
    expect(entries(storage)).toEqual(migrated);
    migrateToUserScopes(storage);
    expect(entries(storage)).toEqual(migrated);
  });

  it("keeps newer values over what a tab of the old version leaves behind", () => {
    const newer = {
      "tsundo.session": '{"token":"new","userId":"eve"}',
      "tsundo:owner:planned-sort": "rating",
    };
    const storage = memoryStorage({
      ...newer,
      "tsundo.authToken": "old",
      "tsundo:planned-sort": "manual",
    });
    migrateToUserScopes(storage);
    expect(entries(storage)).toEqual(newer);
  });
});
