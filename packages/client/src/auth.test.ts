import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AuthRequestError,
  authFetch,
  changePassword,
  finishSsoLogin,
  loginAccount,
  logout,
  signUpAccount,
} from "./auth";
import {
  abandonSignIns,
  adoptStoredSession,
  currentSession,
  identifySession,
  loseSession,
  onSessionLost,
  onSessionStarted,
  onStoredSessionChange,
  SESSION_KEY,
  startSession,
} from "./session";

beforeEach(() => {
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  });
  vi.stubGlobal("window", new EventTarget());
  adoptStoredSession();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const setAuthToken = (token: string, userId = "owner") =>
  startSession({ token, userId });
const getAuthToken = () => currentSession()?.token ?? null;
/** Another tab writes storage; this one has not heard of it yet. */
const storeElsewhere = (session: object | null) =>
  session
    ? localStorage.setItem(SESSION_KEY, JSON.stringify(session))
    : localStorage.removeItem(SESSION_KEY);
const sentToken = (fetch: ReturnType<typeof vi.fn>, call = 0) =>
  new Headers((fetch.mock.calls[call][1] as RequestInit).headers).get(
    "authorization",
  );

describe("catalog authentication", () => {
  it("attaches the owner bearer token", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response("ok"));
    vi.stubGlobal("fetch", fetch);
    setAuthToken("owner-token");
    await authFetch("/api/games/search?q=portal");
    const options = fetch.mock.calls[0][1] as RequestInit;
    expect(new Headers(options.headers).get("authorization")).toBe(
      "Bearer owner-token",
    );
  });

  it("does not trigger session loss for an anonymous request", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(null, { status: 401 })),
    );
    const lost = vi.fn();
    onSessionLost(lost);
    await authFetch("/api/settings");
    expect(lost).not.toHaveBeenCalled();
  });

  it("clears and announces an invalid current owner session", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(null, { status: 401 })),
    );
    const lost = vi.fn();
    onSessionLost(lost);
    setAuthToken("expired");
    await authFetch("/api/settings");
    expect(getAuthToken()).toBeNull();
    expect(lost).toHaveBeenCalledOnce();
  });

  it("keeps a newer session when an older request later returns 401", async () => {
    const pending = Promise.withResolvers<Response>();
    vi.stubGlobal("fetch", vi.fn().mockReturnValue(pending.promise));
    setAuthToken("old-token");
    const request = authFetch("/api/settings");
    setAuthToken("new-token");
    pending.resolve(new Response(null, { status: 401 }));
    await request;
    expect(getAuthToken()).toBe("new-token");
  });

  it("logs out locally immediately and preserves a subsequent login", async () => {
    const pending = Promise.withResolvers<Response>();
    const fetch = vi.fn().mockReturnValue(pending.promise);
    vi.stubGlobal("fetch", fetch);
    setAuthToken("old-token");
    const request = logout();
    expect(getAuthToken()).toBeNull();
    expect(
      new Headers((fetch.mock.calls[0][1] as RequestInit).headers).get(
        "authorization",
      ),
    ).toBe("Bearer old-token");
    setAuthToken("new-token");
    pending.resolve(new Response(null, { status: 200 }));
    await request;
    expect(getAuthToken()).toBe("new-token");
  });

  it("reports the retry time after login throttling", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          new Response(null, { status: 429, headers: { "Retry-After": "60" } }),
        ),
    );
    const request = loginAccount("owner", "password");
    await expect(request).rejects.toBeInstanceOf(AuthRequestError);
    await expect(request).rejects.toThrow("Try again in 60 seconds");
    expect(getAuthToken()).toBeNull();
  });

  it("announces same-tab token replacement after the new token is readable", () => {
    const observed: (string | null)[] = [];
    const removeListener = onSessionStarted(() =>
      observed.push(getAuthToken()),
    );
    setAuthToken("old-token");
    setAuthToken("replacement-token");
    removeListener();
    setAuthToken("later-token");
    expect(observed).toEqual(["old-token", "replacement-token"]);
  });

  it("observes cross-tab token changes and storage clearing, excluding unrelated storage", () => {
    const changed = vi.fn();
    const removeListener = onStoredSessionChange(changed);
    function storage(key: string | null, storageArea: unknown = localStorage) {
      const event = new Event("storage");
      Object.defineProperties(event, {
        key: { value: key },
        storageArea: { value: storageArea },
      });
      window.dispatchEvent(event);
    }
    storage("tsundo.username");
    storage("tsundo.session", {});
    expect(changed).not.toHaveBeenCalled();
    storage("tsundo.session");
    storage(null);
    expect(changed).toHaveBeenCalledTimes(2);
    removeListener();
    storage("tsundo.session");
    expect(changed).toHaveBeenCalledTimes(2);
  });
});

describe("a session belongs to its tab", () => {
  const alice = { token: "alice-token", userId: "alice" };
  const bob = { token: "bob-token", userId: "bob" };

  it("keeps acting as its own user until it adopts another tab's sign-in", async () => {
    const fetch = vi.fn().mockImplementation(async () => new Response("ok"));
    vi.stubGlobal("fetch", fetch);
    startSession(alice);
    storeElsewhere(bob);
    await authFetch("/api/settings", { method: "PATCH" });
    expect(sentToken(fetch)).toBe("Bearer alice-token");
    expect(adoptStoredSession()).toEqual(bob);
    await authFetch("/api/settings");
    expect(sentToken(fetch, 1)).toBe("Bearer bob-token");
  });

  it("does not sign out another tab's user when its own session ends", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockImplementation(async () => new Response(null, { status: 401 })),
    );
    const lost = vi.fn();
    onSessionLost(lost);
    startSession(alice);
    storeElsewhere(bob);
    await authFetch("/api/settings");
    expect(lost).toHaveBeenCalledOnce();
    expect(currentSession()).toBeNull();
    expect(adoptStoredSession()).toEqual(bob);
  });

  it("sends an explicit session whoever is signed in, without ending theirs", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValue(new Response(null, { status: 401 }));
    vi.stubGlobal("fetch", fetch);
    startSession(bob);
    await authFetch("/api/x", {}, alice);
    expect(sentToken(fetch)).toBe("Bearer alice-token");
    expect(currentSession()).toEqual(bob);
  });

  it("records an id only for the token it was asked about", () => {
    startSession(alice);
    storeElsewhere(bob);
    identifySession("alice-token", "alice-2");
    expect(currentSession()?.userId).toBe("alice-2");
    expect(adoptStoredSession()).toEqual(bob);
  });

  it("ignores a malformed stored session", () => {
    for (const value of ["{", "null", "[]", '"x"', '{"userId":"bob"}']) {
      localStorage.setItem(SESSION_KEY, value);
      expect(adoptStoredSession()).toBeNull();
    }
  });
});

describe("credential requests", () => {
  const user = { id: "u1", username: "Eve", isAdmin: false };

  it("starts the session of whoever the server says signed in", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockImplementation(async () => Response.json({ token: "t", user })),
    );
    await signUpAccount("eve", "long-enough");
    expect(currentSession()).toEqual({ token: "t", userId: "u1" });
    await changePassword("long-enough", "longer-still");
    expect(currentSession()).toEqual({ token: "t", userId: "u1" });
  });

  it("passes on the server's reason for a refusal", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(Response.json({ error: "Taken." }, { status: 409 })),
    );
    await expect(signUpAccount("eve", "long-enough")).rejects.toThrow("Taken.");
    expect(currentSession()).toBeNull();
  });

  describe("answered late", () => {
    const eve = { token: "eve-old", userId: "u1" };
    const bob = { token: "bob-token", userId: "bob" };
    /** A password change by Eve that the server has yet to answer. */
    function changing() {
      const pending = Promise.withResolvers<Response>();
      const fetch = vi.fn(async (url: string) =>
        url.endsWith("/password") ? pending.promise : new Response("{}"),
      );
      vi.stubGlobal("fetch", fetch);
      startSession(eve);
      const request = changePassword("long-enough", "longer-still");
      return {
        fetch,
        answer: async () => {
          pending.resolve(Response.json({ token: "eve-new", user }));
          await request;
        },
      };
    }

    it.each([
      ["the user logged out", () => logout(), null],
      ["someone else signed in here", () => startSession(bob), bob],
      ["someone else signed in in another tab", () => storeElsewhere(bob), bob],
      [
        "someone else's sign-in was adopted",
        () => {
          storeElsewhere(bob);
          adoptStoredSession();
        },
        bob,
      ],
    ])("is discarded and revoked when %s", async (_when, act, expected) => {
      const { fetch, answer } = changing();
      await act();
      await answer();
      expect(adoptStoredSession()).toEqual(expected);
      expect(fetch.mock.lastCall![0]).toBe("/api/auth/logout");
      expect(sentToken(fetch, fetch.mock.calls.length - 1)).toBe(
        "Bearer eve-new",
      );
    });

    it("still signs in when only the revoked old token was rejected", async () => {
      const { answer } = changing();
      loseSession(eve.token);
      adoptStoredSession();
      await answer();
      expect(currentSession()).toEqual({ token: "eve-new", userId: "u1" });
    });

    it("offers no first-login choice once another tab signed in", async () => {
      const pending = Promise.withResolvers<Response>();
      vi.stubGlobal("fetch", vi.fn().mockReturnValue(pending.promise));
      const finish = finishSsoLogin({
        intent: "login",
        code: "code",
        verifier: "verifier",
        error: "expired",
      });
      storeElsewhere(bob);
      adoptStoredSession();
      pending.resolve(
        Response.json({ choose: { ticket: "t", label: "SSO", username: "" } }),
      );
      expect(await finish).toBeNull();
      expect(currentSession()).toEqual(bob);
    });

    it("does not sign in once the form was left", async () => {
      const pending = Promise.withResolvers<Response>();
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string) =>
          url.endsWith("/login") ? pending.promise : new Response("{}"),
        ),
      );
      const request = loginAccount("eve", "long-enough");
      abandonSignIns();
      pending.resolve(Response.json({ token: "late", user }));
      await request;
      expect(adoptStoredSession()).toBeNull();
    });
  });
});
