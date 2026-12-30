import type { MediaType } from "@tsundo/shared";
import { MEDIA_ORDER } from "./buildTsundone";
import { MEDIA_NOUNS, type SpineLook } from "./spines";

export const CARD_WIDTH = 1080;
export const CARD_HEIGHT = 1350;

export interface ShareCard {
  year: number;
  spines: { name: string; look: SpineLook }[];
  byMedia: Record<MediaType, number>;
  favourites: string[];
  /** Titles still waiting, or null to leave the pile off the card. */
  waiting: number | null;
}

const INK = "#f0ebe3";
const MUTED = "#b9aa99";
const BRASS = "#e2a948";
const DISPLAY = '"Fraunces Variable", Georgia, serif';
const SANS = 'system-ui, -apple-system, "Segoe UI", sans-serif';
const MARGIN = 80;

/** `text`, shortened with an ellipsis to fit `width` in the current font. */
function fit(ctx: CanvasRenderingContext2D, text: string, width: number) {
  if (ctx.measureText(text).width <= width) return text;
  let end = text.length;
  while (end > 1 && ctx.measureText(`${text.slice(0, end)}…`).width > width)
    end--;
  return `${text.slice(0, end).trimEnd()}…`;
}

/** As many favourites, up to three, as fit `width` with their full names. */
function lovedLine(
  ctx: CanvasRenderingContext2D,
  favourites: readonly string[],
  width: number,
): string {
  let line = "";
  for (let count = Math.min(3, favourites.length); count > 0; count--) {
    line = `Loved ${favourites.slice(0, count).join(", ")}`;
    if (ctx.measureText(line).width <= width) break;
  }
  return line;
}

/** Draws the shareable card as a PNG. It is all text and spines rather than
 *  covers: images from other sites would block exporting the canvas. */
export async function drawShareCard(card: ShareCard): Promise<Blob> {
  // Canvas text does not wait for web fonts by itself.
  await document.fonts.load(`600 100px ${DISPLAY}`).catch(() => {});
  const canvas = document.createElement("canvas");
  canvas.width = CARD_WIDTH;
  canvas.height = CARD_HEIGHT;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("This browser cannot draw the card");

  ctx.fillStyle = "#241d19";
  ctx.fillRect(0, 0, CARD_WIDTH, CARD_HEIGHT);
  const lamp = ctx.createRadialGradient(540, -100, 0, 540, -100, 1000);
  lamp.addColorStop(0, "rgb(122 84 46 / 0.55)");
  lamp.addColorStop(1, "rgb(122 84 46 / 0)");
  ctx.fillStyle = lamp;
  ctx.fillRect(0, 0, CARD_WIDTH, CARD_HEIGHT);

  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = INK;
  ctx.font = `600 104px ${DISPLAY}`;
  ctx.fillText("Tsundone", MARGIN, 160);
  ctx.fillStyle = BRASS;
  ctx.textAlign = "right";
  ctx.fillText(String(card.year), CARD_WIDTH - MARGIN, 160);
  ctx.textAlign = "left";

  drawPile(ctx, card.spines, 240, 860);

  const total = card.spines.length;
  ctx.fillStyle = INK;
  ctx.font = `600 150px ${DISPLAY}`;
  ctx.fillText(String(total), MARGIN, 1050);
  const numberWidth = ctx.measureText(String(total)).width;
  ctx.font = `500 44px ${DISPLAY}`;
  ctx.fillText("finished", MARGIN + numberWidth + 24, 1050);

  ctx.font = `30px ${SANS}`;
  ctx.fillStyle = MUTED;
  const counts = MEDIA_ORDER.filter((type) => card.byMedia[type] > 0).map(
    (type) => {
      const count = card.byMedia[type];
      return `${count} ${MEDIA_NOUNS[type][count === 1 ? 0 : 1]}`;
    },
  );
  ctx.fillText(counts.join(", "), MARGIN, 1108);

  const width = CARD_WIDTH - 2 * MARGIN;
  if (card.favourites.length > 0) {
    ctx.fillStyle = INK;
    ctx.fillText(
      fit(ctx, lovedLine(ctx, card.favourites, width), width),
      MARGIN,
      1190,
    );
  }
  if (card.waiting !== null) {
    ctx.fillStyle = BRASS;
    ctx.fillText(
      `Tsundon't: ${card.waiting.toLocaleString()} still waiting`,
      MARGIN,
      1244,
    );
  }

  return new Promise((resolve, reject) =>
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("Empty card"))),
      "image/png",
    ),
  );
}

/** Three stacks of spines between `top` and a walnut ledge at `bottom`. */
function drawPile(
  ctx: CanvasRenderingContext2D,
  spines: ShareCard["spines"],
  top: number,
  bottom: number,
) {
  const stacks = 3;
  const gap = 28;
  const slot = (CARD_WIDTH - 2 * MARGIN - gap * (stacks - 1)) / stacks;
  const perStack = Math.ceil(spines.length / stacks);
  const height = Math.min(44, (bottom - top) / perStack);
  const edge = height > 6 ? 2 : 0;
  const fontSize = Math.min(20, height * 0.62);
  ctx.textBaseline = "middle";
  ctx.font = `500 ${fontSize}px ${SANS}`;
  spines.forEach(({ name, look }, index) => {
    const x = MARGIN + Math.floor(index / perStack) * (slot + gap);
    const y = bottom - ((index % perStack) + 1) * height;
    const width = slot * (0.86 + look.nudge * 0.08);
    const left = x + look.nudge * (slot - width);
    ctx.fillStyle = look.background;
    ctx.beginPath();
    ctx.roundRect(
      left,
      y + edge,
      width,
      height - edge,
      Math.min(3, height / 4),
    );
    ctx.fill();
    if (fontSize < 9) return;
    ctx.fillStyle = look.ink;
    ctx.fillText(
      fit(ctx, name, width - 24),
      left + 12,
      y + edge + (height - edge) / 2 + 1,
    );
  });
  ctx.textBaseline = "alphabetic";
  const ledge = ctx.createLinearGradient(0, bottom, 0, bottom + 18);
  ledge.addColorStop(0, "#96683c");
  ledge.addColorStop(0.3, "#64422a");
  ledge.addColorStop(1, "#38241a");
  ctx.fillStyle = ledge;
  ctx.fillRect(MARGIN - 24, bottom, CARD_WIDTH - 2 * MARGIN + 48, 18);
}
