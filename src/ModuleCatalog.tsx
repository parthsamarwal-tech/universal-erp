import { useEffect, useMemo, useState } from "react";
import type { User } from "firebase/auth";

type Module = { moduleKey:string; moduleName:string; category:string; description:string|null; screenCount:number; fieldCount:number };
type Screen = { screenKey:string; screenName:string; fieldCount:number };
type Field = { fieldKey:string; fieldLabel:string; dataType:string; required:number; optionsJson:string|null; validationJson:string|null; displayOrder:number };
type RecordRow = { id:string; recordCode:string|null; data:Record<string,unknown>; status:string; remarks:string|null; createdAt:string; updatedAt:string };
const API=(import.meta.env.VITE_API_BASE_URL||"").replace(/\/$/,"");

export default function ModuleCatalog({user,tenantId,readOnly=false}:{user:User;tenantId:string;readOnly?:boolean}) {
 const [modules,setModules]=useState<Module[]>([]),[screens,setScreens]=useState<Screen[]>([]),[fields,setFields]=useState<Field[]>([]),[records,setRecords]=useState<RecordRow[]>([]);
 const [moduleKey,setModuleKey]=useState(""),[screenKey,setScreenKey]=useState(""),[loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[error,setError]=useState(""),[notice,setNotice]=useState("");
 const [editingId,setEditingId]=useState<string|null>(null),[recordCode,setRecordCode]=useState(""),[remarks,setRemarks]=useState(""),[values,setValues]=useState<Record<string,unknown>>({});
 async function request<T>(path:string,init:RequestInit={}):Promise<T>{
  const token=await user.getIdToken();
  const response=await fetch(`${API}${path}`,{...init,headers:{authorization:`Bearer ${token}`,"content-type":"application/json",...(init.headers||{})}});
  const data=await response.json(); if(!response.ok)throw new Error(data.error||"Request failed"); return data as T;
 }
 const base=`/api/admin/tenants/${tenantId}`;
 async function loadRecords(m=moduleKey,s=screenKey){if(!m||!s)return;const result=await request<{records:RecordRow[]}>(`${base}/module-records?module=${encodeURIComponent(m)}&screen=${encodeURIComponent(s)}`);setRecords(result.records)}
 useEffect(()=>{let live=true;setLoading(true);request<{modules:Module[]}>(`${base}/module-catalog`).then(x=>{if(live)setModules(x.modules)}).catch(e=>{if(live)setError(e instanceof Error?e.message:"Unable to load catalogue")}).finally(()=>{if(live)setLoading(false)});return()=>{live=false}},[tenantId,user]);
 useEffect(()=>{if(!moduleKey){setScreens([]);setFields([]);setRecords([]);return}let live=true;setScreenKey("");setFields([]);setRecords([]);request<{screens:Screen[]}>(`${base}/module-catalog?module=${encodeURIComponent(moduleKey)}`).then(x=>{if(live)setScreens(x.screens)}).catch(e=>{if(live)setError(e instanceof Error?e.message:"Unable to load screens")});return()=>{live=false}},[moduleKey,tenantId,user]);
 useEffect(()=>{if(!moduleKey||!screenKey){setFields([]);setRecords([]);return}let live=true;setEditingId(null);request<{fields:Field[]}>(`${base}/module-catalog?module=${encodeURIComponent(moduleKey)}&screen=${encodeURIComponent(screenKey)}`).then(x=>{if(live)setFields(x.fields)}).catch(e=>{if(live)setError(e instanceof Error?e.message:"Unable to load fields")});loadRecords(moduleKey,screenKey).catch(e=>{if(live)setError(e instanceof Error?e.message:"Unable to load records")});return()=>{live=false}},[moduleKey,screenKey,tenantId,user]);
 const resetForm=()=>{setEditingId(null);setRecordCode("");setRemarks("");setValues({})};
 const startEdit=(record:RecordRow)=>{setEditingId(record.id);setRecordCode(record.recordCode||"");setRemarks(record.remarks||"");setValues(record.data||{});setNotice("");setError("")};
 const setField=(key:string,value:unknown)=>setValues(current=>({...current,[key]:value}));
 const fieldInput=(field:Field)=>{
  const value=values[field.fieldKey];
  const common={id:field.fieldKey,name:field.fieldKey,required:field.required===1};
  if(field.dataType==="boolean")return <input {...common} type="checkbox" checked={Boolean(value)} onChange={e=>setField(field.fieldKey,e.target.checked)} />;
  if(field.dataType==="textarea")return <textarea {...common} value={String(value??"")} onChange={e=>setField(field.fieldKey,e.target.value)} rows={3}/>;
  const type=field.dataType==="number"||field.dataType==="decimal"?"number":field.dataType==="date"?"date":field.dataType==="datetime"?"datetime-local":field.dataType==="email"?"email":field.dataType==="tel"?"tel":field.dataType==="url"?"url":"text";
  return <input {...common} type={type} step={field.dataType==="decimal"?"any":undefined} value={String(value??"")} onChange={e=>setField(field.fieldKey,type==="number"?e.target.value===""?"":Number(e.target.value):e.target.value)} />;
 };
 async function saveRecord(e:React.FormEvent){e.preventDefault();setBusy(true);setError("");setNotice("");try{if(editingId){await request(`${base}/module-records/${editingId}`,{method:"PUT",body:JSON.stringify({data:values,remarks})});await loadRecords();resetForm();setNotice("Record updated successfully. Its permanent code was preserved.");}else{const created=await request<{recordCode:string}>(`${base}/module-records`,{method:"POST",body:JSON.stringify({data:values,moduleKey,screenKey,remarks})});await loadRecords();resetForm();setNotice(`Record created. Generated code: ${created.recordCode}`);}}catch(err){setError(err instanceof Error?err.message:"Unable to save record")}finally{setBusy(false)}}
 async function deleteRecord(id:string){if(!window.confirm("Delete this record?"))return;setBusy(true);setError("");try{await request(`${base}/module-records/${id}`,{method:"DELETE"});await loadRecords();if(editingId===id)resetForm();setNotice("Record deleted.");}catch(err){setError(err instanceof Error?err.message:"Unable to delete record")}finally{setBusy(false)}}
 const selectedScreen=useMemo(()=>screens.find(s=>s.screenKey===screenKey),[screens,screenKey]);
 return <section className="panel" id="module-catalog"><div className="panel-heading"><div><h2>ERP Module & Record Catalogue</h2><p>Browse configured modules and manage records using workbook-defined fields.</p></div><span className="module-icon c4">▤</span></div>
 {error&&<div className="notice" role="alert">{error}</div>}{notice&&<div className="notice" role="status">{notice}</div>}
 {loading?<p className="empty">Loading catalogue…</p>:<><div className="stats"><article><span>Modules</span><strong>{modules.length}</strong><small>Active module definitions</small></article><article><span>Screens</span><strong>{modules.reduce((n,m)=>n+Number(m.screenCount||0),0)}</strong><small>Across all modules</small></article><article><span>Fields</span><strong>{modules.reduce((n,m)=>n+Number(m.fieldCount||0),0).toLocaleString()}</strong><small>Configured field definitions</small></article></div>
 <div className="branch-form"><label>Module<select value={moduleKey} onChange={e=>{setModuleKey(e.target.value);resetForm()}}><option value="">Select module</option>{modules.map(m=><option key={m.moduleKey} value={m.moduleKey}>{m.category} · {m.moduleName}</option>)}</select></label><label>Screen<select value={screenKey} onChange={e=>{setScreenKey(e.target.value);resetForm()}} disabled={!moduleKey}><option value="">Select screen</option>{screens.map(s=><option key={s.screenKey} value={s.screenKey}>{s.screenName} ({s.fieldCount})</option>)}</select></label></div>
 {selectedScreen&&<><div className="panel-heading"><div><h3>{selectedScreen.screenName}</h3><p>{fields.length} configured fields · {records.length} records</p></div>{!readOnly&&<button type="button" className="primary-button" onClick={()=>{resetForm();setNotice("")}}>+ New record</button>}</div>
 {!readOnly&&<form className="branch-form" onSubmit={saveRecord}><h3>{editingId?"Edit record":"Create record"}</h3><label>Record code<input value={editingId?recordCode:"Generated automatically on save"} readOnly aria-readonly="true" placeholder="Generated automatically on save"/><small>Server-generated permanent code. Existing code remains unchanged when editing.</small></label><label>Remarks<input value={remarks} onChange={e=>setRemarks(e.target.value)} placeholder="Optional remarks"/></label>
 <div className="branch-form">{fields.map(field=><label key={field.fieldKey}>{field.fieldLabel}{field.required===1?" *":""}{fieldInput(field)}<small>{field.dataType}</small></label>)}</div>
 <div className="form-actions"><button type="submit" className="primary-button" disabled={busy}>{busy?"Saving…":editingId?"Update record":"Save record"}</button>{editingId&&<button type="button" onClick={resetForm} disabled={busy}>Cancel edit</button>}</div></form>}
 <div className="branch-list"><h3>Saved records</h3>{records.length===0?<p className="empty">No records created for this screen yet.</p>:records.map(record=><div className="branch-row" key={record.id}><div><b>{record.recordCode||record.id.slice(0,8)}</b><small>{Object.entries(record.data||{}).slice(0,3).map(([k,v])=>`${k}: ${String(v??"")}`).join(" · ")}</small><small>{new Date(record.updatedAt).toLocaleString()} · {record.status}</small></div>{!readOnly&&<div className="form-actions"><button type="button" onClick={()=>startEdit(record)} disabled={busy}>Edit</button><button type="button" onClick={()=>deleteRecord(record.id)} disabled={busy}>Delete</button></div>}</div>)}</div></>}
 </>}</section>;
}
