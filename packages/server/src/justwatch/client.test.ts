import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  JustWatchUnavailableError,
  justWatchAvailability,
  resetJustWatchCooldown,
  searchJustWatchTitle,
  type JustWatchTitle,
  type WatchTarget,
} from "./client.js";

beforeEach(() => {
  vi.useFakeTimers();
  resetJustWatchCooldown();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Awaits a throttled call without waiting out its real delay. */
async function settle<T>(promise: Promise<T>): Promise<T> {
  await vi.runAllTimersAsync();
  return promise;
}

/** Awaits a rejection while the throttle's timers run. */
async function rejection(promise: Promise<unknown>): Promise<unknown> {
  const caught = promise.then(
    () => {
      throw new Error("expected a rejection");
    },
    (error: unknown) => error,
  );
  await vi.runAllTimersAsync();
  return caught;
}

const fightClub: WatchTarget = {
  mediaType: "movie",
  tmdbId: 550,
  region: "US",
};

function offer(
  monetizationType: string,
  packageId: number,
  clearName: string,
  retailPriceValue: number | null = null,
  url = `https://example.test/${packageId}/${monetizationType}`,
) {
  return {
    monetizationType,
    retailPriceValue,
    currency: retailPriceValue === null ? null : "USD",
    standardWebURL: url,
    package: {
      packageId,
      clearName,
      icon: `/icon/1/s166/p${packageId}.{format}`,
    },
  };
}

/** Trimmed from a real `node` answer for Fight Club (Dec 2026). */
function fightClubTitle(offers = [offer("RENT", 2, "Apple TV Store", 3.99)]) {
  return {
    id: "tm42409",
    objectType: "MOVIE",
    content: {
      fullPath: "/us/movie/fight-club",
      externalIds: { tmdbId: "550" },
    },
    offers,
  } satisfies JustWatchTitle;
}

describe("justWatchAvailability", () => {
  it("folds per-quality offers into one provider each, cheapest first", () => {
    const availability = justWatchAvailability(
      fightClubTitle([
        offer("CINEMA", 60, "Fandango"),
        offer("BUY", 10, "Amazon Video", 9.99, "https://amazon.test/buy"),
        offer("RENT", 10, "Amazon Video", 4.99, "https://amazon.test/rent"),
        offer("RENT", 10, "Amazon Video", 3.99, "https://amazon.test/rent"),
        offer("RENT", 2, "Apple TV Store", 2.99),
        offer("ADS", 300, "Pluto TV"),
        offer("FLATRATE", 8, "Netflix"),
        offer("FAST", 538, "Plex Live TV"),
      ]),
      "US",
    );

    expect(availability).toMatchObject({
      region: "US",
      source: "justwatch",
      link: "https://www.justwatch.com/us/movie/fight-club",
    });
    expect(
      availability.providers.map((p) => [p.name, p.offers.map((o) => o.kind)]),
    ).toEqual([
      ["Netflix", ["stream"]],
      ["Pluto TV", ["ads"]],
      ["Plex Live TV", ["ads"]],
      ["Apple TV Store", ["rent"]],
      ["Amazon Video", ["rent", "buy"]],
    ]);
    const amazon = availability.providers.find((p) => p.id === 10)!;
    expect(amazon).toEqual({
      id: 10,
      name: "Amazon Video",
      logoUrl: "https://images.justwatch.com/icon/1/s166/p10.webp",
      url: "https://amazon.test/rent",
      offers: [
        { kind: "rent", price: 3.99, currency: "USD" },
        { kind: "buy", price: 9.99, currency: "USD" },
      ],
    });
  });

  it("leaves show prices out, since they aggregate seasons", () => {
    const availability = justWatchAvailability(
      {
        ...fightClubTitle([offer("BUY", 10, "Amazon Video", 49.95)]),
        objectType: "SHOW",
      },
      "GB",
    );
    expect(availability.providers[0]!.offers).toEqual([
      { kind: "buy", price: null, currency: null },
    ]);
  });
});

describe("searchJustWatchTitle", () => {
  it("matches the TMDB id among search results, then loads its offers", async () => {
    const bodies: { query: string; variables: Record<string, unknown> }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        const body = JSON.parse(init.body as string) as (typeof bodies)[0];
        bodies.push(body);
        if (body.query.includes("popularTitles")) {
          return Response.json({
            data: {
              popularTitles: {
                edges: [
                  {
                    node: {
                      id: "tm1420286",
                      objectType: "MOVIE",
                      content: { externalIds: { tmdbId: "1213076" } },
                    },
                  },
                  {
                    node: {
                      id: "tm42409",
                      objectType: "MOVIE",
                      content: { externalIds: { tmdbId: "550" } },
                    },
                  },
                ],
              },
            },
          });
        }
        return Response.json({ data: { node: fightClubTitle() } });
      }),
    );

    const title = await settle(searchJustWatchTitle("Fight Club", fightClub));
    expect(title?.id).toBe("tm42409");
    expect(bodies[0]!.variables).toMatchObject({
      filter: { searchQuery: "Fight Club", objectTypes: ["MOVIE"] },
      country: "US",
    });
    expect(bodies[1]!.variables).toMatchObject({
      id: "tm42409",
      country: "US",
    });
  });

  it("is null when no result has the TMDB id", async () => {
    const fetch = vi.fn(async () =>
      Response.json({ data: { popularTitles: { edges: [] } } }),
    );
    vi.stubGlobal("fetch", fetch);
    expect(
      await settle(searchJustWatchTitle("Fight Club", fightClub)),
    ).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("cools down after an HTTP error instead of retrying", async () => {
    const fetch = vi.fn(async () => new Response("", { status: 429 }));
    vi.stubGlobal("fetch", fetch);
    expect(
      await rejection(searchJustWatchTitle("Fight Club", fightClub)),
    ).toBeInstanceOf(JustWatchUnavailableError);
    expect(
      await rejection(searchJustWatchTitle("Fight Club", fightClub)),
    ).toBeInstanceOf(JustWatchUnavailableError);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("fails a GraphQL error without cooling down", async () => {
    const fetch = vi.fn(async () =>
      Response.json({ errors: [{ message: "Cannot query field" }] }),
    );
    vi.stubGlobal("fetch", fetch);
    const error = await rejection(
      searchJustWatchTitle("Fight Club", fightClub),
    );
    expect(error).not.toBeInstanceOf(JustWatchUnavailableError);
    expect((error as Error).message).toContain("Cannot query field");
    await rejection(searchJustWatchTitle("Fight Club", fightClub));
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
