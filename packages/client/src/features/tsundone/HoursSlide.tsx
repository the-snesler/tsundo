import { motion } from "motion/react";
import { MEDIA_ORDER } from "./buildTsundone";
import type { Clock } from "./clock";
import { MEDIA_COLORS, MEDIA_NOUNS } from "./spines";

const HOUR = new Intl.DateTimeFormat("en", { hour: "numeric" });
const hourLabel = (hour: number) =>
  HOUR.format(new Date(2026, 0, 1, hour % 24));
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

function remark(peak: number): string {
  if (peak >= 22 || peak < 4) return "Sleep is just another backlog.";
  if (peak < 9) return "Before breakfast. Remarkable.";
  if (peak < 17) return "We won't tell your boss.";
  return "A respectable hour, all things considered.";
}

/** When things get logged: a 24-hour dial, midnight on top, and how each
 *  day of the week leans. */
export function HoursSlide({ clock }: { clock: Clock }) {
  const { peak, quiet, totals, total, weekdays, progressUpdates } = clock;
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 md:grid md:grid-cols-[1fr_1.05fr] md:grid-rows-[1fr_auto_auto_1fr] md:gap-x-12">
      <motion.div
        initial={{ opacity: 0, y: 14 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.45, ease: "easeOut" }}
        className="flex flex-col gap-3 md:row-start-2"
      >
        <h1 className="font-display leading-none font-semibold tracking-tight text-ink">
          <span className="text-6xl text-accent md:text-8xl">
            {hourLabel(peak)}
          </span>
          <span className="mt-2 block text-2xl md:text-4xl">
            is your finest hour.
          </span>
        </h1>
        <p className="max-w-prose text-base text-muted md:text-lg">
          {totals[peak]} of {total} things logged between {hourLabel(peak)} and{" "}
          {hourLabel(peak + 1)}. {remark(peak)}
          {quiet &&
            ` From ${hourLabel(quiet.from)} to ${hourLabel(quiet.to)}, next to nothing.`}
        </p>
      </motion.div>
      <Dial clock={clock} />
      <div className="flex flex-col gap-3 md:row-start-3">
        <Week weekdays={weekdays} />
        <p className="text-xs text-muted">
          Finishes, episodes
          {progressUpdates > 0 &&
            `, and ${progressUpdates} game and book progress ${progressUpdates === 1 ? "update" : "updates"}`}
          . Imports and bulk ticking don&rsquo;t count.
        </p>
      </div>
    </div>
  );
}

const CENTER = 200;
const INNER = 62;
const OUTER = 168;

function wedge(hour: number, from: number, to: number): string {
  // Half a degree of wall between neighbours.
  const start = ((hour * 15 + 0.7) * Math.PI) / 180;
  const end = (((hour + 1) * 15 - 0.7) * Math.PI) / 180;
  const point = (radius: number, angle: number) =>
    `${(CENTER + radius * Math.sin(angle)).toFixed(2)} ${(CENTER - radius * Math.cos(angle)).toFixed(2)}`;
  return `M${point(from, start)}L${point(to, start)}A${to} ${to} 0 0 1 ${point(to, end)}L${point(from, end)}A${from} ${from} 0 0 0 ${point(from, start)}Z`;
}

function Dial({ clock }: { clock: Clock }) {
  const { hours, totals, peak } = clock;
  const most = totals[peak];
  const scale = (OUTER - INNER) / most;
  const media = MEDIA_ORDER.filter((type) =>
    hours.some((hour) => hour[type] > 0),
  );
  const peakAngle = ((peak * 15 + 7.5) * Math.PI) / 180;
  return (
    <figure className="flex min-h-0 flex-1 flex-col items-center gap-2 md:col-start-2 md:row-span-4 md:row-start-1 md:justify-center">
      <svg
        viewBox="22 4 356 370"
        className="min-h-0 w-full max-w-[34rem] flex-1 md:flex-initial"
        role="img"
        aria-label={`Things logged by hour: ${totals
          .map((count, hour) => `${hourLabel(hour)} ${count}`)
          .join(", ")}`}
      >
        <circle
          cx={CENTER}
          cy={CENTER}
          r={OUTER}
          className="fill-none stroke-divider"
        />
        {hours.map((hour, index) => {
          let radius = INNER;
          return (
            <motion.g
              key={index}
              initial={{ opacity: 0, scale: 0.6 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{
                delay: 0.15 + index * 0.025,
                type: "spring",
                stiffness: 200,
                damping: 20,
              }}
              style={{ transformBox: "view-box", transformOrigin: "center" }}
            >
              <title>
                {hourLabel(index)}: {totals[index]}
              </title>
              {/* The whole hour is the hover target, not just its bar. */}
              <path d={wedge(index, INNER, OUTER)} fill="transparent" />
              {totals[index] === 0 && (
                <path
                  d={wedge(index, INNER, INNER + 2)}
                  className="fill-divider"
                />
              )}
              {MEDIA_ORDER.map((type) => {
                if (hour[type] === 0) return null;
                const from = radius;
                radius += hour[type] * scale;
                return (
                  <path
                    key={type}
                    d={wedge(index, from, radius)}
                    fill={MEDIA_COLORS[type]}
                    className="stroke-bg"
                    strokeWidth={1}
                  />
                );
              })}
            </motion.g>
          );
        })}
        <g className="fill-muted text-[13px]" textAnchor="middle">
          <text x={CENTER} y={CENTER - 42}>
            12 AM
          </text>
          <text x={CENTER + 38} y={CENTER + 5}>
            6 AM
          </text>
          <text x={CENTER} y={CENTER + 52}>
            12 PM
          </text>
          <text x={CENTER - 38} y={CENTER + 5}>
            6 PM
          </text>
        </g>
        <text
          x={CENTER + (OUTER + 16) * Math.sin(peakAngle)}
          y={CENTER - (OUTER + 16) * Math.cos(peakAngle) + 5}
          textAnchor="middle"
          className="fill-accent text-[17px] font-semibold"
        >
          {most}
        </text>
      </svg>
      <figcaption className="flex flex-wrap justify-center gap-x-4 gap-y-1 text-sm text-muted">
        {media.map((type) => (
          <span key={type} className="flex items-center gap-1.5">
            <span
              className="size-2.5 rounded-[2px]"
              style={{ background: MEDIA_COLORS[type] }}
              aria-hidden
            />
            <span className="first-letter:uppercase">
              {MEDIA_NOUNS[type][1]}
            </span>
          </span>
        ))}
      </figcaption>
    </figure>
  );
}

/** Each day's 24 hours as a little hill, all to one scale. */
function Week({ weekdays }: { weekdays: number[][] }) {
  const smooth = weekdays.map((day) =>
    day.map(
      (_, hour) =>
        ((day[hour - 1] ?? 0) + 2 * day[hour] + (day[hour + 1] ?? 0)) / 4,
    ),
  );
  const most = Math.max(...smooth.flat());
  return (
    <div className="grid grid-cols-7 gap-1">
      {smooth.map((day, index) => {
        const count = weekdays[index].reduce((sum, n) => sum + n, 0);
        const points = day.map(
          (value, hour) =>
            `${((hour / 23) * 100).toFixed(1)},${(40 - (value / most) * 38).toFixed(1)}`,
        );
        return (
          <div
            key={WEEKDAYS[index]}
            className="flex flex-col items-center text-xs"
          >
            <svg
              viewBox="0 0 100 40"
              preserveAspectRatio="none"
              className="h-9 w-full border-b border-divider md:h-16"
              aria-hidden
            >
              <polygon
                points={`0,40 ${points.join(" ")} 100,40`}
                className="fill-ink"
              />
            </svg>
            <span className="mt-1.5 font-medium text-ink">
              {WEEKDAYS[index]}
            </span>
            <span className="text-accent tabular-nums">{count}</span>
          </div>
        );
      })}
    </div>
  );
}
