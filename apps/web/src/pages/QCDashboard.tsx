import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle, MenuItem, Stack, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, TextField, Tooltip } from "@mui/material";
import { MoreMenu } from "@astryxdesign/core/MoreMenu";
import { CalendarDays, CheckCircle2, ClipboardCheck, Clock3, FileText, ListChecks, Search, Upload } from "lucide-react";
import { DocumentActionMenu } from "../components/DocumentActionMenu";
import { DashboardTabs } from "../components/DashboardWorkspace";
import { InstructionAutocomplete } from "../components/InstructionAutocomplete";
import { QcFolderUploadDialog } from "../components/QcFolderUploadDialog";
import { AppSection, DataTableShell, EmptyState, PageContent, PageHeader, PageLayout, PageToolbar, StatusBadge } from "../components/PageLayout";
import { api } from "../services/api";
import { formatDate, formatDateTime } from "../utils/dateFormat";
import type { AuthSession, Instruction, QcDocumentLink, QcDocumentVersion, QcJob, QcReviewType } from "../types/domain";
import { technicianJobHref } from "./technicianJobExecution";
import { displayNameInitials } from "../utils/initials";

type QcFilter = "needs_review" | "qc" | "ipqc" | "in_progress" | "failed" | "passed" | "my_reviews" | "unassigned" | "all";
type QcSort = "priority" | "oldest" | "newest" | "assembly" | "technician" | "reviewer" | "status";
type QcDashboardTab = "jobs" | "documents";

function instructionHref(assemblyNumber: string) {
  return `/instructions/${encodeURIComponent(assemblyNumber)}`;
}

function reviewJobHref(jobId: string) {
  return technicianJobHref(jobId, "qc");
}

function reviewTypeLabel(value: QcReviewType | QcDocumentLink["reviewType"]) {
  return value === "IPQC" ? "IPQC" : "QC";
}

function sourceTypeLabel(value: QcDocumentLink["sourceType"]) {
  return value === "google" ? "Google Doc" : "PDF";
}

function qcStatusLabel(document: QcDocumentLink) {
  if (document.archivedAt || document.status === "archived") return "Archived";
  if (!document.currentVersionId && !document.documentUrl) return "Draft";
  return "Published";
}

function priorityLabel(value: QcJob["priority"]) {
  return value === "high" ? "High" : "Normal";
}

function mwiStyleDate(value: string | null | undefined) {
  return value ? formatDate(value) : "Never";
}

function qcDocumentOpenUrl(document: QcDocumentLink) {
  return document.documentUrl ?? document.sourceDocumentUrl ?? null;
}

function TruncatedText({ children, className = "", lines = 1 }: { children: string; className?: string; lines?: 1 | 2 }) {
  return (
    <Tooltip title={children}>
      <span className={`qc-cell-text ${lines === 2 ? "qc-cell-text-two-line" : ""} ${className}`.trim()}>
        {children}
      </span>
    </Tooltip>
  );
}

function HeaderLabel({ short, full }: { short: string; full: string }) {
  return <span className="qc-header-label" aria-label={full} title={full}>{short}</span>;
}

function openReview(jobId: string) {
  window.location.assign(reviewJobHref(jobId));
}

async function claimReviewAndOpen(jobId: string) {
  const result = await api.claimQcReview(jobId);
  openReview(jobId);
  return result;
}

function isQcInProgress(job: QcJob) {
  return Boolean(job.qcStartedAt && job.status === "AWAITING_QC");
}

function isQcFailed(job: QcJob) {
  return job.qcResult === "fail" || job.status === "QC_FAILED";
}

function isQcPassed(job: QcJob) {
  return job.qcResult === "pass";
}

function isQcDashboardJob(job: QcJob) {
  return Boolean(job.submittedToQcAt || job.qcResult || job.status === "AWAITING_QC" || job.status === "QC_FAILED");
}

export function filterQcJobs(jobs: QcJob[], filter: QcFilter, currentUserId?: string) {
  const qcJobs = jobs.filter(isQcDashboardJob);
  switch (filter) {
    case "qc":
      return qcJobs.filter((job) => job.reviewType === "QC");
    case "ipqc":
      return qcJobs.filter((job) => job.reviewType === "IPQC");
    case "in_progress":
      return qcJobs.filter(isQcInProgress);
    case "failed":
      return qcJobs.filter(isQcFailed);
    case "passed":
      return qcJobs.filter(isQcPassed);
    case "my_reviews":
      return qcJobs.filter((job) => job.qcReviewerId === currentUserId);
    case "unassigned":
      return qcJobs.filter((job) => !job.qcReviewerId && job.status === "AWAITING_QC");
    case "all":
      return qcJobs;
    default:
      return qcJobs.filter((job) => job.status === "AWAITING_QC");
  }
}

export function sortQcJobs(jobs: QcJob[], sort: QcSort) {
  return [...jobs].sort((a, b) => {
    if (sort === "priority") {
      const priorityDelta = Number(b.priority === "high") - Number(a.priority === "high");
      if (priorityDelta !== 0) return priorityDelta;
      return new Date(a.submittedToQcAt ?? a.updatedAt).getTime() - new Date(b.submittedToQcAt ?? b.updatedAt).getTime();
    }
    if (sort === "oldest") return new Date(a.submittedToQcAt ?? a.updatedAt).getTime() - new Date(b.submittedToQcAt ?? b.updatedAt).getTime();
    if (sort === "newest") return new Date(b.submittedToQcAt ?? b.updatedAt).getTime() - new Date(a.submittedToQcAt ?? a.updatedAt).getTime();
    if (sort === "assembly") return a.assemblyNumber.localeCompare(b.assemblyNumber, undefined, { numeric: true });
    if (sort === "technician") return (a.productionTechnicianName ?? "").localeCompare(b.productionTechnicianName ?? "");
    if (sort === "reviewer") return (a.qcReviewerName ?? "").localeCompare(b.qcReviewerName ?? "");
    return a.qcStatusLabel.localeCompare(b.qcStatusLabel);
  });
}

export function qcJobActionAccess(job: QcJob, currentUserId: string | undefined) {
  const awaitingReview = job.status === "AWAITING_QC";
  return {
    canClaim: awaitingReview && !job.qcReviewerId,
    canReview: awaitingReview && Boolean(currentUserId) && job.qcReviewerId === currentUserId
  };
}

export function searchQcDocuments(documents: QcDocumentLink[], search: string) {
  const query = search.trim().toLowerCase();
  if (!query) return documents;
  return documents.filter((document) =>
    [
      document.assemblyNumber,
      document.assemblyName,
      document.title,
      reviewTypeLabel(document.reviewType),
      sourceTypeLabel(document.sourceType)
    ].some((value) => value.toLowerCase().includes(query))
  );
}

export function QCDashboard({ session }: { session: AuthSession }) {
  const [jobs, setJobs] = useState<QcJob[]>([]);
  const [filter, setFilter] = useState<QcFilter>("needs_review");
  const [sort, setSort] = useState<QcSort>("priority");
  const [search, setSearch] = useState("");
  const [dashboardTab, setDashboardTab] = useState<QcDashboardTab>(() => window.location.pathname === "/qc/documents" || new URLSearchParams(window.location.search).get("tab") === "documents" ? "documents" : "jobs");
  const [failureTarget, setFailureTarget] = useState<QcJob | null>(null);
  const [failureReason, setFailureReason] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [reviewNextBusy, setReviewNextBusy] = useState(false);

  async function load() {
    setError("");
    try {
      setJobs(await api.qcJobs());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to load QC jobs.");
    }
  }

  useEffect(() => {
    void load();
  }, []);

  async function action(label: string, callback: () => Promise<unknown>) {
    setError("");
    try {
      await callback();
      setMessage(label);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "QC action failed.");
    }
  }

  const qcJobs = useMemo(() => jobs.filter(isQcDashboardJob), [jobs]);
  const visibleJobs = useMemo(() => {
    const query = search.trim().toLowerCase();
    const filtered = filterQcJobs(jobs, filter, session.user?.id).filter((job) => !query || [job.assemblyNumber, job.instructionName, job.workOrderNumber ?? "", job.productionTechnicianName ?? "", job.qcReviewerName ?? ""].some((value) => value.toLowerCase().includes(query)));
    return sortQcJobs(filtered, sort);
  }, [jobs, filter, sort, search, session.user?.id]);
  const orderedQueueJobIds = useMemo(() => {
    const query = search.trim().toLowerCase();
    return sortQcJobs(filterQcJobs(jobs, "needs_review", session.user?.id), sort)
      .filter((job) => !query || [job.assemblyNumber, job.instructionName, job.workOrderNumber ?? "", job.productionTechnicianName ?? "", job.qcReviewerName ?? ""].some((value) => value.toLowerCase().includes(query)))
      .filter((job) => !job.qcReviewerId)
      .map((job) => job.id);
  }, [jobs, search, sort, session.user?.id]);
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfWeek = startOfToday - now.getDay() * 86_400_000;
  const needsReviewCount = qcJobs.filter((job) => job.status === "AWAITING_QC" && !job.qcStartedAt).length;
  const inQcCount = qcJobs.filter(isQcInProgress).length;
  const completedTodayCount = qcJobs.filter((job) => job.qcResult === "pass" && new Date(job.qcCompletedAt ?? 0).getTime() >= startOfToday).length;
  const completedWeekCount = qcJobs.filter((job) => job.qcResult === "pass" && new Date(job.qcCompletedAt ?? 0).getTime() >= startOfWeek).length;
  const recentActivity = useMemo(() => [...qcJobs].filter((job) => job.qcStartedAt || job.qcCompletedAt || job.qcResult).sort((a, b) => new Date(b.qcCompletedAt ?? b.qcStartedAt ?? b.updatedAt).getTime() - new Date(a.qcCompletedAt ?? a.qcStartedAt ?? a.updatedAt).getTime()).slice(0, 4), [qcJobs]);
  const canManageDocuments = session.user?.role === "engineer" || session.user?.role === "administrator";

  function selectDashboardTab(tab: QcDashboardTab, action?: "add") {
    setDashboardTab(tab);
    const params = new URLSearchParams();
    if (tab === "documents") params.set("tab", "documents");
    if (action) params.set("action", action);
    window.history.pushState(null, "", params.size ? `/qc?${params}` : "/qc");
  }

  async function reviewNextJob() {
    if (reviewNextBusy) return;
    setReviewNextBusy(true);
    setError("");
    try {
      const job = await api.reviewNextQcJob(orderedQueueJobIds);
      openReview(job.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "No QC job is currently available.");
      setReviewNextBusy(false);
    }
  }

  return (
    <PageLayout>
      <PageHeader title="QC Dashboard" />
      <PageContent>
        {message && <Alert severity="success" onClose={() => setMessage("")}>{message}</Alert>}
        {error && <Alert severity="error" onClose={() => setError("")}>{error}</Alert>}
        <DashboardTabs label="QC dashboard sections" value={dashboardTab} items={[{ value: "jobs", label: "Jobs" }, { value: "documents", label: "Documents" }]} onChange={selectDashboardTab} />

        {dashboardTab === "jobs" ? (
          <section className="qc-dashboard-jobs">
            <section className="qc-dashboard-toolbar" aria-label="QC job controls">
              <TextField className="qc-toolbar-select" select label="Filter" size="small" value={filter} onChange={(event) => setFilter(event.target.value as QcFilter)}>
                <MenuItem value="needs_review">Needs Review</MenuItem><MenuItem value="qc">QC</MenuItem><MenuItem value="ipqc">IPQC</MenuItem><MenuItem value="in_progress">In Progress</MenuItem><MenuItem value="failed">Failed</MenuItem><MenuItem value="passed">Passed</MenuItem><MenuItem value="my_reviews">My Reviews</MenuItem><MenuItem value="unassigned">Unassigned</MenuItem><MenuItem value="all">All</MenuItem>
              </TextField>
              <TextField className="qc-toolbar-select" select label="Sort" size="small" value={sort} onChange={(event) => setSort(event.target.value as QcSort)}>
                <MenuItem value="priority">Highest Priority</MenuItem><MenuItem value="oldest">Oldest Submitted</MenuItem><MenuItem value="newest">Newest Submitted</MenuItem><MenuItem value="assembly">Assembly Number</MenuItem><MenuItem value="technician">Technician</MenuItem><MenuItem value="reviewer">Reviewer</MenuItem><MenuItem value="status">Status</MenuItem>
              </TextField>
              <label className="qc-dashboard-search"><Search aria-hidden="true" /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search jobs, assemblies, work orders..." aria-label="Search QC jobs" /></label>
            </section>

            <section className="qc-kpi-grid" aria-label="QC workload summary">
              <QcKpiCard icon={<ClipboardCheck />} value={needsReviewCount} label="Needs Review" tone="orange" />
              <QcKpiCard icon={<Clock3 />} value={inQcCount} label="In QC" tone="purple" />
              <QcKpiCard icon={<CalendarDays />} value={completedTodayCount} label="Completed Today" tone="blue" />
              <QcKpiCard icon={<CheckCircle2 />} value={completedWeekCount} label="Completed This Week" tone="green" />
            </section>

            <section className="qc-dashboard-job-panel">
              <nav className="qc-job-tabs" aria-label="QC job status">
                <button type="button" className={filter === "needs_review" ? "active" : ""} onClick={() => setFilter("needs_review")}>Needs Review ({needsReviewCount})</button>
                <button type="button" className={filter === "in_progress" ? "active" : ""} onClick={() => setFilter("in_progress")}>In QC ({inQcCount})</button>
                <button type="button" className={filter === "passed" ? "active" : ""} onClick={() => setFilter("passed")}>Completed ({qcJobs.filter(isQcPassed).length})</button>
                <button type="button" className={filter === "failed" ? "active" : ""} onClick={() => setFilter("failed")}>Rework ({qcJobs.filter(isQcFailed).length})</button>
              </nav>
              <QcJobsTable jobs={visibleJobs} currentUserId={session.user?.id} onAction={action} onFail={setFailureTarget} />
            </section>

            <section className="qc-dashboard-lower-grid">
              <section className="qc-dashboard-card">
                <h2>QC Quick Actions</h2>
                <section className="qc-quick-actions">
                  {(qcJobs.some((job) => job.status === "AWAITING_QC" && job.qcReviewerId === session.user?.id) || orderedQueueJobIds.length > 0) && <button type="button" disabled={reviewNextBusy} onClick={() => void reviewNextJob()}><ListChecks aria-hidden="true" /><span>{reviewNextBusy ? "Opening Review..." : "Review Next Job"}</span></button>}
                  {canManageDocuments && <button type="button" onClick={() => selectDashboardTab("documents", "add")}><Upload aria-hidden="true" /><span>Upload QC Document</span></button>}
                  <button type="button" onClick={() => selectDashboardTab("documents")}><FileText aria-hidden="true" /><span>View Documents</span></button>
                </section>
              </section>
              <section className="qc-dashboard-card">
                <h2>Recent Activity</h2>
                {recentActivity.length === 0 ? <p className="qc-recent-empty">No recent QC activity.</p> : <ol className="qc-recent-list">{recentActivity.map((job) => <li key={job.id}><a href={reviewJobHref(job.id)}>{job.assemblyNumber}</a><span>{job.qcStatusLabel} · {formatDateTime(job.qcCompletedAt ?? job.qcStartedAt ?? job.updatedAt)}</span></li>)}</ol>}
              </section>
            </section>
          </section>
        ) : (
          <section className="qc-dashboard-documents">
            {canManageDocuments ? <EngineeringQCDocuments /> : <QCDocuments />}
          </section>
        )}
      </PageContent>
      <Dialog open={Boolean(failureTarget)} onClose={() => setFailureTarget(null)} maxWidth="sm" fullWidth>
        <DialogTitle>Mark Failed</DialogTitle>
        <DialogContent sx={{ display: "grid", gap: 1.5, pt: 1 }}>
          <TextField
            label="Failure Reason"
            value={failureReason}
            onChange={(event) => setFailureReason(event.target.value)}
            multiline
            minRows={3}
            fullWidth
          />
        </DialogContent>
        <DialogActions>
          <Button variant="outlined" onClick={() => setFailureTarget(null)}>Cancel</Button>
          <Button
            color="error"
            disabled={!failureReason.trim() || !failureTarget}
            onClick={() => {
              const target = failureTarget;
              if (!target) return;
              void action("QC failed.", () => api.reviewQcJob(target.id, { result: "fail", notes: failureReason.trim() })).then(() => {
                setFailureTarget(null);
                setFailureReason("");
              });
            }}
          >
            Mark Failed
          </Button>
        </DialogActions>
      </Dialog>
    </PageLayout>
  );
}

function QcKpiCard({ icon, value, label, tone }: { icon: ReactNode; value: number; label: string; tone: "orange" | "purple" | "blue" | "green" }) {
  return <article className={`qc-kpi-card qc-kpi-${tone}`}><span aria-hidden="true">{icon}</span><strong>{value}</strong><p>{label}</p></article>;
}

function QcJobsTable({ jobs, currentUserId, onAction, onFail }: { jobs: QcJob[]; currentUserId: string | undefined; onAction: (label: string, callback: () => Promise<unknown>) => Promise<void>; onFail: (job: QcJob) => void }) {
  if (jobs.length === 0) {
    return <div className="qc-responsive"><EmptyState>No jobs are currently waiting for QC or IPQC.</EmptyState></div>;
  }
  return (
    <div className="qc-responsive">
    <DataTableShell className="qc-table-shell qc-dashboard-table-shell">
      <TableContainer className="qc-table-container">
        <Table className="qc-table qc-dashboard-table" size="small" aria-label="QC jobs">
          <colgroup>
            <col className="qc-col-dashboard-assembly" />
            <col className="qc-col-dashboard-job" />
            <col className="qc-col-dashboard-review" />
            <col className="qc-col-dashboard-status" />
            <col className="qc-col-dashboard-reviewer" />
            <col className="qc-col-dashboard-priority" />
            <col className="qc-col-dashboard-instructions" />
            <col className="qc-col-dashboard-actions" />
          </colgroup>
          <TableHead>
            <TableRow>
              <TableCell><HeaderLabel short="Assembly" full="Assembly Number" /></TableCell>
              <TableCell><HeaderLabel short="Job" full="Job Name" /></TableCell>
              <TableCell><HeaderLabel short="Review" full="Review Type" /></TableCell>
              <TableCell><HeaderLabel short="QC Status" full="QC Status" /></TableCell>
              <TableCell><HeaderLabel short="Reviewer" full="QC Reviewer" /></TableCell>
              <TableCell><HeaderLabel short="Priority" full="Priority" /></TableCell>
              <TableCell><HeaderLabel short="Instructions" full="QC Instructions" /></TableCell>
              <TableCell align="right"><HeaderLabel short="Actions" full="Actions" /></TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {jobs.map((job) => {
              const { canClaim, canReview } = qcJobActionAccess(job, currentUserId);
              const primary = canClaim ? { label: "Claim Review", run: () => claimReviewAndOpen(job.id) } : canReview ? { label: "Start Review", run: async () => openReview(job.id) } : null;
              const qcInstructionTitle = job.qcDocument?.title ?? "Not assigned";
              return (
                <TableRow key={job.id} hover>
                  <TableCell><a className="data-link qc-cell-text" href={reviewJobHref(job.id)} title={job.assemblyNumber}>{job.assemblyNumber}</a></TableCell>
                  <TableCell><a className="data-link qc-cell-text qc-cell-text-two-line" href={reviewJobHref(job.id)} title={job.instructionName}>{job.instructionName}</a></TableCell>
                  <TableCell><TruncatedText>{reviewTypeLabel(job.reviewType)}</TruncatedText></TableCell>
                  <TableCell><StatusBadge tone={job.status === "QC_FAILED" ? "danger" : job.qcResult === "pass" ? "neutral" : "warning"}>{job.qcStatusLabel}</StatusBadge></TableCell>
                  <TableCell>{job.qcReviewerName ? <PersonPill name={job.qcReviewerName} /> : <span className="technician-unassigned">Unassigned</span>}</TableCell>
                  <TableCell><StatusBadge tone={job.priority === "high" ? "warning" : "neutral"}>{priorityLabel(job.priority)}</StatusBadge></TableCell>
                  <TableCell>{job.qcDocument?.documentUrl ? <a className="data-link qc-cell-text qc-cell-text-two-line" href={job.qcDocument.documentUrl} target="_blank" rel="noopener noreferrer" title={qcInstructionTitle}>{qcInstructionTitle}</a> : <TruncatedText className="technician-unassigned">Not assigned</TruncatedText>}</TableCell>
                  <TableCell align="right">
                    <QcJobActions job={job} primary={primary} canClaim={canClaim} canReview={canReview} onAction={onAction} onFail={onFail} />
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </TableContainer>
    </DataTableShell>
    <div className="qc-card-list qc-dashboard-card-list">
      {jobs.map((job) => {
        const { canClaim, canReview } = qcJobActionAccess(job, currentUserId);
        const primary = canClaim ? { label: "Claim Review", run: () => claimReviewAndOpen(job.id) } : canReview ? { label: "Start Review", run: async () => openReview(job.id) } : null;
        return (
          <article className="qc-card" key={job.id}>
            <div className="qc-card-main">
              <a className="data-link qc-card-title" href={reviewJobHref(job.id)}>{job.assemblyNumber}</a>
              <span className="qc-card-subtitle" title={job.instructionName}>{job.instructionName}</span>
            </div>
            <div className="qc-card-meta">
              <span>{reviewTypeLabel(job.reviewType)}</span>
              <StatusBadge tone={job.status === "QC_FAILED" ? "danger" : job.qcResult === "pass" ? "neutral" : "warning"}>{job.qcStatusLabel}</StatusBadge>
              <StatusBadge tone={job.priority === "high" ? "warning" : "neutral"}>{priorityLabel(job.priority)}</StatusBadge>
            </div>
            <div className="qc-card-detail">
              <span>Technician: {job.productionTechnicianName ?? "Unassigned"}</span>
              <span>Reviewer: {job.qcReviewerName ?? "Unassigned"}</span>
              <span>Submitted: {formatDateTime(job.submittedToQcAt)}</span>
            </div>
            <div className="qc-card-footer">
              {job.qcDocument?.documentUrl ? <a className="data-link qc-card-link" href={job.qcDocument.documentUrl} target="_blank" rel="noopener noreferrer">{job.qcDocument.title}</a> : <span className="technician-unassigned">QC instructions not assigned</span>}
              <QcJobActions job={job} primary={primary} canClaim={canClaim} canReview={canReview} onAction={onAction} onFail={onFail} />
            </div>
          </article>
        );
      })}
    </div>
    </div>
  );
}

function QcJobActions({ job, primary, canClaim, canReview, onAction, onFail }: { job: QcJob; primary: { label: string; run: () => Promise<unknown> } | null; canClaim: boolean; canReview: boolean; onAction: (label: string, callback: () => Promise<unknown>) => Promise<void>; onFail: (job: QcJob) => void }) {
  return (
    <Stack className="qc-actions-cell" direction="row" justifyContent="flex-end" spacing={1} alignItems="center">
      <MoreMenu
        size="sm"
        variant="secondary"
        label={`More actions for ${job.assemblyNumber}`}
        items={[
          ...(primary ? [{ label: primary.label, onClick: () => void onAction(`${primary.label} complete.`, primary.run) }] : []),
          { label: "View Job", onClick: () => window.open(reviewJobHref(job.id), "_self") },
          { label: "Open MWI", onClick: () => window.open(reviewJobHref(job.id), "_self") },
          ...(job.qcDocument?.documentUrl ? [{ label: "Open QC Instructions", onClick: () => window.open(job.qcDocument!.documentUrl!, "_blank", "noopener,noreferrer") }] : []),
          { label: `Production Tech: ${job.productionTechnicianName ?? "Unassigned"}`, onClick: () => undefined },
          { label: `Submitted ${formatDateTime(job.submittedToQcAt)}`, onClick: () => undefined },
          ...(canReview && job.qcStartedAt ? [{ label: "Mark Failed", onClick: () => onFail(job) }] : []),
          ...(canClaim ? [{ label: job.reviewType === "IPQC" ? "Begin IPQC" : "Begin QC", onClick: () => void onAction("Review claimed.", () => claimReviewAndOpen(job.id)) }] : []),
          { label: "View Review History", onClick: () => window.open(reviewJobHref(job.id), "_self") }
        ]}
      />
    </Stack>
  );
}

function PersonPill({ name }: { name: string | null }) {
  if (!name) return <span className="technician-unassigned">Unassigned</span>;
  return (
    <Tooltip title={name}>
      <span className="technician-initials" aria-label={name}>{displayNameInitials(name)}</span>
    </Tooltip>
  );
}

export function EngineeringQCDocuments() {
  const params = new URLSearchParams(window.location.search);
  const [documents, setDocuments] = useState<QcDocumentLink[]>([]);
  const [instructions, setInstructions] = useState<Instruction[]>([]);
  const [instructionsLoading, setInstructionsLoading] = useState(true);
  const [search, setSearch] = useState(params.get("assembly") ?? "");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [formOpen, setFormOpen] = useState(params.get("action") === "add");
  const [folderUploadOpen, setFolderUploadOpen] = useState(false);
  const [sourceType, setSourceType] = useState<"google" | "pdf">("google");
  const [title, setTitle] = useState("");
  const [instructionId, setInstructionId] = useState("");
  const [googleDocUrl, setGoogleDocUrl] = useState("");
  const [revision, setRevision] = useState("A");
  const [notes, setNotes] = useState("");
  const [pdfFile, setPdfFile] = useState<File | null>(null);
  const [publishTarget, setPublishTarget] = useState<QcDocumentLink | null>(null);
  const [uploadTarget, setUploadTarget] = useState<QcDocumentLink | null>(null);
  const [archiveTarget, setArchiveTarget] = useState<QcDocumentLink | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<QcDocumentLink | null>(null);
  const [historyTarget, setHistoryTarget] = useState<QcDocumentLink | null>(null);
  const [versions, setVersions] = useState<QcDocumentVersion[]>([]);

  async function load() {
    setInstructionsLoading(true);
    try {
      const [nextDocuments, nextInstructions] = await Promise.all([api.qcDocuments({ includeArchived: true }), api.listInstructions()]);
      setDocuments(nextDocuments);
      setInstructions(nextInstructions);
      const assembly = params.get("assembly");
      if (assembly && !instructionId) {
        const match = nextInstructions.find((instruction) => instruction.assemblyNumber === assembly);
        if (match) {
          setInstructionId(match.id);
          setTitle((current) => current || `${match.title} QC Instructions`);
        }
      }
    } finally {
      setInstructionsLoading(false);
    }
  }

  useEffect(() => {
    void load().catch((err) => setError(err instanceof Error ? err.message : "Unable to load QC documents."));
  }, []);

  const visibleDocuments = useMemo(() => searchQcDocuments(documents, search), [documents, search]);

  async function saveDocument() {
    setError("");
    try {
      if (sourceType === "pdf") {
        if (!pdfFile) throw new Error("Choose a PDF file.");
        await api.uploadQcDocumentPdf({ title: title.trim(), instructionId, reviewType: "QC", revision: revision.trim() || "A", file: pdfFile });
      } else {
        await api.createQcDocument({ title: title.trim(), instructionId, reviewType: "QC", googleDocUrl: googleDocUrl.trim(), revision: revision.trim() || "A", notes });
      }
      setMessage("QC document published.");
      setFormOpen(false);
      setTitle("");
      setGoogleDocUrl("");
      setPdfFile(null);
      setRevision("A");
      setNotes("");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to create QC document.");
    }
  }

  async function publishVersion() {
    if (!publishTarget) return;
    setError("");
    try {
      await api.publishQcDocument(publishTarget.id, { revision: revision.trim() || publishTarget.currentVersion || "A", notes });
      setMessage("QC document version published.");
      setPublishTarget(null);
      setRevision("A");
      setNotes("");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to publish QC document.");
    }
  }

  async function uploadVersion() {
    if (!uploadTarget || !pdfFile) return;
    setError("");
    try {
      await api.uploadQcDocumentRevision(uploadTarget.id, { revision: revision.trim() || uploadTarget.currentVersion || "A", file: pdfFile });
      setMessage("QC PDF version uploaded.");
      setUploadTarget(null);
      setPdfFile(null);
      setRevision("A");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to upload QC PDF.");
    }
  }

  async function openHistory(document: QcDocumentLink) {
    setHistoryTarget(document);
    setVersions(await api.qcDocumentVersions(document.id));
  }

  async function archiveDocument() {
    if (!archiveTarget) return;
    await api.archiveQcDocument(archiveTarget.id);
    setArchiveTarget(null);
    setMessage("QC document archived.");
    await load();
  }

  async function restoreDocument(document: QcDocumentLink) {
    await api.restoreQcDocument(document.id);
    setMessage("QC document restored.");
    await load();
  }

  async function permanentlyDeleteDocument() {
    if (!deleteTarget) return;
    await api.permanentlyDeleteQcDocument(deleteTarget.id);
    setDeleteTarget(null);
    setMessage("Archived QC document permanently deleted.");
    await load();
  }

  return (
    <PageLayout>
      <PageHeader title="QC Documents" actions={<Stack direction="row" spacing={1}><Button variant="outlined" onClick={() => setFolderUploadOpen(true)}>Upload Folder</Button><Button onClick={() => setFormOpen(true)}>Add QC Document</Button></Stack>} />
      <PageContent>
        {message && <Alert severity="success" onClose={() => setMessage("")}>{message}</Alert>}
        {error && <Alert severity="error" onClose={() => setError("")}>{error}</Alert>}
        <PageToolbar>
          <TextField size="small" label="Search QC Documents" value={search} onChange={(event) => setSearch(event.target.value)} />
          {search.trim() && <Button variant="outlined" onClick={() => setSearch("")}>Clear</Button>}
        </PageToolbar>
        {visibleDocuments.length === 0 ? (
          <EmptyState>No QC documents match the current search.</EmptyState>
        ) : (
        <div className="qc-responsive document-table-responsive">
        <DataTableShell className="qc-documents-mwi-table-shell">
          <TableContainer className="qc-table-container">
            <Table className="qc-documents-table" size="small" aria-label="Engineering QC document management">
              <colgroup>
                <col className="qc-col-documents-assembly" />
                <col className="qc-col-documents-name" />
                <col className="qc-col-documents-updated" />
                <col className="qc-col-documents-status" />
                <col className="qc-col-documents-actions" />
              </colgroup>
              <TableHead>
                <TableRow>
                  <TableCell>Assembly Number</TableCell>
                  <TableCell>Name</TableCell>
                  <TableCell>Updated</TableCell>
                  <TableCell>Signed Status</TableCell>
                  <TableCell align="right">Actions</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {visibleDocuments.map((document) => (
                  <TableRow key={document.id} hover>
                    <TableCell data-label="Assembly Number"><a className="data-link" href={instructionHref(document.assemblyNumber)}>{document.assemblyNumber}</a></TableCell>
                    <TableCell data-label="Name"><Stack direction="row" spacing={0.5} useFlexGap flexWrap="wrap"><span className="document-table-name" title={document.title}>{document.title}</span>{document.requiresIpqc && <StatusBadge tone="warning">IPQC Required</StatusBadge>}</Stack></TableCell>
                    <TableCell data-label="Updated">{mwiStyleDate(document.updatedAt)}</TableCell>
                    <TableCell data-label="Signed Status"><StatusBadge tone={document.archivedAt ? "neutral" : "success"}>{qcStatusLabel(document)}</StatusBadge></TableCell>
                    <TableCell data-label="Actions" align="right">
                      <Stack direction="row" spacing={1} justifyContent="flex-end" alignItems="center" style={{ flexWrap: "nowrap", minWidth: "max-content" }}>
                        <DocumentActionMenu
                          label={`Actions for ${document.title}`}
                          groups={{
                            document: [
                              ...(document.documentUrl ? [{ label: "Open Current PDF", onClick: () => window.open(document.documentUrl!, "_blank", "noopener,noreferrer") }] : []),
                              ...(document.sourceDocumentUrl ? [{ label: "Open Source Google Doc", onClick: () => window.open(document.sourceDocumentUrl!, "_blank", "noopener,noreferrer") }] : []),
                              { label: "Version History", onClick: () => void openHistory(document) },
                              { label: `Assembly: ${document.assemblyNumber} - ${document.assemblyName}`, onClick: () => window.open(instructionHref(document.assemblyNumber), "_self") }
                            ],
                            publishing: document.archivedAt ? [] : [
                              ...(document.sourceType === "google" ? [{ label: "Publish New Version", onClick: () => { setPublishTarget(document); setRevision(document.currentVersion || "A"); } }] : []),
                              { label: "Publish New PDF Version", onClick: () => { setUploadTarget(document); setRevision(document.currentVersion || "A"); } }
                            ],
                            manage: document.archivedAt
                              ? [
                                  { label: "Restore", onClick: () => void restoreDocument(document) },
                                  { label: "Permanently Delete", onClick: () => setDeleteTarget(document) }
                                ]
                              : [{ label: "Archive", onClick: () => setArchiveTarget(document) }]
                          }}
                        />
                        {qcDocumentOpenUrl(document) ? (
                          <Button size="small" variant="outlined" href={qcDocumentOpenUrl(document)!} target="_blank" rel="noopener noreferrer">
                            Open
                          </Button>
                        ) : (
                          <Tooltip title="Document Unavailable">
                            <span>
                              <Button size="small" variant="outlined" disabled>
                                Open
                              </Button>
                            </span>
                          </Tooltip>
                        )}
                      </Stack>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableContainer>
        </DataTableShell>
        </div>
        )}
      </PageContent>

      <Dialog open={formOpen} onClose={() => setFormOpen(false)} maxWidth="sm" fullWidth>
        <DialogTitle>Add QC Document</DialogTitle>
        <DialogContent sx={{ display: "grid", gap: 1.5, pt: 1 }}>
          <TextField label="Document Name" value={title} onChange={(event) => setTitle(event.target.value)} fullWidth />
          <InstructionAutocomplete
            instructions={instructions}
            value={instructionId}
            onChange={setInstructionId}
            label="Assembly Instruction"
            required
            loading={instructionsLoading}
            hideResultLimitHelper
            error={!instructionsLoading && error && instructions.length === 0 ? "Unable to load work instructions." : ""}
          />
          <TextField select label="Source" value={sourceType} onChange={(event) => setSourceType(event.target.value as "google" | "pdf")} fullWidth>
            <MenuItem value="google">Google Doc</MenuItem>
            <MenuItem value="pdf">Uploaded PDF</MenuItem>
          </TextField>
          {sourceType === "google" ? (
            <TextField label="Google Document URL" value={googleDocUrl} onChange={(event) => setGoogleDocUrl(event.target.value)} fullWidth />
          ) : (
            <Button variant="outlined" component="label">
              {pdfFile ? pdfFile.name : "Choose PDF"}
              <input hidden type="file" accept="application/pdf,.pdf" onChange={(event) => setPdfFile(event.target.files?.[0] ?? null)} />
            </Button>
          )}
          <TextField label="Version" value={revision} onChange={(event) => setRevision(event.target.value)} fullWidth />
          <TextField label="Publish Notes" value={notes} onChange={(event) => setNotes(event.target.value)} fullWidth multiline minRows={2} />
        </DialogContent>
        <DialogActions>
          <Button variant="outlined" onClick={() => setFormOpen(false)}>Cancel</Button>
          <Button onClick={() => void saveDocument()}>Publish</Button>
        </DialogActions>
      </Dialog>

      <QcFolderUploadDialog
        open={folderUploadOpen}
        onClose={() => setFolderUploadOpen(false)}
        onImported={async ({ imported, skipped, failed }) => {
          await load();
          setMessage(`${imported} document${imported === 1 ? "" : "s"} imported, ${skipped} skipped, ${failed} failed`);
        }}
      />

      <Dialog open={Boolean(publishTarget)} onClose={() => setPublishTarget(null)} maxWidth="sm" fullWidth>
        <DialogTitle>Publish New QC Version</DialogTitle>
        <DialogContent sx={{ display: "grid", gap: 1.5, pt: 1 }}>
          <TextField label="Version" value={revision} onChange={(event) => setRevision(event.target.value)} fullWidth />
          <TextField label="Publish Notes" value={notes} onChange={(event) => setNotes(event.target.value)} fullWidth multiline minRows={2} />
        </DialogContent>
        <DialogActions>
          <Button variant="outlined" onClick={() => setPublishTarget(null)}>Cancel</Button>
          <Button onClick={() => void publishVersion()}>Publish</Button>
        </DialogActions>
      </Dialog>

      <Dialog open={Boolean(uploadTarget)} onClose={() => setUploadTarget(null)} maxWidth="sm" fullWidth>
        <DialogTitle>Publish New QC Version</DialogTitle>
        <DialogContent sx={{ display: "grid", gap: 1.5, pt: 1 }}>
          <TextField label="Version" value={revision} onChange={(event) => setRevision(event.target.value)} fullWidth />
          <Button variant="outlined" component="label">
            {pdfFile ? pdfFile.name : "Choose PDF"}
            <input hidden type="file" accept="application/pdf,.pdf" onChange={(event) => setPdfFile(event.target.files?.[0] ?? null)} />
          </Button>
        </DialogContent>
        <DialogActions>
          <Button variant="outlined" onClick={() => setUploadTarget(null)}>Cancel</Button>
          <Button onClick={() => void uploadVersion()}>Publish</Button>
        </DialogActions>
      </Dialog>

      <Dialog open={Boolean(historyTarget)} onClose={() => setHistoryTarget(null)} maxWidth="md" fullWidth>
        <DialogTitle>Version History</DialogTitle>
        <DialogContent>
          <Table size="small">
            <TableHead><TableRow><TableCell>Version</TableCell><TableCell>Published</TableCell><TableCell>By</TableCell><TableCell>Checksum</TableCell><TableCell align="right">Open</TableCell></TableRow></TableHead>
            <TableBody>
              {versions.map((version) => (
                <TableRow key={version.id}>
                  <TableCell>{version.versionNumber}{version.isCurrent ? " (current)" : ""}</TableCell>
                  <TableCell>{formatDate(version.publishedAt)}</TableCell>
                  <TableCell>{version.publishedBySnapshot}</TableCell>
                  <TableCell><TruncatedText>{version.artifactChecksum}</TruncatedText></TableCell>
                  <TableCell align="right">{version.artifactUrl && <Button size="small" variant="outlined" href={version.artifactUrl} target="_blank">Open</Button>}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </DialogContent>
        <DialogActions><Button onClick={() => setHistoryTarget(null)}>Close</Button></DialogActions>
      </Dialog>

      <Dialog open={Boolean(archiveTarget)} onClose={() => setArchiveTarget(null)}>
        <DialogTitle>Archive QC Document?</DialogTitle>
        <DialogActions>
          <Button variant="outlined" onClick={() => setArchiveTarget(null)}>Cancel</Button>
          <Button onClick={() => void archiveDocument()}>Archive</Button>
        </DialogActions>
      </Dialog>

      <Dialog open={Boolean(deleteTarget)} onClose={() => setDeleteTarget(null)}>
        <DialogTitle>Permanently Delete Archived QC Document?</DialogTitle>
        <DialogActions>
          <Button variant="outlined" onClick={() => setDeleteTarget(null)}>Cancel</Button>
          <Button color="error" onClick={() => void permanentlyDeleteDocument()}>Delete</Button>
        </DialogActions>
      </Dialog>
    </PageLayout>
  );
}

export function QCDocuments() {
  const [documents, setDocuments] = useState<QcDocumentLink[]>([]);
  const [search, setSearch] = useState(() => new URLSearchParams(window.location.search).get("assembly") ?? "");
  const [error, setError] = useState("");

  useEffect(() => {
    void api.qcDocuments().then(setDocuments).catch((err) => setError(err instanceof Error ? err.message : "Unable to load QC documents."));
  }, []);

  const visibleDocuments = useMemo(() => searchQcDocuments(documents, search), [documents, search]);

  return (
    <PageLayout>
      <PageHeader title="QC Documents" />
      <PageContent>
        {error && <Alert severity="error" onClose={() => setError("")}>{error}</Alert>}
        <PageToolbar>
          <TextField className="qc-documents-search" size="small" label="Search QC Documents" value={search} onChange={(event) => setSearch(event.target.value)} />
          {search.trim() && <Button variant="outlined" onClick={() => setSearch("")}>Clear</Button>}
        </PageToolbar>
        <AppSection>
          {visibleDocuments.length === 0 ? (
            <div className="qc-responsive"><EmptyState>No QC documents match the current search.</EmptyState></div>
          ) : (
          <div className="qc-responsive document-table-responsive">
          <DataTableShell className="qc-documents-mwi-table-shell">
            <TableContainer className="qc-table-container">
              <Table className="qc-documents-table" size="small" aria-label="QC document library">
                <colgroup>
                  <col className="qc-col-documents-assembly" />
                  <col className="qc-col-documents-name" />
                  <col className="qc-col-documents-updated" />
                  <col className="qc-col-documents-status" />
                  <col className="qc-col-documents-actions" />
                </colgroup>
                <TableHead>
                  <TableRow>
                    <TableCell>Assembly Number</TableCell>
                    <TableCell>Name</TableCell>
                    <TableCell>Updated</TableCell>
                    <TableCell>Signed Status</TableCell>
                    <TableCell align="right">Actions</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {visibleDocuments.map((document) => (
                    <TableRow key={document.id} hover>
                      <TableCell data-label="Assembly Number"><a className="data-link" href={instructionHref(document.assemblyNumber)}>{document.assemblyNumber}</a></TableCell>
                      <TableCell data-label="Name"><Stack direction="row" spacing={0.5} useFlexGap flexWrap="wrap"><span className="document-table-name" title={document.title}>{document.title}</span>{document.requiresIpqc && <StatusBadge tone="warning">IPQC Required</StatusBadge>}</Stack></TableCell>
                      <TableCell data-label="Updated">{mwiStyleDate(document.updatedAt)}</TableCell>
                      <TableCell data-label="Signed Status"><StatusBadge tone={document.archivedAt ? "neutral" : "success"}>{qcStatusLabel(document)}</StatusBadge></TableCell>
                      <TableCell data-label="Actions" align="right">
                        <Stack direction="row" spacing={1} justifyContent="flex-end" alignItems="center" style={{ flexWrap: "nowrap", minWidth: "max-content" }}>
                          <DocumentActionMenu
                            label={`Actions for ${document.assemblyNumber}`}
                            groups={{ document: [
                              ...(document.documentUrl ? [{ label: "Open Current Document", onClick: () => window.open(document.documentUrl!, "_blank", "noopener,noreferrer") }] : []),
                              ...(document.sourceDocumentUrl ? [{ label: "Open Source Google Doc", onClick: () => window.open(document.sourceDocumentUrl!, "_blank", "noopener,noreferrer") }] : []),
                              { label: "View Version History", onClick: () => window.open(instructionHref(document.assemblyNumber), "_self") },
                              { label: "View Related Assembly", onClick: () => window.open(instructionHref(document.assemblyNumber), "_self") },
                              { label: "View Related QC Jobs", onClick: () => window.open("/qc", "_self") }
                            ] }}
                          />
                          {qcDocumentOpenUrl(document) ? (
                            <Button size="small" variant="outlined" href={qcDocumentOpenUrl(document)!} target="_blank" rel="noopener noreferrer">
                              Open
                            </Button>
                          ) : (
                            <Tooltip title="Document Unavailable">
                              <span>
                                <Button size="small" variant="outlined" disabled>
                                  Open
                                </Button>
                              </span>
                            </Tooltip>
                          )}
                        </Stack>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableContainer>
          </DataTableShell>
          <div className="qc-card-list qc-documents-card-list">
            {visibleDocuments.map((document) => (
              <article className="qc-card qc-document-card" key={document.id}>
                <div className="qc-document-card-body">
                  <div className="qc-card-main">
                    <a className="data-link qc-card-title" href={document.documentUrl ?? instructionHref(document.assemblyNumber)} title={document.title}>{document.title}</a>
                    <span className="qc-card-subtitle" title={`${document.assemblyNumber} - ${document.assemblyName}`}>
                      {document.assemblyNumber} · {document.assemblyName}
                    </span>
                  </div>
                  <div className="qc-card-meta qc-document-card-meta">
                    <span>{document.requiresIpqc ? "IPQC Required + Final QC" : "Final QC"}</span>
                    <span>{sourceTypeLabel(document.sourceType)}</span>
                    <span>Version {document.currentVersion}</span>
                    <span>Updated {formatDate(document.updatedAt)}</span>
                  </div>
                </div>
                <div className="qc-document-card-actions">
                  <DocumentActionMenu
                    label={`Actions for ${document.assemblyNumber}`}
                    groups={{ document: [
                      ...(document.documentUrl ? [{ label: "Open Current Document", onClick: () => window.open(document.documentUrl!, "_blank", "noopener,noreferrer") }] : []),
                      ...(document.sourceDocumentUrl ? [{ label: "Open Source Google Doc", onClick: () => window.open(document.sourceDocumentUrl!, "_blank", "noopener,noreferrer") }] : []),
                      { label: "View Version History", onClick: () => window.open(instructionHref(document.assemblyNumber), "_self") },
                      { label: "View Related Assembly", onClick: () => window.open(instructionHref(document.assemblyNumber), "_self") },
                      { label: "View Related QC Jobs", onClick: () => window.open("/qc", "_self") }
                    ] }}
                  />
                  {document.documentUrl ? <a className="data-link qc-card-link" href={document.documentUrl} target="_blank" rel="noopener noreferrer">Open current document</a> : <span className="technician-unassigned">No published document</span>}
                </div>
              </article>
            ))}
          </div>
          </div>
          )}
        </AppSection>
      </PageContent>
    </PageLayout>
  );
}
