import type { LibraryItem } from "@tsundo/shared";
import { motion } from "motion/react";
import { useState } from "react";
import { Link } from "react-router";
import IconDice from "~icons/tabler/dice-5";
import { libraryItemLink } from "../library/libraryItemLink";
import type { CardMeta } from "../media/useLibraryData";
import type { Slide } from "./buildTsundone";
import { TitleCover } from "./CoverSlides";
import { spineLook } from "./spines";
import { Stage } from "./Stage";

/** Most spines drawn; past it each one stands for several titles. */
const MAX_SPINES = 1500;

/** The turn: the year's finishes next to everything still waiting, at the
 *  same scale. */
export function TsundontSlide({
  slide,
  cards,
}: {
  slide: Extract<Slide, { kind: "tsundont" }>;
  cards: ReadonlyMap<string, CardMeta>;
}) {
  const { finished, waiting, clearYear } = slide;
  const [pick, setPick] = useState<LibraryItem | null>(null);
  const pickLink = pick && libraryItemLink(pick, cards.get(pick.id));

  function pickOne() {
    const others = waiting.filter((item) => item !== pick);
    const pool = others.length > 0 ? others : waiting;
    setPick(pool[Math.floor(Math.random() * pool.length)]);
  }

  const total = finished.length + waiting.length;
  const each = Math.ceil(total / MAX_SPINES);
  const sample = (items: readonly LibraryItem[]) =>
    items.filter((_, index) => index % each === 0);

  return (
    <Stage
      title={
        <>
          <motion.span
            className="inline-block origin-bottom text-accent"
            initial={{ rotate: 180, opacity: 0 }}
            animate={{ rotate: 0, opacity: 1 }}
            transition={{ type: "spring", stiffness: 120, damping: 14 }}
          >
            Tsundon&rsquo;t
          </motion.span>
          <br />
          {waiting.length.toLocaleString()} still waiting.
        </>
      }
      lines={
        <>
          <p>
            At this pace you&rsquo;ll clear the pile in {clearYear}, as long as
            you never add anything again. So, never.
          </p>
          <div className="mt-2 flex min-h-24 items-center gap-4">
            {pick && pickLink && (
              <motion.div
                key={pick.id}
                initial={{ opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                className="flex min-w-0 items-center gap-3"
              >
                <TitleCover item={pick} cards={cards} height={96} />
                <p className="min-w-0 text-sm">
                  Start with
                  <br />
                  {pickLink.href ? (
                    <Link
                      to={pickLink.href}
                      state={pickLink.state}
                      className="font-display text-lg text-ink underline decoration-accent underline-offset-4 hover:text-accent"
                    >
                      {pickLink.name}
                    </Link>
                  ) : (
                    <span className="font-display text-lg text-ink">
                      {pickLink.name}
                    </span>
                  )}
                </p>
              </motion.div>
            )}
            <button
              type="button"
              onClick={pickOne}
              className={
                pick
                  ? "flex shrink-0 items-center gap-2 rounded px-3 py-2 text-sm text-muted hover:text-accent"
                  : "flex shrink-0 items-center gap-2 rounded bg-accent px-4 py-2 text-sm font-medium text-accent-ink hover:brightness-110"
              }
            >
              <IconDice className="size-5" aria-hidden />
              {pick ? "Not that one" : "Pick one to start"}
            </button>
          </div>
        </>
      }
      below={
        <p className="pt-1.5 text-xs text-muted">
          Finished on the left, waiting on the right
          {each > 1 ? `, one spine for every ${each} titles` : ""}.
        </p>
      }
    >
      {({ width, height }) => {
        const done = sample(finished.map((finish) => finish.item));
        const rest = sample(waiting);
        // Fill the width: enough stacks that both piles fit at one scale.
        const stacks = Math.max(4, Math.floor(width / 52));
        const perStack = Math.max(
          8,
          Math.ceil((done.length + rest.length) / (stacks - 2)),
        );
        const spine = Math.min(14, height / perStack);
        const slot = width / stacks;
        const doneStacks = Math.ceil(done.length / perStack);
        const pile = (items: LibraryItem[], firstStack: number) =>
          items.map((item, index) => {
            const look = spineLook(item.id, cards.get(item.id)?.coverHash);
            return (
              <div
                key={`${firstStack}-${index}`}
                className="absolute"
                style={{
                  left:
                    (firstStack + Math.floor(index / perStack)) * slot +
                    look.nudge * slot * 0.08,
                  bottom: (index % perStack) * spine,
                  width: slot * 0.84,
                  height: Math.max(1, spine - (spine > 4 ? 1 : 0)),
                  borderRadius: 1,
                  background: look.background,
                }}
              />
            );
          });
        return (
          <>
            <div aria-hidden>{pile(done, 0)}</div>
            <motion.div
              aria-hidden
              // Untouched, so a little dusty.
              className="absolute inset-0 saturate-50 brightness-75"
              initial={{ opacity: 0, y: -60 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.5, type: "spring", damping: 20 }}
            >
              {pile(rest, doneStacks + 0.5)}
            </motion.div>
          </>
        );
      }}
    </Stage>
  );
}
