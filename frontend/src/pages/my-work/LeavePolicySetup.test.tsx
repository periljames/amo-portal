import React from "react";
import {renderToStaticMarkup} from "react-dom/server";
import {QueryClient,QueryClientProvider} from "@tanstack/react-query";
import {it,expect,vi} from "vitest";
vi.mock("../../services/auth",()=>({getCachedUser:()=>({id:"hr",amo_id:"tenant"})}));
import LeavePolicySetup from "./LeavePolicySetup";
it("exposes tenant leave types and custom entitlements",()=>{
 const q=new QueryClient({defaultOptions:{queries:{retry:false,staleTime:Infinity}}});
 q.setQueryData(["balance-types","tenant","hr","all"],[{id:"study",name:"Study leave",deducts_balance:true,is_active:true,entitlement_policy_json:{annual_days:12}},{id:"unpaid",name:"Unpaid leave",deducts_balance:false,is_active:false}]);
 const html=renderToStaticMarkup(<QueryClientProvider client={q}><LeavePolicySetup year={2030}/></QueryClientProvider>);
 expect(html).toContain("Add leave type");expect(html).toContain("Study leave");expect(html).toContain("12 days / year");expect(html).toContain("No balance deduction");expect(html).toContain("Inactive");expect(html).not.toContain("30 days");
});
