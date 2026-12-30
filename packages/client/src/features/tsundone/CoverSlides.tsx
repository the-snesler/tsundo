import type { LibraryItem } from "@tsundo/shared";
import { motion } from "motion/react";
import { Link } from "react-router";
import { GameCover } from "../games/GameCover";
import { libraryItemLink } from "../library/libraryItemLink";
import { MediaCover } from "../media/MediaCover";
import type { CardMeta } from "../media/useLibraryData";
import type { OddFact, Slide } from "./buildTsundone";
import { RATE_LINK } from "./FinishSlides";
import { Stage } from "./Stage";

type Cards = ReadonlyMap<string, CardMeta>;
type Of<K extends Slide["kind"]> = Extract<Slide, { kind: K }>;

/** Tallest game case, in the millimetres `GameCover` scales from. */
const TALLEST_CASE_MM = 190;

/** A title's cover, at most `height` px tall, linked to its page. */
export function TitleCover({
  item,
  cards,
  height,
}: {
  item: LibraryItem;
  cards: Cards;
  height: number;
}) {
  const card = cards.get(item.id);
  const link = libraryItemLink(item, card);
  const cover =
    item.mediaType === "game" ? (
      <GameCover
        coverUrl={link.coverUrl}
        coverHash={card?.coverHash}
        caseKey={link.caseKey}
        name={link.name}
        scale={height / TALLEST_CASE_MM}
      />
    ) : (
      <MediaCover
        coverUrl={link.coverUrl}
        coverHash={card?.coverHash}
        name={link.name}
        width={Math.floor((height * 2) / 3)}
        mediaType={item.mediaType}
      />
    );
  return link.href ? (
    <Link to={link.href} state={link.state} title={link.name}>
      {cover}
    </Link>
  ) : (
    cover
  );
}

const COVER_GAP = 14;
const ROW_GAP = 22;
const MAX_COVER_HEIGHT = 300;

/** The row count that shows `count` covers largest in the space given. */
function fitRows(count: number, width: number, height: number) {
  let best = { rows: 1, coverHeight: 0 };
  for (let rows = 1; rows <= Math.min(3, count); rows++) {
    const across = Math.ceil(count / rows);
    const coverHeight = Math.min(
      MAX_COVER_HEIGHT,
      (height - ROW_GAP * (rows - 1)) / rows,
      // Covers are two thirds as wide as they are tall; some cases are wider.
      (width - COVER_GAP * (across - 1)) / across / 0.72,
    );
    if (coverHeight > best.coverHeight) best = { rows, coverHeight };
  }
  return best;
}

function CoverShelf({
  items,
  cards,
  width,
  height,
}: {
  items: readonly LibraryItem[];
  cards: Cards;
  width: number;
  height: number;
}) {
  const { rows, coverHeight } = fitRows(items.length, width, height);
  const across = Math.ceil(items.length / rows);
  return (
    <div
      className="absolute inset-x-0 bottom-0 flex flex-col"
      style={{ gap: ROW_GAP - 10 }}
    >
      {Array.from({ length: rows }, (_, row) => (
        <div key={row}>
          <div
            className="flex items-end justify-center"
            style={{ gap: COVER_GAP }}
          >
            {items
              .slice(row * across, (row + 1) * across)
              .map((item, column) => (
                <motion.div
                  key={item.id}
                  initial={{ opacity: 0, y: -40 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{
                    type: "spring",
                    stiffness: 260,
                    damping: 22,
                    delay: 0.25 + (row * across + column) * 0.07,
                  }}
                >
                  <TitleCover item={item} cards={cards} height={coverHeight} />
                </motion.div>
              ))}
          </div>
          {/* The last row stands on the stage's own ledge. */}
          {row < rows - 1 && (
            <div
              className="shelf-ledge -mx-2"
              style={{ "--ledge-h": "10px" } as React.CSSProperties}
              aria-hidden
            />
          )}
        </div>
      ))}
    </div>
  );
}

const DAY = new Intl.DateTimeFormat("en", { month: "long", day: "numeric" });
const dayLabel = (iso: string) => DAY.format(new Date(`${iso}T00:00:00`));

function spanLabel(minutes: number): string {
  if (minutes < 2) return "about a minute";
  if (minutes < 90) return `${minutes} minutes`;
  const halves = Math.round(minutes / 30);
  return `${Math.floor(halves / 2)}${halves % 2 ? "½" : ""} hours`;
}

const NUMBER_WORDS = "zero one two three four five six seven eight nine".split(
  " ",
);
const numberWord = (n: number) => NUMBER_WORDS[n] ?? String(n);

function daysAfter(days: number): string {
  return days === 1 ? "the day after" : `${numberWord(days)} days after`;
}

/** The fact as the slide's own headline and punchline. */
function headline(fact: OddFact, year: number): [string, string] {
  switch (fact.kind) {
    case "namesakes":
      return [
        `You finished ${numberWord(fact.items.length)} things called ${fact.phrase}.`,
        "Nobody planned this. We hope.",
      ];
    case "binge":
      return [
        `${fact.episodes} episodes of ${fact.name} in one day.`,
        `${dayLabel(fact.day)}, ${spanLabel(fact.minutes)} from first to last. The couch sends its regards.`,
      ];
    case "paperwork":
      return [
        `${fact.episodes} episodes of ${fact.name} in ${spanLabel(fact.minutes)}.`,
        `Either ${dayLabel(fact.day)} was remarkable or you were catching up on paperwork.`,
      ];
    case "oldest":
      return [
        `${fact.name} waited ${fact.age} years for you.`,
        `It got its turn in ${year}. There is hope for the rest of the pile.`,
      ];
    case "quickest":
      return [
        `You finished ${fact.name} ${daysAfter(fact.days)} it came out.`,
        "The rest of the pile would like a word.",
      ];
  }
}

/** The same fact as a one-line aside. */
function aside(fact: OddFact): string {
  switch (fact.kind) {
    case "namesakes":
      return headline(fact, 0)[0];
    case "binge":
      return `You watched ${fact.episodes} episodes of ${fact.name} on ${dayLabel(fact.day)}, over ${spanLabel(fact.minutes)}.`;
    case "paperwork":
      return `You ticked off ${fact.episodes} episodes of ${fact.name} in ${spanLabel(fact.minutes)}. Catching up on paperwork?`;
    case "oldest":
      return `${fact.name} waited ${fact.age} years for you.`;
    case "quickest":
      return headline(fact, 0)[0];
  }
}

export function OddSlide({
  slide,
  cards,
  year,
}: {
  slide: Of<"odd">;
  cards: Cards;
  year: number;
}) {
  const [main, ...rest] = slide.facts;
  const [title, punchline] = headline(main, year);
  const items =
    main.kind === "namesakes"
      ? main.items.slice(0, 8)
      : slide.facts.flatMap((fact) => ("item" in fact ? [fact.item] : []));
  return (
    <Stage
      title={title}
      lines={
        <>
          <p>{punchline}</p>
          {rest.length > 0 && (
            <ul className="mt-2 flex flex-col gap-1 border-l-2 border-divider pl-3 text-sm md:text-base">
              {rest.map((fact) => (
                <li key={fact.kind}>{aside(fact)}</li>
              ))}
            </ul>
          )}
        </>
      }
    >
      {(size) => (
        <CoverShelf items={[...new Set(items)]} cards={cards} {...size} />
      )}
    </Stage>
  );
}

export function TopSlide({ slide, cards }: { slide: Of<"top">; cards: Cards }) {
  const { picks, tied, rated, titles } = slide;
  const best = picks[0].rating;
  const allBest = picks.every((pick) => pick.rating === best);
  const unrated = titles - rated;
  return (
    <Stage
      title={
        allBest ? `The top shelf: ${tied} at ${best} stars.` : "The top shelf."
      }
      lines={
        <p>
          {unrated === 0
            ? "You rated every single thing you finished. Impeccable records."
            : `You left ${unrated} of ${titles} unrated, so somebody may have been robbed. `}
          {unrated > 0 && (
            <Link to="?slide=rate&from=top" className={RATE_LINK}>
              Put it right
            </Link>
          )}
        </p>
      }
    >
      {(size) => (
        <CoverShelf
          items={picks.map((pick) => pick.item)}
          cards={cards}
          {...size}
        />
      )}
    </Stage>
  );
}
