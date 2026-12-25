/**
 * The way to the sign-in provider and back, which leaves the app and loads it
 * again. The server returns the browser with a one-time code, or an error, in
 * the URL fragment. It takes that code together with the verifier this tab kept
 * to get anything, so a code planted by somebody else is useless here.
 */
export type SsoIntent = "login" | "link";

interface Departure {
  intent: SsoIntent;
  verifier: string;
  /** Path to come back to. */
  path: string;
}

export interface SsoReturn {
  intent: SsoIntent;
  verifier: string;
  code: string | null;
  /** A key of `SSO_ERRORS`. */
  error: string;
}

// sessionStorage: it belongs to this tab, and outlives leaving the site.
const KEY = "tsundo.sso";
let returned: SsoReturn | null = null;

export function leaveForSso(
  intent: SsoIntent,
  { url, verifier }: { url: string; verifier: string },
): void {
  const path = location.pathname + location.search;
  sessionStorage.setItem(
    KEY,
    JSON.stringify({ intent, verifier, path } satisfies Departure),
  );
  location.assign(url);
}

/** Takes the outcome out of the URL, and out of the history with it. Runs before
 *  the router starts, which then opens the page the user had left. */
export function captureSsoReturn(): void {
  const fragment = new URLSearchParams(location.hash.slice(1));
  const code = fragment.get("sso");
  const error = fragment.get("sso_error");
  if (code === null && error === null) return;
  history.replaceState(null, "", location.pathname + location.search);
  const left = JSON.parse(
    sessionStorage.getItem(KEY) ?? "null",
  ) as Departure | null;
  sessionStorage.removeItem(KEY);
  returned = {
    intent: left?.intent ?? "login",
    verifier: left?.verifier ?? "",
    code: left ? code : null,
    // A code without a verifier was meant for another tab.
    error: error ?? "expired",
  };
  if (left) history.replaceState(null, "", left.path);
}

/** The outcome this page was opened with, once; of one kind only, if given. */
export function takeSsoReturn(intent?: SsoIntent): SsoReturn | null {
  if (!returned || (intent && returned.intent !== intent)) return null;
  const result = returned;
  returned = null;
  return result;
}
