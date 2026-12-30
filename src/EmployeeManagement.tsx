import { useEffect, useState, type FormEvent } from "react";
import type { User } from "firebase/auth";

type Employee = { id: string; employeeCode: string; fullName: string; email: string | null; phone: string | null; department: string | null; designation: string | null; branchId: string | null; branchName: string | null; joiningDate: string | null; status: string };
type Branch = { id: string; name: string; code: string };
type Department = { id:string; name:string; code:string; status:string };
type Designation = { id:string; name:string; code:string; departmentId:string|null; departmentName:string|null; status:string };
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
  const [departments,setDepartments]=useState<Department[]>([]); const [designations,setDesignations]=useState<Designation[]>([]);
  const [departmentName,setDepartmentName]=useState(""); const [departmentCode,setDepartmentCode]=useState(""); const [designationName,setDesignationName]=useState(""); const [designationCode,setDesignationCode]=useState(""); const [designationDepartment,setDesignationDepartment]=useState("");
  const [code,setCode]=useState(""); const [name,setName]=useState(""); const [email,setEmail]=useState(""); const [phone,setPhone]=useState("");
  const [department,setDepartment]=useState(""); const [designation,setDesignation]=useState(""); const [branchId,setBranchId]=useState(""); const [joiningDate,setJoiningDate]=useState("");
  const [busy,setBusy]=useState(false); const [message,setMessage]=useState("");
  async function refresh(){const [data,ds,gs]=await Promise.all([call<{employees:Employee[];branches:Branch[]}>(user,`/api/admin/tenants/${tenantId}/employees`),call<{departments:Department[]}>(user,`/api/admin/tenants/${tenantId}/departments`),call<{designations:Designation[]}>(user,`/api/admin/tenants/${tenantId}/designations`)]);setEmployees(data.employees);setBranches(data.branches);setDepartments(ds.departments);setDesignations(gs.designations);}
  useEffect(()=>{void refresh().catch(e=>setMessage(e.message));},[tenantId,user]);
  async function addDepartment(e:FormEvent){e.preventDefault();setBusy(true);try{await call(user,`/api/admin/tenants/${tenantId}/departments`,{method:"POST",body:JSON.stringify({name:departmentName,code:departmentCode})});setDepartmentName("");setDepartmentCode("");await refresh();setMessage("Department created.");}catch(e){setMessage(e instanceof Error?e.message:"Department creation failed");}finally{setBusy(false);}}
  async function addDesignation(e:FormEvent){e.preventDefault();setBusy(true);try{await call(user,`/api/admin/tenants/${tenantId}/designations`,{method:"POST",body:JSON.stringify({name:designationName,code:designationCode,departmentId:designationDepartment||undefined})});setDesignationName("");setDesignationCode("");setDesignationDepartment("");await refresh();setMessage("Designation created.");}catch(e){setMessage(e instanceof Error?e.message:"Designation creation failed");}finally{setBusy(false);}}
  async function submit(e:FormEvent){e.preventDefault();setBusy(true);setMessage("");try{await call(user,`/api/admin/tenants/${tenantId}/employees`,{method:"POST",body:JSON.stringify({employeeCode:code,fullName:name,email,phone,department,designation,branchId:branchId||undefined,joiningDate:joiningDate||undefined})});setCode("");setName("");setEmail("");setPhone("");setDepartment("");setDesignation("");setBranchId("");setJoiningDate("");await refresh();setMessage("Employee added successfully.");}catch(e){setMessage(e instanceof Error?e.message:"Unable to add employee");}finally{setBusy(false);}}
  async function deactivate(employee:Employee){if(!window.confirm(`Deactivate ${employee.fullName}?`))return;setBusy(true);try{await call(user,`/api/admin/tenants/${tenantId}/employees/${employee.id}`,{method:"DELETE"});await refresh();setMessage("Employee deactivated. Historical record retained.");}catch(e){setMessage(e instanceof Error?e.message:"Unable to deactivate employee");}finally{setBusy(false);}}
  return <section className="panel" id="hr-employees"><div className="panel-heading"><div><h2>HR · Employee master</h2><p>Maintain employee records for this company and assign their home branch.</p></div><span className="module-icon c4">♙</span></div>
    <div className="admin-grid">
      <article className="panel"><h3>Department Master</h3><form className="stack-form" onSubmit={addDepartment}><label>Department name<input value={departmentName} onChange={e=>setDepartmentName(e.target.value)} required minLength={2}/></label><label>Department code<input value={departmentCode} onChange={e=>setDepartmentCode(e.target.value.toUpperCase().replace(/[^A-Z0-9_-]/g,""))} required minLength={2} maxLength={16}/></label><button className="primary" disabled={busy}>Add department</button></form><div className="branch-list">{departments.map(d=><div className="branch-row" key={d.id}><b>{d.name}</b><span>{d.code}</span></div>)}</div></article>
      <article className="panel"><h3>Designation Master</h3><form className="stack-form" onSubmit={addDesignation}><label>Designation name<input value={designationName} onChange={e=>setDesignationName(e.target.value)} required minLength={2}/></label><label>Designation code<input value={designationCode} onChange={e=>setDesignationCode(e.target.value.toUpperCase().replace(/[^A-Z0-9_-]/g,""))} required minLength={2} maxLength={16}/></label><label>Department<select value={designationDepartment} onChange={e=>setDesignationDepartment(e.target.value)}><option value="">Any department</option>{departments.filter(d=>d.status==="active").map(d=><option key={d.id} value={d.id}>{d.name}</option>)}</select></label><button className="primary" disabled={busy||!departments.length}>Add designation</button></form><div className="branch-list">{designations.map(d=><div className="branch-row" key={d.id}><b>{d.name}</b><span>{d.departmentName||"Any department"}</span></div>)}</div></article>
    </div>
    <form className="branch-form" onSubmit={submit}>
      <label>Employee code<input value={code} onChange={e=>setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9_-]/g,""))} required minLength={2} maxLength={24} placeholder="EMP001"/></label>
      <label>Full name<input value={name} onChange={e=>setName(e.target.value)} required minLength={2} maxLength={120} placeholder="Employee name"/></label>
      <label>Email<input type="email" value={email} onChange={e=>setEmail(e.target.value)} placeholder="employee@company.com"/></label>
      <label>Phone<input value={phone} onChange={e=>setPhone(e.target.value)} placeholder="Mobile number"/></label>
      <label>Department<select value={department} onChange={e=>setDepartment(e.target.value)}><option value="">Select department</option>{departments.filter(d=>d.status==="active").map(d=><option key={d.id} value={d.name}>{d.name}</option>)}</select></label>
      <label>Designation<select value={designation} onChange={e=>setDesignation(e.target.value)}><option value="">Select designation</option>{designations.filter(d=>d.status==="active"&&(!d.departmentName||d.departmentName===department)).map(d=><option key={d.id} value={d.name}>{d.name}</option>)}</select></label>
      <label>Home branch<select value={branchId} onChange={e=>setBranchId(e.target.value)}><option value="">Not assigned</option>{branches.map(b=><option key={b.id} value={b.id}>{b.name} ({b.code})</option>)}</select></label>
      <label>Joining date<input type="date" value={joiningDate} onChange={e=>setJoiningDate(e.target.value)}/></label>
      <button className="primary" disabled={busy}>{busy?"Saving…":"Add employee"}</button>
    </form>
    {message&&<div className="notice">{message}</div>}
    <h3 className="subheading">Employee directory · {employees.length}</h3>
    {employees.length?<div className="user-table"><div className="user-table-head"><span>EMPLOYEE</span><span>DEPARTMENT / ROLE</span><span>BRANCH</span><span>STATUS</span></div>{employees.map(e=><div className="user-table-row" key={e.id}><div><b>{e.fullName}</b><small>{e.employeeCode} · {e.email||e.phone||"No contact"}</small></div><div><b>{e.department||"—"}</b><small>{e.designation||"—"}</small></div><span>{e.branchName||"Unassigned"}</span><button className="text-button" disabled={busy||e.status==="inactive"} onClick={()=>void deactivate(e)}>{e.status==="active"?"Deactivate":"Inactive"}</button></div>)}</div>:<p className="empty">No employees added yet.</p>}
  </section>;
}
