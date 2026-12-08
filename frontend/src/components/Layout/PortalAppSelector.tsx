import {useEffect,useRef,type KeyboardEvent} from "react";
import {createPortal} from "react-dom";
import {UsersRound,BookOpen,CalendarDays,Factory,FileText,Gauge,GraduationCap,Grid2X2,Settings,ShieldCheck,Warehouse,Wrench,X,type LucideIcon} from "lucide-react";
import {currentPortalApp,type PortalApp} from "../../app/portalApps";
import "./portal-app-selector.css";
const icons: Record<string,LucideIcon>={users:UsersRound,planning:CalendarDays,production:Factory,maintenance:Wrench,quality:ShieldCheck,documents:FileText,records:BookOpen,rostering:CalendarDays,training:GraduationCap,reliability:Gauge,stores:Warehouse,safety:ShieldCheck,workshops:Wrench,settings:Settings};

type Props={apps:PortalApp[];pathname:string;tenantName:string;onClose:()=>void;onSelect:(path:string)=>void};
export default function PortalAppSelector({apps,pathname,tenantName,onClose,onSelect}:Props){
 const dialog=useRef<HTMLDivElement>(null),current=currentPortalApp(apps,pathname);
 useEffect(()=>{const previous=document.activeElement as HTMLElement|null,overflow=document.body.style.overflow;document.body.style.overflow="hidden";(dialog.current?.querySelector<HTMLElement>('[aria-current="page"]')||dialog.current?.querySelector<HTMLElement>("button"))?.focus();return()=>{document.body.style.overflow=overflow;previous?.focus({preventScroll:true});};},[]);
 const keys=(event:KeyboardEvent<HTMLDivElement>)=>{if(event.key==="Escape"){event.preventDefault();event.stopPropagation();onClose();}if(event.key==="Tab"){const controls=Array.from(dialog.current?.querySelectorAll<HTMLElement>('button:not(:disabled)')||[]),first=controls[0],last=controls.at(-1);if(event.shiftKey&&document.activeElement===first){event.preventDefault();last?.focus();}else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first?.focus();}}};
 return createPortal(<div ref={dialog} role="dialog" aria-modal="true" aria-labelledby="portal-apps-title" className="portal-apps" onKeyDown={keys}><header className="portal-apps__header"><div><h1 id="portal-apps-title">Apps</h1><span>{tenantName}</span></div><button className="portal-apps__close" onClick={onClose} aria-label="Close app selector"><X size={20}/></button></header><main className="portal-apps__main"><div className="portal-apps__rail" aria-label="Available apps">{apps.map(app=>{const Icon=icons[app.icon]||Grid2X2;return <button key={app.id} className="portal-apps__tile" aria-current={current?.id===app.id?"page":undefined} onClick={()=>current?.id===app.id?onClose():onSelect(app.path)}><Icon size={25}/><span>{app.name}{current?.id===app.id&&<small>Current app</small>}</span></button>;})}</div>{!apps.length&&<p>No apps assigned.</p>}</main></div>,document.body);
}
