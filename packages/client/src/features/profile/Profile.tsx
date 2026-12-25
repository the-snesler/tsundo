import {
  PROFILE_ENTRY_LIMIT,
  type PublicLogbookEntry,
  type PublicProfileResponse,
} from "@tsundo/shared";
import { Fragment, useEffect, useState, type ReactNode } from "react";
import { useLocation } from "react-router";
import { authFetch } from "../../auth";
import { GameCover } from "../games/GameCover";
import {
  EntryRow,
  GAME_COVER_SCALE,
  MEDIA_COVER_WIDTH,
  MonthHeading,
} from "../logbook/EntryRow";
import { MediaCover } from "../media/MediaCover";
import { entryHref } from "./profileLinks";

type ProfileState =
  | { status: "loading" | "not-found" | "error" }
  | { status: "limited"; retryAfter: string | null }
  | { status: "loaded"; profile: PublicProfileResponse };

export default function Profile() {
  // The path's own segment goes to the server as it is. Route params come back
  // decoded, and a name with "%2F" in it would not survive that.
  const segment = useLocation().pathname.split("/")[2] ?? "";
  // Another user's profile starts afresh, never showing this one's.
  return <ProfilePage key={segment} segment={segment} />;
}

function ProfilePage({ segment }: { segment: string }) {
  const [state, setState] = useState<ProfileState>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    async function load(): Promise<ProfileState> {
      const { timeZone } = Intl.DateTimeFormat().resolvedOptions();
      const path = `/api/public/profile/${segment}`;
      let res = await authFetch(`${path}?tz=${encodeURIComponent(timeZone)}`);
      // A zone the server does not know: days in UTC are better than nothing.
      if (res.status === 400) res = await authFetch(path);
      if (res.status === 404) return { status: "not-found" };
      if (res.status === 429)
        return {
          status: "limited",
          retryAfter: res.headers.get("Retry-After"),
        };
      if (!res.ok) throw new Error(`profile failed: ${res.status}`);
      const profile = (await res.json()) as PublicProfileResponse;
      return { status: "loaded", profile };
    }
    setState({ status: "loading" });
    void load()
      .catch((): ProfileState => ({ status: "error" }))
      .then((next) => {
        if (active) setState(next);
      });
    return () => {
      active = false;
    };
  }, [segment, attempt]);

  if (state.status === "loading")
    return (
      <div className="flex items-center justify-center text-muted">
        Loading…
      </div>
    );
  if (state.status === "not-found")
    return (
      <Notice title="Profile not found">
        Nobody here has that username, or their profile is not public.
      </Notice>
    );
  if (state.status !== "loaded")
    return (
      <Notice
        title={
          state.status === "limited"
            ? "Too many requests"
            : "Could not load this profile"
        }
        onRetry={() => setAttempt((n) => n + 1)}
      >
        {state.status === "limited"
          ? `Try again ${state.retryAfter ? `in ${state.retryAfter} seconds` : "shortly"}.`
          : "Check your connection and try again."}
      </Notice>
    );

  const { username, entries } = state.profile;
  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-5 py-8 md:px-8">
      <header>
        <h1 className="font-display text-3xl font-semibold tracking-tight break-words text-ink">
          {username}
        </h1>
        <p className="mt-1 text-sm text-muted">Logbook</p>
      </header>
      {entries.length === 0 ? (
        <p className="py-16 text-center font-display text-xl text-ink">
          Nothing logged yet
        </p>
      ) : (
        // Not windowed like the Logbook: the server caps the entries.
        <div>
          {entries.map((entry, index) => {
            const month = entry.date.slice(0, 7);
            const previous = entries[index - 1]?.date.slice(0, 7);
            return (
              <Fragment key={entry.id}>
                {month !== previous && (
                  <MonthHeading month={month} first={index === 0} />
                )}
                <EntryRow
                  date={entry.date}
                  moment={entry.at ?? entry.date}
                  name={entry.title}
                  mediaType={entry.mediaType}
                  rating={entry.rating}
                  episodes={entry.episodes}
                  cover={<EntryCover entry={entry} />}
                  href={entryHref(entry)}
                />
              </Fragment>
            );
          })}
          {entries.length >= PROFILE_ENTRY_LIMIT && (
            <p className="pt-6 text-center text-xs text-faint">
              Only the latest {PROFILE_ENTRY_LIMIT} entries are shown.
            </p>
          )}
        </div>
      )}
    </div>
  );
}

/** Which platform or store a game is owned on is private, so its case is the
 *  plain one. */
function EntryCover({ entry }: { entry: PublicLogbookEntry }) {
  return entry.mediaType === "game" ? (
    <GameCover
      coverUrl={entry.coverUrl}
      caseKey={null}
      name={entry.title}
      scale={GAME_COVER_SCALE}
    />
  ) : (
    <MediaCover
      coverUrl={entry.coverUrl}
      name={entry.title}
      width={MEDIA_COVER_WIDTH}
      mediaType={entry.mediaType}
    />
  );
}

function Notice({
  title,
  children,
  onRetry,
}: {
  title: string;
  children: ReactNode;
  onRetry?: () => void;
}) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 px-5 py-16 text-center">
      <h1 className="font-display text-xl text-ink">{title}</h1>
      <p className="text-sm text-muted">{children}</p>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="mt-2 rounded border border-divider bg-well px-3 py-2 text-sm font-medium text-ink hover:border-muted"
        >
          Try again
        </button>
      )}
    </div>
  );
}
