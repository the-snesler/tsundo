import {
  ssoErrorText,
  type AccountInfo,
  type AuthUser,
  type SsoChoice,
  type SsoStart,
} from "@tsundo/shared";
import {
  abandonSignIns,
  beginSignIn,
  currentSession,
  endSession,
  loseSession,
  startSession,
  type Session,
} from "./session";
import { leaveForSso, type SsoIntent, type SsoReturn } from "./ssoReturn";

const USERNAME_KEY = "tsundo.username";

export interface AuthStatus {
  setupRequired: boolean;
  authenticated: boolean;
  user: AuthUser | null;
  registrationOpen: boolean;
  /** What to call single sign-on; null when the server has none. */
  ssoLabel: string | null;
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

/** Leaves for the sign-in provider, to log in or to link the signed-in account,
 *  which takes its password if it has one. */
export async function startSso(
  intent: SsoIntent,
  currentPassword = "",
): Promise<void> {
  const stillWanted = beginSignIn();
  const request = jsonBody({ intent, currentPassword });
  const start = await readAnswer<SsoStart>(
    await (intent === "link"
      ? authFetch("/api/auth/oidc/start", request)
      : fetch("/api/auth/oidc/start", request)),
  );
  if (!stillWanted()) return;
  // The way back leads there, where this tab's half of the secret is unknown.
  if (start.returnOrigin !== location.origin)
    throw new AuthRequestError(
      400,
      `Single sign-on only works at ${start.returnOrigin}. Open Tsundo there and try again.`,
    );
  leaveForSso(intent, start);
}

function exchangeRequest({ code, verifier, error }: SsoReturn): RequestInit {
  if (!code) throw new AuthRequestError(400, ssoErrorText(error));
  return jsonBody({ code, verifier });
}

/** Completes a login that is back from the provider. Someone without a linked
 *  account gets a choice to make instead of a session, unless the sign-in is no
 *  longer wanted by then. */
export async function finishSsoLogin(
  returned: SsoReturn,
): Promise<SsoChoice | null> {
  const stillWanted = beginSignIn();
  const answer = await readAnswer<TokenResponse | { choose: SsoChoice }>(
    await fetch("/api/auth/oidc/exchange", exchangeRequest(returned)),
  );
  if ("choose" in answer) return stillWanted() ? answer.choose : null;
  await acceptSession(answer, stillWanted);
  return null;
}

/** Links the login that is back from the provider to the signed-in account. */
export async function finishSsoLink(returned: SsoReturn): Promise<void> {
  await readAnswer(
    await authFetch("/api/auth/oidc/exchange", exchangeRequest(returned)),
  );
}

export async function createSsoAccount(
  ticket: string,
  username: string,
): Promise<void> {
  await signIn(() =>
    fetch("/api/auth/oidc/create", jsonBody({ ticket, username })),
  );
}

export async function linkSsoByPassword(
  ticket: string,
  username: string,
  password: string,
): Promise<void> {
  await signIn(() =>
    fetch("/api/auth/oidc/login", jsonBody({ ticket, username, password })),
  );
}

export async function unlinkSso(): Promise<void> {
  await readAnswer(
    await authFetch("/api/auth/oidc/link", { method: "DELETE" }),
  );
}

export async function getAccount(): Promise<AccountInfo> {
  return readAnswer<AccountInfo>(await authFetch("/api/auth/account"));
}

/** Starts the session a credential request answers with, unless it is no longer
 *  wanted by then, or throws. */
async function signIn(request: () => Promise<Response>): Promise<void> {
  const stillWanted = beginSignIn();
  await acceptSession(await readAnswer(await request()), stillWanted);
}

/** The body of an accepted credential request; throws for a refused one. */
async function readAnswer<T = TokenResponse>(res: Response): Promise<T> {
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
  return (await res.json()) as T;
}

async function acceptSession(
  { token, user }: TokenResponse,
  stillWanted: () => boolean,
): Promise<void> {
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
