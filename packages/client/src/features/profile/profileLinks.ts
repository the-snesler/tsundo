import type { MediaType, PublicLogbookEntry } from "@tsundo/shared";

/** A user's public profile page. Usernames from before today's rules can hold
 *  any character, so everything is encoded. */
export function profileHref(username: string): string {
  // Browsers resolve "." and ".." in a path even when encoded. The server
  // ignores spaces around a name, so one keeps such a name a plain segment.
  const dots = username === "." || username === "..";
  return `/u/${encodeURIComponent(dots ? `${username} ` : username)}`;
}

const DETAIL_PATH: Record<MediaType, string> = {
  game: "/games/",
  movie: "/movies/",
  tv: "/tv/",
  book: "/books/",
};

/** The app's own page for a public entry. Its catalog `url` ends in just what
 *  that page is keyed by (IGDB's slug, TMDB's or Goodreads' id), already
 *  encoded. Null for a game without a cached slug, which has no url either. */
export function entryHref(
  entry: Pick<PublicLogbookEntry, "mediaType" | "url">,
): string | null {
  const key = entry.url?.split("/").at(-1);
  return key ? DETAIL_PATH[entry.mediaType] + key : null;
}
