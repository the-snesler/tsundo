import type {
  CastMember,
  MediaVideo,
  MovieDetail,
  PersonCredit,
  PersonDetail,
  MovieMetadata,
  MovieSearchResult,
  TvDetail,
  TvAiring,
  TvLastAiring,
  TvMetadata,
  TvSearchResult,
  TvSeason,
  WatchAvailability,
} from "@tsundo/shared";
import { groupWatchOffers, type WatchEntry } from "../watch/offers.js";

const TMDB_BASE_URL = "https://api.themoviedb.org/3";

/** TMDB's unofficial ceiling is ~40-50 req/s; self-throttle well under it. */
const MIN_REQUEST_INTERVAL_MS = 100;
let requestQueue: Promise<void> = Promise.resolve();

function delay(ms: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, ms);
  return promise;
}

function throttle(): Promise<void> {
  const next = requestQueue.then(() => delay(MIN_REQUEST_INTERVAL_MS));
  requestQueue = next;
  return next;
}

/** Requests TMDB with a Retry-After-aware 429 retry-once. */
async function tmdbFetch(
  path: string,
  params?: Record<string, string>,
  retried = false,
): Promise<Response> {
  await throttle();
  const url = new URL(`${TMDB_BASE_URL}${path}`);
  for (const [key, value] of Object.entries(params ?? {})) {
    url.searchParams.set(key, value);
  }
  const res = await fetch(url, {
    headers: {
      Authorization: `Bearer ${process.env.TMDB_TOKEN ?? ""}`,
      accept: "application/json",
    },
  });
  if (res.status === 429 && !retried) {
    const retryAfter = Number(res.headers.get("retry-after"));
    const waitMs =
      Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 1000;
    await delay(waitMs);
    return tmdbFetch(path, params, true);
  }
  return res;
}

async function tmdbGet<T>(
  path: string,
  params?: Record<string, string>,
): Promise<T> {
  const res = await tmdbFetch(path, params);
  if (!res.ok) {
    throw new Error(
      `TMDB request failed: ${path} -> ${res.status} ${res.statusText}`,
    );
  }
  return (await res.json()) as T;
}

interface TmdbGenre {
  name: string;
}

interface TmdbSearchMovie {
  id: number;
  title: string;
  release_date: string;
  poster_path: string | null;
}

interface TmdbSearchTv {
  id: number;
  name: string;
  first_air_date: string;
  poster_path: string | null;
}

interface TmdbSearchResponse<T> {
  results: T[];
}

interface TmdbCrewMember {
  name: string;
  job: string;
}

interface TmdbCastMember {
  id: number;
  name: string;
  character: string;
  profile_path: string | null;
}

interface TmdbCredits {
  cast: TmdbCastMember[];
  crew: TmdbCrewMember[];
}

interface TmdbReleaseDateEntry {
  certification: string;
  type: number;
}

interface TmdbReleaseDatesResult {
  iso_3166_1: string;
  release_dates: TmdbReleaseDateEntry[];
}

interface TmdbReleaseDates {
  results: TmdbReleaseDatesResult[];
}

interface TmdbVideo {
  key: string;
  name: string;
  site: string;
}

interface TmdbVideos {
  results: TmdbVideo[];
}

interface TmdbExternalIds {
  imdb_id: string | null;
}

interface TmdbMovie {
  id: number;
  title: string;
  poster_path: string | null;
  backdrop_path: string | null;
  genres: TmdbGenre[];
  release_date: string;
  runtime: number | null;
  overview: string | null;
  tagline: string | null;
  vote_average: number | null;
  vote_count: number | null;
  imdb_id: string | null;
  credits?: TmdbCredits;
  videos?: TmdbVideos;
  release_dates?: TmdbReleaseDates;
  external_ids?: TmdbExternalIds;
}

interface TmdbSeasonSummary {
  season_number: number;
  /** Listed episodes, including announced-but-unaired ones. */
  episode_count?: number;
  air_date?: string | null;
}

interface TmdbNamed {
  name: string;
}

interface TmdbAggregateRole {
  character: string;
}

interface TmdbAggregateCastMember {
  id: number;
  name: string;
  profile_path: string | null;
  roles: TmdbAggregateRole[];
}

interface TmdbAggregateCredits {
  cast: TmdbAggregateCastMember[];
}

interface TmdbTv {
  id: number;
  name: string;
  poster_path: string | null;
  backdrop_path: string | null;
  genres: TmdbGenre[];
  first_air_date: string;
  last_air_date: string | null;
  status: string | null;
  number_of_seasons: number;
  number_of_episodes: number;
  networks: TmdbNamed[];
  created_by: TmdbNamed[];
  overview: string | null;
  tagline: string | null;
  vote_average: number | null;
  vote_count: number | null;
  in_production: boolean;
  next_episode_to_air?: TmdbEpisode | null;
  last_episode_to_air?: TmdbEpisode | null;
  seasons: TmdbSeasonSummary[];
  aggregate_credits?: TmdbAggregateCredits;
  videos?: TmdbVideos;
  external_ids?: TmdbExternalIds;
}

interface TmdbContentRatingEntry {
  iso_3166_1: string;
  rating: string;
}

interface TmdbContentRatings {
  results: TmdbContentRatingEntry[];
}

interface TmdbEpisode {
  season_number: number;
  episode_number: number;
  name: string;
  air_date: string | null;
  runtime: number | null;
  still_path: string | null;
  /** "standard" | "mid_season" | "finale"; absent on older payloads. */
  episode_type?: string | null;
}

interface TmdbSeason {
  season_number: number;
  name: string;
  air_date: string | null;
  poster_path: string | null;
  episodes: TmdbEpisode[];
}

/** TMDB uses "" (not null) for an unknown release/air date; guard both. */
function yearFromDate(date: string | null | undefined): number | null {
  if (!date) return null;
  const year = Number(date.slice(0, 4));
  return Number.isFinite(year) && year > 0 ? year : null;
}

/** TMDB release/air dates as ISO days; "" and malformed values become null. */
function isoDateOrNull(date: string | null | undefined): string | null {
  return date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null;
}

function extractDirector(crew: TmdbCrewMember[] | undefined): string | null {
  return crew?.find((member) => member.job === "Director")?.name ?? null;
}

function extractVideos(videos: TmdbVideos | undefined): MediaVideo[] {
  return (videos?.results ?? [])
    .filter((video) => video.site === "YouTube")
    .map((video) => ({ videoId: video.key, name: video.name || null }));
}

function extractMovieCertification(
  releaseDates: TmdbReleaseDates | undefined,
): string | null {
  const us = releaseDates?.results.find((result) => result.iso_3166_1 === "US");
  if (!us) return null;
  const rated = us.release_dates.filter(
    (entry) => entry.certification.trim().length > 0,
  );
  if (rated.length === 0) return null;
  const theatrical = rated.find((entry) => entry.type === 3);
  return (theatrical ?? rated[0]).certification;
}

function extractCast(cast: TmdbCastMember[] | undefined): CastMember[] {
  return (cast ?? []).slice(0, 20).map((member) => ({
    id: member.id ?? null,
    name: member.name,
    character: member.character || null,
    profilePath: member.profile_path,
  }));
}

function extractAggregateCast(
  cast: TmdbAggregateCastMember[] | undefined,
): CastMember[] {
  return (cast ?? []).slice(0, 20).map((member) => ({
    id: member.id ?? null,
    name: member.name,
    character: member.roles[0]?.character || null,
    profilePath: member.profile_path,
  }));
}

function extractTvCertification(ratings: TmdbContentRatings): string | null {
  return (
    ratings.results.find((result) => result.iso_3166_1 === "US")?.rating || null
  );
}

function movieToMetadata(movie: TmdbMovie): MovieMetadata {
  return {
    tmdbId: movie.id,
    name: movie.title,
    posterPath: movie.poster_path,
    genres: (movie.genres ?? []).map((genre) => genre.name),
    releaseDate: isoDateOrNull(movie.release_date),
    director: extractDirector(movie.credits?.crew),
    runtime: movie.runtime && movie.runtime > 0 ? movie.runtime : null,
    summary: movie.overview || null,
  };
}

function tvToMetadata(tv: TmdbTv): TvMetadata {
  return {
    tmdbId: tv.id,
    name: tv.name,
    posterPath: tv.poster_path,
    genres: (tv.genres ?? []).map((genre) => genre.name),
    firstAirYear: yearFromDate(tv.first_air_date),
    firstAirDate: isoDateOrNull(tv.first_air_date),
    status: tv.status ?? null,
    numberOfSeasons: tv.number_of_seasons ?? 0,
    numberOfEpisodes: tv.number_of_episodes ?? 0,
    networks: (tv.networks ?? []).map((network) => network.name),
    createdBy: (tv.created_by ?? []).map((creator) => creator.name),
    summary: tv.overview || null,
    nextEpisodeToAir: tvNextAiring(tv.next_episode_to_air),
    lastEpisodeToAir: tvLastAiring(tv.last_episode_to_air),
    airedEpisodes: tvAiredEpisodes(tv),
  };
}

function tvLastAiring(
  episode: TmdbEpisode | null | undefined,
): TvLastAiring | null {
  const airing = tvNextAiring(episode);
  return airing
    ? { ...airing, episodeType: episode?.episode_type || null }
    : null;
}

/**
 * Regular episodes aired through TMDB's last aired one: every earlier
 * season in full, plus that season up to its episode. Seasons air in order,
 * so this needs no per-season fetch. When the last airing was a special,
 * count the regular seasons that had premiered by then.
 */
function tvAiredEpisodes(tv: TmdbTv): number | null {
  const last = tv.last_episode_to_air;
  if (!last?.air_date) return null;
  const regular = (tv.seasons ?? []).filter((s) => s.season_number > 0);
  if (last.season_number > 0)
    return (
      regular
        .filter((s) => s.season_number < last.season_number)
        .reduce((sum, s) => sum + (s.episode_count ?? 0), 0) +
      last.episode_number
    );
  return regular
    .filter((s) => s.air_date && s.air_date <= last.air_date!)
    .reduce((sum, s) => sum + (s.episode_count ?? 0), 0);
}

/** TMDB's next scheduled episode, or null when there is none or it has no
 *  date yet (TMDB emits "" for unknown dates). */
function tvNextAiring(
  episode: TmdbEpisode | null | undefined,
): TvAiring | null {
  if (!episode?.air_date) return null;
  return {
    seasonNumber: episode.season_number,
    episodeNumber: episode.episode_number,
    name: episode.name,
    airDate: episode.air_date,
    stillPath: episode.still_path,
  };
}

export async function searchMovies(q: string): Promise<MovieSearchResult[]> {
  const data = await tmdbGet<TmdbSearchResponse<TmdbSearchMovie>>(
    "/search/movie",
    {
      query: q,
      include_adult: "false",
    },
  );
  return data.results.slice(0, 20).map((movie) => ({
    tmdbId: movie.id,
    name: movie.title,
    year: yearFromDate(movie.release_date),
    posterPath: movie.poster_path,
  }));
}

export async function searchTv(q: string): Promise<TvSearchResult[]> {
  const data = await tmdbGet<TmdbSearchResponse<TmdbSearchTv>>("/search/tv", {
    query: q,
    include_adult: "false",
  });
  return data.results.slice(0, 20).map((tv) => ({
    tmdbId: tv.id,
    name: tv.name,
    year: yearFromDate(tv.first_air_date),
    posterPath: tv.poster_path,
  }));
}

export async function fetchMovieCard(id: number): Promise<MovieMetadata> {
  const movie = await tmdbGet<TmdbMovie>(`/movie/${id}`, {
    append_to_response: "credits",
  });
  return movieToMetadata(movie);
}

export async function fetchMovieDetail(id: number): Promise<MovieDetail> {
  const movie = await tmdbGet<TmdbMovie>(`/movie/${id}`, {
    append_to_response: "credits,videos,release_dates,external_ids",
  });
  return {
    ...movieToMetadata(movie),
    backdropPath: movie.backdrop_path,
    tagline: movie.tagline || null,
    certification: extractMovieCertification(movie.release_dates),
    voteAverage: movie.vote_average ?? null,
    voteCount: movie.vote_count ?? 0,
    videos: extractVideos(movie.videos),
    cast: extractCast(movie.credits?.cast),
    imdbId: movie.imdb_id ?? movie.external_ids?.imdb_id ?? null,
  };
}

export async function fetchTvCard(id: number): Promise<TvMetadata> {
  const tv = await tmdbGet<TmdbTv>(`/tv/${id}`);
  return tvToMetadata(tv);
}

async function fetchTvSeason(
  showId: number,
  seasonNumber: number,
): Promise<TvSeason> {
  const season = await tmdbGet<TmdbSeason>(
    `/tv/${showId}/season/${seasonNumber}`,
  );
  return {
    seasonNumber: season.season_number,
    name: season.name,
    airDate: season.air_date ?? null,
    posterPath: season.poster_path,
    episodes: (season.episodes ?? []).map((episode) => ({
      seasonNumber: episode.season_number,
      episodeNumber: episode.episode_number,
      name: episode.name,
      airDate: episode.air_date ?? null,
      runtime: episode.runtime ?? null,
      stillPath: episode.still_path,
    })),
  };
}

export async function fetchTvDetail(id: number): Promise<TvDetail> {
  const [tv, contentRatings] = await Promise.all([
    tmdbGet<TmdbTv>(`/tv/${id}`, {
      append_to_response: "aggregate_credits,videos,external_ids",
    }),
    tmdbGet<TmdbContentRatings>(`/tv/${id}/content_ratings`),
  ]);
  const seasons = await Promise.all(
    (tv.seasons ?? []).map((season) => fetchTvSeason(id, season.season_number)),
  );
  seasons.sort((a, b) => a.seasonNumber - b.seasonNumber);
  return {
    ...tvToMetadata(tv),
    backdropPath: tv.backdrop_path,
    tagline: tv.tagline || null,
    certification: extractTvCertification(contentRatings),
    voteAverage: tv.vote_average ?? null,
    voteCount: tv.vote_count ?? 0,
    videos: extractVideos(tv.videos),
    cast: extractAggregateCast(tv.aggregate_credits?.cast),
    seasons,
    lastAirDate: tv.last_air_date ?? null,
    inProduction: tv.in_production ?? false,
    imdbId: tv.external_ids?.imdb_id ?? null,
  };
}

export interface TmdbPersonCastCredit {
  id: number;
  media_type: string;
  /** movies */
  title?: string;
  release_date?: string;
  /** tv */
  name?: string;
  first_air_date?: string;
  episode_count?: number;
  character?: string | null;
  poster_path: string | null;
  vote_count?: number;
  genre_ids?: number[];
}

interface TmdbPerson {
  id: number;
  name: string;
  profile_path: string | null;
  biography: string | null;
  birthday: string | null;
  deathday: string | null;
  place_of_birth: string | null;
  known_for_department: string | null;
  imdb_id: string | null;
  combined_credits?: { cast: TmdbPersonCastCredit[] };
}

/** TMDB TV genres that are appearances rather than roles. */
const NON_ROLE_TV_GENRES = new Set([10763 /* News */, 10767 /* Talk */]);
const SELF_CHARACTER = /^(self|himself|herself|themselves)\b/i;

/**
 * Acting credits for a person page: movies and shows only, minus talk/news
 * spots and "Self" appearances, one entry per title (TMDB lists a credit per
 * role), newest first with undated titles leading.
 */
export function personCredits(
  cast: readonly TmdbPersonCastCredit[],
): PersonCredit[] {
  const byTitle = new Map<string, PersonCredit>();
  for (const credit of cast) {
    if (credit.media_type !== "movie" && credit.media_type !== "tv") continue;
    if (
      credit.media_type === "tv" &&
      credit.genre_ids?.some((genre) => NON_ROLE_TV_GENRES.has(genre))
    )
      continue;
    const character = credit.character?.trim() || null;
    if (character && SELF_CHARACTER.test(character)) continue;
    const key = `${credit.media_type}:${credit.id}`;
    const existing = byTitle.get(key);
    if (existing) {
      if (character && !existing.character?.split(" / ").includes(character))
        existing.character = existing.character
          ? `${existing.character} / ${character}`
          : character;
      if (credit.episode_count != null)
        existing.episodeCount = Math.max(
          existing.episodeCount ?? 0,
          credit.episode_count,
        );
      continue;
    }
    byTitle.set(key, {
      mediaType: credit.media_type,
      tmdbId: credit.id,
      name: (credit.media_type === "movie" ? credit.title : credit.name) ?? "",
      character,
      date: isoDateOrNull(
        credit.media_type === "movie"
          ? credit.release_date
          : credit.first_air_date,
      ),
      posterPath: credit.poster_path,
      episodeCount:
        credit.media_type === "tv" ? (credit.episode_count ?? null) : null,
      voteCount: credit.vote_count ?? 0,
    });
  }
  return [...byTitle.values()]
    .filter((credit) => credit.name)
    .sort((a, b) => {
      if (a.date === b.date) return b.voteCount - a.voteCount;
      if (a.date === null) return -1;
      if (b.date === null) return 1;
      return b.date.localeCompare(a.date);
    });
}

/** A person with their acting credits; null when TMDB has no such id. */
export async function fetchPersonDetail(
  id: number,
): Promise<PersonDetail | null> {
  const res = await tmdbFetch(`/person/${id}`, {
    append_to_response: "combined_credits",
  });
  if (res.status === 404) return null;
  if (!res.ok) {
    throw new Error(
      `TMDB request failed: /person/${id} -> ${res.status} ${res.statusText}`,
    );
  }
  const person = (await res.json()) as TmdbPerson;
  return {
    tmdbId: person.id,
    name: person.name,
    profilePath: person.profile_path,
    biography: person.biography?.trim() || null,
    birthday: isoDateOrNull(person.birthday),
    deathday: isoDateOrNull(person.deathday),
    placeOfBirth: person.place_of_birth || null,
    knownForDepartment: person.known_for_department || null,
    imdbId: person.imdb_id || null,
    credits: personCredits(person.combined_credits?.cast ?? []),
  };
}

interface TmdbWatchProvider {
  provider_id: number;
  provider_name: string;
  logo_path: string | null;
  display_priority?: number;
}

/** One region of TMDB's `watch/providers` (JustWatch data, licensed). */
export interface TmdbWatchRegion {
  link?: string;
  flatrate?: TmdbWatchProvider[];
  free?: TmdbWatchProvider[];
  ads?: TmdbWatchProvider[];
  rent?: TmdbWatchProvider[];
  buy?: TmdbWatchProvider[];
}

const TMDB_WATCH_KINDS = [
  ["flatrate", "stream"],
  ["free", "free"],
  ["ads", "ads"],
  ["rent", "rent"],
  ["buy", "buy"],
] as const;

/** TMDB's providers for one region. No prices or per-provider links: every
 *  provider points at `link`, TMDB's watch page for the title. */
export function tmdbWatchAvailability(
  entry: TmdbWatchRegion | undefined,
  region: string,
): WatchAvailability {
  const entries: WatchEntry[] = [];
  for (const [field, kind] of TMDB_WATCH_KINDS) {
    const providers = [...(entry?.[field] ?? [])].sort(
      (a, b) => (a.display_priority ?? 0) - (b.display_priority ?? 0),
    );
    for (const provider of providers) {
      entries.push({
        providerId: provider.provider_id,
        name: provider.provider_name,
        logoUrl: provider.logo_path
          ? `https://image.tmdb.org/t/p/w154${provider.logo_path}`
          : null,
        url: null,
        kind,
        price: null,
        currency: null,
      });
    }
  }
  return {
    region,
    source: "tmdb",
    link: entry?.link ?? null,
    providers: groupWatchOffers(entries),
  };
}

/**
 * A movie's or show's title plus its TMDB watch providers in `region`, in
 * one request. Null when TMDB has no such id.
 */
export async function fetchTmdbWatch(
  mediaType: "movie" | "tv",
  id: number,
  region: string,
): Promise<{ name: string; availability: WatchAvailability } | null> {
  const path = `/${mediaType}/${id}`;
  const res = await tmdbFetch(path, { append_to_response: "watch/providers" });
  if (res.status === 404) return null;
  if (!res.ok) {
    throw new Error(
      `TMDB request failed: ${path} -> ${res.status} ${res.statusText}`,
    );
  }
  const body = (await res.json()) as {
    title?: string;
    name?: string;
    "watch/providers"?: { results?: Record<string, TmdbWatchRegion> };
  };
  return {
    name: body.title ?? body.name ?? "",
    availability: tmdbWatchAvailability(
      body["watch/providers"]?.results?.[region],
      region,
    ),
  };
}
