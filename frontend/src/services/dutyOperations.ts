import {apiJson,jsonBody,queryString} from "./typedApi";
import type {TimesheetRead} from "../types/workforce";
import type {HrOvertimeRequest} from "../types/workforceHr";
export type DutyReturn={id:string;employee:string;ends_at:string;next_duty_at:string|null;status:string;reported_at:string|null;confirmed_at:string|null;attendance_recorded:boolean;can_confirm:boolean;note?:string|null};
export type DutyShift={id:string;version_id:string;employee:string;starts_at:string;ends_at:string;status:string;planned_minutes:number|null;blocking_conflicts:number};
export type DutyOverview={timesheets?:(TimesheetRead&{decision_stage:"SUPERVISOR"|"HR"|null})[];timesheet_total?:number;can_manage:boolean;returns:DutyReturn[];return_total:number;shifts:DutyShift[];shift_total:number;overtime:(HrOvertimeRequest&{decision_stage:"SUPERVISOR"|"HR"|null})[];overtime_total:number;offset:number;limit:number};
export function getDutyOverview(department=false,offset=0):Promise<DutyOverview>{return apiJson(`/workforce/duty/overview${queryString({view:department?"department":"mine",offset})}`);}
export function reportDutyReturn(id:string,note:string){return apiJson(`/workforce/duty/returns/${encodeURIComponent(id)}/report`,{method:"POST",body:jsonBody({note})});}
export function confirmDutyReturn(id:string,note:string){return apiJson(`/workforce/duty/returns/${encodeURIComponent(id)}/confirm`,{method:"POST",body:jsonBody({note})});}
export function requestDutyOvertime(payload:{starts_at:string;ends_at:string;reason:string;roster_assignment_id?:string}){return apiJson("/workforce/duty/overtime",{method:"POST",body:jsonBody(payload)});}
export function decideDutyOvertime(id:string,payload:{stage:"SUPERVISOR"|"HR";decision:"APPROVED"|"REJECTED";comment:string}){return apiJson(`/workforce/duty/overtime/${encodeURIComponent(id)}/decision`,{method:"POST",body:jsonBody(payload)});}
export function estimateLeave(payload:{leave_type_id:string;starts_at:string;ends_at:string}):Promise<{scheduled_minutes?:number;requested_minutes:number;requested_days:number;day_minutes:number}>{return apiJson("/workforce/duty/leave-estimate",{method:"POST",body:jsonBody(payload)});}
