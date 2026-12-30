import type { LibraryItem } from "@tsundo/shared";
import { AnimatePresence, motion, MotionConfig } from "motion/react";
import type { RxDocument } from "rxdb";
import { useEffect, useRef, useState } from "react";
import IconX from "~icons/tabler/x";
import { StarRating } from "../detail/StarRating";
import { cardName, type CardMeta } from "../media/useLibraryData";
import { TitleCover } from "./CoverSlides";

/** Long enough to see the stars fill before the next title. */
const NEXT_DELAY_MS = 450;

/** Goes through the year's unrated finishes one by one, so the top shelf has
 *  something to choose from. */
export function RateFirst({
  unrated,
  cards,
  onDone,
}: {
  unrated: RxDocument<LibraryItem>[];
  cards: ReadonlyMap<string, CardMeta>;
  onDone: () => void;
}) {
  // Fixed at the start: rating a title takes it off the live list.
  const [queue] = useState(unrated);
  const [position, setPosition] = useState(0);
  const [given, setGiven] = useState<number | null>(null);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const item = queue[position];
  useEffect(() => {
    if (!item) onDone();
    // Leaving is a one-off, not a reaction to a new callback.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item]);
  if (!item) return null;

  function goTo(next: number) {
    window.clearTimeout(timer.current);
    setGiven(null);
    setPosition(next);
  }

  function rate(value: number | null) {
    setGiven(value);
    // The item as rendered can be a revision behind once it has been rated.
    void item
      .getLatest()
      .incrementalPatch({ rating: value, updatedAt: Date.now() });
    window.clearTimeout(timer.current);
    if (value !== null)
      timer.current = window.setTimeout(
        () => goTo(position + 1),
        NEXT_DELAY_MS,
      );
  }

  return (
    <MotionConfig reducedMotion="user">
      <div className="tsundone flex h-dvh flex-col items-center gap-5 overflow-hidden bg-bg px-5 pt-4 pb-8 text-center">
        <header className="flex w-full max-w-5xl items-center justify-between">
          <p className="text-sm text-muted tabular-nums">
            {position + 1} of {queue.length}
          </p>
          <button
            type="button"
            aria-label="Stop rating"
            onClick={onDone}
            className="-mr-2 rounded p-2 text-muted hover:text-ink"
          >
            <IconX className="size-5" />
          </button>
        </header>
        <h1 className="font-display text-2xl font-semibold text-ink md:text-4xl">
          {cardName(item, cards.get(item.id))}
        </h1>
        <div className="flex min-h-0 flex-1 items-center">
          <AnimatePresence mode="popLayout" initial={false}>
            <motion.div
              key={item.id}
              initial={{ opacity: 0, x: 60 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -60 }}
              transition={{ type: "spring", stiffness: 300, damping: 30 }}
            >
              <TitleCover item={item} cards={cards} height={320} />
            </motion.div>
          </AnimatePresence>
        </div>
        <div className="flex h-12 items-center text-4xl">
          <StarRating
            value={given ?? item.getLatest().rating}
            onChange={rate}
          />
        </div>
        <div className="flex gap-2 text-sm">
          <button
            type="button"
            disabled={position === 0}
            onClick={() => goTo(position - 1)}
            className="rounded px-4 py-2 text-muted hover:text-ink disabled:invisible"
          >
            Back
          </button>
          <button
            type="button"
            onClick={() => goTo(position + 1)}
            className="rounded bg-well px-4 py-2 text-ink hover:text-accent"
          >
            Skip
          </button>
          <button
            type="button"
            onClick={onDone}
            className="rounded px-4 py-2 text-muted hover:text-ink"
          >
            That&rsquo;s enough
          </button>
        </div>
      </div>
    </MotionConfig>
  );
}
