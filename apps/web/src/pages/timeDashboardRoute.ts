import type { TimeAnalyticsLaborType, TimeAnalyticsRange } from "../types/domain";

export type TimeDashboardRouteFilters = {
  range: TimeAnalyticsRange;
  assemblyId: string;
  teamId: string;
  employeeId: string;
  laborType: TimeAnalyticsLaborType;
};

const ranges = new Set<TimeAnalyticsRange>(["7d", "30d", "90d", "6m", "12m", "all"]);
const laborTypes = new Set<TimeAnalyticsLaborType>(["all", "technician", "ipqc", "final_qc"]);

export function timeAssemblyIdFromPath(pathname: string) {
  const match = pathname.match(/^\/engineering\/time\/assemblies\/([^/]+)\/?$/);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return null;
  }
}

export function timeDashboardFiltersFromUrl(search = window.location.search): TimeDashboardRouteFilters {
  const query = new URLSearchParams(search);
  const range = query.get("range") as TimeAnalyticsRange | null;
  const laborType = query.get("laborType") as TimeAnalyticsLaborType | null;
  return {
    range: range && ranges.has(range) ? range : "90d",
    assemblyId: query.get("assemblyId") ?? "",
    teamId: query.get("teamId") ?? "",
    employeeId: query.get("employeeId") ?? "",
    laborType: laborType && laborTypes.has(laborType) ? laborType : "all"
  };
}

export function timeDashboardHref(filters: TimeDashboardRouteFilters) {
  const query = new URLSearchParams({ tab: "time", range: filters.range, laborType: filters.laborType });
  if (filters.assemblyId) query.set("assemblyId", filters.assemblyId);
  if (filters.teamId) query.set("teamId", filters.teamId);
  if (filters.employeeId) query.set("employeeId", filters.employeeId);
  return `/engineering?${query}`;
}

export function timeAssemblyDetailHref(instructionId: string, filters: TimeDashboardRouteFilters, dates?: { from: string; to: string }) {
  const query = new URLSearchParams({ range: filters.range, laborType: filters.laborType });
  if (filters.assemblyId) query.set("assemblyId", filters.assemblyId);
  if (filters.teamId) query.set("teamId", filters.teamId);
  if (filters.employeeId) query.set("employeeId", filters.employeeId);
  if (dates?.from) query.set("from", dates.from);
  if (dates?.to) query.set("to", dates.to);
  return `/engineering/time/assemblies/${encodeURIComponent(instructionId)}?${query}`;
}
