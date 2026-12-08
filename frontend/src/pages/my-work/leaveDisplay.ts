import type { LeaveRequestRead } from "../../types/workforce";
export function leaveDays(request: Pick<LeaveRequestRead, "requested_minutes" | "requested_days" | "day_minutes">): string {
 const days = request.requested_days ?? request.requested_minutes / (request.day_minutes || 480);
 return `${days.toLocaleString(undefined, { maximumFractionDigits: 2 })} ${days === 1 ? "day" : "days"}`;
}
