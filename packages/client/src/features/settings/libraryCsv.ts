import {
  itemTitle,
  mergeActivity,
  libraryItemDocSchema,
  renameCompletedDates,
  type LibraryItem,
} from "@tsundo/shared";

const HEADERS = [
  "id",
  "mediaType",
  "sourceId",
  "status",
  "progressFormat",
  "progressValue",
  "platforms",
  "rating",
  "completions",
  "notes",
  "watchedEpisodes",
  "addedAt",
  "activity",
  "excitement",
  "storefront",
  "title",
] as const;

/** Older exports are a prefix of HEADERS: before `title`, before
 *  `storefront`, before `excitement`, and before `activity` too. Missing
 *  trailing columns import as their empty value. */
const MIN_HEADER_COUNT = HEADERS.length - 4;

/** Exports from before schema v10 name the `completions` column (and the
 *  matching activity field) `completedDates`; the values are unchanged. */
const LEGACY_HEADERS: Partial<Record<number, string>> = {
  [HEADERS.indexOf("completions")]: "completedDates",
};

export interface PreparedImport {
  documents: LibraryItem[];
  added: number;
  updated: number;
}

export function exportLibraryCsv(items: readonly LibraryItem[]): string {
  const rows = [...items]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((item) => [
      item.id,
      item.mediaType,
      item.sourceId,
      item.status,
      item.progressFormat,
      item.progressValue == null ? "" : String(item.progressValue),
      JSON.stringify(item.platforms),
      item.rating == null ? "" : String(item.rating),
      JSON.stringify(item.completions),
      item.notes,
      JSON.stringify(item.watchedEpisodes),
      String(item.addedAt),
      JSON.stringify(item.activity),
      item.excitement == null ? "" : String(item.excitement),
      item.storefront ?? "",
      item.title,
    ]);
  return [HEADERS, ...rows]
    .map((row) => row.map(escapeCell).join(","))
    .join("\r\n");
}

export function importLibraryCsv(csv: string): LibraryItem[] {
  const rows = parseCsv(csv.replace(/^\uFEFF/, ""));
  if (rows.length === 0) throw new Error("The CSV file is empty.");
  const headers = rows[0];
  if (
    !headers ||
    headers.length < MIN_HEADER_COUNT ||
    headers.length > HEADERS.length ||
    headers.some(
      (cell, index) =>
        cell !== HEADERS[index] && cell !== LEGACY_HEADERS[index],
    )
  ) {
    throw new Error(`Expected header: ${HEADERS.join(",")}`);
  }
  if (rows.length === 1) throw new Error("The CSV file has no library items.");

  const seen = new Set<string>();
  return rows.slice(1).map((row, index) => {
    const rowNumber = index + 2;
    if (row.length !== headers.length) {
      throw new Error(`Row ${rowNumber}: expected ${headers.length} columns.`);
    }
    const [
      id,
      mediaType,
      sourceId,
      status,
      progressFormat,
      progressValue,
      platforms,
      rating,
      completions,
      notes,
      watchedEpisodes,
      addedAt,
      activity,
      excitement,
      storefront,
      title,
    ] = row as [string, ...string[]];
    if (seen.has(id)) throw new Error(`Row ${rowNumber}: duplicate id ${id}.`);
    seen.add(id);
    if (id !== `${mediaType}:${sourceId}`) {
      throw new Error(
        `Row ${rowNumber}: id does not match mediaType/sourceId.`,
      );
    }

    try {
      const parsed = libraryItemDocSchema.parse({
        id,
        mediaType,
        sourceId,
        // Unknown ("") in older exports: the stored title, or the server's,
        // fills it (see prepareLibraryImport).
        title: itemTitle(title),
        status,
        progressFormat,
        progressValue: nullableNumber(progressValue),
        platforms: JSON.parse(platforms),
        rating: nullableNumber(rating),
        excitement: nullableNumber(excitement ?? ""),
        storefront: storefront || null,
        completions: JSON.parse(completions),
        notes,
        watchedEpisodes: JSON.parse(watchedEpisodes),
        addedAt: requiredNumber(addedAt),
        activity: activity
          ? renameCompletedDates({ activity: JSON.parse(activity) }).activity
          : [],
        updatedAt: 1,
        _deleted: false,
      });
      const { _deleted: _, ...item } = parsed;
      return item;
    } catch (error) {
      const message = error instanceof Error ? error.message : "invalid data";
      throw new Error(`Row ${rowNumber}: ${message}`, { cause: error });
    }
  });
}

export function prepareLibraryImport(
  imported: readonly LibraryItem[],
  existing: ReadonlyMap<string, LibraryItem>,
  now = Date.now(),
): PreparedImport {
  let added = 0;
  let updated = 0;
  const documents = imported.map((item) => {
    const current = existing.get(item.id);
    if (current) updated += 1;
    else added += 1;
    return {
      ...item,
      title: item.title || current?.title || "",
      activity: mergeActivity(current?.activity ?? [], item.activity),
      addedAt: current ? Math.min(current.addedAt, item.addedAt) : item.addedAt,
      updatedAt: now,
    };
  });
  return { documents, added, updated };
}

function escapeCell(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

function nullableNumber(value: string): number | null {
  return value === "" ? null : requiredNumber(value);
}

function requiredNumber(value: string): number {
  const parsed = Number(value);
  if (value.trim() === "" || !Number.isFinite(parsed)) {
    throw new Error(`invalid number ${JSON.stringify(value)}`);
  }
  return parsed;
}

function parseCsv(csv: string): string[][] {
  if (csv === "") return [];
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let afterQuote = false;

  for (let i = 0; i < csv.length; i += 1) {
    const char = csv[i];
    if (quoted) {
      if (char === '"') {
        if (csv[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          quoted = false;
          afterQuote = true;
        }
      } else {
        cell += char;
      }
      continue;
    }

    if (afterQuote && char !== "," && char !== "\r" && char !== "\n") {
      throw new Error("Invalid character after a closing quote.");
    }
    if (char === '"') {
      if (cell !== "") throw new Error("Unexpected quote in an unquoted cell.");
      quoted = true;
    } else if (char === ",") {
      row.push(cell);
      cell = "";
      afterQuote = false;
    } else if (char === "\r" || char === "\n") {
      if (char === "\r" && csv[i + 1] === "\n") i += 1;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
      afterQuote = false;
    } else {
      cell += char;
    }
  }
  if (quoted) throw new Error("Unclosed quoted cell.");
  if (row.length > 0 || cell !== "" || !/[\r\n]$/.test(csv)) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}
