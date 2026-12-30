import { SSO_ERRORS } from "@tsundo/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { finishSsoLogin, startSso } from "./auth";
import { adoptStoredSession, currentSession, SESSION_KEY } from "./session";
import { captureSsoReturn, takeSsoReturn } from "./ssoReturn";

const ORIGIN = "https://tsundo.example.com";
/** Every URL shown, latest last. */
let shown: string[];

function storage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  };
}
function openAt(path: string) {
  const { pathname, search, hash } = new URL(path, ORIGIN);
  const assign = vi.fn();
  vi.stubGlobal("location", { origin: ORIGIN, pathname, search, hash, assign });
  return assign;
}

beforeEach(() => {
  shown = [];
  takeSsoReturn();
  vi.stubGlobal("localStorage", storage());
  vi.stubGlobal("sessionStorage", storage());
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("history", {
    replaceState: (_state: unknown, _title: string, url: string) =>
      shown.push(url),
  });
  adoptStoredSession();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

/** Leaves from a page, and returns the way the server sends the browser back. */
async function leave(from: string, returnOrigin = ORIGIN) {
  const assign = openAt(from);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({ url: "https://go", verifier: "mine", returnOrigin }),
    ),
  );
  await startSso("login");
  expect(assign).toHaveBeenCalledWith("https://go");
}

describe("coming back from the provider", () => {
  it("clears the code from the URL and reopens the page that was left", async () => {
    await leave("/lists/dropped?type=game");
    openAt("/#sso=code");
    captureSsoReturn();
    expect(shown).toEqual(["/", "/lists/dropped?type=game"]);
    expect(takeSsoReturn("link")).toBeNull();
    expect(takeSsoReturn()).toMatchObject({ code: "code", verifier: "mine" });
    expect(takeSsoReturn()).toBeNull();
  });

  it("does not try a code this tab never asked for", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    openAt("/#sso=planted");
    captureSsoReturn();
    expect(shown).toEqual(["/"]);
    await expect(finishSsoLogin(takeSsoReturn()!)).rejects.toThrow(
      SSO_ERRORS.expired,
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it("words errors itself, and only those it knows", async () => {
    for (const [key, text] of [
      ["denied", SSO_ERRORS.denied],
      ["Call 555-0100 now", SSO_ERRORS.failed],
      ["constructor", SSO_ERRORS.failed],
    ]) {
      openAt(`/#${new URLSearchParams({ sso_error: key }).toString()}`);
      captureSsoReturn();
      await expect(finishSsoLogin(takeSsoReturn()!)).rejects.toThrow(text);
    }
  });

  it("leaves other fragments alone", () => {
    openAt("/settings#account");
    captureSsoReturn();
    expect(shown).toEqual([]);
    expect(takeSsoReturn()).toBeNull();
  });

  it("does not leave for a server that returns elsewhere", async () => {
    await expect(leave("/", "https://other.example.com")).rejects.toThrow(
      "only works at https://other.example.com",
    );
    expect(location.assign).not.toHaveBeenCalled();
  });

  it("gives way to another tab that signed in while the server answered", async () => {
    const bob = { token: "bob", userId: "bob" };
    const fetch = vi.fn(async (url: string) => {
      if (!url.endsWith("/exchange")) return new Response("{}");
      localStorage.setItem(SESSION_KEY, JSON.stringify(bob));
      const user = { id: "eve", username: "Eve", isAdmin: false };
      return Response.json({ token: "eve", user });
    });
    vi.stubGlobal("fetch", fetch);
    const returned = {
      intent: "login",
      verifier: "v",
      code: "c",
      error: "",
    } as const;
    expect(await finishSsoLogin(returned)).toBeNull();
    expect(currentSession()).toBeNull();
    expect(adoptStoredSession()).toEqual(bob);
    expect(fetch.mock.lastCall![0]).toBe("/api/auth/logout");
  });
});
