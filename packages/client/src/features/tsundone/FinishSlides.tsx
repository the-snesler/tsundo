import { motion } from "motion/react";
import { Link } from "react-router";
import type { CardMeta } from "../media/useLibraryData";
import { MEDIA_ORDER, type Slide } from "./buildTsundone";
import { MEDIA_COLORS, MEDIA_NOUNS, spineLook } from "./spines";
import { Stage } from "./Stage";

type Cards = ReadonlyMap<string, CardMeta>;
type Of<K extends Slide["kind"]> = Extract<Slide, { kind: K }>;

/** Shared by every "go and rate these" link. */
export const RATE_LINK =
  "font-medium text-ink underline decoration-accent decoration-2 underline-offset-4 hover:text-accent";

const MOVE = { type: "spring", stiffness: 260, damping: 30 } as const;
/** Every spine has landed by then, however many there are. */
const DROP_SECONDS = 1.3;
/** Below this height (px) a spine is too thin to carry its title. */
const TITLE_MIN_HEIGHT = 12;

export function OpeningSlide({
  slide,
  cards,
  year,
  otherYears,
  drop,
}: {
  slide: Of<"opening">;
  cards: Cards;
  year: number;
  otherYears: number[];
  /** Whether the pile falls into place, rather than already standing. */
  drop: boolean;
}) {
  const { finishes, daysLeft } = slide;
  return (
    <Stage
      title={
        <>
          <span className="text-accent">Tsundone {year}</span>
          <br />
          You finished {finishes.length} things.
        </>
      }
      lines={
        <>
          <p>
            {daysLeft
              ? `With ${daysLeft} ${daysLeft === 1 ? "day" : "days"} left to pad the numbers.`
              : "Here they are, all in one place for once."}
          </p>
          {slide.unrated.length > 0 && (
            <p>
              <Link to="?slide=rate" className={RATE_LINK}>
                Rate the {slide.unrated.length} you skipped first
              </Link>
            </p>
          )}
          {otherYears.length > 0 && (
            <p className="flex flex-wrap gap-x-3 text-sm">
              Other years:
              {otherYears.slice(0, 6).map((other) => (
                <Link
                  key={other}
                  to={`/tsundone/${other}`}
                  className="text-ink underline decoration-divider underline-offset-4 hover:text-accent"
                >
                  {other}
                </Link>
              ))}
            </p>
          )}
        </>
      }
    >
      {({ width, height }) => {
        const stacks = Math.max(3, Math.min(5, Math.floor(width / 150)));
        const perStack = Math.ceil(finishes.length / stacks);
        const spine = Math.min(26, height / perStack);
        const gap = width < 500 ? 8 : 16;
        const slot = (width - gap * (stacks - 1)) / stacks;
        return finishes.map((finish, index) => {
          const look = spineLook(
            finish.item.id,
            cards.get(finish.item.id)?.coverHash,
          );
          const spineWidth = slot * (0.84 + look.nudge * 0.08);
          return (
            <motion.div
              key={finish.key}
              layoutId={finish.key}
              initial={drop ? { opacity: 0, y: -height } : false}
              animate={{ opacity: 1, y: 0 }}
              transition={{
                ...MOVE,
                delay: drop ? (index / finishes.length) * DROP_SECONDS : 0,
                layout: MOVE,
              }}
              title={finish.name}
              className="absolute flex items-center overflow-hidden px-2"
              style={{
                left:
                  Math.floor(index / perStack) * (slot + gap) +
                  look.nudge * (slot - spineWidth),
                bottom: (index % perStack) * spine,
                width: spineWidth,
                height: spine - (spine > 5 ? 1 : 0),
                borderRadius: 2,
                background: look.background,
                color: look.ink,
              }}
            >
              {spine >= TITLE_MIN_HEIGHT && (
                <span
                  className="truncate leading-none font-medium"
                  style={{ fontSize: Math.min(12, spine * 0.62) }}
                >
                  {finish.name}
                </span>
              )}
            </motion.div>
          );
        });
      }}
    </Stage>
  );
}

const MONTH_NAMES = Array.from({ length: 12 }, (_, month) =>
  new Intl.DateTimeFormat("en", { month: "long" }).format(
    new Date(2026, month, 1),
  ),
);
const LIST = new Intl.ListFormat("en");

function emptyMonthsLine(empty: readonly number[]): string {
  if (empty.length === 0) return "Not one month off. Are you all right?";
  const names = LIST.format(empty.map((month) => MONTH_NAMES[month]));
  if (empty.length === 1)
    return `Nothing at all in ${names}. We assume you were outside.`;
  return `Nothing at all in ${names}. The pile noticed.`;
}

export function MonthsSlide({ slide }: { slide: Of<"months"> }) {
  const { months, busiest, empty } = slide;
  const tallest = months[busiest[0]].length;
  const busiestNames = LIST.format(busiest.map((month) => MONTH_NAMES[month]));
  const media = MEDIA_ORDER.filter((type) =>
    months.some((month) => month.some((f) => f.item.mediaType === type)),
  );
  return (
    <Stage
      title={
        busiest.length === 1
          ? `${busiestNames} was the big one.`
          : busiest.length === 2
            ? `${busiestNames} tied for busiest.`
            : `${busiest.length} months tied for busiest.`
      }
      lines={
        <>
          <p>
            {tallest} {tallest === 1 ? "finish" : "finishes"}
            {busiest.length > 1 ? " each" : ""}. {emptyMonthsLine(empty)}
          </p>
          <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
            {media.map((type) => {
              const count = months
                .flat()
                .filter((f) => f.item.mediaType === type).length;
              return (
                <li key={type} className="flex items-center gap-1.5">
                  <span
                    className="size-2.5 rounded-[2px]"
                    style={{ background: MEDIA_COLORS[type] }}
                    aria-hidden
                  />
                  {count} {MEDIA_NOUNS[type][count === 1 ? 0 : 1]}
                </li>
              );
            })}
          </ul>
        </>
      }
      below={
        <div className="grid grid-cols-12 pt-1.5 text-center text-xs text-muted">
          {MONTH_NAMES.map((name, month) => (
            <span key={name}>
              <span aria-hidden>
                <span className="sm:hidden">{name[0]}</span>
                <span className="max-sm:hidden">{name.slice(0, 3)}</span>
              </span>
              <span className="sr-only">
                {name}: {months[month].length}
              </span>
            </span>
          ))}
        </div>
      }
    >
      {({ width, height }) => {
        const slot = width / 12;
        const block = Math.min(28, (height - 24) / tallest);
        const blockWidth = Math.min(64, slot - 6);
        return months.flatMap((month, column) => {
          const left = column * slot + (slot - blockWidth) / 2;
          return [
            ...month.map((finish, row) => (
              <motion.div
                key={finish.key}
                layoutId={finish.key}
                transition={MOVE}
                title={`${finish.name}, ${MONTH_NAMES[column]}`}
                className="absolute"
                style={{
                  left,
                  bottom: row * block,
                  width: blockWidth,
                  height: block - (block > 5 ? 2 : 0),
                  borderRadius: 2,
                  background: MEDIA_COLORS[finish.item.mediaType],
                }}
              />
            )),
            month.length > 0 && (
              <motion.span
                key={`count-${column}`}
                aria-hidden
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={{ delay: 0.4 }}
                className="absolute text-center text-sm text-ink tabular-nums"
                style={{
                  left,
                  width: blockWidth,
                  bottom: month.length * block + 2,
                }}
              >
                {month.length}
              </motion.span>
            ),
          ];
        });
      }}
    </Stage>
  );
}
