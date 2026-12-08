import React from "react";
import {renderToStaticMarkup} from "react-dom/server";
import {MemoryRouter} from "react-router-dom";
import {QueryClient,QueryClientProvider} from "@tanstack/react-query";
import {it,expect,vi} from "vitest";
vi.mock("../../services/auth",()=>({getCachedUser:()=>({id:"manager",amo_id:"tenant",department_id:"engineering"})}));
import UserAccessPanel from "./UserAccessPanel";
it("limits manager choices to the issued department scope",()=>{
 const q=new QueryClient({defaultOptions:{queries:{retry:false,staleTime:Infinity}}}),scope=["tenant","manager","officer"];
 q.setQueryData(["workforce-permission-catalogue",...scope],{permissions:["leave.review"],tenant_wide:false,departments:[{id:"engineering",name:"Engineering"}],bases:[]});
 q.setQueryData(["user-workforce-grants",...scope],[{id:"grant",permission_code:"leave.review",effect:"GRANT",department_id:"engineering",granted_by_user_id:"administrator"}]);
 const html=renderToStaticMarkup(<QueryClientProvider client={q}><MemoryRouter><UserAccessPanel userId="officer" amoCode="tenant" roleControls={false}/></MemoryRouter></QueryClientProvider>);
 expect(html).toContain("Engineering");expect(html).not.toContain("All departments</option>");expect(html).not.toContain("Apply role");expect(html).not.toContain("Remove override");expect(html).toContain("Until");
});
