import type { MediaType } from "@tsundo/shared";
import { thumbHashToAverageRGBA } from "thumbhash";

/** Chart colors per medium. The values live in index.css with the walls,
 *  since light and dark walls need different steps. */
export const MEDIA_COLORS: Record<MediaType, string> = {
  movie: "var(--medium-movie)",
  book: "var(--medium-book)",
  tv: "var(--medium-tv)",
  game: "var(--medium-game)",
};

export const MEDIA_NOUNS: Record<MediaType, [one: string, many: string]> = {
  movie: ["movie", "movies"],
  book: ["book", "books"],
  tv: ["show", "shows"],
  game: ["game", "games"],
};

export interface SpineLook {
  background: string;
  ink: string;
  /** 0 to 1, stable per title: how far the spine sits out of line. */
  nudge: number;
}

/** Cloth bindings for titles whose cover has not been hashed yet. */
const CLOTH: [number, number, number][] = [
  [122, 74, 48],
  [92, 104, 78],
  [84, 92, 118],
  [138, 98, 52],
  [112, 62, 62],
];

function stableHash(text: string): number {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++)
    hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  return hash >>> 0;
}

function averageColor(coverHash: string): [number, number, number] | null {
  try {
    const { r, g, b } = thumbHashToAverageRGBA(
      Uint8Array.from(atob(coverHash), (char) => char.charCodeAt(0)),
    );
    return [r * 255, g * 255, b * 255];
  } catch {
    return null;
  }
}

/** A title's spine, bound in its cover's average color. Near-black and
 *  near-white covers are pulled in so every spine shows against the room. */
export function spineLook(
  id: string,
  coverHash: string | null | undefined,
): SpineLook {
  const seed = stableHash(id);
  let rgb =
    (coverHash ? averageColor(coverHash) : null) ?? CLOTH[seed % CLOTH.length];
  const luma = (0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]) / 255;
  const [target, amount] =
    luma < 0.34
      ? [205, (0.34 - luma) * 1.3]
      : luma > 0.75
        ? [60, (luma - 0.75) * 1.3]
        : [0, 0];
  const grey = luma * 255;
  rgb = rgb.map((c) => {
    // Averaging a whole cover greys it out, so put some color back.
    const vivid = grey + (c - grey) * 1.6;
    const shade = vivid + (target - vivid) * amount;
    return Math.round(Math.min(255, Math.max(0, shade)));
  }) as typeof rgb;
  const shown = (0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]) / 255;
  return {
    background: `rgb(${rgb.join(" ")})`,
    ink: shown > 0.52 ? "#1d1512" : "#fbf3e0",
    nudge: (seed % 97) / 96,
  };
}
