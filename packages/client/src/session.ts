/**
 * The signed-in session: a token together with the user it belongs to.
 *
 * The two are stored as one value, so no tab can ever read one user's token
 * with another's id. localStorage is shared by all tabs, but what a tab uses is
 * its own copy, changed only by signing in or out in that tab or when `App`
 * adopts a change made in another one. Until then a tab keeps acting as the
 * user whose library it shows, however long the storage event takes to arrive.
 */
export interface Session {
  readonly token: string;
  /** Null for a session from before the app remembered ids, until the server
   *  has been asked. */
  readonly userId: string | null;
}

export interface UserSession extends Session {
  readonly userId: string;
}

export const SESSION_KEY = "tsundo.session";
const STARTED_EVENT = "tsundo-session-started";
const LOST_EVENT = "tsundo-auth-lost";

let current: Session | null | undefined;
/** Counts the deliberate changes of who is signed in; see {@link beginSignIn}. */
let changes = 0;

export function hasUserId(session: Session): session is UserSession {
  return session.userId !== null;
}

function storedSession(): Session | null {
  try {
    const value = JSON.parse(
      localStorage.getItem(SESSION_KEY) ?? "null",
    ) as Partial<Session> | null;
    if (typeof value?.token !== "string" || !value.token) return null;
    return {
      token: value.token,
      userId:
        typeof value.userId === "string" && value.userId ? value.userId : null,
    };
  } catch {
    return null;
  }
}

function store(session: Session): void {
  localStorage.setItem(SESSION_KEY, JSON.stringify(session));
}

/** This tab's session. */
export function currentSession(): Session | null {
  if (current === undefined) current = storedSession();
  return current;
}

/** Switches this tab to whatever session is stored now. */
export function adoptStoredSession(): Session | null {
  const stored = storedSession();
  if (stored && stored.token !== current?.token) changes++;
  current = stored;
  return current;
}

/**
 * Call before a request that may answer with a new session. The returned check
 * says whether that session is still wanted once the answer is in: not after
 * the user logged out or left the form, nor once someone else signed in. A
 * session merely lost doesn't count, because changing a password revokes the
 * old token, which background requests can notice before the new one arrives.
 */
export function beginSignIn(): () => boolean {
  const before = currentSession()?.token;
  const at = changes;
  return () => {
    const stored = storedSession();
    return changes === at && (!stored || stored.token === before);
  };
}

/** The user no longer wants whatever sign-in is still being answered. */
export function abandonSignIns(): void {
  changes++;
}

/** Signs this tab in, and through storage events the others. */
export function startSession(session: UserSession): void {
  changes++;
  current = session;
  store(session);
  window.dispatchEvent(new Event(STARTED_EVENT));
}

/** Records who the server says a token belongs to. */
export function identifySession(token: string, userId: string): UserSession {
  const session = { token, userId };
  if (current?.token === token) current = session;
  if (storedSession()?.token === token) store(session);
  return session;
}

/** Forgets a session, leaving alone any other that has replaced it. */
export function endSession(token: string): void {
  if (currentSession()?.token === token) current = null;
  if (storedSession()?.token === token) localStorage.removeItem(SESSION_KEY);
}

/** Ends a session the server has rejected. */
export function loseSession(token: string): void {
  const wasCurrent = currentSession()?.token === token;
  endSession(token);
  if (wasCurrent) window.dispatchEvent(new Event(LOST_EVENT));
}

function listen(event: string, handler: () => void): () => void {
  window.addEventListener(event, handler);
  return () => window.removeEventListener(event, handler);
}

export const onSessionLost = (handler: () => void) =>
  listen(LOST_EVENT, handler);

/** A sign-in or a credential change in this tab. */
export const onSessionStarted = (handler: () => void) =>
  listen(STARTED_EVENT, handler);

/** Another tab changed the stored session. A null key is localStorage.clear().
 *  A page restored from the back/forward cache missed any such events. */
export function onStoredSessionChange(handler: () => void): () => void {
  const onStorage = (event: StorageEvent) => {
    if (
      event.storageArea === localStorage &&
      (event.key === SESSION_KEY || event.key === null)
    )
      handler();
  };
  const onPageShow = (event: PageTransitionEvent) => {
    if (event.persisted) handler();
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener("pageshow", onPageShow);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener("pageshow", onPageShow);
  };
}
