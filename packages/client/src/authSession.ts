import type { AuthStatus } from "./auth";
import { hasUserId, type Session } from "./session";

export type AuthSessionState = {
  /** What the server last said about itself, when it answered. */
  setupRequired?: boolean;
  registrationOpen?: boolean;
  ssoLabel?: string | null;
} & (
  | { mode: "checking" | "setup" | "guest" | "unreachable" }
  | { mode: "app"; session: Session }
);

/** How often an offline start with an unknown user asks who it is. */
const IDENTIFY_RETRY_MS = 5000;

/** Owns status checks across retries and tab changes. A response can only
 * change the session that requested it; later checks and local sign-in/out
 * actions invalidate earlier responses even when their tokens match. */
export function createAuthSessionMonitor({
  currentSession,
  adoptStoredSession,
  identifySession,
  endSession,
  readStatus,
  stopSync,
  onState,
}: {
  currentSession: () => Session | null;
  adoptStoredSession: () => Session | null;
  identifySession: (token: string, userId: string) => Session;
  endSession: (token: string) => void;
  readStatus: (session: Session | null) => Promise<AuthStatus>;
  stopSync: () => void;
  onState: (state: AuthSessionState) => void;
}) {
  let generation = 0;
  let disposed = false;
  let retry: ReturnType<typeof setTimeout> | undefined;

  function invalidate() {
    generation++;
    clearTimeout(retry);
  }

  async function check({ allowOffline = false } = {}) {
    invalidate();
    const request = generation;
    const session = currentSession();
    const current = () =>
      !disposed &&
      request === generation &&
      currentSession()?.token === session?.token;
    try {
      const status = await readStatus(session);
      if (!current()) return;
      const { setupRequired, registrationOpen, ssoLabel } = status;
      if (status.authenticated && status.user && session) {
        onState({
          mode: "app",
          // The server decides whose session it is, whatever was remembered.
          session:
            session.userId === status.user.id
              ? session
              : identifySession(session.token, status.user.id),
          setupRequired,
          registrationOpen,
          ssoLabel,
        });
      } else {
        if (session) endSession(session.token);
        stopSync();
        onState({
          mode: setupRequired ? "setup" : "guest",
          setupRequired,
          registrationOpen,
          ssoLabel,
        });
      }
    } catch {
      if (!current()) return;
      // Sessions established in this tab can keep their offline library.
      // A token newly received from another tab must validate first.
      if (!allowOffline || !session) {
        onState({ mode: "unreachable" });
        return;
      }
      onState({ mode: "app", session });
      // Nothing syncs until the server has said whose library this is.
      if (!hasUserId(session))
        retry = setTimeout(
          () => void check({ allowOffline: true }),
          IDENTIFY_RETRY_MS,
        );
    }
  }

  /** The stored session may have changed: another tab signed in or out, or
   *  this tab's own session was rejected. */
  async function storageChanged() {
    const before = currentSession();
    const session = adoptStoredSession();
    if (session && session.token === before?.token) {
      // The same sign-in; at most another tab learned whose it is.
      if (session.userId !== before.userId) {
        invalidate();
        onState({ mode: "app", session });
      }
      return;
    }
    invalidate();
    stopSync();
    if (!session) {
      onState({ mode: "guest" });
      return;
    }
    onState({ mode: "checking" });
    await check();
  }

  return {
    check,
    storageChanged,
    invalidate,
    dispose() {
      disposed = true;
      invalidate();
    },
  };
}
