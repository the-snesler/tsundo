import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  fetchBestEditionId,
  fetchBookByLegacyId,
  GoodreadsBlockedError,
  parseBookPage,
  resetGoodreadsBlocks,
} from "./client.js";

beforeEach(() => {
  vi.useFakeTimers();
  resetGoodreadsBlocks();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Runs a throttled Goodreads call without waiting out its real delay. */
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

const BOOK = "Book:kca://book/phm";
const BEST = "Book:kca://book/best";
const WORK = "Work:kca://work/phm";

/** A book page's Apollo cache, trimmed from a real one (Dec 2026). */
function apolloState(legacyId = 54493401) {
  return {
    ROOT_QUERY: {
      __typename: "Query",
      getSiteHeaderBanner: null,
      [`getBookByLegacyId({"legacyId":"${legacyId}"})`]: { __ref: BOOK },
    },
    [BOOK]: {
      __typename: "Book",
      legacyId,
      title: "Project Hail Mary",
      description: "Ryland Grace is the sole survivor.<br /><br />Except&amp;",
      'description({"stripped":true})': "Ryland Grace is the sole survivor.",
      imageUrl: "https://example.test/54493401.jpg",
      primaryContributorEdge: {
        node: { __ref: "Contributor:kca://author/weir" },
        role: "Author",
      },
      secondaryContributorEdges: [
        { node: { __ref: "Contributor:kca://author/narrator" } },
      ],
      bookSeries: [
        { userPosition: "1", series: { __ref: "Series:kca://series/s" } },
      ],
      bookGenres: [{ genre: { __typename: "Genre", name: "Science Fiction" } }],
      details: {
        numPages: 476,
        publicationTime: 1620111600000,
        publisher: "Ballantine Books",
        isbn13: "9780593135204",
        language: { name: "English" },
      },
      work: { __ref: WORK },
    },
    [WORK]: {
      __typename: "Work",
      stats: { averageRating: 4.51, ratingsCount: 1961303 },
      bestBook: { __ref: BEST },
    },
    [BEST]: { __typename: "Book", legacyId: 99, work: { __ref: WORK } },
    "Contributor:kca://author/weir": { name: "Andy Weir" },
    "Contributor:kca://author/narrator": { name: "Ray Porter" },
    "Series:kca://series/s": { title: "Hail Mary" },
  };
}

function bookPage(state: unknown): string {
  return `<html><body><div id="__next"></div><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(
    {
      props: { pageProps: { apolloState: state } },
      page: "/book/show/[book_id]",
    },
  )}</script></body></html>`;
}

const challenge = () =>
  Response.json(
    {
      errors: [
        { errorType: "WAFForbiddenException", message: "403 Forbidden" },
      ],
    },
    { status: 202, headers: { "x-amzn-waf-action": "challenge" } },
  );

/** Routes stubbed fetches: book pages to `page`, AppSync to `graphql`. */
function stubGoodreads({
  page,
  graphql,
}: {
  page: () => Response;
  graphql?: () => Response;
}) {
  const fetch = vi.fn(async (input: string, _init?: RequestInit) =>
    input.includes("/book/show/")
      ? page()
      : (graphql ?? (() => Response.json({ errors: [{ message: "no" }] })))(),
  );
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

const html = (body: string) =>
  new Response(body, { headers: { "content-type": "text/html" } });

describe("parseBookPage", () => {
  it("returns undefined for a page it can't read", () => {
    expect(parseBookPage("<html></html>")).toBeUndefined();
    expect(
      parseBookPage(
        '<script id="__NEXT_DATA__" type="application/json">{oops</script>',
      ),
    ).toBeUndefined();
    // An unknown id renders a page without the book query.
    expect(
      parseBookPage(bookPage({ ROOT_QUERY: { getSiteHeaderBanner: null } })),
    ).toBeUndefined();
  });
});

describe("fetchBookByLegacyId", () => {
  it("reads the public book page, resolving Apollo references", async () => {
    const fetch = stubGoodreads({ page: () => html(bookPage(apolloState())) });
    expect(await settle(fetchBookByLegacyId(54493401))).toEqual({
      goodreadsId: 54493401,
      name: "Project Hail Mary",
      coverUrl: "https://example.test/54493401.jpg",
      authors: ["Andy Weir", "Ray Porter"],
      publicationDate: "2021-05-04",
      pageCount: 476,
      description: "Ryland Grace is the sole survivor.\n\nExcept&",
      publisher: "Ballantine Books",
      isbn13: "9780593135204",
      series: { name: "Hail Mary", position: "1" },
      genres: ["Science Fiction"],
      avgRating: 4.51,
      ratingsCount: 1961303,
      language: "English",
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][0]).toBe(
      "https://www.goodreads.com/book/show/54493401",
    );
  });

  it("falls back to GraphQL with a browser User-Agent when the page has no book", async () => {
    const fetch = stubGoodreads({
      page: () => html("<html>new layout</html>"),
      graphql: () =>
        Response.json({
          data: {
            getBookByLegacyId: { title: "From GraphQL", details: {} },
          },
        }),
    });
    const book = await settle(fetchBookByLegacyId(1));
    expect(book?.name).toBe("From GraphQL");
    expect(fetch).toHaveBeenCalledTimes(2);
    const headers = fetch.mock.calls[1][1]?.headers as Record<string, string>;
    expect(headers["User-Agent"]).toMatch(/^Mozilla\/5\.0 .*Chrome\//);
  });
});

describe("fetchBestEditionId", () => {
  it("maps an edition to its work's best edition from the page", async () => {
    stubGoodreads({ page: () => html(bookPage(apolloState(37534905))) });
    expect(await settle(fetchBestEditionId(37534905))).toBe(99);
  });

  it("asks GraphQL for the best edition when the page can't say", async () => {
    const fetch = stubGoodreads({
      page: () => html(""),
      graphql: () =>
        Response.json({
          data: {
            getBookByLegacyId: { work: { bestBook: { legacyId: 35519109 } } },
          },
        }),
    });
    expect(await settle(fetchBestEditionId(37534905))).toBe(35519109);
    const body = JSON.parse(String(fetch.mock.calls[1][1]?.body));
    expect(body.variables).toEqual({ legacyBookId: 37534905 });
    expect(body.query).toContain("bestBook");
  });

  it("keeps the edition when the work names no best edition", async () => {
    const state = apolloState(42);
    state[WORK].bestBook = null as never;
    stubGoodreads({ page: () => html(bookPage(state)) });
    expect(await settle(fetchBestEditionId(42))).toBe(42);
  });

  it("returns null for an unknown book and throws on other GraphQL errors", async () => {
    // What AppSync sends for a deleted or merged legacy id.
    stubGoodreads({
      page: () => html(bookPage({ ROOT_QUERY: {} })),
      graphql: () =>
        Response.json({
          data: { getBookByLegacyId: null },
          errors: [
            {
              path: ["getBookByLegacyId"],
              errorType: "RESOURCE_NOT_FOUND",
              message: "Book is invalid",
            },
          ],
        }),
    });
    expect(await settle(fetchBestEditionId(40376072))).toBeNull();
    stubGoodreads({
      page: () => html(""),
      graphql: () => Response.json({ errors: [{ message: "boom" }] }),
    });
    expect(String(await rejection(fetchBestEditionId(1)))).toContain("boom");
  });
});

describe("AWS WAF blocks", () => {
  it("falls back from a challenged page and pauses the page route", async () => {
    const fetch = stubGoodreads({
      page: challenge,
      graphql: () =>
        Response.json({ data: { getBookByLegacyId: { title: "GraphQL" } } }),
    });
    expect((await settle(fetchBookByLegacyId(1)))?.name).toBe("GraphQL");
    expect(fetch).toHaveBeenCalledTimes(2);

    // Within the cool-down the page isn't asked again.
    fetch.mockClear();
    await settle(fetchBookByLegacyId(2));
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      expect.stringContaining("appsync-api"),
    ]);

    // After it, the page is tried first again.
    vi.advanceTimersByTime(10 * 60_000);
    fetch.mockClear();
    await settle(fetchBookByLegacyId(3));
    expect(fetch.mock.calls[0][0]).toContain("/book/show/3");
  });

  it("reports a block on both routes and then stops calling Goodreads", async () => {
    const fetch = stubGoodreads({ page: challenge, graphql: challenge });
    const error = await rejection(fetchBookByLegacyId(54493401));
    expect(error).toBeInstanceOf(GoodreadsBlockedError);
    expect(String(error)).toContain("challenge");
    // One request per route: a challenge is never retried.
    expect(fetch).toHaveBeenCalledTimes(2);

    fetch.mockClear();
    expect(await rejection(fetchBestEditionId(1))).toBeInstanceOf(
      GoodreadsBlockedError,
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it("recognises a WAFForbiddenException body without the header", async () => {
    stubGoodreads({
      page: () => html(""),
      graphql: () =>
        Response.json({
          errors: [
            { errorType: "WAFForbiddenException", message: "403 Forbidden" },
          ],
        }),
    });
    expect(await rejection(fetchBestEditionId(1))).toBeInstanceOf(
      GoodreadsBlockedError,
    );
  });
});
