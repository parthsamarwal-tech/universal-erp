export type CodeSetting = { id:string; tenant_id:string; entity_key:string; module_key:string; submodule_key:string|null; label:string; enabled:number; prefix:string; suffix:string; module_prefix:string; company_prefix:string; branch_prefix:string; include_year:"none"|"calendar"|"financial"; date_format:string; separator:string; padding:number; reset_frequency:"never"|"daily"|"monthly"|"yearly"|"financial_year"; custom_pattern:string|null; allow_manual_override:number };
export function codeDateParts(now:Date, frequency:string, includeYear:string, dateFormat:string) {
 const yyyy=String(now.getUTCFullYear()),mm=String(now.getUTCMonth()+1).padStart(2,"0"),dd=String(now.getUTCDate()).padStart(2,"0");
 const fyStart=now.getUTCMonth()>=3?now.getUTCFullYear():now.getUTCFullYear()-1,fy=String(fyStart)+"-"+String((fyStart+1)%100).padStart(2,"0");
 const scope=frequency==="daily"?yyyy+mm+dd:frequency==="monthly"?yyyy+mm:frequency==="yearly"?yyyy:frequency==="financial_year"?fy:"all";
 const year=includeYear==="financial"?fy:includeYear==="calendar"?yyyy:"";
 const date=dateFormat.replace(/YYYY/g,yyyy).replace(/YY/g,yyyy.slice(-2)).replace(/MM/g,mm).replace(/DD/g,dd);
 return {scope,year,date};
}
export function renderGeneratedCode(s:CodeSetting,n:number,t:{company:string;branch:string;year:string;date:string}) {
 const serial=String(n).padStart(s.padding,"0"),v:Record<string,string>={prefix:s.prefix,module:s.module_prefix,company:t.company,branch:t.branch,year:t.year,date:t.date,sequence:serial,suffix:s.suffix};
 if(s.custom_pattern)return s.custom_pattern.replace(/\{(prefix|module|company|branch|year|date|sequence|suffix)\}/g,(_m,k:string)=>v[k]??"");
 return [s.prefix,s.module_prefix,t.company,t.branch,t.year,t.date,serial,s.suffix].filter(Boolean).join(s.separator);
}

