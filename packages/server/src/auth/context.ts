import type { AuthUser } from "@tsundo/shared";
import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";

declare module "hono" {
  interface ContextVariableMap {
    /** Set by the auth middleware; absent on anonymous catalog requests. */
    user?: AuthUser;
    /** The session `user` came from, for responses that outlive the request. */
    sessionId?: string;
  }
}

/**
 * The signed-in user's id, for handlers that read or write user data. Fails
 * closed: a route mounted outside the auth gate answers 401.
 */
export function currentUserId(c: Context): string {
  const user = c.get("user");
  if (!user) throw new HTTPException(401, { message: "unauthorized" });
  return user.id;
}
