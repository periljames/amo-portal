import {describe,it,expect} from "vitest";
import {leaveDays} from "./leaveDisplay";
describe("leave display in days",()=>{
 it("converts 192 working hours using an eight-hour day",()=>expect(leaveDays({requested_minutes:192*60,day_minutes:480})).toBe("24 days"));
 it("respects a different contracted day length",()=>expect(leaveDays({requested_minutes:360,day_minutes:360})).toBe("1 day"));
 it("uses the server day amount and supports partial days",()=>expect(leaveDays({requested_minutes:600,requested_days:1.25,day_minutes:480})).toBe("1.25 days"));
});
