import { afterEach,beforeEach,describe,expect,it,vi } from "vitest";
import type { PortalUser } from "../services/auth";
import { buildPortalNavigation, flattenPortalNavigation } from "./portalRouteManifest";
import { currentPortalApp,getPortalApps } from "./portalApps";
beforeEach(()=>vi.stubGlobal("localStorage",{getItem:()=>null}));
afterEach(()=>vi.unstubAllGlobals());
const employee=(changes:Partial<PortalUser>={})=>({id:"u-1",amo_id:"amo-1",amo_slug:"tenant-a",amo_code:"AMO-A",is_active:true,is_superuser:false,is_amo_admin:false,role:"QUALITY_OFFICER",department_code:"quality",...changes} as PortalUser);
const apps=(user:PortalUser,active=false)=>getPortalApps({amoCode:"tenant-a",user,activeDepartment:"quality",contextDepartment:"quality",adminModeActive:active});
describe("portal app destinations",()=>{
  it("offers cross-app destinations inside QMS using explicit module grants",()=>{
    const rows=apps(employee({module_access:{quality:"view",documents:"view",training:"view"}}));
    expect(rows.map(a=>a.id)).toEqual(expect.arrayContaining(["quality","document-control"]));
    expect(rows.some(a=>a.id==="procurement"||a.id==="administration"||a.id==="maintenance")).toBe(false);
  });
  it("does not restore a removed QMS module from department metadata",()=>{
    expect(apps(employee({module_access:{documents:"view"}})).some(a=>a.id==="quality")).toBe(false);
  });
  it("does not recreate simple department apps after explicit removal",()=>{
    expect(apps(employee({department_code:"stores",role:"STOREKEEPER",module_access:{documents:"view"}})).some(a=>a.id==="stores")).toBe(false);
  });
  it("does not advertise unassigned operational apps solely from standing administration",()=>{
    const rows=apps(employee({is_amo_admin:true,module_access:{}}));
    expect(rows.map(a=>a.id)).toEqual(["quality","my-work"]);
    expect(apps(employee({is_amo_admin:true,module_access:{planning:"view"}})).some(a=>a.id==="planning")).toBe(true);
    expect(rows.some(a=>a.id==="administration")).toBe(false);
    expect(apps(employee({is_amo_admin:true}),true).some(a=>a.id==="administration")).toBe(true);
  });
  it.each([{is_active:false},{amo_slug:"different",amo_code:"OTHER"},{is_superuser:true},{amo_id:null}])("does not list apps for invalid tenant identity %j",changes=>{
    expect(apps(employee(changes as Partial<PortalUser>))).toEqual([]);
  });
  it("matches the most specific app, without prefix collisions",()=>{
    const rows=apps(employee({is_amo_admin:true}),true);
    expect(currentPortalApp(rows,"/maintenance/tenant-a/production/records/logbooks")?.id).toBe("technical-records");
    expect(currentPortalApp(rows,"/maintenance/tenant-a/quality/findings/register")?.id).toBe("quality");
    expect(currentPortalApp(rows,"/maintenance/tenant-a/quality-other")).toBeUndefined();
    expect(currentPortalApp(rows,"/maintenance/tenant-a/training/competence/people")?.id).toBe("training-competence");
    expect(currentPortalApp(rows,"/maintenance/tenant-a/admin/users")?.id).toBe("administration");
    expect(currentPortalApp(rows,"/maintenance/tenant-a/publications/doc/rev/rev/read")?.id).toBe("document-control");
  });
  it("keeps the complete app catalogue when called from a scoped page",()=>{
    const rows=getPortalApps({amoCode:"tenant-a",user:employee({is_amo_admin:true}),pathname:"/maintenance/tenant-a/planning/dashboard"});
    expect(rows.map(app=>app.id)).toEqual(expect.arrayContaining(["quality","planning","document-control"]));
  });
});

describe("People app ownership", () => {
 it("offers People to live personnel permission holders without Rostering", () => {
  const context={amoCode:"tenant-a",user:employee({module_access:{}}),workforceCanView:true};
  const rows=getPortalApps(context);
  expect(rows.find(a=>a.id==="people")?.path).toBe("/maintenance/tenant-a/people");
  expect(rows.some(a=>a.id==="duty-rostering")).toBe(false);
  expect(currentPortalApp(rows,"/maintenance/tenant-a/people/organisation")?.id).toBe("people");
  expect(getPortalApps({...context,workforceCanView:false}).some(a=>a.id==="people")).toBe(false);
 });
});

describe("People navigation", () => {
 it("shows each destination once, with employment owned by People", () => {
  const nav=flattenPortalNavigation(buildPortalNavigation({amoCode:"tenant-a",user:employee({module_access:{}}),workforceCanView:true,pathname:"/maintenance/tenant-a/people/organisation"}));
  const paths=nav.map(item=>item.path);
  expect(paths.filter(path=>path==="/maintenance/tenant-a/people")).toHaveLength(1);
  expect(paths).toContain("/maintenance/tenant-a/people/employment");
  expect(paths.every(path=>path.startsWith("/maintenance/tenant-a/people"))).toBe(true);
 });
});

describe("everyday staff access", () => {
 it("keeps My Work available without operational modules or sensitive personnel access", () => {
  const context={amoCode:"tenant-a",user:employee({role:"USER",module_access:{}}),workforceCanView:false};
  const rows=getPortalApps(context);
  expect(rows.find(app=>app.id==="my-work")?.path).toBe("/maintenance/tenant-a/my-work");
  expect(rows.some(app=>app.id==="people")).toBe(false);
  const nav=flattenPortalNavigation(buildPortalNavigation({...context,pathname:"/maintenance/tenant-a/my-work/leave"}));
  expect(nav.map(item=>item.path)).toContain("/maintenance/tenant-a/my-work/leave");
  expect(nav.map(item=>item.path)).toContain("/maintenance/tenant-a/my-work/team");
 });
});
