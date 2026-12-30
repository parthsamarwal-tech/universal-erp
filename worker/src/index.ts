import { codeDateParts, renderGeneratedCode, type CodeSetting } from "./code-generation";
export interface Env {
  ALLOWED_ORIGIN?: string;
  FIREBASE_PROJECT_ID?: string;
  SUPER_ADMIN_BOOTSTRAP_KEY?: string;
  GMAIL_CLIENT_ID?: string;
  GMAIL_CLIENT_SECRET?: string;
  GMAIL_TOKEN_ENCRYPTION_KEY?: string;
  DB: D1Database;
}

interface FirebaseClaims {
  iss: string; aud: string; sub: string; email?: string;
  email_verified?: boolean; iat: number; exp: number; auth_time: number;
}
interface Account { uid: string; email: string | null; global_role: string; status: string; }
interface Tenant { id: string; name: string; slug: string; status: string; created_at: string; }
const TENANT_ROLES = ["owner", "admin", "manager", "staff", "viewer"] as const;
type TenantRole = typeof TENANT_ROLES[number];
function validRole(value: unknown): value is TenantRole { return typeof value === "string" && (TENANT_ROLES as readonly string[]).includes(value); }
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
function toBase64(bytes: Uint8Array): string {
  let binary = ""; for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}
async function gmailEncryptionKey(secret: string): Promise<CryptoKey> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
  return crypto.subtle.importKey("raw", digest, "AES-GCM", false, ["encrypt", "decrypt"]);
}
async function encryptRefreshToken(token: string, secret: string): Promise<{ iv: string; ciphertext: string }> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await gmailEncryptionKey(secret);
  const encrypted = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(token));
  return { iv: toBase64(iv), ciphertext: toBase64(new Uint8Array(encrypted)) };
}

async function decryptRefreshToken(ciphertext: string, iv: string, secret: string): Promise<string> {
  const decode = (value: string) => Uint8Array.from(atob(value), c => c.charCodeAt(0));
  const key = await gmailEncryptionKey(secret);
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: decode(iv) }, key, decode(ciphertext));
  return new TextDecoder().decode(plain);
}
function base64Url(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = ""; for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
async function sendGmailInvitation(env: Env, recipient: string, role: string, company: string, invitationId: string): Promise<boolean> {
  if (!env.GMAIL_CLIENT_ID || !env.GMAIL_CLIENT_SECRET || !env.GMAIL_TOKEN_ENCRYPTION_KEY) return false;
  const stored = await env.DB.prepare("SELECT encrypted_value, iv FROM integration_secrets WHERE provider = 'gmail' AND secret_name = 'refresh_token'").first<{encrypted_value:string;iv:string}>();
  if (!stored) return false;
  const refreshToken = await decryptRefreshToken(stored.encrypted_value, stored.iv, env.GMAIL_TOKEN_ENCRYPTION_KEY);
  const response = await fetch("https://oauth2.googleapis.com/token", { method:"POST", headers:{"content-type":"application/x-www-form-urlencoded"}, body:new URLSearchParams({client_id:env.GMAIL_CLIENT_ID,client_secret:env.GMAIL_CLIENT_SECRET,refresh_token:refreshToken,grant_type:"refresh_token"}) });
  const tokens = await response.json() as {access_token?:string;error?:string};
  if (!response.ok || !tokens.access_token) throw new Error(`GMAIL_TOKEN_REFRESH_${tokens.error || response.status}`);
  // gmail.send scope is sufficient to send mail. Avoid users.getProfile,
  // which requires additional Gmail metadata/read scopes.
  const message = [
    `To: ${recipient}`,
    `Subject: Invitation to join ${company} on Universal ERP`,
    "MIME-Version: 1.0", "Content-Type: text/plain; charset=UTF-8", "",
    "Hello,", "", `You have been invited to join ${company} on Universal ERP as ${role}.`,
    "", "Sign in to Universal ERP using this invited email address:", `https://universal-erp-frontend.pages.dev/?invite=${encodeURIComponent(invitationId)}`,
    "", "Your company access will activate after you sign in.", "", "Regards,", "Universal ERP"
  ].join("\r\n");
  const raw = base64Url(message);
  const sent = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {method:"POST",headers:{authorization:`Bearer ${tokens.access_token}`,"content-type":"application/json"},body:JSON.stringify({raw})});
  if (!sent.ok) {
    const failure = await sent.json().catch(() => ({})) as { error?: { status?: string; message?: string } };
    throw new Error(`GMAIL_SEND_${failure.error?.status || sent.status}`);
  }
  return true;
}



async function prepareGeneratedCode(env:Env,tenantId:string,actorUid:string,entityKey:string,moduleKey:string,label:string,recordId:string,branchId:string|null=null) {
 await env.DB.prepare(`INSERT INTO code_generation_settings
  (id,tenant_id,entity_key,module_key,label,enabled,prefix,separator,padding,reset_frequency,include_year,updated_by)
  VALUES (?,?,?,?,?,1,?,'-',6,'never','none',?)
  ON CONFLICT(tenant_id,entity_key) DO NOTHING`)
  .bind(crypto.randomUUID(),tenantId,entityKey,moduleKey,label,entityKey.toUpperCase().replace(/[^A-Z0-9]/g,"").slice(0,4),actorUid).run();
 const setting=await env.DB.prepare("SELECT * FROM code_generation_settings WHERE tenant_id=? AND entity_key=?")
  .bind(tenantId,entityKey).first<CodeSetting>();
 if(!setting||!setting.enabled) throw new Error("AUTO_CODE_DISABLED");
 let branchCode="";
 if(branchId){
  const branch=await env.DB.prepare("SELECT code FROM branches WHERE id=? AND tenant_id=? AND status='active'")
   .bind(branchId,tenantId).first<{code:string}>();
  if(!branch) throw new Error("INVALID_BRANCH");
  branchCode=branch.code;
 }
 const parts=codeDateParts(new Date(),setting.reset_frequency,setting.include_year,setting.date_format);
 const scope=(setting.reset_frequency==="never"?"all":parts.scope)+(branchId?":branch:"+branchId:"");
 const seq=await env.DB.prepare("INSERT INTO code_generation_sequences (tenant_id,entity_key,scope_key,next_value) VALUES (?,?,?,2) ON CONFLICT(tenant_id,entity_key,scope_key) DO UPDATE SET next_value=code_generation_sequences.next_value+1,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') RETURNING next_value-1 AS allocated")
  .bind(tenantId,entityKey,scope).first<{allocated:number}>();
 if(!seq?.allocated) throw new Error("AUTO_CODE_ALLOCATION_FAILED");
 const code=renderGeneratedCode(setting,seq.allocated,{company:setting.company_prefix,branch:setting.branch_prefix||branchCode,year:parts.year,date:parts.date});
 const reservationId=crypto.randomUUID();
 const reservation=env.DB.prepare("INSERT INTO generated_codes (id,tenant_id,branch_id,entity_key,scope_key,sequence_value,code,record_id,status,reserved_by,assigned_at) VALUES (?,?,?,?,?,?,?,?,'assigned',?,strftime('%Y-%m-%dT%H:%M:%fZ','now'))")
  .bind(reservationId,tenantId,branchId,entityKey,scope,seq.allocated,code,recordId,actorUid);
 return {code,reservation};
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const origin = request.headers.get("Origin");
    // Keep the production Pages origin explicitly allowlisted; normalize dashboard values
    // so an accidental trailing slash does not silently disable CORS.
    const normalizeOrigin = (value: string) => {
      const trimmed = value.trim();
      return trimmed.endsWith("/") ? trimmed.slice(0, -1) : trimmed;
    };
    const allowedOrigins = new Set(
      [env.ALLOWED_ORIGIN, "https://universal-erp-frontend.pages.dev"]
        .filter((value): value is string => Boolean(value))
        .map(normalizeOrigin)
    );
    const normalizedOrigin = origin ? normalizeOrigin(origin) : undefined;
    const originAllowed = !origin || (normalizedOrigin !== undefined && allowedOrigins.has(normalizedOrigin));
    const cors: HeadersInit = {
      ...(origin && originAllowed ? { "access-control-allow-origin": origin } : {}),
      "access-control-allow-methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS",
      "access-control-allow-headers": "Content-Type,Authorization,X-Bootstrap-Key",
      "access-control-max-age": "86400",
      "vary": "Origin"
    };
    if (!originAllowed) return json({ error: "Origin not allowed" }, 403, cors);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    try {
    const url = new URL(request.url);
    if (url.pathname === "/health" && request.method === "GET") return json({ ok: true, service: "universal-erp-api" }, 200, cors);
    const gmailCallbackUrl = "https://universal-erp-api.parthsamarwal.workers.dev/api/integrations/gmail/callback";
    if (url.pathname === "/api/integrations/gmail/callback" && request.method === "GET") {
      const code = url.searchParams.get("code");
      const state = url.searchParams.get("state");
      const oauthError = url.searchParams.get("error");
      if (oauthError) return new Response("Gmail authorization was denied. You can close this tab.", { status: 400, headers: { "content-type": "text/plain; charset=utf-8" } });
      if (!code || !state) return new Response("Missing OAuth code or state.", { status: 400 });
      if (!env.GMAIL_CLIENT_ID || !env.GMAIL_CLIENT_SECRET || !env.GMAIL_TOKEN_ENCRYPTION_KEY) return new Response("Gmail OAuth server secrets are not configured.", { status: 503 });
      const pending = await env.DB.prepare("SELECT state, created_at FROM gmail_oauth_states WHERE state = ?").bind(state).first<{state:string;created_at:string}>();
      if (!pending) return new Response("Invalid or already-used OAuth state.", { status: 400 });
      await env.DB.prepare("DELETE FROM gmail_oauth_states WHERE state = ?").bind(state).run();
      const age = Date.now() - Date.parse(pending.created_at);
      if (!Number.isFinite(age) || age > 10 * 60 * 1000 || age < 0) return new Response("OAuth state expired. Start Gmail connection again.", { status: 400 });
      const tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
        method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ code, client_id: env.GMAIL_CLIENT_ID, client_secret: env.GMAIL_CLIENT_SECRET, redirect_uri: gmailCallbackUrl, grant_type: "authorization_code" })
      });
      const tokenData = await tokenResponse.json() as { refresh_token?: string; access_token?: string; error?: string };
      if (!tokenResponse.ok || !tokenData.refresh_token) return new Response("Google did not return a refresh token. Reconnect and approve access again.", { status: 400 });
      const encrypted = await encryptRefreshToken(tokenData.refresh_token, env.GMAIL_TOKEN_ENCRYPTION_KEY);
      await env.DB.prepare("INSERT INTO integration_secrets (provider, secret_name, encrypted_value, iv) VALUES ('gmail', 'refresh_token', ?, ?) ON CONFLICT(provider, secret_name) DO UPDATE SET encrypted_value = excluded.encrypted_value, iv = excluded.iv, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')")
        .bind(encrypted.ciphertext, encrypted.iv).run();
      return new Response("Gmail authorization connected successfully to Universal ERP. You can close this tab.", { headers: { "content-type": "text/plain; charset=utf-8" } });
    }


    const publicInvitationMatch = url.pathname.match(/^\/api\/invitations\/([A-Za-z0-9-]+)$/i);
    if (publicInvitationMatch && request.method === "GET") {
      const invitation = await env.DB.prepare("SELECT i.id, i.email, i.role, i.status, t.name AS company FROM tenant_invitations i JOIN tenants t ON t.id = i.tenant_id WHERE i.id = ?")
        .bind(publicInvitationMatch[1]).first<{ id: string; email: string; role: string; status: string; company: string }>();
      if (!invitation || invitation.status !== "pending") return json({ error: "This invitation is invalid, expired, or already accepted." }, 404, cors);
      return json({ invitation: { id: invitation.id, email: invitation.email, role: invitation.role, company: invitation.company } }, 200, cors);
    }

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

    const acceptInvitationMatch = url.pathname.match(/^\/api\/invitations\/([A-Za-z0-9-]+)\/accept$/i);
    if (acceptInvitationMatch && request.method === "POST") {
      const acceptedAuth = await authenticate(request, env);
      if (isResponse(acceptedAuth)) return json(await acceptedAuth.json(), acceptedAuth.status, cors);
      // The invitation URL is a high-entropy, email-delivered bearer link. Requiring Firebase email_verified here caused legitimate invitees to get stuck when Firebase's verification state lagged. Access still requires an authenticated Firebase account whose email exactly matches the invitation.
      const invitation = await env.DB.prepare("SELECT id, tenant_id, email, role, status FROM tenant_invitations WHERE id = ?")
        .bind(acceptInvitationMatch[1]).first<{ id: string; tenant_id: string; email: string; role: TenantRole; status: string }>();
      if (!invitation || !["pending", "accepted"].includes(invitation.status)) return json({ error: "This invitation is invalid or revoked." }, 404, cors);
      if (!acceptedAuth.claims.email || acceptedAuth.claims.email.toLowerCase() !== invitation.email.toLowerCase()) return json({ error: "Sign in using the email address that received this invitation." }, 403, cors);
      const tenant = await env.DB.prepare("SELECT id FROM tenants WHERE id = ? AND status = 'active'").bind(invitation.tenant_id).first<{ id: string }>();
      if (!tenant) return json({ error: "This company workspace is not active. Contact the Super Admin." }, 409, cors);
      // Idempotent acceptance: an authenticated invitee with the exact invited email can safely retry if the invitation
      // was already marked accepted but the workspace membership needs repair.
      await env.DB.batch([
        env.DB.prepare("INSERT INTO tenant_members (tenant_id, uid, role) VALUES (?, ?, ?) ON CONFLICT(tenant_id, uid) DO UPDATE SET role = excluded.role, status = 'active'").bind(invitation.tenant_id, acceptedAuth.claims.sub, invitation.role),
        env.DB.prepare("UPDATE tenant_invitations SET status = 'accepted' WHERE id = ? AND status = 'pending'").bind(invitation.id)
      ]);
      return json({ accepted: true, companyRole: invitation.role, companyId: invitation.tenant_id }, 200, cors);
    }

    const auth = await authenticate(request, env);
    if (isResponse(auth)) return json(await auth.json(), auth.status, cors);
    const isSuperAdmin = auth.account.global_role === "super_admin";

    if (url.pathname === "/api/my/tenants" && request.method === "GET") {
      // A verified identity can auto-activate only its own still-pending invitation.
      // This also repairs an existing disabled membership, but never reactivates an
      // already-accepted or revoked invitation without a fresh pending invitation.
      if (auth.claims.email && auth.claims.email_verified === true) {
        await env.DB.batch([
          env.DB.prepare(`INSERT INTO tenant_members (tenant_id, uid, role)
            SELECT i.tenant_id, ?, i.role FROM tenant_invitations i
            JOIN tenants t ON t.id = i.tenant_id
            WHERE lower(i.email) = lower(?) AND i.status = 'pending' AND t.status = 'active'
            ON CONFLICT(tenant_id, uid) DO UPDATE SET role = excluded.role, status = 'active'`
          ).bind(auth.claims.sub, auth.claims.email),
          env.DB.prepare(`UPDATE tenant_invitations SET status = 'accepted'
            WHERE lower(email) = lower(?) AND status = 'pending'
            AND tenant_id IN (SELECT id FROM tenants WHERE status = 'active')`)
            .bind(auth.claims.email)
        ]);
        // If a membership row already exists in disabled state, activate it only
        // when a pending invitation for this exact verified email was just accepted.
        await env.DB.prepare(`UPDATE tenant_members SET status = 'active'
          WHERE uid = ? AND tenant_id IN (
            SELECT tenant_id FROM tenant_invitations
            WHERE lower(email) = lower(?) AND status = 'accepted'
          ) AND EXISTS (
            SELECT 1 FROM tenant_invitations i
            WHERE i.tenant_id = tenant_members.tenant_id
              AND lower(i.email) = lower(?) AND i.status = 'accepted'
          )`).bind(auth.claims.sub, auth.claims.email, auth.claims.email).run();
      }
      const result = await env.DB.prepare(`SELECT t.id, t.name, t.slug, t.status, t.created_at,
        m.role AS membership_role FROM tenant_members m JOIN tenants t ON t.id = m.tenant_id
        WHERE m.uid = ? AND m.status = 'active' AND t.status = 'active' ORDER BY t.name`)
        .bind(auth.claims.sub).all();
      return json({ tenants: result.results ?? [] }, 200, cors);
    }

    const permissionMatch = url.pathname.match(/^\/api\/admin\/tenants\/([a-f0-9-]+)\/permissions$/i);
    if (permissionMatch) {
      const tenantId = permissionMatch[1];
      const member = isSuperAdmin ? { role: "owner" } : await env.DB.prepare("SELECT role FROM tenant_members WHERE tenant_id = ? AND uid = ? AND status = 'active'").bind(tenantId, auth.claims.sub).first<{ role: string }>();
      if (!member || !["owner", "admin"].includes(member.role)) return json({ error: "Only company owners and admins can manage role permissions" }, 403, cors);
      const modules = ["dashboard", "branches", "users", "audit", "modules", "finance", "hr", "crm", "inventory", "procurement"];
      const actions = ["read", "create", "update", "delete"];
      if (request.method === "GET") {
        const rows = await env.DB.prepare("SELECT role, module, action, allowed FROM role_permissions WHERE tenant_id = ?").bind(tenantId).all<{ role: string; module: string; action: string; allowed: number }>();
        const permissions: Record<string, Record<string, string[]>> = {};
        for (const role of ["manager", "staff", "viewer"]) {
          permissions[role] = {};
          for (const module of modules) permissions[role][module] = actions.filter(action => {
            const stored = (rows.results ?? []).find(row => row.role === role && row.module === module && row.action === action);
            return stored ? stored.allowed === 1 : (role === "manager" && action === "read" && ["dashboard", "branches", "modules", "finance", "hr", "crm", "inventory", "procurement"].includes(module)) || (role === "staff" && action === "read" && ["dashboard", "branches"].includes(module)) || (role === "viewer" && action === "read" && module === "dashboard");
          });
        }
        return json({ modules, actions, permissions }, 200, cors);
      }
      if (request.method === "PUT") {
        let body: { permissions?: Record<string, Record<string, string[]>> };
        try { body = await request.json() as typeof body; } catch { return json({ error: "Invalid JSON body" }, 400, cors); }
        if (!body.permissions || typeof body.permissions !== "object") return json({ error: "Permission matrix is required" }, 400, cors);
        const statements = [env.DB.prepare("DELETE FROM role_permissions WHERE tenant_id = ? AND role IN ('manager','staff','viewer')").bind(tenantId)];
        for (const role of ["manager", "staff", "viewer"]) for (const module of modules) {
          const selected = body.permissions[role]?.[module];
          if (!Array.isArray(selected) || selected.some(action => !actions.includes(action))) return json({ error: `Invalid permissions for ${role}/${module}` }, 400, cors);
          for (const action of actions) statements.push(env.DB.prepare("INSERT INTO role_permissions (tenant_id, role, module, action, allowed, updated_by) VALUES (?, ?, ?, ?, ?, ?)").bind(tenantId, role, module, action, selected.includes(action) ? 1 : 0, auth.claims.sub));
        }
        statements.push(env.DB.prepare("INSERT INTO audit_logs (id, tenant_id, actor_uid, action, entity_type, entity_id, details) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(crypto.randomUUID(), tenantId, auth.claims.sub, "permissions.updated", "role_permissions", tenantId, JSON.stringify({ roles: ["manager", "staff", "viewer"] })));
        await env.DB.batch(statements);
        return json({ updated: true }, 200, cors);
      }
      return json({ error: "Method not allowed" }, 405, cors);
    }

    const scopedTenantMatch = url.pathname.match(/^\/api\/admin\/tenants\/([a-f0-9-]+)(?:\/|$)/i);
    if (scopedTenantMatch && !isSuperAdmin) {
      const membership = await env.DB.prepare(`SELECT m.role FROM tenant_members m JOIN tenants t ON t.id = m.tenant_id
        WHERE m.tenant_id = ? AND m.uid = ? AND m.status = 'active' AND t.status = 'active'`)
        .bind(scopedTenantMatch[1], auth.claims.sub).first<{ role: string }>();
      if (!membership) return json({ error: "Active company membership required" }, 403, cors);
      if (!["owner", "admin"].includes(membership.role)) {
        const tail = url.pathname.slice(scopedTenantMatch[0].length);
        const module = tail.startsWith("module-records") || tail.startsWith("module-catalog") ? "modules" : tail.startsWith("branches") ? "branches" : tail.startsWith("users") || tail.startsWith("invitations") ? "users" : tail.startsWith("audit-logs") ? "audit" : tail.startsWith("employees") || tail.startsWith("departments") || tail.startsWith("designations") || tail.startsWith("attendance") || tail.startsWith("leaves") || tail.startsWith("payroll") ? "hr" : tail.startsWith("finance") ? "finance" : tail.startsWith("crm") ? "crm" : tail.startsWith("inventory") ? "inventory" : tail.startsWith("procurement") || tail.startsWith("purchase") ? "procurement" : tail.startsWith("sales") ? "crm" : "dashboard";
        const action = request.method === "GET" ? "read" : request.method === "POST" ? "create" : request.method === "PATCH" || request.method === "PUT" ? "update" : request.method === "DELETE" ? "delete" : "read";
        const permission = await env.DB.prepare("SELECT allowed FROM role_permissions WHERE tenant_id = ? AND role = ? AND module = ? AND action = ?").bind(scopedTenantMatch[1], membership.role, module, action).first<{ allowed: number }>();
        const defaults = (membership.role === "manager" && action === "read" && ["dashboard", "branches", "modules", "finance", "hr", "crm", "inventory", "procurement"].includes(module)) || (membership.role === "staff" && action === "read" && ["dashboard", "branches"].includes(module)) || (membership.role === "viewer" && action === "read" && module === "dashboard");
        if (!(permission ? permission.allowed === 1 : defaults)) return json({ error: "Your role does not have permission for this action", module, action }, 403, cors);
      }
    }


    const codeSettingsMatch=url.pathname.match(/^\/api\/admin\/tenants\/([a-f0-9-]+)\/code-generation\/settings$/i);
    if(codeSettingsMatch && request.method==="GET"){
      const rows=await env.DB.prepare("SELECT * FROM code_generation_settings WHERE tenant_id=? ORDER BY module_key,entity_key").bind(codeSettingsMatch[1]).all<CodeSetting>();
      return json({settings:rows.results??[]},200,cors);
    }
    if(codeSettingsMatch && request.method==="PUT"){
      let body:{settings?:Array<Partial<CodeSetting>>};try{body=await request.json() as {settings?:Array<Partial<CodeSetting>>};}catch{return json({error:"Invalid JSON body"},400,cors);}
      if(!Array.isArray(body.settings)||body.settings.length>500)return json({error:"settings must be an array (maximum 500)"},400,cors);
      const statements=[];
      for(const x of body.settings){
        const entity=String(x.entity_key??"").trim().toLowerCase(),label=String(x.label??"").trim(),module=String(x.module_key??"").trim().toLowerCase(),sep=String(x.separator??"-"),padding=Number(x.padding??6),reset=String(x.reset_frequency??"never"),year=String(x.include_year??"none"),pattern=x.custom_pattern==null?null:String(x.custom_pattern);
        if(!/^[a-z][a-z0-9_]{1,79}$/.test(entity)||!label||label.length>120||!module||module.length>80||sep.length>3||!Number.isInteger(padding)||padding<1||padding>18||!["never","daily","monthly","yearly","financial_year"].includes(reset)||!["none","calendar","financial"].includes(year)||(pattern&&pattern.length>160))return json({error:"Invalid code-generation setting",entity},400,cors);
        const existing=await env.DB.prepare("SELECT * FROM code_generation_settings WHERE tenant_id=? AND entity_key=?").bind(codeSettingsMatch[1],entity).first<CodeSetting>();
        const id=existing?.id??crypto.randomUUID(),enabled=x.enabled===0?0:1,allow=x.allow_manual_override===1?1:0;
        const vals=[enabled,String(x.prefix??""),String(x.suffix??""),String(x.module_prefix??""),String(x.company_prefix??""),String(x.branch_prefix??""),year,String(x.date_format??""),sep,padding,reset,pattern,allow];
        if(vals.slice(1,6).some(v=>String(v).length>24)||String(x.date_format??"").length>24)return json({error:"Code format component is too long"},400,cors);
        statements.push(env.DB.prepare(`INSERT INTO code_generation_settings (id,tenant_id,entity_key,module_key,submodule_key,label,enabled,prefix,suffix,module_prefix,company_prefix,branch_prefix,include_year,date_format,separator,padding,reset_frequency,custom_pattern,allow_manual_override,updated_by)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(tenant_id,entity_key) DO UPDATE SET module_key=excluded.module_key,submodule_key=excluded.submodule_key,label=excluded.label,enabled=excluded.enabled,prefix=excluded.prefix,suffix=excluded.suffix,module_prefix=excluded.module_prefix,company_prefix=excluded.company_prefix,branch_prefix=excluded.branch_prefix,include_year=excluded.include_year,date_format=excluded.date_format,separator=excluded.separator,padding=excluded.padding,reset_frequency=excluded.reset_frequency,custom_pattern=excluded.custom_pattern,allow_manual_override=excluded.allow_manual_override,updated_by=excluded.updated_by,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')`).bind(id,codeSettingsMatch[1],entity,module,x.submodule_key??null,label,...vals,auth.claims.sub));
        statements.push(env.DB.prepare("INSERT INTO code_generation_audit (id,tenant_id,entity_key,action,actor_uid,before_json,after_json) VALUES (?,?,?,?,?,?,?)").bind(crypto.randomUUID(),codeSettingsMatch[1],entity,"settings.updated",auth.claims.sub,existing?JSON.stringify(existing):null,JSON.stringify(x)));
      }
      if(statements.length)await env.DB.batch(statements);
      return json({updated:true,count:body.settings.length},200,cors);
    }
    const codeGenerateMatch=url.pathname.match(/^\/api\/admin\/tenants\/([a-f0-9-]+)\/code-generation\/([a-z][a-z0-9_]{1,79})\/generate$/i);
    if(codeGenerateMatch && request.method==="POST"){
      let body:{branchId?:string};try{body=await request.json() as {branchId?:string};}catch{return json({error:"Invalid JSON body"},400,cors);}
      const tenantId=codeGenerateMatch[1],entity=codeGenerateMatch[2],setting=await env.DB.prepare("SELECT * FROM code_generation_settings WHERE tenant_id=? AND entity_key=?").bind(tenantId,entity).first<CodeSetting>();
      if(!setting||!setting.enabled)return json({error:"Code generation is not configured or disabled"},409,cors);
      let branchId:string|null=null,branchCode="";
      if(body.branchId){const b=await env.DB.prepare("SELECT id,code FROM branches WHERE id=? AND tenant_id=? AND status='active'").bind(body.branchId,tenantId).first<{id:string;code:string}>();if(!b)return json({error:"Invalid branch for this company"},400,cors);branchId=b.id;branchCode=b.code;}
      const p=codeDateParts(new Date(),setting.reset_frequency,setting.include_year,setting.date_format),scope=(setting.reset_frequency==="never"?"all":p.scope)+(branchId?":branch:"+branchId:"");
      const seq=await env.DB.prepare("INSERT INTO code_generation_sequences (tenant_id,entity_key,scope_key,next_value) VALUES (?,?,?,2) ON CONFLICT(tenant_id,entity_key,scope_key) DO UPDATE SET next_value=code_generation_sequences.next_value+1,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') RETURNING next_value-1 AS allocated").bind(tenantId,entity,scope).first<{allocated:number}>();
      if(!seq?.allocated)return json({error:"Sequence allocation failed"},503,cors);
      const code=renderGeneratedCode(setting,seq.allocated,{company:setting.company_prefix,branch:setting.branch_prefix||branchCode,year:p.year,date:p.date}),id=crypto.randomUUID();
      try{await env.DB.prepare("INSERT INTO generated_codes (id,tenant_id,branch_id,entity_key,scope_key,sequence_value,code,status,reserved_by) VALUES (?,?,?,?,?,?,?,'reserved',?)").bind(id,tenantId,branchId,entity,scope,seq.allocated,code,auth.claims.sub).run();}catch{return json({error:"Code reservation conflict; request a fresh code"},409,cors);}
      return json({code,reservationId:id,entityKey:entity,sequence:seq.allocated,status:"reserved"},201,cors);
    }

    const moduleCatalogMatch = url.pathname.match(/^\/api\/admin\/tenants\/([a-f0-9-]+)\/module-catalog$/i);
    if (moduleCatalogMatch && request.method === "GET") {
      const tenantId = moduleCatalogMatch[1];
      const moduleKey = (url.searchParams.get("module") || "").trim();
      const modules = await env.DB.prepare(`SELECT m.id, m.module_key AS moduleKey, m.module_name AS moduleName, m.category, m.description,
        COUNT(DISTINCT f.submodule_key) AS screenCount, COUNT(f.id) AS fieldCount
        FROM erp_module_definitions m LEFT JOIN erp_module_field_definitions f ON f.module_id = m.id AND f.active = 1
        WHERE m.active = 1 GROUP BY m.id ORDER BY m.category, m.module_name`).all();
      if (!moduleKey) return json({ modules: modules.results ?? [] }, 200, cors);
      const module = await env.DB.prepare("SELECT id, module_key AS moduleKey, module_name AS moduleName FROM erp_module_definitions WHERE module_key = ? AND active = 1").bind(moduleKey).first<{id:string;moduleKey:string;moduleName:string}>();
      if (!module) return json({ error: "Module not found" }, 404, cors);
      const screens = await env.DB.prepare(`SELECT submodule_key AS screenKey, submodule_name AS screenName, COUNT(*) AS fieldCount
        FROM erp_module_field_definitions WHERE module_id = ? AND active = 1 GROUP BY submodule_key, submodule_name ORDER BY MIN(display_order), submodule_name`).bind(module.id).all();
      const screenKey = (url.searchParams.get("screen") || "").trim();
      const fields = screenKey ? await env.DB.prepare(`SELECT field_key AS fieldKey, field_label AS fieldLabel, data_type AS dataType, required, options_json AS optionsJson, validation_json AS validationJson, display_order AS displayOrder
        FROM erp_module_field_definitions WHERE module_id = ? AND submodule_key = ? AND active = 1 ORDER BY display_order, field_label`).bind(module.id, screenKey).all() : { results: [] };
      return json({ module, screens: screens.results ?? [], fields: fields.results ?? [] }, 200, cors);
    }

    const moduleRecordsMatch = url.pathname.match(/^\/api\/admin\/tenants\/([a-f0-9-]+)\/module-records(?:\/([a-f0-9-]+))?$/i);
    if (moduleRecordsMatch) {
      const tenantId = moduleRecordsMatch[1];
      // Branch assignments constrain branch-owned module records for non-admin users.
      // Company-wide records (branch_id IS NULL) remain visible within the tenant.
      let assignedBranchIds: string[] | null = null;
      if (!isSuperAdmin) {
        const accessRole = await env.DB.prepare("SELECT role FROM tenant_members WHERE tenant_id = ? AND uid = ? AND status = 'active'")
          .bind(tenantId, auth.claims.sub).first<{ role: string }>();
        if (accessRole && !["owner", "admin"].includes(accessRole.role)) {
          const assignments = await env.DB.prepare("SELECT branch_id FROM branch_members WHERE tenant_id = ? AND uid = ?")
            .bind(tenantId, auth.claims.sub).all<{ branch_id: string }>();
          assignedBranchIds = (assignments.results ?? []).map(row => row.branch_id);
        }
      }
      if (request.method !== "GET" && !isSuperAdmin) {
        const writer = await env.DB.prepare("SELECT role FROM tenant_members WHERE tenant_id = ? AND uid = ? AND status = 'active'").bind(tenantId, auth.claims.sub).first<{ role: string }>();
        if (!writer || !["owner", "admin"].includes(writer.role)) return json({ error: "Only company owners and admins can create, update, or delete module records" }, 403, cors);
      }
      const recordId = moduleRecordsMatch[2];
      const validateRecordData = async (moduleKey: string, screenKey: string, data: unknown): Promise<string | null> => {
        if (!data || typeof data !== "object" || Array.isArray(data)) return "Record data must be an object";
        const module = await env.DB.prepare("SELECT id FROM erp_module_definitions WHERE module_key = ? AND active = 1").bind(moduleKey).first<{id:string}>();
        if (!module) return "Module not found";
        const definitions = await env.DB.prepare("SELECT field_key, field_label, required, data_type FROM erp_module_field_definitions WHERE module_id = ? AND submodule_key = ? AND active = 1").bind(module.id, screenKey).all<{field_key:string;field_label:string;required:number;data_type:string}>();
        if (!definitions.results?.length) return "Screen not found";
        const values = data as Record<string, unknown>;
        const allowed = new Set(definitions.results.map(field => field.field_key));
        for (const key of Object.keys(values)) if (!allowed.has(key)) return `Unknown field: ${key}`;
        for (const field of definitions.results) {
          const value = values[field.field_key];
          if (field.required === 1 && (value === undefined || value === null || value === "")) return `${field.field_label} is required`;
          if (value !== undefined && value !== null && value !== "") {
            if (["number", "decimal"].includes(field.data_type) && (typeof value !== "number" || !Number.isFinite(value))) return `${field.field_label} must be numeric`;
            if (field.data_type === "boolean" && typeof value !== "boolean") return `${field.field_label} must be true or false`;
            if (["text", "textarea", "email", "tel", "url", "date", "datetime", "select", "multiselect"].includes(field.data_type) && typeof value !== "string" && !Array.isArray(value)) return `${field.field_label} has an invalid value`;
          }
        }
        return null;
      };
      if (request.method === "GET" && !recordId) {
        const moduleKey = (url.searchParams.get("module") || "").trim();
        const screenKey = (url.searchParams.get("screen") || "").trim();
        if (!moduleKey || !screenKey) return json({ error: "Module and screen are required" }, 400, cors);
        const branchClause = assignedBranchIds === null ? "" : assignedBranchIds.length
          ? ` AND (branch_id IS NULL OR branch_id IN (${assignedBranchIds.map(() => "?").join(",")}))`
          : " AND branch_id IS NULL";
        const rows = await env.DB.prepare(`SELECT id, branch_id AS branchId, record_code AS recordCode, record_data_json AS dataJson, status, remarks, created_at AS createdAt, updated_at AS updatedAt
          FROM erp_module_records WHERE tenant_id = ? AND module_key = ? AND submodule_key = ? AND deleted_at IS NULL${branchClause} ORDER BY updated_at DESC LIMIT 200`)
          .bind(tenantId, moduleKey, screenKey, ...(assignedBranchIds ?? [])).all();
        const records = (rows.results ?? []).map((row: Record<string, unknown>) => ({ ...row, data: (() => { try { return JSON.parse(String(row.dataJson || "{}")); } catch { return {}; } })() }));
        return json({ records }, 200, cors);
      }
      if (request.method === "POST" && !recordId) {
        let body: { moduleKey?:string; screenKey?:string; data?:unknown; recordCode?:string; remarks?:string };
        try { body = await request.json() as typeof body; } catch { return json({ error: "Invalid JSON body" }, 400, cors); }
        const moduleKey = body.moduleKey?.trim() || ""; const screenKey = body.screenKey?.trim() || "";
        if (!moduleKey || !screenKey) return json({ error: "Module and screen are required" }, 400, cors);
        const validationError = await validateRecordData(moduleKey, screenKey, body.data);
        if (validationError) return json({ error: validationError }, 400, cors);
        // Module records receive a permanent server code; manual codes require an explicit setting and owner/admin authorization.
        const entityKey = (moduleKey + "_" + screenKey).toLowerCase().replace(/[^a-z0-9_]/g, "_").replace(/^([^a-z])/, "e_$1").padEnd(2, "_");
        // Every catalogue screen is code-enabled by default. An administrator can
        // subsequently customize or disable its setting in Universal Code Generation.
        await env.DB.prepare(`INSERT INTO code_generation_settings
          (id,tenant_id,entity_key,module_key,label,enabled,prefix,separator,padding,reset_frequency,include_year,updated_by)
          VALUES (?,?,?,?,?,1,?,'-',6,'never','none',?)
          ON CONFLICT(tenant_id,entity_key) DO NOTHING`)
          .bind(crypto.randomUUID(), tenantId, entityKey, moduleKey.toLowerCase().replace(/[^a-z0-9_]/g, "_"), screenKey, entityKey.toUpperCase().replace(/_/g, "").slice(0,4), auth.claims.sub).run();
        const setting = await env.DB.prepare("SELECT * FROM code_generation_settings WHERE tenant_id = ? AND entity_key = ?")
          .bind(tenantId, entityKey).first<CodeSetting>();
        if (!setting || !setting.enabled) return json({ error: `Automatic code generation is disabled for screen "${screenKey}". Enable entity "${entityKey}" in Universal Code Generation settings first.` }, 409, cors);
        const recordData = body.data as Record<string, unknown>;
        const requestedBranchId = typeof recordData.branchId === "string" ? recordData.branchId : null;
        let branchId: string | null = null, branchCode = "";
        if (requestedBranchId) {
          const branch = await env.DB.prepare("SELECT id,code FROM branches WHERE id=? AND tenant_id=? AND status='active'")
            .bind(requestedBranchId, tenantId).first<{id:string;code:string}>();
          if (!branch) return json({ error: "Invalid branch for this company" }, 400, cors);
          branchId = branch.id; branchCode = branch.code;
        }
        const requestedCode = typeof body.recordCode === "string" ? body.recordCode.trim() : "";
        if (requestedCode) {
          const membership = await env.DB.prepare("SELECT role FROM tenant_members WHERE tenant_id=? AND uid=? AND status='active'")
            .bind(tenantId, auth.claims.sub).first<{role:string}>();
          if (setting.allow_manual_override !== 1 || !membership || !["owner","admin"].includes(membership.role)) {
            return json({ error: "Manual code override is not enabled or you do not have permission" }, 403, cors);
          }
          if (requestedCode.length < 2 || requestedCode.length > 80 || !/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(requestedCode)) {
            return json({ error: "Manual code must be 2-80 characters and contain only letters, numbers, dot, underscore, slash or hyphen" }, 400, cors);
          }
        }
        const parts = codeDateParts(new Date(), setting.reset_frequency, setting.include_year, setting.date_format);
        const scope = (setting.reset_frequency === "never" ? "all" : parts.scope) + (branchId ? ":branch:" + branchId : "");
        const sequence = await env.DB.prepare("INSERT INTO code_generation_sequences (tenant_id, entity_key, scope_key, next_value) VALUES (?, ?, ?, 2) ON CONFLICT(tenant_id, entity_key, scope_key) DO UPDATE SET next_value = code_generation_sequences.next_value + 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') RETURNING next_value - 1 AS allocated")
          .bind(tenantId, entityKey, scope).first<{allocated:number}>();
        if (!sequence?.allocated) return json({ error: "Automatic code allocation failed; retry the request." }, 503, cors);
        const generatedCode = renderGeneratedCode(setting, sequence.allocated, { company: setting.company_prefix, branch: setting.branch_prefix || branchCode, year: parts.year, date: parts.date });
        const code = requestedCode || generatedCode;
        const id = crypto.randomUUID(), reservationId = crypto.randomUUID();
        try {
          await env.DB.batch([
            env.DB.prepare("INSERT INTO generated_codes (id, tenant_id, branch_id, entity_key, scope_key, sequence_value, code, record_id, status, reserved_by, assigned_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'assigned', ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))")
              .bind(reservationId, tenantId, branchId, entityKey, scope, sequence.allocated, code, id, auth.claims.sub),
            env.DB.prepare("INSERT INTO erp_module_records (id, tenant_id, branch_id, module_key, submodule_key, record_code, record_data_json, remarks, created_by, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
              .bind(id, tenantId, branchId, moduleKey, screenKey, code, JSON.stringify(body.data), body.remarks?.trim() || null, auth.claims.sub, auth.claims.sub),
            env.DB.prepare("INSERT INTO audit_logs (id, tenant_id, actor_uid, action, entity_type, entity_id, details) VALUES (?, ?, ?, ?, ?, ?, ?)")
              .bind(crypto.randomUUID(), tenantId, auth.claims.sub, "module_record.created", "erp_module_record", id, JSON.stringify({moduleKey,screenKey,recordCode:code,codeReservationId:reservationId,manualOverride:Boolean(requestedCode)}))
          ]);
        } catch { return json({ error: "Unable to create record or assign its generated code. Retry to obtain a new code." }, 409, cors); }
        return json({ created: true, id, recordCode: code, codeReservationId: reservationId }, 201, cors);
      }
      if (recordId && request.method === "PUT") {
        let body: { data?:unknown; recordCode?:string; remarks?:string; status?:string };
        try { body = await request.json() as typeof body; } catch { return json({ error: "Invalid JSON body" }, 400, cors); }
        const existing = await env.DB.prepare("SELECT module_key AS moduleKey, submodule_key AS screenKey, branch_id AS branchId FROM erp_module_records WHERE id = ? AND tenant_id = ? AND deleted_at IS NULL").bind(recordId, tenantId).first<{moduleKey:string;screenKey:string;branchId:string|null}>();
        if (!existing) return json({ error: "Record not found" }, 404, cors);
        const validationError = await validateRecordData(existing.moduleKey, existing.screenKey, body.data);
        if (validationError) return json({ error: validationError }, 400, cors);
        const updateData = body.data as Record<string, unknown>;
        const nextBranchId = typeof updateData.branchId === "string" && updateData.branchId.trim() ? updateData.branchId.trim() : null;
        if (nextBranchId) {
          const branch = await env.DB.prepare("SELECT id FROM branches WHERE id = ? AND tenant_id = ? AND status = 'active'").bind(nextBranchId, tenantId).first();
          if (!branch) return json({ error: "Selected branch does not belong to this company or is inactive" }, 400, cors);
        }
        await env.DB.prepare("UPDATE erp_module_records SET branch_id = ?, record_data_json = ?, remarks = ?, status = ?, updated_by = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ? AND tenant_id = ?")
          .bind(nextBranchId, JSON.stringify(body.data), body.remarks?.trim() || null, body.status === "inactive" ? "inactive" : "active", auth.claims.sub, recordId, tenantId).run();
        await env.DB.prepare("INSERT INTO audit_logs (id, tenant_id, actor_uid, action, entity_type, entity_id, details) VALUES (?, ?, ?, ?, ?, ?, ?)")
          .bind(crypto.randomUUID(), tenantId, auth.claims.sub, "module_record.updated", "erp_module_record", recordId, JSON.stringify({moduleKey:existing.moduleKey,screenKey:existing.screenKey})).run();
        return json({ updated: true, id: recordId }, 200, cors);
      }
      if (recordId && request.method === "DELETE") {
        const result = await env.DB.prepare("UPDATE erp_module_records SET deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), updated_by = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ? AND tenant_id = ? AND deleted_at IS NULL").bind(auth.claims.sub, recordId, tenantId).run();
        if (!result.meta.changes) return json({ error: "Record not found" }, 404, cors);
        await env.DB.prepare("INSERT INTO audit_logs (id, tenant_id, actor_uid, action, entity_type, entity_id, details) VALUES (?, ?, ?, ?, ?, ?, ?)")
          .bind(crypto.randomUUID(), tenantId, auth.claims.sub, "module_record.deleted", "erp_module_record", recordId, "{}").run();
        return json({ deleted: true, id: recordId }, 200, cors);
      }
      return json({ error: "Method not allowed" }, 405, cors);
    }

    const departmentMatch = url.pathname.match(/^\/api\/admin\/tenants\/([a-f0-9-]+)\/departments$/i);
    if (departmentMatch) {
      const tenantId = departmentMatch[1];
      if (request.method === "GET") {
        const rows = await env.DB.prepare("SELECT id, name, code, status FROM departments WHERE tenant_id = ? ORDER BY name").bind(tenantId).all();
        return json({ departments: rows.results ?? [] }, 200, cors);
      }
      if (request.method === "POST") {
        let body: { name?: string };
        try { body = await request.json() as typeof body; } catch { return json({ error: "Invalid JSON body" }, 400, cors); }
        const name = body.name?.trim() ?? "";
        if (name.length < 2 || name.length > 80) return json({ error: "Enter a department name (2-80 characters)" }, 400, cors);
        const id = crypto.randomUUID();
        try {
          const generated = await prepareGeneratedCode(env, tenantId, auth.claims.sub, "department", "hr", "Department", id);
          await env.DB.batch([generated.reservation, env.DB.prepare("INSERT INTO departments (id, tenant_id, name, code, created_by) VALUES (?, ?, ?, ?, ?)").bind(id, tenantId, name, generated.code, auth.claims.sub)]);
          await env.DB.prepare("INSERT INTO audit_logs (id, tenant_id, actor_uid, action, entity_type, entity_id, details) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(crypto.randomUUID(), tenantId, auth.claims.sub, "department.created", "department", id, JSON.stringify({ name, code: generated.code })).run();
          return json({ created: true, id, code: generated.code }, 201, cors);
        } catch (error) { if (error instanceof Error && error.message === "AUTO_CODE_DISABLED") return json({ error: "Department code generation is disabled" }, 409, cors); return json({ error: "Department name already exists or code allocation failed" }, 409, cors); }
      }
      return json({ error: "Method not allowed" }, 405, cors);
    }
    const designationMatch = url.pathname.match(/^\/api\/admin\/tenants\/([a-f0-9-]+)\/designations$/i);
    if (designationMatch) {
      const tenantId = designationMatch[1];
      if (request.method === "GET") {
        const rows = await env.DB.prepare("SELECT d.id, d.name, d.code, d.department_id AS departmentId, p.name AS departmentName, d.status FROM designations d LEFT JOIN departments p ON p.id = d.department_id WHERE d.tenant_id = ? ORDER BY d.name").bind(tenantId).all();
        return json({ designations: rows.results ?? [] }, 200, cors);
      }
      if (request.method === "POST") {
        let body: { name?: string; departmentId?: string };
        try { body = await request.json() as typeof body; } catch { return json({ error: "Invalid JSON body" }, 400, cors); }
        const name = body.name?.trim() ?? "";
        if (name.length < 2 || name.length > 80) return json({ error: "Enter a designation name (2-80 characters)" }, 400, cors);
        if (body.departmentId) {
          const department = await env.DB.prepare("SELECT id FROM departments WHERE id = ? AND tenant_id = ? AND status = 'active'").bind(body.departmentId, tenantId).first();
          if (!department) return json({ error: "Selected department is not active in this company" }, 400, cors);
        }
        const id = crypto.randomUUID();
        try {
          const generated = await prepareGeneratedCode(env, tenantId, auth.claims.sub, "designation", "hr", "Designation", id);
          await env.DB.batch([generated.reservation, env.DB.prepare("INSERT INTO designations (id, tenant_id, department_id, name, code, created_by) VALUES (?, ?, ?, ?, ?, ?)").bind(id, tenantId, body.departmentId || null, name, generated.code, auth.claims.sub)]);
          await env.DB.prepare("INSERT INTO audit_logs (id, tenant_id, actor_uid, action, entity_type, entity_id, details) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(crypto.randomUUID(), tenantId, auth.claims.sub, "designation.created", "designation", id, JSON.stringify({ name, code: generated.code, departmentId: body.departmentId || null })).run();
          return json({ created: true, id, code: generated.code }, 201, cors);
        } catch (error) { if (error instanceof Error && error.message === "AUTO_CODE_DISABLED") return json({ error: "Designation code generation is disabled" }, 409, cors); return json({ error: "Designation name already exists or code allocation failed" }, 409, cors); }
      }
      return json({ error: "Method not allowed" }, 405, cors);
    }

    const attendanceMatch = url.pathname.match(/^\/api\/admin\/tenants\/([a-f0-9-]+)\/attendance$/i);
    if (attendanceMatch) {
      const tenantId = attendanceMatch[1];
      if (request.method === "GET") {
        const date = url.searchParams.get("date") || new Date().toISOString().slice(0,10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return json({ error: "Date must be YYYY-MM-DD" },400,cors);
        const rows = await env.DB.prepare("SELECT e.id AS employeeId,e.employee_code AS employeeCode,e.full_name AS fullName,e.department,e.designation,a.id AS attendanceId,a.status,a.check_in AS checkIn,a.check_out AS checkOut FROM employees e LEFT JOIN employee_attendance a ON a.employee_id=e.id AND a.tenant_id=e.tenant_id AND a.attendance_date=? WHERE e.tenant_id=? AND e.status='active' ORDER BY e.full_name").bind(date,tenantId).all();
        return json({ date, attendance: rows.results ?? [] },200,cors);
      }
      if (request.method === "POST") {
        let body:{employeeId?:string;date?:string;status?:string;checkIn?:string;checkOut?:string};
        try{body=await request.json() as typeof body;}catch{return json({error:"Invalid JSON body"},400,cors);}
        if(!body.employeeId||!/^\d{4}-\d{2}-\d{2}$/.test(body.date||"")||!["present","absent","half_day"].includes(body.status||""))return json({error:"Employee, date and valid attendance status are required"},400,cors);
        const employee=await env.DB.prepare("SELECT id FROM employees WHERE id=? AND tenant_id=? AND status='active'").bind(body.employeeId,tenantId).first();
        if(!employee)return json({error:"Active employee not found in this company"},404,cors);
        const existingAttendance=await env.DB.prepare("SELECT id,attendance_code AS attendanceCode FROM employee_attendance WHERE tenant_id=? AND employee_id=? AND attendance_date=?").bind(tenantId,body.employeeId,body.date).first<{id:string;attendanceCode:string|null}>();
        let attendanceCode=existingAttendance?.attendanceCode??null;
        if(existingAttendance){
          await env.DB.prepare("UPDATE employee_attendance SET status=?,check_in=?,check_out=?,marked_by=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=? AND tenant_id=?").bind(body.status,body.checkIn||null,body.checkOut||null,auth.claims.sub,existingAttendance.id,tenantId).run();
        }else{
          const id=crypto.randomUUID();
          let generatedAttendance:Awaited<ReturnType<typeof prepareGeneratedCode>>;
          try{generatedAttendance=await prepareGeneratedCode(env,tenantId,auth.claims.sub,"employee_attendance","hr","Employee Attendance",id);}
          catch(error){return json({error:error instanceof Error?error.message:"Attendance code generation failed"},409,cors);}
          await env.DB.batch([generatedAttendance.reservation,env.DB.prepare("INSERT INTO employee_attendance (id,tenant_id,employee_id,attendance_date,status,check_in,check_out,marked_by,attendance_code) VALUES (?,?,?,?,?,?,?,?,?)").bind(id,tenantId,body.employeeId,body.date,body.status,body.checkIn||null,body.checkOut||null,auth.claims.sub,generatedAttendance.code)]);
          attendanceCode=generatedAttendance.code;
        }
        await env.DB.prepare("INSERT INTO audit_logs (id,tenant_id,actor_uid,action,entity_type,entity_id,details) VALUES (?,?,?,?,?,?,?)").bind(crypto.randomUUID(),tenantId,auth.claims.sub,"attendance.marked","employee_attendance",body.employeeId,JSON.stringify({date:body.date,status:body.status})).run();
        return json({saved:true,attendanceCode},200,cors);
      }
      return json({error:"Method not allowed"},405,cors);
    }
    const leaveMatch = url.pathname.match(/^\/api\/admin\/tenants\/([a-f0-9-]+)\/leaves(?:\/([a-f0-9-]+))?$/i);
    if (leaveMatch) {
      const tenantId=leaveMatch[1]; const leaveId=leaveMatch[2];
      if(request.method==="GET"){
        const rows=await env.DB.prepare("SELECT l.id,l.leave_code AS leaveCode,l.employee_id AS employeeId,e.employee_code AS employeeCode,e.full_name AS fullName,l.leave_type AS leaveType,l.start_date AS startDate,l.end_date AS endDate,l.reason,l.status,l.review_note AS reviewNote,l.created_at AS createdAt FROM leave_requests l JOIN employees e ON e.id=l.employee_id AND e.tenant_id=l.tenant_id WHERE l.tenant_id=? ORDER BY l.created_at DESC LIMIT 200").bind(tenantId).all();
        return json({leaves:rows.results??[]},200,cors);
      }
      if(request.method==="POST"&&!leaveId){
        let body:{employeeId?:string;leaveType?:string;startDate?:string;endDate?:string;reason?:string};
        try{body=await request.json() as typeof body;}catch{return json({error:"Invalid JSON body"},400,cors);}
        if(!body.employeeId||!["casual","sick","earned","unpaid","other"].includes(body.leaveType||"")||!/^\d{4}-\d{2}-\d{2}$/.test(body.startDate||"")||!/^\d{4}-\d{2}-\d{2}$/.test(body.endDate||"")||body.endDate < body.startDate)return json({error:"Provide employee, leave type and a valid date range"},400,cors);
        const employee=await env.DB.prepare("SELECT id FROM employees WHERE id=? AND tenant_id=? AND status='active'").bind(body.employeeId,tenantId).first();
        if(!employee)return json({error:"Active employee not found in this company"},404,cors);
        const id=crypto.randomUUID();
        let generatedLeave:Awaited<ReturnType<typeof prepareGeneratedCode>>;
        try{generatedLeave=await prepareGeneratedCode(env,tenantId,auth.claims.sub,"leave_request","hr","Leave Request",id);}
        catch(error){return json({error:error instanceof Error?error.message:"Leave code generation failed"},409,cors);}
        await env.DB.batch([generatedLeave.reservation,env.DB.prepare("INSERT INTO leave_requests (id,tenant_id,employee_id,leave_type,start_date,end_date,reason,leave_code) VALUES (?,?,?,?,?,?,?,?)").bind(id,tenantId,body.employeeId,body.leaveType,body.startDate,body.endDate,body.reason?.trim()||null,generatedLeave.code)]);
        await env.DB.prepare("INSERT INTO audit_logs (id,tenant_id,actor_uid,action,entity_type,entity_id,details) VALUES (?,?,?,?,?,?,?)").bind(crypto.randomUUID(),tenantId,auth.claims.sub,"leave.requested","leave_request",id,JSON.stringify({employeeId:body.employeeId,startDate:body.startDate,endDate:body.endDate})).run();
        return json({created:true,id},201,cors);
      }
      if(request.method==="PATCH"&&leaveId){
        let body:{status?:string;reviewNote?:string};try{body=await request.json() as typeof body;}catch{return json({error:"Invalid JSON body"},400,cors);}
        if(!["approved","rejected"].includes(body.status||""))return json({error:"Leave decision must be approved or rejected"},400,cors);
        const result=await env.DB.prepare("UPDATE leave_requests SET status=?,review_note=?,reviewed_by=?,reviewed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=? AND tenant_id=? AND status='pending'").bind(body.status,body.reviewNote?.trim()||null,auth.claims.sub,leaveId,tenantId).run();
        if(!result.meta.changes)return json({error:"Pending leave request not found"},404,cors);
        await env.DB.prepare("INSERT INTO audit_logs (id,tenant_id,actor_uid,action,entity_type,entity_id,details) VALUES (?,?,?,?,?,?,?)").bind(crypto.randomUUID(),tenantId,auth.claims.sub,"leave."+body.status,"leave_request",leaveId,JSON.stringify({reviewNote:body.reviewNote||null})).run();
        return json({updated:true},200,cors);
      }
      return json({error:"Method not allowed"},405,cors);
    }


    const payrollSalaryMatch = url.pathname.match(/^\/api\/admin\/tenants\/([a-f0-9-]+)\/payroll\/salaries$/i);
    if (payrollSalaryMatch) {
      const tenantId=payrollSalaryMatch[1];
      if(request.method==="GET"){
        const rows=await env.DB.prepare("SELECT s.employee_id AS employeeId,s.salary_structure_code AS salaryStructureCode,e.employee_code AS employeeCode,e.full_name AS fullName,s.basic_paise AS basicPaise,s.allowances_paise AS allowancesPaise,s.deductions_paise AS deductionsPaise,s.updated_at AS updatedAt FROM employee_salary_structures s JOIN employees e ON e.id=s.employee_id AND e.tenant_id=s.tenant_id WHERE s.tenant_id=? ORDER BY e.full_name").bind(tenantId).all();
        return json({salaries:rows.results??[]},200,cors);
      }
      if(request.method==="POST"){
        let body:{employeeId?:string;basicPaise?:number;allowancesPaise?:number;deductionsPaise?:number};
        try{body=await request.json() as typeof body;}catch{return json({error:"Invalid JSON body"},400,cors);}
        const basic=body.basicPaise,allowances=body.allowancesPaise??0,deductions=body.deductionsPaise??0;
        if(!body.employeeId||![basic,allowances,deductions].every(x=>Number.isSafeInteger(x)&&x>=0)||basic===undefined||basic+allowances-deductions<0)return json({error:"Enter valid salary amounts; net salary cannot be negative"},400,cors);
        const employee=await env.DB.prepare("SELECT id FROM employees WHERE id=? AND tenant_id=? AND status='active'").bind(body.employeeId,tenantId).first();
        if(!employee)return json({error:"Active employee not found in this company"},404,cors);
        const existingStructure=await env.DB.prepare("SELECT id,salary_structure_code AS code FROM employee_salary_structures WHERE tenant_id=? AND employee_id=?").bind(tenantId,body.employeeId).first<{id:string;code:string|null}>();
        let salaryStructureCode=existingStructure?.code??null;
        if(existingStructure){
          await env.DB.prepare("UPDATE employee_salary_structures SET basic_paise=?,allowances_paise=?,deductions_paise=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=? AND tenant_id=?").bind(basic,allowances,deductions,existingStructure.id,tenantId).run();
        }else{
          const id=crypto.randomUUID();let generatedSalary:Awaited<ReturnType<typeof prepareGeneratedCode>>;
          try{generatedSalary=await prepareGeneratedCode(env,tenantId,auth.claims.sub,"salary_structure","hr","Salary Structure",id);}
          catch(error){return json({error:error instanceof Error?error.message:"Salary structure code generation failed"},409,cors);}
          await env.DB.batch([generatedSalary.reservation,env.DB.prepare("INSERT INTO employee_salary_structures (id,tenant_id,employee_id,basic_paise,allowances_paise,deductions_paise,created_by,salary_structure_code) VALUES (?,?,?,?,?,?,?,?)").bind(id,tenantId,body.employeeId,basic,allowances,deductions,auth.claims.sub,generatedSalary.code)]);
          salaryStructureCode=generatedSalary.code;
        }
        await env.DB.prepare("INSERT INTO audit_logs (id,tenant_id,actor_uid,action,entity_type,entity_id,details) VALUES (?,?,?,?,?,?,?)").bind(crypto.randomUUID(),tenantId,auth.claims.sub,"salary_structure.saved","employee_salary_structure",body.employeeId,JSON.stringify({basicPaise:basic,allowancesPaise:allowances,deductionsPaise:deductions})).run();
        return json({saved:true,salaryStructureCode},200,cors);
      }
      return json({error:"Method not allowed"},405,cors);
    }
    const payrollGenerateMatch=url.pathname.match(/^\/api\/admin\/tenants\/([a-f0-9-]+)\/payroll\/generate$/i);
    if(payrollGenerateMatch&&request.method==="POST"){
      const tenantId=payrollGenerateMatch[1];let body:{period?:string};
      try{body=await request.json() as typeof body;}catch{return json({error:"Invalid JSON body"},400,cors);}
      if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(body.period||""))return json({error:"Payroll period must be YYYY-MM"},400,cors);
      const rows=await env.DB.prepare("SELECT e.id AS employeeId,e.branch_id AS branchId,s.basic_paise AS basicPaise,s.allowances_paise AS allowancesPaise,s.deductions_paise AS deductionsPaise FROM employees e JOIN employee_salary_structures s ON s.employee_id=e.id AND s.tenant_id=e.tenant_id WHERE e.tenant_id=? AND e.status='active'").bind(tenantId).all<{employeeId:string;branchId:string|null;basicPaise:number;allowancesPaise:number;deductionsPaise:number}>();
      let created=0,skipped=0;
      for(const row of rows.results??[]){
        const net=row.basicPaise+row.allowancesPaise-row.deductionsPaise;
        if(net<0){skipped++;continue;}
        const payrollId=crypto.randomUUID();
        let generatedPayroll:{code:string;reservation:D1PreparedStatement};
        try{generatedPayroll=await prepareGeneratedCode(env,tenantId,auth.claims.sub,"payroll_record","hr","Payroll Record",payrollId,row.branchId??null);}
        catch(error){return json({error:error instanceof Error?error.message:"Payroll code generation failed"},409,cors);}
        try{
          await env.DB.batch([
            generatedPayroll.reservation,
            env.DB.prepare("INSERT INTO payroll_records (id,tenant_id,employee_id,period,basic_paise,allowances_paise,deductions_paise,net_paise,generated_by,payroll_code) VALUES (?,?,?,?,?,?,?,?,?,?)")
              .bind(payrollId,tenantId,row.employeeId,body.period,row.basicPaise,row.allowancesPaise,row.deductionsPaise,net,auth.claims.sub,generatedPayroll.code)
          ]);
          created++;
        }catch(error){
          const exists=await env.DB.prepare("SELECT id FROM payroll_records WHERE tenant_id=? AND employee_id=? AND period=?").bind(tenantId,row.employeeId,body.period).first();
          if(exists)skipped++;else return json({error:"Payroll record or code reservation could not be saved"},409,cors);
        }
      }
      await env.DB.prepare("INSERT INTO audit_logs (id,tenant_id,actor_uid,action,entity_type,entity_id,details) VALUES (?,?,?,?,?,?,?)").bind(crypto.randomUUID(),tenantId,auth.claims.sub,"payroll.generated","payroll_records",body.period,JSON.stringify({period:body.period,created,skipped})).run();
      return json({created,skipped},200,cors);
    }
    const payrollMatch=url.pathname.match(/^\/api\/admin\/tenants\/([a-f0-9-]+)\/payroll(?:\/([a-f0-9-]+))?$/i);
    if(payrollMatch){
      const tenantId=payrollMatch[1],recordId=payrollMatch[2];
      if(request.method==="GET"&&!recordId){
        const period=url.searchParams.get("period")||new Date().toISOString().slice(0,7);
        if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(period))return json({error:"Payroll period must be YYYY-MM"},400,cors);
        const rows=await env.DB.prepare("SELECT p.id,p.payroll_code AS payrollCode,p.employee_id AS employeeId,e.employee_code AS employeeCode,e.full_name AS fullName,p.period,p.basic_paise AS basicPaise,p.allowances_paise AS allowancesPaise,p.deductions_paise AS deductionsPaise,p.net_paise AS netPaise,p.status,p.paid_at AS paidAt FROM payroll_records p JOIN employees e ON e.id=p.employee_id AND e.tenant_id=p.tenant_id WHERE p.tenant_id=? AND p.period=? ORDER BY e.full_name").bind(tenantId,period).all();
        return json({payroll:rows.results??[]},200,cors);
      }
      if(request.method==="PATCH"&&recordId){
        let body:{status?:string};try{body=await request.json() as typeof body;}catch{return json({error:"Invalid JSON body"},400,cors);}
        if(body.status!=="paid")return json({error:"Only payment confirmation is supported"},400,cors);
        const result=await env.DB.prepare("UPDATE payroll_records SET status='paid',paid_by=?,paid_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=? AND tenant_id=? AND status='generated'").bind(auth.claims.sub,recordId,tenantId).run();
        if(!result.meta.changes)return json({error:"Generated payroll record not found or already paid"},404,cors);
        await env.DB.prepare("INSERT INTO audit_logs (id,tenant_id,actor_uid,action,entity_type,entity_id,details) VALUES (?,?,?,?,?,?,?)").bind(crypto.randomUUID(),tenantId,auth.claims.sub,"payroll.paid","payroll_record",recordId,"{}").run();
        return json({updated:true},200,cors);
      }
      return json({error:"Method not allowed"},405,cors);
    }


    const financeMatch=url.pathname.match(/^\/api\/admin\/tenants\/([a-f0-9-]+)\/finance(?:\/(transactions|budgets|cost-centres|reconcile|statements|ageing|ledger|fixed-assets|depreciation))?$/i);
    if(financeMatch){
      const tenantId=financeMatch[1],financeResource=financeMatch[2]||"overview";
      if(financeResource==="cost-centres"){
        if(request.method==="GET"){const r=await env.DB.prepare("SELECT id,code,name,status FROM finance_cost_centres WHERE tenant_id=? ORDER BY code").bind(tenantId).all();return json({costCentres:r.results??[]},200,cors);}
        if(request.method==="POST"){let b:{name?:string};try{b=await request.json() as typeof b;}catch{return json({error:"Invalid JSON"},400,cors);}const name=b.name?.trim()||"";if(name.length<2||name.length>100)return json({error:"Valid cost centre name required"},400,cors);const id=crypto.randomUUID();let generated:{code:string;reservation:unknown};try{generated=await prepareGeneratedCode(env,tenantId,auth.claims.sub,"finance_cost_centre","finance","Cost Centre",id);}catch(error){return json({error:error instanceof Error?error.message:"Cost centre code generation failed"},409,cors);}try{await env.DB.batch([generated.reservation,env.DB.prepare("INSERT INTO finance_cost_centres (id,tenant_id,code,name) VALUES (?,?,?,?)").bind(id,tenantId,generated.code,name)]);}catch{return json({error:"Cost centre code already exists or record could not be saved"},409,cors);}return json({created:true,id,code:generated.code},201,cors);}
      }
      if(financeResource==="budgets"){
        if(request.method==="GET"){const r=await env.DB.prepare("SELECT b.id,b.budget_code AS budgetCode,b.period,b.account_id AS accountId,a.code AS accountCode,a.name AS accountName,b.budget_paise AS budgetPaise,b.cost_centre_id AS costCentreId,c.name AS costCentreName,b.notes FROM finance_budgets b JOIN finance_accounts a ON a.id=b.account_id AND a.tenant_id=b.tenant_id LEFT JOIN finance_cost_centres c ON c.id=b.cost_centre_id AND c.tenant_id=b.tenant_id WHERE b.tenant_id=? ORDER BY b.period DESC,a.code LIMIT 500").bind(tenantId).all();return json({budgets:r.results??[]},200,cors);}
        if(request.method==="POST"){let b:{period?:string;accountId?:string;budgetPaise?:number;costCentreId?:string|null;notes?:string};try{b=await request.json() as typeof b;}catch{return json({error:"Invalid JSON"},400,cors);}if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(b.period||"")||!b.accountId||!Number.isSafeInteger(b.budgetPaise)||b.budgetPaise!<0)return json({error:"Valid month, account and non-negative budget required"},400,cors);const account=await env.DB.prepare("SELECT id,account_type FROM finance_accounts WHERE id=? AND tenant_id=? AND status='active'").bind(b.accountId,tenantId).first<{id:string;account_type:string}>();if(!account||!["income","expense"].includes(account.account_type))return json({error:"Budget account must be income or expense"},400,cors);if(b.costCentreId){const c=await env.DB.prepare("SELECT id FROM finance_cost_centres WHERE id=? AND tenant_id=? AND status='active'").bind(b.costCentreId,tenantId).first();if(!c)return json({error:"Cost centre not found"},404,cors);}const existing=await env.DB.prepare("SELECT id,budget_code AS budgetCode FROM finance_budgets WHERE tenant_id=? AND period=? AND account_id=? AND cost_centre_id IS ?").bind(tenantId,b.period,b.accountId,b.costCentreId||null).first<{id:string;budgetCode:string}>();
          if(existing){
            try{await env.DB.prepare("UPDATE finance_budgets SET budget_paise=?,notes=? WHERE id=? AND tenant_id=?").bind(b.budgetPaise,b.notes?.trim()||null,existing.id,tenantId).run();}
            catch{return json({error:"Budget could not be updated"},409,cors);}
            return json({saved:true,id:existing.id,budgetCode:existing.budgetCode},200,cors);
          }
          const id=crypto.randomUUID();let generatedBudget:{code:string;reservation:D1PreparedStatement};
          try{generatedBudget=await prepareGeneratedCode(env,tenantId,auth.claims.sub,"finance_budget","finance","Finance Budget",id);}
          catch(error){return json({error:error instanceof Error?error.message:"Budget code generation failed"},409,cors);}
          try{await env.DB.batch([
            generatedBudget.reservation,
            env.DB.prepare("INSERT INTO finance_budgets (id,tenant_id,period,account_id,budget_paise,cost_centre_id,notes,created_by,budget_code) VALUES (?,?,?,?,?,?,?,?,?)")
              .bind(id,tenantId,b.period,b.accountId,b.budgetPaise,b.costCentreId||null,b.notes?.trim()||null,auth.claims.sub,generatedBudget.code)
          ]);}catch{return json({error:"Budget already exists or code reservation could not be saved; reload and retry"},409,cors);}
          return json({saved:true,id,budgetCode:generatedBudget.code},201,cors);}
      }
      if(financeResource==="depreciation"&&request.method==="POST"){
        let b:{assetId?:string;period?:string};try{b=await request.json() as typeof b;}catch{return json({error:"Invalid JSON"},400,cors);}
        if(!b.assetId||!/^\\d{4}-(0[1-9]|1[0-2])$/.test(b.period||""))return json({error:"Asset and valid depreciation period required"},400,cors);
        const asset=await env.DB.prepare("SELECT id,cost_paise AS cost,residual_paise AS residual,useful_life_months AS life,purchase_date AS purchaseDate,asset_account_id AS assetAccount,accumulated_depreciation_account_id AS accumulatedAccount,depreciation_expense_account_id AS expenseAccount,status FROM finance_fixed_assets WHERE id=? AND tenant_id=?").bind(b.assetId,tenantId).first<any>();
        if(!asset||asset.status!=="active")return json({error:"Active fixed asset not found"},404,cors);
        if(b.period<asset.purchaseDate.slice(0,7))return json({error:"Depreciation period cannot be before purchase"},400,cors);
        const prior=await env.DB.prepare("SELECT COALESCE(SUM(amount_paise),0) AS total FROM finance_asset_depreciation WHERE tenant_id=? AND asset_id=?").bind(tenantId,asset.id).first<{total:number}>();
        const remaining=asset.cost-asset.residual-(prior?.total??0),monthly=Math.ceil((asset.cost-asset.residual)/asset.life),amount=Math.min(remaining,monthly);
        if(amount<=0)return json({error:"Asset is fully depreciated"},409,cors);
        const id=crypto.randomUUID(),journalId=crypto.randomUUID(),date=b.period+"-01";
        let generatedVoucher:{code:string;reservation:unknown};try{generatedVoucher=await prepareGeneratedCode(env,tenantId,auth.claims.sub,"journal_voucher","finance","Journal Voucher",journalId);}catch(error){return json({error:error instanceof Error?error.message:"Voucher code generation failed"},409,cors);}
        let generatedDepreciation:Awaited<ReturnType<typeof prepareGeneratedCode>>;
        try{generatedDepreciation=await prepareGeneratedCode(env,tenantId,auth.claims.sub,"finance_asset_depreciation","finance","Asset Depreciation",id);}
        catch(error){return json({error:error instanceof Error?error.message:"Depreciation code generation failed"},409,cors);}
        try{await env.DB.batch([
          generatedVoucher.reservation,generatedDepreciation.reservation,
          env.DB.prepare("INSERT INTO finance_journal_entries (id,tenant_id,entry_date,entry_type,amount_paise,debit_account_id,credit_account_id,memo,reference,created_by) VALUES (?,?,?,?,?,?,?,?,?,?)").bind(journalId,tenantId,date,"expense",amount,asset.expenseAccount,asset.accumulatedAccount,"Monthly depreciation",generatedVoucher.code,auth.claims.sub),
          env.DB.prepare("INSERT INTO finance_asset_depreciation (id,tenant_id,asset_id,period,amount_paise,journal_entry_id,created_by,depreciation_code) VALUES (?,?,?,?,?,?,?,?)").bind(id,tenantId,asset.id,b.period,amount,journalId,auth.claims.sub,generatedDepreciation.code)
        ]);}catch{return json({error:"Depreciation already posted for this period or posting failed"},409,cors);}
        await env.DB.prepare("INSERT INTO audit_logs (id,tenant_id,actor_uid,action,entity_type,entity_id,details) VALUES (?,?,?,?,?,?,?)").bind(crypto.randomUUID(),tenantId,auth.claims.sub,"finance.asset.depreciation.posted","finance_fixed_asset",asset.id,JSON.stringify({period:b.period,amountPaise:amount,journalId,voucherNumber:generatedVoucher.code})).run();
        return json({posted:true,amountPaise:amount,journalEntryId:journalId,voucherNumber:generatedVoucher.code,depreciationCode:generatedDepreciation.code},201,cors);
      }
      if(financeResource==="fixed-assets"){
        if(request.method==="GET"){
          const assets=await env.DB.prepare("SELECT f.id,f.asset_code AS assetCode,f.name,f.category,f.purchase_date AS purchaseDate,f.cost_paise AS costPaise,f.residual_paise AS residualPaise,f.useful_life_months AS usefulLifeMonths,f.status,a.name AS assetAccountName,COALESCE((SELECT SUM(d.amount_paise) FROM finance_asset_depreciation d WHERE d.tenant_id=f.tenant_id AND d.asset_id=f.id),0) AS accumulatedDepreciationPaise FROM finance_fixed_assets f JOIN finance_accounts a ON a.id=f.asset_account_id AND a.tenant_id=f.tenant_id WHERE f.tenant_id=? ORDER BY f.asset_code").bind(tenantId).all();
          const schedule=await env.DB.prepare("SELECT d.id,d.asset_id AS assetId,f.asset_code AS assetCode,f.name,d.period,d.amount_paise AS amountPaise,d.journal_entry_id AS journalEntryId FROM finance_asset_depreciation d JOIN finance_fixed_assets f ON f.id=d.asset_id AND f.tenant_id=d.tenant_id WHERE d.tenant_id=? ORDER BY d.period DESC LIMIT 500").bind(tenantId).all();
          return json({assets:assets.results??[],schedule:schedule.results??[]},200,cors);
        }
        if(request.method==="POST"){
          let b:{name?:string;category?:string;purchaseDate?:string;costPaise?:number;residualPaise?:number;usefulLifeMonths?:number;assetAccountId?:string;accumulatedDepreciationAccountId?:string;depreciationExpenseAccountId?:string};
          try{b=await request.json() as typeof b;}catch{return json({error:"Invalid JSON"},400,cors);}
          if(!b.name?.trim()||!b.category?.trim()||!/^\\d{4}-\\d{2}-\\d{2}$/.test(b.purchaseDate||"")||!Number.isSafeInteger(b.costPaise)||b.costPaise!<=0||!Number.isSafeInteger(b.residualPaise??0)||(b.residualPaise??0)<0||(b.residualPaise??0)>=b.costPaise!||!Number.isInteger(b.usefulLifeMonths)||b.usefulLifeMonths!<1||b.usefulLifeMonths!>1200||!b.assetAccountId||!b.accumulatedDepreciationAccountId||!b.depreciationExpenseAccountId)return json({error:"Valid asset details, cost, residual value, useful life and three accounts required"},400,cors);
          const ids=[b.assetAccountId,b.accumulatedDepreciationAccountId,b.depreciationExpenseAccountId];
          const rows=await env.DB.prepare("SELECT id,account_type AS accountType FROM finance_accounts WHERE tenant_id=? AND status='active' AND id IN (?,?,?)").bind(tenantId,...ids).all<{id:string;accountType:string}>();
          if(rows.results?.length!==3||new Set(ids).size!==3)return json({error:"Select three different active accounts from this company"},400,cors);
          const byId=new Map(rows.results.map(x=>[x.id,x.accountType]));
          if(byId.get(ids[0])!=="asset"||byId.get(ids[1])!=="asset"||byId.get(ids[2])!=="expense")return json({error:"Asset account must be asset, accumulated depreciation account asset, and depreciation expense account expense"},400,cors);
          const id=crypto.randomUUID();let generatedAsset:{code:string;reservation:unknown};try{generatedAsset=await prepareGeneratedCode(env,tenantId,auth.claims.sub,"finance_fixed_asset","finance","Fixed Asset",id);}catch(error){return json({error:error instanceof Error?error.message:"Asset code generation failed"},409,cors);}
          try{await env.DB.batch([generatedAsset.reservation,env.DB.prepare("INSERT INTO finance_fixed_assets (id,tenant_id,asset_code,name,category,purchase_date,cost_paise,residual_paise,useful_life_months,asset_account_id,accumulated_depreciation_account_id,depreciation_expense_account_id,created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)").bind(id,tenantId,generatedAsset.code,b.name.trim(),b.category.trim(),b.purchaseDate,b.costPaise,b.residualPaise??0,b.usefulLifeMonths,b.assetAccountId,b.accumulatedDepreciationAccountId,b.depreciationExpenseAccountId,auth.claims.sub)]);}catch{return json({error:"Generated asset code already exists or asset could not be saved"},409,cors);}
          return json({created:true,id,assetCode:generatedAsset.code},201,cors);
        }
      }
      if(financeResource==="ageing"&&request.method==="GET"){
        const asOf=url.searchParams.get("asOf")||new Date().toISOString().slice(0,10);
        if(!/^\d{4}-\d{2}-\d{2}$/.test(asOf))return json({error:"Valid as-of date required"},400,cors);
        const r=await env.DB.prepare("SELECT id,invoice_type AS invoiceType,invoice_number AS invoiceNumber,party_name AS partyName,invoice_date AS invoiceDate,due_date AS dueDate,total_paise AS totalPaise,paid_paise AS paidPaise,(total_paise-paid_paise) AS outstandingPaise,CAST(julianday(?) - julianday(COALESCE(due_date,invoice_date)) AS INTEGER) AS overdueDays FROM business_invoices WHERE tenant_id=? AND status<>'cancelled' AND total_paise>paid_paise ORDER BY dueDate,invoiceDate").bind(asOf,tenantId).all();
        const rows=(r.results??[]) as Array<{id:string;invoiceType:string;invoiceNumber:string;partyName:string;invoiceDate:string;dueDate:string|null;totalPaise:number;paidPaise:number;outstandingPaise:number;overdueDays:number}>;
        const buckets={current:0,days1to30:0,days31to60:0,days61to90:0,over90:0};
        for(const x of rows){const d=Math.max(0,x.overdueDays||0);if(d===0)buckets.current+=x.outstandingPaise;else if(d<=30)buckets.days1to30+=x.outstandingPaise;else if(d<=60)buckets.days31to60+=x.outstandingPaise;else if(d<=90)buckets.days61to90+=x.outstandingPaise;else buckets.over90+=x.outstandingPaise;}
        return json({asOf,receivables:rows.filter(x=>x.invoiceType==="sales"),payables:rows.filter(x=>x.invoiceType==="purchase"),buckets},200,cors);
      }
      if(financeResource==="ledger"&&request.method==="GET"){
        const accountId=url.searchParams.get("accountId")||"",from=url.searchParams.get("from")||"0001-01-01",to=url.searchParams.get("to")||new Date().toISOString().slice(0,10);
        if(!accountId||!/^\\d{4}-\\d{2}-\\d{2}$/.test(from)||!/^\\d{4}-\\d{2}-\\d{2}$/.test(to)||from>to)return json({error:"Account and valid date range required"},400,cors);
        const account=await env.DB.prepare("SELECT id,code,name,account_type AS accountType,normal_balance AS normalBalance FROM finance_accounts WHERE id=? AND tenant_id=? AND status='active'").bind(accountId,tenantId).first<{id:string;code:string;name:string;accountType:string;normalBalance:string}>();
        if(!account)return json({error:"Account not found"},404,cors);
        const r=await env.DB.prepare("SELECT j.id,j.entry_date AS date,j.entry_type AS type,j.reference,j.memo,j.amount_paise AS amountPaise,CASE WHEN j.debit_account_id=? THEN 'debit' ELSE 'credit' END AS side,CASE WHEN j.debit_account_id=? THEN c.name ELSE d.name END AS contraAccount FROM finance_journal_entries j JOIN finance_accounts d ON d.id=j.debit_account_id AND d.tenant_id=j.tenant_id JOIN finance_accounts c ON c.id=j.credit_account_id AND c.tenant_id=j.tenant_id WHERE j.tenant_id=? AND (j.debit_account_id=? OR j.credit_account_id=?) AND j.entry_date BETWEEN ? AND ? ORDER BY j.entry_date,j.created_at").bind(accountId,accountId,tenantId,accountId,accountId,from,to).all();
        const rows=(r.results??[]) as Array<{amountPaise:number;side:string}>;
        const debit=rows.filter(x=>x.side==="debit").reduce((n,x)=>n+x.amountPaise,0),credit=rows.filter(x=>x.side==="credit").reduce((n,x)=>n+x.amountPaise,0);
        return json({account,period:{from,to},openingBalancePaise:0,entries:r.results??[],debitPaise:debit,creditPaise:credit,closingMovementPaise:account.normalBalance==="debit"?debit-credit:credit-debit},200,cors);
      }
      if(financeResource==="statements"&&request.method==="GET"){
        const asOf=url.searchParams.get("asOf")||new Date().toISOString().slice(0,10),from=url.searchParams.get("from")||asOf.slice(0,7)+"-01",to=url.searchParams.get("to")||asOf;
        if(!/^\d{4}-\d{2}-\d{2}$/.test(asOf)||!/^\d{4}-\d{2}-\d{2}$/.test(from)||!/^\d{4}-\d{2}-\d{2}$/.test(to)||from>to||to>asOf)return json({error:"Valid reporting dates required; period end cannot exceed balance-sheet date"},400,cors);
        const [trial,profit,position,cash]=await Promise.all([
          env.DB.prepare("SELECT a.id,a.code,a.name,a.account_type AS accountType,COALESCE(SUM(CASE WHEN j.debit_account_id=a.id THEN j.amount_paise ELSE 0 END),0) AS debitPaise,COALESCE(SUM(CASE WHEN j.credit_account_id=a.id THEN j.amount_paise ELSE 0 END),0) AS creditPaise,COALESCE(SUM(CASE WHEN j.debit_account_id=a.id THEN j.amount_paise WHEN j.credit_account_id=a.id THEN -j.amount_paise ELSE 0 END),0) AS netDebitPaise FROM finance_accounts a LEFT JOIN finance_journal_entries j ON j.tenant_id=a.tenant_id AND (j.debit_account_id=a.id OR j.credit_account_id=a.id) AND j.entry_date<=? WHERE a.tenant_id=? AND a.status='active' GROUP BY a.id ORDER BY a.code").bind(asOf,tenantId).all(),
          env.DB.prepare("SELECT a.account_type AS accountType,a.id,a.code,a.name,COALESCE(SUM(j.amount_paise),0) AS amountPaise FROM finance_accounts a JOIN finance_journal_entries j ON j.tenant_id=a.tenant_id AND (j.debit_account_id=a.id OR j.credit_account_id=a.id) AND j.entry_date BETWEEN ? AND ? WHERE a.tenant_id=? AND a.status='active' AND a.account_type IN ('income','expense') GROUP BY a.id ORDER BY a.code").bind(from,to,tenantId).all(),
          env.DB.prepare("SELECT a.account_type AS accountType,a.id,a.code,a.name,COALESCE(SUM(CASE WHEN j.debit_account_id=a.id THEN j.amount_paise WHEN j.credit_account_id=a.id THEN -j.amount_paise ELSE 0 END),0) AS balancePaise FROM finance_accounts a LEFT JOIN finance_journal_entries j ON j.tenant_id=a.tenant_id AND (j.debit_account_id=a.id OR j.credit_account_id=a.id) AND j.entry_date<=? WHERE a.tenant_id=? AND a.status='active' AND a.account_type IN ('asset','liability','equity') GROUP BY a.id ORDER BY a.account_type,a.code").bind(asOf,tenantId).all(),
          env.DB.prepare("SELECT a.id,a.code,a.name,COALESCE(SUM(CASE WHEN j.debit_account_id=a.id THEN j.amount_paise WHEN j.credit_account_id=a.id THEN -j.amount_paise ELSE 0 END),0) AS netMovementPaise FROM finance_accounts a JOIN finance_journal_entries j ON j.tenant_id=a.tenant_id AND (j.debit_account_id=a.id OR j.credit_account_id=a.id) AND j.entry_date BETWEEN ? AND ? WHERE a.tenant_id=? AND a.status='active' AND a.account_type='asset' GROUP BY a.id ORDER BY a.code").bind(from,to,tenantId).all()
        ]);
        const trialRows=(trial.results??[]) as Array<{id:string;code:string;name:string;accountType:string;debitPaise:number;creditPaise:number;netDebitPaise:number}>;
        const profitRows=(profit.results??[]) as Array<{accountType:string;id:string;code:string;name:string;amountPaise:number}>;
        const positionRows=(position.results??[]) as Array<{accountType:string;id:string;code:string;name:string;balancePaise:number}>;
        const income=profitRows.filter(x=>x.accountType==="income").reduce((n,x)=>n+x.amountPaise,0),expense=profitRows.filter(x=>x.accountType==="expense").reduce((n,x)=>n+x.amountPaise,0);
        const assets=positionRows.filter(x=>x.accountType==="asset").reduce((n,x)=>n+x.balancePaise,0),liabilities=positionRows.filter(x=>x.accountType==="liability").reduce((n,x)=>n-x.balancePaise,0),equity=positionRows.filter(x=>x.accountType==="equity").reduce((n,x)=>n-x.balancePaise,0);
        return json({period:{from,to,asOf},trialBalance:trialRows,trialTotals:{debitPaise:trialRows.reduce((n,x)=>n+x.debitPaise,0),creditPaise:trialRows.reduce((n,x)=>n+x.creditPaise,0)},profitAndLoss:{incomePaise:income,expensePaise:expense,netProfitPaise:income-expense,lines:profitRows},balanceSheet:{assetsPaise:assets,liabilitiesPaise:liabilities,equityPaise:equity,retainedCurrentPeriodPaise:income-expense,lines:positionRows},cashFlow:{lines:cash.results??[],netCashMovementPaise:((cash.results??[]) as Array<{netMovementPaise:number}>).reduce((n,x)=>n+x.netMovementPaise,0)}},200,cors);
      }
      if(financeResource==="reconcile"){
        if(request.method==="GET"){const r=await env.DB.prepare("SELECT r.id,r.reconciliation_code AS reconciliationCode,r.statement_date AS statementDate,a.name AS accountName,r.statement_balance_paise AS statementBalancePaise,r.book_balance_paise AS bookBalancePaise,r.difference_paise AS differencePaise,r.status,r.notes FROM finance_bank_reconciliations r JOIN finance_accounts a ON a.id=r.account_id AND a.tenant_id=r.tenant_id WHERE r.tenant_id=? ORDER BY r.statement_date DESC LIMIT 200").bind(tenantId).all();return json({reconciliations:r.results??[]},200,cors);}
        if(request.method==="POST"){let b:{accountId?:string;statementDate?:string;statementBalancePaise?:number;notes?:string};try{b=await request.json() as typeof b;}catch{return json({error:"Invalid JSON"},400,cors);}if(!b.accountId||!/^\d{4}-\d{2}-\d{2}$/.test(b.statementDate||"")||!Number.isSafeInteger(b.statementBalancePaise))return json({error:"Bank account, statement date and balance required"},400,cors);const account=await env.DB.prepare("SELECT id,account_type FROM finance_accounts WHERE id=? AND tenant_id=? AND status='active'").bind(b.accountId,tenantId).first<{id:string;account_type:string}>();if(!account||account.account_type!=="asset")return json({error:"Select a valid cash/bank account"},400,cors);const book=await env.DB.prepare("SELECT COALESCE(SUM(CASE WHEN debit_account_id=? THEN amount_paise ELSE 0 END)-SUM(CASE WHEN credit_account_id=? THEN amount_paise ELSE 0 END),0) AS balance FROM finance_journal_entries WHERE tenant_id=? AND (debit_account_id=? OR credit_account_id=?)").bind(b.accountId,b.accountId,tenantId,b.accountId,b.accountId).first<{balance:number}>();const bookBalance=book?.balance??0,diff=b.statementBalancePaise!-bookBalance,id=crypto.randomUUID();let generatedReconciliation:{code:string;reservation:unknown};try{generatedReconciliation=await prepareGeneratedCode(env,tenantId,auth.claims.sub,"finance_bank_reconciliation","finance","Bank Reconciliation",id);}catch(error){return json({error:error instanceof Error?error.message:"Reconciliation code generation failed"},409,cors);}try{await env.DB.batch([generatedReconciliation.reservation,env.DB.prepare("INSERT INTO finance_bank_reconciliations (id,tenant_id,reconciliation_code,account_id,statement_date,statement_balance_paise,book_balance_paise,difference_paise,status,notes,created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?)").bind(id,tenantId,generatedReconciliation.code,b.accountId,b.statementDate,b.statementBalancePaise,bookBalance,diff,diff===0?"matched":"difference",b.notes?.trim()||null,auth.claims.sub)]);}catch{return json({error:"Reconciliation code already exists or record could not be saved"},409,cors);}return json({created:true,id,reconciliationCode:generatedReconciliation.code,bookBalancePaise:bookBalance,differencePaise:diff,status:diff===0?"matched":"difference"},201,cors);}
      }
      if(financeResource==="overview"&&request.method==="GET"){
        const p=url.searchParams.get("period")||new Date().toISOString().slice(0,7);if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(p))return json({error:"Period must be YYYY-MM"},400,cors);
        const [trial,profit,balances]=await Promise.all([
          env.DB.prepare("SELECT a.id,a.code,a.name,a.account_type AS accountType,COALESCE(SUM(CASE WHEN j.debit_account_id=a.id THEN j.amount_paise ELSE 0 END),0) AS debitPaise,COALESCE(SUM(CASE WHEN j.credit_account_id=a.id THEN j.amount_paise ELSE 0 END),0) AS creditPaise FROM finance_accounts a LEFT JOIN finance_journal_entries j ON j.tenant_id=a.tenant_id AND (j.debit_account_id=a.id OR j.credit_account_id=a.id) WHERE a.tenant_id=? AND a.status='active' GROUP BY a.id ORDER BY a.code").bind(tenantId).all(),
          env.DB.prepare("SELECT a.id,a.code,a.name,a.account_type AS accountType,b.budget_paise AS budgetPaise,COALESCE(SUM(CASE WHEN j.entry_type='expense' THEN j.amount_paise ELSE 0 END),0) AS actualPaise FROM finance_budgets b JOIN finance_accounts a ON a.id=b.account_id AND a.tenant_id=b.tenant_id LEFT JOIN finance_journal_entries j ON j.tenant_id=b.tenant_id AND (j.debit_account_id=a.id OR j.credit_account_id=a.id) AND substr(j.entry_date,1,7)=b.period WHERE b.tenant_id=? AND b.period=? GROUP BY b.id ORDER BY a.code").bind(tenantId,p).all(),
          env.DB.prepare("SELECT a.account_type AS accountType,COALESCE(SUM(CASE WHEN j.debit_account_id=a.id THEN j.amount_paise ELSE -j.amount_paise END),0) AS netPaise FROM finance_accounts a JOIN finance_journal_entries j ON j.tenant_id=a.tenant_id AND (j.debit_account_id=a.id OR j.credit_account_id=a.id) WHERE a.tenant_id=? GROUP BY a.account_type").bind(tenantId).all()
        ]);return json({trialBalance:trial.results??[],budgetVsActual:profit.results??[],accountBalances:balances.results??[]},200,cors);
      }

      const defaults=[
        ["1000","Cash","asset","debit"],["1010","Bank","asset","debit"],
        ["4000","Sales & Service Income","income","credit"],["4010","Other Income","income","credit"],
        ["5000","Operating Expenses","expense","debit"],["5010","Salaries & Wages","expense","debit"],
        ["2000","Accounts Payable","liability","credit"],["3000","Owner Capital","equity","credit"]
      ] as const;
      const count=await env.DB.prepare("SELECT COUNT(*) AS total FROM finance_accounts WHERE tenant_id=?").bind(tenantId).first<{total:number}>();
      if(!count?.total){
        for(const [code,name,type,balance] of defaults) await env.DB.prepare("INSERT OR IGNORE INTO finance_accounts (id,tenant_id,code,name,account_type,normal_balance,is_system) VALUES (?,?,?,?,?,?,1)").bind(crypto.randomUUID(),tenantId,code,name,type,balance).run();
      }
      if(request.method==="GET"){
        const accounts=await env.DB.prepare("SELECT id,code,name,account_type AS accountType,normal_balance AS normalBalance,is_system AS isSystem FROM finance_accounts WHERE tenant_id=? AND status='active' ORDER BY code").bind(tenantId).all();
        const period=url.searchParams.get("period")||new Date().toISOString().slice(0,7);
        if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(period))return json({error:"Period must be YYYY-MM"},400,cors);
        const transactions=await env.DB.prepare("SELECT j.id,j.entry_date AS date,j.entry_type AS type,j.amount_paise AS amountPaise,j.memo,j.reference,d.name AS debitAccount,c.name AS creditAccount FROM finance_journal_entries j JOIN finance_accounts d ON d.id=j.debit_account_id AND d.tenant_id=j.tenant_id JOIN finance_accounts c ON c.id=j.credit_account_id AND c.tenant_id=j.tenant_id WHERE j.tenant_id=? AND substr(j.entry_date,1,7)=? ORDER BY j.entry_date DESC,j.created_at DESC LIMIT 300").bind(tenantId,period).all();
        const totals=await env.DB.prepare("SELECT COALESCE(SUM(CASE WHEN entry_type='income' THEN amount_paise ELSE 0 END),0) AS incomePaise,COALESCE(SUM(CASE WHEN entry_type='expense' THEN amount_paise ELSE 0 END),0) AS expensePaise FROM finance_journal_entries WHERE tenant_id=? AND substr(entry_date,1,7)=?").bind(tenantId,period).first<{incomePaise:number;expensePaise:number}>();
        return json({accounts:accounts.results??[],transactions:transactions.results??[],summary:{incomePaise:totals?.incomePaise??0,expensePaise:totals?.expensePaise??0,profitPaise:(totals?.incomePaise??0)-(totals?.expensePaise??0),period}},200,cors);
      }
      if(request.method==="POST"){
        let body:{date?:string;type?:string;amountPaise?:number;memo?:string;reference?:string;cashAccountId?:string;categoryAccountId?:string};
        try{body=await request.json() as typeof body;}catch{return json({error:"Invalid JSON body"},400,cors);}
        if(!/^\d{4}-\d{2}-\d{2}$/.test(body.date||"")||!["income","expense"].includes(body.type||"")||!Number.isSafeInteger(body.amountPaise)||!(body.amountPaise!>0)||!body.cashAccountId||!body.categoryAccountId)return json({error:"Date, type, positive amount and both accounts are required"},400,cors);
        const cash=await env.DB.prepare("SELECT id,account_type FROM finance_accounts WHERE id=? AND tenant_id=? AND status='active'").bind(body.cashAccountId,tenantId).first<{id:string;account_type:string}>();
        const category=await env.DB.prepare("SELECT id,account_type FROM finance_accounts WHERE id=? AND tenant_id=? AND status='active'").bind(body.categoryAccountId,tenantId).first<{id:string;account_type:string}>();
        if(!cash||!category||cash.id===category.id||!["asset"].includes(cash.account_type)||category.account_type!==(body.type==="income"?"income":"expense"))return json({error:"Choose a Cash/Bank account and a matching income/expense category"},400,cors);
        const id=crypto.randomUUID(),debit=body.type==="income"?cash.id:category.id,credit=body.type==="income"?category.id:cash.id;let generatedEntry:{code:string;reservation:unknown};try{generatedEntry=await prepareGeneratedCode(env,tenantId,auth.claims.sub,"journal_voucher","finance","Journal Voucher",id);}catch(error){return json({error:error instanceof Error?error.message:"Voucher code generation failed"},409,cors);}
        try{await env.DB.batch([generatedEntry.reservation,env.DB.prepare("INSERT INTO finance_journal_entries (id,tenant_id,entry_date,entry_type,amount_paise,debit_account_id,credit_account_id,memo,reference,created_by) VALUES (?,?,?,?,?,?,?,?,?,?)").bind(id,tenantId,body.date,body.type,body.amountPaise,debit,credit,body.memo?.trim()||null,generatedEntry.code,auth.claims.sub)]);}catch{return json({error:"Voucher number already exists or transaction could not be saved"},409,cors);}
        await env.DB.prepare("INSERT INTO audit_logs (id,tenant_id,actor_uid,action,entity_type,entity_id,details) VALUES (?,?,?,?,?,?,?)").bind(crypto.randomUUID(),tenantId,auth.claims.sub,"finance."+body.type,"finance_journal_entry",id,JSON.stringify({voucherNumber:generatedEntry.code,amountPaise:body.amountPaise,date:body.date})).run();
        return json({created:true,id,voucherNumber:generatedEntry.code},201,cors);
      }
      return json({error:"Method not allowed"},405,cors);
    }


    const gstMatch=url.pathname.match(/^\/api\/admin\/tenants\/([a-f0-9-]+)\/gst(?:\/(registration|hsn|notes|reports))?$/i);
    if(gstMatch){
      const tenantId=gstMatch[1],resource=gstMatch[2]||"reports";
      if(resource==="registration"){
        if(request.method==="GET"){const r=await env.DB.prepare("SELECT id,legal_name AS legalName,gstin,state_code AS stateCode,state_name AS stateName,registration_type AS registrationType,filing_frequency AS filingFrequency FROM gst_registrations WHERE tenant_id=?").bind(tenantId).first();return json({registration:r},200,cors);}
        if(request.method==="POST"){let b:{legalName?:string;gstin?:string;stateCode?:string;stateName?:string;registrationType?:string;filingFrequency?:string};try{b=await request.json() as typeof b;}catch{return json({error:"Invalid JSON"},400,cors);}const gstin=b.gstin?.trim().toUpperCase()||"",stateCode=b.stateCode?.trim()||"";if(!b.legalName?.trim()||b.legalName.length>200||!/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(gstin)||!/^[0-9]{2}$/.test(stateCode)||gstin.slice(0,2)!==stateCode||!b.stateName?.trim()||!["regular","composition","unregistered"].includes(b.registrationType||"")||!["monthly","quarterly"].includes(b.filingFrequency||""))return json({error:"Enter valid GSTIN, matching state code, legal name and registration settings"},400,cors);const id=crypto.randomUUID();await env.DB.prepare("INSERT INTO gst_registrations (id,tenant_id,legal_name,gstin,state_code,state_name,registration_type,filing_frequency) VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(tenant_id) DO UPDATE SET legal_name=excluded.legal_name,gstin=excluded.gstin,state_code=excluded.state_code,state_name=excluded.state_name,registration_type=excluded.registration_type,filing_frequency=excluded.filing_frequency,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')").bind(id,tenantId,b.legalName.trim(),gstin,stateCode,b.stateName.trim(),b.registrationType,b.filingFrequency).run();return json({saved:true},200,cors);}
      }
      if(resource==="notes"){
        if(request.method==="GET"){
          const r=await env.DB.prepare("SELECT n.id,n.invoice_id AS invoiceId,i.invoice_number AS invoiceNumber,i.party_name AS partyName,n.note_type AS noteType,n.note_number AS noteNumber,n.note_date AS noteDate,n.reason,n.taxable_paise AS taxablePaise,n.cgst_paise AS cgstPaise,n.sgst_paise AS sgstPaise,n.igst_paise AS igstPaise,n.total_paise AS totalPaise FROM gst_adjustment_notes n JOIN business_invoices i ON i.id=n.invoice_id AND i.tenant_id=n.tenant_id WHERE n.tenant_id=? ORDER BY n.note_date DESC LIMIT 300").bind(tenantId).all();return json({notes:r.results??[]},200,cors);
        }
        if(request.method==="POST"){
          let b:{invoiceId?:string;noteType?:string;noteDate?:string;reason?:string;taxablePaise?:number;cgstPaise?:number;sgstPaise?:number;igstPaise?:number};
          try{b=await request.json() as typeof b;}catch{return json({error:"Invalid JSON"},400,cors);}
          const taxable=b.taxablePaise??0,cgst=b.cgstPaise??0,sgst=b.sgstPaise??0,igst=b.igstPaise??0,total=taxable+cgst+sgst+igst;
          if(!b.invoiceId||!["credit","debit"].includes(b.noteType||"")||!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(b.noteDate||"")||!b.reason?.trim()||b.reason.length>500||![taxable,cgst,sgst,igst].every(x=>Number.isSafeInteger(x)&&x>=0)||taxable<=0||total<=0)return json({error:"Valid invoice, note type/date, reason and non-negative tax amounts required"},400,cors);
          const invoice=await env.DB.prepare("SELECT id,subtotal_paise AS subtotal,tax_paise AS tax,gst_type AS gstType FROM business_invoices WHERE id=? AND tenant_id=? AND status<>'cancelled'").bind(b.invoiceId,tenantId).first<{id:string;subtotal:number;tax:number;gstType:string}>();
          if(!invoice)return json({error:"Original invoice not found in this company"},404,cors);
          if(cgst+sgst+igst>taxable||((invoice.gstType==="intra")&&igst>0)||((invoice.gstType==="inter")&&(cgst+sgst)>0))return json({error:"GST components do not match the original invoice tax type"},400,cors);
          if(b.noteType==="credit"){
            const previous=await env.DB.prepare("SELECT COALESCE(SUM(taxable_paise),0) AS taxable,COALESCE(SUM(total_paise),0) AS total FROM gst_adjustment_notes WHERE tenant_id=? AND invoice_id=? AND note_type='credit'").bind(tenantId,invoice.id).first<{taxable:number;total:number}>();
            if((previous?.taxable??0)+taxable>invoice.subtotal||(previous?.total??0)+total>invoice.subtotal+invoice.tax)return json({error:"Credit notes cannot exceed the original invoice value"},409,cors);
          }
          const id=crypto.randomUUID(),entityKey=b.noteType==="credit"?"gst_credit_note":"gst_debit_note";
          try{
            const generated=await prepareGeneratedCode(env,tenantId,auth.claims.sub,entityKey,"gst",b.noteType==="credit"?"GST Credit Note":"GST Debit Note",id);
            await env.DB.batch([generated.reservation,env.DB.prepare("INSERT INTO gst_adjustment_notes (id,tenant_id,invoice_id,note_type,note_number,note_date,reason,taxable_paise,cgst_paise,sgst_paise,igst_paise,total_paise,created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)").bind(id,tenantId,invoice.id,b.noteType,generated.code,b.noteDate,b.reason.trim(),taxable,cgst,sgst,igst,total,auth.claims.sub)]);
            await env.DB.prepare("INSERT INTO audit_logs (id,tenant_id,actor_uid,action,entity_type,entity_id,details) VALUES (?,?,?,?,?,?,?)").bind(crypto.randomUUID(),tenantId,auth.claims.sub,"gst."+b.noteType+".note.created","gst_adjustment_note",id,JSON.stringify({invoiceId:invoice.id,noteNumber:generated.code,totalPaise:total})).run();
            return json({created:true,id,noteNumber:generated.code,totalPaise:total},201,cors);
          }catch(error){if(error instanceof Error&&error.message==="AUTO_CODE_DISABLED")return json({error:"GST note code generation is disabled"},409,cors);return json({error:"GST adjustment note could not be saved; retry to allocate a new number"},409,cors);}
        }
      }
      if(resource==="hsn"){
        if(request.method==="GET"){const r=await env.DB.prepare("SELECT hsn_sac AS hsnSac,COUNT(*) AS invoiceLines,MAX(gst_rate_bps) AS gstRateBps,SUM(taxable_paise) AS taxablePaise,SUM(cgst_paise) AS cgstPaise,SUM(sgst_paise) AS sgstPaise,SUM(igst_paise) AS igstPaise FROM business_invoice_items i JOIN business_invoices b ON b.id=i.invoice_id AND b.tenant_id=i.tenant_id WHERE i.tenant_id=? AND i.hsn_sac IS NOT NULL GROUP BY hsn_sac ORDER BY hsn_sac").bind(tenantId).all();return json({hsnSummary:r.results??[]},200,cors);}
      }
      if(resource==="reports"&&request.method==="GET"){const from=url.searchParams.get("from")||new Date().toISOString().slice(0,7)+"-01",to=url.searchParams.get("to")||new Date().toISOString().slice(0,7)+"-31";if(!/^\d{4}-\d{2}-\d{2}$/.test(from)||!/^\d{4}-\d{2}-\d{2}$/.test(to)||from>to)return json({error:"Invalid report date range"},400,cors);const [sales,purchases,hsn]=await Promise.all([
        env.DB.prepare("SELECT COUNT(*) AS invoices,COALESCE(SUM(subtotal_paise),0) AS taxablePaise,COALESCE(SUM(cgst_paise),0) AS cgstPaise,COALESCE(SUM(sgst_paise),0) AS sgstPaise,COALESCE(SUM(igst_paise),0) AS igstPaise,COALESCE(SUM(total_paise),0) AS totalPaise FROM business_invoices WHERE tenant_id=? AND invoice_type='sales' AND status<>'cancelled' AND invoice_date BETWEEN ? AND ?").bind(tenantId,from,to).first(),
        env.DB.prepare("SELECT COUNT(*) AS invoices,COALESCE(SUM(subtotal_paise),0) AS taxablePaise,COALESCE(SUM(cgst_paise),0) AS cgstPaise,COALESCE(SUM(sgst_paise),0) AS sgstPaise,COALESCE(SUM(igst_paise),0) AS igstPaise,COALESCE(SUM(total_paise),0) AS totalPaise FROM business_invoices WHERE tenant_id=? AND invoice_type='purchase' AND status<>'cancelled' AND invoice_date BETWEEN ? AND ?").bind(tenantId,from,to).first(),
        env.DB.prepare("SELECT hsn_sac AS hsnSac,SUM(taxable_paise) AS taxablePaise,SUM(cgst_paise) AS cgstPaise,SUM(sgst_paise) AS sgstPaise,SUM(igst_paise) AS igstPaise FROM business_invoice_items i JOIN business_invoices b ON b.id=i.invoice_id AND b.tenant_id=i.tenant_id WHERE i.tenant_id=? AND b.invoice_date BETWEEN ? AND ? AND b.status<>'cancelled' AND i.hsn_sac IS NOT NULL GROUP BY hsn_sac ORDER BY hsn_sac").bind(tenantId,from,to).all()
      ]);const output=(sales as any)?.cgstPaise??0,outputS=(sales as any)?.sgstPaise??0,outputI=(sales as any)?.igstPaise??0,input=(purchases as any)?.cgstPaise??0,inputS=(purchases as any)?.sgstPaise??0,inputI=(purchases as any)?.igstPaise??0;return json({period:{from,to},gstr1:sales,gstr3b:{outwardTaxable:(sales as any)?.taxablePaise??0,outwardCgst:output,outwardSgst:outputS,outwardIgst:outputI,inputCgst:input,inputSgst:inputS,inputIgst:inputI,netCgst:output-input,netSgst:outputS-inputS,netIgst:outputI-inputI},hsnSummary:hsn.results??[]},200,cors);}
      return json({error:"Method not allowed"},405,cors);
    }

    const salesPurchaseMatch=url.pathname.match(/^\/api\/admin\/tenants\/([a-f0-9-]+)\/(sales|purchase)(?:\/(customers|vendors|invoices|payments))?$/i);
    if(salesPurchaseMatch){
      const tenantId=salesPurchaseMatch[1],kind=salesPurchaseMatch[2],resource=salesPurchaseMatch[3]||"invoices",table=kind==="sales"?"sales_customers":"purchase_vendors";
      if(resource===(kind==="sales"?"customers":"vendors")){
        if(request.method==="GET"){const r=await env.DB.prepare("SELECT id,code,name,email,phone,gst_number AS gstNumber,address,status FROM "+table+" WHERE tenant_id=? ORDER BY name").bind(tenantId).all();return json({parties:r.results??[]},200,cors);}
        if(request.method==="POST"){let b:{code?:string;name?:string;email?:string;phone?:string;gstNumber?:string;address?:string};try{b=await request.json() as typeof b;}catch{return json({error:"Invalid JSON"},400,cors);}const code=b.code?.trim().toUpperCase()||"",name=b.name?.trim()||"";if(!/^[A-Z0-9_-]{2,24}$/.test(code)||name.length<2||name.length>120)return json({error:"Valid code and name required"},400,cors);const id=crypto.randomUUID();try{await env.DB.prepare("INSERT INTO "+table+" (id,tenant_id,code,name,email,phone,gst_number,address,created_by) VALUES (?,?,?,?,?,?,?,?,?)").bind(id,tenantId,code,name,b.email?.trim().toLowerCase()||null,b.phone?.trim()||null,b.gstNumber?.trim().toUpperCase()||null,b.address?.trim()||null,auth.claims.sub).run();}catch{return json({error:"Duplicate code or invalid party"},409,cors);}await env.DB.prepare("INSERT INTO audit_logs (id,tenant_id,actor_uid,action,entity_type,entity_id,details) VALUES (?,?,?,?,?,?,?)").bind(crypto.randomUUID(),tenantId,auth.claims.sub,kind+".party.created",kind+"_party",id,JSON.stringify({code,name})).run();return json({created:true,id},201,cors);}
      }
      if(resource==="invoices"){
        if(request.method==="GET"){const r=await env.DB.prepare("SELECT id,invoice_number AS invoiceNumber,party_id AS partyId,party_name AS partyName,invoice_date AS invoiceDate,due_date AS dueDate,subtotal_paise AS subtotalPaise,tax_paise AS taxPaise,cgst_paise AS cgstPaise,sgst_paise AS sgstPaise,igst_paise AS igstPaise,gst_type AS gstType,place_of_supply AS placeOfSupply,total_paise AS totalPaise,paid_paise AS paidPaise,status FROM business_invoices WHERE tenant_id=? AND invoice_type=? ORDER BY invoice_date DESC LIMIT 300").bind(tenantId,kind).all();return json({invoices:r.results??[]},200,cors);}
        if(request.method==="POST"){
          let b:{partyId?:string;invoiceNumber?:string;invoiceDate?:string;dueDate?:string;placeOfSupply?:string;gstType?:"intra"|"inter"|"exempt";items?:Array<{description?:string;quantity?:number;unitPricePaise?:number;hsnSac?:string;gstRateBps?:number}>};
          try{b=await request.json() as typeof b;}catch{return json({error:"Invalid JSON"},400,cors);}
          const items=b.items||[],place=(b.placeOfSupply||"").trim(),gstType=b.gstType||"intra";
          if(!b.partyId||!b.invoiceNumber?.trim()||!/^\\d{4}-\\d{2}-\\d{2}$/.test(b.invoiceDate||"")||!items.length||items.length>100||!/^\\d{2}$/.test(place)||!["intra","inter","exempt"].includes(gstType))return json({error:"Party, invoice number, date, place of supply and line items required"},400,cors);
          const registration=await env.DB.prepare("SELECT state_code AS stateCode,registration_type AS registrationType FROM gst_registrations WHERE tenant_id=?").bind(tenantId).first<{stateCode:string;registrationType:string}>();
          if(!registration)return json({error:"Set up company GST registration before creating a GST invoice"},400,cors);
          if(registration.registrationType==="unregistered")return json({error:"Company GST registration is marked unregistered"},400,cors);
          const expectedType=place===registration.stateCode?"intra":"inter";
          if(gstType!=="exempt"&&gstType!==expectedType)return json({error:"Tax type does not match company state and place of supply"},400,cors);
          let subtotal=0,cgst=0,sgst=0,igst=0;
          const calculated=items.map(x=>{
            const rate=x.gstRateBps??0,line=Math.round((x.quantity||0)*(x.unitPricePaise||0));
            if(!x.description?.trim()||!Number.isFinite(x.quantity)||x.quantity!<=0||x.quantity!>100000||!Number.isSafeInteger(x.unitPricePaise)||x.unitPricePaise!<0||![0,500,1200,1800,2800].includes(rate)||((rate>0)&&!/^\\d{4,8}$/.test(x.hsnSac||"")))throw new Error("Each item needs valid quantity, price, HSN/SAC (for taxable items) and GST rate");
            const tax= gstType==="exempt"?0:Math.round(line*rate/10000),lineCgst=gstType==="intra"?Math.floor(tax/2):0,lineSgst=gstType==="intra"?tax-lineCgst:0,lineIgst=gstType==="inter"?tax:0;
            subtotal+=line;cgst+=lineCgst;sgst+=lineSgst;igst+=lineIgst;
            return {description:x.description!.trim(),quantity:x.quantity!,unitPricePaise:x.unitPricePaise!,line,hsnSac:x.hsnSac?.trim()||null,rate,taxable:line,cgst:lineCgst,sgst:lineSgst,igst:lineIgst};
          });
          if(!Number.isSafeInteger(subtotal)||subtotal<=0)return json({error:"Invoice subtotal must be positive and within supported limits"},400,cors);
          const tax=cgst+sgst+igst,total=subtotal+tax;
          if(!Number.isSafeInteger(total))return json({error:"Invoice total is too large"},400,cors);
          const party=await env.DB.prepare("SELECT id,name FROM "+table+" WHERE id=? AND tenant_id=? AND status='active'").bind(b.partyId,tenantId).first<{id:string;name:string}>();
          if(!party)return json({error:"Party not found"},404,cors);
          const id=crypto.randomUUID();let generated:{code:string;reservation:unknown};try{generated=await prepareGeneratedCode(env,tenantId,auth.claims.sub,kind+"_invoice",kind,""+kind.toUpperCase()+" Invoice",id);}catch(error){return json({error:error instanceof Error?error.message:"Invoice code generation failed"},409,cors);}const invoiceNumber=generated.code,stmts=[generated.reservation,env.DB.prepare("INSERT INTO business_invoices (id,tenant_id,invoice_type,invoice_number,party_id,party_name,invoice_date,due_date,subtotal_paise,tax_paise,total_paise,created_by,gst_type,cgst_paise,sgst_paise,igst_paise,place_of_supply) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").bind(id,tenantId,kind,invoiceNumber,party.id,party.name,b.invoiceDate,b.dueDate||null,subtotal,tax,total,auth.claims.sub,gstType,cgst,sgst,igst,place)];
          for(const x of calculated)stmts.push(env.DB.prepare("INSERT INTO business_invoice_items (id,tenant_id,invoice_id,description,quantity,unit_price_paise,line_total_paise,hsn_sac,gst_rate_bps,taxable_paise,cgst_paise,sgst_paise,igst_paise) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)").bind(crypto.randomUUID(),tenantId,id,x.description,x.quantity,x.unitPricePaise,x.line,x.hsnSac,x.rate,x.taxable,x.cgst,x.sgst,x.igst));
          try{await env.DB.batch(stmts);}catch{return json({error:"Duplicate invoice number or save failed"},409,cors);}
          await env.DB.prepare("INSERT INTO audit_logs (id,tenant_id,actor_uid,action,entity_type,entity_id,details) VALUES (?,?,?,?,?,?,?)").bind(crypto.randomUUID(),tenantId,auth.claims.sub,kind+".invoice.created","business_invoice",id,JSON.stringify({invoiceNumber,totalPaise:total,cgstPaise:cgst,sgstPaise:sgst,igstPaise:igst})).run();
          return json({created:true,id,invoiceNumber,subtotalPaise:subtotal,cgstPaise:cgst,sgstPaise:sgst,igstPaise:igst,taxPaise:tax,totalPaise:total,gstType,placeOfSupply:place},201,cors);
        }
      }
      if(resource==="payments"){
        if(request.method==="GET"){const r=await env.DB.prepare("SELECT p.id,gc.code AS receiptNumber,p.invoice_id AS invoiceId,i.invoice_number AS invoiceNumber,i.party_name AS partyName,p.payment_date AS paymentDate,p.amount_paise AS amountPaise,p.method,p.reference FROM business_invoice_payments p JOIN business_invoices i ON i.id=p.invoice_id AND i.tenant_id=p.tenant_id LEFT JOIN generated_codes gc ON gc.record_id=p.id AND gc.tenant_id=p.tenant_id AND gc.entity_key=i.invoice_type || '_payment_receipt' WHERE p.tenant_id=? AND i.invoice_type=? ORDER BY p.payment_date DESC LIMIT 300").bind(tenantId,kind).all();return json({payments:r.results??[]},200,cors);}
        if(request.method==="POST"){let b:{invoiceId?:string;paymentDate?:string;amountPaise?:number;method?:string;reference?:string};try{b=await request.json() as typeof b;}catch{return json({error:"Invalid JSON"},400,cors);}if(!b.invoiceId||!/^\d{4}-\d{2}-\d{2}$/.test(b.paymentDate||"")||!Number.isSafeInteger(b.amountPaise)||b.amountPaise!<=0||!["cash","bank","upi","card","cheque","other"].includes(b.method||""))return json({error:"Invoice, date, amount and method required"},400,cors);const inv=await env.DB.prepare("SELECT id,total_paise AS total,paid_paise AS paid,status FROM business_invoices WHERE id=? AND tenant_id=? AND invoice_type=?").bind(b.invoiceId,tenantId,kind).first<{id:string;total:number;paid:number;status:string}>();if(!inv||inv.status==="cancelled")return json({error:"Invoice not found"},404,cors);if(b.amountPaise!>inv.total-inv.paid)return json({error:"Payment exceeds outstanding balance"},400,cors);const id=crypto.randomUUID(),paid=inv.paid+b.amountPaise!,status=paid===inv.total?"paid":"partial";let generatedReceipt:{code:string;reservation:unknown};try{generatedReceipt=await prepareGeneratedCode(env,tenantId,auth.claims.sub,kind+"_payment_receipt",kind,kind.toUpperCase()+" Payment Receipt",id);}catch(error){return json({error:error instanceof Error?error.message:"Receipt code generation failed"},409,cors);}await env.DB.batch([generatedReceipt.reservation,env.DB.prepare("INSERT INTO business_invoice_payments (id,tenant_id,invoice_id,payment_date,amount_paise,method,reference,created_by) VALUES (?,?,?,?,?,?,?,?)").bind(id,tenantId,inv.id,b.paymentDate,b.amountPaise,b.method,b.reference?.trim()||null,auth.claims.sub),env.DB.prepare("UPDATE business_invoices SET paid_paise=?,status=? WHERE id=? AND tenant_id=?").bind(paid,status,inv.id,tenantId)]);await env.DB.prepare("INSERT INTO audit_logs (id,tenant_id,actor_uid,action,entity_type,entity_id,details) VALUES (?,?,?,?,?,?,?)").bind(crypto.randomUUID(),tenantId,auth.claims.sub,kind+".payment.received","business_invoice_payment",id,JSON.stringify({invoiceId:inv.id,receiptNumber:generatedReceipt.code,amountPaise:b.amountPaise})).run();return json({created:true,id,receiptNumber:generatedReceipt.code,paidPaise:paid,status},201,cors);}
      }
      return json({error:"Method not allowed"},405,cors);
    }

    const procurementMatch=url.pathname.match(/^\/api\/admin\/tenants\/([a-f0-9-]+)\/procurement(?:\/(requisitions|orders|grns|returns)(?:\/([a-f0-9-]+)(?:\/(approve|reject))?)?)?$/i);
    if(procurementMatch){
      const tenantId=procurementMatch[1],resource=procurementMatch[2]||"overview",recordId=procurementMatch[3],action=procurementMatch[4];
      if(resource==="overview"&&request.method==="GET"){
        const [vendors,products,warehouses,requisitions,orders,grns,returns]=await Promise.all([
          env.DB.prepare("SELECT id,code,name FROM purchase_vendors WHERE tenant_id=? AND status='active' ORDER BY name").bind(tenantId).all(),
          env.DB.prepare("SELECT id,sku,name,unit FROM inventory_products WHERE tenant_id=? AND status='active' ORDER BY name").bind(tenantId).all(),
          env.DB.prepare("SELECT id,code,name FROM inventory_warehouses WHERE tenant_id=? AND status='active' ORDER BY name").bind(tenantId).all(),
          env.DB.prepare("SELECT id,requisition_no AS requisitionNo,department,needed_by AS neededBy,status,notes FROM procurement_requisitions WHERE tenant_id=? ORDER BY created_at DESC LIMIT 200").bind(tenantId).all(),
          env.DB.prepare("SELECT o.id,o.po_number AS poNumber,v.name AS vendorName,o.order_date AS orderDate,o.expected_date AS expectedDate,o.total_paise AS totalPaise,o.status FROM procurement_orders o JOIN purchase_vendors v ON v.id=o.vendor_id AND v.tenant_id=o.tenant_id WHERE o.tenant_id=? ORDER BY o.created_at DESC LIMIT 200").bind(tenantId).all(),
          env.DB.prepare("SELECT g.id,g.grn_number AS grnNumber,o.po_number AS poNumber,w.name AS warehouseName,g.received_date AS receivedDate FROM procurement_grns g JOIN procurement_orders o ON o.id=g.order_id AND o.tenant_id=g.tenant_id JOIN inventory_warehouses w ON w.id=g.warehouse_id AND w.tenant_id=g.tenant_id WHERE g.tenant_id=? ORDER BY g.created_at DESC LIMIT 200").bind(tenantId).all(),
          env.DB.prepare("SELECT r.id,r.return_number AS returnNumber,p.sku,p.name AS productName,r.quantity,r.return_date AS returnDate,r.reason FROM procurement_returns r JOIN inventory_products p ON p.id=r.product_id AND p.tenant_id=r.tenant_id WHERE r.tenant_id=? ORDER BY r.created_at DESC LIMIT 200").bind(tenantId).all()
        ]);return json({vendors:vendors.results??[],products:products.results??[],warehouses:warehouses.results??[],requisitions:requisitions.results??[],orders:orders.results??[],grns:grns.results??[],returns:returns.results??[]},200,cors);
      }
      if(resource==="requisitions"&&request.method==="POST"){
        let b:{department?:string;neededBy?:string|null;notes?:string};try{b=await request.json() as typeof b;}catch{return json({error:"Invalid JSON"},400,cors);}
        if(!b.department?.trim()||b.department.length>100||(b.neededBy&&!/^\d{4}-\d{2}-\d{2}$/.test(b.neededBy)))return json({error:"Department and valid required date required"},400,cors);
        const id=crypto.randomUUID();let generated:Awaited<ReturnType<typeof prepareGeneratedCode>>;try{generated=await prepareGeneratedCode(env,tenantId,auth.claims.sub,"procurement_requisition","procurement","Purchase Requisition",id);await env.DB.batch([generated.reservation,env.DB.prepare("INSERT INTO procurement_requisitions (id,tenant_id,requisition_no,requested_by,needed_by,department,notes) VALUES (?,?,?,?,?,?,?)").bind(id,tenantId,generated.code,auth.claims.sub,b.neededBy||null,b.department.trim(),b.notes?.trim()||null),env.DB.prepare("INSERT INTO audit_logs (id,tenant_id,actor_uid,action,entity_type,entity_id,details) VALUES (?,?,?,?,?,?,?)").bind(crypto.randomUUID(),tenantId,auth.claims.sub,"procurement.requisition.created","procurement_requisition",id,JSON.stringify({requisitionNo:generated.code}))]);}catch(error){if(error instanceof Error&&error.message==="AUTO_CODE_DISABLED")return json({error:"Requisition code generation is disabled"},409,cors);return json({error:"Requisition could not be saved with its generated code"},409,cors);}return json({created:true,id,requisitionNo:generated.code},201,cors);
      }
      if(resource==="orders"&&request.method==="POST"){
        let b:{vendorId?:string;productId?:string;quantity?:number;unitPricePaise?:number;poNumber?:string;orderDate?:string;expectedDate?:string|null;notes?:string};try{b=await request.json() as typeof b;}catch{return json({error:"Invalid JSON"},400,cors);}
        if(!b.vendorId||!b.productId||!b.poNumber?.trim()||!/^\d{4}-\d{2}-\d{2}$/.test(b.orderDate||"")||!Number.isFinite(b.quantity)||b.quantity!<=0||!Number.isSafeInteger(b.unitPricePaise)||b.unitPricePaise!<0||(b.expectedDate&&!/^\d{4}-\d{2}-\d{2}$/.test(b.expectedDate)))return json({error:"Valid vendor, product, PO number, dates and quantity required"},400,cors);
        const [vendor,product]=await Promise.all([env.DB.prepare("SELECT id FROM purchase_vendors WHERE id=? AND tenant_id=? AND status='active'").bind(b.vendorId,tenantId).first(),env.DB.prepare("SELECT id FROM inventory_products WHERE id=? AND tenant_id=? AND status='active'").bind(b.productId,tenantId).first()]);
        if(!vendor||!product)return json({error:"Vendor or product not found in this company"},404,cors);
        const total=Math.round(b.quantity!*b.unitPricePaise!);if(!Number.isSafeInteger(total)||total<=0)return json({error:"Invalid order total"},400,cors);
        const id=crypto.randomUUID(),itemId=crypto.randomUUID();let generated:Awaited<ReturnType<typeof prepareGeneratedCode>>;try{generated=await prepareGeneratedCode(env,tenantId,auth.claims.sub,"procurement_order","procurement","Purchase Order",id);await env.DB.batch([generated.reservation,env.DB.prepare("INSERT INTO procurement_orders (id,tenant_id,po_number,vendor_id,order_date,expected_date,total_paise,notes,created_by) VALUES (?,?,?,?,?,?,?,?,?)").bind(id,tenantId,generated.code,b.vendorId,b.orderDate,b.expectedDate||null,total,b.notes?.trim()||null,auth.claims.sub),env.DB.prepare("INSERT INTO procurement_order_items (id,tenant_id,order_id,product_id,description,quantity,unit_price_paise) VALUES (?,?,?,?,?,?,?)").bind(itemId,tenantId,id,b.productId,"Purchase item",b.quantity,b.unitPricePaise),env.DB.prepare("INSERT INTO audit_logs (id,tenant_id,actor_uid,action,entity_type,entity_id,details) VALUES (?,?,?,?,?,?,?)").bind(crypto.randomUUID(),tenantId,auth.claims.sub,"procurement.order.created","procurement_order",id,JSON.stringify({poNumber:generated.code,totalPaise:total}))]);}catch(error){if(error instanceof Error&&error.message==="AUTO_CODE_DISABLED")return json({error:"Purchase order code generation is disabled"},409,cors);return json({error:"Purchase order could not be saved with its generated code"},409,cors);}return json({created:true,id,poNumber:generated.code,totalPaise:total},201,cors);
      }
      if(resource==="orders"&&recordId&&action&&request.method==="POST"){
        const next=action==="approve"?"approved":"rejected",result=await env.DB.prepare("UPDATE procurement_orders SET status=?,approved_by=?,approved_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=? AND tenant_id=? AND status='pending_approval'").bind(next,auth.claims.sub,recordId,tenantId).run();
        if(!result.meta.changes)return json({error:"Pending purchase order not found"},404,cors);
        await env.DB.prepare("INSERT INTO audit_logs (id,tenant_id,actor_uid,action,entity_type,entity_id,details) VALUES (?,?,?,?,?,?,?)").bind(crypto.randomUUID(),tenantId,auth.claims.sub,"procurement.order."+next,"procurement_order",recordId,"{}").run();return json({updated:true,status:next},200,cors);
      }
      if(resource==="grns"&&request.method==="POST"){
        let b:{orderId?:string;warehouseId?:string;grnNumber?:string;receivedDate?:string;items?:Array<{productId?:string;quantity?:number}>};try{b=await request.json() as typeof b;}catch{return json({error:"Invalid JSON"},400,cors);}
        if(!b.orderId||!b.warehouseId||!b.grnNumber?.trim()||!/^\d{4}-\d{2}-\d{2}$/.test(b.receivedDate||"")||!b.items?.length||b.items.length>100)return json({error:"Order, warehouse, GRN number, date and received items required"},400,cors);
        const [order,warehouse]=await Promise.all([env.DB.prepare("SELECT id,status FROM procurement_orders WHERE id=? AND tenant_id=?").bind(b.orderId,tenantId).first<{id:string;status:string}>(),env.DB.prepare("SELECT id FROM inventory_warehouses WHERE id=? AND tenant_id=? AND status='active'").bind(b.warehouseId,tenantId).first()]);
        if(!order||!["approved","part_received"].includes(order.status)||!warehouse)return json({error:"Approved order or warehouse not found"},404,cors);
        const id=crypto.randomUUID();let generated:Awaited<ReturnType<typeof prepareGeneratedCode>>;try{generated=await prepareGeneratedCode(env,tenantId,auth.claims.sub,"procurement_grn","procurement","Goods Receipt Note",id,b.warehouseId);}catch(error){if(error instanceof Error&&error.message==="AUTO_CODE_DISABLED")return json({error:"GRN code generation is disabled"},409,cors);return json({error:"GRN code could not be generated"},409,cors);}const stmts=[generated.reservation,env.DB.prepare("INSERT INTO procurement_grns (id,tenant_id,grn_number,order_id,warehouse_id,received_date,created_by) VALUES (?,?,?,?,?,?,?)").bind(id,tenantId,generated.code,b.orderId,b.warehouseId,b.receivedDate,auth.claims.sub)];
        for(const item of b.items){if(!item.productId||!Number.isFinite(item.quantity)||item.quantity!<=0)return json({error:"Invalid received item quantity"},400,cors);const oi=await env.DB.prepare("SELECT id,quantity,received_quantity AS received FROM procurement_order_items WHERE order_id=? AND tenant_id=? AND product_id=?").bind(b.orderId,tenantId,item.productId).first<{id:string;quantity:number;received:number}>();if(!oi||item.quantity!>oi.quantity-oi.received)return json({error:"Received quantity exceeds remaining PO quantity"},409,cors);stmts.push(env.DB.prepare("INSERT INTO procurement_grn_items (id,tenant_id,grn_id,order_item_id,quantity) VALUES (?,?,?,?,?)").bind(crypto.randomUUID(),tenantId,id,oi.id,item.quantity),env.DB.prepare("UPDATE procurement_order_items SET received_quantity=received_quantity+? WHERE id=? AND tenant_id=?").bind(item.quantity,oi.id,tenantId),env.DB.prepare("INSERT INTO inventory_stock_movements (id,tenant_id,product_id,warehouse_id,movement_type,quantity,unit_cost_paise,reference,created_by) VALUES (?,?,?,?,?,?,?,?,?)").bind(crypto.randomUUID(),tenantId,item.productId,b.warehouseId,"in",item.quantity,0,b.grnNumber.trim(),auth.claims.sub));}
        stmts.push(env.DB.prepare("UPDATE procurement_orders SET status=CASE WHEN NOT EXISTS (SELECT 1 FROM procurement_order_items WHERE order_id=? AND received_quantity<quantity) THEN 'received' ELSE 'part_received' END WHERE id=? AND tenant_id=?").bind(b.orderId,b.orderId,tenantId));
        stmts.push(env.DB.prepare("INSERT INTO audit_logs (id,tenant_id,actor_uid,action,entity_type,entity_id,details) VALUES (?,?,?,?,?,?,?)").bind(crypto.randomUUID(),tenantId,auth.claims.sub,"procurement.grn.created","procurement_grn",id,JSON.stringify({orderId:b.orderId,items:b.items,grnNumber:generated.code})));try{await env.DB.batch(stmts);}catch{return json({error:"GRN could not be saved; check duplicate number or quantities"},409,cors);}return json({created:true,id,grnNumber:generated.code},201,cors);
      }
      if(resource==="returns"&&request.method==="POST"){
        let b:{grnId?:string;productId?:string;warehouseId?:string;returnNumber?:string;quantity?:number;returnDate?:string;reason?:string};try{b=await request.json() as typeof b;}catch{return json({error:"Invalid JSON"},400,cors);}
        if(!b.grnId||!b.productId||!b.warehouseId||!b.returnNumber?.trim()||!Number.isFinite(b.quantity)||b.quantity!<=0||!/^\d{4}-\d{2}-\d{2}$/.test(b.returnDate||"")||!b.reason?.trim())return json({error:"GRN, product, warehouse, quantity, date and reason required"},400,cors);
        const grn=await env.DB.prepare("SELECT id FROM procurement_grns WHERE id=? AND tenant_id=? AND warehouse_id=?").bind(b.grnId,tenantId,b.warehouseId).first();if(!grn)return json({error:"GRN not found"},404,cors);
        const [received,stock]=await Promise.all([env.DB.prepare("SELECT COALESCE(SUM(gi.quantity),0) AS qty FROM procurement_grn_items gi JOIN procurement_order_items oi ON oi.id=gi.order_item_id WHERE gi.grn_id=? AND gi.tenant_id=? AND oi.product_id=?").bind(b.grnId,tenantId,b.productId).first<{qty:number}>(),env.DB.prepare("SELECT COALESCE(SUM(CASE WHEN movement_type IN ('opening','in','transfer_in') THEN quantity ELSE -quantity END),0) AS qty FROM inventory_stock_movements WHERE tenant_id=? AND product_id=? AND warehouse_id=?").bind(tenantId,b.productId,b.warehouseId).first<{qty:number}>()]);
        const already=await env.DB.prepare("SELECT COALESCE(SUM(quantity),0) AS qty FROM procurement_returns WHERE grn_id=? AND tenant_id=? AND product_id=?").bind(b.grnId,tenantId,b.productId).first<{qty:number}>();
        if((received?.qty??0)-(already?.qty??0)<b.quantity!||(stock?.qty??0)<b.quantity!)return json({error:"Return quantity exceeds received or available stock"},409,cors);
        const id=crypto.randomUUID();let generated:Awaited<ReturnType<typeof prepareGeneratedCode>>;try{generated=await prepareGeneratedCode(env,tenantId,auth.claims.sub,"procurement_return","procurement","Purchase Return",id,b.warehouseId);await env.DB.batch([generated.reservation,env.DB.prepare("INSERT INTO procurement_returns (id,tenant_id,return_number,grn_id,product_id,warehouse_id,quantity,return_date,reason,created_by) VALUES (?,?,?,?,?,?,?,?,?,?)").bind(id,tenantId,generated.code,b.grnId,b.productId,b.warehouseId,b.quantity,b.returnDate,b.reason.trim(),auth.claims.sub),env.DB.prepare("INSERT INTO inventory_stock_movements (id,tenant_id,product_id,warehouse_id,movement_type,quantity,unit_cost_paise,reference,notes,created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?)").bind(crypto.randomUUID(),tenantId,b.productId,b.warehouseId,"out",b.quantity,0,generated.code,b.reason.trim(),auth.claims.sub),env.DB.prepare("INSERT INTO audit_logs (id,tenant_id,actor_uid,action,entity_type,entity_id,details) VALUES (?,?,?,?,?,?,?)").bind(crypto.randomUUID(),tenantId,auth.claims.sub,"procurement.return.created","procurement_return",id,JSON.stringify({productId:b.productId,quantity:b.quantity,returnNumber:generated.code}))]);}catch(error){if(error instanceof Error&&error.message==="AUTO_CODE_DISABLED")return json({error:"Purchase return code generation is disabled"},409,cors);return json({error:"Purchase return could not be recorded with its generated code"},409,cors);}return json({created:true,id,returnNumber:generated.code},201,cors);
      }
      return json({error:"Method not allowed"},405,cors);
    }

    const crmMatch=url.pathname.match(/^\/api\/admin\/tenants\/([a-f0-9-]+)\/crm(?:\/(leads|activities)(?:\/([a-f0-9-]+))?)?$/i);
    if(crmMatch){
      const tenantId=crmMatch[1],resource=crmMatch[2]||"overview",recordId=crmMatch[3];
      if(resource==="overview"&&request.method==="GET"){
        const [leads,activities]=await Promise.all([
          env.DB.prepare("SELECT id,title,company_name AS companyName,contact_name AS contactName,email,phone,source,stage,value_paise AS valuePaise,next_follow_up AS nextFollowUp,notes,created_at AS createdAt FROM crm_leads WHERE tenant_id=? ORDER BY created_at DESC LIMIT 500").bind(tenantId).all(),
          env.DB.prepare("SELECT a.id,a.activity_code AS activityCode,a.lead_id AS leadId,l.title AS leadTitle,a.activity_type AS activityType,a.subject,a.activity_date AS activityDate,a.notes FROM crm_activities a JOIN crm_leads l ON l.id=a.lead_id AND l.tenant_id=a.tenant_id WHERE a.tenant_id=? ORDER BY a.activity_date DESC LIMIT 200").bind(tenantId).all()
        ]);return json({leads:leads.results??[],activities:activities.results??[]},200,cors);
      }
      if(resource==="leads"&&request.method==="POST"){
        let b:{title?:string;companyName?:string;contactName?:string;email?:string;phone?:string;source?:string;valuePaise?:number;nextFollowUp?:string|null;notes?:string};try{b=await request.json() as typeof b;}catch{return json({error:"Invalid JSON"},400,cors);}
        const title=b.title?.trim()||"",contact=b.contactName?.trim()||"",source=b.source||"other",value=b.valuePaise??0;
        if(title.length<2||title.length>180||!contact||contact.length>120||!["website","referral","social","campaign","cold_call","other"].includes(source)||!Number.isSafeInteger(value)||value<0||(b.email&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(b.email)))return json({error:"Valid opportunity, contact, source and value required"},400,cors);
        if(b.nextFollowUp&&!/^\d{4}-\d{2}-\d{2}$/.test(b.nextFollowUp))return json({error:"Invalid follow-up date"},400,cors);
        const id=crypto.randomUUID();let generated:Awaited<ReturnType<typeof prepareGeneratedCode>>;try{generated=await prepareGeneratedCode(env,tenantId,auth.claims.sub,"crm_lead","crm","CRM Lead",id);await env.DB.batch([generated.reservation,env.DB.prepare("INSERT INTO crm_leads (id,tenant_id,title,company_name,contact_name,email,phone,source,value_paise,next_follow_up,notes,created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)").bind(id,tenantId,title,b.companyName?.trim()||null,contact,b.email?.trim()||null,b.phone?.trim()||null,source,value,b.nextFollowUp||null,b.notes?.trim()||null,auth.claims.sub),env.DB.prepare("INSERT INTO audit_logs (id,tenant_id,actor_uid,action,entity_type,entity_id,details) VALUES (?,?,?,?,?,?,?)").bind(crypto.randomUUID(),tenantId,auth.claims.sub,"crm.lead.created","crm_lead",id,JSON.stringify({title,source,valuePaise:value,leadCode:generated.code}))]);}catch(error){if(error instanceof Error&&error.message==="AUTO_CODE_DISABLED")return json({error:"CRM lead code generation is disabled"},409,cors);return json({error:"CRM lead could not be saved with its generated code"},409,cors);}return json({created:true,id,leadCode:generated.code},201,cors);
      }
      if(resource==="leads"&&recordId&&request.method==="PATCH"){
        let b:{stage?:string};try{b=await request.json() as typeof b;}catch{return json({error:"Invalid JSON"},400,cors);}
        if(!["new","qualified","proposal","negotiation","won","lost"].includes(b.stage||""))return json({error:"Invalid lead stage"},400,cors);
        const result=await env.DB.prepare("UPDATE crm_leads SET stage=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=? AND tenant_id=?").bind(b.stage,recordId,tenantId).run();if(!result.meta.changes)return json({error:"Lead not found"},404,cors);
        await env.DB.prepare("INSERT INTO audit_logs (id,tenant_id,actor_uid,action,entity_type,entity_id,details) VALUES (?,?,?,?,?,?,?)").bind(crypto.randomUUID(),tenantId,auth.claims.sub,"crm.lead.stage.updated","crm_lead",recordId,JSON.stringify({stage:b.stage})).run();return json({updated:true},200,cors);
      }
      if(resource==="activities"&&request.method==="POST"){
        let b:{leadId?:string;activityType?:string;subject?:string;activityDate?:string;notes?:string};try{b=await request.json() as typeof b;}catch{return json({error:"Invalid JSON"},400,cors);}
        if(!b.leadId||!["call","email","meeting","note","task"].includes(b.activityType||"")||!b.subject?.trim()||b.subject.length>180||!/^\d{4}-\d{2}-\d{2}$/.test(b.activityDate||""))return json({error:"Valid lead, activity, subject and date required"},400,cors);
        const lead=await env.DB.prepare("SELECT id FROM crm_leads WHERE id=? AND tenant_id=?").bind(b.leadId,tenantId).first();if(!lead)return json({error:"Lead not found in this company"},404,cors);
        const id=crypto.randomUUID();let generatedActivity:Awaited<ReturnType<typeof prepareGeneratedCode>>;
        try{generatedActivity=await prepareGeneratedCode(env,tenantId,auth.claims.sub,"crm_activity","crm","CRM Activity",id);}
        catch(error){return json({error:error instanceof Error?error.message:"Activity code generation failed"},409,cors);}
        await env.DB.batch([generatedActivity.reservation,env.DB.prepare("INSERT INTO crm_activities (id,tenant_id,lead_id,activity_type,subject,activity_date,notes,created_by,activity_code) VALUES (?,?,?,?,?,?,?,?,?)").bind(id,tenantId,b.leadId,b.activityType,b.subject.trim(),b.activityDate,b.notes?.trim()||null,auth.claims.sub,generatedActivity.code)]);
        await env.DB.prepare("INSERT INTO audit_logs (id,tenant_id,actor_uid,action,entity_type,entity_id,details) VALUES (?,?,?,?,?,?,?)").bind(crypto.randomUUID(),tenantId,auth.claims.sub,"crm.activity.created","crm_activity",id,JSON.stringify({leadId:b.leadId,type:b.activityType})).run();return json({created:true,id},201,cors);
      }
      return json({error:"Method not allowed"},405,cors);
    }

    const inventoryMatch=url.pathname.match(/^\/api\/admin\/tenants\/([a-f0-9-]+)\/inventory(?:\/(categories|warehouses|products|movements))?$/i);
    if(inventoryMatch){
      const tenantId=inventoryMatch[1],resource=inventoryMatch[2]||"overview";
      if(request.method==="GET"){
        if(resource!=="overview")return json({error:"Method not allowed"},405,cors);
        const [categories,warehouses,products,movements]=await Promise.all([
          env.DB.prepare("SELECT id,code,name,status FROM inventory_categories WHERE tenant_id=? ORDER BY name").bind(tenantId).all(),
          env.DB.prepare("SELECT id,code,name,address,status FROM inventory_warehouses WHERE tenant_id=? ORDER BY name").bind(tenantId).all(),
          env.DB.prepare("SELECT p.id,p.sku,p.name,p.category_id AS categoryId,c.name AS categoryName,p.unit,p.reorder_level AS reorderLevel,p.status,COALESCE(SUM(CASE WHEN m.movement_type IN ('opening','in','transfer_in') THEN m.quantity WHEN m.movement_type IN ('out','transfer_out') THEN -m.quantity ELSE 0 END),0) AS stock FROM inventory_products p LEFT JOIN inventory_categories c ON c.id=p.category_id AND c.tenant_id=p.tenant_id LEFT JOIN inventory_stock_movements m ON m.product_id=p.id AND m.tenant_id=p.tenant_id WHERE p.tenant_id=? GROUP BY p.id ORDER BY p.name").bind(tenantId).all(),
          env.DB.prepare("SELECT m.id,m.movement_code AS movementCode,p.name AS productName,p.sku,w.name AS warehouseName,m.movement_type AS movementType,m.quantity,m.unit_cost_paise AS unitCostPaise,m.reference,m.created_at AS createdAt,p.unit FROM inventory_stock_movements m JOIN inventory_products p ON p.id=m.product_id AND p.tenant_id=m.tenant_id JOIN inventory_warehouses w ON w.id=m.warehouse_id AND w.tenant_id=m.tenant_id WHERE m.tenant_id=? ORDER BY m.created_at DESC LIMIT 100").bind(tenantId).all()
        ]);
        return json({categories:categories.results??[],warehouses:warehouses.results??[],products:products.results??[],movements:movements.results??[]},200,cors);
      }
      if(request.method==="POST"){
        let b:{code?:string;name?:string;address?:string;sku?:string;categoryId?:string|null;unit?:string;reorderLevel?:number;productId?:string;warehouseId?:string;type?:string;quantity?:number;unitCostPaise?:number;reference?:string;notes?:string};
        try{b=await request.json() as typeof b;}catch{return json({error:"Invalid JSON"},400,cors);}
        const id=crypto.randomUUID();
        if(resource==="categories"){
          const name=b.name?.trim()||"";
          if(name.length<2||name.length>100)return json({error:"Valid category name required"},400,cors);
          try{
            const generated=await prepareGeneratedCode(env,tenantId,auth.claims.sub,"inventory_category","inventory","Inventory Category",id);
            await env.DB.batch([generated.reservation,env.DB.prepare("INSERT INTO inventory_categories (id,tenant_id,code,name) VALUES (?,?,?,?)").bind(id,tenantId,generated.code,name)]);
            b.code=generated.code;
          }catch(error){const message=error instanceof Error?error.message:"";if(message==="AUTO_CODE_DISABLED")return json({error:"Category code generation is disabled in Code Generation Settings"},409,cors);return json({error:"Category could not be saved or its code could not be generated"},409,cors);}
        }else if(resource==="warehouses"){
          const name=b.name?.trim()||"";
          if(name.length<2||name.length>120)return json({error:"Valid warehouse name required"},400,cors);
          try{
            const generated=await prepareGeneratedCode(env,tenantId,auth.claims.sub,"inventory_warehouse","inventory","Warehouse",id);
            await env.DB.batch([generated.reservation,env.DB.prepare("INSERT INTO inventory_warehouses (id,tenant_id,code,name,address) VALUES (?,?,?,?,?)").bind(id,tenantId,generated.code,name,b.address?.trim()||null)]);
            b.code=generated.code;
          }catch(error){const message=error instanceof Error?error.message:"";if(message==="AUTO_CODE_DISABLED")return json({error:"Warehouse code generation is disabled in Code Generation Settings"},409,cors);return json({error:"Warehouse could not be saved or its code could not be generated"},409,cors);}
        }else if(resource==="products"){
          const name=b.name?.trim()||"",unit=b.unit?.trim()||"pcs",reorder=b.reorderLevel??0;
          if(name.length<2||name.length>160||unit.length>24||!Number.isFinite(reorder)||reorder<0)return json({error:"Valid product name, unit and reorder level required"},400,cors);
          if(b.categoryId){const cat=await env.DB.prepare("SELECT id FROM inventory_categories WHERE id=? AND tenant_id=? AND status='active'").bind(b.categoryId,tenantId).first();if(!cat)return json({error:"Category not found in this company"},404,cors);}
          try{
            const generated=await prepareGeneratedCode(env,tenantId,auth.claims.sub,"inventory_product","inventory","Product",id);
            await env.DB.batch([generated.reservation,env.DB.prepare("INSERT INTO inventory_products (id,tenant_id,sku,name,category_id,unit,reorder_level) VALUES (?,?,?,?,?,?,?)").bind(id,tenantId,generated.code,name,b.categoryId||null,unit,reorder)]);
            b.sku=generated.code;
          }catch(error){const message=error instanceof Error?error.message:"";if(message==="AUTO_CODE_DISABLED")return json({error:"Product code generation is disabled in Code Generation Settings"},409,cors);return json({error:"Product could not be saved or its code could not be generated"},409,cors);}
        }else if(resource==="movements"){
          const qty=b.quantity,typ=b.type,unitCost=b.unitCostPaise??0;
          if(!b.productId||!b.warehouseId||!["opening","in","out"].includes(typ||"")||!Number.isFinite(qty)||!(qty!>0)||!Number.isSafeInteger(unitCost)||unitCost<0)return json({error:"Valid product, warehouse, movement, quantity and unit cost required"},400,cors);
          const [product,warehouse,stock]=await Promise.all([
            env.DB.prepare("SELECT id FROM inventory_products WHERE id=? AND tenant_id=? AND status='active'").bind(b.productId,tenantId).first(),
            env.DB.prepare("SELECT id FROM inventory_warehouses WHERE id=? AND tenant_id=? AND status='active'").bind(b.warehouseId,tenantId).first(),
            env.DB.prepare("SELECT COALESCE(SUM(CASE WHEN movement_type IN ('opening','in','transfer_in') THEN quantity ELSE -quantity END),0) AS qty FROM inventory_stock_movements WHERE tenant_id=? AND product_id=? AND warehouse_id=?").bind(tenantId,b.productId,b.warehouseId).first<{qty:number}>()
          ]);
          if(!product||!warehouse)return json({error:"Product or warehouse not found in this company"},404,cors);
          if(typ==="out"&&(stock?.qty??0)<qty!)return json({error:"Insufficient stock for this stock-out"},409,cors);
          let generatedMovement:Awaited<ReturnType<typeof prepareGeneratedCode>>;
          try{generatedMovement=await prepareGeneratedCode(env,tenantId,auth.claims.sub,"inventory_stock_movement","inventory","Stock Movement",id,b.warehouseId);}
          catch(error){return json({error:error instanceof Error?error.message:"Stock movement code generation failed"},409,cors);}
          await env.DB.batch([generatedMovement.reservation,env.DB.prepare("INSERT INTO inventory_stock_movements (id,tenant_id,product_id,warehouse_id,movement_type,quantity,unit_cost_paise,reference,notes,created_by,movement_code) VALUES (?,?,?,?,?,?,?,?,?,?,?)").bind(id,tenantId,b.productId,b.warehouseId,typ,qty,unitCost,b.reference?.trim()||null,b.notes?.trim()||null,auth.claims.sub,generatedMovement.code)]);
          await env.DB.prepare("INSERT INTO audit_logs (id,tenant_id,actor_uid,action,entity_type,entity_id,details) VALUES (?,?,?,?,?,?,?)").bind(crypto.randomUUID(),tenantId,auth.claims.sub,"inventory.stock."+typ,"inventory_stock_movement",id,JSON.stringify({productId:b.productId,warehouseId:b.warehouseId,quantity:qty,reference:b.reference||null})).run();
          return json({created:true,id},201,cors);
        }else{return json({error:"Unknown inventory resource"},404,cors);}
        await env.DB.prepare("INSERT INTO audit_logs (id,tenant_id,actor_uid,action,entity_type,entity_id,details) VALUES (?,?,?,?,?,?,?)").bind(crypto.randomUUID(),tenantId,auth.claims.sub,"inventory."+resource+".created","inventory_"+resource,id,JSON.stringify({code:b.code||b.sku,name:b.name})).run();
        return json({created:true,id,code:b.code,sku:b.sku},201,cors);
      }
      return json({error:"Method not allowed"},405,cors);
    }

    const employeeCollectionMatch = url.pathname.match(/^\/api\/admin\/tenants\/([a-f0-9-]+)\/employees$/i);
    if (employeeCollectionMatch) {
      const tenantId = employeeCollectionMatch[1];
      if (request.method === "GET") {
        const rows = await env.DB.prepare("SELECT e.id, e.employee_code AS employeeCode, e.full_name AS fullName, e.email, e.phone, e.department, e.designation, e.branch_id AS branchId, b.name AS branchName, e.joining_date AS joiningDate, e.status, e.created_at AS createdAt FROM employees e LEFT JOIN branches b ON b.id = e.branch_id WHERE e.tenant_id = ? ORDER BY e.full_name").bind(tenantId).all();
        const branches = await env.DB.prepare("SELECT id, name, code FROM branches WHERE tenant_id = ? AND status = 'active' ORDER BY name").bind(tenantId).all();
        return json({ employees: rows.results ?? [], branches: branches.results ?? [] }, 200, cors);
      }
      if (request.method === "POST") {
        let body: { employeeCode?: string; fullName?: string; email?: string; phone?: string; department?: string; designation?: string; branchId?: string; joiningDate?: string };
        try { body = await request.json() as typeof body; } catch { return json({ error: "Invalid JSON body" }, 400, cors); }
        const fullName = body.fullName?.trim() ?? "";
        if (fullName.length < 2 || fullName.length > 120) return json({ error: "Provide a valid employee full name" }, 400, cors);
        if (body.email && !/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(body.email.trim())) return json({ error: "Provide a valid employee email" }, 400, cors);
        if (body.branchId) {
          const branch = await env.DB.prepare("SELECT id FROM branches WHERE id = ? AND tenant_id = ? AND status = 'active'").bind(body.branchId, tenantId).first();
          if (!branch) return json({ error: "Selected branch does not belong to this company or is inactive" }, 400, cors);
        }
        const id = crypto.randomUUID();
        let generated: Awaited<ReturnType<typeof prepareGeneratedCode>>;
        try {
          generated = await prepareGeneratedCode(env,tenantId,auth.claims.sub,"hr_employee","hr","Employee",id,body.branchId||null);
          await env.DB.batch([
            generated.reservation,
            env.DB.prepare("INSERT INTO employees (id, tenant_id, employee_code, full_name, email, phone, department, designation, branch_id, joining_date, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
              .bind(id, tenantId, generated.code, fullName, body.email?.trim().toLowerCase() || null, body.phone?.trim() || null, body.department?.trim() || null, body.designation?.trim() || null, body.branchId || null, body.joiningDate || null, auth.claims.sub),
            env.DB.prepare("INSERT INTO audit_logs (id, tenant_id, actor_uid, action, entity_type, entity_id, details) VALUES (?, ?, ?, ?, ?, ?, ?)")
              .bind(crypto.randomUUID(), tenantId, auth.claims.sub, "employee.created", "employee", id, JSON.stringify({ employeeCode:generated.code, fullName }))
          ]);
        } catch (error) {
          const message=error instanceof Error?error.message:"";
          if(message==="AUTO_CODE_DISABLED") return json({error:"Automatic employee code generation is disabled. Enable HR Employee in Code Generation Settings."},409,cors);
          if(message==="INVALID_BRANCH") return json({error:"Selected branch does not belong to this company or is inactive"},400,cors);
          return json({ error: "Employee could not be saved or its code could not be generated. Retry the request." }, 409, cors);
        }
        return json({ created: true, id, employeeCode:generated.code }, 201, cors);
      }
      return json({ error: "Method not allowed" }, 405, cors);
    }
    const employeeMatch = url.pathname.match(/^\/api\/admin\/tenants\/([a-f0-9-]+)\/employees\/([a-f0-9-]+)$/i);
    if (employeeMatch) {
      const tenantId = employeeMatch[1]; const employeeId = employeeMatch[2];
      const existing = await env.DB.prepare("SELECT id FROM employees WHERE id = ? AND tenant_id = ?").bind(employeeId, tenantId).first();
      if (!existing) return json({ error: "Employee not found" }, 404, cors);
      if (request.method === "PATCH") {
        let body: { fullName?: string; email?: string; phone?: string; department?: string; designation?: string; branchId?: string | null; joiningDate?: string; status?: string };
        try { body = await request.json() as typeof body; } catch { return json({ error: "Invalid JSON body" }, 400, cors); }
        if (body.fullName !== undefined && (body.fullName.trim().length < 2 || body.fullName.trim().length > 120)) return json({ error: "Employee name must be 2-120 characters" }, 400, cors);
        if (body.status !== undefined && !["active", "inactive"].includes(body.status)) return json({ error: "Status must be active or inactive" }, 400, cors);
        if (body.branchId) {
          const branch = await env.DB.prepare("SELECT id FROM branches WHERE id = ? AND tenant_id = ? AND status = 'active'").bind(body.branchId, tenantId).first();
          if (!branch) return json({ error: "Selected branch does not belong to this company or is inactive" }, 400, cors);
        }
        await env.DB.prepare("UPDATE employees SET full_name = COALESCE(?, full_name), email = COALESCE(?, email), phone = COALESCE(?, phone), department = COALESCE(?, department), designation = COALESCE(?, designation), branch_id = CASE WHEN ? = 1 THEN ? ELSE branch_id END, joining_date = COALESCE(?, joining_date), status = COALESCE(?, status), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ? AND tenant_id = ?").bind(body.fullName?.trim() || null, body.email?.trim().toLowerCase() || null, body.phone?.trim() || null, body.department?.trim() || null, body.designation?.trim() || null, body.branchId !== undefined ? 1 : 0, body.branchId || null, body.joiningDate || null, body.status || null, employeeId, tenantId).run();
        await env.DB.prepare("INSERT INTO audit_logs (id, tenant_id, actor_uid, action, entity_type, entity_id, details) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(crypto.randomUUID(), tenantId, auth.claims.sub, "employee.updated", "employee", employeeId, JSON.stringify(body)).run();
        return json({ updated: true }, 200, cors);
      }
      if (request.method === "DELETE") {
        await env.DB.prepare("UPDATE employees SET status = 'inactive', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ? AND tenant_id = ?").bind(employeeId, tenantId).run();
        await env.DB.prepare("INSERT INTO audit_logs (id, tenant_id, actor_uid, action, entity_type, entity_id, details) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(crypto.randomUUID(), tenantId, auth.claims.sub, "employee.deactivated", "employee", employeeId, "{}").run();
        return json({ deactivated: true }, 200, cors);
      }
      return json({ error: "Method not allowed" }, 405, cors);
    }

    const auditMatch = url.pathname.match(/^\/api\/admin\/tenants\/([a-f0-9-]+)\/audit-logs$/i);
    if (auditMatch && request.method === "GET") {
      const rows = await env.DB.prepare("SELECT l.id, l.action, l.entity_type AS entityType, l.entity_id AS entityId, l.details, l.created_at AS createdAt, a.email AS actorEmail FROM audit_logs l LEFT JOIN user_accounts a ON a.uid = l.actor_uid WHERE l.tenant_id = ? ORDER BY l.created_at DESC LIMIT 100").bind(auditMatch[1]).all();
      return json({ logs: rows.results ?? [] }, 200, cors);
    }
    const globalOnlyRoute = url.pathname === "/api/admin/tenants" ||
      url.pathname === "/api/admin/integrations/gmail/connect" ||
      /^\/api\/admin\/tenants\/[a-f0-9-]+$/i.test(url.pathname);
    if (globalOnlyRoute && !isSuperAdmin) return json({ error: "Super Admin permission required" }, 403, cors);

    if (url.pathname === "/api/admin/integrations/gmail/connect" && request.method === "POST") {
      if (!env.GMAIL_CLIENT_ID) return json({ error: "GMAIL_CLIENT_ID Worker secret is not configured" }, 503, cors);
      const state = toBase64(crypto.getRandomValues(new Uint8Array(32))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
      await env.DB.prepare("INSERT INTO gmail_oauth_states (state) VALUES (?)").bind(state).run();
      const redirectUri = "https://universal-erp-api.parthsamarwal.workers.dev/api/integrations/gmail/callback";
      const authUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
      authUrl.search = new URLSearchParams({ client_id: env.GMAIL_CLIENT_ID, redirect_uri: redirectUri, response_type: "code", scope: "https://www.googleapis.com/auth/gmail.send", access_type: "offline", prompt: "consent", state }).toString();
      return json({ authorizationUrl: authUrl.toString(), redirectUri }, 200, cors);
    }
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

    const memberMatch = url.pathname.match(/^\/api\/admin\/tenants\/([a-f0-9-]+)\/users$/i);
    if (memberMatch && request.method === "GET") {
      const rows = await env.DB.prepare("SELECT m.uid, a.email, m.role, m.status, m.created_at AS createdAt FROM tenant_members m JOIN user_accounts a ON a.uid = m.uid WHERE m.tenant_id = ? ORDER BY m.created_at").bind(memberMatch[1]).all();
      const invitations = await env.DB.prepare("SELECT id, email, role, status, created_at AS createdAt FROM tenant_invitations WHERE tenant_id = ? ORDER BY created_at DESC").bind(memberMatch[1]).all();
      return json({ users: rows.results ?? [], invitations: invitations.results ?? [] }, 200, cors);
    }
    if (memberMatch && request.method === "POST") {
      let body: { email?: string; role?: string };
      try { body = await request.json() as { email?: string; role?: string }; } catch { return json({ error: "Invalid JSON body" }, 400, cors); }
      const email = body.email?.trim().toLowerCase() ?? "";
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !validRole(body.role)) return json({ error: "Provide a valid email and tenant role" }, 400, cors);
      const actor = isSuperAdmin ? { role: "owner" } : await env.DB.prepare("SELECT role FROM tenant_members WHERE tenant_id = ? AND uid = ? AND status = 'active'").bind(memberMatch[1], auth.claims.sub).first<{ role: string }>();
      if (!actor || !["owner", "admin"].includes(actor.role)) return json({ error: "Only company owners and admins can invite users" }, 403, cors);
      if (["owner", "admin"].includes(body.role) && actor.role !== "owner" && !isSuperAdmin) return json({ error: "Only the company owner can invite an owner or admin" }, 403, cors);
      const tenant = await env.DB.prepare("SELECT id, name FROM tenants WHERE id = ?").bind(memberMatch[1]).first<{ id: string; name: string }>();
      if (!tenant) return json({ error: "Company not found" }, 404, cors);
      // Never attach a company role to an arbitrary Firebase UID when duplicate
      // Firebase accounts share the same email. Only auto-assign when identity is unique;
      // otherwise require the invitee to sign in through the emailed invitation so the
      // authenticated UID is the one that receives membership.
      const matchingAccounts = await env.DB.prepare("SELECT uid FROM user_accounts WHERE lower(email) = lower(?) ORDER BY created_at DESC LIMIT 2")
        .bind(email).all<{ uid: string }>();
      const accountMatches = matchingAccounts.results ?? [];
      if (accountMatches.length === 1) {
        await env.DB.prepare("INSERT INTO tenant_members (tenant_id, uid, role) VALUES (?, ?, ?) ON CONFLICT(tenant_id, uid) DO UPDATE SET role = excluded.role, status = 'active'").bind(memberMatch[1], accountMatches[0].uid, body.role).run();
        return json({ assigned: true, email, role: body.role }, 200, cors);
      }
      const requiresSignIn = accountMatches.length > 1;
      const existingInvitation = await env.DB.prepare("SELECT id, status FROM tenant_invitations WHERE tenant_id = ? AND lower(email) = lower(?) ORDER BY created_at DESC LIMIT 1")
        .bind(memberMatch[1], email).first<{ id: string; status: string }>();
      let invitationId = existingInvitation?.id || crypto.randomUUID();
      if (existingInvitation?.status === "accepted") {
        return json({ error: "This user has already accepted the company invitation. Refresh the company users list." }, 409, cors);
      }
      if (existingInvitation?.status === "revoked" || existingInvitation?.status === "expired") {
        invitationId = crypto.randomUUID();
        await env.DB.prepare("INSERT INTO tenant_invitations (id, tenant_id, email, role, invited_by) VALUES (?, ?, ?, ?, ?)")
          .bind(invitationId, memberMatch[1], email, body.role, auth.claims.sub).run();
      } else if (existingInvitation) {
        await env.DB.prepare("UPDATE tenant_invitations SET role = ?, invited_by = ? WHERE id = ? AND status = 'pending'")
          .bind(body.role, auth.claims.sub, invitationId).run();
      } else {
        await env.DB.prepare("INSERT INTO tenant_invitations (id, tenant_id, email, role, invited_by) VALUES (?, ?, ?, ?, ?)")
          .bind(invitationId, memberMatch[1], email, body.role, auth.claims.sub).run();
      }
      let delivery = "pending-gmail-connection";
      try { if (await sendGmailInvitation(env, email, body.role, tenant.name, invitationId)) delivery = "sent"; }
      catch (error) {
        delivery = "failed";
        console.error("Gmail invitation delivery failed:", error instanceof Error ? error.message : "GMAIL_UNKNOWN_ERROR");
      }
      await env.DB.prepare("INSERT INTO audit_logs (id, tenant_id, actor_uid, action, entity_type, entity_id, details) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(crypto.randomUUID(), memberMatch[1], auth.claims.sub, existingInvitation ? "invitation.resent" : "invitation.created", "invitation", invitationId, JSON.stringify({ email, role: body.role, delivery })).run();
      return json({ invited: true, resent: Boolean(existingInvitation), requiresSignIn, matchingAccountCount: accountMatches.length, invitationId, email, role: body.role, delivery }, existingInvitation ? 200 : 201, cors);
    }
    const resendMatch = url.pathname.match(/^\/api\/admin\/tenants\/([a-f0-9-]+)\/invitations\/([A-Za-z0-9-]+)\/resend$/i);
    if (resendMatch && request.method === "POST") {
      const invitation = await env.DB.prepare("SELECT i.id, i.email, i.role, i.status, t.name AS company FROM tenant_invitations i JOIN tenants t ON t.id = i.tenant_id WHERE i.id = ? AND i.tenant_id = ?")
        .bind(resendMatch[2], resendMatch[1]).first<{ id: string; email: string; role: string; status: string; company: string }>();
      if (!invitation) return json({ error: "Invitation not found" }, 404, cors);
      if (invitation.status !== "pending") return json({ error: "Only pending invitations can be resent" }, 409, cors);
      try {
        const sent = await sendGmailInvitation(env, invitation.email, invitation.role, invitation.company, invitation.id);
        return json({ resent: true, email: invitation.email, delivery: sent ? "sent" : "pending-gmail-connection" }, 200, cors);
      } catch (error) {
        const code = error instanceof Error ? error.message : "GMAIL_UNKNOWN_ERROR";
        console.error("Gmail invitation delivery failed:", code);
        return json({ error: `Gmail delivery failed (${code}). Check the Gmail authorization and provider configuration, then retry.` }, 502, cors);
      }
    }

    const memberBranchesMatch = url.pathname.match(/^\/api\/admin\/tenants\/([a-f0-9-]+)\/users\/([A-Za-z0-9_-]+)\/branches$/i);
    if (memberBranchesMatch && request.method === "GET") {
      const tenantId = memberBranchesMatch[1]; const uid = memberBranchesMatch[2];
      const branchAdmin = isSuperAdmin ? { role: "owner" } : await env.DB.prepare("SELECT role FROM tenant_members WHERE tenant_id = ? AND uid = ? AND status = 'active'").bind(tenantId, auth.claims.sub).first<{ role: string }>();
      if (!branchAdmin || !["owner", "admin"].includes(branchAdmin.role)) return json({ error: "Only company Owner or Admin can view branch assignments" }, 403, cors);
      const member = await env.DB.prepare("SELECT uid FROM tenant_members WHERE tenant_id = ? AND uid = ? AND status = 'active'").bind(tenantId, uid).first();
      if (!member) return json({ error: "Active company user not found" }, 404, cors);
      const rows = await env.DB.prepare("SELECT b.id, b.name, b.code FROM branch_members bm JOIN branches b ON b.id = bm.branch_id WHERE bm.tenant_id = ? AND bm.uid = ? AND b.status = 'active' ORDER BY b.name").bind(tenantId, uid).all();
      return json({ branchIds: (rows.results ?? []).map((row: { id: string }) => row.id) }, 200, cors);
    }
    if (memberBranchesMatch && request.method === "PUT") {
      const tenantId = memberBranchesMatch[1]; const uid = memberBranchesMatch[2];
      const branchAdmin = isSuperAdmin ? { role: "owner" } : await env.DB.prepare("SELECT role FROM tenant_members WHERE tenant_id = ? AND uid = ? AND status = 'active'").bind(tenantId, auth.claims.sub).first<{ role: string }>();
      if (!branchAdmin || !["owner", "admin"].includes(branchAdmin.role)) return json({ error: "Only company Owner or Admin can change branch assignments" }, 403, cors);
      let body: { branchIds?: string[] };
      try { body = await request.json() as { branchIds?: string[] }; } catch { return json({ error: "Invalid JSON body" }, 400, cors); }
      if (!Array.isArray(body.branchIds) || body.branchIds.length > 500 || body.branchIds.some(id => typeof id !== "string")) return json({ error: "branchIds must be an array of branch IDs" }, 400, cors);
      const member = await env.DB.prepare("SELECT uid FROM tenant_members WHERE tenant_id = ? AND uid = ? AND status = 'active'").bind(tenantId, uid).first();
      if (!member) return json({ error: "Active company user not found" }, 404, cors);
      const uniqueIds = [...new Set(body.branchIds)];
      if (uniqueIds.length) {
        const placeholders = uniqueIds.map(() => "?").join(",");
        const valid = await env.DB.prepare(`SELECT COUNT(*) AS count FROM branches WHERE tenant_id = ? AND status = 'active' AND id IN (${placeholders})`).bind(tenantId, ...uniqueIds).first<{ count: number }>();
        if ((valid?.count ?? 0) !== uniqueIds.length) return json({ error: "One or more branches do not belong to this company or are inactive" }, 400, cors);
      }
      const statements = [env.DB.prepare("DELETE FROM branch_members WHERE tenant_id = ? AND uid = ?").bind(tenantId, uid), ...uniqueIds.map(branchId => env.DB.prepare("INSERT INTO branch_members (tenant_id, branch_id, uid, assigned_by) VALUES (?, ?, ?, ?)").bind(tenantId, branchId, uid, auth.claims.sub)), env.DB.prepare("INSERT INTO audit_logs (id, tenant_id, actor_uid, action, entity_type, entity_id, details) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(crypto.randomUUID(), tenantId, auth.claims.sub, "membership.branches_updated", "user", uid, JSON.stringify({ branchIds: uniqueIds }))];
      await env.DB.batch(statements);
      return json({ updated: true, uid, branchIds: uniqueIds }, 200, cors);
    }
    const memberRoleMatch = url.pathname.match(/^\/api\/admin\/tenants\/([a-f0-9-]+)\/users\/([A-Za-z0-9_-]+)$/i);
    if (memberRoleMatch && request.method === "PATCH") {
      let body: { role?: string; status?: string };
      try { body = await request.json() as { role?: string; status?: string }; } catch { return json({ error: "Invalid JSON body" }, 400, cors); }
      if (body.role !== undefined && !validRole(body.role)) return json({ error: "Invalid tenant role" }, 400, cors);
      if (body.status !== undefined && body.status !== "active" && body.status !== "disabled") return json({ error: "Status must be active or disabled" }, 400, cors);
      if (body.role === undefined && body.status === undefined) return json({ error: "No changes supplied" }, 400, cors);
      const actor = isSuperAdmin ? { role: "owner" } : await env.DB.prepare("SELECT role FROM tenant_members WHERE tenant_id = ? AND uid = ? AND status = 'active'").bind(memberRoleMatch[1], auth.claims.sub).first<{ role: string }>();
      if (!actor || !["owner", "admin"].includes(actor.role)) return json({ error: "Only company owners and admins can manage users" }, 403, cors);
      const target = await env.DB.prepare("SELECT role FROM tenant_members WHERE tenant_id = ? AND uid = ?").bind(memberRoleMatch[1], memberRoleMatch[2]).first<{ role: string }>();
      if (!target) return json({ error: "User membership not found" }, 404, cors);
      if ((body.role === "owner" || body.role === "admin") && actor.role !== "owner" && !isSuperAdmin) return json({ error: "Only the company owner can assign owner or admin roles" }, 403, cors);
      if ((target.role === "owner" || target.role === "admin") && actor.role !== "owner" && !isSuperAdmin) return json({ error: "Only the company owner can change an owner or admin account" }, 403, cors);
      if (target.role === "owner" && ((body.role !== undefined && body.role !== "owner") || body.status === "disabled")) return json({ error: "Transfer ownership before changing or disabling the owner" }, 409, cors);
      await env.DB.prepare("UPDATE tenant_members SET role = COALESCE(?, role), status = COALESCE(?, status) WHERE tenant_id = ? AND uid = ?").bind(body.role ?? null, body.status ?? null, memberRoleMatch[1], memberRoleMatch[2]).run();
      await env.DB.prepare("INSERT INTO audit_logs (id, tenant_id, actor_uid, action, entity_type, entity_id, details) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(crypto.randomUUID(), memberRoleMatch[1], auth.claims.sub, "membership.updated", "user", memberRoleMatch[2], JSON.stringify(body)).run();
      return json({ updated: true, uid: memberRoleMatch[2] }, 200, cors);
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
      let body: { name?: string; address?: string };
      try { body = await request.json() as typeof body; } catch { return json({ error: "Invalid JSON body" }, 400, cors); }
      const name = body.name?.trim() ?? "";
      if (name.length < 2 || name.length > 120) return json({ error: "Provide a branch name (2-120 characters)" }, 400, cors);
      const tenant = await env.DB.prepare("SELECT id FROM tenants WHERE id = ?").bind(tenantId).first<{ id: string }>();
      if (!tenant) return json({ error: "Company not found" }, 404, cors);
      const id = crypto.randomUUID();
      try {
        const generated = await prepareGeneratedCode(env, tenantId, auth.claims.sub, "branch", "company", "Branch", id);
        await env.DB.batch([generated.reservation, env.DB.prepare("INSERT INTO branches (id, tenant_id, name, code, address) VALUES (?, ?, ?, ?, ?)").bind(id, tenantId, name, generated.code, body.address?.trim() || null)]);
        await env.DB.prepare("INSERT INTO audit_logs (id, tenant_id, actor_uid, action, entity_type, entity_id, details) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(crypto.randomUUID(), tenantId, auth.claims.sub, "branch.created", "branch", id, JSON.stringify({ name, code: generated.code })).run();
        return json({ branch: { id, tenantId, name, code: generated.code, address: body.address?.trim() || null, status: "active" } }, 201, cors);
      } catch (error) { if (error instanceof Error && error.message === "AUTO_CODE_DISABLED") return json({ error: "Branch code generation is disabled" }, 409, cors); return json({ error: "Branch name already exists or code allocation failed" }, 409, cors); }
    }

    return json({ error: "Not found" }, 404, cors);
    } catch (error) {
      console.error("Worker request failed", error);
      return json({ error: "Internal server error" }, 500, cors);
    }
  }
};
