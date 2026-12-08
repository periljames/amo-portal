import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter,Route,Routes } from "react-router-dom";
import { QueryClient,QueryClientProvider } from "@tanstack/react-query";
import { describe,expect,it,vi } from "vitest";
vi.mock("../../components/Layout/DepartmentLayout",()=>({default:({children}:{children:React.ReactNode})=><div>{children}</div>}));
vi.mock("../../services/auth",()=>({getCachedUser:()=>({id:"staff-a",amo_id:"tenant-a",role:"USER",module_access:{}})}));
vi.mock("../../services/workforce",()=>({listLeaveTypes:vi.fn(),listLeaveBalances:vi.fn(),listLeaveRequests:vi.fn(),createLeaveRequest:vi.fn(),cancelLeaveRequest:vi.fn(),submitLeaveRequest:vi.fn(),getCurrentWorkforcePermissions:vi.fn()}));
vi.mock("../../services/staffWork",()=>({getStaffWork:vi.fn(),getWorkAssignees:vi.fn(),assignStaffWork:vi.fn(),updateStaffWork:vi.fn()}));
import MyLeave from "./MyLeave";
import MyWorkPage from "./MyWorkPage";
const client=()=>new QueryClient({defaultOptions:{queries:{retry:false,staleTime:Infinity}}});
describe("daily work journeys",()=>{
 it("renders the leave application directly without a roster or HR permission request",()=>{
  const q=client();q.setQueryData(["my-leave-types","tenant-a","staff-a"],[{id:"annual",name:"Annual leave",is_active:true,eligible:true}]);q.setQueryData(["my-leave-balances","tenant-a","staff-a"],[]);q.setQueryData(["my-leave-requests","tenant-a","staff-a",1],{items:[]});
  const html=renderToStaticMarkup(<QueryClientProvider client={q}><MyLeave/></QueryClientProvider>);
  expect(html).toContain("Submit leave request");expect(html).toContain("Annual leave");expect(html).toContain("First day away");expect(html).toContain("My requests");expect(html).not.toContain("Roster access");
 });
 it("shows supervised officers, deadlines and progress alongside assignment creation",()=>{
  const q=client();q.setQueryData(["staff-work","tenant-a","staff-a",true,"open",0],{items:[{id:"task-a",title:"Inspect records",description:"Check assigned work pack",status:"IN_PROGRESS",owner_user_id:"officer-a",entity_type:"department_assignment",priority:3,due_at:"2026-12-10T12:00:00Z"}],people:{"officer-a":"Officer A"},total:1,can_assign:true,summary:{open:1,overdue:0,completed:0}});q.setQueryData(["work-assignees","tenant-a","staff-a",""],[{id:"officer-a",name:"Officer A"}]);
  const html=renderToStaticMarkup(<QueryClientProvider client={q}><MemoryRouter initialEntries={["/maintenance/tenant-a/my-work/team"]}><Routes><Route path="/maintenance/:amoCode/my-work/:section" element={<MyWorkPage/>}/></Routes></MemoryRouter></QueryClientProvider>);
  expect(html).toContain("Assign to officer");expect(html).toContain("Officer A");expect(html).toContain("Inspect records");expect(html).toContain("Progress for Inspect records");expect(html).toContain("Due date and time");expect(html).not.toContain('aria-label="Daily work"');
 });
 it("opens an assigned QMS finding directly instead of displaying source identifiers",()=>{
  const q=client();q.setQueryData(["staff-work","tenant-a","staff-a",false,"open",0],{items:[{id:"task",title:"Respond to finding",status:"OPEN",entity_type:"qms_finding",entity_id:"finding-a",priority:2}],people:{},total:1,can_assign:false,summary:{open:1,overdue:0,completed:0}});
  const html=renderToStaticMarkup(<QueryClientProvider client={q}><MemoryRouter initialEntries={["/maintenance/tenant-a/my-work"]}><Routes><Route path="/maintenance/:amoCode/my-work" element={<MyWorkPage/>}/></Routes></MemoryRouter></QueryClientProvider>);
  expect(html).toContain("/quality/findings/finding-a/overview");expect(html).toContain("Open source record");expect(html).not.toContain("Source:");
 });

});
