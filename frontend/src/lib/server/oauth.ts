import "server-only";
import { createHash, randomBytes } from "node:crypto";

/**
 * "Continue with Google / Microsoft": OpenID Connect authorization-code flow with PKCE, state and nonce.
 *
 * - Scopes are only `openid email profile`: the app gets a name and e-mail address, never mailbox,
 *   calendar or drive access.
 * - The ID token is received directly from the provider's token endpoint over TLS (back channel, with the
 *   client secret and the PKCE verifier). OIDC Core §3.1.3.7 allows TLS server validation in place of a
 *   signature check in that case. Issuer, audience, expiry, issued-at and nonce are still checked here.
 * - Client ids and secrets are server-only environment variables (never NEXT_PUBLIC_*).
 */

export type OAuthProvider = "google" | "microsoft";
export const OAUTH_PROVIDERS: OAuthProvider[] = ["google", "microsoft"];
export const OAUTH_COOKIE = "axis_oauth";

type ProviderConfig = {
  clientId: string;
  clientSecret: string;
  authorizeUrl: string;
  tokenUrl: string;
  /** Returns true when the `iss` claim is acceptable for this provider. */
  issuerOk: (iss: string, claims: Record<string, unknown>) => boolean;
  extraParams?: Record<string, string>;
};

function config(provider: OAuthProvider): ProviderConfig {
  if (provider === "google") {
    return {
      clientId: process.env.GOOGLE_OAUTH_CLIENT_ID ?? "",
      clientSecret: process.env.GOOGLE_OAUTH_CLIENT_SECRET ?? "",
      authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
      tokenUrl: "https://oauth2.googleapis.com/token",
      issuerOk: (iss) => iss === "https://accounts.google.com" || iss === "accounts.google.com",
      extraParams: { prompt: "select_account" },
    };
  }
  const tenant = process.env.MICROSOFT_OAUTH_TENANT || "common";
  const multiTenant = ["common", "organizations", "consumers"].includes(tenant);
  return {
    clientId: process.env.MICROSOFT_OAUTH_CLIENT_ID ?? "",
    clientSecret: process.env.MICROSOFT_OAUTH_CLIENT_SECRET ?? "",
    authorizeUrl: `https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0/authorize`,
    tokenUrl: `https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0/token`,
    // The v2.0 issuer contains the user's tenant id; for a single-tenant app it must be that tenant.
    issuerOk: (iss, claims) => {
      const tid = typeof claims.tid === "string" ? claims.tid : "";
      if (!/^[0-9a-f-]{36}$/i.test(tid) || iss !== `https://login.microsoftonline.com/${tid}/v2.0`) return false;
      return multiTenant || tid.toLowerCase() === tenant.toLowerCase();
    },
    extraParams: { prompt: "select_account" },
  };
}

export function isOAuthProvider(p: string): p is OAuthProvider {
  return (OAUTH_PROVIDERS as string[]).includes(p);
}

export function isConfigured(provider: OAuthProvider): boolean {
  const c = config(provider);
  return !!c.clientId && !!c.clientSecret;
}

/** Public origin of the app. Redirect URIs must match the ones registered with Google / Microsoft exactly. */
export function appOrigin(): string {
  return (process.env.FRONTEND_ORIGIN || "http://localhost:3000").replace(/\/$/, "");
}

export function redirectUri(provider: OAuthProvider): string {
  return `${appOrigin()}/api/auth/oauth/${provider}/callback`;
}

const b64url = (buf: Buffer) => buf.toString("base64url");

export type PendingAuth = { p: OAuthProvider; state: string; nonce: string; verifier: string; t: number };

/** Builds the provider's authorization URL and the short-lived state kept in an HTTP-only cookie. */
export function startAuth(provider: OAuthProvider): { url: string; pending: PendingAuth } {
  const c = config(provider);
  const pending: PendingAuth = {
    p: provider,
    state: b64url(randomBytes(24)),
    nonce: b64url(randomBytes(24)),
    verifier: b64url(randomBytes(48)),
    t: Date.now(),
  };
  const params = new URLSearchParams({
    client_id: c.clientId,
    response_type: "code",
    redirect_uri: redirectUri(provider),
    scope: "openid email profile",
    state: pending.state,
    nonce: pending.nonce,
    code_challenge: b64url(createHash("sha256").update(pending.verifier).digest()),
    code_challenge_method: "S256",
    ...c.extraParams,
  });
  return { url: `${c.authorizeUrl}?${params}`, pending };
}

export type VerifiedIdentity = { provider: OAuthProvider; subject: string; email: string | null; name: string | null };

export class OAuthError extends Error {
  constructor(public code: string) {
    super(code);
  }
}

/** Validates the decoded ID-token claims. Exported for unit tests. */
export function validateClaims(provider: OAuthProvider, claims: Record<string, unknown>, expected: { clientId: string; nonce: string; now?: number }): VerifiedIdentity {
  const now = Math.floor((expected.now ?? Date.now()) / 1000);
  const c = config(provider);
  const aud = claims.aud;
  const audOk = aud === expected.clientId || (Array.isArray(aud) && aud.includes(expected.clientId));
  if (!audOk) throw new OAuthError("BAD_AUDIENCE");
  if (typeof claims.iss !== "string" || !c.issuerOk(claims.iss, claims)) throw new OAuthError("BAD_ISSUER");
  if (typeof claims.exp !== "number" || claims.exp < now - 60) throw new OAuthError("TOKEN_EXPIRED");
  if (typeof claims.iat === "number" && claims.iat > now + 300) throw new OAuthError("TOKEN_FROM_FUTURE");
  if (claims.nonce !== expected.nonce) throw new OAuthError("BAD_NONCE");
  if (typeof claims.sub !== "string" || !claims.sub) throw new OAuthError("NO_SUBJECT");
  const email =
    typeof claims.email === "string" ? claims.email : typeof claims.preferred_username === "string" && claims.preferred_username.includes("@") ? claims.preferred_username : null;
  const name = typeof claims.name === "string" ? claims.name : null;
  // Microsoft's `sub` is unique per application; prefixing the tenant keeps it unique across tenants.
  const subject = provider === "microsoft" && typeof claims.tid === "string" ? `${claims.tid}:${claims.sub}` : claims.sub;
  return { provider, subject, email, name };
}

function decodeJwtPayload(jwt: string): Record<string, unknown> {
  const parts = jwt.split(".");
  if (parts.length !== 3) throw new OAuthError("BAD_ID_TOKEN");
  try {
    return JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")) as Record<string, unknown>;
  } catch {
    throw new OAuthError("BAD_ID_TOKEN");
  }
}

/** Exchanges the authorization code (back channel, client secret + PKCE) and returns the verified identity. */
export async function finishAuth(provider: OAuthProvider, code: string, pending: PendingAuth): Promise<VerifiedIdentity> {
  const c = config(provider);
  const res = await fetch(c.tokenUrl, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri(provider),
      client_id: c.clientId,
      client_secret: c.clientSecret,
      code_verifier: pending.verifier,
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new OAuthError(`TOKEN_EXCHANGE_${res.status}`);
  const data = (await res.json()) as { id_token?: string };
  if (!data.id_token) throw new OAuthError("NO_ID_TOKEN");
  return validateClaims(provider, decodeJwtPayload(data.id_token), { clientId: c.clientId, nonce: pending.nonce });
}
