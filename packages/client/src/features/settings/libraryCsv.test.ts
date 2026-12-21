import { describe, expect, it } from "vitest";
import type { LibraryItem } from "@tsundo/shared";
import {
  exportLibraryCsv,
  importLibraryCsv,
  prepareLibraryImport,
} from "./libraryCsv";

const item: LibraryItem = {
  id: "book:42",
  mediaType: "book",
  sourceId: "42",
  title: "Piranesi",
  status: "active",
  progressFormat: "pages",
  progressValue: 12,
  platforms: [],
  rating: 4.5,
  excitement: 2,
  storefront: null,
  completions: ["2026-01-02"],
  notes: 'A note, with "quotes"\nand a newline.',
  watchedEpisodes: {},
  activity: [
    {
      id: "event",
      at: 120,
      changes: { progressValue: 12, progressFormat: "pages" },
    },
  ],
  addedAt: 100,
  updatedAt: 200,
};

/** An item from before the title column, and its export as it was then. */
const untitled: LibraryItem = { ...item, title: "" };
function withoutTitle(csv: string): string {
  return csv.replace(/,title(?=\r\n)/, "").replace(/,$/, "");
}

describe("library CSV", () => {
  it("round-trips quoted cells, JSON fields, and nullable numbers", () => {
    const withoutNumbers = {
      ...item,
      progressValue: null,
      rating: null,
      excitement: null,
      storefront: null,
    };
    const [parsed] = importLibraryCsv(exportLibraryCsv([withoutNumbers]));

    expect(parsed).toEqual({ ...withoutNumbers, updatedAt: 1 });
    expect(importLibraryCsv(exportLibraryCsv([item]))[0]).toEqual({
      ...item,
      updatedAt: 1,
    });
  });

  it("round-trips a game's storefront", () => {
    const game: LibraryItem = {
      ...item,
      id: "game:7",
      mediaType: "game",
      sourceId: "7",
      progressFormat: "hours",
      platforms: ["PC (Microsoft Windows)"],
      storefront: "gog",
    };
    expect(importLibraryCsv(exportLibraryCsv([game]))[0]).toEqual({
      ...game,
      updatedAt: 1,
    });
  });

  it("accepts exports from before the title column", () => {
    const csv = withoutTitle(exportLibraryCsv([untitled]));
    expect(csv.split("\r\n")[0]).toMatch(/,storefront$/);
    expect(importLibraryCsv(csv)[0]).toEqual({ ...untitled, updatedAt: 1 });
  });

  it("accepts exports from before the storefront column", () => {
    const csv = withoutTitle(exportLibraryCsv([untitled]))
      .replace(",storefront", "")
      .replace(/,2,$/, ",2");
    expect(importLibraryCsv(csv)[0]).toEqual({ ...untitled, updatedAt: 1 });
  });

  it("accepts exports from before the excitement column", () => {
    const csv = withoutTitle(exportLibraryCsv([untitled]))
      .replace(",excitement,storefront", "")
      .replace(/,2,$/, "");
    expect(importLibraryCsv(csv)[0]).toEqual({
      ...untitled,
      excitement: null,
      storefront: null,
      updatedAt: 1,
    });
  });

  it("accepts old exports without the activity column", () => {
    const { activity: _, ...legacy } = untitled;
    const csv = withoutTitle(exportLibraryCsv([{ ...legacy, activity: [] }]))
      .replace(",activity,excitement,storefront", "")
      .replace(/,\[\],2,$/, "");
    expect(importLibraryCsv(csv)[0]).toEqual({
      ...legacy,
      excitement: null,
      storefront: null,
      activity: [],
      updatedAt: 1,
    });
  });

  it("rejects duplicate and inconsistent ids before import", () => {
    const csv = exportLibraryCsv([item]);
    const dataRow = csv.split("\r\n")[1];
    expect(() => importLibraryCsv(`${csv}\r\n${dataRow}`)).toThrow(
      "duplicate id",
    );
    expect(() => importLibraryCsv(csv.replace("book:42", "book:99"))).toThrow(
      "does not match",
    );
  });

  it("keeps the stored title when the file has none", () => {
    const prepared = prepareLibraryImport(
      [untitled, { ...untitled, id: "book:7", sourceId: "7" }],
      new Map([[item.id, item]]),
      999,
    );

    expect(prepared.documents.map((doc) => doc.title)).toEqual([
      "Piranesi",
      "",
    ]);
  });

  it("overwrites existing values, preserves the earliest added date, and refreshes updatedAt", () => {
    const current = { ...item, notes: "current", addedAt: 50 };
    const prepared = prepareLibraryImport(
      [{ ...item, notes: "imported", addedAt: 100 }],
      new Map([[item.id, current]]),
      999,
    );

    expect(prepared).toMatchObject({ added: 0, updated: 1 });
    expect(prepared.documents[0]).toMatchObject({
      notes: "imported",
      addedAt: 50,
      updatedAt: 999,
    });
  });
});
