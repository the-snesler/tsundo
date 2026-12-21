import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  libraryItemDocSchema,
  libraryItemMigrationStrategies,
  libraryItemSchema,
  ITEM_TITLE_MAX_LENGTH,
  MOMENT_MAX_LENGTH,
  STOREFRONTS,
} from "./index.js";
import type { ReplicatedLibraryItem } from "./types.js";

const sample: ReplicatedLibraryItem = {
  id: "game:1942",
  mediaType: "game",
  sourceId: "1942",
  title: "The Witcher 3: Wild Hunt",
  status: "active",
  progressFormat: "hours",
  progressValue: 42,
  addedAt: 1,
  updatedAt: 2,
  _deleted: false,
  platforms: ["PlayStation 5"],
  rating: 4.5,
  excitement: null,
  storefront: null,
  completions: ["2024-01-02"],
  notes: "great",
  watchedEpisodes: {},
  activity: [],
};

const wishlistedSample: ReplicatedLibraryItem = {
  ...sample,
  id: "game:7",
  sourceId: "7",
  status: "wishlisted",
  progressFormat: "hours",
  progressValue: null,
  platforms: [],
  rating: null,
  excitement: 3,
  completions: [],
  notes: "",
};

const tvSample: ReplicatedLibraryItem = {
  ...sample,
  id: "tv:1396",
  mediaType: "tv",
  sourceId: "1396",
  status: "active",
  progressFormat: "percent",
  progressValue: null,
  platforms: [],
  watchedEpisodes: {
    s1e1: "2024-01-01",
    s1e2: "2024-01-02",
    s0e1: "2024-01-03",
  },
};

describe("library item contract", () => {
  it("keeps the RxDB schema and zod validator aligned", () => {
    const zodShape = (
      libraryItemDocSchema as unknown as z.ZodObject<z.ZodRawShape>
    ).shape;
    const zodFields = Object.keys(zodShape);
    const rxFields = Object.keys(libraryItemSchema.properties);
    const rxRequired = [...(libraryItemSchema.required ?? [])];

    for (const field of zodFields.filter((field) => field !== "_deleted")) {
      expect(rxFields).toContain(field);
    }

    for (const field of rxRequired) {
      expect(zodFields).toContain(field);
    }

    expect(zodFields).toContain("_deleted");
    expect(rxFields).not.toContain("_deleted");
    expect(libraryItemDocSchema.parse(sample)).toEqual(sample);
    expect(libraryItemDocSchema.parse(wishlistedSample)).toEqual(
      wishlistedSample,
    );
    expect(libraryItemDocSchema.parse(tvSample)).toEqual(tvSample);
  });

  it("is at schema version 11 with platforms/rating/completions/notes/progress-format/multi-media/status-index/watched-episode-dates/activity/excitement/storefront/completion-moments/title migrations", () => {
    expect(libraryItemSchema.version).toBe(11);
    expect(Object.keys(libraryItemMigrationStrategies)).toContain("1");
    expect(Object.keys(libraryItemMigrationStrategies)).toContain("2");
    expect(Object.keys(libraryItemMigrationStrategies)).toContain("3");
    expect(Object.keys(libraryItemMigrationStrategies)).toContain("4");
    expect(Object.keys(libraryItemMigrationStrategies)).toContain("5");
    expect(Object.keys(libraryItemMigrationStrategies)).toContain("6");
    expect(
      libraryItemMigrationStrategies[7]({ id: "game:1" }, null as never),
    ).toEqual({ id: "game:1", activity: [] });
    expect(
      libraryItemMigrationStrategies[8](
        { id: "game:1", rating: 4 },
        null as never,
      ),
    ).toEqual({ id: "game:1", rating: 4, excitement: null });
    expect(
      libraryItemMigrationStrategies[9](
        { id: "game:1", platforms: ["PC (Microsoft Windows)"] },
        null as never,
      ),
    ).toEqual({
      id: "game:1",
      platforms: ["PC (Microsoft Windows)"],
      storefront: null,
    });
    const migrate1 = libraryItemMigrationStrategies[1] as (
      oldDoc: unknown,
    ) => unknown;
    expect(migrate1({ id: "game:1", platforms: undefined })).toMatchObject({
      platforms: [],
    });
    const migrate2 = libraryItemMigrationStrategies[2] as (
      oldDoc: unknown,
    ) => unknown;
    expect(migrate2({ id: "game:1" })).toMatchObject({
      rating: null,
      completedDates: [],
      notes: "",
    });
    const migrate3 = libraryItemMigrationStrategies[3] as (
      oldDoc: unknown,
    ) => unknown;
    expect(migrate3({ id: "game:1", progress: 42 })).toEqual({
      id: "game:1",
      progressFormat: "percent",
      progressValue: 42,
    });
    expect(migrate3({ id: "game:1", progress: null })).toEqual({
      id: "game:1",
      progressFormat: "percent",
      progressValue: null,
    });
    const migrate4 = libraryItemMigrationStrategies[4] as (
      oldDoc: unknown,
    ) => unknown;
    expect(migrate4({ id: "game:1", status: "playing" })).toEqual({
      id: "game:1",
      status: "active",
      watchedEpisodes: [],
    });
    expect(migrate4({ id: "game:1", status: "played" })).toMatchObject({
      status: "dropped",
    });
    expect(migrate4({ id: "game:1", status: "beaten" })).toMatchObject({
      status: "finished",
    });
    expect(migrate4({ id: "game:1", status: "wishlisted" })).toMatchObject({
      status: "wishlisted",
    });
    const migrate5 = libraryItemMigrationStrategies[5] as (
      oldDoc: unknown,
    ) => unknown;
    expect(migrate5({ id: "game:1", status: "active" })).toEqual({
      id: "game:1",
      status: "active",
    });
    const migrate6 = libraryItemMigrationStrategies[6] as (
      oldDoc: unknown,
    ) => unknown;
    expect(
      migrate6({ id: "tv:1", watchedEpisodes: ["s1e1", "s1e2"] }),
    ).toMatchObject({ watchedEpisodes: { s1e1: "", s1e2: "" } });
    expect(
      libraryItemMigrationStrategies[10](
        {
          id: "movie:1",
          completedDates: ["2024-01-02"],
          activity: [
            {
              id: "a",
              at: 1,
              changes: { status: "finished", completedDates: ["2024-01-02"] },
            },
            { id: "b", at: 2, changes: { rating: 4 } },
          ],
        },
        null as never,
      ),
    ).toEqual({
      id: "movie:1",
      completions: ["2024-01-02"],
      activity: [
        {
          id: "a",
          at: 1,
          changes: { status: "finished", completions: ["2024-01-02"] },
        },
        { id: "b", at: 2, changes: { rating: 4 } },
      ],
    });
  });

  it("migrates existing documents to an unknown title", () => {
    expect(
      libraryItemMigrationStrategies[11](
        { id: "game:1", notes: "x" },
        null as never,
      ),
    ).toEqual({ id: "game:1", notes: "x", title: "" });
  });

  it("keeps title a required string sized to ITEM_TITLE_MAX_LENGTH in RxDB", () => {
    expect(libraryItemSchema.required).toContain("title");
    expect(libraryItemSchema.properties.title).toEqual({
      type: "string",
      maxLength: ITEM_TITLE_MAX_LENGTH,
    });
  });

  it("sizes every moment field in RxDB for a full instant", () => {
    const instant = "2026-11-22T05:46:40.000Z";
    expect(instant).toHaveLength(MOMENT_MAX_LENGTH);
    const props = libraryItemSchema.properties;
    expect(props.completions.items).toMatchObject({
      maxLength: MOMENT_MAX_LENGTH,
    });
    expect(props.watchedEpisodes.additionalProperties).toMatchObject({
      maxLength: MOMENT_MAX_LENGTH,
    });
    const changes = (
      props.activity.items as {
        properties: { changes: { properties: Record<string, object> } };
      }
    ).properties.changes.properties;
    expect(changes.completions).toMatchObject({
      items: { maxLength: MOMENT_MAX_LENGTH },
    });
    expect(changes.watchedEpisodes).toMatchObject({
      additionalProperties: { maxLength: MOMENT_MAX_LENGTH },
    });
  });

  it("keeps excitement a required nullable 1–4 integer in both schemas", () => {
    expect(libraryItemSchema.required).toContain("excitement");
    expect(libraryItemSchema.properties.excitement).toMatchObject({
      type: ["integer", "null"],
      minimum: 1,
      maximum: 4,
    });
  });

  it("keeps storefront a required nullable string in RxDB, enum-checked only by zod", () => {
    expect(libraryItemSchema.required).toContain("storefront");
    expect(libraryItemSchema.properties.storefront).toEqual({
      type: ["string", "null"],
      maxLength: 16,
    });
    for (const store of STOREFRONTS) {
      expect(store.length).toBeLessThanOrEqual(16);
    }
  });

  it("indexes status for the Library grid's finished-exclusion query", () => {
    expect(libraryItemSchema.indexes).toContain("status");
  });

  it("keeps status a plain string in the RxDB schema (enum lives in zod)", () => {
    expect(libraryItemSchema.properties.status.type).toBe("string");
    expect(libraryItemSchema.properties.status).not.toHaveProperty("enum");
  });

  it("allows progressValue to be null or absent-typed as number|null, and progressFormat as a plain string, in the RxDB schema", () => {
    expect(libraryItemSchema.properties.progressValue.type).toEqual([
      "number",
      "null",
    ]);
    expect(libraryItemSchema.properties.progressFormat.type).toBe("string");
  });
});
