import type { ProductionJob, QcReviewType, QcTimingSummary, Role } from "../types/domain";

export type TechnicianJobOrigin = "home" | "jobs" | "production" | "qc" | null;

export function technicianJobHref(jobId: string, origin: TechnicianJobOrigin = null) {
  const suffix = origin ? `?from=${encodeURIComponent(origin)}` : "";
  return `/technician/jobs/${encodeURIComponent(jobId)}/instructions${suffix}`;
}
export function technicianJobIdFromPath(pathname: string) {
  const match = pathname.match(/^\/technician\/jobs\/([^/]+)\/instructions$/);
  return match ? decodeURIComponent(match[1]) : null;
}

export function technicianJobOriginFromSearch(search: string): TechnicianJobOrigin {
  const value = new URLSearchParams(search).get("from");
  return value === "home" || value === "jobs" || value === "production" || value === "qc" ? value : null;
}

export function technicianJobReturn(origin: TechnicianJobOrigin) {
  if (origin === "production") return { href: "/production", label: "Return to Production" };
  if (origin === "qc") return { href: "/qc", label: "Return to QC" };
  if (origin === "jobs") return { href: "/technician?tab=jobs", label: "Return to My Jobs" };
  return { href: "/technician", label: "Return to Technician Home" };
}

export function canExecuteTechnicianRole(role: Role | undefined) {
  return role === "technician" || role === "core_technician";
}

function timestampMilliseconds(value: unknown) {
  if (typeof value !== "string" || !value.trim()) return Number.NaN;
  const normalized = /(?:Z|[+-]\d\d:\d\d)$/.test(value) ? value : `${value.replace(" ", "T")}Z`;
  return Date.parse(normalized);
}

function nonnegativeFiniteSeconds(value: unknown) {
  const seconds = typeof value === "number" ? value : Number(value);
  return Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
}

export function productionJobElapsedSeconds(
  job: Pick<ProductionJob, "status"> & Partial<Pick<ProductionJob, "accumulatedExecutionSeconds" | "activeExecutionStartedAt">>,
  nowMilliseconds = Date.now()
) {
  const accumulated = nonnegativeFiniteSeconds(job.accumulatedExecutionSeconds);
  if (job.status !== "IN_PROGRESS" || !job.activeExecutionStartedAt) return accumulated;
  const startedAt = timestampMilliseconds(job.activeExecutionStartedAt);
  if (!Number.isFinite(startedAt) || !Number.isFinite(nowMilliseconds)) return accumulated;
  return accumulated + Math.max(0, Math.floor((nowMilliseconds - startedAt) / 1000));
}

export function qcJobElapsedSeconds(timing: QcTimingSummary | null | undefined, nowMilliseconds = Date.now()) {
  if (!timing) return 0;
  const completed = nonnegativeFiniteSeconds(timing.ipqcCompletedSeconds)
    + nonnegativeFiniteSeconds(timing.finalQcCompletedSeconds);
  if (!timing.activeStartedAt) return completed;
  const startedAt = timestampMilliseconds(timing.activeStartedAt);
  if (!Number.isFinite(startedAt) || !Number.isFinite(nowMilliseconds)) return completed;
  return completed + Math.max(0, Math.floor((nowMilliseconds - startedAt) / 1000));
}

export function formatJobTime(seconds: number | null | undefined) {
  const whole = nonnegativeFiniteSeconds(seconds);
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const remainingSeconds = whole % 60;
  return [hours, minutes, remainingSeconds].map((value) => String(value).padStart(2, "0")).join(":");
}

export type TechnicianJobActionState = {
  kind: "picked" | "owned-in-progress" | "other-in-progress" | "paused" | "review" | "terminal" | "read-only";
  canStart: boolean;
  canPause: boolean;
  canResume: boolean;
  reviewTypes: QcReviewType[];
  message: string | null;
};

export function technicianJobActionState(
  job: Pick<ProductionJob, "status" | "startedByTechnicianId" | "startedByTechnicianName" | "assignedTechnicianId" | "submittedReviewType" | "requiresIpqc">,
  currentUserId: string | undefined,
  role: Role | undefined
): TechnicianJobActionState {
  const executableRole = canExecuteTechnicianRole(role);
  const ownsExecution = Boolean(currentUserId) && job.startedByTechnicianId === currentUserId;
  const eligibleToStart = Boolean(currentUserId) && !job.startedByTechnicianId && (!job.assignedTechnicianId || job.assignedTechnicianId === currentUserId);

  if (!executableRole) {
    return { kind: "read-only", canStart: false, canPause: false, canResume: false, reviewTypes: [], message: "Read-only job access" };
  }
  if (job.status === "AVAILABLE" || job.status === "ASSIGNED") {
    return {
      kind: "picked",
      canStart: eligibleToStart,
      canPause: false,
      canResume: false,
      reviewTypes: [],
      message: eligibleToStart ? null : "Picked — assigned to another technician"
    };
  }
  if (job.status === "IN_PROGRESS") {
    if (!ownsExecution) {
      return {
        kind: "other-in-progress",
        canStart: false,
        canPause: false,
        canResume: false,
        reviewTypes: [],
        message: `In progress — owned by ${job.startedByTechnicianName ?? "another technician"}`
      };
    }
    const reviewTypes: QcReviewType[] = [job.submittedReviewType ?? (job.requiresIpqc ? "IPQC" : "QC")];
    return { kind: "owned-in-progress", canStart: false, canPause: true, canResume: false, reviewTypes, message: null };
  }
  if (job.status === "PAUSED" || job.status === "QC_FAILED") {
    return {
      kind: "paused",
      canStart: false,
      canPause: false,
      canResume: ownsExecution,
      reviewTypes: [],
      message: ownsExecution ? "Paused — resume explicitly to continue" : "Paused — only the execution owner may resume"
    };
  }
  if (job.status === "AWAITING_QC") {
    return { kind: "review", canStart: false, canPause: false, canResume: false, reviewTypes: [], message: `${job.submittedReviewType ?? "QC"} review in progress` };
  }
  return { kind: "terminal", canStart: false, canPause: false, canResume: false, reviewTypes: [], message: null };
}
