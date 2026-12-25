/** Why a single sign-on attempt failed, in words for the person signing in. The
 *  server's callback can only redirect, so it passes the key. */
export const SSO_ERRORS = {
  unavailable:
    "The sign-in provider is not answering. Try again in a moment, or log in with your password.",
  misconfigured:
    "Single sign-on is not set up correctly. Whoever runs this server can find the reason in its log.",
  denied: "The sign-in provider did not let you in.",
  expired:
    "That sign-in took too long, or was started in another tab or browser. Try again.",
  failed: "Single sign-on failed. Try again.",
  setup:
    "Set up the first account with a password. You can link single sign-on to it afterwards, in Settings.",
} as const;

export type SsoError = keyof typeof SSO_ERRORS;

export function ssoErrorText(key: string): string {
  return Object.hasOwn(SSO_ERRORS, key)
    ? SSO_ERRORS[key as SsoError]
    : SSO_ERRORS.failed;
}

/** Answers `POST /api/auth/oidc/start`. */
export interface SsoStart {
  /** Where to send the browser. */
  url: string;
  /** Kept by the tab that asked. Without it the outcome cannot be collected. */
  verifier: string;
  /** Origin the browser comes back to, the only one where this can work. */
  returnOrigin: string;
}

/** Someone the provider vouches for, whom no account here is linked to yet. */
export interface SsoChoice {
  /** Good for one new or linked account, within ten minutes. */
  ticket: string;
  label: string;
  /** A free username close to theirs at the provider, or "". */
  username: string;
}

/** Answers `GET /api/auth/account`: the ways the user can sign in. */
export interface AccountInfo {
  hasPassword: boolean;
  /** Null when the server has no single sign-on. */
  sso: { label: string; linked: boolean; email: string | null } | null;
}
