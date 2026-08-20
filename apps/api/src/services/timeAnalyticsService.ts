import { getDb } from "../db/database.js";
import type { Role, TimeAnalyticsLaborType, TimeAnalyticsRange, TimeAssemblyQuality, TimeDashboardAnalytics } from "../types/domain.js";

export type TimeAnalyticsFilters = {
  range: TimeAnalyticsRange;
  assemblyId?: string;
  teamId?: string;
  employeeId?: string;
  laborType: TimeAnalyticsLaborType;
};

type AnalyticsRange = TimeDashboardAnalytics["range"] & { previousFrom: string | null; previousTo: string | null };

type JobLaborRow = {
  jobId: string;
  instructionId: string;
  assemblyNumber: string;
  instructionName: string;
  workOrderNumber: string | null;
  jobType: string;
  originTeamId: string | null;
  originTeamName: string | null;
  completedAt: string;
  technicianSeconds: number;
  ipqcSeconds: number;
  finalQcSeconds: number;
  technicianName: string | null;
  qcReviewerName: string | null;
  teamsJson: string;
};

type EmployeeLaborRow = {
  employeeId: string;
  employeeName: string;
  role: Role;
  teams: string | null;
  technicianSeconds: number;
  qcSeconds: number;
  activityCount: number;
};

type TechnicianQualityRow = {
  userId: string;
  displayName: string;
  teams: string | null;
  jobs: number;
  failedJobs: number;
  totalFailures: number;
  ipqcFailures: number;
  finalQcFailures: number;
  trackedSeconds: number;
};

type QcOutcomeRow = {
  userId: string;
  displayName: string;
  reviews: number;
  passes: number;
  fails: number;
  ipqcPasses: number;
  ipqcFails: number;
  finalQcPasses: number;
  finalQcFails: number;
  trackedSeconds: number;
};

type AssemblyQualityRow = {
  instructionId: string;
  passes: number;
  fails: number;
  ipqcPasses: number;
  ipqcFails: number;
  finalQcPasses: number;
  finalQcFails: number;
};

const rangeDays: Record<Exclude<TimeAnalyticsRange, "all">, number> = {
  "7d": 7,
  "30d": 30,
  "90d": 90,
  "6m": 183,
  "12m": 365
};

function iso(value: Date) {
  return value.toISOString();
}

function resolveRange(selection: TimeAnalyticsRange, now: Date): AnalyticsRange {
  if (selection === "all") {
    return { from: "1970-01-01T00:00:00.000Z", to: iso(now), bucket: "month", comparisonAvailable: false, previousFrom: null, previousTo: null };
  }
  const days = rangeDays[selection];
  const to = now;
  const from = new Date(to.getTime() - days * 86_400_000);
  const previousTo = new Date(from.getTime() - 1);
  const previousFrom = new Date(previousTo.getTime() - days * 86_400_000);
  return {
    from: iso(from),
    to: iso(to),
    bucket: days <= 30 ? "day" : days <= 183 ? "week" : "month",
    comparisonAvailable: true,
    previousFrom: iso(previousFrom),
    previousTo: iso(previousTo)
  };
}

function average(values: number[]) {
  return values.length ? Math.round(values.reduce((sum, value) => sum + value, 0) / values.length) : null;
}

function percentChange(current: number, previous: number) {
  if (previous <= 0) return null;
  return Math.round(((current - previous) / previous) * 1000) / 10;
}

function ratioPercent(numerator: number, denominator: number) {
  return denominator > 0 ? Math.round((numerator / denominator) * 1000) / 10 : null;
}

function teamList(value: string) {
  try {
    return JSON.parse(value || "[]") as Array<{ id: string; name: string }>;
  } catch {
    return [];
  }
}

function bucketFor(value: string, bucket: AnalyticsRange["bucket"]) {
  const date = new Date(value);
  if (bucket === "week") {
    const day = date.getUTCDay() || 7;
    date.setUTCDate(date.getUTCDate() - day + 1);
  } else if (bucket === "month") {
    date.setUTCDate(1);
  }
  date.setUTCHours(0, 0, 0, 0);
  const key = bucket === "month" ? date.toISOString().slice(0, 7) : date.toISOString().slice(0, 10);
  const label = new Intl.DateTimeFormat("en-US", bucket === "month"
    ? { month: "short", year: "2-digit", timeZone: "UTC" }
    : { month: "short", day: "numeric", timeZone: "UTC" }).format(date);
  return { key, label };
}

function selectedLabor(row: JobLaborRow, laborType: TimeAnalyticsLaborType) {
  const technicianSeconds = laborType === "all" || laborType === "technician" ? Number(row.technicianSeconds) : 0;
  const ipqcSeconds = laborType === "all" || laborType === "ipqc" ? Number(row.ipqcSeconds) : 0;
  const finalQcSeconds = laborType === "all" || laborType === "final_qc" ? Number(row.finalQcSeconds) : 0;
  return { technicianSeconds, ipqcSeconds, finalQcSeconds, qcSeconds: ipqcSeconds + finalQcSeconds, totalSeconds: technicianSeconds + ipqcSeconds + finalQcSeconds };
}

export class TimeAnalyticsService {
  private db = getDb();

  private completedJobRows(filters: TimeAnalyticsFilters, from: string, to: string) {
    const params: unknown[] = [];
    const technicianEmployee = filters.employeeId ? "AND timing.technician_user_id = ?" : "";
    if (filters.employeeId) params.push(filters.employeeId);
    const qcEmployee = filters.employeeId ? "AND timing.qc_user_id = ?" : "";
    if (filters.employeeId) params.push(filters.employeeId);
    const conditions = ["job.status = 'COMPLETE'", "job.completed_at IS NOT NULL", "datetime(job.completed_at) >= datetime(?)", "datetime(job.completed_at) <= datetime(?)"];
    params.push(from, to);
    if (filters.assemblyId) {
      conditions.push("job.instruction_id = ?");
      params.push(filters.assemblyId);
    }
    if (filters.teamId) {
      conditions.push("job.origin_team_id = ?");
      params.push(filters.teamId);
    }
    const selectedCondition = filters.laborType === "technician"
      ? "technicianSeconds > 0"
      : filters.laborType === "ipqc"
      ? "ipqcSeconds > 0"
      : filters.laborType === "final_qc"
      ? "finalQcSeconds > 0"
      : filters.employeeId
      ? "technicianSeconds + ipqcSeconds + finalQcSeconds > 0"
      : "1 = 1";

    return this.db.prepare(`
      WITH technician_labor AS (
        SELECT timing.production_job_id,
               SUM(CAST(strftime('%s', timing.ended_at) AS INTEGER) - CAST(strftime('%s', timing.started_at) AS INTEGER)) AS technicianSeconds,
               group_concat(DISTINCT technician.display_name) AS technicianName
        FROM production_job_timing_intervals timing
        LEFT JOIN users technician ON technician.id = timing.technician_user_id
        WHERE timing.ended_at IS NOT NULL AND datetime(timing.ended_at) > datetime(timing.started_at) ${technicianEmployee}
        GROUP BY timing.production_job_id
      ),
      qc_labor AS (
        SELECT timing.production_job_id,
               SUM(CASE WHEN timing.review_type = 'IPQC' THEN CAST(strftime('%s', timing.ended_at) AS INTEGER) - CAST(strftime('%s', timing.started_at) AS INTEGER) ELSE 0 END) AS ipqcSeconds,
               SUM(CASE WHEN timing.review_type = 'QC' THEN CAST(strftime('%s', timing.ended_at) AS INTEGER) - CAST(strftime('%s', timing.started_at) AS INTEGER) ELSE 0 END) AS finalQcSeconds,
               group_concat(DISTINCT reviewer.display_name) AS qcReviewerName
        FROM qc_timing_intervals timing
        LEFT JOIN users reviewer ON reviewer.id = timing.qc_user_id
        WHERE timing.ended_at IS NOT NULL AND datetime(timing.ended_at) > datetime(timing.started_at) ${qcEmployee}
        GROUP BY timing.production_job_id
      ),
      job_labor AS (
        SELECT job.id AS jobId, job.instruction_id AS instructionId, job.assembly_number AS assemblyNumber,
               instruction.title AS instructionName, work_order.work_order_number AS workOrderNumber,
               coalesce(job.job_type_snapshot, instruction.job_type) AS jobType,
               job.origin_team_id AS originTeamId,
               origin_team.name AS originTeamName,
               job.completed_at AS completedAt,
               CAST(coalesce(technician_labor.technicianSeconds, 0) AS INTEGER) AS technicianSeconds,
               CAST(coalesce(qc_labor.ipqcSeconds, 0) AS INTEGER) AS ipqcSeconds,
               CAST(coalesce(qc_labor.finalQcSeconds, 0) AS INTEGER) AS finalQcSeconds,
               technician_labor.technicianName, qc_labor.qcReviewerName,
               coalesce((SELECT json_group_array(json_object('id', team.id, 'name', team.name))
                         FROM production_job_teams link JOIN teams team ON team.id = link.team_id
                         WHERE link.production_job_id = job.id), '[]') AS teamsJson
        FROM production_jobs job
        JOIN instructions instruction ON instruction.id = job.instruction_id
        LEFT JOIN teams origin_team ON origin_team.id = job.origin_team_id
        LEFT JOIN work_orders work_order ON work_order.id = job.work_order_id
        LEFT JOIN technician_labor ON technician_labor.production_job_id = job.id
        LEFT JOIN qc_labor ON qc_labor.production_job_id = job.id
        WHERE ${conditions.join(" AND ")}
      )
      SELECT * FROM job_labor WHERE ${selectedCondition}
      ORDER BY datetime(completedAt) DESC
    `).all(...params) as JobLaborRow[];
  }

  private activeLabor(filters: TimeAnalyticsFilters, from: string, to: string) {
    const conditions = ["datetime(event.endedAt) > datetime(event.startedAt)", "datetime(event.startedAt) <= datetime(?)", "datetime(event.endedAt) >= datetime(?)"];
    const params: unknown[] = [to, from];
    if (filters.assemblyId) {
      conditions.push("job.instruction_id = ?");
      params.push(filters.assemblyId);
    }
    if (filters.teamId) {
      conditions.push("job.origin_team_id = ?");
      params.push(filters.teamId);
    }
    if (filters.employeeId) {
      conditions.push("event.userId = ?");
      params.push(filters.employeeId);
    }
    if (filters.laborType !== "all") {
      conditions.push("event.laborType = ?");
      params.push(filters.laborType);
    }
    params.push(to, from);
    const row = this.db.prepare(`
      WITH labor_events AS (
        SELECT production_job_id AS jobId, technician_user_id AS userId, 'technician' AS laborType, started_at AS startedAt, ended_at AS endedAt
        FROM production_job_timing_intervals WHERE ended_at IS NOT NULL
        UNION ALL
        SELECT production_job_id, qc_user_id, CASE WHEN review_type = 'IPQC' THEN 'ipqc' ELSE 'final_qc' END, started_at, ended_at
        FROM qc_timing_intervals WHERE ended_at IS NOT NULL
      )
      SELECT CAST(coalesce(SUM(CASE WHEN event.laborType = 'technician' THEN
               strftime('%s', min(datetime(event.endedAt), datetime(?))) - strftime('%s', max(datetime(event.startedAt), datetime(?))) ELSE 0 END), 0) AS INTEGER) AS technicianSeconds,
             CAST(coalesce(SUM(CASE WHEN event.laborType <> 'technician' THEN
               strftime('%s', min(datetime(event.endedAt), datetime(?))) - strftime('%s', max(datetime(event.startedAt), datetime(?))) ELSE 0 END), 0) AS INTEGER) AS qcSeconds
      FROM labor_events event JOIN production_jobs job ON job.id = event.jobId
      WHERE ${conditions.join(" AND ")}
    `).get(to, from, to, from, ...params.slice(0, -2)) as { technicianSeconds: number; qcSeconds: number };
    return { technicianSeconds: Number(row.technicianSeconds), qcSeconds: Number(row.qcSeconds) };
  }

  private employeeRows(filters: TimeAnalyticsFilters, from: string, to: string) {
    const conditions = ["job.status = 'COMPLETE'", "job.completed_at IS NOT NULL", "datetime(job.completed_at) >= datetime(?)", "datetime(job.completed_at) <= datetime(?)", "datetime(event.endedAt) > datetime(event.startedAt)"];
    const params: unknown[] = [from, to];
    if (filters.assemblyId) { conditions.push("job.instruction_id = ?"); params.push(filters.assemblyId); }
    if (filters.teamId) { conditions.push("job.origin_team_id = ?"); params.push(filters.teamId); }
    if (filters.employeeId) { conditions.push("event.userId = ?"); params.push(filters.employeeId); }
    if (filters.laborType !== "all") { conditions.push("event.laborType = ?"); params.push(filters.laborType); }
    return this.db.prepare(`
      WITH labor_events AS (
        SELECT production_job_id AS jobId, technician_user_id AS userId, 'technician' AS laborType,
               started_at AS startedAt, ended_at AS endedAt
        FROM production_job_timing_intervals WHERE ended_at IS NOT NULL
        UNION ALL
        SELECT production_job_id, qc_user_id, CASE WHEN review_type = 'IPQC' THEN 'ipqc' ELSE 'final_qc' END,
               started_at, ended_at
        FROM qc_timing_intervals WHERE ended_at IS NOT NULL
      ),
      selected_events AS (
        SELECT event.*, CAST(strftime('%s', event.endedAt) AS INTEGER) - CAST(strftime('%s', event.startedAt) AS INTEGER) AS seconds
        FROM labor_events event JOIN production_jobs job ON job.id = event.jobId
        WHERE ${conditions.join(" AND ")}
      )
      SELECT user.id AS employeeId, user.display_name AS employeeName, user.role,
             (SELECT group_concat(team.name, '||') FROM user_teams membership JOIN teams team ON team.id = membership.team_id WHERE membership.user_id = user.id) AS teams,
             CAST(coalesce(SUM(CASE WHEN event.laborType = 'technician' THEN event.seconds ELSE 0 END), 0) AS INTEGER) AS technicianSeconds,
             CAST(coalesce(SUM(CASE WHEN event.laborType <> 'technician' THEN event.seconds ELSE 0 END), 0) AS INTEGER) AS qcSeconds,
             COUNT(DISTINCT event.jobId || ':' || event.laborType) AS activityCount
      FROM selected_events event JOIN users user ON user.id = event.userId
      GROUP BY user.id ORDER BY technicianSeconds + qcSeconds DESC, user.display_name
    `).all(...params) as EmployeeLaborRow[];
  }

  private qualityStatistics(filters: TimeAnalyticsFilters, from: string, to: string) {
    const completedConditions = [
      "job.status = 'COMPLETE'",
      "job.completed_at IS NOT NULL",
      "job.started_by_technician_id IS NOT NULL",
      "datetime(job.completed_at) >= datetime(?)",
      "datetime(job.completed_at) <= datetime(?)"
    ];
    const technicianParams: unknown[] = [from, to];
    if (filters.assemblyId) {
      completedConditions.push("job.instruction_id = ?");
      technicianParams.push(filters.assemblyId);
    }
    if (filters.teamId) {
      completedConditions.push("job.origin_team_id = ?");
      technicianParams.push(filters.teamId);
    }
    if (filters.employeeId) {
      completedConditions.push("job.started_by_technician_id = ?");
      technicianParams.push(filters.employeeId);
    }
    technicianParams.push(from, to);

    const technicianRows = this.db.prepare(`
      WITH completed_jobs AS (
        SELECT job.id, job.started_by_technician_id AS technicianId
        FROM production_jobs job
        WHERE ${completedConditions.join(" AND ")}
      ),
      failure_events AS (
        SELECT timing.production_job_id AS jobId,
               COUNT(*) AS totalFailures,
               SUM(CASE WHEN timing.review_type = 'IPQC' THEN 1 ELSE 0 END) AS ipqcFailures,
               SUM(CASE WHEN timing.review_type = 'QC' THEN 1 ELSE 0 END) AS finalQcFailures
        FROM qc_timing_intervals timing
        JOIN completed_jobs job ON job.id = timing.production_job_id
        WHERE timing.ended_at IS NOT NULL
          AND timing.end_reason = 'fail'
          AND datetime(timing.ended_at) >= datetime(?)
          AND datetime(timing.ended_at) <= datetime(?)
        GROUP BY timing.production_job_id
      ),
      technician_labor AS (
        SELECT timing.production_job_id AS jobId,
               SUM(CAST(strftime('%s', timing.ended_at) AS INTEGER) - CAST(strftime('%s', timing.started_at) AS INTEGER)) AS trackedSeconds
        FROM production_job_timing_intervals timing
        JOIN completed_jobs job ON job.id = timing.production_job_id AND job.technicianId = timing.technician_user_id
        WHERE timing.ended_at IS NOT NULL AND datetime(timing.ended_at) > datetime(timing.started_at)
        GROUP BY timing.production_job_id
      )
      SELECT user.id AS userId, user.display_name AS displayName,
             (SELECT group_concat(team.name, '||') FROM user_teams membership
              JOIN teams team ON team.id = membership.team_id WHERE membership.user_id = user.id) AS teams,
             COUNT(job.id) AS jobs,
             SUM(CASE WHEN coalesce(failure.totalFailures, 0) > 0 THEN 1 ELSE 0 END) AS failedJobs,
             SUM(coalesce(failure.totalFailures, 0)) AS totalFailures,
             SUM(coalesce(failure.ipqcFailures, 0)) AS ipqcFailures,
             SUM(coalesce(failure.finalQcFailures, 0)) AS finalQcFailures,
             SUM(coalesce(labor.trackedSeconds, 0)) AS trackedSeconds
      FROM completed_jobs job
      JOIN users user ON user.id = job.technicianId
      LEFT JOIN failure_events failure ON failure.jobId = job.id
      LEFT JOIN technician_labor labor ON labor.jobId = job.id
      GROUP BY user.id
      ORDER BY user.display_name
    `).all(...technicianParams) as TechnicianQualityRow[];

    const reviewConditions = [
      "timing.ended_at IS NOT NULL",
      "timing.end_reason IN ('pass', 'fail')",
      "datetime(timing.ended_at) >= datetime(?)",
      "datetime(timing.ended_at) <= datetime(?)"
    ];
    const qcParams: unknown[] = [from, to];
    if (filters.assemblyId) {
      reviewConditions.push("job.instruction_id = ?");
      qcParams.push(filters.assemblyId);
    }
    if (filters.teamId) {
      reviewConditions.push("job.origin_team_id = ?");
      qcParams.push(filters.teamId);
    }
    if (filters.employeeId) {
      reviewConditions.push("timing.qc_user_id = ?");
      qcParams.push(filters.employeeId);
    }
    const qcRows = this.db.prepare(`
      SELECT user.id AS userId, user.display_name AS displayName,
             COUNT(*) AS reviews,
             SUM(CASE WHEN timing.end_reason = 'pass' THEN 1 ELSE 0 END) AS passes,
             SUM(CASE WHEN timing.end_reason = 'fail' THEN 1 ELSE 0 END) AS fails,
             SUM(CASE WHEN timing.review_type = 'IPQC' AND timing.end_reason = 'pass' THEN 1 ELSE 0 END) AS ipqcPasses,
             SUM(CASE WHEN timing.review_type = 'IPQC' AND timing.end_reason = 'fail' THEN 1 ELSE 0 END) AS ipqcFails,
             SUM(CASE WHEN timing.review_type = 'QC' AND timing.end_reason = 'pass' THEN 1 ELSE 0 END) AS finalQcPasses,
             SUM(CASE WHEN timing.review_type = 'QC' AND timing.end_reason = 'fail' THEN 1 ELSE 0 END) AS finalQcFails,
             SUM(CASE WHEN datetime(timing.ended_at) > datetime(timing.started_at)
                      THEN CAST(strftime('%s', timing.ended_at) AS INTEGER) - CAST(strftime('%s', timing.started_at) AS INTEGER)
                      ELSE 0 END) AS trackedSeconds
      FROM qc_timing_intervals timing
      JOIN production_jobs job ON job.id = timing.production_job_id
      JOIN users user ON user.id = timing.qc_user_id
      WHERE ${reviewConditions.join(" AND ")}
      GROUP BY user.id
      ORDER BY user.display_name
    `).all(...qcParams) as QcOutcomeRow[];

    return {
      technicianQuality: technicianRows.map((row) => {
        const jobs = Number(row.jobs);
        const failedJobs = Number(row.failedJobs);
        const totalFailures = Number(row.totalFailures);
        const trackedSeconds = Number(row.trackedSeconds);
        return {
          userId: row.userId,
          displayName: row.displayName,
          teams: row.teams ? row.teams.split("||") : [],
          jobs,
          failedJobs,
          totalFailures,
          ipqcFailures: Number(row.ipqcFailures),
          finalQcFailures: Number(row.finalQcFailures),
          failRate: ratioPercent(failedJobs, jobs),
          failuresPerJob: jobs > 0 ? Math.round((totalFailures / jobs) * 100) / 100 : null,
          trackedSeconds,
          failsPerTrackedHour: trackedSeconds > 0 ? Math.round((totalFailures * 3600 / trackedSeconds) * 100) / 100 : null
        };
      }),
      qcOutcomes: qcRows.map((row) => {
        const reviews = Number(row.reviews);
        const passes = Number(row.passes);
        const fails = Number(row.fails);
        const trackedSeconds = Number(row.trackedSeconds);
        return {
          userId: row.userId,
          displayName: row.displayName,
          reviews,
          passes,
          fails,
          passRate: ratioPercent(passes, reviews),
          failRate: ratioPercent(fails, reviews),
          ipqcPasses: Number(row.ipqcPasses),
          ipqcFails: Number(row.ipqcFails),
          finalQcPasses: Number(row.finalQcPasses),
          finalQcFails: Number(row.finalQcFails),
          trackedSeconds,
          failsPerTrackedHour: trackedSeconds > 0 ? Math.round((fails * 3600 / trackedSeconds) * 100) / 100 : null
        };
      })
    };
  }

  private assemblyQuality(filters: TimeAnalyticsFilters, from: string, to: string) {
    const conditions = [
      "timing.ended_at IS NOT NULL",
      "timing.end_reason IN ('pass', 'fail')",
      "datetime(timing.ended_at) >= datetime(?)",
      "datetime(timing.ended_at) <= datetime(?)"
    ];
    const params: unknown[] = [from, to];
    if (filters.assemblyId) {
      conditions.push("job.instruction_id = ?");
      params.push(filters.assemblyId);
    }
    if (filters.teamId) {
      conditions.push("job.origin_team_id = ?");
      params.push(filters.teamId);
    }
    if (filters.laborType === "ipqc") conditions.push("timing.review_type = 'IPQC'");
    if (filters.laborType === "final_qc") conditions.push("timing.review_type = 'QC'");
    if (filters.employeeId) {
      if (filters.laborType === "technician") {
        conditions.push("job.started_by_technician_id = ?");
        params.push(filters.employeeId);
      } else if (filters.laborType === "ipqc" || filters.laborType === "final_qc") {
        conditions.push("timing.qc_user_id = ?");
        params.push(filters.employeeId);
      } else {
        conditions.push("(job.started_by_technician_id = ? OR timing.qc_user_id = ?)");
        params.push(filters.employeeId, filters.employeeId);
      }
    }
    const rows = this.db.prepare(`
      SELECT job.instruction_id AS instructionId,
             SUM(CASE WHEN timing.end_reason = 'pass' THEN 1 ELSE 0 END) AS passes,
             SUM(CASE WHEN timing.end_reason = 'fail' THEN 1 ELSE 0 END) AS fails,
             SUM(CASE WHEN timing.review_type = 'IPQC' AND timing.end_reason = 'pass' THEN 1 ELSE 0 END) AS ipqcPasses,
             SUM(CASE WHEN timing.review_type = 'IPQC' AND timing.end_reason = 'fail' THEN 1 ELSE 0 END) AS ipqcFails,
             SUM(CASE WHEN timing.review_type = 'QC' AND timing.end_reason = 'pass' THEN 1 ELSE 0 END) AS finalQcPasses,
             SUM(CASE WHEN timing.review_type = 'QC' AND timing.end_reason = 'fail' THEN 1 ELSE 0 END) AS finalQcFails
      FROM qc_timing_intervals timing
      JOIN production_jobs job ON job.id = timing.production_job_id
      WHERE ${conditions.join(" AND ")}
      GROUP BY job.instruction_id
    `).all(...params) as AssemblyQualityRow[];
    return new Map(rows.map((row) => {
      const passes = Number(row.passes);
      const fails = Number(row.fails);
      const totalReviews = passes + fails;
      return [row.instructionId, {
        passes,
        fails,
        totalReviews,
        passRate: ratioPercent(passes, totalReviews),
        passFailRatio: { passes, fails },
        ipqc: { passes: Number(row.ipqcPasses), fails: Number(row.ipqcFails) },
        finalQc: { passes: Number(row.finalQcPasses), fails: Number(row.finalQcFails) }
      }];
    }));
  }

  qualityForAssembly(instructionId: string, from: string, to: string): TimeAssemblyQuality {
    return this.assemblyQuality({ range: "all", assemblyId: instructionId, laborType: "all" }, from, to).get(instructionId) ?? {
      passes: 0,
      fails: 0,
      totalReviews: 0,
      passRate: null,
      passFailRatio: { passes: 0, fails: 0 },
      ipqc: { passes: 0, fails: 0 },
      finalQc: { passes: 0, fails: 0 }
    };
  }

  private options() {
    const assemblies = this.db.prepare("SELECT id, part_number AS assemblyNumber, title AS name FROM instructions WHERE archived_at IS NULL ORDER BY part_number").all() as TimeDashboardAnalytics["options"]["assemblies"];
    const teams = this.db.prepare("SELECT id, name FROM teams WHERE active = 1 ORDER BY name").all() as TimeDashboardAnalytics["options"]["teams"];
    const employees = this.db.prepare("SELECT id, display_name AS name, role FROM users WHERE active = 1 AND role IN ('technician', 'core_technician', 'qc') ORDER BY display_name").all() as TimeDashboardAnalytics["options"]["employees"];
    return { assemblies, teams, employees };
  }

  dashboard(filters: TimeAnalyticsFilters, now = new Date()): TimeDashboardAnalytics {
    const range = resolveRange(filters.range, now);
    const currentRows = this.completedJobRows(filters, range.from, range.to);
    const previousRows = range.comparisonAvailable ? this.completedJobRows(filters, range.previousFrom!, range.previousTo!) : [];
    const current = currentRows.map((row) => ({ row, labor: selectedLabor(row, filters.laborType) }));
    const previous = previousRows.map((row) => ({ row, labor: selectedLabor(row, filters.laborType) }));
    const active = this.activeLabor(filters, range.from, range.to);
    const qualityStatistics = this.qualityStatistics(filters, range.from, range.to);
    const qualityByAssembly = this.assemblyQuality(filters, range.from, range.to);
    const reviewDecisionCount = [...qualityByAssembly.values()].reduce((sum, quality) => sum + quality.totalReviews, 0);

    const previousByAssembly = new Map<string, number[]>();
    for (const item of previous) previousByAssembly.set(item.row.instructionId, [...(previousByAssembly.get(item.row.instructionId) ?? []), item.labor.totalSeconds]);
    const assemblyGroups = new Map<string, typeof current>();
    for (const item of current) assemblyGroups.set(item.row.instructionId, [...(assemblyGroups.get(item.row.instructionId) ?? []), item]);
    const assemblyPerformance = [...assemblyGroups.values()].map((items) => {
      const first = items[0].row;
      const currentAverage = average(items.map((item) => item.labor.totalSeconds));
      const priorAverage = average(previousByAssembly.get(first.instructionId) ?? []);
      const quality = qualityByAssembly.get(first.instructionId) ?? {
        passes: 0,
        fails: 0,
        totalReviews: 0,
        passRate: null,
        passFailRatio: { passes: 0, fails: 0 },
        ipqc: { passes: 0, fails: 0 },
        finalQc: { passes: 0, fails: 0 }
      };
      return {
        instructionId: first.instructionId,
        assemblyNumber: first.assemblyNumber,
        instructionName: first.instructionName,
        sampleCount: items.length,
        averageTechnicianSeconds: average(items.map((item) => item.labor.technicianSeconds)),
        averageIpqcSeconds: average(items.map((item) => item.labor.ipqcSeconds)),
        averageFinalQcSeconds: average(items.map((item) => item.labor.finalQcSeconds)),
        averageQcSeconds: average(items.map((item) => item.labor.qcSeconds)),
        averageTotalSeconds: currentAverage,
        totalLaborSeconds: items.reduce((sum, item) => sum + item.labor.totalSeconds, 0),
        trendPercent: currentAverage !== null && priorAverage !== null ? percentChange(currentAverage, priorAverage) : null,
        quality
      };
    }).sort((left, right) => right.totalLaborSeconds - left.totalLaborSeconds);

    const trendGroups = new Map<string, { label: string; items: typeof current }>();
    for (const item of current) {
      const bucket = bucketFor(item.row.completedAt, range.bucket);
      const group = trendGroups.get(bucket.key) ?? { label: bucket.label, items: [] };
      group.items.push(item);
      trendGroups.set(bucket.key, group);
    }
    const trend = [...trendGroups.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([key, group]) => ({
      key,
      label: group.label,
      sampleCount: group.items.length,
      technicianSeconds: average(group.items.map((item) => item.labor.technicianSeconds)) ?? 0,
      qcSeconds: average(group.items.map((item) => item.labor.qcSeconds)) ?? 0,
      totalSeconds: average(group.items.map((item) => item.labor.totalSeconds)) ?? 0
    }));

    const histogram = [
      { label: "<20m", min: 0, max: 1200 }, { label: "20–30m", min: 1200, max: 1800 },
      { label: "30–40m", min: 1800, max: 2400 }, { label: "40–50m", min: 2400, max: 3000 },
      { label: "50–60m", min: 3000, max: 3600 }, { label: "60–90m", min: 3600, max: 5400 },
      { label: "90m+", min: 5400, max: Number.POSITIVE_INFINITY }
    ];
    const distribution = histogram.map((bucket) => ({ label: bucket.label, count: current.filter((item) => item.labor.totalSeconds >= bucket.min && item.labor.totalSeconds < bucket.max).length }));

    const teamGroups = new Map<string, { name: string; totals: number[] }>();
    for (const item of current) {
      const team = item.row.originTeamId && item.row.originTeamName
        ? { id: item.row.originTeamId, name: item.row.originTeamName }
        : { id: "shared-unattributed", name: "Shared / Unattributed" };
      const group = teamGroups.get(team.id) ?? { name: team.name, totals: [] };
      group.totals.push(item.labor.totalSeconds);
      teamGroups.set(team.id, group);
    }
    const teamPerformance = [...teamGroups.entries()].map(([teamId, group]) => ({ teamId, teamName: group.name, sampleCount: group.totals.length, averageTotalSeconds: average(group.totals), totalLaborSeconds: group.totals.reduce((sum, value) => sum + value, 0) })).sort((left, right) => right.totalLaborSeconds - left.totalLaborSeconds);

    const ipqcRows = current.filter((item) => item.labor.ipqcSeconds > 0);
    const finalQcRows = current.filter((item) => item.labor.finalQcSeconds > 0);
    const employeeSummary = this.employeeRows(filters, range.from, range.to).map((row) => ({
      employeeId: row.employeeId,
      employeeName: row.employeeName,
      role: row.role,
      teams: row.teams ? row.teams.split("||") : [],
      activeLaborSeconds: Number(row.technicianSeconds) + Number(row.qcSeconds),
      technicianSeconds: Number(row.technicianSeconds),
      qcSeconds: Number(row.qcSeconds),
      activityCount: Number(row.activityCount),
      averageActiveSeconds: Number(row.activityCount) > 0 ? Math.round((Number(row.technicianSeconds) + Number(row.qcSeconds)) / Number(row.activityCount)) : null
    }));

    const invalidIntervalCount = Number((this.db.prepare(`
      SELECT (SELECT COUNT(*) FROM production_job_timing_intervals WHERE ended_at IS NOT NULL AND datetime(ended_at) <= datetime(started_at)) +
             (SELECT COUNT(*) FROM qc_timing_intervals WHERE ended_at IS NOT NULL AND datetime(ended_at) <= datetime(started_at)) AS count
    `).get() as { count: number }).count);

    const technicianValues = current.map((item) => item.labor.technicianSeconds);
    const qcValues = current.map((item) => item.labor.qcSeconds);
    const totalValues = current.map((item) => item.labor.totalSeconds);
    const qcByAssembly = assemblyPerformance.map((assembly) => ({
      instructionId: assembly.instructionId,
      assemblyNumber: assembly.assemblyNumber,
      instructionName: assembly.instructionName,
      ipqcSeconds: assembly.averageIpqcSeconds,
      finalQcSeconds: assembly.averageFinalQcSeconds,
      ipqcSampleCount: assemblyGroups.get(assembly.instructionId)!.filter((item) => item.labor.ipqcSeconds > 0).length,
      finalQcSampleCount: assemblyGroups.get(assembly.instructionId)!.filter((item) => item.labor.finalQcSeconds > 0).length
    }));

    return {
      generatedAt: iso(now),
      range: { from: range.from, to: range.to, bucket: range.bucket, comparisonAvailable: range.comparisonAvailable },
      options: this.options(),
      summary: {
        sampleCount: current.length,
        averageTechnicianSeconds: average(technicianValues),
        averageQcSeconds: average(qcValues),
        averageTotalSeconds: average(totalValues),
        completedJobs: current.length,
        completedJobsChangePercent: range.comparisonAvailable ? percentChange(current.length, previous.length) : null,
        activeTechnicianSeconds: active.technicianSeconds,
        activeQcSeconds: active.qcSeconds,
        activeLaborSeconds: active.technicianSeconds + active.qcSeconds
      },
      trend,
      assemblyPerformance,
      distribution,
      teamPerformance,
      qcPerformance: {
        averageIpqcSeconds: average(ipqcRows.map((item) => item.labor.ipqcSeconds)),
        averageFinalQcSeconds: average(finalQcRows.map((item) => item.labor.finalQcSeconds)),
        ipqcSampleCount: ipqcRows.length,
        finalQcSampleCount: finalQcRows.length,
        reviewsCompleted: reviewDecisionCount,
        activeQcSeconds: active.qcSeconds
      },
      qcByAssembly,
      technicianQuality: qualityStatistics.technicianQuality,
      qcOutcomes: qualityStatistics.qcOutcomes,
      employeeSummary,
      recentCompletedJobs: current.slice(0, 15).map(({ row, labor }) => ({
        jobId: row.jobId,
        workOrderNumber: row.workOrderNumber,
        instructionId: row.instructionId,
        assemblyNumber: row.assemblyNumber,
        instructionName: row.instructionName,
        technicianName: row.technicianName,
        technicianSeconds: labor.technicianSeconds,
        qcReviewerName: row.qcReviewerName,
        qcSeconds: labor.qcSeconds,
        totalSeconds: labor.totalSeconds,
        completedAt: row.completedAt
      })),
      invalidIntervalCount
    };
  }
}
