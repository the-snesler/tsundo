import type { WatchAvailability, WatchProvider } from "@tsundo/shared";
import { useEffect, useState } from "react";
import IconArrowUpRight from "~icons/tabler/arrow-up-right";
import IconDeviceTv from "~icons/tabler/device-tv";
import { authFetch } from "../../auth";
import { Rail } from "./Rail";
import { browserRegion, offerLabel } from "./watchRegion";

const JUSTWATCH_HOME = "https://www.justwatch.com";

/**
 * "Where to watch": a movie's or show's streaming, rental and purchase
 * offers in the viewer's region, one card per provider. Fetched apart from
 * the detail so it never holds the page up; renders nothing until it
 * loads, and nothing at all when there are no offers or the request fails.
 */
export function WatchRail({
  mediaType,
  tmdbId,
}: {
  mediaType: "movie" | "tv";
  tmdbId: number;
}) {
  const [availability, setAvailability] = useState<WatchAvailability | null>(
    null,
  );

  useEffect(() => {
    setAvailability(null);
    let active = true;
    const region = browserRegion();
    const path = mediaType === "movie" ? "movies" : "tv";
    const query = region ? `?region=${region}` : "";
    void authFetch(`/api/${path}/by-id/${tmdbId}/watch${query}`)
      .then(async (res) => {
        if (!res.ok) return;
        const data = (await res.json()) as WatchAvailability;
        if (active) setAvailability(data);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [mediaType, tmdbId]);

  if (!availability || availability.providers.length === 0) return null;
  return (
    <Rail
      title="Where to watch"
      count={regionName(availability.region)}
      actions={
        // JustWatch's data either way: TMDB licenses its watch providers
        // from JustWatch on condition that they're credited.
        <a
          href={availability.link ?? JUSTWATCH_HOME}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-0.5 text-xs text-faint hover:text-accent"
        >
          Data from JustWatch
          <IconArrowUpRight className="size-3.5" />
        </a>
      }
    >
      {availability.providers.map((provider) => (
        <ProviderCard
          key={provider.id}
          provider={provider}
          fallbackHref={availability.link}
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
      <div className="aspect-square w-full overflow-hidden rounded-xl bg-well ring-1 ring-divider group-hover:ring-accent">
        {provider.logoUrl ? (
          <img
            loading="lazy"
            src={provider.logoUrl}
            alt=""
            className="h-full w-full object-cover"
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center text-faint">
            <IconDeviceTv className="size-8" />
          </div>
        )}
      </div>
      <div className="min-w-0 text-xs leading-snug">
        <p
          className="truncate font-medium text-ink group-hover:text-accent"
          title={provider.name}
        >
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
  const className = "group flex w-24 shrink-0 snap-start flex-col gap-1.5";
  return href ? (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      title={`${provider.name}: ${labels.join(", ")}`}
      className={className}
    >
      {body}
    </a>
  ) : (
    <div className={className}>{body}</div>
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
