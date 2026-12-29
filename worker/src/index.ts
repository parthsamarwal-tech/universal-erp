export interface Env {
  ALLOWED_ORIGIN?: string;
  FIREBASE_PROJECT_ID?: string;
}

interface FirebaseClaims {
  iss: string;
  aud: string;
  sub: string;
  user_id?: string;
  email?: string;
  email_verified?: boolean;
  iat: number;
  exp: number;
  auth_time: number;
}

const JWKS_URL = "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";
let cachedKeys: JsonWebKey[] | null = null;
let keysFetchedAt = 0;

const json = (data: unknown, status = 200, headers: HeadersInit = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...headers }
  });

function decodeBase64Url(value: string): Uint8Array {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=");
  const raw = atob(padded);
  return Uint8Array.from(raw, (char) => char.charCodeAt(0));
}

function decodeJsonPart<T>(value: string): T {
  return JSON.parse(new TextDecoder().decode(decodeBase64Url(value))) as T;
}

async function getSigningKeys(): Promise<JsonWebKey[]> {
  if (cachedKeys && Date.now() - keysFetchedAt < 60 * 60 * 1000) return cachedKeys;
  const response = await fetch(JWKS_URL, { cf: { cacheTtl: 3600, cacheEverything: true } });
  if (!response.ok) throw new Error("Unable to load Firebase signing keys");
  const data = await response.json() as { keys?: JsonWebKey[] };
  if (!data.keys?.length) throw new Error("Firebase signing keys unavailable");
  cachedKeys = data.keys;
  keysFetchedAt = Date.now();
  return cachedKeys;
}

async function verifyFirebaseIdToken(token: string, projectId: string): Promise<FirebaseClaims> {
  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("Malformed bearer token");

  const header = decodeJsonPart<{ alg?: string; kid?: string }>(parts[0]);
  if (header.alg !== "RS256" || !header.kid) throw new Error("Unsupported token algorithm");

  const keys = await getSigningKeys();
  const jwk = keys.find((key) => key.kid === header.kid && key.kty === "RSA");
  if (!jwk) {
    cachedKeys = null;
    throw new Error("Unknown Firebase signing key");
  }

  const publicKey = await crypto.subtle.importKey(
    "jwk",
    jwk,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"]
  );

  const validSignature = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    publicKey,
    decodeBase64Url(parts[2]),
    new TextEncoder().encode(`${parts[0]}.${parts[1]}`)
  );
  if (!validSignature) throw new Error("Invalid Firebase token signature");

  const claims = decodeJsonPart<FirebaseClaims>(parts[1]);
  const now = Math.floor(Date.now() / 1000);
  if (claims.aud !== projectId) throw new Error("Token audience mismatch");
  if (claims.iss !== `https://securetoken.google.com/${projectId}`) throw new Error("Token issuer mismatch");
  if (!claims.sub || claims.sub.length > 128) throw new Error("Invalid token subject");
  if (!Number.isFinite(claims.exp) || claims.exp <= now) throw new Error("Firebase token expired");
  if (!Number.isFinite(claims.iat) || claims.iat > now + 300) throw new Error("Invalid token issued-at time");
  if (!Number.isFinite(claims.auth_time) || claims.auth_time > now + 300) throw new Error("Invalid authentication time");
  return claims;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const origin = request.headers.get("Origin");
    const allowed = env.ALLOWED_ORIGIN ?? "http://localhost:5173";
    if (origin && origin !== allowed) return json({ error: "Origin not allowed" }, 403);

    const cors: HeadersInit = {
      ...(origin ? { "access-control-allow-origin": origin } : {}),
      "access-control-allow-methods": "GET,POST,OPTIONS",
      "access-control-allow-headers": "Content-Type,Authorization",
      "vary": "Origin"
    };

    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    const url = new URL(request.url);

    if (url.pathname === "/health" && request.method === "GET") {
      return json({ ok: true, service: "universal-erp-api" }, 200, cors);
    }

    if (url.pathname === "/api/session" && request.method === "GET") {
      if (!env.FIREBASE_PROJECT_ID) {
        return json({ error: "Server Firebase project is not configured" }, 503, cors);
      }
      const authorization = request.headers.get("Authorization") ?? "";
      const match = authorization.match(/^Bearer (.+)$/i);
      if (!match) return json({ error: "Bearer token required" }, 401, cors);
      try {
        const claims = await verifyFirebaseIdToken(match[1], env.FIREBASE_PROJECT_ID);
        return json({
          authenticated: true,
          uid: claims.sub,
          email: claims.email ?? null,
          emailVerified: claims.email_verified === true
        }, 200, cors);
      } catch {
        return json({ error: "Invalid or expired Firebase ID token" }, 401, cors);
      }
    }

    return json({ error: "Not found" }, 404, cors);
  }
};
