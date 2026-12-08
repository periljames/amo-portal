import { estimateLeave } from "../../services/dutyOperations";
import { leaveDays } from "./leaveDisplay";
import { useState } from "react";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { getCachedUser } from "../../services/auth";

import { listLeaveTypes,listLeaveBalances,listLeaveRequests,createLeaveRequest,cancelLeaveRequest,submitLeaveRequest,initializeLeaveBalances } from "../../services/workforce";

import { errorMessage } from "../rostering/rosterUi";

const today=()=>{const d=new Date();d.setMinutes(d.getMinutes()-d.getTimezoneOffset());return d.toISOString().slice(0,10);};

export default function MyLeave(){

 const user=getCachedUser();const client=useQueryClient();const scope=[user?.amo_id,user?.id];

 const types=useQuery({queryKey:["my-leave-types",...scope],queryFn:()=>listLeaveTypes()});

 const balances=useQuery({queryKey:["my-leave-balances",...scope],queryFn:async()=>{await initializeLeaveBalances({user_id:user!.id,leave_year:new Date().getFullYear(),preview:false});return listLeaveBalances({user_id:user?.id});}});

 const [page,setPage]=useState(1);

 const requests=useQuery({queryKey:["my-leave-requests",...scope,page],queryFn:()=>listLeaveRequests({user_id:user?.id,page,page_size:10})});

 const [type,setType]=useState("");const [from,setFrom]=useState(today);const [to,setTo]=useState(today);const [reason,setReason]=useState("");const [evidence,setEvidence]=useState("");const [notice,setNotice]=useState("");

 const eligible=(types.data||[]).filter(t=>t.is_active&&t.eligible);const selected=eligible.find(t=>t.id===type);

 const estimate=useQuery({queryKey:["leave-estimate",...scope,type,from,to],queryFn:()=>{const end=new Date(`${to}T00:00:00`);end.setDate(end.getDate()+1);return estimateLeave({leave_type_id:type,starts_at:new Date(`${from}T00:00:00`).toISOString(),ends_at:end.toISOString()});},enabled:Boolean(selected&&from&&to&&to>=from),retry:false});
 const refresh=async()=>{await Promise.all([client.invalidateQueries({queryKey:["my-leave-requests"]}),client.invalidateQueries({queryKey:["my-leave-balances"]}),client.invalidateQueries({queryKey:["workforce"]}),client.invalidateQueries({queryKey:["rostering","planner"]})]);};

 const submit=useMutation({mutationFn:()=>{if(!selected||!from||!to||to<from)throw new Error("Choose a leave type and a valid date range.");const end=new Date(`${to}T00:00:00`);end.setDate(end.getDate()+1);return createLeaveRequest({leave_type_id:type,starts_at:new Date(`${from}T00:00:00`).toISOString(),ends_at:end.toISOString(),reason:reason.trim()||null,attachment_reference:evidence.trim()||null,submit_immediately:true});},onSuccess:async()=>{setNotice("Leave request submitted. Track its review status below.");setReason("");setEvidence("");setPage(1);await refresh();}});

 const action=useMutation({mutationFn:({id,kind}:{id:string;kind:"submit"|"cancel"})=>kind==="submit"?submitLeaveRequest(id):cancelLeaveRequest(id,"Cancelled by employee"),onSuccess:refresh});

 return <><section className="staff-work__panel"><h2>Request leave</h2><p>Choose your dates and submit directly to the approval workflow. The end date includes your last day away. Leave is charged against scheduled working time. Submit separate requests for dates in different leave years.</p>

 {notice&&<p role="status" className="staff-work__success">{notice}</p>}{types.isPending&&<p role="status">Loading your leave options…</p>}

 {types.error?<p role="alert">{errorMessage(types.error)} <button onClick={()=>void types.refetch()}>Retry leave options</button></p>:null}

 {types.isSuccess&&!eligible.length&&<p>No eligible leave types are configured for your account. Contact your HR team.</p>}

 <form className="staff-work__form" onSubmit={e=>{e.preventDefault();submit.mutate();}}>

 <label>Leave type<select required value={type} onChange={e=>setType(e.target.value)}><option value="">Choose leave type</option>{eligible.map(t=><option key={t.id} value={t.id}>{t.name}</option>)}</select></label>

 <label>First day away<input required type="date" value={from} onChange={e=>{setFrom(e.target.value);if(to<e.target.value)setTo(e.target.value);}}/></label>

 <label>Last day away<input required type="date" min={from} value={to} onChange={e=>setTo(e.target.value)}/></label>

 {selected&&<div className="staff-work__wide">{estimate.isPending?<p role="status">Checking published duty and working time...</p>:estimate.error?<p role="alert">{errorMessage(estimate.error)}</p>:estimate.data?<p>{leaveDays(estimate.data)} of leave will be reserved ({(estimate.data.scheduled_minutes??estimate.data.requested_minutes)/60} scheduled hours). Rostered off days are excluded.</p>:null}</div>}
 <label className="staff-work__wide">Reason<textarea value={reason} onChange={e=>setReason(e.target.value)} maxLength={2000}/></label>

 {selected?.requires_attachment&&<label className="staff-work__wide">Supporting document reference<input required value={evidence} onChange={e=>setEvidence(e.target.value)}/><small>This leave type requires a supporting document reference.</small></label>}

 {submit.error&&<p role="alert">{errorMessage(submit.error)}</p>}<button className="staff-work__primary" disabled={submit.isPending||!selected||to<from||estimate.isPending||!!estimate.error}>{submit.isPending?"Submitting…":"Submit leave request"}</button></form></section>

 <section className="staff-work__panel"><h2>My balances</h2>{balances.isPending?<p role="status">Loading balances…</p>:balances.error?<p role="alert">{errorMessage(balances.error)}</p>:<div className="staff-work__balances">{balances.data?.map(b=><article key={b.id}><strong>{b.leave_type_name||b.leave_type_code}</strong><span>{Number((b.available_minutes/(b.day_minutes||480)).toFixed(2))} days available · {(b.available_minutes/60).toLocaleString()} hours</span><small>{(b.pending_minutes/60).toLocaleString()} hours pending · {b.leave_year}</small></article>)}{!balances.data?.length&&<p>Your leave entitlement has not been configured. Contact HR to set up your balance.</p>}</div>}</section>

 <section className="staff-work__panel"><h2>My requests</h2>{action.error&&<p role="alert">{errorMessage(action.error)}</p>}{requests.isPending?<p role="status">Loading requests…</p>:requests.error?<p role="alert">{errorMessage(requests.error)}</p>:<>{!requests.data?.items.length&&<p>You have no leave requests yet.</p>}{requests.data?.items.map(r=><article className="staff-work__row" key={r.id}><div><strong>{r.leave_type_name||r.leave_type_code}</strong><p>{new Date(r.starts_at).toLocaleDateString()} – {new Date(new Date(r.ends_at).getTime()-1).toLocaleDateString()}</p><small>{leaveDays(r)} requested</small><span className="staff-work__status">{r.status.replaceAll("_"," ")}</span>{r.approvals.map(a=><small key={a.id}>{a.stage} · {a.decision}{a.comment?` · ${a.comment}`:""}</small>)}{r.published_roster_conflicts.length>0&&<p>Roster conflicts are included for the reviewer.</p>}</div><div>{r.status==="DRAFT"&&<button disabled={action.isPending} onClick={()=>action.mutate({id:r.id,kind:"submit"})}>Submit draft</button>}{(["DRAFT","SUBMITTED","SUPERVISOR_APPROVED"].includes(r.status)||(r.status==="HR_APPROVED"&&Date.parse(r.starts_at)>Date.now()))&&<button disabled={action.isPending} onClick={()=>action.mutate({id:r.id,kind:"cancel"})}>Cancel request</button>}</div></article>)}<div className="staff-work__actions"><button disabled={page===1} onClick={()=>setPage(p=>p-1)}>Previous</button><span>Page {page}</span><button disabled={!requests.data||requests.data.items.length<10} onClick={()=>setPage(p=>p+1)}>Next</button></div></>}</section></>;

}

