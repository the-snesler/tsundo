import { useEffect, useState } from "react";
import { Link } from "react-router";
import IconDownload from "~icons/tabler/download";
import IconShare from "~icons/tabler/share-2";
import type { CardMeta } from "../media/useLibraryData";
import type { Slide } from "./buildTsundone";
import { CARD_HEIGHT, CARD_WIDTH, drawShareCard } from "./shareCard";
import { spineLook } from "./spines";

export function ShareSlide({
  slide,
  cards,
  year,
}: {
  slide: Extract<Slide, { kind: "share" }>;
  cards: ReadonlyMap<string, CardMeta>;
  year: number;
}) {
  const [showPile, setShowPile] = useState(false);
  const [image, setImage] = useState<{ file: File; url: string } | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    let url: string | null = null;
    drawShareCard({
      year,
      spines: slide.finishes.map((finish) => ({
        name: finish.name,
        look: spineLook(finish.item.id, cards.get(finish.item.id)?.coverHash),
      })),
      byMedia: slide.byMedia,
      favourites: slide.favourites,
      waiting: showPile ? slide.waiting : null,
    })
      .then((blob) => {
        if (!active) return;
        url = URL.createObjectURL(blob);
        const file = new File([blob], `tsundone-${year}.png`, {
          type: "image/png",
        });
        setImage({ file, url });
        setFailed(false);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [slide, cards, year, showPile]);

  const canShare =
    image !== null && !!navigator.canShare?.({ files: [image.file] });
  const button =
    "flex items-center gap-2 rounded px-4 py-2 text-sm font-medium";

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-5 md:flex-row md:items-center md:gap-12">
      <div className="flex flex-col gap-4 md:flex-1">
        <h1 className="font-display text-4xl leading-[1.05] font-semibold tracking-tight text-balance text-ink md:text-6xl">
          That&rsquo;s {year}, shelved.
        </h1>
        {slide.waiting > 0 && (
          <label className="flex items-center gap-2 text-sm text-muted">
            <input
              type="checkbox"
              checked={showPile}
              onChange={(event) => setShowPile(event.target.checked)}
              className="size-4 accent-accent"
            />
            Confess to the {slide.waiting.toLocaleString()} still waiting
          </label>
        )}
        <div className="flex flex-wrap items-center gap-2">
          {image && (
            <a
              href={image.url}
              download={image.file.name}
              className={`${button} bg-accent text-accent-ink hover:brightness-110`}
            >
              <IconDownload className="size-5" aria-hidden />
              Save image
            </a>
          )}
          {canShare && (
            <button
              type="button"
              // Rejects when the share sheet is dismissed.
              onClick={() =>
                void navigator.share({ files: [image.file] }).catch(() => {})
              }
              className={`${button} bg-well text-ink hover:text-accent`}
            >
              <IconShare className="size-5" aria-hidden />
              Share
            </button>
          )}
          <Link to="/" className={`${button} text-muted hover:text-accent`}>
            Back to the shelf
          </Link>
        </div>
        {failed && (
          <p className="text-sm text-danger">
            The card couldn&rsquo;t be drawn in this browser.
          </p>
        )}
      </div>
      <div className="flex min-h-0 flex-1 justify-center md:h-full">
        {image && (
          <img
            src={image.url}
            width={CARD_WIDTH}
            height={CARD_HEIGHT}
            alt={`Tsundone ${year}: ${slide.finishes.length} finished`}
            className="h-auto max-h-full w-auto max-w-full self-center rounded-lg object-contain shadow-2xl"
          />
        )}
      </div>
    </div>
  );
}
