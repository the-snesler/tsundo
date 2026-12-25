import { serve } from "@hono/node-server";
import { existsSync } from "node:fs";
import { createApp } from "./app.js";
import { listAccounts } from "./auth/accounts.js";
import { parseRegistration } from "./auth/index.js";
import { parseOidcConfig } from "./auth/oidc.js";
import { db, initDb } from "./db/index.js";
import { startNotificationWorker } from "./notifications/worker.js";
import { ImportService } from "./imports/service.js";
import { startImportWorker } from "./imports/worker.js";
import { startReleaseRefreshWorker } from "./metadata/releaseWorker.js";
import { startCoverHashWorker } from "./covers/coverHashes.js";

// Deviation from aside: aside assumes envs are pre-exported by the shell or
// Docker tooling. Tsundo's IGDB credentials live in the repo root .env for
// local dev convenience, so load it (if present) before anything reads
// process.env — tried relative to cwd first (Docker's WORKDIR /app), then
// relative to this package (pnpm/turbo dev, cwd = packages/server).
for (const candidate of ["./.env", "../../.env"]) {
  if (existsSync(candidate)) {
    process.loadEnvFile(candidate);
    break;
  }
}

const PORT = Number(process.env.SERVER_PORT ?? process.env.PORT ?? 3001);

// A typo here must not start a server that silently refuses, or takes, sign-ups.
parseRegistration(process.env.REGISTRATION);
const oidc = parseOidcConfig(process.env);

await initDb();

// Whoever only used single sign-on needs a password once it is turned off, or
// moved to another issuer.
for (const { username, hasPassword, issuers } of await listAccounts(db))
  if (!hasPassword && !(oidc && issuers.includes(oidc.issuer)))
    console.warn(
      `User ${JSON.stringify(username)} has no way to log in. Give them a password with the reset-password command.`,
    );

const imports = new ImportService(db);
const stopImports = await startImportWorker(imports);
const stopNotifications = startNotificationWorker();
const stopReleaseRefresh = startReleaseRefreshWorker();
const stopCoverHashes = startCoverHashWorker();
const app = createApp(imports);

const server = serve({ fetch: app.fetch, port: PORT }, (info) => {
  console.log(`tsundo server listening on :${info.port}`);
});

let shuttingDown = false;
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    if (shuttingDown) return;
    shuttingDown = true;
    const workersStopped = Promise.allSettled([
      stopImports(),
      stopNotifications(),
      stopReleaseRefresh(),
      stopCoverHashes(),
    ]);
    // SSE connections otherwise keep server.close() waiting indefinitely.
    // Interrupted imports retain their running marker and recover on restart.
    const deadline = setTimeout(() => {
      if ("closeAllConnections" in server) server.closeAllConnections();
      process.exit(0);
    }, 5000);
    deadline.unref();
    server.close(() => {
      void workersStopped
        .then(() => db.destroy())
        .finally(() => {
          clearTimeout(deadline);
          process.exit(0);
        });
    });
  });
}
