import { useEffect, useState } from "react";
import { Link } from "react-router";
import IconX from "~icons/tabler/x";
import type { TsundoDatabase } from "../../db/database";
import { scopedKey, type UserScope } from "../../userScope";
import { editionYears, parcelYear } from "./edition";

const dismissedKey = (scope: UserScope) =>
  scopedKey(scope, "tsundone-dismissed");

/** The wrapped edition on the Home shelf, December 26 to January 31. */
export function Parcel({
  db,
  scope,
  today,
}: {
  db: TsundoDatabase;
  scope: UserScope;
  today: string;
}) {
  const year = parcelYear(today);
  const [ready, setReady] = useState(false);
  const [dismissed, setDismissed] = useState(() =>
    localStorage.getItem(dismissedKey(scope)),
  );
  const wanted = year !== null && dismissed !== String(year);

  // Home's own data leaves finished titles out, so look them up, but only
  // while a parcel could show.
  useEffect(() => {
    if (!wanted) return;
    const sub = db.library_items
      .find()
      .$.subscribe((items) => setReady(editionYears(items).includes(year)));
    return () => sub.unsubscribe();
  }, [db, wanted, year]);

  if (!wanted || !ready) return null;
  return (
    <div className="parcel relative">
      <Link
        to={`/tsundone/${year}`}
        className="flex items-center py-5 pr-14 pl-28 sm:pl-36"
      >
        <span className="flex flex-col">
          <span className="font-display text-2xl leading-tight font-semibold">
            Tsundone {year}
          </span>
          <span className="text-sm">
            Your year, wrapped. Contents: the pile.
          </span>
        </span>
      </Link>
      <button
        type="button"
        aria-label="Put the parcel away"
        title="Put it away (it stays in the Logbook)"
        onClick={() => {
          localStorage.setItem(dismissedKey(scope), String(year));
          setDismissed(String(year));
        }}
        className="absolute top-2 right-2 rounded p-1.5 opacity-60 hover:opacity-100"
      >
        <IconX className="size-4" />
      </button>
    </div>
  );
}
