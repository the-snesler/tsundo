import type { LibraryItem, TvRuntimes } from "@tsundo/shared";
import { STATUS_META_GROUP } from "@tsundo/shared";
import { MotionConfig } from "motion/react";
import type { RxDocument } from "rxdb";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Link,
  Navigate,
  useNavigate,
  useOutletContext,
  useParams,
  useSearchParams,
} from "react-router";
import IconChevronLeft from "~icons/tabler/chevron-left";
import IconChevronRight from "~icons/tabler/chevron-right";
import IconX from "~icons/tabler/x";
import type { AppOutletContext } from "../../App";
import { authFetch } from "../../auth";
import { refreshCardCaches } from "../../db/refreshCards";
import { useLibraryData } from "../media/useLibraryData";
import { useToday } from "../media/useToday";
import { buildTsundone } from "./buildTsundone";
import { editionYears, latestEdition } from "./edition";
import { MonthsSlide, OpeningSlide } from "./FinishSlides";
import { OddSlide, TopSlide } from "./CoverSlides";
import { HoursSlide } from "./HoursSlide";
import { PersonaSlide } from "./PersonaSlide";
import { RateFirst } from "./RateFirst";
import { ShareSlide } from "./ShareSlide";
import { SpentSlide } from "./SpentSlide";
import { TsundontSlide } from "./TsundontSlide";

type LibraryDoc = RxDocument<LibraryItem>;

/** Tapping the left third of the screen goes back; the rest goes on. */
const BACK_ZONE = 1 / 3;

/** The year in review: a full-screen story, one slide at a time. App drops
 *  its sidebar for this route. The slide lives in the URL, so coming back
 *  from a title returns to it. */
export default function Tsundone() {
  const { db, authenticated } = useOutletContext<AppOutletContext>();
  const { items, cards } = useLibraryData(db);
  const today = useToday();
  const params = useParams();
  const year = /^\d{4}$/.test(params.year ?? "") ? Number(params.year) : null;
  const latest = useMemo(() => latestEdition(items, today), [items, today]);

  if (year !== null)
    return (
      <Edition
        key={year}
        db={db}
        authenticated={authenticated}
        items={items}
        cards={cards}
        year={year}
        today={today}
      />
    );
  if (latest !== null) return <Navigate to={`/tsundone/${latest}`} replace />;
  return <Empty year={null} />;
}

function Edition({
  db,
  authenticated,
  items,
  cards,
  year,
  today,
}: {
  db: AppOutletContext["db"];
  authenticated: boolean;
  items: LibraryDoc[];
  cards: ReturnType<typeof useLibraryData>["cards"];
  year: number;
  today: string;
}) {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const runtimes = useTvRuntimes(items, year, authenticated);
  const slides = useMemo(
    () => buildTsundone(items, cards, year, today, runtimes),
    [items, cards, year, today, runtimes],
  );
  const otherYears = useMemo(
    () => editionYears(items).filter((other) => other !== year),
    [items, year],
  );

  // Warm what the slides show: finishes (Home only warms unfinished titles)
  // and the planned pile, whose cards say what isn't out yet.
  const shown = useMemo(
    () =>
      items.filter(
        (item) =>
          item.completions.length > 0 ||
          STATUS_META_GROUP[item.status] === "planned",
      ),
    [items],
  );
  const shownKey = shown
    .map((item) => item.id)
    .sort()
    .join(",");
  useEffect(() => {
    void refreshCardCaches(db, shown);
    // shownKey is the stable dependency; shown only matters via its ids.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [db, shownKey]);

  const wanted = searchParams.get("slide");
  const rating = wanted === "rate";
  const index = Math.max(
    0,
    slides.findIndex((slide) => slide.kind === wanted),
  );
  const goTo = useCallback(
    (next: number) => {
      const slide = slides[next];
      if (slide)
        setSearchParams(
          { slide: slide.kind },
          { replace: true, preventScrollReset: true },
        );
    },
    [slides, setSearchParams],
  );

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // Rating has its own controls, and steps over nothing.
      if (rating) return;
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.key === "ArrowRight") goTo(index + 1);
      else if (event.key === "ArrowLeft") goTo(index - 1);
      else if (event.key === "Escape") void navigate("/");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [goTo, index, navigate, rating]);

  // The pile only drops in once; stepping back to it finds it standing.
  const opened = useRef(false);
  useEffect(() => {
    if (index > 0) opened.current = true;
  }, [index]);

  const slide = slides[index];
  if (!slide) return <Empty year={year} />;

  if (rating && slides[0].kind === "opening") {
    const from = searchParams.get("from");
    return (
      <RateFirst
        unrated={slides[0].unrated}
        cards={cards}
        onDone={() =>
          setSearchParams(from ? { slide: from } : {}, { replace: true })
        }
      />
    );
  }

  function onTap(event: React.MouseEvent<HTMLElement>) {
    if ((event.target as Element).closest("a, button, label, input, img"))
      return;
    const { left, width } = event.currentTarget.getBoundingClientRect();
    goTo(event.clientX - left < width * BACK_ZONE ? index - 1 : index + 1);
  }

  return (
    <MotionConfig reducedMotion="user">
      <div
        className="tsundone flex h-dvh flex-col overflow-hidden bg-bg select-none"
        data-slide={slide.kind}
        onClick={onTap}
      >
        <header className="mx-auto flex w-full max-w-5xl items-center gap-3 px-5 pt-4 md:px-8">
          <div className="flex flex-1 gap-1.5" aria-hidden>
            {slides.map((other, i) => (
              <span
                key={other.kind}
                className={`h-1 flex-1 rounded-full transition-colors duration-300 ${
                  i <= index ? "bg-accent" : "bg-divider"
                }`}
              />
            ))}
          </div>
          <Link
            to="/"
            aria-label="Close"
            className="-mr-2 rounded p-2 text-muted hover:text-ink"
          >
            <IconX className="size-5" />
          </Link>
        </header>
        <main
          aria-live="polite"
          className="mx-auto flex min-h-0 w-full max-w-5xl flex-1 flex-col px-5 pt-4 md:px-8 md:pt-8"
        >
          {slide.kind === "opening" && (
            <OpeningSlide
              slide={slide}
              cards={cards}
              year={year}
              otherYears={otherYears}
              drop={!opened.current}
            />
          )}
          {slide.kind === "months" && <MonthsSlide slide={slide} />}
          {slide.kind === "hours" && <HoursSlide clock={slide.clock} />}
          {slide.kind === "spent" && (
            <SpentSlide spent={slide.spent} cards={cards} />
          )}
          {slide.kind === "persona" && (
            <PersonaSlide persona={slide.persona} year={year} />
          )}
          {slide.kind === "odd" && (
            <OddSlide slide={slide} cards={cards} year={year} />
          )}
          {slide.kind === "top" && <TopSlide slide={slide} cards={cards} />}
          {slide.kind === "tsundont" && (
            <TsundontSlide slide={slide} cards={cards} />
          )}
          {slide.kind === "share" && (
            <ShareSlide slide={slide} cards={cards} year={year} />
          )}
        </main>
        <footer className="mx-auto flex w-full max-w-5xl items-center justify-between px-3 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] md:px-6">
          <StepButton
            label="Previous"
            disabled={index === 0}
            onClick={() => goTo(index - 1)}
          >
            <IconChevronLeft className="size-6" />
          </StepButton>
          <StepButton
            label="Next"
            disabled={index === slides.length - 1}
            onClick={() => goTo(index + 1)}
          >
            <IconChevronRight className="size-6" />
          </StepButton>
        </footer>
      </div>
    </MotionConfig>
  );
}

/** Episode lengths for the shows watched in `year`, from the server's cached
 *  catalogs. Empty offline and for guests, whose few anonymous requests are
 *  better spent on cards; episodes then count as a typical length. */
function useTvRuntimes(
  items: readonly LibraryDoc[],
  year: number,
  authenticated: boolean,
): TvRuntimes {
  const [runtimes, setRuntimes] = useState<TvRuntimes>({});
  const ids = useMemo(
    () =>
      items
        .filter((item) =>
          // A day's slack: the exact local day is buildTimeSpent's business.
          Object.values(item.watchedEpisodes).some(
            (moment) =>
              moment >= `${year - 1}-12-31` && moment < `${year + 1}-01-02`,
          ),
        )
        .map((item) => item.sourceId)
        .sort()
        .join(","),
    [items, year],
  );
  useEffect(() => {
    if (!ids || !authenticated) return;
    let active = true;
    async function load() {
      try {
        const res = await authFetch(`/api/tv/runtimes?ids=${ids}`);
        if (!res.ok) return;
        const found = (await res.json()) as TvRuntimes;
        if (active) setRuntimes(found);
      } catch {
        // Offline: keep the typical length.
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [ids, authenticated]);
  return runtimes;
}

function StepButton({
  label,
  disabled,
  onClick,
  children,
}: {
  label: string;
  disabled: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className="rounded p-2 text-muted hover:text-accent disabled:invisible"
    >
      {children}
    </button>
  );
}

/** Also what shows for a moment while the library loads, so it fades in late
 *  rather than flashing the wrong verdict. */
function Empty({ year }: { year: number | null }) {
  return (
    <div className="tsundone-late room-light flex h-dvh flex-col items-center justify-center gap-2 bg-bg px-5 text-center">
      <h1 className="font-display text-2xl text-ink">
        {year ? `Not enough of ${year} to unwrap` : "Nothing to unwrap yet"}
      </h1>
      <p className="text-sm text-muted">
        An edition needs five finishes in a year.
      </p>
      <Link to="/" className="mt-3 text-sm text-accent hover:underline">
        Back to the shelf
      </Link>
    </div>
  );
}
