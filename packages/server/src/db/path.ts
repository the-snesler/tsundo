import { join } from "node:path";

/** Where the database file is, for the server and the CLI alike. */
export function sqlitePath(): string {
  const url = process.env.DATABASE_URL;
  if (url && url.startsWith("sqlite://")) {
    return url.slice("sqlite://".length);
  }
  const dataDir = process.env.DATA_DIR ?? "./data";
  return join(dataDir, "tsundo.sqlite");
}
