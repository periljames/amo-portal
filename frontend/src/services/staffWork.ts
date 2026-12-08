import { apiJson, jsonBody, queryString } from "./typedApi";
import type { TaskItem, TaskStatus } from "./tasks";
export type WorkPage = { items: TaskItem[]; people: Record<string,string>; total:number; limit:number; offset:number; can_assign:boolean; summary:{open:number;overdue:number;completed:number} };
export const getStaffWork = (view:"mine"|"team", state:string, offset=0) => apiJson<WorkPage>(`/work/tasks${queryString({view,state,offset,limit:25})}`);
export const getWorkAssignees = (q = "") => apiJson<Array<{id:string;name:string}>>(`/work/assignees${queryString({q})}`);
export const assignStaffWork = (payload:{title:string;description?:string;owner_user_id:string;due_at:string;priority:number}) => apiJson<TaskItem>("/work/tasks",{method:"POST",body:jsonBody(payload)});
export const updateStaffWork = (id:string,status:TaskStatus) => apiJson<TaskItem>(`/work/tasks/${encodeURIComponent(id)}`,{method:"PATCH",body:jsonBody({status})});
