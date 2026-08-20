import React, { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  Alert,
  Button,
  Chip,
  CircularProgress,
  FormControl,
  InputLabel,
  MenuItem,
  Select,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TextField,
  Typography
} from "@mui/material";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip as ChartTooltip,
  XAxis,
  YAxis
} from "recharts";
import { Activity, ArrowLeft, CheckCircle2, ClipboardCheck, Clock3, RefreshCw, RotateCcw, Timer } from "lucide-react";
import { AppCard, AppEmptyState, AppSection, DataTableShell, PageContent, PageHeader, PageLayout } from "../components/PageLayout";
import type { AssemblyTimeDetail, PageTimeSummaryRow, TimeAnalyticsLaborType, TimeAnalyticsRange, TimeAssemblyAnalytics, TimeAssemblyQuality, TimeDashboardAnalytics } from "../types/domain";
import { api } from "../services/api";
import { formatDate } from "../utils/dateFormat";
import { timeAssemblyDetailHref, timeDashboardFiltersFromUrl, timeDashboardHref } from "./timeDashboardRoute";

const TECH_COLOR = "#5F6772";
const QC_COLOR = "#2F6FB5";
const TOTAL_COLOR = "#D96A22";
const TABLE_PAGE_SIZE = 5;

type AssemblySort = "assembly" | "builds" | "average" | "total" | "trend";

export function instructionHref(assemblyNumber: string) {
  return `/instructions/${encodeURIComponent(assemblyNumber)}`;
}

function productionJobHref(jobId: string) {
  return `/technician/jobs/${encodeURIComponent(jobId)}?from=production`;
}

export function formatAnalyticsDuration(seconds: number | null | undefined, _total = false) {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return "—";
  const whole = Math.max(0, Math.round(seconds));
  const rawHours = Math.floor(whole / 3600);
  if (rawHours > 0) {
    const totalMinutes = rawHours > 10 ? Math.round(whole / 60) : Math.floor(whole / 60);
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    return `${hours}h ${String(minutes).padStart(2, "0")}m`;
  }
  const minutes = Math.floor(whole / 60);
  const remainder = whole % 60;
  if (minutes > 0) return `${minutes}m ${String(remainder).padStart(2, "0")}s`;
  return `${remainder}s`;
}

function formatSampledDuration(seconds: number | null | undefined, sampleCount: number) {
  return sampleCount > 0 ? formatAnalyticsDuration(seconds) : "—";
}

function axisDuration(seconds: number) {
  if (seconds >= 3600) return `${Math.round(seconds / 360) / 10}h`;
  if (seconds < 60) return `${Math.round(seconds)}s`;
  return `${Math.round(seconds / 60)}m`;
}

function roleLabel(role: string) {
  return role.replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function relativeRefresh(value: string) {
  const minutes = Math.max(0, Math.floor((Date.now() - new Date(value).getTime()) / 60_000));
  return minutes < 1 ? "just now" : `${minutes} min ago`;
}

function formatQualityRate(value: number | null) {
  return value === null ? "—" : `${value.toFixed(1)}%`;
}

export function normalizeAssemblyQuality(quality: Partial<TimeAssemblyQuality> | null | undefined): TimeAssemblyQuality {
  const passes = Number.isFinite(quality?.passes) ? Math.max(0, Number(quality?.passes)) : 0;
  const fails = Number.isFinite(quality?.fails) ? Math.max(0, Number(quality?.fails)) : 0;
  const totalReviews = passes + fails;
  return {
    passes,
    fails,
    totalReviews,
    passRate: totalReviews > 0 ? Math.round((passes / totalReviews) * 1000) / 10 : null,
    passFailRatio: { passes, fails },
    ipqc: { passes: Number(quality?.ipqc?.passes ?? 0), fails: Number(quality?.ipqc?.fails ?? 0) },
    finalQc: { passes: Number(quality?.finalQc?.passes ?? 0), fails: Number(quality?.finalQc?.fails ?? 0) }
  };
}

export function formatPassFailRatio(quality: Partial<TimeAssemblyQuality> | null | undefined) {
  const normalized = normalizeAssemblyQuality(quality);
  return normalized.totalReviews > 0 ? `${normalized.passes} : ${normalized.fails}` : "—";
}

function formatFailuresPerJob(value: number | null) {
  return value === null ? "—" : value.toFixed(2);
}

function formatFailsPerHour(value: number | null) {
  return value === null ? "—" : value.toFixed(2);
}

function noMetric(value: number | null | undefined, laborType: TimeAnalyticsLaborType, category: "technician" | "qc" | "total" = "total") {
  if (category === "technician" && !["all", "technician"].includes(laborType)) return "—";
  if (category === "qc" && !["all", "ipqc", "final_qc"].includes(laborType)) return "—";
  return formatAnalyticsDuration(value);
}

export function TimeDashboard({ detailAssemblyId, onReturn: _onReturn }: { detailAssemblyId?: string | null; onReturn: () => void }) {
  return detailAssemblyId ? <AssemblyTimeDetailPage instructionId={detailAssemblyId} /> : <TimeDashboardOverview />;
}

function TimeDashboardOverview() {
  const initialFilters = useMemo(() => timeDashboardFiltersFromUrl(), []);
  const [range, setRange] = useState<TimeAnalyticsRange>(initialFilters.range);
  const [assemblyId, setAssemblyId] = useState(initialFilters.assemblyId);
  const [teamId, setTeamId] = useState(initialFilters.teamId);
  const [employeeId, setEmployeeId] = useState(initialFilters.employeeId);
  const [laborType, setLaborType] = useState<TimeAnalyticsLaborType>(initialFilters.laborType);
  const [data, setData] = useState<TimeDashboardAnalytics | null>(null);
  const [assemblySearch, setAssemblySearch] = useState("");
  const [assemblyPage, setAssemblyPage] = useState(0);
  const [technicianSearch, setTechnicianSearch] = useState("");
  const [technicianPage, setTechnicianPage] = useState(0);
  const [qcSearch, setQcSearch] = useState("");
  const [qcPage, setQcPage] = useState(0);
  const [employeeSearch, setEmployeeSearch] = useState("");
  const [employeePage, setEmployeePage] = useState(0);
  const [recentSearch, setRecentSearch] = useState("");
  const [recentPage, setRecentPage] = useState(0);
  const [assemblySort, setAssemblySort] = useState<AssemblySort>("total");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const params = useMemo(() => {
    const query = new URLSearchParams({ range, laborType });
    if (assemblyId) query.set("assemblyId", assemblyId);
    if (teamId) query.set("teamId", teamId);
    if (employeeId) query.set("employeeId", employeeId);
    return query;
  }, [range, assemblyId, teamId, employeeId, laborType]);

  async function load() {
    setLoading(true);
    setError("");
    try {
      setData(await api.timeAnalytics(params));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to load labor analytics.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void load(); }, [params.toString()]);

  useEffect(() => {
    if (window.location.pathname !== "/engineering") return;
    const next = timeDashboardHref({ range, assemblyId, teamId, employeeId, laborType });
    if (`${window.location.pathname}${window.location.search}` !== next) window.history.replaceState(null, "", next);
  }, [range, assemblyId, teamId, employeeId, laborType]);

  function resetFilters() {
    setRange("90d");
    setAssemblyId("");
    setTeamId("");
    setEmployeeId("");
    setLaborType("all");
  }

  function openAssemblyDetail(row: TimeAssemblyAnalytics) {
    const next = timeAssemblyDetailHref(row.instructionId, { range, assemblyId, teamId, employeeId, laborType }, data?.range);
    window.history.pushState(null, "", next);
    window.dispatchEvent(new PopStateEvent("popstate"));
  }

  const assemblyRows = useMemo(() => {
    const search = assemblySearch.trim().toLowerCase();
    const rows = (data?.assemblyPerformance ?? []).filter((row) => !search || `${row.assemblyNumber} ${row.instructionName}`.toLowerCase().includes(search));
    return [...rows].sort((left, right) => {
      if (assemblySort === "assembly") return left.assemblyNumber.localeCompare(right.assemblyNumber);
      if (assemblySort === "builds") return right.sampleCount - left.sampleCount;
      if (assemblySort === "average") return (right.averageTotalSeconds ?? -1) - (left.averageTotalSeconds ?? -1);
      if (assemblySort === "trend") return (right.trendPercent ?? -Infinity) - (left.trendPercent ?? -Infinity);
      return right.totalLaborSeconds - left.totalLaborSeconds;
    });
  }, [data?.assemblyPerformance, assemblySearch, assemblySort]);

  const technicianRows = useMemo(() => {
    const search = technicianSearch.trim().toLowerCase();
    return (data?.technicianQuality ?? []).filter((row) => !search || `${row.displayName} ${row.teams.join(" ")}`.toLowerCase().includes(search));
  }, [data?.technicianQuality, technicianSearch]);
  const qcRows = useMemo(() => {
    const search = qcSearch.trim().toLowerCase();
    return (data?.qcOutcomes ?? []).filter((row) => !search || row.displayName.toLowerCase().includes(search));
  }, [data?.qcOutcomes, qcSearch]);
  const employeeRows = useMemo(() => {
    const search = employeeSearch.trim().toLowerCase();
    return (data?.employeeSummary ?? []).filter((row) => !search || `${row.employeeName} ${roleLabel(row.role)} ${row.teams.join(" ")}`.toLowerCase().includes(search));
  }, [data?.employeeSummary, employeeSearch]);
  const recentRows = useMemo(() => {
    const search = recentSearch.trim().toLowerCase();
    return (data?.recentCompletedJobs ?? []).filter((row) => !search || `${row.workOrderNumber ?? ""} ${row.assemblyNumber} ${row.instructionName} ${row.technicianName ?? ""} ${row.qcReviewerName ?? ""}`.toLowerCase().includes(search));
  }, [data?.recentCompletedJobs, recentSearch]);

  const visibleAssemblyRows = pagedRows(assemblyRows, assemblyPage);
  const visibleTechnicianRows = pagedRows(technicianRows, technicianPage);
  const visibleQcRows = pagedRows(qcRows, qcPage);
  const visibleEmployeeRows = pagedRows(employeeRows, employeePage);
  const visibleRecentRows = pagedRows(recentRows, recentPage);

  const distributionData = data ? [
    { name: "Technician", value: data.summary.activeTechnicianSeconds, color: TECH_COLOR },
    { name: "QC", value: data.summary.activeQcSeconds, color: QC_COLOR }
  ] : [];
  const activeFilterCount = Number(range !== "90d") + Number(Boolean(assemblyId)) + Number(Boolean(teamId)) + Number(Boolean(employeeId)) + Number(laborType !== "all");

  return (
    <PageLayout>
      <PageHeader
        title="Time Dashboard"
        description="Active production and QC labor analytics"
        actions={data && <div className="time-refresh"><span>Data refreshed: {relativeRefresh(data.generatedAt)}</span><Button aria-label="Refresh analytics" size="small" onClick={() => void load()} disabled={loading}><RefreshCw size={16} /></Button></div>}
      />
      <PageContent>
        {error && <Alert severity="error" onClose={() => setError("")}>{error}</Alert>}
        <AppCard className="time-filter-card">
          <div className="time-filter-grid">
            <FilterSelect label="Date Range" value={range} active={range !== "90d"} onChange={(value) => setRange(value as TimeAnalyticsRange)} options={[
              ["7d", "Last 7 Days"], ["30d", "Last 30 Days"], ["90d", "Last 90 Days"], ["6m", "Last 6 Months"], ["12m", "Last 12 Months"], ["all", "All Time"]
            ]} />
            <FilterSelect label="Assembly" value={assemblyId} active={Boolean(assemblyId)} onChange={setAssemblyId} options={[["", "All Assemblies"], ...(data?.options.assemblies.map((item) => [item.id, `${item.assemblyNumber} — ${item.name}`]) ?? [])]} />
            <FilterSelect label="Team" value={teamId} active={Boolean(teamId)} onChange={setTeamId} options={[["", "All Teams"], ...(data?.options.teams.map((item) => [item.id, item.name]) ?? [])]} />
            <FilterSelect label="Employee" value={employeeId} active={Boolean(employeeId)} onChange={setEmployeeId} options={[["", "All Employees"], ...(data?.options.employees.map((item) => [item.id, item.name]) ?? [])]} />
            <FilterSelect label="Labor Type" value={laborType} active={laborType !== "all"} onChange={(value) => setLaborType(value as TimeAnalyticsLaborType)} options={[["all", "All Labor"], ["technician", "Technician"], ["ipqc", "IPQC"], ["final_qc", "Final QC"]]} />
            <Button className="time-reset-button" variant="text" startIcon={<RotateCcw size={15} />} onClick={resetFilters} disabled={activeFilterCount === 0}>Reset filters</Button>
          </div>
        </AppCard>

        {loading && !data ? <AppEmptyState title="Loading labor analytics…" /> : data?.summary.sampleCount === 0 ? (
          <AppEmptyState title="No completed jobs match these filters" description="Try a broader date range or remove a filter." actions={activeFilterCount ? <Button onClick={resetFilters}>Reset filters</Button> : undefined} />
        ) : data ? (
          <>
            <div className="time-kpi-grid">
              <MetricCard icon={<Clock3 />} label="AVG TECH LABOR" value={noMetric(data.summary.averageTechnicianSeconds, laborType, "technician")} secondary={`${data.summary.sampleCount} completed jobs`} />
              <MetricCard icon={<ClipboardCheck />} label="AVG QC LABOR" value={data.qcPerformance.reviewsCompleted > 0 ? noMetric(data.summary.averageQcSeconds, laborType, "qc") : "—"} secondary={data.qcPerformance.reviewsCompleted > 0 ? `${data.summary.sampleCount} completed jobs` : "No QC data"} />
              <MetricCard icon={<Timer />} label="AVG TOTAL LABOR" value={formatAnalyticsDuration(data.summary.averageTotalSeconds)} secondary={`${data.summary.sampleCount} completed jobs`} />
              <MetricCard icon={<CheckCircle2 />} label="COMPLETED JOBS" value={String(data.summary.completedJobs)} secondary={data.summary.completedJobsChangePercent === null ? "Selected period" : `${data.summary.completedJobsChangePercent >= 0 ? "+" : ""}${data.summary.completedJobsChangePercent}% vs previous period`} />
              <MetricCard icon={<Activity />} label="ACTIVE LABOR LOGGED" value={formatAnalyticsDuration(data.summary.activeLaborSeconds, true)} secondary={`Tech ${formatAnalyticsDuration(data.summary.activeTechnicianSeconds, true)} · QC ${formatAnalyticsDuration(data.summary.activeQcSeconds, true)}`} />
            </div>

            <div className="time-primary-grid">
              <AppSection className="time-chart-card" title="Average Build Labor Over Time" description="Completed assembly jobs">
                {data.trend.length < 2 ? <LowDataState title="More completed jobs are needed to establish a labor trend.">
                  {data.trend[0] && <div className="time-low-data-sample"><span>Current sample</span><strong>{data.trend[0].label}</strong><b>{formatAnalyticsDuration(data.trend[0].totalSeconds)} total labor</b><small>{data.trend[0].sampleCount} completed {data.trend[0].sampleCount === 1 ? "job" : "jobs"}</small></div>}
                </LowDataState> : <div className="time-chart-large">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={data.trend} margin={{ top: 8, right: 18, left: 8, bottom: 0 }}>
                      <CartesianGrid stroke="#E7E9EC" vertical={false} />
                      <XAxis dataKey="label" tickLine={false} axisLine={false} fontSize={12} />
                      <YAxis tickFormatter={axisDuration} tickLine={false} axisLine={false} width={48} fontSize={12} />
                      <ChartTooltip content={<LaborTooltip />} />
                      <Legend />
                      <Line name="Technician" dataKey="technicianSeconds" stroke={TECH_COLOR} strokeWidth={2} dot={{ r: 2 }} activeDot={{ r: 4 }} />
                      <Line name="QC" dataKey="qcSeconds" stroke={QC_COLOR} strokeWidth={2} dot={{ r: 2 }} activeDot={{ r: 4 }} />
                      <Line name="Total Labor" dataKey="totalSeconds" stroke={TOTAL_COLOR} strokeWidth={2.5} dot={{ r: 3 }} activeDot={{ r: 5 }} />
                    </LineChart>
                  </ResponsiveContainer>
                </div>}
              </AppSection>

              <AppSection className="time-chart-card" title="Labor Distribution" description="Active labor captured in the selected period" actions={<Button size="small" variant="text" href="#qc-performance">View details</Button>}>
                <div className="time-donut-layout">
                  <div className="time-donut-chart">
                    <ResponsiveContainer width="100%" height="100%">
                      <PieChart>
                        <Pie data={distributionData} dataKey="value" nameKey="name" innerRadius="62%" outerRadius="86%" paddingAngle={1}>
                          {distributionData.map((item) => <Cell key={item.name} fill={item.color} />)}
                        </Pie>
                        <ChartTooltip formatter={(value) => formatAnalyticsDuration(Number(value), true)} />
                      </PieChart>
                    </ResponsiveContainer>
                    <div className="time-donut-center"><strong>{formatAnalyticsDuration(data.summary.activeLaborSeconds, true)}</strong><span>Total Labor</span></div>
                  </div>
                  <div className="time-donut-legend">
                    {distributionData.map((item) => {
                      const percent = data.summary.activeLaborSeconds ? Math.round(item.value / data.summary.activeLaborSeconds * 100) : 0;
                      return <div key={item.name}><span className="time-legend-dot" style={{ backgroundColor: item.color }} /><strong>{item.name}</strong><span>{formatAnalyticsDuration(item.value, true)} · {percent}%</span></div>;
                    })}
                  </div>
                </div>
              </AppSection>
            </div>

            <AppSection title="Assembly Performance" actions={<SearchField label="Search assemblies" value={assemblySearch} onChange={(value) => { setAssemblySearch(value); setAssemblyPage(0); }} />}>
              <DataTableShell className="time-assembly-table">
                <TableContainer>
                  <Table size="small">
                    <TableHead><TableRow>
                      <SortableHeader label="Assembly" selected={assemblySort === "assembly"} onClick={() => setAssemblySort("assembly")} />
                      <SortableHeader label="Builds" selected={assemblySort === "builds"} onClick={() => setAssemblySort("builds")} />
                      <SortableHeader label="Avg Total" selected={assemblySort === "average"} onClick={() => setAssemblySort("average")} />
                      <TableCell>Avg Tech</TableCell><TableCell>Avg QC</TableCell>
                      <SortableHeader label="Total Labor" selected={assemblySort === "total"} onClick={() => setAssemblySort("total")} />
                      <SortableHeader label="Trend" selected={assemblySort === "trend"} onClick={() => setAssemblySort("trend")} />
                      <TableCell className="time-detail-column">Avg IPQC</TableCell><TableCell className="time-detail-column">Avg Final QC</TableCell>
                      <TableCell align="right">Actions</TableCell>
                    </TableRow></TableHead>
                    <TableBody>{visibleAssemblyRows.map((row) => <AssemblyRow key={row.instructionId} row={row} onViewMore={openAssemblyDetail} />)}</TableBody>
                  </Table>
                </TableContainer>
                <TablePager count={assemblyRows.length} page={assemblyPage} onPageChange={setAssemblyPage} />
              </DataTableShell>
            </AppSection>

            <div className="time-secondary-grid">
              <AppSection className="time-chart-card" title="Build Time Distribution" description="Completed jobs by total active labor">
                {data.summary.sampleCount < 5 ? <LowDataState title="More completed builds are needed to show build-time consistency."><div className="time-low-data-sample"><strong>{data.summary.sampleCount} completed {data.summary.sampleCount === 1 ? "build" : "builds"}</strong><b>{formatAnalyticsDuration(data.summary.averageTotalSeconds)}</b></div></LowDataState> : <div className="time-chart-medium"><ResponsiveContainer width="100%" height="100%"><BarChart data={data.distribution}><CartesianGrid stroke="#E7E9EC" vertical={false} /><XAxis dataKey="label" tickLine={false} axisLine={false} fontSize={12} /><YAxis allowDecimals={false} tickLine={false} axisLine={false} width={32} /><ChartTooltip /><Bar dataKey="count" name="Completed Jobs" fill={TOTAL_COLOR} radius={[4, 4, 0, 0]} /></BarChart></ResponsiveContainer></div>}
              </AppSection>
              <AppSection className="time-chart-card" title="Labor by Team" description="Average total labor with completed-job sample size">
                {data.teamPerformance.length === 0 ? <LowDataState title="No team-level labor data is available for the selected filters." /> : data.teamPerformance.length === 1 ? <div className="time-team-summary"><strong>{data.teamPerformance[0].teamName}</strong><span>Avg Total Labor</span><b>{formatAnalyticsDuration(data.teamPerformance[0].averageTotalSeconds)}</b><small>{data.teamPerformance[0].sampleCount} completed {data.teamPerformance[0].sampleCount === 1 ? "job" : "jobs"}</small></div> : <div className="time-chart-medium"><ResponsiveContainer width="100%" height="100%"><BarChart data={data.teamPerformance} layout="vertical" margin={{ left: 16, right: 24 }}><CartesianGrid stroke="#E7E9EC" horizontal={false} /><XAxis type="number" tickFormatter={axisDuration} tickLine={false} axisLine={false} /><YAxis type="category" dataKey="teamName" width={90} tickLine={false} axisLine={false} /><ChartTooltip content={<TeamTooltip />} /><Bar dataKey="averageTotalSeconds" name="Average Total Labor" fill={TECH_COLOR} radius={[0, 4, 4, 0]} /></BarChart></ResponsiveContainer></div>}
              </AppSection>
            </div>

            <section id="qc-performance">
              <AppSection title="QC Performance">
                <div className="time-qc-kpis">
                  <MiniMetric label="AVG IPQC TIME" value={formatSampledDuration(data.qcPerformance.averageIpqcSeconds, data.qcPerformance.ipqcSampleCount)} sample={data.qcPerformance.ipqcSampleCount ? `${data.qcPerformance.ipqcSampleCount} reviews` : "No data"} />
                  <MiniMetric label="AVG FINAL QC TIME" value={formatSampledDuration(data.qcPerformance.averageFinalQcSeconds, data.qcPerformance.finalQcSampleCount)} sample={data.qcPerformance.finalQcSampleCount ? `${data.qcPerformance.finalQcSampleCount} reviews` : "No data"} />
                  <MiniMetric label="REVIEWS COMPLETED" value={String(data.qcPerformance.reviewsCompleted)} sample="IPQC and Final QC" />
                  <MiniMetric label="QC ACTIVE LABOR" value={data.qcPerformance.activeQcSeconds > 0 ? formatAnalyticsDuration(data.qcPerformance.activeQcSeconds, true) : "—"} sample={data.qcPerformance.activeQcSeconds > 0 ? "Selected period" : "No data"} />
                </div>
                {data.qcPerformance.reviewsCompleted === 0 ? <AppEmptyState title="No completed QC reviews in this period" description="QC timing analytics will appear here after IPQC or final QC reviews are completed." /> : <div className="time-chart-medium time-qc-chart"><ResponsiveContainer width="100%" height="100%"><BarChart data={data.qcByAssembly} margin={{ top: 8, left: 28, right: 12, bottom: 30 }}><CartesianGrid stroke="#E7E9EC" vertical={false} /><XAxis dataKey="assemblyNumber" tickLine={false} axisLine={false} fontSize={11} label={{ value: "Assembly", position: "insideBottom", offset: -18 }} /><YAxis tickFormatter={axisDuration} tickLine={false} axisLine={false} width={62} label={{ value: "Avg QC time", angle: -90, position: "insideLeft" }} /><ChartTooltip content={<QcTooltip />} /><Legend verticalAlign="top" align="right" height={28} /><Bar dataKey="ipqcSeconds" name="IPQC" fill={QC_COLOR} radius={[3, 3, 0, 0]} /><Bar dataKey="finalQcSeconds" name="Final QC" fill={TOTAL_COLOR} radius={[3, 3, 0, 0]} /></BarChart></ResponsiveContainer></div>}
              </AppSection>
            </section>

            <AppSection title="Quality Statistics">
              <div className="time-secondary-grid time-quality-grid">
                <AppSection className="time-chart-card time-quality-card" title="Technician Quality" actions={<SearchField label="Search technicians" value={technicianSearch} onChange={(value) => { setTechnicianSearch(value); setTechnicianPage(0); }} />}>
                  {technicianRows.length === 0 ? <AppEmptyState title="No technician results" /> : (
                    <DataTableShell className="time-quality-table time-quality-tech"><TableContainer><Table size="small">
                      <TableHead><TableRow><TableCell>Technician</TableCell><TableCell>Teams</TableCell><TableCell>Jobs</TableCell><TableCell>Failed</TableCell><TableCell>Failures</TableCell><TableCell>Fail %</TableCell><TableCell>Fails/Job</TableCell><TableCell title="Fails per tracked hour">Fails/Hour</TableCell></TableRow></TableHead>
                      <TableBody>{visibleTechnicianRows.map((technician) => <TableRow key={technician.userId} hover>
                        <TableCell>{technician.displayName}</TableCell>
                        <TableCell><TeamChips teams={technician.teams} /></TableCell>
                        <TableCell>{technician.jobs}</TableCell><TableCell>{technician.failedJobs}</TableCell>
                        <TableCell title={`IPQC: ${technician.ipqcFailures}; Final QC: ${technician.finalQcFailures}`}>{technician.totalFailures}</TableCell>
                        <TableCell>{formatQualityRate(technician.failRate)}</TableCell><TableCell>{formatFailuresPerJob(technician.failuresPerJob)}</TableCell><TableCell title={`${formatAnalyticsDuration(technician.trackedSeconds, true)} tracked labor`}>{formatFailsPerHour(technician.failsPerTrackedHour)}</TableCell>
                      </TableRow>)}</TableBody>
                    </Table></TableContainer><TablePager count={technicianRows.length} page={technicianPage} onPageChange={setTechnicianPage} /></DataTableShell>
                  )}
                </AppSection>
                <AppSection className="time-chart-card time-quality-card" title="QC Outcomes" actions={<SearchField label="Search QC reviewers" value={qcSearch} onChange={(value) => { setQcSearch(value); setQcPage(0); }} />}>
                  {qcRows.length === 0 ? <AppEmptyState title="No QC reviewer results" /> : (
                    <DataTableShell className="time-quality-table time-quality-qc"><TableContainer><Table size="small">
                      <TableHead><TableRow><TableCell>Reviewer</TableCell><TableCell>Reviews</TableCell><TableCell>Passes</TableCell><TableCell>Fails</TableCell><TableCell>Pass %</TableCell><TableCell>Fail %</TableCell><TableCell title="Fails per tracked hour">Fails/Hour</TableCell></TableRow></TableHead>
                      <TableBody>{visibleQcRows.map((reviewer) => <TableRow key={reviewer.userId} hover>
                        <TableCell>{reviewer.displayName}</TableCell><TableCell>{reviewer.reviews}</TableCell>
                        <TableCell title={`IPQC: ${reviewer.ipqcPasses}; Final QC: ${reviewer.finalQcPasses}`}>{reviewer.passes}</TableCell>
                        <TableCell title={`IPQC: ${reviewer.ipqcFails}; Final QC: ${reviewer.finalQcFails}`}>{reviewer.fails}</TableCell>
                        <TableCell>{formatQualityRate(reviewer.passRate)}</TableCell><TableCell>{formatQualityRate(reviewer.failRate)}</TableCell><TableCell title={`${formatAnalyticsDuration(reviewer.trackedSeconds, true)} tracked QC labor`}>{formatFailsPerHour(reviewer.failsPerTrackedHour)}</TableCell>
                      </TableRow>)}</TableBody>
                    </Table></TableContainer><TablePager count={qcRows.length} page={qcPage} onPageChange={setQcPage} /></DataTableShell>
                  )}
                </AppSection>
              </div>
            </AppSection>

            <AppSection title="Employee Labor Summary" actions={<SearchField label="Search employees" value={employeeSearch} onChange={(value) => { setEmployeeSearch(value); setEmployeePage(0); }} />}>
              <DataTableShell className="time-employee-table"><TableContainer><Table size="small"><TableHead><TableRow><TableCell>Employee</TableCell><TableCell>Role</TableCell><TableCell>Teams</TableCell><TableCell>Active Labor</TableCell><TableCell>Jobs/Reviews</TableCell><TableCell>Avg Time</TableCell><TableCell>Tech Labor</TableCell><TableCell>QC Labor</TableCell></TableRow></TableHead><TableBody>
                {visibleEmployeeRows.map((employee) => <TableRow key={employee.employeeId} hover><TableCell><button type="button" className="table-link-button" onClick={() => { setEmployeeId(employee.employeeId); window.scrollTo({ top: 0, behavior: "smooth" }); }}>{employee.employeeName}</button></TableCell><TableCell>{roleLabel(employee.role)}</TableCell><TableCell><TeamChips teams={employee.teams} /></TableCell><TableCell className="time-duration">{formatAnalyticsDuration(employee.activeLaborSeconds, true)}</TableCell><TableCell>{employee.activityCount}</TableCell><TableCell className="time-duration">{formatAnalyticsDuration(employee.averageActiveSeconds)}</TableCell><TableCell className="time-duration">{formatAnalyticsDuration(employee.technicianSeconds, true)}</TableCell><TableCell className="time-duration">{formatAnalyticsDuration(employee.qcSeconds, true)}</TableCell></TableRow>)}
              </TableBody></Table></TableContainer><TablePager count={employeeRows.length} page={employeePage} onPageChange={setEmployeePage} /></DataTableShell>
            </AppSection>

            <AppSection title="Recent Completed Jobs" actions={<div className="time-section-actions"><SearchField label="Search completed jobs" value={recentSearch} onChange={(value) => { setRecentSearch(value); setRecentPage(0); }} /><Button size="small" variant="text" href="/production?view=history">View All</Button></div>}>
              <DataTableShell><TableContainer><Table size="small"><TableHead><TableRow><TableCell>Work Order</TableCell><TableCell>Assembly</TableCell><TableCell>Technician</TableCell><TableCell>Tech Labor</TableCell><TableCell>QC Reviewer</TableCell><TableCell>QC Labor</TableCell><TableCell>Total Labor</TableCell><TableCell>Completed</TableCell></TableRow></TableHead><TableBody>
                {visibleRecentRows.map((job) => <TableRow key={job.jobId} hover><TableCell><a className="data-link" href={productionJobHref(job.jobId)}>{job.workOrderNumber ?? "Legacy job"}</a></TableCell><TableCell><a className="data-link" href={instructionHref(job.assemblyNumber)}>{job.assemblyNumber}</a></TableCell><TableCell>{job.technicianName ?? "—"}</TableCell><TableCell className="time-duration">{formatAnalyticsDuration(job.technicianSeconds)}</TableCell><TableCell>{job.qcReviewerName ?? "—"}</TableCell><TableCell className="time-duration">{formatAnalyticsDuration(job.qcSeconds)}</TableCell><TableCell className="time-duration">{formatAnalyticsDuration(job.totalSeconds)}</TableCell><TableCell>{formatDate(job.completedAt)}</TableCell></TableRow>)}
              </TableBody></Table></TableContainer><TablePager count={recentRows.length} page={recentPage} onPageChange={setRecentPage} /></DataTableShell>
            </AppSection>
            <Typography className="time-footnote" variant="caption">All averages use completed jobs only. Active labor excludes paused technician time and QC queue time.</Typography>
          </>
        ) : null}
      </PageContent>
    </PageLayout>
  );
}

function FilterSelect({ label, value, active, onChange, options }: { label: string; value: string; active: boolean; onChange: (value: string) => void; options: string[][] }) {
  return <FormControl size="small" className={active ? "time-filter-active" : ""}><InputLabel>{label}</InputLabel><Select label={label} value={value} onChange={(event) => onChange(event.target.value)}>{options.map(([optionValue, optionLabel]) => <MenuItem key={optionValue || "all"} value={optionValue}>{optionLabel}</MenuItem>)}</Select></FormControl>;
}

function SearchField({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  return <TextField className="time-list-search" size="small" placeholder="Search" value={value} onChange={(event) => onChange(event.target.value)} inputProps={{ "aria-label": label }} />;
}

function TeamChips({ teams }: { teams: string[] }) {
  if (teams.length === 0) return <>—</>;
  const remaining = teams.length - 1;
  return <Stack className={`time-team-chips${remaining ? " has-more" : ""}`} direction="row" gap={0.5} flexWrap="nowrap" title={teams.join(", ")}>
    <Chip className="time-team-primary" label={teams[0]} size="small" />
    {remaining > 0 ? <Chip className="time-team-more" label={`+${remaining}`} size="small" /> : null}
  </Stack>;
}

function pagedRows<T>(rows: T[], page: number) {
  const safePage = Math.min(page, Math.max(0, Math.ceil(rows.length / TABLE_PAGE_SIZE) - 1));
  return rows.slice(safePage * TABLE_PAGE_SIZE, (safePage + 1) * TABLE_PAGE_SIZE);
}

function TablePager({ count, page, onPageChange }: { count: number; page: number; onPageChange: (page: number) => void }) {
  const pages = Math.max(1, Math.ceil(count / TABLE_PAGE_SIZE));
  if (count <= TABLE_PAGE_SIZE) return null;
  const safePage = Math.min(page, pages - 1);
  return <div className="time-table-pager"><Button size="small" variant="text" disabled={safePage === 0} onClick={() => onPageChange(safePage - 1)}>Previous</Button><span>{safePage + 1} / {pages}</span><Button size="small" variant="text" disabled={safePage >= pages - 1} onClick={() => onPageChange(safePage + 1)}>Next</Button></div>;
}

function MetricCard({ icon, label, value, secondary }: { icon: ReactNode; label: string; value: string; secondary: string }) {
  return <AppCard className="time-metric-card"><div className="time-metric-icon">{icon}</div><div><span className="time-metric-label">{label}</span><strong className="time-metric-value">{value}</strong><span className="time-metric-secondary">{secondary}</span></div></AppCard>;
}

function MiniMetric({ label, value, sample }: { label: string; value: string; sample: string }) {
  return <div className="time-mini-metric"><span>{label}</span><strong>{value}</strong><small>{sample}</small></div>;
}

function LowDataState({ title, children }: { title: string; children?: ReactNode }) {
  return <div className="time-low-data-state"><p>{title}</p>{children}</div>;
}

function SortableHeader({ label, selected, onClick }: { label: string; selected: boolean; onClick: () => void }) {
  return <TableCell><button type="button" className={`time-sort-button${selected ? " selected" : ""}`} onClick={onClick}>{label}<span aria-hidden="true">↕</span></button></TableCell>;
}

function AssemblyRow({ row, onViewMore }: { row: TimeAssemblyAnalytics; onViewMore: (row: TimeAssemblyAnalytics) => void }) {
  return <TableRow hover><TableCell><a className="data-link" href={instructionHref(row.assemblyNumber)}>{row.assemblyNumber}</a><span className="time-table-subtitle">{row.instructionName}</span></TableCell><TableCell>{row.sampleCount}</TableCell><TableCell className="time-duration">{formatAnalyticsDuration(row.averageTotalSeconds)}</TableCell><TableCell className="time-duration">{formatAnalyticsDuration(row.averageTechnicianSeconds)}</TableCell><TableCell className="time-duration">{formatAnalyticsDuration(row.averageQcSeconds)}</TableCell><TableCell className="time-duration">{formatAnalyticsDuration(row.totalLaborSeconds, true)}</TableCell><TableCell className="time-trend">{row.trendPercent === null ? "—" : `${row.trendPercent > 0 ? "↑" : row.trendPercent < 0 ? "↓" : "→"} ${Math.abs(row.trendPercent)}%`}</TableCell><TableCell className="time-duration time-detail-column">{formatSampledDuration(row.averageIpqcSeconds, row.averageIpqcSeconds && row.averageIpqcSeconds > 0 ? row.sampleCount : 0)}</TableCell><TableCell className="time-duration time-detail-column">{formatSampledDuration(row.averageFinalQcSeconds, row.averageFinalQcSeconds && row.averageFinalQcSeconds > 0 ? row.sampleCount : 0)}</TableCell><TableCell align="right"><Button size="small" variant="outlined" onClick={() => onViewMore(row)}>View More</Button></TableCell></TableRow>;
}

function detailDays(range: TimeAnalyticsRange) {
  if (range === "7d") return 7;
  if (range === "30d") return 30;
  if (range === "90d") return 90;
  if (range === "6m") return 183;
  return 366;
}

function AssemblyTimeDetailPage({ instructionId }: { instructionId: string }) {
  const filters = useMemo(() => timeDashboardFiltersFromUrl(), [instructionId]);
  const [detail, setDetail] = useState<AssemblyTimeDetail | null>(null);
  const [analytics, setAnalytics] = useState<TimeDashboardAnalytics | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const backHref = timeDashboardHref(filters);

  async function loadDetail() {
    setLoading(true);
    setError("");
    try {
      const detailParams = new URLSearchParams();
      const routeQuery = new URLSearchParams(window.location.search);
      const from = routeQuery.get("from");
      const to = routeQuery.get("to");
      if (from && to) {
        detailParams.set("from", from);
        detailParams.set("to", to);
      } else {
        detailParams.set("days", String(detailDays(filters.range)));
      }
      const analyticsParams = new URLSearchParams({ range: filters.range, laborType: filters.laborType, assemblyId: instructionId });
      if (filters.teamId) analyticsParams.set("teamId", filters.teamId);
      if (filters.employeeId) analyticsParams.set("employeeId", filters.employeeId);
      const [nextDetail, nextAnalytics] = await Promise.all([
        api.assemblyTimeDetail(instructionId, detailParams),
        api.timeAnalytics(analyticsParams)
      ]);
      setDetail(nextDetail);
      setAnalytics(nextAnalytics);
    } catch (cause) {
      setDetail(null);
      setAnalytics(null);
      setError(cause instanceof Error ? cause.message : "Unable to load assembly analytics.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void loadDetail(); }, [instructionId, window.location.search]);

  function navigateBack(event: React.MouseEvent<HTMLAnchorElement>) {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    window.history.pushState(null, "", backHref);
    window.dispatchEvent(new PopStateEvent("popstate"));
  }

  const backAction = <Button component="a" href={backHref} onClick={navigateBack} startIcon={<ArrowLeft size={16} />} variant="outlined">Back to Time Dashboard</Button>;
  if (loading) return <PageLayout><PageHeader title="Assembly Analytics" description="Loading timing and quality analytics" actions={backAction} /><PageContent><Stack className="time-page-detail-loading" direction="row" gap={1} alignItems="center"><CircularProgress size={28} /><span>Loading assembly analytics…</span></Stack></PageContent></PageLayout>;
  if (error || !detail) return <PageLayout><PageHeader title="Assembly Analytics" description="The requested assembly detail could not be loaded" actions={backAction} /><PageContent><Alert severity="error" action={<Button color="inherit" size="small" onClick={() => void loadDetail()}>Retry</Button>}>{error || "Assembly not found."}</Alert></PageContent></PageLayout>;
  return <AssemblyTimeDetailContent detail={detail} analytics={analytics} backAction={backAction} />;
}

export function AssemblyTimeDetailContent({ detail, analytics, backAction = null }: { detail: AssemblyTimeDetail; analytics: TimeDashboardAnalytics | null; backAction?: ReactNode }) {
  const chartData = [...(detail.pageSummary ?? [])].filter((page) => Number.isFinite(page.pageNumber) && Number.isFinite(page.averageActiveViewingSeconds)).sort((left, right) => left.pageNumber - right.pageNumber).map((page) => ({ ...page, pageLabel: `Page ${page.pageNumber}` }));
  const totalTrackedSeconds = chartData.reduce((sum, page) => sum + (Number.isFinite(page.totalActiveViewingSeconds) ? page.totalActiveViewingSeconds : 0), 0);
  const chartHeight = Math.max(280, chartData.length * 38);
  const quality = normalizeAssemblyQuality(detail.quality);
  const assembly = analytics?.assemblyPerformance?.find((row) => row.instructionId === detail.summary.instructionId) ?? null;
  const technicians = detail.technicianSummary ?? [];
  const hasTiming = detail.summary.completedJobCount > 0 || chartData.length > 0 || technicians.length > 0 || Boolean(assembly?.sampleCount);

  return <PageLayout>
    <PageHeader title={`${detail.summary.assemblyNumber} Assembly Analytics`} description={detail.summary.instructionName || "Assembly timing and quality analytics"} actions={backAction} />
    <PageContent>
      <AppSection title="Quality">
        <Stack className="time-quality-detail-metrics" direction="row" gap={1} flexWrap="wrap">
          <MiniMetric label="Total Passes" value={String(quality.passes)} sample={`IPQC ${quality.ipqc.passes} · Final QC ${quality.finalQc.passes}`} />
          <MiniMetric label="Total Fails" value={String(quality.fails)} sample={`IPQC ${quality.ipqc.fails} · Final QC ${quality.finalQc.fails}`} />
          <MiniMetric label="Pass / Fail Ratio" value={formatPassFailRatio(quality)} sample={`${quality.totalReviews} review decisions`} />
          <MiniMetric label="Pass Rate" value={formatQualityRate(quality.passRate)} sample={quality.totalReviews ? "Historical review decisions" : "No review data"} />
        </Stack>
      </AppSection>

      <AppSection title="Build and Labor Timing">
        <Stack className="time-page-detail-metrics" direction="row" gap={1} flexWrap="wrap">
          <MiniMetric label="AVERAGE BUILD TIME" value={formatAnalyticsDuration(assembly?.averageTotalSeconds ?? detail.summary.averageCompletedJobSeconds)} sample={`${assembly?.sampleCount ?? detail.summary.completedJobCount} completed builds`} />
          <MiniMetric label="AVERAGE TECH LABOR" value={formatAnalyticsDuration(assembly?.averageTechnicianSeconds)} sample="Completed production jobs" />
          <MiniMetric label="AVERAGE QC LABOR" value={formatAnalyticsDuration(assembly?.averageQcSeconds)} sample="IPQC and final QC" />
          <MiniMetric label="ACTIVE / ABANDONED" value={`${detail.summary.activeJobCount} / ${detail.summary.abandonedJobCount}`} sample="Tracked viewing sessions" />
        </Stack>
      </AppSection>

      <AppSection title="Technician Distribution">
        {technicians.length ? <DataTableShell><TableContainer><Table size="small"><TableHead><TableRow><TableCell>Technician</TableCell><TableCell>Completed Builds</TableCell><TableCell>Average Build Time</TableCell><TableCell>Average Page Viewing</TableCell></TableRow></TableHead><TableBody>{technicians.map((technician) => <TableRow key={technician.technicianUserId}><TableCell>{technician.technicianName}</TableCell><TableCell>{technician.completedJobCount}</TableCell><TableCell>{formatAnalyticsDuration(technician.averageCompletedJobSeconds)}</TableCell><TableCell>{formatAnalyticsDuration(technician.averageActiveViewingSeconds)}</TableCell></TableRow>)}</TableBody></Table></TableContainer></DataTableShell> : <AppEmptyState title="No technician timing distribution is available for this assembly yet." />}
      </AppSection>

      <AppSection title="Page Time">
        {chartData.length > 0 ? <>
          <Stack className="time-page-detail-metrics" direction="row" gap={1} flexWrap="wrap">
            <MiniMetric label="TRACKED PAGES" value={String(chartData.length)} sample={`${detail.summary.completedJobCount} completed builds`} />
            <MiniMetric label="TOTAL PAGE TIME" value={formatAnalyticsDuration(totalTrackedSeconds, true)} sample="Active technician viewing" />
            <MiniMetric label="AVG JOB VIEWING" value={formatAnalyticsDuration(detail.summary.averageActiveViewingSeconds)} sample="Completed builds" />
          </Stack>
          <section className="time-page-chart" style={{ height: chartHeight }} aria-label="Average active viewing time by PDF page">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chartData} layout="vertical" margin={{ top: 8, right: 28, left: 22, bottom: 28 }}>
                <CartesianGrid stroke="#E7E9EC" horizontal={false} />
                <XAxis type="number" tickFormatter={axisDuration} tickLine={false} axisLine={false} label={{ value: "Average active viewing time", position: "insideBottom", offset: -16 }} />
                <YAxis type="category" dataKey="pageLabel" width={76} tickLine={false} axisLine={false} label={{ value: "PDF page", angle: -90, position: "insideLeft" }} />
                <ChartTooltip content={<PageTimingTooltip />} />
                <Bar dataKey="averageActiveViewingSeconds" name="Average Active Time" fill={TOTAL_COLOR} radius={[0, 4, 4, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </section>
        </> : <AppEmptyState title="No page timing data is available for this assembly yet." />}
      </AppSection>
      {!hasTiming && <Alert severity="info">No completed timing analytics are available for this assembly in the selected date range.</Alert>}
    </PageContent>
  </PageLayout>;
}

function PageTimingTooltip({ active, payload }: { active?: boolean; payload?: Array<{ payload: PageTimeSummaryRow & { pageLabel: string } }> }) {
  if (!active || !payload?.length) return null;
  const page = payload[0].payload;
  return <ChartTooltipCard title={page.pageLabel}><div><span>Average Active Time</span><strong>{formatAnalyticsDuration(page.averageActiveViewingSeconds)}</strong></div><div><span>Total Active Time</span><strong>{formatAnalyticsDuration(page.totalActiveViewingSeconds, true)}</strong></div><div><span>Longest Build</span><strong>{formatAnalyticsDuration(page.maximumActiveViewingSeconds)}</strong></div><small>Viewed in {page.viewedJobCount} completed {page.viewedJobCount === 1 ? "build" : "builds"}</small></ChartTooltipCard>;
}

function LaborTooltip({ active, payload, label }: { active?: boolean; payload?: Array<{ name: string; value: number; payload: { sampleCount: number } }>; label?: string }) {
  if (!active || !payload?.length) return null;
  return <ChartTooltipCard title={label ?? "Period"}>{payload.map((item) => <div key={item.name}><span>{item.name}</span><strong>{formatAnalyticsDuration(item.value)}</strong></div>)}<small>{payload[0].payload.sampleCount} completed builds</small></ChartTooltipCard>;
}

function TeamTooltip({ active, payload }: { active?: boolean; payload?: Array<{ value: number; payload: { teamName: string; sampleCount: number; totalLaborSeconds: number } }> }) {
  if (!active || !payload?.length) return null;
  const item = payload[0];
  return <ChartTooltipCard title={item.payload.teamName}><div><span>Avg Total Labor</span><strong>{formatAnalyticsDuration(item.value)}</strong></div><div><span>Total Logged</span><strong>{formatAnalyticsDuration(item.payload.totalLaborSeconds, true)}</strong></div><small>{item.payload.sampleCount} completed jobs</small></ChartTooltipCard>;
}

function QcTooltip({ active, payload, label }: { active?: boolean; payload?: Array<{ name: string; value: number; payload: { ipqcSampleCount: number; finalQcSampleCount: number } }>; label?: string }) {
  if (!active || !payload?.length) return null;
  return <ChartTooltipCard title={label ?? "Assembly"}>{payload.map((item) => <div key={item.name}><span>{item.name}</span><strong>{formatAnalyticsDuration(item.value)}</strong></div>)}<small>IPQC {payload[0].payload.ipqcSampleCount} · Final QC {payload[0].payload.finalQcSampleCount} samples</small></ChartTooltipCard>;
}

function ChartTooltipCard({ title, children }: { title: string; children: ReactNode }) {
  return <div className="time-chart-tooltip"><strong>{title}</strong>{children}</div>;
}
