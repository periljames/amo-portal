import React from "react";
import {renderToStaticMarkup} from "react-dom/server";
import {MemoryRouter} from "react-router-dom";
import {QueryClient,QueryClientProvider} from "@tanstack/react-query";
import {describe,it,expect,vi} from "vitest";
vi.mock("../../services/auth",()=>({getCachedUser:()=>({id:"hr",amo_id:"amo"})}));
vi.mock("../../services/workforce",()=>({getCurrentWorkforcePermissions:vi.fn(),listLeaveTypes:vi.fn(),listLeaveBalances:vi.fn(),findLeaveBalanceEmployees:vi.fn(),createLeaveBalance:vi.fn(),updateLeaveBalance:vi.fn(),listLeaveRequests:vi.fn(),supervisorApproveLeave:vi.fn(),hrApproveLeave:vi.fn(),rejectLeaveRequest:vi.fn(),updateLeaveType:vi.fn(),initializeLeaveBalances:vi.fn()}));
import WorkApprovals from "./WorkApprovals";
import LeaveBalances from "./LeaveBalances";
const client=()=>new QueryClient({defaultOptions:{queries:{retry:false,staleTime:Infinity}}});
const render=(q:QueryClient,child:React.ReactNode)=>renderToStaticMarkup(<QueryClientProvider client={q}><MemoryRouter>{child}</MemoryRouter></QueryClientProvider>);
describe("leave accounting journeys",()=>{
 it("keeps final HR requests actionable and exposes balance management",()=>{
  const q=client();q.setQueryData(["workforce","permissions","current"],{permissions:["leave.approve","leave.manage_balances"]});
  q.setQueryData(["my-leave-approvals","amo","hr","submitted",1],{items:[]});
  q.setQueryData(["my-leave-approvals","amo","hr","reviewed",1],{items:[{id:"leave",user_full_name:"Officer A",leave_type_name:"Annual leave",starts_at:"2030-06-03T00:00:00Z",ends_at:"2030-06-04T00:00:00Z",next_approval_stage:"HR",status:"SUPERVISOR_APPROVED",can_approve:true,published_roster_conflicts:[]}]});
  const html=render(q,<WorkApprovals/>);expect(html).toContain("Awaiting final HR approval");expect(html).toContain("Approve leave");expect(html).toContain("Manage leave balances");
 });
 it("shows the accounting buckets and provides allocation and editing",()=>{
  const q=client();q.setQueryData(["workforce","permissions","current"],{permissions:["leave.manage_balances"]});q.setQueryData(["balance-types","amo","hr"],[{id:"annual",name:"Annual leave"}]);q.setQueryData(["balance-employees","amo","hr",""],[{id:"officer",name:"Officer A",staff_code:"A001"}]);q.setQueryData(["managed-leave-balances","amo","hr",new Date().getFullYear()],[{id:"balance",user_full_name:"Officer A",leave_type_name:"Annual leave",available_minutes:2400,used_minutes:480,pending_minutes:480,allocated_minutes:3360,carried_minutes:0,adjustment_minutes:0}]);
  const html=render(q,<LeaveBalances/>);expect(html).toContain("40 h available");expect(html).toContain("8 h used");expect(html).toContain("8 h pending");expect(html).toContain("Edit balance");expect(html).toContain("Save balance");expect(html).not.toContain('type="number" name="used');
 });
 it("provides direct policy and annual setup navigation",()=>{
  const q=client();q.setQueryData(["workforce","permissions","current"],{permissions:["leave.approve","leave.manage_balances"]});q.setQueryData(["my-leave-approvals","amo","hr","submitted",1],{items:[]});q.setQueryData(["my-leave-approvals","amo","hr","reviewed",1],{items:[]});
  expect(render(q,<WorkApprovals/>)).toContain("balances?tab=setup");
 });
 it("does not expose balance management to an employee without permission",()=>{
  const q=client();q.setQueryData(["workforce","permissions","current"],{permissions:["leave.request"]});const html=render(q,<LeaveBalances/>);expect(html).toContain("do not have permission");expect(html).not.toContain("Save balance");
 });
});
