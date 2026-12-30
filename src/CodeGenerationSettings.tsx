import { useEffect, useState } from "react";
import type { User } from "firebase/auth";

type Setting = { entity_key:string; module_key:string; label:string; enabled:number; prefix:string; suffix:string; module_prefix:string; company_prefix:string; branch_prefix:string; include_year:string; date_format:string; separator:string; padding:number; reset_frequency:string; custom_pattern:string|null; allow_manual_override:number };
const API=(import.meta.env.VITE_API_BASE_URL||"").replace(/\/$/,"");
const groups: Array<[string,string,string]> = [
 ["Business & Organization","business","company,branch,department,division,business_unit,financial_year,accounting_period"],
 ["Masters","masters","category,subcategory,group,type,brand,model,unit,tax,currency,country,state,city,payment_terms,credit_terms,location"],
 ["CRM & Sales","crm_sales","customer,lead,contact,enquiry,quotation,sales_order,proforma_invoice,sales_invoice,delivery_challan,sales_return,credit_note,customer_receipt"],
 ["Purchase & Procurement","procurement","supplier,vendor,rfq,purchase_enquiry,purchase_order,grn,purchase_invoice,debit_note,purchase_return,purchase_payment"],
 ["Inventory & Warehouse","inventory","product,item,sku,barcode,qr_code,batch,lot,serial,warehouse,rack,bin,stock_transfer,material_issue,material_receipt"],
 ["Manufacturing","manufacturing","bom,production_order,job_card,work_order,machine,process,job_work,material_consumption,finished_goods"],
 ["Finance & Accounting","finance","ledger,account,voucher,journal,receipt,payment,contra,expense,cost_centre,bank_transaction"],
 ["HR & Payroll","hr","employee,candidate,designation,attendance,leave_application,payroll,salary_slip,loan,reimbursement"],
 ["Logistics","logistics","transporter,vehicle,driver,shipment,dispatch,lr,tracking,gate_pass"],
 ["Projects & Services","projects_services","project,task,work_package,service,ticket,complaint,amc,work_request"],
 ["Quality & Compliance","quality","inspection,qc_report,ncr,capa,audit,certificate"],
 ["Administration","administration","user,role,permission,approval,notification,integration,api_reference"]
];
const pretty=(s:string)=>s.split("_").map(x=>x[0].toUpperCase()+x.slice(1)).join(" ");
const initial=():Setting[]=>groups.flatMap(([,mod,keys])=>keys.split(",").map(k=>({entity_key:k,module_key:mod,label:pretty(k),enabled:1,prefix:k.toUpperCase().replace(/_/g,"").slice(0,4),suffix:"",module_prefix:"",company_prefix:"",branch_prefix:"",include_year:["sales_invoice","purchase_order","production_order","voucher"].includes(k)?"calendar":"none",date_format:"",separator:"-",padding:6,reset_frequency:["sales_invoice","purchase_order","production_order","voucher","payroll"].includes(k)?"yearly":"never",custom_pattern:null,allow_manual_override:0})));
export default function CodeGenerationSettings({user,tenantId}:{user:User;tenantId:string}) {
 const [settings,setSettings]=useState<Setting[]>(initial); const [busy,setBusy]=useState(false); const [notice,setNotice]=useState(""); const [filter,setFilter]=useState("");
 useEffect(()=>{let active=true; (async()=>{try{const token=await user.getIdToken();const r=await fetch(`${API}/api/admin/tenants/${tenantId}/code-generation/settings`,{headers:{authorization:`Bearer ${token}`}});const d=await r.json();if(!r.ok)throw new Error(d.error||"Unable to load settings");if(active&&Array.isArray(d.settings)){const defaults=initial();const saved=new Map(d.settings.map((x:Setting)=>[x.entity_key,x]));const known=new Set(defaults.map(x=>x.entity_key));const merged=defaults.map(x=>({...x,...(saved.get(x.entity_key)||{})}));for(const x of d.settings as Setting[]){if(!known.has(x.entity_key))merged.push(x);}setSettings(merged);}}catch(e){if(active)setNotice(e instanceof Error?e.message:"Unable to load code settings");}})();return()=>{active=false;};},[user,tenantId]);
 const update=(key:string,patch:Partial<Setting>)=>setSettings(old=>old.map(x=>x.entity_key===key?{...x,...patch}:x));
 async function save(){setBusy(true);setNotice("");try{const token=await user.getIdToken();const r=await fetch(`${API}/api/admin/tenants/${tenantId}/code-generation/settings`,{method:"PUT",headers:{authorization:`Bearer ${token}`,"content-type":"application/json"},body:JSON.stringify({settings})});const d=await r.json();if(!r.ok)throw new Error(d.error||"Save failed");setNotice(`Saved ${d.count} code configurations.`);}catch(e){setNotice(e instanceof Error?e.message:"Unable to save settings");}finally{setBusy(false);}}
 const visible=settings.filter(x=>(x.label+" "+x.module_key).toLowerCase().includes(filter.toLowerCase()));
 return <section className="panel" id="code-generation-settings"><div className="panel-heading"><div><h2>Universal Code Generation</h2><p>Configure automatic codes for masters, documents and future module entities.</p></div><span className="module-icon c4">#</span></div>
 <div style={{display:"flex",gap:12,flexWrap:"wrap",alignItems:"center",marginBottom:16}}><input aria-label="Search code entities" placeholder="Search entity or module…" value={filter} onChange={e=>setFilter(e.target.value)} style={{minWidth:240,flex:1}}/><button className="primary" onClick={()=>void save()} disabled={busy}>{busy?"Saving…":"Save code settings"}</button></div>
 {notice&&<div className="notice" role="status">{notice}</div>}
 <div style={{overflowX:"auto"}}><table style={{width:"100%",borderCollapse:"collapse",minWidth:920}}><thead><tr>{["Entity","Enabled","Prefix","Suffix","Year","Padding","Reset","Custom pattern"].map(h=><th key={h} style={{textAlign:"left",padding:10,borderBottom:"1px solid #e5e7eb"}}>{h}</th>)}</tr></thead><tbody>{visible.map(s=><tr key={s.entity_key}><td style={{padding:10,borderBottom:"1px solid #eef0f4"}}><b>{s.label}</b><small style={{display:"block",opacity:.65}}>{s.module_key} · {s.entity_key}</small></td>
 <td><input type="checkbox" checked={s.enabled===1} onChange={e=>update(s.entity_key,{enabled:e.target.checked?1:0})}/></td>
 <td><input aria-label={s.label+" prefix"} value={s.prefix} maxLength={24} onChange={e=>update(s.entity_key,{prefix:e.target.value})} style={{width:86}}/></td>
 <td><input aria-label={s.label+" suffix"} value={s.suffix} maxLength={24} onChange={e=>update(s.entity_key,{suffix:e.target.value})} style={{width:86}}/></td>
 <td><select value={s.include_year} onChange={e=>update(s.entity_key,{include_year:e.target.value})}><option value="none">None</option><option value="calendar">Calendar</option><option value="financial">Financial</option></select></td>
 <td><input type="number" min={1} max={18} value={s.padding} onChange={e=>update(s.entity_key,{padding:Number(e.target.value)})} style={{width:60}}/></td>
 <td><select value={s.reset_frequency} onChange={e=>update(s.entity_key,{reset_frequency:e.target.value})}><option value="never">Never</option><option value="daily">Daily</option><option value="monthly">Monthly</option><option value="yearly">Yearly</option><option value="financial_year">Financial year</option></select></td>
 <td><input aria-label={s.label+" custom pattern"} placeholder="{prefix}-{sequence}" value={s.custom_pattern||""} onChange={e=>update(s.entity_key,{custom_pattern:e.target.value||null})} style={{width:180}}/></td></tr>)}</tbody></table></div>
 <p style={{fontSize:12,opacity:.7}}>Custom tokens: {"{prefix} {module} {company} {branch} {year} {date} {sequence} {suffix}"}. Sequence allocation is server-side; unused reservations are not recycled.</p></section>;
}
