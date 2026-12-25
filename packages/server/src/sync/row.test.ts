import { describe, expect, it } from "vitest";
import type { ReplicatedLibraryItem } from "@tsundo/shared";
import { libraryItemDocToRow, libraryItemRowToDoc } from "./row.js";

const base: ReplicatedLibraryItem = {
  id: "game:1942",
  mediaType: "game",
  sourceId: "1942",
  title: "The Witcher 3: Wild Hunt",
  status: "active",
  progressFormat: "hours",
  progressValue: 10,
  addedAt: 1,
  updatedAt: 10,
  platforms: [],
  rating: null,
  excitement: null,
  storefront: null,
  completions: [],
  notes: "",
  watchedEpisodes: {},
  activity: [],
  _deleted: false,
};

describe("libraryItemDocToRow / libraryItemRowToDoc", () => {
  it("round-trips a fully-populated document", () => {
    const doc: ReplicatedLibraryItem = {
      ...base,
      platforms: ["PC", "Switch"],
      rating: 4.5,
      excitement: 3,
      completions: ["2024-01-01", "2025-06-30"],
      notes: "great",
      activity: [
        {
          id: "event",
          at: 12,
          changes: {
            status: "finished",
            progressValue: 50,
            progressFormat: "percent",
          },
        },
      ],
      watchedEpisodes: {
        s1e1: "2024-01-01",
        s1e2: "2024-01-02",
        s0e1: "2024-01-03",
      },
    };
    expect(libraryItemRowToDoc(libraryItemDocToRow("u1", doc, 7))).toEqual(doc);
  });

  it("round-trips the minimal document", () => {
    expect(libraryItemRowToDoc(libraryItemDocToRow("u1", base, 1))).toEqual(
      base,
    );
  });

  it("maps _deleted to the row's deleted flag and back", () => {
    const deleted = { ...base, _deleted: true };
    const deletedRow = libraryItemDocToRow("u1", deleted, 1);
    expect(deletedRow.deleted).toBe(1);
    expect(libraryItemRowToDoc(deletedRow)._deleted).toBe(true);

    const active = { ...base, _deleted: false };
    const activeRow = libraryItemDocToRow("u1", active, 1);
    expect(activeRow.deleted).toBe(0);
    expect(libraryItemRowToDoc(activeRow)._deleted).toBe(false);
  });

  it("stores seq on the row and serializes array fields as JSON", () => {
    const doc: ReplicatedLibraryItem = {
      ...base,
      platforms: ["PC", "Switch"],
      completions: ["2024-01-01"],
      watchedEpisodes: {
        s1e1: "2024-01-01",
        s1e2: "2024-01-02",
        s0e1: "2024-01-03",
      },
    };
    const row = libraryItemDocToRow("u1", doc, 42);
    expect(row.seq).toBe(42);
    expect(JSON.parse(row.platforms)).toEqual(doc.platforms);
    expect(JSON.parse(row.completions)).toEqual(doc.completions);
    expect(JSON.parse(row.watched_episodes)).toEqual(doc.watchedEpisodes);
  });
});
