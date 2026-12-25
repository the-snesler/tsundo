import { serve, type ServerType } from "@hono/node-server";
import { Hono } from "hono";
import {
  createHash,
  createSign,
  generateKeyPairSync,
  randomBytes,
} from "node:crypto";
import type { AddressInfo } from "node:net";

const newKey = () => generateKeyPairSync("rsa", { modulusLength: 2048 });
const encode = (value: object) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");

/** For tests: a small OpenID Connect provider on a real port, which lets
 *  `user` in at once and signs id tokens. Its issuer looks like authentik's. */
export class FakeOidcProvider {
  readonly clientId = "tsundo-client";
  readonly clientSecret = "provider-secret+/=";
  port = 0;
  user: { sub: string; [claim: string]: unknown } = { sub: "subject-1" };
  /** Changes an id token's claims just before it is signed. */
  claims: (claims: Record<string, unknown>) => object = (claims) => claims;
  /** Replaces the whole token response. */
  tokenResponse: (() => Response) | null = null;
  /** What userinfo says; null for the user. */
  userinfo: object | null = null;
  /** Answers a sign-in with this error instead. */
  authorizeError: string | null = null;
  /** Changes the published metadata. */
  metadata: object = {};
  /** Signs with a key that is not published. */
  forgeSignature = false;
  /** What id tokens claim to be signed with. */
  algorithm = "RS256";
  /** Answers every request with this HTTP error instead. */
  status: 404 | 503 | null = null;
  /** Requests received, as "METHOD last-path-segment". */
  readonly requests: string[] = [];

  readonly #key = newKey();
  readonly #codes = new Map<string, URLSearchParams>();
  #server: ServerType | null = null;

  get issuer() {
    return `http://localhost:${this.port}/application/o/tsundo/`;
  }

  async start() {
    const { promise, resolve } = Promise.withResolvers<AddressInfo>();
    this.#server = serve(
      { fetch: this.#app().fetch, port: this.port },
      resolve,
    );
    this.port = (await promise).port;
  }

  /** Refuses connections until started again, on the same port. */
  async stop() {
    const server = this.#server;
    this.#server = null;
    if (!server) return;
    if ("closeAllConnections" in server) server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }

  #app() {
    const app = new Hono();
    const base = "/application/o/tsundo";
    const url = (path: string) => this.issuer + path;
    app.use("*", async (c, next) => {
      this.requests.push(`${c.req.method} ${c.req.path.split("/").at(-1)}`);
      if (this.status) return c.text("no", this.status);
      await next();
    });
    app.get(`${base}/.well-known/openid-configuration`, (c) =>
      c.json({
        issuer: this.issuer,
        authorization_endpoint: url("authorize"),
        token_endpoint: url("token"),
        userinfo_endpoint: url("userinfo"),
        jwks_uri: url("jwks"),
        response_types_supported: ["code"],
        id_token_signing_alg_values_supported: ["RS256"],
        token_endpoint_auth_methods_supported: [
          "client_secret_post",
          "client_secret_basic",
        ],
        code_challenge_methods_supported: ["S256"],
        ...this.metadata,
      }),
    );
    app.get(`${base}/authorize`, (c) => {
      const asked = new URL(c.req.url).searchParams;
      const back = new URL(asked.get("redirect_uri")!);
      back.searchParams.set("state", asked.get("state")!);
      if (this.authorizeError)
        back.searchParams.set("error", this.authorizeError);
      else {
        const code = randomBytes(16).toString("hex");
        this.#codes.set(code, asked);
        back.searchParams.set("code", code);
      }
      return c.redirect(back.href);
    });
    app.post(`${base}/token`, async (c) => {
      if (this.tokenResponse) return this.tokenResponse();
      const body = (await c.req.parseBody()) as Record<string, string>;
      const asked = this.#codes.get(body.code);
      this.#codes.delete(body.code);
      if (
        body.client_id !== this.clientId ||
        body.client_secret !== this.clientSecret
      )
        return c.json({ error: "invalid_client" }, 401);
      const challenge = createHash("sha256")
        .update(body.code_verifier ?? "")
        .digest("base64url");
      if (
        asked?.get("code_challenge") !== challenge ||
        asked.get("code_challenge_method") !== "S256" ||
        asked.get("redirect_uri") !== body.redirect_uri
      )
        return c.json({ error: "invalid_grant" }, 400);
      const now = Math.floor(Date.now() / 1000);
      return c.json({
        access_token: "access-token",
        token_type: "Bearer",
        expires_in: 300,
        id_token: this.#sign(
          this.claims({
            iss: this.issuer,
            aud: this.clientId,
            iat: now,
            exp: now + 300,
            nonce: asked.get("nonce"),
            email_verified: false,
            ...this.user,
          }),
        ),
      });
    });
    app.get(`${base}/userinfo`, (c) => c.json(this.userinfo ?? this.user));
    app.get(`${base}/jwks`, (c) =>
      c.json({
        keys: [
          {
            ...this.#key.publicKey.export({ format: "jwk" }),
            kid: "key-1",
            use: "sig",
            alg: "RS256",
          },
        ],
      }),
    );
    return app;
  }

  #sign(claims: object): string {
    const { privateKey } = this.forgeSignature ? newKey() : this.#key;
    const content = `${encode({ alg: this.algorithm, kid: "key-1" })}.${encode(claims)}`;
    const signature = createSign("RSA-SHA256").update(content).sign(privateKey);
    return `${content}.${signature.toString("base64url")}`;
  }
}
