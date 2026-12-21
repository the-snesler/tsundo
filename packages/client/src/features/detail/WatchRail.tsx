import type { WatchAvailability, WatchProvider } from "@tsundo/shared";
import { Fragment, useEffect, useState } from "react";
import IconArrowUpRight from "~icons/tabler/arrow-up-right";
import IconDeviceTv from "~icons/tabler/device-tv";
import { authFetch } from "../../auth";
import { Rail } from "./Rail";
import { browserRegion, offerLabel } from "./watchRegion";
import { Tooltip } from "../../components/Tooltip";

const JUSTWATCH_HOME = "https://www.justwatch.com";
/** Placeholder cards while loading: enough to span a phone-width rail. */
const SKELETON_CARDS = 5;
/** Offer lines per placeholder card. Films are usually both rented and
 *  sold by the same stores; shows usually list one way per provider. */
const SKELETON_OFFER_LINES = { movie: 2, tv: 1 } as const;
const CARD_CLASS = "group flex w-20 shrink-0 snap-start flex-col gap-1.5";
/** Logo tile: square, three quarters of the card width. */
const LOGO_CLASS = "size-18 overflow-hidden rounded-xl";

type WatchState =
  | { status: "loading" }
  | { status: "loaded"; availability: WatchAvailability }
  | { status: "failed" };

/**
 * "Where to watch": a movie's or show's streaming, rental and purchase
 * offers in the viewer's region, one card per provider. Fetched apart from
 * the detail so it never holds the page up. While it loads, placeholder
 * cards hold the rail's space so the sections below don't jump; it renders
 * nothing when there are no offers or the request fails.
 */
export function WatchRail({
  mediaType,
  tmdbId,
}: {
  mediaType: "movie" | "tv";
  tmdbId: number;
}) {
  const [state, setState] = useState<WatchState>({ status: "loading" });
  const [region] = useState(browserRegion);

  useEffect(() => {
    setState({ status: "loading" });
    let active = true;
    const path = mediaType === "movie" ? "movies" : "tv";
    const query = region ? `?region=${region}` : "";
    void authFetch(`/api/${path}/by-id/${tmdbId}/watch${query}`)
      .then(async (res) => {
        if (!res.ok) throw new Error(`watch fetch failed: ${res.status}`);
        const availability = (await res.json()) as WatchAvailability;
        if (active) setState({ status: "loaded", availability });
      })
      .catch(() => {
        if (active) setState({ status: "failed" });
      });
    return () => {
      active = false;
    };
  }, [mediaType, tmdbId, region]);

  if (state.status === "failed") return null;
  const availability = state.status === "loaded" ? state.availability : null;
  if (availability && availability.providers.length === 0) return null;
  // The header reads the same before and after loading: the browser's
  // region is known up front (the server's only once it answers).
  const shownRegion = availability?.region ?? region;
  return (
    <Rail
      title="Where to watch"
      count={shownRegion ? regionName(shownRegion) : undefined}
      actions={
        // JustWatch's data either way: TMDB licenses its watch providers
        // from JustWatch on condition that they're credited.
        <a
          href={availability?.link ?? JUSTWATCH_HOME}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-0.5 text-xs text-faint hover:text-accent"
        >
          Data from JustWatch
          <IconArrowUpRight className="size-3.5" />
        </a>
      }
    >
      {availability
        ? availability.providers.map((provider) => (
            <ProviderCard
              key={provider.id}
              provider={provider}
              fallbackHref={availability.link}
            />
          ))
        : Array.from({ length: SKELETON_CARDS }, (_, index) => (
            <ProviderCardSkeleton
              key={index}
              offerLines={SKELETON_OFFER_LINES[mediaType]}
            />
          ))}
    </Rail>
  );
}

function ProviderCard({
  provider,
  fallbackHref,
}: {
  provider: WatchProvider;
  fallbackHref: string | null;
}) {
  const labels = provider.offers.map((offer) => offerLabel(offer));
  const href = provider.url ?? fallbackHref;
  const body = (
    <>
      <div
        className={`${LOGO_CLASS} bg-well ring-1 ring-divider group-hover:ring-accent`}
      >
        {provider.logoUrl ? (
          <img
            loading="lazy"
            src={provider.logoUrl}
            alt=""
            className="h-full w-full object-cover"
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center text-faint">
            <IconDeviceTv className="size-7" />
          </div>
        )}
      </div>
      <div className="min-w-0 text-xs leading-snug">
        <p className="truncate font-medium text-ink group-hover:text-accent">
          {provider.name}
        </p>
        {labels.map((label) => (
          <p key={label} className="truncate text-faint tabular-nums">
            {label}
          </p>
        ))}
      </div>
    </>
  );
  const className = CARD_CLASS;
  return href ? (
    <Tooltip
      content={`${provider.name}: ${labels.join(", ")}`}
      placement="bottom"
    >
      <a
        href={href}
        target="_blank"
        rel="noreferrer"

        className={className}
      >
        {body}
      </a>
    </Tooltip>
  ) : (
    <div className={className}>{body}</div>
  );
}

/** A card's shape with pulsing bars for its logo, name and offer lines.
 *  Each bar sits in a full text line, so the rail is as tall as one whose
 *  cards list `offerLines` offers. */
function ProviderCardSkeleton({ offerLines }: { offerLines: number }) {
  const bar = (width: string) => (
    <p className="flex h-[1.375em] items-center">
      <span className={`h-2.5 ${width} animate-pulse rounded bg-well/70`} />
    </p>
  );
  return (
    <div className={CARD_CLASS} aria-hidden>
      <div className={`${LOGO_CLASS} animate-pulse bg-well/70`} />
      <div className="text-xs leading-snug">
        {bar("w-16")}
        {Array.from({ length: offerLines }, (_, index) => (
          <Fragment key={index}>{bar("w-12")}</Fragment>
        ))}
      </div>
    </div>
  );
}

let regionNames: Intl.DisplayNames | undefined;

function regionName(region: string): string {
  try {
    regionNames ??= new Intl.DisplayNames(undefined, { type: "region" });
    return regionNames.of(region) ?? region;
  } catch {
    return region;
  }
}
