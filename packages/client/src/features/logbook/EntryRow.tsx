import { isInstant, type MediaType } from "@tsundo/shared";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { StaticStars } from "../../components/StaticStars";
import { TruncatedText } from "../../components/Tooltip";

/** What a logbook looks like, shared by the user's own Logbook and public
 *  profiles, which get their entries from different places. */

export const MEDIA_LABEL: Record<MediaType, string> = {
  game: "Game",
  movie: "Movie",
  tv: "TV",
  book: "Book",
};

/** px width of the cover slot on completion rows; game cases vary in width
 *  by platform, so covers are centred in a fixed slot to keep names aligned. */
const COVER_SLOT_WIDTH = 50;
/** px width of a movie/TV/book cover on completion rows. */
export const MEDIA_COVER_WIDTH = 44;
/** px per mm of case height for game covers — sized so the widest case
 *  (DS/3DS) fits the slot and tall cases stay close to a poster's height. */
export const GAME_COVER_SCALE = 0.32;

// `toLocaleDateString` builds a fresh Intl formatter on every call, which
// dominated row rendering for large logbooks; format with shared ones.
const MONTH_FORMAT = new Intl.DateTimeFormat(undefined, {
  year: "numeric",
  month: "long",
});
const ENTRY_DATE_FORMAT = new Intl.DateTimeFormat(undefined, {
  year: "numeric",
  month: "short",
  day: "numeric",
});
const ENTRY_TIME_FORMAT = new Intl.DateTimeFormat(undefined, {
  hour: "numeric",
  minute: "2-digit",
});

function entryDateLabel(date: string): string {
  return ENTRY_DATE_FORMAT.format(new Date(`${date}T00:00:00`));
}

/** The day, plus the time when the moment has one. */
function entryMomentLabel(date: string, moment: string): string {
  const day = entryDateLabel(date);
  return isInstant(moment)
    ? `${day} · ${ENTRY_TIME_FORMAT.format(new Date(moment))}`
    : day;
}

export function MonthHeading({
  month,
  first,
}: {
  /** `YYYY-MM` */
  month: string;
  first: boolean;
}) {
  return (
    <h2
      className={`px-2 pb-1 font-display text-lg font-medium text-ink ${
        first ? "" : "pt-6"
      }`}
    >
      {MONTH_FORMAT.format(new Date(`${month}-01T00:00:00`))}
    </h2>
  );
}

export function EntryRow({
  date,
  moment,
  name,
  mediaType,
  rating,
  episodes,
  cover,
  href,
}: {
  /** The viewer's local day. */
  date: string;
  moment: string;
  name: string;
  mediaType: MediaType;
  rating: number | null;
  /** Set for a day's episodes of a show, which get a compact row. */
  episodes?: string;
  cover: ReactNode;
  /** The title's detail page, or null when it has none yet. */
  href: string | null;
}) {
  const rowClass =
    "flex items-center gap-3 rounded px-2 py-1.5 hover:bg-well/60";
  const row =
    episodes === undefined ? (
      <>
        <div
          className="flex shrink-0 justify-center"
          style={{ width: COVER_SLOT_WIDTH }}
        >
          {cover}
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-xs text-faint">{entryMomentLabel(date, moment)}</p>
          <TruncatedText as="p" className="text-sm font-medium text-ink">
            {name}
          </TruncatedText>
          <p className="text-xs text-muted">{MEDIA_LABEL[mediaType]}</p>
        </div>
        {rating != null && (
          <div className="shrink-0">
            <StaticStars value={rating} />
          </div>
        )}
      </>
    ) : (
      <p className="min-w-0 flex flex-1 gap-3 items-baseline">
        <span className="text-xs text-faint">{entryDateLabel(date)}</span>
        <TruncatedText className="text-sm text-ink">{name}</TruncatedText>
        <span className="shrink-0 text-xs text-faint tabular-nums">
          {episodes}
        </span>
      </p>
    );
  return href ? (
    <Link to={href} className={rowClass}>
      {row}
    </Link>
  ) : (
    <div className={`${rowClass} cursor-default opacity-60`}>{row}</div>
  );
}
