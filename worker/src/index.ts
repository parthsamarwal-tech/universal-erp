export interface Env {
  ALLOWED_ORIGIN?: string;
  FIREBASE_PROJECT_ID?: string;
  SUPER_ADMIN_BOOTSTRAP_KEY?: string;
  DB: D1Database;
}

interface FirebaseClaims {
  iss: string; aud: string; sub: string; email?: string;
  email_verified?: boolean; iat: number; exp: number; auth_time: number;
}
interface Account { uid: string; email: string | null; global_role: string; status: string; }
interface Tenant { id: string; name: string; slug: string; status: string; created_at: string; }
const JWKS_URL = "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";
let cachedKeys: JsonWebKey[] | null = null;
let keysFetchedAt = 0;

const json = (data: unknown, status = 200, headers: HeadersInit = {}) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", ...headers } });

function decodeBase64Url(value: string): Uint8Array {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "="));
  return Uint8Array.from(raw, (char) => char.charCodeAt(0));
}
function decodeJsonPart<T>(value: string): T {
  return JSON.parse(new TextDecoder().decode(decodeBase64Url(value))) as T;
}
async function getSigningKeys(): Promise<JsonWebKey[]> {
  if (cachedKeys && Date.now() - keysFetchedAt < 60 * 60 * 1000) return cachedKeys;
  const response = await fetch(JWKS_URL);
  if (!response.ok) throw new Error("Signing keys unavailable");
  const data = await response.json() as { keys?: JsonWebKey[] };
  if (!data.keys?.length) throw new Error("Signing keys unavailable");
  cachedKeys = data.keys; keysFetchedAt = Date.now(); return cachedKeys;
}
async function verifyFirebaseIdToken(token: string, projectId: string): Promise<FirebaseClaims> {
  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("Malformed token");
  const header = decodeJsonPart<{ alg?: string; kid?: string }>(parts[0]);
  if (header.alg !== "RS256" || !header.kid) throw new Error("Unsupported token");
  const keys = await getSigningKeys();
  const jwk = keys.find((key) => key.kid === header.kid && key.kty === "RSA");
  if (!jwk) { cachedKeys = null; throw new Error("Unknown signing key"); }
  const publicKey = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const valid = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", publicKey, decodeBase64Url(parts[2]), new TextEncoder().encode(`${parts[0]}.${parts[1]}`));
  if (!valid) throw new Error("Invalid signature");
  const claims = decodeJsonPart<FirebaseClaims>(parts[1]);
  const now = Math.floor(Date.now() / 1000);
  if (claims.aud !== projectId || claims.iss !== `https://securetoken.google.com/${projectId}`) throw new Error("Wrong token issuer");
  if (!claims.sub || claims.sub.length > 128 || claims.exp <= now || claims.iat > now + 300 || claims.auth_time > now + 300) throw new Error("Invalid token claims");
  return claims;
}
async function authenticate(request: Request, env: Env): Promise<{ claims: FirebaseClaims; account: Account } | Response> {
  if (!env.FIREBASE_PROJECT_ID) return json({ error: "Firebase server configuration missing" }, 503);
  const match = (request.headers.get("Authorization") ?? "").match(/^Bearer (.+)$/i);
  if (!match) return json({ error: "Bearer token required" }, 401);
  try {
    const claims = await verifyFirebaseIdToken(match[1], env.FIREBASE_PROJECT_ID);
    await env.DB.prepare("INSERT INTO user_accounts (uid, email) VALUES (?, ?) ON CONFLICT(uid) DO UPDATE SET email = excluded.email")
      .bind(claims.sub, claims.email ?? null).run();
    const account = await env.DB.prepare("SELECT uid, email, global_role, status FROM user_accounts WHERE uid = ?")
      .bind(claims.sub).first<Account>();
    if (!account || account.status !== "active") return json({ error: "Account disabled" }, 403);
    return { claims, account };
  } catch {
    return json({ error: "Invalid or expired Firebase ID token" }, 401);
  }
}
function isResponse(value: unknown): value is Response { return value instanceof Response; }
function validSlug(value: string): boolean { return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value) && value.length <= 60; }

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const origin = request.headers.get("Origin");
    const allowed = env.ALLOWED_ORIGIN ?? "http://localhost:5173";
    if (origin && origin !== allowed) return json({ error: "Origin not allowed" }, 403);
    const cors: HeadersInit = {
      ...(origin ? { "access-control-allow-origin": origin } : {}),
      "access-control-allow-methods": "GET,POST,OPTIONS",
      "access-control-allow-headers": "Content-Type,Authorization,X-Bootstrap-Key",
      "vary": "Origin"
    };
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    const url = new URL(request.url);
    if (url.pathname === "/health" && request.method === "GET") return json({ ok: true, service: "universal-erp-api" }, 200, cors);

    if (url.pathname === "/api/session" && request.method === "GET") {
      const auth = await authenticate(request, env);
      if (isResponse(auth)) return json(await auth.json(), auth.status, cors);
      return json({ authenticated: true, uid: auth.claims.sub, email: auth.claims.email ?? null,
        emailVerified: auth.claims.email_verified === true, globalRole: auth.account.global_role }, 200, cors);
    }

    if (url.pathname === "/api/admin/bootstrap" && request.method === "POST") {
      if (!env.SUPER_ADMIN_BOOTSTRAP_KEY) return json({ error: "Bootstrap is not configured" }, 503, cors);
      if (request.headers.get("X-Bootstrap-Key") !== env.SUPER_ADMIN_BOOTSTRAP_KEY) return json({ error: "Invalid bootstrap key" }, 403, cors);
      const auth = await authenticate(request, env);
      if (isResponse(auth)) return json(await auth.json(), auth.status, cors);
      try {
        await env.DB.batch([
          env.DB.prepare("INSERT INTO super_admin_lock (id, uid) VALUES ('primary', ?)").bind(auth.claims.sub),
          env.DB.prepare("UPDATE user_accounts SET global_role = 'super_admin' WHERE uid = ?").bind(auth.claims.sub)
        ]);
      } catch {
        return json({ error: "Super Admin has already been initialized" }, 409, cors);
      }
      return json({ initialized: true, uid: auth.claims.sub, globalRole: "super_admin" }, 201, cors);
    }

    const auth = await authenticate(request, env);
    if (isResponse(auth)) return json(await auth.json(), auth.status, cors);
    if (auth.account.global_role !== "super_admin") return json({ error: "Super Admin permission required" }, 403, cors);

    if (url.pathname === "/api/admin/tenants" && request.method === "GET") {
      const result = await env.DB.prepare("SELECT id, name, slug, status, created_at FROM tenants ORDER BY created_at DESC").all<Tenant>();
      return json({ tenants: result.results ?? [] }, 200, cors);
    }

    if (url.pathname === "/api/admin/tenants" && request.method === "POST") {
      let body: { name?: string; slug?: string };
      try { body = await request.json() as { name?: string; slug?: string }; } catch { return json({ error: "Invalid JSON body" }, 400, cors); }
      const name = body.name?.trim() ?? ""; const slug = body.slug?.trim().toLowerCase() ?? "";
      if (name.length < 2 || name.length > 120 || !validSlug(slug)) return json({ error: "Provide a company name and valid URL slug" }, 400, cors);
      const id = crypto.randomUUID();
      try {
        await env.DB.batch([
          env.DB.prepare("INSERT INTO tenants (id, name, slug, created_by) VALUES (?, ?, ?, ?)").bind(id, name, slug, auth.claims.sub),
          env.DB.prepare("INSERT INTO tenant_members (tenant_id, uid, role) VALUES (?, ?, 'owner')").bind(id, auth.claims.sub)
        ]);
      } catch {
        return json({ error: "Company could not be created; check that the slug is unique" }, 409, cors);
      }
      return json({ tenant: { id, name, slug, status: "active" } }, 201, cors);
    }

    const branchMatch = url.pathname.match(/^\/api\/admin\/tenants\/([a-f0-9-]+)\/branches$/i);
    if (branchMatch && request.method === "GET") {
      const tenantId = branchMatch[1];
      const tenant = await env.DB.prepare("SELECT id FROM tenants WHERE id = ?").bind(tenantId).first<{ id: string }>();
      if (!tenant) return json({ error: "Company not found" }, 404, cors);
      const result = await env.DB.prepare("SELECT id, tenant_id AS tenantId, name, code, address, status, created_at AS createdAt FROM branches WHERE tenant_id = ? ORDER BY name")
        .bind(tenantId).all();
      return json({ branches: result.results ?? [] }, 200, cors);
    }

    const tenantStatusMatch = url.pathname.match(new RegExp("^/api/admin/tenants/([a-f0-9-]+)$", "i"));
    if (tenantStatusMatch && request.method === "PATCH") {
      let body: { status?: string };
      try { body = await request.json() as { status?: string }; } catch { return json({ error: "Invalid JSON body" }, 400, cors); }
      if (body.status !== "active" && body.status !== "suspended") return json({ error: "Status must be active or suspended" }, 400, cors);
      const result = await env.DB.prepare("UPDATE tenants SET status = ? WHERE id = ?").bind(body.status, tenantStatusMatch[1]).run();
      if (!result.meta.changes) return json({ error: "Company not found" }, 404, cors);
      return json({ updated: true, id: tenantStatusMatch[1], status: body.status }, 200, cors);
    }

    if (branchMatch && request.method === "POST") {
      const tenantId = branchMatch[1];
      let body: { name?: string; code?: string; address?: string };
      try { body = await request.json() as { name?: string; code?: string; address?: string }; } catch { return json({ error: "Invalid JSON body" }, 400, cors); }
      const name = body.name?.trim() ?? ""; const code = body.code?.trim().toUpperCase() ?? "";
      if (name.length < 2 || name.length > 120 || !/^[A-Z0-9_-]{2,20}$/.test(code)) return json({ error: "Provide branch name and a 2–20 character branch code" }, 400, cors);
      const tenant = await env.DB.prepare("SELECT id FROM tenants WHERE id = ?").bind(tenantId).first<{ id: string }>();
      if (!tenant) return json({ error: "Company not found" }, 404, cors);
      const id = crypto.randomUUID();
      try {
        await env.DB.prepare("INSERT INTO branches (id, tenant_id, name, code, address) VALUES (?, ?, ?, ?, ?)")
          .bind(id, tenantId, name, code, body.address?.trim() || null).run();
      } catch { return json({ error: "Branch code already exists for this company" }, 409, cors); }
      return json({ branch: { id, tenantId, name, code, address: body.address?.trim() || null, status: "active" } }, 201, cors);
    }

    return json({ error: "Not found" }, 404, cors);
  }
};
