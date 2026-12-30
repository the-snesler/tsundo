import { motion } from "motion/react";
import type { Persona } from "./persona";
import { Stage } from "./Stage";

/** The year's strongest habit, stamped on a library card. */
export function PersonaSlide({
  persona,
  year,
}: {
  persona: Persona;
  year: number;
}) {
  const { name, because, alsoName, facts } = persona;
  return (
    <Stage
      title={
        <>
          You were <span className="text-accent">{name}.</span>
        </>
      }
      lines={
        <>
          <p>{because}</p>
          {alsoName && <p className="text-sm">With a side of {alsoName}.</p>}
        </>
      }
    >
      {() => (
        <div className="absolute inset-0 flex items-end justify-center">
          <motion.div
            initial={{ opacity: 0, y: 80, rotate: 3 }}
            animate={{ opacity: 1, y: 0, rotate: 0 }}
            transition={{ delay: 0.25, type: "spring", damping: 18 }}
            className="library-card relative flex max-h-full w-full max-w-md flex-col overflow-hidden"
          >
            <p className="flex items-baseline justify-between border-b-2 border-[#b8432c] px-5 pt-4 pb-2 font-display text-lg font-semibold">
              Borrower&rsquo;s card
              <span className="tabular-nums">{year}</span>
            </p>
            <dl>
              {facts.map(({ label, value }) => (
                <div
                  key={label}
                  className="flex items-baseline justify-between gap-4 border-b border-[#a9c0cf] px-5 py-2.5"
                >
                  <dt className="text-sm text-[#7a6552]">{label}</dt>
                  <dd className="text-right font-medium">{value}</dd>
                </div>
              ))}
            </dl>
            <div className="flex h-24 items-center justify-center">
              <motion.span
                aria-hidden
                initial={{ opacity: 0, scale: 1.8, rotate: -5 }}
                animate={{ opacity: 0.85, scale: 1, rotate: -5 }}
                transition={{ delay: 0.95, duration: 0.18, ease: "easeIn" }}
                className="rounded border-[3px] border-[#b8432c] px-4 py-1 font-display text-xl font-semibold text-[#b8432c]"
              >
                {name}
              </motion.span>
            </div>
          </motion.div>
        </div>
      )}
    </Stage>
  );
}
