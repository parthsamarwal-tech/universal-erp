import { useEffect, useState, type FormEvent } from "react";
import type { User } from "firebase/auth";

type Member = { uid: string; email: string | null; role: string; status: string; createdAt: string };
type Invitation = { id: string; email: string; role: string; status: string; createdAt: string };
type Branch = { id: string; name: string; code: string };
type PermissionData = { modules: string[]; actions: string[]; permissions: Record<string, Record<string, string[]>> };
const roles = ["owner", "admin", "manager", "staff", "viewer"];
const API = (import.meta.env.VITE_API_BASE_URL || "").replace(/\/$/, "");

async function call<T>(user: User, path: string, init: RequestInit = {}): Promise<T> {
  if (!API) throw new Error("Set VITE_API_BASE_URL before using User Management.");
  const token = await user.getIdToken();
  const response = await fetch(API + path, { ...init, headers: {
    "content-type": "application/json", authorization: `Bearer ${token}`, ...(init.headers || {})
  }});
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
  return data as T;
}

export default function UserManagement({ user, tenantId }: { user: User; tenantId: string }) {
  const [members, setMembers] = useState<Member[]>([]);
  const [invitations, setInvitations] = useState<Invitation[]>([]);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState("staff");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [branches, setBranches] = useState<Branch[]>([]);
  const [memberBranchIds, setMemberBranchIds] = useState<Record<string, string[]>>({});
  const [permissionData, setPermissionData] = useState<PermissionData | null>(null);

  async function refresh() {
    const data = await call<{ users: Member[]; invitations: Invitation[] }>(user, `/api/admin/tenants/${tenantId}/users`);
    setMembers(Array.isArray(data.users)?data.users:[]); setInvitations(Array.isArray(data.invitations)?data.invitations:[]);
    setPermissionData(await call<PermissionData>(user, `/api/admin/tenants/${tenantId}/permissions`));
    const branchData = await call<{ branches: Branch[] }>(user, `/api/admin/tenants/${tenantId}/branches`);
    setBranches(Array.isArray(branchData.branches)?branchData.branches:[]);
    const assignments = await Promise.all(data.users.map(async member => {
      const result = await call<{ branchIds: string[] }>(user, `/api/admin/tenants/${tenantId}/users/${member.uid}/branches`);
      return [member.uid, result.branchIds] as const;
    }));
    setMemberBranchIds(Object.fromEntries(assignments));
  }
  useEffect(() => { void refresh().catch(e => setMessage(e.message)); }, [tenantId, user]);

  async function invite(event: FormEvent) {
    event.preventDefault(); setBusy(true); setMessage("");
    try {
      const result = await call<{ invited?: boolean; assigned?: boolean; delivery?: string; requiresSignIn?: boolean; matchingAccountCount?: number }>(user, `/api/admin/tenants/${tenantId}/users`, {
        method: "POST", body: JSON.stringify({ email, role })
      });
      await refresh(); setEmail("");
      setMessage(result.invited ? (result.requiresSignIn ? `Multiple Firebase accounts use this email. The invitation was sent; the intended user must sign in with this email through the invitation link so access is attached to the correct account. ${result.delivery === "sent" ? "Email sent successfully." : result.delivery === "failed" ? "Email delivery failed; check Gmail and use Resend email." : "Gmail delivery is not connected; use Resend email after connecting Gmail."}` : result.delivery === "sent" ? "Invitation saved and email sent successfully." : result.delivery === "failed" ? "Invitation saved, but email delivery failed. Use Resend email below after checking Gmail configuration." : "Invitation saved. Gmail sending is not ready yet; use Resend email after checking the Gmail connection.") : "Existing account assigned to company.");
    } catch (e) { setMessage(e instanceof Error ? e.message : "Could not add user"); }
    finally { setBusy(false); }
  }

  async function update(uid: string, patch: { role?: string; status?: string }) {
    setBusy(true); setMessage("");
    try {
      await call(user, `/api/admin/tenants/${tenantId}/users/${uid}`, { method: "PATCH", body: JSON.stringify(patch) });
      await refresh(); setMessage("User access updated.");
    } catch (e) { setMessage(e instanceof Error ? e.message : "Update failed"); }
    finally { setBusy(false); }
  }

  return <section className="panel user-panel">
    <div className="panel-heading"><div><h2>User management</h2><p>Assign company access and manage tenant roles.</p></div><span className="module-icon c4">♙</span></div>
    <form className="invite-form" onSubmit={invite}>
      <label>User email<input type="email" value={email} onChange={e => setEmail(e.target.value)} required placeholder="person@company.com"/></label>
      <label>Company role<select value={role} onChange={e => setRole(e.target.value)}>{roles.map(r => <option key={r} value={r}>{r[0].toUpperCase()+r.slice(1)}</option>)}</select></label>
      <button className="primary" disabled={busy}>Add / invite user</button>
    </form>
    {message && <div className="notice">{message}</div>}
    <h3 className="subheading">Role-based permissions</h3>
    <p className="empty">Set module-wise Read, Create, Update and Delete access. Owner and Admin retain full company administration access.</p>
    {permissionData && <div className="permission-matrix"><div className="permission-head"><b>MODULE</b><b>ROLE</b>{permissionData.actions.map(action => <b key={action}>{action.toUpperCase()}</b>)}</div>{["manager","staff","viewer"].flatMap(roleName => permissionData.modules.map(module => <div className="permission-row" key={roleName+"-"+module}><b>{module[0].toUpperCase()+module.slice(1)}</b><span>{roleName[0].toUpperCase()+roleName.slice(1)}</span>{permissionData.actions.map(action => <label key={action}><input type="checkbox" checked={permissionData.permissions[roleName]?.[module]?.includes(action) || false} disabled={busy} onChange={e => setPermissionData(current => current ? ({...current,permissions:{...current.permissions,[roleName]:{...current.permissions[roleName],[module]:e.target.checked ? [...(current.permissions[roleName]?.[module] || []),action] : (current.permissions[roleName]?.[module] || []).filter(value => value !== action)}}}) : current)}/></label>)}</div>))}<button className="primary" disabled={busy} onClick={async () => { setBusy(true); setMessage(""); try { await call(user, `/api/admin/tenants/${tenantId}/permissions`, { method: "PUT", body: JSON.stringify({ permissions: permissionData.permissions }) }); setMessage("Role permissions saved and enforced by the API."); } catch (e) { setMessage(e instanceof Error ? e.message : "Permission save failed"); } finally { setBusy(false); } }}>Save role permissions</button></div>}
    <h3 className="subheading">Company users</h3>
    {members.length ? <div className="user-table"><div className="user-table-head"><span>USER</span><span>ROLE</span><span>STATUS</span><span>ACTION</span></div>
      {members.map(m => <div className="user-table-row" key={m.uid}><div><b>{m.email || m.uid}</b><small>{m.uid}</small></div><select aria-label={`Role for ${m.email || m.uid}`} value={m.role} disabled={busy || m.role === "owner"} onChange={e => void update(m.uid,{role:e.target.value})}>{roles.map(r=><option key={r} value={r}>{r}</option>)}</select><span className={`member-status ${m.status}`}>{m.status}</span><button className="text-button" disabled={busy || m.role === "owner"} onClick={() => void update(m.uid,{status:m.status === "active" ? "disabled" : "active"})}>{m.status === "active" ? "Disable" : "Enable"}</button></div>)}
    </div> : <p className="empty">No company users yet.</p>}
    <h3 className="subheading">Branch access</h3>
    {branches.length ? members.map(member => <div className="invitation-row" key={`branch-${member.uid}`}><div><b>{member.email || member.uid}</b><small>Select one or more branches; no selection means no branch-specific access.</small></div><select aria-label={`Branches for ${member.email || member.uid}`} multiple size={Math.min(4, Math.max(2, branches.length))} value={memberBranchIds[member.uid] || []} disabled={busy} onChange={e => setMemberBranchIds(current => ({ ...current, [member.uid]: Array.from(e.target.selectedOptions, option => option.value) }))}>{branches.map(branch => <option key={branch.id} value={branch.id}>{branch.name} ({branch.code})</option>)}</select><button className="text-button" disabled={busy} onClick={async () => { setBusy(true); setMessage(""); try { await call(user, `/api/admin/tenants/${tenantId}/users/${member.uid}/branches`, { method: "PUT", body: JSON.stringify({ branchIds: memberBranchIds[member.uid] || [] }) }); setMessage(`Branch access saved for ${member.email || member.uid}.`); } catch (e) { setMessage(e instanceof Error ? e.message : "Branch assignment failed"); } finally { setBusy(false); } }}>Save branches</button></div>) : <p className="empty">Create branches before assigning branch access.</p>}
    <h3 className="subheading">Pending invitations</h3>
    {invitations.filter(i=>i.status==="pending").length ? invitations.filter(i=>i.status==="pending").map(i=><div className="invitation-row" key={i.id}><span>{i.email}</span><span>{i.role}</span><span className="member-status pending">pending</span><button className="text-button" disabled={busy} onClick={async () => { setBusy(true); setMessage(""); try { const result = await call<{ delivery: string }>(user, `/api/admin/tenants/${tenantId}/invitations/${i.id}/resend`, { method: "POST" }); setMessage(result.delivery === "sent" ? `Invitation email sent to ${i.email}.` : "Invitation is still pending. Gmail connection or provider configuration is incomplete."); } catch (e) { setMessage(e instanceof Error ? e.message : "Email resend failed"); } finally { setBusy(false); } }}>Resend email</button></div>) : <p className="empty">No pending invitations.</p>}
  </section>;
}