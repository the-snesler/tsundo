<p align="center">
<img width="512" alt="Tsundo" src="packages/client/public/logo.svg" />
</p>

Tsundo is a media tracker that focuses on the physicality of the media, be it books, movies, or games. It is designed to feel like a personal library for your collection, and to help you keep track of what you own, what you're enjoying, and what you've experienced. Tsundo tracks games (via IGDB), movies and TV shows (via TMDB), and books (via Goodreads).

<img width="3420" height="2148" alt="image" src="https://github.com/user-attachments/assets/a5b3e566-8336-4b39-a873-035937b1f022" />

## Getting Started

```sh
pnpm install
cp .env.example .env   # then fill in your IGDB/TMDB keys
pnpm dev                # client on :5173, server on :3001
```

Optionally, run `pnpm seed` (with the dev server already running) to
populate a demo library.

See [AGENTS.md](./AGENTS.md) for an architecture tour of the codebase.

Visitors can search and view catalog pages without logging in. Your library,
calendar, recommendations, settings, and sync remain private. Login attempts
and anonymous catalog requests are rate limited.

The first visitor sets up the first account. To let friends create their own,
each with a separate library, set `REGISTRATION=open`; see
[accounts](./docs/integrations.md#accounts), which also covers resetting
passwords and deleting accounts. They can also log in through authentik or another
OpenID Connect provider; see
[single sign-on](./docs/integrations.md#single-sign-on).

Settings includes private iCal subscriptions, Apprise release reminders, and
manual or scheduled imports from Trakt, BookOrbit, and Steam. See
[integrations and deployment settings](./docs/integrations.md) for configuration,
import behavior, and service requirements. Recommendations suggest the next
title from your own backlog using your ratings and cached metadata.

Run `pnpm lint`, `pnpm format:check`, `pnpm typecheck`, `pnpm build`, and
`pnpm test` before submitting changes. `pnpm format` applies formatting.

A Docker deployment is also available: `docker compose up --build` builds
the single-container image from the root `Dockerfile`/`docker-compose.yml`;
CI publishes a prebuilt image to GHCR on every push to `main`.
