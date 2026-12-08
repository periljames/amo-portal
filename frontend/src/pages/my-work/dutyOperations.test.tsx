import React from "react";
import {renderToStaticMarkup} from "react-dom/server";
import {MemoryRouter} from "react-router-dom";
import {QueryClient,QueryClientProvider} from "@tanstack/react-query";
import {it,expect,vi} from "vitest";
vi.mock("../../services/auth",()=>({getCachedUser:()=>({id:"staff",amo_id:"amo",module_access:{rostering:true}})}));
vi.mock("../../services/dutyOperations",()=>({getDutyOverview:vi.fn(),reportDutyReturn:vi.fn(),confirmDutyReturn:vi.fn(),requestDutyOvertime:vi.fn(),decideDutyOvertime:vi.fn()}));
import DutyOperations from "./DutyOperations";
function render(tab:string,department:boolean,data:Record<string,unknown>){
 const q=new QueryClient({defaultOptions:{queries:{retry:false,staleTime:Infinity}}});q.setQueryData(["duty-operations","amo","staff",department,0],{can_manage:department,returns:[],return_total:0,shifts:[],shift_total:0,overtime:[],overtime_total:0,...data});
 return renderToStaticMarkup(<QueryClientProvider client={q}><MemoryRouter initialEntries={[`/?tab=${tab}`]}><DutyOperations department={department}/></MemoryRouter></QueryClientProvider>);
}
it("gives the employee an overtime request form without HR-sensitive access",()=>{
 const html=render("overtime",false,{});expect(html).toContain("Submit overtime request");expect(html).toContain("Related published duty");expect(html).not.toContain("Approve overtime");
});
it("gives the employee a clear scheduled-return reporting action",()=>{
 const html=render("returns",false,{returns:[{id:"leave",employee:"Officer A",ends_at:"2026-12-01T21:00:00Z",next_duty_at:"2026-12-02T05:00:00Z",status:"OVERDUE",attendance_recorded:false,can_confirm:false}]});expect(html).toContain("I have resumed duty");expect(html).toContain("Next published duty");expect(html).not.toContain("Confirm resumption");
});
it("shows department approval controls only for the server-assigned stage",()=>{
 const html=render("overtime",true,{overtime:[{id:"ot",user_full_name:"Officer A",starts_at:"2026-12-07T15:00:00Z",ends_at:"2026-12-07T17:00:00Z",requested_minutes:120,status:"SUBMITTED",reason:"Additional inspection",decision_stage:"SUPERVISOR"}]});expect(html).toContain("Approve overtime");expect(html).toContain("Supervisor decision");expect(html).not.toContain("Final HR decision");
});
it("makes published leave conflicts visible to the department",()=>{
 const html=render("shifts",true,{shifts:[{id:"night",employee:"Officer A",starts_at:"2026-12-06T19:00:00Z",ends_at:"2026-12-07T07:00:00Z",status:"DUTY",planned_minutes:720,blocking_conflicts:1}]});expect(html).toContain("12 planned hours");expect(html).toContain("controlled roster amendment");expect(html).toContain("rostering/planning-board");
});
