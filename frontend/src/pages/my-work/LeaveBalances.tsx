import LeavePolicySetup from "./LeavePolicySetup";

import {useSearchParams} from "react-router-dom";

import {useState,useRef} from "react";

import {useQuery,useMutation,useQueryClient} from "@tanstack/react-query";

import {listLeaveTypes,listLeaveBalances,findLeaveBalanceEmployees,createLeaveBalance,updateLeaveBalance} from "../../services/workforce";

import {getCachedUser} from "../../services/auth";

import {useWorkforcePermissions} from "../../hooks/useWorkforcePermissions";

import {errorMessage} from "../rostering/rosterUi";

import type {LeaveBalanceRead} from "../../types/workforce";

const hours=(m:number)=>Number((m/60).toFixed(2));

export default function LeaveBalances(){

 const [params,setParams]=useSearchParams();const setup=params.get("tab")==="setup";const formRef=useRef<HTMLDetailsElement>(null);

 const user=getCachedUser();const scope=[user?.amo_id,user?.id];const permissions=useWorkforcePermissions();const allowed=permissions.data?.permissions.includes("leave.manage_balances")||false;

 const [year,setYear]=useState(new Date().getFullYear());const [search,setSearch]=useState("");const [employee,setEmployee]=useState("");const [kind,setKind]=useState("");const [editing,setEditing]=useState<LeaveBalanceRead|null>(null);const [allocated,setAllocated]=useState(0);const [carried,setCarried]=useState(0);const [adjustment,setAdjustment]=useState(0);const [notice,setNotice]=useState("");const client=useQueryClient();

 const types=useQuery({queryKey:["balance-types",...scope],queryFn:()=>listLeaveTypes(),enabled:allowed});

 const people=useQuery({queryKey:["balance-employees",...scope,search],queryFn:()=>findLeaveBalanceEmployees(search),enabled:allowed});

 const balances=useQuery({queryKey:["managed-leave-balances",...scope,year],queryFn:()=>listLeaveBalances({leave_year:year}),enabled:allowed});

 const reset=()=>{setEditing(null);setEmployee("");setKind("");setAllocated(0);setCarried(0);setAdjustment(0);};

 const save=useMutation({mutationFn:()=>{const amounts={allocated_minutes:Math.round(allocated*60),carried_minutes:Math.round(carried*60),adjustment_minutes:Math.round(adjustment*60)};return editing?updateLeaveBalance(editing.id,amounts):createLeaveBalance({...amounts,user_id:employee,leave_type_id:kind,leave_year:year});},onSuccess:async()=>{setNotice("Leave balance saved and audited.");reset();await Promise.all([client.invalidateQueries({queryKey:["managed-leave-balances"]}),client.invalidateQueries({queryKey:["my-leave-balances"]}),client.invalidateQueries({queryKey:["workforce"]})]);}});

 if(permissions.isPending)return <p role="status">Checking balance management access...</p>;

 if(permissions.error)return <p role="alert">{errorMessage(permissions.error)}</p>;

 if(!allowed)return <p>You do not have permission to manage leave balances.</p>;

 const edit=(b:LeaveBalanceRead)=>{setEditing(b);setEmployee(b.user_id);setKind(b.leave_type_id);setAllocated(hours(b.allocated_minutes));setCarried(hours(b.carried_minutes));setAdjustment(hours(b.adjustment_minutes));setNotice("");if(formRef.current){formRef.current.open=true;formRef.current.scrollIntoView({behavior:"smooth",block:"start"});}};

 return <><p>Manage employee balances, leave types and yearly allocations.</p>

 <div className="staff-work__actions"><label>Leave year<input type="number" min="2000" max="2200" value={year} onChange={e=>{setYear(Number(e.target.value));reset();}}/></label><label>Find employee<input placeholder="Name or staff code" value={search} onChange={e=>setSearch(e.target.value)}/></label></div>

 <nav className="staff-work__actions" aria-label="Leave management"><button onClick={()=>setParams({})} aria-pressed={!setup}>Individual balances</button><button onClick={()=>setParams({tab:"setup"})} aria-pressed={setup}>Policy &amp; year setup</button></nav>

 {setup?<LeavePolicySetup year={year}/>:<>

 <details ref={formRef} className="staff-work__panel"><summary>{editing?`Edit balance - ${editing.user_full_name||"Employee"}`:"Allocate or adjust an individual balance"}</summary>{notice&&<p role="status">{notice}</p>}

 <form className="staff-work__form" onSubmit={e=>{e.preventDefault();save.mutate();}}><label>Employee<select required disabled={!!editing} value={employee} onChange={e=>setEmployee(e.target.value)}><option value="">Choose employee</option>{editing?<option value={editing.user_id}>{editing.user_full_name}</option>:people.data?.map(p=><option key={p.id} value={p.id}>{p.name} - {p.staff_code}</option>)}</select></label><label>Leave type<select required disabled={!!editing} value={kind} onChange={e=>{setKind(e.target.value);const policy=types.data?.find(t=>t.id===e.target.value)?.entitlement_policy_json;if(policy)setAllocated(policy.annual_days*policy.default_day_minutes/60);}}><option value="">Choose leave type</option>{types.data?.map(t=><option key={t.id} value={t.id}>{t.name}</option>)}</select></label>

 <label>Allocated hours<input type="number" required min="0" step="0.01" value={allocated} onChange={e=>setAllocated(Number(e.target.value))}/></label><label>Carried hours<input type="number" required step="0.01" value={carried} onChange={e=>setCarried(Number(e.target.value))}/></label><label>Adjustment hours<input type="number" required step="0.01" value={adjustment} onChange={e=>setAdjustment(Number(e.target.value))}/></label>

 {editing&&<p>Used: {hours(editing.used_minutes)} h - Pending: {hours(editing.pending_minutes)} h</p>}{save.error&&<p role="alert">{errorMessage(save.error)}</p>}<button className="staff-work__primary" disabled={save.isPending||!employee||!kind}>{save.isPending?"Saving...":"Save balance"}</button>{editing&&<button type="button" onClick={reset}>Cancel editing</button>}</form>{(people.error||types.error)&&<p role="alert">{errorMessage(people.error||types.error)}</p>}</details>

 <section className="staff-work__panel"><h2>Balances - {year}</h2>{balances.isPending?<p role="status">Loading balances...</p>:balances.error?<p role="alert">{errorMessage(balances.error)}</p>:<>{!balances.data?.length&&<p>No balances recorded. Use Allocate leave to create an entitlement.</p>}{balances.data?.filter(b=>!search.trim()||((b.user_full_name||"").toLowerCase().includes(search.toLowerCase())||people.data?.some(p=>p.id===b.user_id))).map(b=><article className="staff-work__row" key={b.id}><div><strong>{b.user_full_name} - {b.leave_type_name}</strong><p>{Number((b.available_minutes/(b.day_minutes||480)).toFixed(2))} days available · {hours(b.available_minutes)} h available - {hours(b.used_minutes)} h used - {hours(b.pending_minutes)} h pending</p><small>Allocated {hours(b.allocated_minutes)} h - Carried {hours(b.carried_minutes)} h - Adjusted {hours(b.adjustment_minutes)} h</small></div><button onClick={()=>edit(b)}>Edit balance</button></article>)}</>}</section></>}</>;

}

