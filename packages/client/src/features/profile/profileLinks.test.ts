import { describe, expect, it } from "vitest";
import { entryHref, profileHref } from "./profileLinks";

describe("profileHref", () => {
  it.each([
    ["sam", "/u/sam"],
    ["J. Doe/é", "/u/J.%20Doe%2F%C3%A9"],
    ["100%?#", "/u/100%25%3F%23"],
    ["..", "/u/..%20"],
  ])("keeps %s in one path segment", (username, href) => {
    expect(profileHref(username)).toBe(href);
    // As a browser resolves it.
    expect(new URL(href, "http://tsundo.test").pathname).toBe(href);
  });
});

describe("entryHref", () => {
  it.each([
    ["game", "https://www.igdb.com/games/a%20game%2F1", "/games/a%20game%2F1"],
    ["movie", "https://www.themoviedb.org/movie/2", "/movies/2"],
    ["tv", "https://www.themoviedb.org/tv/7", "/tv/7"],
    ["book", "https://www.goodreads.com/book/show/4", "/books/4"],
    ["game", null, null],
  ] as const)("links a %s at %s inside the app", (mediaType, url, href) => {
    expect(entryHref({ mediaType, url })).toBe(href);
  });
});
