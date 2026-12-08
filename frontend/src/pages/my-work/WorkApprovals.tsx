import { leaveDays } from "./leaveDisplay";
import {Link,useParams} from "react-router-dom";

import { useState } from "react";

import { useMutation,useQuery,useQueryClient } from "@tanstack/react-query";

import { getCachedUser } from "../../services/auth";

import { listLeaveRequests,supervisorApproveLeave,hrApproveLeave,rejectLeaveRequest } from "../../services/workforce";

import type { LeaveRequestRead } from "../../types/workforce";

import { useWorkforcePermissions } from "../../hooks/useWorkforcePermissions";

import { errorMessage } from "../rostering/rosterUi";

function Review({request:r,onDone}:{request:LeaveRequestRead;onDone:()=>Promise<unknown>}){

 const [comment,setComment]=useState("");const action=useMutation({mutationFn:(kind:"approve"|"reject")=>kind==="reject"?rejectLeaveRequest(r.id,comment.trim()):r.next_approval_stage==="SUPERVISOR"?supervisorApproveLeave(r.id,comment.trim()||undefined):hrApproveLeave(r.id,comment.trim()||undefined),onSuccess:onDone});

 return <article className="staff-work__panel"><h3>{r.user_full_name||r.user_staff_code||"Employee"} · {r.leave_type_name||r.leave_type_code}</h3><p>{new Date(r.starts_at).toLocaleDateString()} – {new Date(new Date(r.ends_at).getTime()-1).toLocaleDateString()}</p><p>{leaveDays(r)} requested</p><p>{r.reason||"No reason supplied."}</p><p>{r.next_approval_stage==="SUPERVISOR"?"Awaiting supervisor review":"Awaiting final HR approval"}</p>{r.attachment_reference&&<p>Supporting reference: {r.attachment_reference}</p>}{r.published_roster_conflicts.length>0&&<p role="alert">{r.published_roster_conflicts.length} published duty conflict(s). Review coverage before deciding.</p>}<label>Decision comment<textarea value={comment} onChange={e=>setComment(e.target.value)} placeholder="A reason is required when rejecting"/></label>{action.error&&<p role="alert">{errorMessage(action.error)}</p>}<div className="staff-work__actions"><button className="staff-work__primary" disabled={action.isPending} onClick={()=>action.mutate("approve")}>Approve leave</button><button disabled={action.isPending||comment.trim().length<5} onClick={()=>action.mutate("reject")}>Reject with reason</button></div></article>;

}

export default function WorkApprovals(){

 const {amoCode=""}=useParams();const user=getCachedUser();const client=useQueryClient();const permissions=useWorkforcePermissions();const canReview=(permissions.data?.permissions||[]).some(p=>["leave.review","leave.approve"].includes(p));const [page,setPage]=useState(1);const accounting=permissions.data?.permissions.includes("leave.manage_balances")?<p><Link to={`/maintenance/${encodeURIComponent(amoCode)}/my-work/balances`}>Manage leave balances</Link>{" · "}<Link to={`/maintenance/${encodeURIComponent(amoCode)}/my-work/balances?tab=setup`}>Leave policies &amp; annual setup</Link></p>:null;

 const submitted=useQuery({queryKey:["my-leave-approvals",user?.amo_id,user?.id,"submitted",page],queryFn:()=>listLeaveRequests({status:"SUBMITTED",page,page_size:25}),enabled:canReview,refetchInterval:30000});

 const reviewed=useQuery({queryKey:["my-leave-approvals",user?.amo_id,user?.id,"reviewed",page],queryFn:()=>listLeaveRequests({status:"SUPERVISOR_APPROVED",page,page_size:25}),enabled:canReview,refetchInterval:30000});

 const refresh=()=>Promise.all([client.invalidateQueries({queryKey:["my-leave-approvals"]}),client.invalidateQueries({queryKey:["workforce"]}),client.invalidateQueries({queryKey:["my-leave-requests"]}),client.invalidateQueries({queryKey:["my-leave-balances"]}),client.invalidateQueries({queryKey:["rostering","planner"]})]);

 if(permissions.isPending)return <p role="status">Checking approval responsibilities…</p>;

 if(permissions.error)return <p role="alert">{errorMessage(permissions.error)}</p>;

 if(!canReview)return <>{accounting}<p>You do not have leave review or approval responsibilities.</p></>;

 if(submitted.isPending||reviewed.isPending)return <p role="status">Loading requests waiting for your decision…</p>;

 if(submitted.error||reviewed.error)return <p role="alert">{errorMessage(submitted.error||reviewed.error)}</p>;

 const rows=[...(submitted.data?.items||[]),...(reviewed.data?.items||[])].filter(r=>r.can_approve);

 return <section>{accounting}<p><Link to={`/maintenance/${encodeURIComponent(amoCode)}/my-work/department`}>Department duty</Link>{" · "}<Link to={`/maintenance/${encodeURIComponent(amoCode)}/my-work/department?tab=returns`}>Resumption checks</Link>{" · "}<Link to={`/maintenance/${encodeURIComponent(amoCode)}/my-work/department?tab=overtime`}>Overtime decisions</Link></p><h2>Waiting for my decision</h2><p>Review the requests assigned to you.</p>{!rows.length&&<p>No requests on this page are waiting for your decision.</p>}{rows.map(r=><Review key={r.id} request={r} onDone={refresh}/>)}<div className="staff-work__actions"><button disabled={page===1} onClick={()=>setPage(p=>p-1)}>Previous</button><span>Page {page}</span><button disabled={(submitted.data?.items.length||0)<25&&(reviewed.data?.items.length||0)<25} onClick={()=>setPage(p=>p+1)}>Next</button></div></section>;

}

