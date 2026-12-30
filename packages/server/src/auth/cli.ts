import BetterSqlite3 from "better-sqlite3";
import { passwordProblem } from "@tsundo/shared";
import { Kysely, SqliteDialect } from "kysely";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { parseArgs } from "node:util";
import { hasPendingMigrations } from "../db/migrations.js";
import { sqlitePath } from "../db/path.js";
import type { Database } from "../db/types.js";
import {
  deleteAccount,
  findAccount,
  listAccounts,
  resetPassword,
} from "./accounts.js";

const USAGE = `Manage Tsundo accounts. Safe to run while the server is up.

  list-users
  reset-password <username> [--password-stdin]
      Sets a random password and prints it, or reads one from standard input.
      Signs the user out everywhere.
  delete-user <username> --yes
      Deletes the account with its library, feeds, reminders and imports.
      This cannot be undone.`;

/** Something the operator can fix; printed without a stack trace. */
class CliError extends Error {}

export interface CliIo {
  print(line: string): void;
  printError(line: string): void;
  readStdin(): Promise<string>;
}

/** Runs one command and returns the exit code. */
export async function runCli(args: string[], io: CliIo): Promise<number> {
  try {
    let parsed;
    try {
      parsed = parseArgs({
        args,
        allowPositionals: true,
        options: {
          yes: { type: "boolean" },
          "password-stdin": { type: "boolean" },
          help: { type: "boolean", short: "h" },
        },
      });
    } catch (error) {
      throw new CliError(`${(error as Error).message}\n\n${USAGE}`);
    }
    const { values, positionals } = parsed;
    const [command, username, ...rest] = positionals;
    if (values.help) {
      io.print(USAGE);
      return 0;
    }
    const known =
      command === "list-users"
        ? username === undefined
        : (command === "reset-password" || command === "delete-user") &&
          username !== undefined &&
          rest.length === 0;
    if (!known) throw new CliError(USAGE);

    const database = openDatabase();
    try {
      if (await hasPendingMigrations(database))
        throw new CliError(
          "This database is from another version of Tsundo. Start the server once to upgrade it, then try again.",
        );
      if (command === "list-users") {
        await listUsers(database, io);
        return 0;
      }
      const account = await findAccount(database, username!);
      if (!account) throw new CliError(`There is no user "${username}".`);
      if (command === "reset-password") {
        const chosen = values["password-stdin"];
        const password = chosen
          ? (await io.readStdin()).replace(/\r?\n$/, "")
          : randomBytes(12).toString("base64url");
        const problem = passwordProblem(password);
        if (problem) throw new CliError(problem);
        await resetPassword(database, account.id, password);
        io.print(
          `Password reset for ${account.username}, who is now signed out everywhere.`,
        );
        if (!chosen) io.print(`New password: ${password}`);
        const { issuers } = (await listAccounts(database)).find(
          ({ id }) => id === account.id,
        )!;
        if (issuers.length > 0)
          io.print(
            `Their linked login at ${issuers.join(", ")} still works. If it is not theirs, they can unlink it in Settings.`,
          );
        return 0;
      }
      if (!values.yes)
        throw new CliError(
          `This deletes ${account.username} and everything they own, for good. Add --yes to go ahead.`,
        );
      const removed = await deleteAccount(database, account.id);
      io.print(
        `Deleted ${account.username} and ${removed.get("library_items") ?? 0} library rows.`,
      );
      if ((await listAccounts(database)).length === 0)
        io.print(
          "No accounts are left: the next visitor can set up the first one.",
        );
      return 0;
    } finally {
      await database.destroy();
    }
  } catch (error) {
    if (!(error instanceof CliError)) throw error;
    io.printError(error.message);
    return 1;
  }
}

async function listUsers(database: Kysely<Database>, io: CliIo) {
  for (const account of await listAccounts(database)) {
    const signIn =
      [account.hasPassword && "password", account.issuers.length && "sso"]
        .filter(Boolean)
        .join("+") || "no login";
    const created = new Date(account.createdAt).toISOString().slice(0, 10);
    io.print(
      `${account.username}\t${account.isAdmin ? "admin" : "user"}\t${account.items} items\tsince ${created}\t${account.id}\t${signIn}`,
    );
  }
}

/**
 * Its own connection rather than the server's `db`, which would create a
 * missing database and rename a legacy one. SQLite's WAL lets both processes
 * work at once; each waits for the other's writes (5s, the driver's default).
 */
function openDatabase(): Kysely<Database> {
  const path = sqlitePath();
  if (!existsSync(path))
    throw new CliError(
      `No database at ${path}. Set DATA_DIR to the server's data directory.`,
    );
  return new Kysely<Database>({
    dialect: new SqliteDialect({
      database: new BetterSqlite3(path, { fileMustExist: true }),
    }),
  });
}
