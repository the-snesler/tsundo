import {
  BOOK_LINK_SOURCES,
  IMPORT_SOURCES,
  type BookLinkSource,
  type ImportSource,
} from "@tsundo/shared";
import type { Hono } from "hono";
import { z } from "zod";
import { currentUserId } from "../auth/context.js";
import { ImportService } from "./service.js";

const linkInput = z
  .object({ goodreadsId: z.number().int().positive().safe().nullable() })
  .strict();

export function registerImportRoutes(app: Hono, service: ImportService): void {
  app.get("/api/imports", async (c) =>
    c.json(await service.list(currentUserId(c))),
  );
  // Before `/api/imports/:source`, which would otherwise claim "defaults".
  app.get("/api/imports/defaults", async (c) =>
    c.json(await service.defaults(currentUserId(c))),
  );
  app.put("/api/imports/defaults", async (c) => {
    try {
      return c.json(
        await service.saveDefaults(
          currentUserId(c),
          await c.req.json().catch(() => null),
        ),
      );
    } catch {
      return c.json({ error: "Invalid import defaults" }, 400);
    }
  });
  app.get("/api/imports/:source/links", async (c) => {
    const source = c.req.param("source");
    if (!isLinkSource(source))
      return c.json({ error: "This source has no book matches" }, 404);
    return c.json(await service.listBookLinks(currentUserId(c), source));
  });
  app.put("/api/imports/:source/links/:externalId", async (c) => {
    const source = c.req.param("source");
    if (!isLinkSource(source))
      return c.json({ error: "This source has no book matches" }, 404);
    const parsed = linkInput.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success)
      return c.json({ error: "Enter a Goodreads book ID or null" }, 400);
    const link = await service.setBookLink(
      currentUserId(c),
      source,
      c.req.param("externalId"),
      parsed.data.goodreadsId,
    );
    return link
      ? c.json(link)
      : c.json({ error: "Unknown source book; run an import first" }, 404);
  });
  app.delete("/api/imports/:source/links/:externalId", async (c) => {
    const source = c.req.param("source");
    if (!isLinkSource(source))
      return c.json({ error: "This source has no book matches" }, 404);
    if (
      !(await service.resetBookLink(
        currentUserId(c),
        source,
        c.req.param("externalId"),
      ))
    )
      return c.json({ error: "Unknown source book" }, 404);
    return c.json({ reset: true });
  });
  app.delete("/api/imports/:source", async (c) => {
    const source = c.req.param("source");
    if (!isSource(source))
      return c.json({ error: "Unknown import source" }, 404);
    const userId = currentUserId(c);
    if (service.isPending(userId, source))
      return c.json({ error: "Wait for the current import to finish" }, 409);
    await service.disconnect(userId, source);
    return c.json({ disconnected: true });
  });
  app.put("/api/imports/:source", async (c) => {
    const source = c.req.param("source");
    if (!isSource(source))
      return c.json({ error: "Unknown import source" }, 404);
    try {
      const data = await c.req.json();
      return c.json(await service.save(currentUserId(c), source, data));
    } catch (error) {
      return c.json(
        {
          error:
            error instanceof z.ZodError
              ? "Invalid source configuration"
              : error instanceof Error
                ? error.message
                : "Invalid source configuration",
        },
        400,
      );
    }
  });
  for (const action of ["run", "preview"] as const)
    app.post(`/api/imports/:source/${action}`, async (c) => {
      const source = c.req.param("source");
      if (!isSource(source))
        return c.json({ error: "Unknown import source" }, 404);
      const userId = currentUserId(c);
      const state = (await service.list(userId)).find(
        (row) => row.source === source,
      );
      if (
        !state ||
        state.running ||
        state.previewing ||
        service.isPending(userId, source)
      )
        return c.json({ error: "This source is already being imported" }, 409);
      if (!(state.hasApiKey || state.hasAccessToken))
        return c.json({ error: "Save a source connection first" }, 400);
      // Both can take minutes (throttled IGDB and Goodreads lookups), so
      // they run in the background; the connection reports the outcome.
      void (
        action === "run"
          ? service.run(userId, source)
          : service.preview(userId, source)
      ).catch(() => {});
      return c.json({ accepted: true }, 202);
    });
}

function isLinkSource(value: string): value is BookLinkSource {
  return (BOOK_LINK_SOURCES as readonly string[]).includes(value);
}

function isSource(value: string): value is ImportSource {
  return (IMPORT_SOURCES as readonly string[]).includes(value);
}
