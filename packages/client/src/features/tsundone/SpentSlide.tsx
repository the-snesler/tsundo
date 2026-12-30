import { motion } from "motion/react";
import { cardName, type CardMeta } from "../media/useLibraryData";
import { Stage } from "./Stage";
import type { TimeSpent } from "./timeSpent";

const LABELS = { movie: "Movies", tv: "TV", game: "Games" };
const round = (hours: number) => Math.round(hours).toLocaleString("en");

/** Hours per medium as a stack of fat spines, longest at the bottom. */
export function SpentSlide({
  spent,
  cards,
}: {
  spent: TimeSpent;
  cards: ReadonlyMap<string, CardMeta>;
}) {
  const { hours, total, guessed, pages, biggest } = spent;
  const days = total / 24;
  const bars = (["movie", "tv", "game"] as const)
    .map((type) => ({
      type,
      known: hours[type],
      guess: type === "game" ? guessed.hours : 0,
    }))
    .filter((bar) => bar.known + bar.guess > 0)
    .sort((a, b) => a.known + a.guess - (b.known + b.guess));
  const longest = Math.max(...bars.map((bar) => bar.known + bar.guess));

  return (
    <Stage
      title={
        <>
          About <span className="text-accent">{round(total)} hours</span> well
          spent.
        </>
      }
      lines={
        <>
          <p>
            {days >= 1.5
              ? `That's ${Math.round(days)} whole days, not counting the time spent choosing.`
              : "Not counting the time spent choosing."}
            {biggest &&
              ` ${cardName(biggest.item, cards.get(biggest.item.id))} alone took ${round(biggest.hours)}.`}
          </p>
          {guessed.games > 0 && (
            <p className="text-sm">
              Add roughly {round(guessed.hours)} more (the striped part) if the{" "}
              {guessed.games === 1
                ? "game you logged no hours for"
                : `${guessed.games} games you logged no hours for`}{" "}
              took you as long as the average player.
            </p>
          )}
          {pages > 0 && (
            <p className="text-sm">
              Plus at least {pages.toLocaleString("en")} pages of books, which
              nobody was timing.
            </p>
          )}
        </>
      }
    >
      {({ width, height }) => {
        const bar = Math.min(84, (height - 8) / bars.length);
        // Leaves room for the hours beside the longest bar.
        const scale = (width - 72) / longest;
        return (
          <div className="absolute inset-x-0 bottom-0 flex flex-col">
            {bars.map(({ type, known, guess }, index) => (
              <div
                key={type}
                className="relative flex items-center"
                style={{ height: bar }}
              >
                <motion.div
                  className="flex origin-left overflow-hidden rounded-[3px]"
                  style={{ height: bar - 3 }}
                  initial={{ scaleX: 0 }}
                  animate={{ scaleX: 1 }}
                  transition={{
                    delay: 0.3 + (bars.length - index) * 0.12,
                    type: "spring",
                    stiffness: 120,
                    damping: 20,
                  }}
                >
                  <div className="bg-accent" style={{ width: known * scale }} />
                  {guess > 0 && (
                    <div
                      className="tsundone-guess"
                      style={{ width: guess * scale }}
                    />
                  )}
                </motion.div>
                <p className="ml-2.5 flex shrink-0 flex-col leading-tight">
                  <span className="text-sm text-muted">{LABELS[type]}</span>
                  <span className="font-display text-xl font-semibold text-ink tabular-nums">
                    {round(known)}
                  </span>
                </p>
              </div>
            ))}
          </div>
        );
      }}
    </Stage>
  );
}
