import { useEffect, useState, type FormEvent } from "react";
import type { User } from "firebase/auth";

type Employee = { id: string; employeeCode: string; fullName: string; email: string | null; phone: string | null; department: string | null; designation: string | null; branchId: string | null; branchName: string | null; joiningDate: string | null; status: string };
type Branch = { id: string; name: string; code: string };
const API = (import.meta.env.VITE_API_BASE_URL || "").replace(/\/$/, "");
async function call<T>(user: User, path: string, init: RequestInit = {}): Promise<T> {
  const token = await user.getIdToken();
  const response = await fetch(API + path, { ...init, headers: { "content-type": "application/json", authorization: `Bearer ${token}`, ...(init.headers || {}) } });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
  return data as T;
}
export default function EmployeeManagement({ user, tenantId }: { user: User; tenantId: string }) {
  const [employees,setEmployees]=useState<Employee[]>([]);
  const [branches,setBranches]=useState<Branch[]>([]);
  const [code,setCode]=useState(""); const [name,setName]=useState(""); const [email,setEmail]=useState(""); const [phone,setPhone]=useState("");
  const [department,setDepartment]=useState(""); const [designation,setDesignation]=useState(""); const [branchId,setBranchId]=useState(""); const [joiningDate,setJoiningDate]=useState("");
  const [busy,setBusy]=useState(false); const [message,setMessage]=useState("");
  async function refresh(){const data=await call<{employees:Employee[];branches:Branch[]}>(user,`/api/admin/tenants/${tenantId}/employees`);setEmployees(data.employees);setBranches(data.branches);}
  useEffect(()=>{void refresh().catch(e=>setMessage(e.message));},[tenantId,user]);
  async function submit(e:FormEvent){e.preventDefault();setBusy(true);setMessage("");try{await call(user,`/api/admin/tenants/${tenantId}/employees`,{method:"POST",body:JSON.stringify({employeeCode:code,fullName:name,email,phone,department,designation,branchId:branchId||undefined,joiningDate:joiningDate||undefined})});setCode("");setName("");setEmail("");setPhone("");setDepartment("");setDesignation("");setBranchId("");setJoiningDate("");await refresh();setMessage("Employee added successfully.");}catch(e){setMessage(e instanceof Error?e.message:"Unable to add employee");}finally{setBusy(false);}}
  async function deactivate(employee:Employee){if(!window.confirm(`Deactivate ${employee.fullName}?`))return;setBusy(true);try{await call(user,`/api/admin/tenants/${tenantId}/employees/${employee.id}`,{method:"DELETE"});await refresh();setMessage("Employee deactivated. Historical record retained.");}catch(e){setMessage(e instanceof Error?e.message:"Unable to deactivate employee");}finally{setBusy(false);}}
  return <section className="panel" id="hr-employees"><div className="panel-heading"><div><h2>HR · Employee master</h2><p>Maintain employee records for this company and assign their home branch.</p></div><span className="module-icon c4">♙</span></div>
    <form className="branch-form" onSubmit={submit}>
      <label>Employee code<input value={code} onChange={e=>setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9_-]/g,""))} required minLength={2} maxLength={24} placeholder="EMP001"/></label>
      <label>Full name<input value={name} onChange={e=>setName(e.target.value)} required minLength={2} maxLength={120} placeholder="Employee name"/></label>
      <label>Email<input type="email" value={email} onChange={e=>setEmail(e.target.value)} placeholder="employee@company.com"/></label>
      <label>Phone<input value={phone} onChange={e=>setPhone(e.target.value)} placeholder="Mobile number"/></label>
      <label>Department<input value={department} onChange={e=>setDepartment(e.target.value)} placeholder="e.g. Operations"/></label>
      <label>Designation<input value={designation} onChange={e=>setDesignation(e.target.value)} placeholder="e.g. Manager"/></label>
      <label>Home branch<select value={branchId} onChange={e=>setBranchId(e.target.value)}><option value="">Not assigned</option>{branches.map(b=><option key={b.id} value={b.id}>{b.name} ({b.code})</option>)}</select></label>
      <label>Joining date<input type="date" value={joiningDate} onChange={e=>setJoiningDate(e.target.value)}/></label>
      <button className="primary" disabled={busy}>{busy?"Saving…":"Add employee"}</button>
    </form>
    {message&&<div className="notice">{message}</div>}
    <h3 className="subheading">Employee directory · {employees.length}</h3>
    {employees.length?<div className="user-table"><div className="user-table-head"><span>EMPLOYEE</span><span>DEPARTMENT / ROLE</span><span>BRANCH</span><span>STATUS</span></div>{employees.map(e=><div className="user-table-row" key={e.id}><div><b>{e.fullName}</b><small>{e.employeeCode} · {e.email||e.phone||"No contact"}</small></div><div><b>{e.department||"—"}</b><small>{e.designation||"—"}</small></div><span>{e.branchName||"Unassigned"}</span><button className="text-button" disabled={busy||e.status==="inactive"} onClick={()=>void deactivate(e)}>{e.status==="active"?"Deactivate":"Inactive"}</button></div>)}</div>:<p className="empty">No employees added yet.</p>}
  </section>;
}
