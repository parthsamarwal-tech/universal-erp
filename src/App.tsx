import { useCallback, useEffect, useState } from "react";
import { onAuthStateChanged, createUserWithEmailAndPassword, signInWithEmailAndPassword, signOut, type User } from "firebase/auth";
import { auth } from "./firebase";
import UserManagement from "./UserManagement";
import EmployeeManagement from "./EmployeeManagement";
import AttendanceManagement from "./AttendanceManagement";
import PayrollManagement from "./PayrollManagement";
import FinanceManagement from "./FinanceManagement";
import FinancialStatements from "./FinancialStatements";
import ReceivablesAgeing from "./ReceivablesAgeing";
import FixedAssets from "./FixedAssets";
import GSTManagement from "./GSTManagement";
import SalesPurchaseManagement from "./SalesPurchaseManagement";
import InventoryManagement from "./InventoryManagement";
import CRMManagement from "./CRMManagement";
import ProcurementManagement from "./ProcurementManagement";
import ModuleCatalog from "./ModuleCatalog";
import CodeGenerationSettings from "./CodeGenerationSettings";

type Tenant = { id: string; name: string; slug: string; status: "active" | "suspended"; created_at?: string; membership_role?: string };
type Branch = { id: string; tenantId: string; name: string; code: string; address?: string | null; status: string };
type AuditLog = { id: string; action: string; entityType: string; entityId: string | null; details: string; createdAt: string; actorEmail: string | null };
const API = (import.meta.env.VITE_API_BASE_URL || "").replace(/\/$/, "");

async function api<T>(user: User, path: string, init: RequestInit = {}): Promise<T> {
  if (!API) throw new Error("API URL is not configured. Set VITE_API_BASE_URL.");
  const token = await user.getIdToken();
  const response = await fetch(`${API}${path}`, {
    ...init,
    headers: { "content-type": "application/json", authorization: `Bearer ${token}`, ...(init.headers || {}) }
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
  return data as T;
}

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loginError, setLoginError] = useState("");
  const [busy, setBusy] = useState(false);
  const [role, setRole] = useState("");
  const [companyRole, setCompanyRole] = useState("");
  const [apiStatus, setApiStatus] = useState("Checking API…");
  const [tenants, setTenants] = useState<Tenant[]>([]);
  const [selected, setSelected] = useState("");
  const [branches, setBranches] = useState<Branch[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [companyName, setCompanyName] = useState("");
  const [companySlug, setCompanySlug] = useState("");
  const [branchName, setBranchName] = useState("");
  const [branchCode, setBranchCode] = useState("");
  const [branchAddress, setBranchAddress] = useState("");
  const [notice, setNotice] = useState("");
  const [gmailBusy, setGmailBusy] = useState(false);
  const inviteId = new URLSearchParams(window.location.search).get("invite");
  const [inviteInfo, setInviteInfo] = useState<{ id: string; email: string; role: string; company: string } | null>(null);
  const [inviteLoading, setInviteLoading] = useState(Boolean(inviteId));
  const [invitePassword, setInvitePassword] = useState("");
  const [inviteError, setInviteError] = useState("");
  const [inviteComplete, setInviteComplete] = useState(false);
  const [inviteMessage, setInviteMessage] = useState("");
  const [inviteMode, setInviteMode] = useState<"create" | "signin">("create");
  // Re-fetch tenant memberships immediately after an invitation is activated.
  const [authRefresh, setAuthRefresh] = useState(0);
  const [workspaceBusy, setWorkspaceBusy] = useState(false);

  useEffect(() => onAuthStateChanged(auth, setUser), []);

  useEffect(() => {
    if (!inviteId) return;
    fetch(`${API}/api/invitations/${encodeURIComponent(inviteId)}`)
      .then(async response => { const data = await response.json(); if (!response.ok) throw new Error(data.error || "Invitation could not be loaded."); setInviteInfo(data.invitation); })
      .catch(error => setInviteError(error instanceof Error ? error.message : "Invitation could not be loaded."))
      .finally(() => setInviteLoading(false));
  }, [inviteId]);

  async function acceptInvitation(event: React.FormEvent) {
    event.preventDefault(); if (!inviteInfo) return; setBusy(true); setInviteError("");
    try {
      // Require authentication with the exact invited address. The emailed,
      // high-entropy invitation URL proves mailbox access; Firebase's
      // email_verified flag can lag and must not block redemption.
      let signedIn: User;
      if (inviteMode === "signin") {
        signedIn = (await signInWithEmailAndPassword(auth, inviteInfo.email, invitePassword)).user;
      } else {
        try { signedIn = (await createUserWithEmailAndPassword(auth, inviteInfo.email, invitePassword)).user; }
        catch (error) {
          const code = (error as { code?: string }).code;
          if (code === "auth/email-already-in-use") {
            setInviteMode("signin");
            throw new Error("This email already has an account. Enter its password and choose Sign in to continue.");
          }
          throw error;
        }
      }
      if (signedIn.email?.toLowerCase() !== inviteInfo.email.toLowerCase()) throw new Error("Sign in using the invited email address.");
      await api(signedIn, `/api/invitations/${encodeURIComponent(inviteInfo.id)}/accept`, { method: "POST" });
      setInviteComplete(true);
      setInviteMessage(`Your ${inviteInfo.role} access to ${inviteInfo.company} is active.`);
      setInvitePassword("");
      setAuthRefresh(value => value + 1);
    } catch (error) { setInviteError(error instanceof Error ? error.message : "Invitation acceptance failed."); }
    finally { setBusy(false); }
  }

  const loadTenants = useCallback(async (current: User) => {
    const result = await api<{ tenants: Tenant[] }>(current, "/api/admin/tenants");
    const tenantList = Array.isArray(result?.tenants) ? result.tenants : [];
    setTenants(tenantList);
    setSelected(previous => tenantList.some(tenant => tenant.id === previous) ? previous : (tenantList[0]?.id || ""));
  }, []);

  const loadSession = useCallback(async (current: User) => {
    try {
      // Refresh Firebase claims before workspace lookup so recent email verification is reflected.
      await current.getIdToken(true);
      const session = await api<{ globalRole: string }>(current, "/api/session");
      setRole(session.globalRole);
      setApiStatus("Cloudflare API connected");
      if (session.globalRole === "super_admin") { setCompanyRole(""); await loadTenants(current); }
      else {
        const membership = await api<{ tenants: Tenant[] }>(current, "/api/my/tenants");
        const tenantList = Array.isArray(membership?.tenants) ? membership.tenants : [];
        setTenants(tenantList);
        // Open an authorized company directly with /?company=<company-slug>.
        // A future wildcard subdomain can use the same slug resolver.
        const requestedSlug = new URLSearchParams(window.location.search).get("company")
          || (window.location.hostname.endsWith(".universal-erp.com")
            ? window.location.hostname.split(".")[0]
            : "");
        const requestedTenant = requestedSlug
          ? tenantList.find(tenant => tenant.slug.toLowerCase() === requestedSlug.toLowerCase())
          : undefined;
        const activeTenant = requestedTenant || tenantList[0];
        setCompanyRole(activeTenant?.membership_role || "");
        setSelected(activeTenant?.id || "");
        if (requestedSlug && !requestedTenant) {
          setNotice("This company URL is not linked to your account. Sign in with an authorized company account.");
        }
      }
    } catch (error) {
      setApiStatus("API setup required");
      setNotice(error instanceof Error ? error.message : "Unable to connect to API");
    }
  }, [loadTenants]);

  useEffect(() => {
    if (user) void loadSession(user);
    else { setRole(""); setTenants([]); setBranches([]); setSelected(""); }
  }, [user, loadSession, authRefresh]);

  useEffect(() => {
    if (!user || !selected || (role !== "super_admin" && !["owner", "admin"].includes(companyRole))) { setBranches([]); return; }
    void api<{ branches: Branch[] }>(user, `/api/admin/tenants/${selected}/branches`)
      .then(result => setBranches(Array.isArray(result?.branches) ? result.branches : []))
      .catch(error => setNotice(error instanceof Error ? error.message : "Unable to load branches"));
  }, [user, selected, role, companyRole]);

  useEffect(() => {
    if (!user || !selected || (role !== "super_admin" && !["owner", "admin"].includes(companyRole))) { setAuditLogs([]); return; }
    void api<{ logs: AuditLog[] }>(user, `/api/admin/tenants/${selected}/audit-logs`)
      .then(result => setAuditLogs(Array.isArray(result?.logs) ? result.logs : []))
      .catch(error => setNotice(error instanceof Error ? error.message : "Unable to load audit log"));
  }, [user, selected, role, companyRole, branches.length]);

  async function refreshCompanyWorkspace() {
    if (!user) return;
    setWorkspaceBusy(true);
    setNotice("");
    try {
      await user.reload();
      await user.getIdToken(true);
      await loadSession(user);
      setAuthRefresh(value => value + 1);
      setNotice("Company access refreshed. If no workspace appears, the account has no active membership in the selected company.");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Could not refresh company access.");
    } finally {
      setWorkspaceBusy(false);
    }
  }

  async function login(event: React.FormEvent) {
    event.preventDefault(); setBusy(true); setLoginError("");
    try { await signInWithEmailAndPassword(auth, email.trim(), password); setPassword(""); }
    catch { setLoginError("Sign-in failed. Check your email and password, and confirm Firebase Email/Password sign-in is enabled."); }
    finally { setBusy(false); }
  }


  async function connectGmail() {
    if (!user) return;
    setGmailBusy(true); setNotice("");
    try {
      const result = await api<{ authorizationUrl: string }>(user, "/api/admin/integrations/gmail/connect", { method: "POST" });
      window.location.assign(result.authorizationUrl);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Could not start Gmail connection");
      setGmailBusy(false);
    }
  }

  async function createCompany(event: React.FormEvent) {
    event.preventDefault(); if (!user) return; setBusy(true); setNotice("");
    try {
      await api(user, "/api/admin/tenants", { method: "POST", body: JSON.stringify({ name: companyName, slug: companySlug }) });
      setCompanyName(""); setCompanySlug(""); await loadTenants(user); setNotice("Company created successfully.");
    } catch (error) { setNotice(error instanceof Error ? error.message : "Company creation failed"); }
    finally { setBusy(false); }
  }

  async function createBranch(event: React.FormEvent) {
    event.preventDefault(); if (!user || !selected) return; setBusy(true); setNotice("");
    try {
      await api(user, `/api/admin/tenants/${selected}/branches`, { method: "POST", body: JSON.stringify({ name: branchName, code: branchCode, address: branchAddress }) });
      const result = await api<{ branches: Branch[] }>(user, `/api/admin/tenants/${selected}/branches`);
      setBranches(Array.isArray(result?.branches) ? result.branches : []); setBranchName(""); setBranchCode(""); setBranchAddress(""); setNotice("Branch created successfully.");
    } catch (error) { setNotice(error instanceof Error ? error.message : "Branch creation failed"); }
    finally { setBusy(false); }
  }

  async function toggleTenant(tenant: Tenant) {
    if (!user) return; setBusy(true); setNotice("");
    try {
      await api(user, `/api/admin/tenants/${tenant.id}`, { method: "PATCH", body: JSON.stringify({ status: tenant.status === "active" ? "suspended" : "active" }) });
      await loadTenants(user); setNotice("Company status updated.");
    } catch (error) { setNotice(error instanceof Error ? error.message : "Status update failed"); }
    finally { setBusy(false); }
  }

  if (inviteId) return <main className="login-page"><section className="login-card"><div className="brand login-brand"><span className="brand-mark">U</span><div><b>Universal ERP</b><small>Secure invitation</small></div></div>{inviteLoading ? <><h1>Loading invitation…</h1><p>Please wait while we verify your invitation.</p></> : inviteComplete ? <><span className="eyebrow">INVITATION ACCEPTED</span><h1>Welcome to {inviteInfo?.company}</h1><p>{inviteMessage || `Your company access has been activated as ${inviteInfo?.role}.`}</p><button className="primary full" onClick={() => { window.history.replaceState({}, "", "/"); setInviteComplete(false); }}>Continue to sign in</button></> : inviteInfo ? <><span className="eyebrow">YOU’RE INVITED</span><h1>Join {inviteInfo.company}</h1><p>You have been invited as <b>{inviteInfo.role}</b>. Use <b>{inviteInfo.email}</b> to continue.</p><div className="notice verification-status" role="status">This secure invitation was sent to the invited email address. Sign in or create an account with that exact email to activate access.</div>{inviteMessage && <div className="notice">{inviteMessage}</div>}<form onSubmit={acceptInvitation}><label>Email address<input type="email" value={inviteInfo.email} readOnly/></label><label>{inviteMode === "create" ? "Create password" : "Account password"}<input type="password" value={invitePassword} onChange={e => setInvitePassword(e.target.value)} required minLength={6} autoComplete={inviteMode === "create" ? "new-password" : "current-password"} placeholder="At least 6 characters"/></label>{inviteError && <div className="error">{inviteError}</div>}<button className="primary full" disabled={busy}>{busy ? "Please wait…" : inviteMode === "create" ? "Create account & join" : "Sign in & join"}</button>{inviteMode === "signin" && <button type="button" className="text-button" onClick={() => { setInviteMode("create"); setInviteError(""); }}>Create a new account instead</button>}</form></> : <><h1>Invitation unavailable</h1><p>{inviteError || "This invitation link is not valid."}</p></>}<small className="login-foot">Only the invited email address can activate this invitation.</small></section></main>;

  if (!user) return <main className="login-page"><section className="login-card"><div className="brand login-brand"><span className="brand-mark">U</span><div><b>Universal ERP</b><small>Business operating system</small></div></div><span className="eyebrow">SECURE WORKSPACE</span><h1>Welcome back</h1><p>Sign in to access your ERP workspace.</p><form onSubmit={login}><label>Email address<input type="email" value={email} onChange={e => setEmail(e.target.value)} required autoComplete="username" placeholder="admin@company.com"/></label><label>Password<input type="password" value={password} onChange={e => setPassword(e.target.value)} required autoComplete="current-password" placeholder="Enter password"/></label>{loginError && <div className="error">{loginError}</div>}<button className="primary full" disabled={busy}>{busy ? "Signing in…" : "Sign in securely"}</button></form><small className="login-foot">Authentication is managed by Firebase. Super Admin access is granted separately by secure server provisioning.</small></section></main>;

  return <div className="shell"><aside className="sidebar"><div className="brand"><span className="brand-mark">U</span><div><b>Universal ERP</b><small>Business operating system</small></div></div><div className="nav-label">ADMINISTRATION</div><div className="nav active">▦　Overview</div><a className="nav" href="#companies">▣　Companies</a><a className="nav" href="#branches">⌘　Branches</a><a className="nav" href="#user-management">♙　Users & access</a><a className="nav" href="#settings">⚙　Settings</a><div className="sidebar-foot">Multi-tenant control centre</div></aside>
    <main className="main"><header><div><span className="eyebrow">UNIVERSAL WORKSPACE</span><h1>{role === "super_admin" ? "Super Admin Console" : (tenants.find(t => t.id === selected)?.name || "Company Workspace")}</h1><p>{role === "super_admin" ? "Manage companies and their operating branches." : "Your company ERP workspace — branches, team, operations and reports."}</p></div><div className="account"><span>{user.email}</span>{role === "super_admin" && <button onClick={() => void connectGmail()} disabled={gmailBusy}>{gmailBusy ? "Connecting…" : "Connect Gmail"}</button>}<button onClick={() => signOut(auth)}>Sign out</button></div></header>
      <section className="hero admin-hero"><div><span className="pill">{role === "super_admin" ? "GLOBAL ADMINISTRATION" : "COMPANY ADMINISTRATION"}</span><h2>{role === "super_admin" ? <>One control centre.<br/>Every business.</> : <>One company.<br/>Every branch.</>}</h2><p>{role === "super_admin" ? "Provision companies, manage branch structures and monitor tenant access." : "Manage your company branches, users and day-to-day access."}</p></div><div className="hero-art"><div className="orbit o1"/><div className="orbit o2"/><div className="core">U</div></div></section>
      <div className="section-head"><div><h2>Platform status</h2><p>Live connection and current access level.</p></div><span className="status">{apiStatus}</span></div>
      {notice && <div className="notice">{notice}</div>}
      {role !== "super_admin" && !selected ? <section className="panel access-panel"><div className="module-icon c2">!</div><h2>No active company workspace</h2><p>No active company membership was returned for this account. Check the signed-in Firebase UID below against the company membership UID shown in Super Admin Users & access.</p><div className="notice"><strong>Signed-in Firebase UID:</strong><br/><code>{user?.uid || "Unavailable"}</code><br/><strong>Signed-in email:</strong> {user?.email || "Unavailable"}</div><button className="primary" type="button" disabled={workspaceBusy} onClick={() => void refreshCompanyWorkspace()}>{workspaceBusy ? "Checking company access…" : "Refresh / Activate Company Access"}</button></section> : <>
        {role === "super_admin" && <section className="stats"><article><span>Total companies</span><strong>{tenants.length}</strong><small>Registered workspaces</small></article><article><span>Active companies</span><strong>{tenants.filter(t => t.status === "active").length}</strong><small>Currently enabled</small></article><article><span>Suspended companies</span><strong>{tenants.filter(t => t.status === "suspended").length}</strong><small>Access paused</small></article></section>}
        {role === "super_admin" && <section className="admin-grid" id="companies"><article className="panel"><div className="panel-heading"><div><h2>Create company</h2><p>Add a new tenant workspace.</p></div><span className="module-icon c0">＋</span></div><form className="stack-form" onSubmit={createCompany}><label>Company name<input value={companyName} onChange={e => setCompanyName(e.target.value)} required minLength={2} maxLength={120} placeholder="Example Business Pvt Ltd"/></label><label>Company URL slug<input value={companySlug} onChange={e => setCompanySlug(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ""))} required pattern="[a-z0-9]+(?:-[a-z0-9]+)*" maxLength={60} placeholder="example-business"/></label><button className="primary" disabled={busy}>Create company</button></form></article>
        <article className="panel"><div className="panel-heading"><div><h2>Company directory</h2><p>Select a company to manage its branches.</p></div><span className="module-icon c1">▣</span></div><div className="tenant-list">{tenants.length ? tenants.map(t => <div className={`tenant-row ${selected === t.id ? "selected" : ""}`} key={t.id}><button className="tenant-select" onClick={() => setSelected(t.id)}><b>{t.name}</b><small>{t.slug}</small></button><span className={`tenant-state ${t.status}`}>{t.status}</span><button className="text-button" disabled={busy} onClick={() => void toggleTenant(t)}>{t.status === "active" ? "Suspend" : "Activate"}</button></div>) : <p className="empty">No companies created yet.</p>}</div></article></section>}
        {selected && (role === "super_admin" || ["owner", "admin"].includes(companyRole)) && <section className="panel branch-panel" id="branches"><div className="panel-heading"><div><h2>Branch management</h2><p>{tenants.find(t => t.id === selected)?.name || "Selected company"}</p></div><span className="module-icon c3">⌘</span></div><form className="branch-form" onSubmit={createBranch}><label>Branch name<input value={branchName} onChange={e => setBranchName(e.target.value)} required minLength={2} placeholder="Head Office"/></label><label>Branch code<input value={branchCode} onChange={e => setBranchCode(e.target.value.toUpperCase().replace(/[^A-Z0-9_-]/g, ""))} required pattern="[A-Z0-9_-]{2,20}" maxLength={20} placeholder="HO01"/></label><label>Address<input value={branchAddress} onChange={e => setBranchAddress(e.target.value)} placeholder="Branch address"/></label><button className="primary" disabled={busy}>Add branch</button></form><div className="branch-list">{branches.length ? branches.map(b => <div className="branch-row" key={b.id}><div><b>{b.name}</b><small>{b.address || "No address provided"}</small></div><span>{b.code}</span></div>) : <p className="empty">No branches added for this company.</p>}</div></section>}
        {selected && (role === "super_admin" || ["owner", "admin"].includes(companyRole)) && <section className="panel" id="audit-logs"><div className="panel-heading"><div><h2>Audit log</h2><p>Recent company-level security and administration activity.</p></div><span className="module-icon c2">◷</span></div>{auditLogs.length ? <div className="branch-list">{auditLogs.map(log => <div className="branch-row" key={log.id}><div><b>{log.action.replace(/\./g, " ")}</b><small>{log.actorEmail || "System"} · {log.entityType}{log.entityId ? ` · ${log.entityId}` : ""}</small></div><span>{new Date(log.createdAt).toLocaleString()}</span></div>)}</div> : <p className="empty">No audit events recorded yet. New branch, invitation and membership changes will appear here.</p>}</section>}
        {selected && user && (role === "super_admin" || ["owner","admin","manager"].includes(companyRole)) && <ModuleCatalog user={user} tenantId={selected} readOnly={companyRole === "manager"} />}\n        {selected && user && (role === "super_admin" || ["owner","admin"].includes(companyRole)) && <CodeGenerationSettings user={user} tenantId={selected} />}
        {selected && user && (role === "super_admin" || ["owner","admin","manager"].includes(companyRole)) && <EmployeeManagement user={user} tenantId={selected} />}
        {selected && user && (role === "super_admin" || ["owner","admin","manager"].includes(companyRole)) && <AttendanceManagement user={user} tenantId={selected} />}
        {selected && user && (role === "super_admin" || ["owner","admin","manager"].includes(companyRole)) && <PayrollManagement user={user} tenantId={selected} />}
        {selected && user && (role === "super_admin" || ["owner","admin","manager"].includes(companyRole)) && <FinanceManagement user={user} tenantId={selected} />}
        {selected && user && (role === "super_admin" || ["owner","admin","manager"].includes(companyRole)) && <GSTManagement user={user} tenantId={selected} />}
        {selected && user && (role === "super_admin" || ["owner","admin","manager"].includes(companyRole)) && <FinancialStatements user={user} tenantId={selected} />}
        {selected && user && (role === "super_admin" || ["owner","admin","manager"].includes(companyRole)) && <ReceivablesAgeing user={user} tenantId={selected} />}
        {selected && user && (role === "super_admin" || ["owner","admin","manager"].includes(companyRole)) && <FixedAssets user={user} tenantId={selected} />}
        {selected && user && (role === "super_admin" || ["owner","admin","manager"].includes(companyRole)) && <SalesPurchaseManagement user={user} tenantId={selected} />}
        {selected && user && (role === "super_admin" || ["owner","admin","manager"].includes(companyRole)) && <InventoryManagement user={user} tenantId={selected} />}
        {selected && user && (role === "super_admin" || ["owner","admin","manager"].includes(companyRole)) && <CRMManagement user={user} tenantId={selected} />}
        {selected && user && (role === "super_admin" || ["owner","admin","manager"].includes(companyRole)) && <ProcurementManagement user={user} tenantId={selected} />}
        <section id="user-management" className="user-management-anchor">{selected && user ? <UserManagement user={user} tenantId={selected} /> : <article className="panel"><div className="panel-heading"><div><h2>User management</h2><p>Select a company first to manage its users and access.</p></div><span className="module-icon c4">♙</span></div><div className="tenant-list">{tenants.length ? tenants.map(t => <div className="tenant-row" key={t.id}><button className="tenant-select" onClick={() => setSelected(t.id)}><b>{t.name}</b><small>{t.slug}</small></button><span className={`tenant-state ${t.status}`}>{t.status}</span></div>) : <p className="empty">Create a company before adding users.</p>}</div></article>}</section>
      </>}
      <footer>Universal ERP · {role === "super_admin" ? "Super Admin" : "Company Admin"} workspace · Firebase + Cloudflare D1</footer>
    </main></div>;
}