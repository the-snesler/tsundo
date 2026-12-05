import type { BookDetail, BookSearchResult, BookSeries } from "@tsundo/shared";

const AUTOCOMPLETE_URL = "https://www.goodreads.com/book/auto_complete";
const BOOK_PAGE_URL = "https://www.goodreads.com/book/show";
const GRAPHQL_URL =
  "https://kxbwmqov6jgg3daaamb744ycu4.appsync-api.us-east-1.amazonaws.com/graphql";

/**
 * liberated from Goodreads _app JS chunk and also Grimmory.
 */
const DEFAULT_APPSYNC_KEY = "da2-d2fyuybwsbf3poyquvbp2mbiwu";

/**
 * Goodreads' AWS WAF challenges AppSync book queries from non-browser
 * User-Agents, and from browser ones after a few requests a minute
 * (grimmory-tools/grimmory#3296), so GraphQL is only the fallback for the
 * public book page, which carries the same data. Set GOODREADS_USER_AGENT to
 * replace this one when it ages out.
 */
const DEFAULT_BROWSER_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36";

/**
 * How long to stop using a route after the WAF challenges it. A challenge
 * was seen to last about five minutes, and challenged requests keep the
 * limit tripped, so retrying sooner only extends it.
 */
const BLOCK_COOLDOWN_MS = 10 * 60_000;

type BookRoute = "page" | "graphql";
const blockedUntil: Record<BookRoute, number> = { page: 0, graphql: 0 };

/** Test-only: forget any route cool-down. */
export function resetGoodreadsBlocks(): void {
  blockedUntil.page = 0;
  blockedUntil.graphql = 0;
}

/**
 * Goodreads (and its AppSync backend) get a single shared, sequential
 * throttle: min 1s spacing plus 200-500ms jitter, matching Grimmory's own
 * pacing but centralized into one queue instead of ad hoc sleeps.
 */
const MIN_REQUEST_INTERVAL_MS = 1000;

function delay(ms: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, ms);
  return promise;
}

let requestQueue: Promise<void> = Promise.resolve();

function throttle(): Promise<void> {
  const jitter = 200 + Math.random() * 300;
  const next = requestQueue.then(() => delay(MIN_REQUEST_INTERVAL_MS + jitter));
  requestQueue = next;
  return next;
}

/** Error raised for a hard AppSync auth failure (401/403) — the key is likely rotated; never retried. */
export class GoodreadsAuthError extends Error {
  constructor(status: number) {
    super(
      `Goodreads AppSync rejected the request with ${status}; the x-api-key is likely rotated. Set GOODREADS_APPSYNC_KEY to a fresh key.`,
    );
    this.name = "GoodreadsAuthError";
  }
}

/**
 * Error raised when Goodreads' AWS WAF blocks or challenges the request. This
 * is bot filtering, not a bad key: a fresh GOODREADS_APPSYNC_KEY won't help,
 * so it is never retried. AppSync answers with HTTP 202, an
 * `x-amzn-waf-action` header and a `WAFForbiddenException` body.
 */
export class GoodreadsBlockedError extends Error {
  constructor(action: string) {
    super(
      `Goodreads' AWS WAF blocked the request (action: ${action}); this is bot filtering, not a rotated x-api-key.`,
    );
    this.name = "GoodreadsBlockedError";
  }
}

/** Fetches through the shared throttle, retrying once on 429/5xx with backoff. Never retries 401/403 or WAF blocks. */
async function goodreadsFetch(
  input: string,
  init: RequestInit,
  attempt = 0,
): Promise<Response> {
  await throttle();
  const res = await fetch(input, init);
  const wafAction = res.headers.get("x-amzn-waf-action");
  if (wafAction) {
    throw new GoodreadsBlockedError(wafAction);
  }
  if (res.status === 401 || res.status === 403) {
    throw new GoodreadsAuthError(res.status);
  }
  if ((res.status === 429 || res.status >= 500) && attempt < 1) {
    await delay(1000 * 2 ** attempt);
    return goodreadsFetch(input, init, attempt + 1);
  }
  return res;
}

interface GoodreadsAutocompleteAuthor {
  name?: string;
}

interface GoodreadsAutocompleteEntry {
  bookId?: string;
  workId?: string;
  title?: string;
  bookUrl?: string;
  imageUrl?: string;
  numPages?: number;
  avgRating?: string;
  author?: GoodreadsAutocompleteAuthor;
}

/**
 * Upgrades a Goodreads thumbnail (`..._SY75_...jpg`) to the full-res image by
 * stripping the `._SYnn_`/`._SXnn_` size segment. Falls back to the original
 * thumb URL if the pattern isn't found.
 */
function upgradeCoverUrl(thumbUrl: string | undefined): string | null {
  if (!thumbUrl) return null;
  const upgraded = thumbUrl.replace(/\._S[XY]\d+_(?=\.)/, "");
  return upgraded;
}

export async function searchBooks(q: string): Promise<BookSearchResult[]> {
  const url = `${AUTOCOMPLETE_URL}?format=json&q=${encodeURIComponent(q)}`;
  const res = await goodreadsFetch(url, { method: "GET" });
  if (!res.ok) {
    throw new Error(`Goodreads search failed: ${res.status}`);
  }
  const entries = (await res.json()) as GoodreadsAutocompleteEntry[];
  const results: BookSearchResult[] = [];
  for (const entry of entries) {
    if (!entry.bookId) continue;
    const goodreadsId = Number(entry.bookId);
    if (!Number.isFinite(goodreadsId)) continue;
    results.push({
      goodreadsId,
      name: entry.title ?? "",
      authors: entry.author?.name ? [entry.author.name] : [],
      // Goodreads' bookUrl slug carries no publication year; not guessed.
      year: null,
      coverUrl: upgradeCoverUrl(entry.imageUrl),
      pageCount: entry.numPages ?? null,
    });
  }
  return results;
}

const GRAPHQL_QUERY = `
query getBookPageData($legacyBookId: Int!) {
  getBookByLegacyId(legacyId: $legacyBookId) {
    title
    description
    imageUrl
    primaryContributorEdge { node { name } }
    secondaryContributorEdges { node { name } }
    bookSeries { userPosition series { title } }
    bookGenres { genre { name } }
    details {
      numPages
      publicationTime
      publisher
      isbn13
      language { name }
    }
    work {
      stats { averageRating ratingsCount }
    }
  }
}
`;

interface GoodreadsContributorEdge {
  node?: { name?: string };
}

interface GoodreadsBookSeriesEntry {
  userPosition?: string;
  series?: { title?: string };
}

interface GoodreadsGenreEntry {
  genre?: { name?: string };
}

interface GoodreadsBookDetails {
  numPages?: number;
  publicationTime?: number;
  publisher?: string;
  isbn13?: string;
  language?: { name?: string };
}

interface GoodreadsWorkStats {
  averageRating?: number;
  ratingsCount?: number;
}

interface GoodreadsBookByLegacyId {
  title?: string;
  description?: string;
  imageUrl?: string;
  primaryContributorEdge?: GoodreadsContributorEdge;
  secondaryContributorEdges?: GoodreadsContributorEdge[];
  bookSeries?: GoodreadsBookSeriesEntry[];
  bookGenres?: GoodreadsGenreEntry[];
  details?: GoodreadsBookDetails;
  work?: { stats?: GoodreadsWorkStats };
}

interface GoodreadsGraphqlResponse<TData> {
  data?: TData;
  errors?: { message: string; errorType?: string }[];
}

/** Strips HTML tags out of the raw Goodreads description (the only spot Grimmory touches HTML). */
function stripHtml(html: string | undefined): string | null {
  if (!html) return null;
  const text = html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&nbsp;/g, " ")
    .trim();
  return text.length > 0 ? text : null;
}

/** epoch ms (sometimes a float) -> ISO YYYY-MM-DD, UTC. */
function epochMsToIsoDate(epochMs: number | undefined): string | null {
  if (!epochMs) return null;
  const iso = new Date(epochMs).toISOString();
  return iso.slice(0, 10);
}

function extractAuthors(book: GoodreadsBookByLegacyId): string[] {
  const authors: string[] = [];
  const primary = book.primaryContributorEdge?.node?.name;
  if (primary) authors.push(primary);
  for (const edge of book.secondaryContributorEdges ?? []) {
    const name = edge.node?.name;
    if (name) authors.push(name);
  }
  return authors;
}

function extractSeries(book: GoodreadsBookByLegacyId): BookSeries | null {
  const [first] = book.bookSeries ?? [];
  if (!first?.series?.title) return null;
  return {
    name: first.series.title,
    position: first.userPosition ?? null,
  };
}

/** One AppSync GraphQL operation through the shared throttle. */
async function appsync<TData>(
  operationName: string,
  query: string,
  variables: Record<string, unknown>,
): Promise<TData | undefined> {
  const res = await goodreadsFetch(GRAPHQL_URL, {
    method: "POST",
    headers: {
      "x-api-key": process.env.GOODREADS_APPSYNC_KEY ?? DEFAULT_APPSYNC_KEY,
      "Content-Type": "application/json",
      "User-Agent":
        process.env.GOODREADS_USER_AGENT ?? DEFAULT_BROWSER_USER_AGENT,
    },
    body: JSON.stringify({ operationName, variables, query }),
  });
  if (!res.ok) {
    throw new Error(`Goodreads GraphQL fetch failed: ${res.status}`);
  }
  const payload = (await res.json()) as GoodreadsGraphqlResponse<TData>;
  // An unknown or deleted legacy id comes back as a null field plus a
  // RESOURCE_NOT_FOUND error ("Book is invalid"); callers treat null as
  // not found.
  if (payload.errors?.every((e) => e.errorType === "RESOURCE_NOT_FOUND"))
    return payload.data;
  if (payload.errors?.some((e) => e.errorType === "WAFForbiddenException")) {
    throw new GoodreadsBlockedError("block");
  }
  if (payload.errors && payload.errors.length > 0) {
    throw new Error(
      `Goodreads GraphQL error: ${payload.errors.map((e) => e.message).join("; ")}`,
    );
  }
  return payload.data;
}

type ApolloState = Record<string, unknown> & {
  ROOT_QUERY?: Record<string, unknown>;
};

/** Inlines Apollo cache `{ __ref }` pointers. Depth-limited because the
 *  cache is cyclic (a work's best book points back at the book). */
function resolveRefs(value: unknown, state: ApolloState, depth = 0): unknown {
  if (depth > 8 || value === null || typeof value !== "object") return value;
  if (Array.isArray(value))
    return value.map((entry) => resolveRefs(entry, state, depth + 1));
  const ref = (value as { __ref?: unknown }).__ref;
  if (typeof ref === "string")
    return resolveRefs(state[ref] ?? null, state, depth + 1);
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [
      key,
      resolveRefs(entry, state, depth + 1),
    ]),
  );
}

/**
 * The `getBookByLegacyId` result embedded in a public book page's Next.js
 * data, in the same shape AppSync returns (the page renders from that
 * query's Apollo cache). Returns null when the page says the book doesn't
 * exist, and undefined when the page can't be read, including an unknown
 * id: Goodreads renders that as a page without the query, which a layout
 * change would look like too, so GraphQL makes that call instead.
 */
export function parseBookPage(html: string): unknown {
  const match =
    /<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/.exec(
      html,
    );
  if (!match) return undefined;
  let state: ApolloState | undefined;
  try {
    state = (
      JSON.parse(match[1]) as {
        props?: { pageProps?: { apolloState?: ApolloState } };
      }
    ).props?.pageProps?.apolloState;
  } catch {
    return undefined;
  }
  const root = state?.ROOT_QUERY;
  if (!state || !root) return undefined;
  const key = Object.keys(root).find((k) => k.startsWith("getBookByLegacyId("));
  if (!key) return undefined;
  return resolveRefs(root[key], state);
}

async function fetchBookPage(legacyId: number): Promise<unknown> {
  // No browser User-Agent: book pages aren't challenged for the default one.
  const res = await goodreadsFetch(`${BOOK_PAGE_URL}/${legacyId}`, {
    method: "GET",
  });
  if (!res.ok) throw new Error(`Goodreads book page failed: ${res.status}`);
  return parseBookPage(await res.text());
}

/**
 * `getBookByLegacyId` for one book: from the public book page, which the WAF
 * tolerates at our pace, else from AppSync with `query`. A route the WAF
 * challenges is skipped for {@link BLOCK_COOLDOWN_MS}. Null means the book
 * doesn't exist.
 */
async function loadBook<TBook>(
  legacyId: number,
  operationName: string,
  query: string,
): Promise<TBook | null> {
  let blocked: GoodreadsBlockedError | undefined;
  if (Date.now() >= blockedUntil.page) {
    try {
      const book = await fetchBookPage(legacyId);
      if (book !== undefined) return book as TBook | null;
    } catch (error) {
      // Any page failure falls back to GraphQL; only a WAF block pauses it.
      if (error instanceof GoodreadsBlockedError) {
        blockedUntil.page = Date.now() + BLOCK_COOLDOWN_MS;
        blocked = error;
      }
    }
  }
  if (Date.now() < blockedUntil.graphql) {
    throw blocked ?? new GoodreadsBlockedError("cooling down");
  }
  try {
    const data = await appsync<{ getBookByLegacyId?: TBook | null }>(
      operationName,
      query,
      { legacyBookId: legacyId },
    );
    return data?.getBookByLegacyId ?? null;
  } catch (error) {
    if (error instanceof GoodreadsBlockedError)
      blockedUntil.graphql = Date.now() + BLOCK_COOLDOWN_MS;
    throw error;
  }
}

export async function fetchBookByLegacyId(
  legacyId: number,
): Promise<BookDetail | null> {
  const book = await loadBook<GoodreadsBookByLegacyId>(
    legacyId,
    "getBookPageData",
    GRAPHQL_QUERY,
  );
  if (!book) return null;

  const publicationDate = epochMsToIsoDate(book.details?.publicationTime);
  return {
    goodreadsId: legacyId,
    name: book.title ?? "",
    coverUrl: book.imageUrl ?? null,
    authors: extractAuthors(book),
    publicationDate,
    pageCount: book.details?.numPages ?? null,
    description: stripHtml(book.description),
    publisher: book.details?.publisher ?? null,
    isbn13: book.details?.isbn13 ?? null,
    series: extractSeries(book),
    genres: (book.bookGenres ?? [])
      .map((g) => g.genre?.name)
      .filter((name): name is string => Boolean(name)),
    avgRating: book.work?.stats?.averageRating ?? null,
    ratingsCount: book.work?.stats?.ratingsCount ?? null,
    language: book.details?.language?.name ?? null,
  };
}

const BEST_EDITION_QUERY = `
query getBestEdition($legacyBookId: Int!) {
  getBookByLegacyId(legacyId: $legacyBookId) {
    work { bestBook { legacyId } }
  }
}
`;

/**
 * Goodreads legacy ids name one edition. Tsundo keys books by the edition
 * Goodreads search ranks first, which is the work's "best book", so an
 * edition id from elsewhere (e.g. one matching an ebook's ISBN) is mapped to
 * that edition. Returns the input id when Goodreads names no best edition,
 * and null when the id is unknown.
 */
export async function fetchBestEditionId(
  legacyId: number,
): Promise<number | null> {
  const book = await loadBook<{
    work?: { bestBook?: { legacyId?: number } | null } | null;
  }>(legacyId, "getBestEdition", BEST_EDITION_QUERY);
  if (!book) return null;
  const best = book.work?.bestBook?.legacyId;
  return typeof best === "number" && Number.isSafeInteger(best) && best > 0
    ? best
    : legacyId;
}
