import type { SsoError } from "@tsundo/shared";
import * as client from "openid-client";

/** Applies to each request to the provider. */
const TIMEOUT_SECONDS = 10;
/** How long the provider's published endpoints are trusted before asking again. */
const DISCOVERY_TTL_MS = 60 * 60_000;
const CLOCK_TOLERANCE_SECONDS = 30;

export const CALLBACK_PATH = "/api/auth/oidc/callback";

export interface OidcConfig {
  /** Compared with the provider's own as a string: a slash more is another issuer. */
  issuer: string;
  clientId: string;
  clientSecret: string;
  label: string;
  /** Origin where browsers reach this server's `/api`. */
  publicUrl: string;
  /** Origin of the client: the same, unless it is hosted separately. */
  appOrigin: string;
}

/** Who signed in at the provider. */
export interface Identity {
  issuer: string;
  subject: string;
  /** What they are called there; only ever a suggestion. */
  username: string | null;
  email: string | null;
}

/** The secrets of one trip to the provider, needed to check its answer. */
export interface AuthorizationChecks {
  state: string;
  nonce: string;
  codeVerifier: string;
}

export class SsoFailure extends Error {
  constructor(readonly reason: SsoError) {
    super(reason);
  }
}

/** Reads the settings for single sign-on; null when there are none. */
export function parseOidcConfig(env: NodeJS.ProcessEnv): OidcConfig | null {
  const { OIDC_ISSUER, OIDC_CLIENT_ID, OIDC_CLIENT_SECRET, OIDC_LABEL } = env;
  if (!OIDC_ISSUER && !OIDC_CLIENT_ID && !OIDC_CLIENT_SECRET && !OIDC_LABEL)
    return null;
  const missing = [
    "OIDC_ISSUER",
    "OIDC_CLIENT_ID",
    "OIDC_CLIENT_SECRET",
    "PUBLIC_URL",
  ].filter((name) => !env[name]);
  if (missing.length)
    throw new Error(`Single sign-on also needs ${missing.join(", ")}`);

  const issuer = httpUrl(OIDC_ISSUER!);
  if (!issuer || issuer.search || issuer.hash)
    throw new Error("OIDC_ISSUER must be an HTTP(S) URL without a query");
  if (issuer.pathname.includes("/.well-known/"))
    throw new Error(
      "OIDC_ISSUER must be the issuer itself, without /.well-known/openid-configuration",
    );
  const publicUrl = httpUrl(env.PUBLIC_URL!);
  if (!publicUrl || publicUrl.href !== `${publicUrl.origin}/`)
    throw new Error(
      "PUBLIC_URL must be the address Tsundo is opened at, such as https://tsundo.example.com, without a path",
    );
  return {
    issuer: OIDC_ISSUER!,
    clientId: OIDC_CLIENT_ID!,
    clientSecret: OIDC_CLIENT_SECRET!,
    label: OIDC_LABEL || "SSO",
    publicUrl: publicUrl.origin,
    // Checked by the CORS middleware to be one exact origin.
    appOrigin: env.CORS_ORIGIN || publicUrl.origin,
  };
}

function httpUrl(value: string): URL | null {
  const url = URL.canParse(value) ? new URL(value) : null;
  return url &&
    ["http:", "https:"].includes(url.protocol) &&
    !url.username &&
    !url.password
    ? url
    : null;
}

export class OidcProvider {
  readonly #redirectUri: string;
  #discovery: { at: number; result: Promise<client.Configuration> } | null =
    null;

  constructor(private readonly config: OidcConfig) {
    this.#redirectUri = config.publicUrl + CALLBACK_PATH;
  }

  /** Where to send the browser to sign in, and what to check afterwards. */
  async begin(): Promise<AuthorizationChecks & { url: string }> {
    const configuration = await this.#configuration();
    const checks = {
      state: client.randomState(),
      nonce: client.randomNonce(),
      codeVerifier: client.randomPKCECodeVerifier(),
    };
    const url = client.buildAuthorizationUrl(configuration, {
      redirect_uri: this.#redirectUri,
      scope: "openid profile email",
      state: checks.state,
      nonce: checks.nonce,
      code_challenge: await client.calculatePKCECodeChallenge(
        checks.codeVerifier,
      ),
      code_challenge_method: "S256",
    });
    return { ...checks, url: url.href };
  }

  /** Turns the query the provider sent the browser back with into who that is. */
  async finish(search: string, checks: AuthorizationChecks): Promise<Identity> {
    const configuration = await this.#configuration();
    // Not the request's own URL, which a proxy may have rewritten: the
    // provider compares this with the redirect URI it was given at first.
    const url = new URL(this.#redirectUri);
    url.search = search;
    let tokens;
    try {
      tokens = await client.authorizationCodeGrant(configuration, url, {
        expectedState: checks.state,
        expectedNonce: checks.nonce,
        pkceCodeVerifier: checks.codeVerifier,
        idTokenExpected: true,
      });
    } catch (error) {
      throw failure("signing in", error, "failed");
    }
    // Present: the grant fails without a valid id token.
    const claims = tokens.claims()!;
    let profile: Record<string, unknown> = claims;
    // Providers may keep these for userinfo. They only prefill a form, so a
    // failure (a different `sub` is one) just leaves them out.
    if (claims.preferred_username === undefined && claims.email === undefined)
      try {
        profile = await client.fetchUserInfo(
          configuration,
          tokens.access_token,
          claims.sub,
        );
      } catch (error) {
        failure("reading userinfo", error, "failed");
      }
    return {
      issuer: claims.iss,
      subject: claims.sub,
      username: text(profile.preferred_username),
      email: text(profile.email),
    };
  }

  /** Asked for on first use and again after a failure, so Tsundo starts and
   *  takes passwords whatever state the provider is in. */
  async #configuration(): Promise<client.Configuration> {
    const known = this.#discovery;
    if (known && Date.now() - known.at < DISCOVERY_TTL_MS) return known.result;
    const discovery = { at: Date.now(), result: this.#discover() };
    this.#discovery = discovery;
    try {
      return await discovery.result;
    } catch (error) {
      if (this.#discovery === discovery) this.#discovery = null;
      throw error;
    }
  }

  async #discover(): Promise<client.Configuration> {
    const { issuer, clientId, clientSecret } = this.config;
    let configuration;
    try {
      configuration = await client.discovery(
        new URL(issuer),
        clientId,
        { [client.clockTolerance]: CLOCK_TOLERANCE_SECONDS },
        // Decided per request, as it depends on what discovery finds.
        (as, ...rest) =>
          (as.token_endpoint_auth_methods_supported?.includes(
            "client_secret_post",
          )
            ? client.ClientSecretPost(clientSecret)
            : client.ClientSecretBasic(clientSecret))(as, ...rest),
        {
          timeout: TIMEOUT_SECONDS,
          execute: [
            // The library trusts TLS for id tokens unless told otherwise.
            client.enableNonRepudiationChecks,
            // Only for an operator who configured a provider on plain HTTP.
            ...(issuer.startsWith("http:")
              ? [client.allowInsecureRequests]
              : []),
          ],
        },
      );
    } catch (error) {
      throw failure("discovery", error, "misconfigured");
    }
    const actual = configuration.serverMetadata().issuer;
    if (actual !== issuer) {
      report("discovery", `set OIDC_ISSUER to exactly ${actual}`);
      throw new SsoFailure("misconfigured");
    }
    return configuration;
  }
}

function text(value: unknown): string | null {
  return typeof value === "string" && value && value.length <= 320
    ? value
    : null;
}

function report(during: string, problem: string): void {
  console.error(
    // Anybody can send an error to the callback: no escapes for the terminal.
    `[sso] ${during}: ${problem.replace(/[\s\p{Cc}\p{Cf}]+/gu, " ").slice(0, 500)}`,
  );
}

/** Logs what went wrong and says what to tell the user. */
function failure(
  during: string,
  error: unknown,
  otherwise: SsoError,
): SsoFailure {
  report(during, describe(error));
  return new SsoFailure(reasonFor(error) ?? otherwise);
}

function reasonFor(error: unknown): SsoError | null {
  if (error instanceof client.AuthorizationResponseError) {
    if (error.error === "access_denied") return "denied";
    return ["server_error", "temporarily_unavailable"].includes(error.error)
      ? "unavailable"
      : "misconfigured";
  }
  if (error instanceof client.ResponseBodyError)
    return error.error === "invalid_grant" ? "failed" : "misconfigured";
  for (const cause of causes(error)) {
    if ((httpStatus(cause) ?? 0) >= 500) return "unavailable";
    if (!(cause instanceof Error)) continue;
    // Such as authentik's HS256 when the provider has no signing key.
    if ((cause as { code?: unknown }).code === "OAUTH_UNSUPPORTED_OPERATION")
      return "misconfigured";
    if (
      cause.name === "TimeoutError" ||
      (cause instanceof TypeError && cause.message === "fetch failed")
    )
      return "unavailable";
  }
  return null;
}

/** The status, if this is a response. Not by `instanceof`: the HTTP server
 *  replaces the global `Response` with a class of its own. */
function httpStatus(cause: unknown): number | null {
  const { status } = cause as { status?: unknown };
  return typeof status === "number" ? status : null;
}

/** An error and what caused it, outermost first. */
function causes(error: unknown): unknown[] {
  const chain: unknown[] = [];
  for (let at = error; at && chain.length < 5; at = (at as Error).cause)
    chain.push(at);
  return chain;
}

/**
 * Only fields known to be harmless: the library attaches whole responses,
 * claims and callback parameters to its errors, and those hold codes and tokens.
 */
function describe(error: unknown): string {
  if (
    error instanceof client.AuthorizationResponseError ||
    error instanceof client.ResponseBodyError
  )
    return `the provider answered ${error.error}${error.error_description ? ` (${error.error_description})` : ""}`;
  const parts: string[] = [];
  for (const cause of causes(error)) {
    const status = httpStatus(cause);
    if (status !== null) parts.push(`HTTP ${status}`);
    // Its message quotes the body, which may hold tokens.
    else if (cause instanceof SyntaxError) parts.push("not valid JSON");
    else if (cause instanceof Error) {
      const { code } = cause as { code?: unknown };
      parts.push(
        typeof code === "string" ? `${cause.message} [${code}]` : cause.message,
      );
    } else {
      const { claim, attribute, alg, body } = cause as Record<string, unknown>;
      if (claim) parts.push(`claim ${String(claim)}`);
      if (alg) parts.push(`algorithm ${String(alg)}`);
      if (attribute === "issuer")
        parts.push(
          `set OIDC_ISSUER to exactly ${String((body as { issuer?: unknown })?.issuer)}`,
        );
    }
  }
  return parts.join(": ") || "unknown error";
}
