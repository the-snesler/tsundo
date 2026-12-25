import type { AuthUser } from "@tsundo/shared";
import {
  abandonSignIns,
  beginSignIn,
  currentSession,
  endSession,
  loseSession,
  startSession,
  type Session,
} from "./session";

const USERNAME_KEY = "tsundo.username";

export interface AuthStatus {
  setupRequired: boolean;
  authenticated: boolean;
  user: AuthUser | null;
  registrationOpen: boolean;
}

interface TokenResponse {
  token: string;
  user: AuthUser;
}

/** A refused credential request; `message` is fit to show. */
export class AuthRequestError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export function getRememberedUsername(): string {
  return localStorage.getItem(USERNAME_KEY) ?? "";
}

export async function getAuthStatus(
  session: Session | null,
): Promise<AuthStatus> {
  const headers = new Headers();
  if (session) headers.set("authorization", `Bearer ${session.token}`);
  const res = await fetch("/api/auth/status", { headers });
  if (!res.ok) throw new Error(`status failed: ${res.status}`);
  return res.json() as Promise<AuthStatus>;
}

const jsonBody = (body: object): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

/** Creates the instance's first account. */
export async function setupAccount(
  username: string,
  password: string,
): Promise<void> {
  await signIn(() =>
    fetch("/api/auth/setup", jsonBody({ username, password })),
  );
}

export async function signUpAccount(
  username: string,
  password: string,
): Promise<void> {
  await signIn(() =>
    fetch("/api/auth/signup", jsonBody({ username, password })),
  );
}

export async function loginAccount(
  username: string,
  password: string,
): Promise<void> {
  await signIn(() =>
    fetch("/api/auth/login", jsonBody({ username, password })),
  );
}

export async function logout(): Promise<void> {
  abandonSignIns();
  const session = currentSession();
  if (!session) return;
  const request = authFetch("/api/auth/logout", { method: "POST" }, session);
  endSession(session.token);
  await request.catch(() => {});
}

export async function changePassword(
  currentPassword: string,
  newPassword: string,
): Promise<void> {
  await signIn(() =>
    authFetch("/api/auth/password", jsonBody({ currentPassword, newPassword })),
  );
}

export async function changeUsername(
  currentPassword: string,
  newUsername: string,
): Promise<void> {
  await signIn(() =>
    authFetch("/api/auth/username", jsonBody({ currentPassword, newUsername })),
  );
}

/** Starts the session a credential request answers with, unless it is no longer
 *  wanted by then, or throws. */
async function signIn(request: () => Promise<Response>): Promise<void> {
  const stillWanted = beginSignIn();
  const res = await request();
  if (!res.ok) {
    if (res.status === 429) {
      const retry = res.headers.get("Retry-After");
      throw new AuthRequestError(
        429,
        `Too many attempts. Try again${retry ? ` in ${retry} seconds` : " shortly"}.`,
      );
    }
    const body = (await res.json().catch(() => null)) as {
      error?: string;
    } | null;
    throw new AuthRequestError(
      res.status,
      body?.error ?? `The server answered ${res.status}.`,
    );
  }
  const { token, user } = (await res.json()) as TokenResponse;
  if (!stillWanted()) {
    // Nobody will use this session, so don't leave it open.
    await authFetch(
      "/api/auth/logout",
      { method: "POST" },
      { token, userId: user.id },
    ).catch(() => {});
    return;
  }
  localStorage.setItem(USERNAME_KEY, user.username);
  startSession({ token, userId: user.id });
}

/** The fetch wrapper every `/api/*` call must go through — attaches the
 * session's bearer token and reacts to a lost session. Calling `fetch` directly
 * for anything under `/api/*` silently skips both. Work that belongs to one
 * user and may outlast their session passes that session explicitly. */
export async function authFetch(
  input: RequestInfo | URL,
  init: RequestInit = {},
  session: Session | null = currentSession(),
): Promise<Response> {
  const headers = new Headers(init.headers);
  if (session) headers.set("authorization", `Bearer ${session.token}`);

  const res = await fetch(input, { ...init, headers });
  // Only 401 means "session lost" -> drop the token and bounce to login. A
  // 403 is "authenticated but forbidden", which must not log the user out.
  if (res.status === 401 && session) loseSession(session.token);
  return res;
}
