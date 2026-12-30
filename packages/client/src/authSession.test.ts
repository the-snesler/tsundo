import { afterEach, describe, expect, it, vi } from "vitest";
import type { AuthStatus } from "./auth";
import { createAuthSessionMonitor, type AuthSessionState } from "./authSession";

interface Stored {
  token: string;
  userId: string | null;
}
const as = (token: string, userId: string | null = "owner"): Stored => ({
  token,
  userId,
});

function session(initial: Stored | null = as("old-token")) {
  let current = initial;
  let stored = initial;
  let state: AuthSessionState = initial
    ? { mode: "app", session: initial }
    : { mode: "guest" };
  const requests: (ReturnType<typeof Promise.withResolvers<AuthStatus>> & {
    token: string | undefined;
  })[] = [];
  const stopSync = vi.fn();
  const endSession = vi.fn((token: string) => {
    if (current?.token === token) current = null;
    if (stored?.token === token) stored = null;
  });
  const monitor = createAuthSessionMonitor({
    currentSession: () => current,
    adoptStoredSession: () => (current = stored),
    identifySession: (token, userId) => {
      const session = { token, userId };
      if (current?.token === token) current = session;
      if (stored?.token === token) stored = session;
      return session;
    },
    readStatus: (session) => {
      const request = Promise.withResolvers<AuthStatus>();
      requests.push({ ...request, token: session?.token });
      return request.promise;
    },
    endSession,
    stopSync,
    onState: (next) => {
      state = next;
    },
  });
  return {
    monitor,
    requests,
    stopSync,
    endSession,
    /** A sign-in or out in this tab. */
    replaceToken(next: string | null) {
      current = stored = next ? as(next) : null;
    },
    /** One in another tab, which this one hears of by a storage event. */
    storeElsewhere(next: Stored | null) {
      stored = next;
    },
    get token() {
      return current?.token ?? null;
    },
    get state() {
      return state;
    },
    /** Whose library is on screen. */
    get shown() {
      return state.mode === "app" ? state.session.userId : undefined;
    },
  };
}

const signedInAs = (id: string): AuthStatus => ({
  authenticated: true,
  setupRequired: false,
  registrationOpen: false,
  ssoLabel: null,
  user: { id, username: id, isAdmin: false },
});
const valid = signedInAs("owner");
const invalid: AuthStatus = {
  authenticated: false,
  setupRequired: false,
  registrationOpen: false,
  ssoLabel: null,
  user: null,
};

describe("session checks across sign-in, logout and retries", () => {
  it("ignores a rejected old token after a same-tab password change or new login", async () => {
    const owner = session();
    const checking = owner.monitor.check();
    owner.replaceToken("replacement-token");
    owner.requests[0].resolve(invalid);
    await checking;
    expect(owner.token).toBe("replacement-token");
    expect(owner.state.mode).toBe("app");
    expect(owner.endSession).not.toHaveBeenCalled();
  });

  it("keeps the newer retry result when a previous check arrives later", async () => {
    const owner = session();
    const previous = owner.monitor.check();
    const retry = owner.monitor.check();
    owner.requests[1].resolve(valid);
    await retry;
    owner.requests[0].resolve(invalid);
    await previous;
    expect(owner.token).toBe("old-token");
    expect(owner.state.mode).toBe("app");
    expect(owner.endSession).not.toHaveBeenCalled();
  });

  it("does not reopen the owner app when an in-flight check finishes after logout", async () => {
    const owner = session();
    const checking = owner.monitor.check();
    owner.storeElsewhere(null);
    await owner.monitor.storageChanged();
    expect(owner.state.mode).toBe("guest");
    expect(owner.stopSync).toHaveBeenCalledOnce();
    owner.requests[0].resolve(valid);
    await checking;
    expect(owner.state.mode).toBe("guest");
  });

  it("invalidates pending checks when the user explicitly leaves sign-in", async () => {
    const owner = session(null);
    const checking = owner.monitor.check();
    owner.monitor.invalidate();
    owner.requests[0].resolve({
      authenticated: false,
      setupRequired: true,
      registrationOpen: false,
      ssoLabel: null,
      user: null,
    });
    await checking;
    expect(owner.state.mode).toBe("guest");
    expect(owner.endSession).not.toHaveBeenCalled();
  });
});

describe("cross-tab token transitions", () => {
  it("stops sync immediately and validates a token received from another tab", async () => {
    const owner = session(null);
    owner.storeElsewhere(as("another-tab-token"));
    const checking = owner.monitor.storageChanged();
    expect(owner.stopSync).toHaveBeenCalledOnce();
    expect(owner.state.mode).toBe("checking");
    owner.requests[0].resolve(valid);
    await checking;
    expect(owner.state.mode).toBe("app");
    expect(owner.token).toBe("another-tab-token");
  });

  it("removes an invalid token received from another tab", async () => {
    const owner = session();
    owner.storeElsewhere(as("revoked-token"));
    const checking = owner.monitor.storageChanged();
    expect(owner.state.mode).toBe("checking");
    owner.requests[0].resolve(invalid);
    await checking;
    expect(owner.state.mode).toBe("guest");
    expect(owner.token).toBeNull();
  });

  it("finishes validation when a same-tab credential change replaces a token being checked", async () => {
    const owner = session(null);
    owner.storeElsewhere(as("another-tab-token"));
    const earlier = owner.monitor.storageChanged();
    owner.replaceToken("password-change-token");
    const replacement = owner.monitor.check({ allowOffline: true });
    owner.requests[1].resolve(valid);
    await replacement;
    owner.requests[0].resolve(invalid);
    await earlier;
    expect(owner.state.mode).toBe("app");
    expect(owner.token).toBe("password-change-token");
    expect(owner.endSession).not.toHaveBeenCalled();
  });

  it("preserves initial offline access but requires validation of a new cross-tab token", async () => {
    const owner = session();
    const initial = owner.monitor.check({ allowOffline: true });
    owner.requests[0].reject(new Error("offline"));
    await initial;
    expect(owner.state.mode).toBe("app");
    owner.storeElsewhere(as("another-tab-token"));
    const added = owner.monitor.storageChanged();
    owner.requests[1].reject(new Error("offline"));
    await added;
    expect(owner.state.mode).toBe("unreachable");
  });

  it("does not apply an old token's validation after another tab removes it", async () => {
    const owner = session(null);
    owner.storeElsewhere(as("another-tab-token"));
    const checking = owner.monitor.storageChanged();
    owner.storeElsewhere(null);
    await owner.monitor.storageChanged();
    owner.requests[0].resolve(valid);
    await checking;
    expect(owner.state.mode).toBe("guest");
    expect(owner.token).toBeNull();
  });

  it("does not mutate a session after its App instance unmounts", async () => {
    const owner = session();
    const checking = owner.monitor.check();
    owner.monitor.dispose();
    owner.requests[0].resolve(invalid);
    await checking;
    expect(owner.endSession).not.toHaveBeenCalled();
    expect(owner.token).toBe("old-token");
  });
});

describe("switching users", () => {
  it("shows another tab's user only once the server vouches for them", async () => {
    const tab = session(as("alice-token", "alice"));
    tab.storeElsewhere(as("bob-token", "bob"));
    const checking = tab.monitor.storageChanged();
    expect(tab.stopSync).toHaveBeenCalledOnce();
    expect(tab.state.mode).toBe("checking");
    expect(tab.requests[0].token).toBe("bob-token");
    tab.requests[0].resolve(signedInAs("bob"));
    await checking;
    expect(tab.shown).toBe("bob");
  });

  it("ignores the old user's late status after a sign-in here", async () => {
    const tab = session(as("alice-token", "alice"));
    const late = tab.monitor.check({ allowOffline: true });
    tab.replaceToken("bob-token");
    tab.monitor.invalidate();
    tab.requests[0].resolve(signedInAs("alice"));
    await late;
    expect(tab.token).toBe("bob-token");
    expect(tab.state).toMatchObject({ session: { token: "alice-token" } });
  });

  it("goes by the server when the remembered user is wrong", async () => {
    const tab = session(as("token", "alice"));
    const checking = tab.monitor.check({ allowOffline: true });
    tab.requests[0].resolve(signedInAs("bob"));
    await checking;
    expect(tab.shown).toBe("bob");
  });

  it("falls back to the stored user when its own session is rejected", async () => {
    const tab = session(as("alice-token", "alice"));
    tab.storeElsewhere(as("bob-token", "bob"));
    tab.endSession("alice-token");
    const checking = tab.monitor.storageChanged();
    tab.requests[0].resolve(signedInAs("bob"));
    await checking;
    expect(tab.shown).toBe("bob");
  });
});

describe("a session from before user ids were remembered", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("takes its user from the server", async () => {
    const tab = session(as("token", null));
    const checking = tab.monitor.check({ allowOffline: true });
    tab.requests[0].resolve(signedInAs("random-id"));
    await checking;
    expect(tab.shown).toBe("random-id");
  });

  it("stays unknown while offline, and asks until it is answered", async () => {
    vi.useFakeTimers();
    const tab = session(as("token", null));
    const checking = tab.monitor.check({ allowOffline: true });
    tab.requests[0].reject(new Error("offline"));
    await checking;
    // Shown, but App only syncs a session with a user id.
    expect(tab.state).toMatchObject({ mode: "app", session: { userId: null } });
    await vi.advanceTimersByTimeAsync(5000);
    tab.requests[1].reject(new Error("offline"));
    await vi.advanceTimersByTimeAsync(5000);
    tab.requests[2].resolve(signedInAs("random-id"));
    await vi.advanceTimersByTimeAsync(0);
    expect(tab.shown).toBe("random-id");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(tab.requests).toHaveLength(3);
  });

  it("learns its user from another tab without starting over", async () => {
    const tab = session(as("token", null));
    tab.storeElsewhere(as("token", "alice"));
    await tab.monitor.storageChanged();
    expect(tab.shown).toBe("alice");
    expect(tab.stopSync).not.toHaveBeenCalled();
    expect(tab.requests).toHaveLength(0);
  });
});
