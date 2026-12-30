import type { LibraryItem, MediaType } from "@tsundo/shared";
import { describe, expect, it } from "vitest";
import type { CardMeta } from "../media/useLibraryData";
import { buildClock, clockMoments } from "./clock";
import { buildTsundone, sharedOpening, type Slide } from "./buildTsundone";
import { editionYears, latestEdition, parcelYear } from "./edition";

let nextId = 1;
function item(
  mediaType: MediaType,
  title: string,
  overrides: Partial<LibraryItem> = {},
): LibraryItem {
  const sourceId = String(nextId++);
  return {
    id: `${mediaType}:${sourceId}`,
    mediaType,
    sourceId,
    title,
    status: "finished",
    progressFormat: "percent",
    progressValue: null,
    platforms: [],
    rating: null,
    excitement: null,
    storefront: null,
    completions: [],
    notes: "",
    watchedEpisodes: {},
    activity: [],
    addedAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

const TODAY = "2026-12-28";
const NO_CARDS = new Map<string, CardMeta>();
const finished = (title: string, day: string, rating: number | null = null) =>
  item("movie", title, { completions: [day], rating });
const planned = (title: string) =>
  item("book", title, { status: "backlogged" });

/** Five unremarkable finishes, enough for an edition. */
const plain = () =>
  ["Uno", "Dos", "Tres", "Cuatro", "Cinco"].map((name, i) =>
    finished(name, `2026-0${i + 1}-10`),
  );

function build(items: LibraryItem[], cards = NO_CARDS, today = TODAY) {
  const slides = buildTsundone(items, cards, 2026, today);
  return {
    kinds: slides.map((slide) => slide.kind),
    get: <K extends Slide["kind"]>(kind: K) =>
      slides.find((slide) => slide.kind === kind) as
        Extract<Slide, { kind: K }> | undefined,
  };
}

/** `count` episodes, one every `gap` minutes, on a local day. */
function episodes(count: number, gap: number, day = 15) {
  const start = new Date(2026, 0, day, 8).getTime();
  return Object.fromEntries(
    Array.from({ length: count }, (_, i) => [
      `s1e${i + 1}`,
      new Date(start + i * gap * 60_000).toISOString(),
    ]),
  );
}

const release = (day: string) =>
  ({ releaseDate: day, name: "" }) as unknown as CardMeta;

describe("buildTsundone", () => {
  it("has nothing to show for a thin year", () => {
    expect(build(plain().slice(1)).kinds).toEqual([]);
  });

  it("skips slides without the data for them", () => {
    expect(build(plain()).kinds).toEqual([
      "opening",
      "months",
      "persona",
      "share",
    ]);
  });

  it("counts every completion in the year, and only those", () => {
    const again = finished("Again", "2026-06-01");
    again.completions = [
      "1970-01-01",
      "2025-12-31",
      "2026-06-01",
      "2026-07-01",
    ];
    expect(build([...plain(), again]).get("opening")?.finishes).toHaveLength(7);
  });

  it("calls a month empty only once it is over", () => {
    const months = build(plain(), NO_CARDS, "2026-08-15").get("months");
    expect(months?.empty).toEqual([5, 6]);
  });

  it("names every month tied for busiest", () => {
    const extra = [
      finished("Seis", "2026-02-11"),
      finished("Siete", "2026-04-11"),
    ];
    expect(build([...plain(), ...extra]).get("months")?.busiest).toEqual([
      1, 3,
    ]);
  });

  it("tells a binge from catching up on paperwork", () => {
    const facts = build([
      ...plain(),
      item("tv", "Watched", { watchedEpisodes: episodes(8, 45) }),
      item("tv", "Ticked", { watchedEpisodes: episodes(24, 0.5) }),
    ]).get("odd")?.facts;
    expect(facts).toMatchObject([
      { kind: "binge", name: "Watched", episodes: 8, minutes: 315 },
      { kind: "paperwork", name: "Ticked", episodes: 24 },
    ]);
  });

  it("draws no conclusion from episodes known only by day", () => {
    const days = Object.fromEntries(
      Object.keys(episodes(12, 1)).map((key) => [key, "2026-01-15"]),
    );
    expect(
      build([...plain(), item("tv", "Show", { watchedEpisodes: days })]).kinds,
    ).not.toContain("odd");
  });

  it("finds the oldest and quickest, ignoring release-date completions", () => {
    const items = plain();
    const cards = new Map([
      [items[0].id, release("1922-02-16")],
      [items[1].id, release("2026-02-10")],
      [items[2].id, release("2026-03-09")],
    ]);
    expect(build(items, cards).get("odd")?.facts).toMatchObject([
      { kind: "oldest", name: "Uno", age: 104 },
      { kind: "quickest", name: "Tres", days: 1 },
    ]);
  });

  it("shelves the titles sharing the top rating, else the best few", () => {
    const rate = (ratings: number[]) =>
      build(ratings.map((r, i) => finished(`T${i}x`, "2026-05-01", r)))
        .get("top")
        ?.picks.map((pick) => pick.rating);
    expect(rate([5, 4.5, 5, 5, 3])).toEqual([5, 5, 5]);
    expect(rate([4, 5, 4.5, 2, 3])).toEqual([5, 4.5, 4]);
    expect(rate([5, 5, 3, 3, 3])).toBeUndefined();
  });

  it("counts every title at the top rating, not just those shown", () => {
    const top = build(
      Array.from({ length: 14 }, (_, i) => finished(`T${i}x`, "2026-05-01", 5)),
    ).get("top");
    expect(top?.picks).toHaveLength(10);
    expect(top?.tied).toBe(14);
  });

  it("projects the pile from the pace so far, without unreleased titles", () => {
    const soon = planned("Soon");
    const cards = new Map([
      [soon.id, { publicationDate: "2027-05-01" } as unknown as CardMeta],
    ]);
    const pile = Array.from({ length: 20 }, (_, i) => planned(`P${i}`));
    const slide = build([...plain(), ...pile, soon], cards).get("tsundont");
    expect(slide?.waiting).toHaveLength(20);
    // Twenty titles at five a year.
    expect(slide?.clearYear).toBe(2030);
  });
});

/** A local time on March `day`, 2026. */
const at = (day: number, hour: number, minute = 0) =>
  new Date(2026, 2, day, hour, minute).getTime();
const logged = (id: string, time: number, hours: number) => ({
  id,
  at: time,
  changes: { progressFormat: "hours" as const, progressValue: hours },
});

describe("clockMoments", () => {
  it("counts the owner's progress updates but not an import's", () => {
    const game = item("game", "G", {
      status: "active",
      progressFormat: "hours",
      activity: [
        logged("abc", at(1, 23), 2),
        logged("import:1798081221019:2", at(2, 21), 5),
        logged("def", at(3, 22), 9),
      ],
    });
    expect(
      clockMoments([game], 2026).map((m) => [
        new Date(m.at).getHours(),
        m.hours,
      ]),
    ).toEqual([
      [23, 2],
      [22, 4],
    ]);
  });

  it("drops entries logged in bulk", () => {
    const csv = Array.from({ length: 6 }, (_, i) =>
      item("game", `G${i}`, { activity: [logged(`e${i}`, at(1, 16), 10)] }),
    );
    const ticked = item("tv", "Ticked", { watchedEpisodes: episodes(9, 1) });
    const watched = item("tv", "Watched", { watchedEpisodes: episodes(4, 30) });
    expect(clockMoments([...csv, ticked, watched], 2026)).toHaveLength(4);
  });
});

describe("buildClock", () => {
  const movies = (count: number, hour: number) =>
    Array.from({ length: count }, (_, i) =>
      item("movie", `M${hour}-${i}`, {
        completions: [new Date(at(i + 1, hour)).toISOString()],
      }),
    );
  const clock = (items: LibraryItem[]) => buildClock(clockMoments(items, 2026));

  it("needs enough moments to call it a pattern", () => {
    expect(clock(movies(10, 21))).toBeNull();
  });

  it("finds the peak and the quiet stretch across midnight", () => {
    const result = clock([
      ...movies(12, 21),
      ...movies(8, 14),
      ...[9, 10, 11, 12, 13, 15, 16, 17, 18, 19, 20].flatMap((h) =>
        movies(1, h),
      ),
    ]);
    expect(result?.peak).toBe(21);
    expect(result?.quiet).toEqual({ from: 22, to: 9 });
  });

  it("counts finishing and logging the final hours as one", () => {
    const game = item("game", "G", {
      completions: [new Date(at(5, 20)).toISOString()],
      activity: [logged("abc", at(5, 20, 2), 12)],
    });
    expect(clock([...movies(25, 21), game])?.total).toBe(26);
  });
});

describe("time spent", () => {
  it("adds runtimes and logged hours, and keeps guesses apart", () => {
    const movie = finished("Film", "2026-05-01");
    const show = item("tv", "Show", {
      watchedEpisodes: { s1e1: "2026-05-01", s1e2: "2026-05-02", s1e3: "" },
    });
    const played = item("game", "Logged", {
      completions: ["2026-05-01"],
      progressFormat: "hours",
      progressValue: 12,
    });
    const unlogged = item("game", "Unlogged", { completions: ["2026-05-01"] });
    const cards = new Map([
      [movie.id, { name: "", runtime: 120 } as unknown as CardMeta],
      [
        unlogged.id,
        { name: "", timeToBeat: { normally: 36_000 } } as unknown as CardMeta,
      ],
    ]);
    const slide = buildTsundone(
      [...plain(), movie, show, played, unlogged],
      cards,
      2026,
      TODAY,
      { [show.sourceId]: { s1e1: 66 } },
    ).find((s) => s.kind === "spent");
    expect(slide?.spent).toMatchObject({
      // One episode of known length, one assumed to be 24 minutes.
      hours: { movie: 2, tv: 1.5, game: 12 },
      total: 15.5,
      guessed: { games: 1, hours: 10 },
      biggest: { item: played, hours: 12 },
    });
  });
});

describe("persona", () => {
  it("names the strongest habit and says why", () => {
    const year = Array.from({ length: 10 }, (_, i) =>
      item("game", `G${i}`, {
        completions: ["2026-05-01"],
        status: i < 9 ? "completed" : "finished",
      }),
    );
    const persona = build(year).get("persona")?.persona;
    expect(persona?.name).toBe("The Completionist");
    expect(persona?.because).toContain("9 of your 10 games");
    expect(persona?.alsoName).toBe("The Button Masher");
  });
});

describe("sharedOpening", () => {
  it("prefers the most titles, then the longest wording", () => {
    expect(
      sharedOpening([
        "Avatar",
        "Avatar: The Way of Water",
        "Avatar Aang",
        "The Legend of Zelda: Link's Awakening",
        "The Legend of Zelda: Ocarina of Time",
        "Avatar: Seven Havens",
        "The Legend of Zelda: Majora's Mask 3D",
      ]),
    ).toEqual({ phrase: "Avatar", indexes: [0, 1, 2, 5] });
    expect(
      sharedOpening([
        "The Legend of Zelda",
        "The Legend of Zelda: Ocarina of Time",
        "Legend of Zelda: Oracle of Ages",
      ])?.phrase,
    ).toBe("The Legend of Zelda");
  });

  it("ignores ordinary openings and mid-word matches", () => {
    expect(
      sharedOpening(["The Last of Us", "Last Night", "The Last Jedi"]),
    ).toBeNull();
    expect(sharedOpening(["Starship", "Stardew", "Starfield"])).toBeNull();
  });
});

describe("editions", () => {
  it("leaves the parcel out from December 26 to January 31", () => {
    expect(
      ["2026-12-25", "2026-12-26", "2027-01-31", "2027-02-01"].map(parcelYear),
    ).toEqual([null, 2026, 2026, null]);
  });

  it("offers years with enough finishes, never the 1970 placeholder", () => {
    const items = [
      item("movie", "Undated", { completions: Array(9).fill("1970-01-01") }),
      item("movie", "Old", { completions: Array(5).fill("2024-03-01") }),
      ...plain(),
    ];
    expect(editionYears(items)).toEqual([2026, 2024]);
    expect(latestEdition(items, "2026-11-01")).toBe(2024);
    expect(latestEdition(items, TODAY)).toBe(2026);
  });
});
