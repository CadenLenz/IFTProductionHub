import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Alert, Box, Button, Card, CardContent, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, Stack, Tab as MuiTab, Tabs as MuiTabs, TextField, Typography } from "@mui/material";
import { ChevronRight, ClipboardCheck, ClipboardList, Clock3, FolderOpen, List, PlayCircle, Search, Wrench } from "lucide-react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Document, Page, pdfjs } from "react-pdf";
import "react-pdf/dist/Page/TextLayer.css";
import "react-pdf/dist/Page/AnnotationLayer.css";
import type { AcknowledgementAssignment, AuthSession, JobSession, ProductionJob, QcReviewType, ResolvedInstruction } from "../types/domain";
import { API_BASE_URL, api } from "../services/api";
import { PdfInstructionViewer } from "../components/PdfInstructionViewer";
import { AppCard, AppEmptyState, AppSection, PageContent, PageHeader, PageLayout, StatusBadge } from "../components/PageLayout";
import { productionStatusTone, type ProductionStatusTone } from "../components/productionStatus";
import { splitTechnicianAcknowledgements, technicianAcknowledgementHref, technicianAcknowledgementStatusLabel } from "./technicianAcknowledgements";
import { formatDate } from "../utils/dateFormat";
import {
  canExecuteTechnicianWorkflow,
  instructionOriginFromSearch,
  instructionReturnHref,
  instructionReturnLabel,
  instructionViewerHref,
  searchTechnicianInstructions,
  type InstructionSearchResult
} from "./technicianInstructionSearch";
import {
  formatJobTime,
  productionJobElapsedSeconds,
  qcJobElapsedSeconds,
  technicianJobActionState,
  technicianJobHref,
  technicianJobIdFromPath,
  technicianJobOriginFromSearch,
  technicianJobReturn
} from "./technicianJobExecution";

pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).toString();

type View = "home" | "work" | "jobs" | "acknowledgements";
type HomeWorkTab = "assigned" | "in_progress" | "on_hold";

function assemblyFromPath() {
  const match = window.location.pathname.match(/^\/instructions\/(.+)$/);
  return match ? decodeURIComponent(match[1]) : "";
}

function assemblyFromInput(value: string) {
  const trimmed = value.trim();
  try {
    const url = new URL(trimmed);
    const match = url.pathname.match(/^\/instructions\/(.+)$/);
    return match ? decodeURIComponent(match[1]) : trimmed;
  } catch {
    return trimmed;
  }
}

interface Props {
  session?: AuthSession;
  view?: "home" | "instructions" | "jobs" | "acknowledgements";
}

export function TechnicianStation({ session, view: requestedView = "home" }: Props) {
  const initialAssembly = useMemo(() => assemblyFromPath(), []);
  const initialProductionJobId = useMemo(() => technicianJobIdFromPath(window.location.pathname), []);
  const initialAcknowledgementId = useMemo(() => new URLSearchParams(window.location.search).get("assignment"), []);
  const returnOrigin = useMemo(() => instructionOriginFromSearch(window.location.search), []);
  const jobReturnOrigin = useMemo(() => technicianJobOriginFromSearch(window.location.search), []);
  const canExecuteWork = canExecuteTechnicianWorkflow(session?.user?.role);
  const [view, setView] = useState<View>(requestedView === "instructions" ? "work" : requestedView);
  const [query, setQuery] = useState(initialAssembly);
  const [instructionSearchResults, setInstructionSearchResults] = useState<InstructionSearchResult[]>([]);
  const [instructionSearchSubmitted, setInstructionSearchSubmitted] = useState(false);
  const [resolved, setResolved] = useState<ResolvedInstruction | null>(null);
  const [jobs, setJobs] = useState<JobSession[]>([]);
  const [productionJobs, setProductionJobs] = useState<ProductionJob[]>([]);
  const [availableProductionJobs, setAvailableProductionJobs] = useState<ProductionJob[]>([]);
  const [productionJobsLoading, setProductionJobsLoading] = useState(true);
  const [pickupJobId, setPickupJobId] = useState("");
  const [homeSearch, setHomeSearch] = useState("");
  const [homeWorkTab, setHomeWorkTab] = useState<HomeWorkTab>("assigned");
  const [selectedProductionJob, setSelectedProductionJob] = useState<ProductionJob | null>(null);
  const [selectedJob, setSelectedJob] = useState<JobSession | null>(null);
  const [acknowledgements, setAcknowledgements] = useState<AcknowledgementAssignment[]>([]);
  const [openAcknowledgement, setOpenAcknowledgement] = useState<AcknowledgementAssignment | null>(null);
  const [acknowledgementPageCount, setAcknowledgementPageCount] = useState(0);
  const [acknowledgementPageWidth, setAcknowledgementPageWidth] = useState(900);
  const [confirmingRead, setConfirmingRead] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [qcFailureReason, setQcFailureReason] = useState("");
  const [qcFailureDialogOpen, setQcFailureDialogOpen] = useState(false);
  const [flushSignal, setFlushSignal] = useState(0);
  const [executionClockNow, setExecutionClockNow] = useState(() => Date.now());
  const [executionClockHeldAt, setExecutionClockHeldAt] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const acknowledgementViewerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setExecutionClockHeldAt(null);
    setExecutionClockNow(Date.now());
  }, [selectedProductionJob?.id]);

  useEffect(() => {
    const technicianTimerActive = selectedProductionJob?.status === "IN_PROGRESS"
      && Boolean(selectedProductionJob.activeExecutionStartedAt)
      && executionClockHeldAt === null;
    const qcTimerActive = Boolean(
      selectedProductionJob?.qcTiming?.activeStartedAt
      && selectedProductionJob.qcReviewerId === session?.user?.id
    );
    if (!technicianTimerActive && !qcTimerActive) return;
    setExecutionClockNow(Date.now());
    const interval = window.setInterval(() => setExecutionClockNow(Date.now()), 1000);
    return () => window.clearInterval(interval);
  }, [selectedProductionJob?.status, selectedProductionJob?.activeExecutionStartedAt, selectedProductionJob?.qcTiming?.activeStartedAt, selectedProductionJob?.qcReviewerId, session?.user?.id, executionClockHeldAt]);
  async function loadJobs() {
    const nextJobs = await api.technicianJobs();
    setJobs(nextJobs);
    setSelectedJob((current) => {
      if (!current) return nextJobs.find((job) => job.status === "active" && job.instructionId === resolved?.instruction.id) ?? null;
      return nextJobs.find((job) => job.id === current.id) ?? null;
    });
    return nextJobs;
  }

  async function loadAcknowledgements() {
    setAcknowledgements(await api.technicianAcknowledgements());
  }

  async function loadProductionJobs() {
    setProductionJobsLoading(true);
    try {
      const [nextJobs, nextAvailableJobs] = await Promise.all([
        api.productionJobs("my"),
        api.productionJobs("available")
      ]);
      setProductionJobs(nextJobs);
      setAvailableProductionJobs(nextAvailableJobs);
      return nextJobs;
    } finally {
      setProductionJobsLoading(false);
    }
  }

  async function ensureViewingSession(job: ProductionJob, publicationId: string) {
    if (!canExecuteWork || !session?.user || job.startedByTechnicianId !== session.user.id) return null;
    const currentJobs = await api.technicianJobs();
    setJobs(currentJobs);
    const matching = currentJobs.find((candidate) =>
      candidate.instructionId === job.instructionId &&
      candidate.publicationId === publicationId &&
      (candidate.status === "active" || candidate.status === "paused")
    );
    if (matching?.status === "active") {
      setSelectedJob(matching);
      return matching;
    }
    if (matching?.status === "paused") {
      const resumed = await api.resumeJob(matching.id);
      setSelectedJob(resumed);
      await loadJobs();
      return resumed;
    }
    const result = await api.startJob({
      instructionId: job.instructionId,
      assemblyNumber: job.assemblyNumber,
      publicationId,
      productionJobId: job.id,
      startNew: true
    });
    setSelectedJob(result.job);
    await loadJobs();
    return result.job;
  }

  async function resolveProductionJob(jobId: string) {
    setLoading(true);
    setError("");
    try {
      const context = await api.productionJobContext(jobId);
      setSelectedProductionJob(context.job);
      setResolved({ assemblyNumber: context.job.assemblyNumber, instruction: context.instruction, publication: context.publication });
      setQuery(context.job.assemblyNumber);
      setView("work");
      if (context.job.status === "IN_PROGRESS" && context.job.startedByTechnicianId === session?.user?.id) {
        await ensureViewingSession(context.job, context.publication.id);
      }
    } catch (err) {
      setSelectedProductionJob(null);
      setResolved(null);
      setError(err instanceof Error ? err.message : "Unable to open that production job.");
    } finally {
      setLoading(false);
    }
  }

  async function resolve(value = query, pushRoute = true) {
    const assemblyNumber = assemblyFromInput(value);
    if (!assemblyNumber) {
      setError("Enter an Assembly Number.");
      return;
    }
    setLoading(true);
    setError("");
    setMessage("");
    try {
      const result = await api.resolveTechnician({ assemblyNumber });
      setResolved(result);
      setQuery(result.assemblyNumber);
      setSelectedJob(jobs.find((job) => job.instructionId === result.instruction.id && job.status === "active") ?? null);
      setView("work");
      if (pushRoute) {
        window.history.pushState(null, "", instructionViewerHref(result.assemblyNumber, returnOrigin));
        window.dispatchEvent(new PopStateEvent("popstate"));
      }
      if (!result.publication) setError("No published PDF exists for this assembly.");
    } catch (err) {
      setResolved(null);
      setError(err instanceof Error ? err.message : "Unable to find that work instruction.");
    } finally {
      setLoading(false);
    }
  }

  async function performInstructionSearch(value = query) {
    const search = value.trim();
    if (!search) return;
    setLoading(true);
    setError("");
    setInstructionSearchSubmitted(true);
    try {
      setInstructionSearchResults(await searchTechnicianInstructions(search, API_BASE_URL));
    } catch (searchError) {
      setInstructionSearchResults([]);
      setError(searchError instanceof Error ? searchError.message : "Unable to search work instructions.");
    } finally {
      setLoading(false);
    }
  }

  function clearInstructionSearch() {
    setQuery("");
    setInstructionSearchResults([]);
    setInstructionSearchSubmitted(false);
    setError("");
  }

  function selectDashboardView(nextView: View) {
    setView(nextView);
    const tab = nextView === "home" ? "" : nextView === "work" ? "instructions" : nextView;
    window.history.pushState(null, "", tab ? `/technician?tab=${tab}` : "/technician");
  }

  useEffect(() => {
    if (initialProductionJobId) {
      void Promise.all([resolveProductionJob(initialProductionJobId), loadProductionJobs(), loadAcknowledgements()]).catch(() => undefined);
      return;
    }
    if (initialAssembly) void resolve(initialAssembly, false);
    const loads = [loadProductionJobs(), loadJobs(), loadAcknowledgements()];
    void Promise.all(loads).catch(() => undefined);
  }, [initialAssembly, initialProductionJobId, canExecuteWork]);

  useEffect(() => {
    if (resolved?.publication) return;
    setView(requestedView === "instructions" ? "work" : requestedView);
  }, [requestedView, resolved?.publication]);

  useEffect(() => setAcknowledgementPageCount(0), [openAcknowledgement?.id]);

  useEffect(() => {
    if (!initialAcknowledgementId) return;
    const assigned = acknowledgements.find((item) => item.id === initialAcknowledgementId);
    if (assigned) setOpenAcknowledgement(assigned);
  }, [acknowledgements, initialAcknowledgementId]);

  useEffect(() => {
    function updateAcknowledgementPageWidth() {
      const width = Math.min(900, Math.max(320, (acknowledgementViewerRef.current?.clientWidth ?? 940) - 48));
      setAcknowledgementPageWidth(width);
    }
    updateAcknowledgementPageWidth();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(updateAcknowledgementPageWidth);
    if (acknowledgementViewerRef.current) observer?.observe(acknowledgementViewerRef.current);
    window.addEventListener("resize", updateAcknowledgementPageWidth);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", updateAcknowledgementPageWidth);
    };
  }, [openAcknowledgement]);

  async function submitProductionToReview(job: ProductionJob, reviewType: QcReviewType) {
    setFlushSignal((value) => value + 1);
    setExecutionClockHeldAt(Date.now());
    setError("");
    try {
      const updated = await api.submitProductionJobToQc(job.id, reviewType);
      setSelectedProductionJob(updated);
      if (selectedJob?.status === "active") await api.pauseJob(selectedJob.id).catch(() => undefined);
      await loadProductionJobs();
      setMessage(reviewType === "IPQC" ? "Submitted to IPQC." : "Submitted to QC.");
    } catch (err) {
      setExecutionClockHeldAt(null);
      setError(err instanceof Error ? err.message : `Unable to submit to ${reviewType}.`);
    }
  }

  async function completeQcReview(job: ProductionJob, result: "pass" | "fail", notes?: string) {
    setError("");
    try {
      const updated = await api.reviewQcJob(job.id, { result, notes });
      setSelectedProductionJob(updated);
      await loadProductionJobs();
      setMessage(result === "pass" ? "QC passed." : "QC failed and returned for rework.");
      setQcFailureDialogOpen(false);
      setQcFailureReason("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to complete the QC review.");
    }
  }

  async function controlQcReview(job: ProductionJob, action: "pause" | "resume" | "stop") {
    setError("");
    try {
      const updated = action === "pause"
        ? await api.pauseQcReview(job.id)
        : action === "resume"
          ? await api.resumeQcReview(job.id)
          : await api.stopQcReview(job.id);
      setSelectedProductionJob(updated);
      await loadProductionJobs();
      setMessage(action === "pause" ? "QC work paused." : action === "resume" ? "QC work resumed." : "QC work stopped and released.");
    } catch (err) {
      setError(err instanceof Error ? err.message : `Unable to ${action} QC work.`);
    }
  }

  async function startProductionExecution(job: ProductionJob, openViewer = false) {
    setError("");
    try {
      const updated = await api.startProductionJob(job.id);
      setSelectedProductionJob(updated);
      setExecutionClockHeldAt(null);
      if (openViewer) {
        window.history.pushState(null, "", technicianJobHref(updated.id, "home"));
        window.dispatchEvent(new PopStateEvent("popstate"));
        await resolveProductionJob(updated.id);
      } else if (resolved?.publication) {
        await ensureViewingSession(updated, resolved.publication.id);
      }
      await loadProductionJobs();
      setMessage("Job started.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to start this production job.");
    }
  }

  async function pauseProductionExecution(job: ProductionJob) {
    setFlushSignal((value) => value + 1);
    setExecutionClockHeldAt(Date.now());
    setError("");
    try {
      const updated = await api.pauseProductionJob(job.id);
      setSelectedProductionJob(updated);
      if (selectedJob?.status === "active") {
        const paused = await api.pauseJob(selectedJob.id).catch(() => null);
        if (paused) setSelectedJob(paused);
      }
      await Promise.all([loadJobs(), loadProductionJobs()]);
      setMessage("Job paused.");
    } catch (err) {
      setExecutionClockHeldAt(null);
      setError(err instanceof Error ? err.message : "Unable to pause this production job.");
    }
  }

  async function resumeProductionExecution(job: ProductionJob) {
    setError("");
    try {
      const updated = await api.resumeProductionJob(job.id);
      setSelectedProductionJob(updated);
      setExecutionClockHeldAt(null);
      if (resolved?.publication) await ensureViewingSession(updated, resolved.publication.id);
      await loadProductionJobs();
      setMessage("Job resumed.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to resume this production job.");
    }
  }

  async function pickupAvailableJob(job: ProductionJob) {
    if (pickupJobId) return;
    setPickupJobId(job.id);
    try {
      await startProductionExecution(job, true);
    } finally {
      setPickupJobId("");
    }
  }

  async function confirmAcknowledgementRead() {
    if (!openAcknowledgement || confirmingRead) return;
    setError("");
    setConfirmingRead(true);
    try {
      await api.markAcknowledgementViewed(openAcknowledgement.documentId, openAcknowledgement.id);
      await api.confirmAcknowledgementRead(openAcknowledgement.documentId, openAcknowledgement.id);
      setMessage("Acknowledgment marked as read.");
      setOpenAcknowledgement(null);
      await loadAcknowledgements();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to confirm this acknowledgment.");
    } finally {
      setConfirmingRead(false);
    }
  }

  const activeDocumentJob = selectedProductionJob && selectedJob?.status === "active" && selectedJob.instructionId === resolved?.instruction.id ? selectedJob : null;
  const currentWork = productionJobs.filter((job) => !["COMPLETE", "CANCELLED", "ARCHIVED"].includes(job.status));
  const assignedWork = currentWork.filter((job) => ["AVAILABLE", "ASSIGNED", "QC_FAILED", "AWAITING_QC"].includes(job.status));
  const inProgressWork = currentWork.filter((job) => job.status === "IN_PROGRESS");
  const onHoldWork = currentWork.filter((job) => job.status === "PAUSED");
  const visibleHomeWork = (homeWorkTab === "assigned" ? assignedWork : homeWorkTab === "in_progress" ? inProgressWork : onHoldWork).slice(0, 5);
  const readyAvailableWork = availableProductionJobs.filter((job) =>
    !job.assignedTechnicianId &&
    !job.startedByTechnicianId &&
    ["AVAILABLE", "ASSIGNED", "QC_FAILED"].includes(job.status)
  ).slice(0, 4);
  const resumableWork = currentWork.find((job) => job.status === "IN_PROGRESS") ?? currentWork.find((job) => job.status === "PAUSED") ?? null;
  const pendingAcknowledgements = acknowledgements.filter((doc) => doc.status !== "signed");
  const jobActionState = selectedProductionJob
    ? technicianJobActionState(selectedProductionJob, session?.user?.id, session?.user?.role)
    : null;
  const executionElapsedSeconds = selectedProductionJob
    ? productionJobElapsedSeconds(selectedProductionJob, executionClockHeldAt ?? executionClockNow)
    : 0;
  const qcElapsedSeconds = qcJobElapsedSeconds(selectedProductionJob?.qcTiming, executionClockNow);
  const showQcTime = Boolean(selectedProductionJob && jobReturnOrigin === "qc");
  const ownsQcReview = Boolean(
    selectedProductionJob
    && jobReturnOrigin === "qc"
    && selectedProductionJob.status === "AWAITING_QC"
    && selectedProductionJob.qcReviewerId === session?.user?.id
  );
  const qcTimingActive = Boolean(ownsQcReview && selectedProductionJob?.qcTiming.activeStartedAt);
  const canCompleteQcReview = ownsQcReview && qcTimingActive;
  const showExecutionOwner = Boolean(
    selectedProductionJob?.startedByTechnicianName &&
    selectedProductionJob.startedByTechnicianId !== session?.user?.id
  );
  const viewerActions = selectedProductionJob && jobActionState ? (
    <Stack direction="row" spacing={0.75} alignItems="center" flexWrap="wrap" sx={{ flex: "0 1 auto" }}>
      <TechnicianExecutionStat
        kind="work-order"
        label="Work Order"
        value={selectedProductionJob.workOrderNumber ?? "Legacy"}
        status={selectedProductionJob.statusLabel ?? selectedProductionJob.status}
        statusTone={productionStatusTone(selectedProductionJob.status)}
      />
      <TechnicianExecutionStat kind="time" label="Job Time" value={formatJobTime(executionElapsedSeconds)} />
      {showQcTime && (
        <TechnicianExecutionStat
          kind="time"
          label="QC Time"
          value={selectedProductionJob.qcTiming ? formatJobTime(qcElapsedSeconds) : "Unavailable"}
          status={selectedProductionJob.qcTiming?.activeReviewType === "IPQC"
            ? "IPQC"
            : selectedProductionJob.qcTiming?.activeReviewType === "QC"
              ? "Final QC"
              : undefined}
        />
      )}
      <Stack direction="row" spacing={0.75} alignItems="center" flexWrap="wrap">
        {jobActionState.canStart && <Button onClick={() => void startProductionExecution(selectedProductionJob)}>Start</Button>}
        {jobActionState.canPause && <Button variant="outlined" onClick={() => void pauseProductionExecution(selectedProductionJob)}>Pause</Button>}
        {jobActionState.canResume && <Button onClick={() => void resumeProductionExecution(selectedProductionJob)}>Resume</Button>}
        {jobActionState.reviewTypes.includes("IPQC") && <Button variant="outlined" onClick={() => void submitProductionToReview(selectedProductionJob, "IPQC")}>Submit to IPQC</Button>}
        {jobActionState.reviewTypes.includes("QC") && <Button variant="outlined" onClick={() => void submitProductionToReview(selectedProductionJob, "QC")}>Submit to QC</Button>}
        {ownsQcReview && qcTimingActive && <Button variant="outlined" onClick={() => void controlQcReview(selectedProductionJob, "pause")}>Pause</Button>}
        {ownsQcReview && !qcTimingActive && <Button onClick={() => void controlQcReview(selectedProductionJob, "resume")}>Resume</Button>}
        {ownsQcReview && <Button variant="outlined" onClick={() => void controlQcReview(selectedProductionJob, "stop")}>Stop</Button>}
        {canCompleteQcReview && <Button color="success" variant="contained" onClick={() => void completeQcReview(selectedProductionJob, "pass")}>Pass</Button>}
        {canCompleteQcReview && <Button color="error" variant="contained" onClick={() => setQcFailureDialogOpen(true)}>Fail</Button>}
      </Stack>
      {showExecutionOwner && jobReturnOrigin !== "qc" && <Typography variant="caption">Owner {selectedProductionJob.startedByTechnicianName}</Typography>}
      {jobActionState.message && jobReturnOrigin !== "qc" && <Typography variant="caption">{jobActionState.message}</Typography>}
    </Stack>
  ) : null;
  const pageTitle = "Technician Dashboard";

  if (resolved?.publication) {
    return (
      <Box sx={{ bgcolor: "background.paper" }}>
        <Box sx={{ p: { xs: 1, md: 2 } }}>
          {error && <Alert severity="warning" sx={{ mb: 1 }} onClose={() => setError("")}>{error}</Alert>}
          {message && <Alert severity="success" sx={{ mb: 1 }} onClose={() => setMessage("")}>{message}</Alert>}
          <PdfInstructionViewer
            instruction={resolved.instruction}
            publication={resolved.publication}
            jobSession={activeDocumentJob}
            flushSignal={flushSignal}
            trackingPaused={!activeDocumentJob}
            actions={viewerActions}
            productionExecutionHeader={Boolean(selectedProductionJob)}
            returnLabel={selectedProductionJob ? technicianJobReturn(jobReturnOrigin).label : instructionReturnLabel(returnOrigin)}
            onReturnToSearch={() => {
              setResolved(null);
              setSelectedProductionJob(null);
              window.history.pushState(null, "", selectedProductionJob ? technicianJobReturn(jobReturnOrigin).href : instructionReturnHref(returnOrigin));
              window.dispatchEvent(new PopStateEvent("popstate"));
            }}
          />
          <Dialog open={qcFailureDialogOpen} onClose={() => setQcFailureDialogOpen(false)} maxWidth="sm" fullWidth>
            <DialogTitle>Fail QC Review</DialogTitle>
            <DialogContent sx={{ pt: 1 }}>
              <TextField
                autoFocus
                fullWidth
                label="Failure Reason"
                minRows={3}
                multiline
                value={qcFailureReason}
                onChange={(event) => setQcFailureReason(event.target.value)}
              />
            </DialogContent>
            <DialogActions>
              <Button variant="outlined" onClick={() => setQcFailureDialogOpen(false)}>Cancel</Button>
              <Button
                color="error"
                variant="contained"
                disabled={!qcFailureReason.trim() || !selectedProductionJob}
                onClick={() => selectedProductionJob && void completeQcReview(selectedProductionJob, "fail", qcFailureReason.trim())}
              >
                Fail
              </Button>
            </DialogActions>
          </Dialog>
        </Box>
      </Box>
    );
  }

  return (
    <Box sx={{ bgcolor: "background.paper" }}>
      <PageLayout>
        {view === "home" ? (
          <header className="technician-home-header">
            <section className="technician-home-heading">
              <h1>Technician Dashboard</h1>
            </section>
            <form
              className="technician-global-search"
              onSubmit={(event) => {
                event.preventDefault();
                const value = homeSearch.trim();
                if (!value) return;
                setQuery(value);
                setView("work");
                window.history.pushState(null, "", "/?tab=instructions");
                void performInstructionSearch(value);
              }}
            >
              <Search aria-hidden="true" />
              <input aria-label="Search assemblies, jobs, and documents" placeholder="Search assemblies, jobs, documents..." value={homeSearch} onChange={(event) => setHomeSearch(event.target.value)} />
              <kbd>Ctrl / ⌘ K</kbd>
            </form>
          </header>
        ) : <PageHeader title={pageTitle} />}
        <MuiTabs
          className="engineering-section-tabs technician-section-tabs"
          aria-label="Technician dashboard sections"
          value={view}
          onChange={(_event, nextView: View) => selectDashboardView(nextView)}
          variant="scrollable"
          scrollButtons="auto"
        >
          <MuiTab value="home" label="Overview" />
          <MuiTab value="work" label="Work Instructions" />
          <MuiTab value="jobs" label="Jobs" />
          <MuiTab value="acknowledgements" label={pendingAcknowledgements.length > 0 ? `Acknowledgements (${pendingAcknowledgements.length})` : "Acknowledgements"} />
        </MuiTabs>
        <PageContent>
        {message && <Alert severity="success" onClose={() => setMessage("")}>{message}</Alert>}
        {error && <Alert severity="warning" onClose={() => setError("")}>{error}</Alert>}

        {view === "home" && (
          <main className="technician-home-workspace">
            <section className="technician-home-column">
              <section className="technician-work-panel technician-my-work" aria-labelledby="technician-my-work-title">
                <TechnicianHomePanelHeader icon={<ClipboardList />} title="My Work" titleId="technician-my-work-title" tone="orange" />
                <nav className="technician-work-tabs" aria-label="My work status">
                  <button className={homeWorkTab === "assigned" ? "active" : ""} type="button" onClick={() => setHomeWorkTab("assigned")}>My Assigned ({assignedWork.length})</button>
                  <button className={homeWorkTab === "in_progress" ? "active" : ""} type="button" onClick={() => setHomeWorkTab("in_progress")}>In Progress ({inProgressWork.length})</button>
                  <button className={homeWorkTab === "on_hold" ? "active" : ""} type="button" onClick={() => setHomeWorkTab("on_hold")}>On Hold ({onHoldWork.length})</button>
                </nav>
                <TechnicianHomeJobsTable jobs={visibleHomeWork} loading={productionJobsLoading} origin="home" showStatus />
                <a className="technician-panel-link" href="/technician?tab=jobs"><List aria-hidden="true" />View all assigned jobs<ChevronRight aria-hidden="true" /></a>
              </section>

              <section className="technician-work-panel technician-resources" aria-labelledby="technician-resources-title">
                <TechnicianHomePanelHeader icon={<Wrench />} title="Tools & Resources" titleId="technician-resources-title" tone="blue" />
                <section className="technician-resource-grid">
                  <TechnicianResourceShortcut href="/technician?tab=jobs" icon={<FolderOpen />} title="Job Viewer" tone="blue" />
                  <TechnicianResourceShortcut href="/technician?tab=acknowledgements" icon={<ClipboardCheck />} title="Acknowledgements" tone="purple" />
                </section>
              </section>
            </section>

            <section className="technician-home-side-column">
              <section className="technician-work-panel" aria-labelledby="technician-available-work-title">
                <TechnicianHomePanelHeader icon={<Clock3 />} title="Available Work" titleId="technician-available-work-title" tone="blue" />
                <nav className="technician-work-tabs" aria-label="Available work status"><span className="active">Ready to Pick ({readyAvailableWork.length})</span></nav>
                <TechnicianHomeJobsTable
                  jobs={readyAvailableWork}
                  loading={productionJobsLoading}
                  origin="home"
                  action={(job) => (
                    <Button size="small" variant="outlined" disabled={!canExecuteWork || Boolean(pickupJobId)} onClick={() => void pickupAvailableJob(job)}>
                      {pickupJobId === job.id ? "Picking Up..." : "Pick Up"}
                    </Button>
                  )}
                />
                <a className="technician-panel-link" href="/production?view=available"><List aria-hidden="true" />View all available jobs<ChevronRight aria-hidden="true" /></a>
              </section>

              <section className="technician-work-panel technician-resume-work" aria-labelledby="technician-resume-work-title">
                <TechnicianHomePanelHeader icon={<PlayCircle />} title="Resume Work" titleId="technician-resume-work-title" tone="green" />
                {resumableWork ? (
                  <article className="technician-resume-row">
                    <p><a href={technicianJobHref(resumableWork.id, "home")}>{resumableWork.instructionName}</a><span>Work order {resumableWork.workOrderNumber ?? "Legacy"}</span></p>
                    <Button component="a" variant="outlined" href={technicianJobHref(resumableWork.id, "home")}>Open in Job Viewer</Button>
                    <ChevronRight aria-hidden="true" />
                  </article>
                ) : <p className="technician-home-empty">No work is currently in progress.</p>}
              </section>

            </section>

          </main>
        )}

        {false && view === "home" && (
          <div className="technician-home-list">
            {currentWork.map((job) => (
              <div className="action-row" key={job.id}>
                <div>
                  <a className="data-link action-row-title" href={technicianJobHref(job.id, "home")}>{job.assemblyNumber} - {job.instructionName}</a>
                  <p className="action-row-meta">{job.statusLabel ?? job.status} · Work order {job.workOrderNumber ?? "Legacy"}</p>
                </div>
                <Button size="small" component="a" href={technicianJobHref(job.id, "home")}>Open Job</Button>
              </div>
            ))}
            {pendingAcknowledgements.map((doc) => (
              <div className="action-row" key={doc.id}>
                <div>
                  <button className="table-link-button action-row-title" type="button" onClick={() => setOpenAcknowledgement(doc)}>{doc.name}</button>
                  <p className="action-row-meta">Acknowledgment requires review</p>
                </div>
                <Button size="small" onClick={() => setOpenAcknowledgement(doc)}>Review</Button>
              </div>
            ))}
            {currentWork.length === 0 && pendingAcknowledgements.length === 0 && <AppEmptyState title="Nothing needs attention right now." />}
          </div>
        )}

        {view === "work" && (
          <Stack className="technician-instruction-search" gap={2}>
              <form
                className="technician-instruction-search-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  void performInstructionSearch();
                }}
              >
                <TextField
                  className="technician-instruction-search-input"
                  label="Search work instructions"
                  placeholder="Search by assembly number, instruction name, or work order number"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key !== "Enter") return;
                    event.preventDefault();
                    void performInstructionSearch();
                  }}
                  inputProps={{ "aria-label": "Search work instructions" }}
                  required
                  fullWidth
                />
                <Button type="submit" startIcon={loading ? <CircularProgress size={18} /> : <Search />} disabled={loading} sx={{ minHeight: 40 }}>
                  Search
                </Button>
                {query.trim() && <Button type="button" variant="outlined" onClick={clearInstructionSearch}>Clear</Button>}
              </form>
              {instructionSearchResults.length > 0 && (
                <Stack component="ul" className="technician-instruction-search-results" gap={1} aria-label="Instruction search results">
                  {instructionSearchResults.map((result) => (
                    <Box component="li" key={result.id}>
                      <Stack className="technician-instruction-search-result" direction={{ xs: "column", sm: "row" }} justifyContent="space-between" alignItems={{ xs: "stretch", sm: "center" }} gap={1}>
                        <Stack alignItems="flex-start" component="a" className="data-link" href={instructionViewerHref(result.assemblyNumber, returnOrigin)}>
                          <Typography component="span" fontWeight={700}>{result.assemblyNumber}</Typography>
                          <Typography component="span" variant="body2">{result.title}</Typography>
                          {result.workOrderNumber && <Typography component="span" variant="caption">Work order {result.workOrderNumber}</Typography>}
                        </Stack>
                        <Stack direction="row" gap={1}>
                          <Button component="a" variant="outlined" href={instructionViewerHref(result.assemblyNumber, returnOrigin)}>Open Instruction</Button>
                          {result.jobId && <Button component="a" href={technicianJobHref(result.jobId, "jobs")}>Open Job</Button>}
                        </Stack>
                      </Stack>
                    </Box>
                  ))}
                </Stack>
              )}
              {instructionSearchSubmitted && instructionSearchResults.length === 0 && !loading && !error && <AppEmptyState title="No work instructions match your search." />}
          </Stack>
        )}

        {view === "jobs" && (
          <ProductionJobPanel jobs={productionJobs} />
        )}

        {view === "acknowledgements" && (
          <AcknowledgementsPanel
            documents={acknowledgements}
            onOpen={async (assignment) => setOpenAcknowledgement(assignment)}
          />
        )}

        {openAcknowledgement && (
          <Card sx={{ borderRadius: 2 }}>
            <CardContent sx={{ display: "grid", gap: 1.5 }}>
              <Stack direction={{ xs: "column", sm: "row" }} justifyContent="space-between" alignItems={{ xs: "stretch", sm: "center" }} gap={1}>
                <Box>
                  <Typography variant="h2">{openAcknowledgement.name}</Typography>
                </Box>
                <Button variant="outlined" onClick={() => setOpenAcknowledgement(null)}>Close</Button>
              </Stack>
              <Box
                ref={acknowledgementViewerRef}
                sx={{ position: "relative", width: "100%", maxWidth: "100%", border: "1px solid", borderColor: "divider", borderRadius: 1, overflow: "visible", bgcolor: "#f5f7f8", touchAction: "pan-x pan-y", display: "grid", justifyItems: "center", gap: 2, p: { xs: 1, md: 2 } }}
              >
                <Document
                  file={openAcknowledgement.originalPdfUrl}
                  onLoadSuccess={({ numPages }) => {
                    setAcknowledgementPageCount(numPages);
                    void api.markAcknowledgementViewed(openAcknowledgement.documentId, openAcknowledgement.id).then(loadAcknowledgements).catch(() => undefined);
                  }}
                  loading={<CircularProgress />}
                >
                  {Array.from({ length: acknowledgementPageCount || 0 }, (_value, pageIndex) => (
                    <Box
                      key={pageIndex}
                      data-page-index={pageIndex}
                      sx={{ position: "relative", bgcolor: "#fff", boxShadow: "0 1px 4px rgba(17,24,39,0.18)" }}
                    >
                      <Page
                        className="pdf-page acknowledgement-pdf-page"
                        pageNumber={pageIndex + 1}
                        width={acknowledgementPageWidth}
                        renderAnnotationLayer
                        renderTextLayer
                        onRenderSuccess={() => {
                          const width = Math.min(900, Math.max(320, (acknowledgementViewerRef.current?.clientWidth ?? 940) - 48));
                          setAcknowledgementPageWidth(width);
                        }}
                      />
                    </Box>
                  ))}
                </Document>
              </Box>
              {canExecuteWork && openAcknowledgement.status !== "signed" && (
                <Stack alignItems="center" spacing={1} sx={{ py: 2 }}>
                  <Typography variant="body2" color="text.secondary">Confirm only after you have read the entire document.</Typography>
                  <Button disabled={confirmingRead} onClick={() => void confirmAcknowledgementRead()}>
                    {confirmingRead ? "Confirming..." : "I Have Read This"}
                  </Button>
                </Stack>
              )}
            </CardContent>
          </Card>
        )}
        </PageContent>
      </PageLayout>
    </Box>
  );
}

function TechnicianExecutionStat({ kind, label, value, status, statusTone = "neutral" }: {
  kind: "work-order" | "time";
  label: string;
  value: string;
  status?: string;
  statusTone?: ProductionStatusTone;
}) {
  return (
    <Card
      variant="outlined"
      aria-label={`${label}: ${value}${status ? `, ${status}` : ""}`}
      sx={{
        minWidth: kind === "work-order" ? 158 : 126,
        maxWidth: kind === "work-order" ? 220 : 144,
        borderRadius: 1.5,
        boxShadow: "none",
        bgcolor: "background.paper",
        flex: "0 1 auto"
      }}
    >
      <Stack spacing={0.25} sx={{ px: 1, py: 0.625 }}>
        <Stack direction="row" spacing={0.75} alignItems="center" justifyContent="space-between">
          <Stack direction="row" spacing={0.5} alignItems="center">
            {kind === "time" && <Clock3 size={14} aria-hidden="true" />}
            <Typography variant="caption" sx={{ fontWeight: 700, letterSpacing: "0.06em", textTransform: "uppercase", lineHeight: 1 }}>
              {label}
            </Typography>
          </Stack>
          {status && <StatusBadge tone={statusTone}>{status}</StatusBadge>}
        </Stack>
        <Typography
          title={value}
          noWrap
          sx={{
            fontSize: kind === "time" ? "1.05rem" : "0.95rem",
            fontWeight: 700,
            lineHeight: 1.25,
            fontFamily: kind === "time" ? "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace" : "inherit",
            fontVariantNumeric: kind === "time" ? "tabular-nums" : "normal",
            letterSpacing: kind === "time" ? "0.02em" : "normal"
          }}
        >
          {value}
        </Typography>
      </Stack>
    </Card>
  );
}

type TechnicianHomeTone = "orange" | "blue" | "green" | "purple";

function TechnicianHomePanelHeader({ icon, title, titleId, tone }: { icon: ReactNode; title: string; titleId: string; tone: TechnicianHomeTone }) {
  return (
    <header className="technician-panel-header">
      <span className={`technician-panel-icon technician-tone-${tone}`} aria-hidden="true">{icon}</span>
      <span><h2 id={titleId}>{title}</h2></span>
    </header>
  );
}

function TechnicianHomeJobsTable({ jobs, loading, origin, showStatus = false, action }: {
  jobs: ProductionJob[];
  loading: boolean;
  origin: "home" | "jobs";
  showStatus?: boolean;
  action?: (job: ProductionJob) => ReactNode;
}) {
  const columnCount = 4 + Number(showStatus) + Number(Boolean(action));
  return (
    <section className="technician-home-table-wrap">
      <table className="technician-home-table">
        <thead><tr><th>Job</th><th>Assembly</th><th>Work Order</th>{showStatus && <th>Status</th>}<th>Priority</th>{action && <th aria-label="Action" />}</tr></thead>
        <tbody>
          {loading ? <tr><td className="technician-home-empty" colSpan={columnCount}>Loading work...</td></tr> : jobs.length === 0 ? (
            <tr><td className="technician-home-empty" colSpan={columnCount}>No jobs in this view.</td></tr>
          ) : jobs.map((job) => {
            return (
              <tr key={job.id}>
                <td><a className="technician-job-primary" href={technicianJobHref(job.id, origin)} title={job.instructionName}>{job.instructionName}</a></td>
                <td>{job.assemblyNumber}</td>
                <td>{job.workOrderNumber ?? "Legacy"}</td>
                {showStatus && <td><span className={`technician-job-badge technician-status-${job.status.toLowerCase()}`}>{technicianHomeStatus(job)}</span></td>}
                <td><span className={`technician-job-badge technician-priority-${job.priority}`}>{technicianHomePriority(job.priority)}</span></td>
                {action && <td className="technician-job-action">{action(job)}</td>}
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

function TechnicianResourceShortcut({ href, icon, title, tone }: { href: string; icon: ReactNode; title: string; tone: TechnicianHomeTone }) {
  return (
    <a className="technician-resource-shortcut" href={href}>
      <span className={`technician-resource-icon technician-tone-${tone}`} aria-hidden="true">{icon}</span>
      <strong>{title}</strong>
    </a>
  );
}

function technicianHomeStatus(job: ProductionJob) {
  if (job.statusLabel) return job.statusLabel;
  if (job.status === "IN_PROGRESS") return "In Progress";
  if (job.status === "QC_FAILED") return "Returned";
  if (job.status === "AWAITING_QC") return "Awaiting QC";
  return job.status.charAt(0) + job.status.slice(1).toLowerCase().replaceAll("_", " ");
}

function technicianHomePriority(priority: ProductionJob["priority"]) {
  return priority.charAt(0).toUpperCase() + priority.slice(1);
}

function ProductionJobPanel({ jobs }: { jobs: ProductionJob[] }) {
  return (
    <Box className="job-list-panel">
      {jobs.length === 0 ? <AppEmptyState title="No active production jobs are assigned to you." /> : (
        <Stack className="job-list" spacing={1}>
          {jobs.map((job) => (
            <Box key={job.id} className="job-list-row">
              <Box className="job-list-main">
                <a className="data-link job-assembly-link" href={technicianJobHref(job.id, "jobs")}>{job.assemblyNumber}</a>
                <Typography className="job-title">{job.instructionName}</Typography>
                <StatusBadge tone={job.status === "PAUSED" || job.status === "AWAITING_QC" ? "warning" : "neutral"}>{job.statusLabel ?? job.status}</StatusBadge>
              </Box>
              <Typography className="job-list-time" variant="body2">Work order {job.workOrderNumber ?? "Legacy"}</Typography>
              <Button size="small" component="a" href={technicianJobHref(job.id, "jobs")}>Open Job</Button>
            </Box>
          ))}
        </Stack>
      )}
    </Box>
  );
}

function AcknowledgementsPanel({ documents, onOpen }: {
  documents: AcknowledgementAssignment[];
  onOpen: (assignment: AcknowledgementAssignment) => Promise<void>;
}) {
  const { pending, acknowledged } = splitTechnicianAcknowledgements(documents);
  const [tab, setTab] = useState<"pending" | "read">("pending");
  const activeDocuments = tab === "pending" ? pending : acknowledged;
  return (
    <Tabs value={tab} onValueChange={(value) => setTab(value as "pending" | "read")}>
      <TabsList variant="line" className="shadcn-tabs-list">
        <TabsTrigger className="shadcn-tab-trigger" value="pending">To Read</TabsTrigger>
        <TabsTrigger className="shadcn-tab-trigger" value="read">Read</TabsTrigger>
      </TabsList>
      <TabsContent value={tab}>
          <Stack className="technician-ack-list" spacing={1}>
            {activeDocuments.map((doc) => (
              <AppCard key={doc.id} muted={tab === "read"}>
                <Stack direction={{ xs: "column", sm: "row" }} justifyContent="space-between" gap={1}>
                  <Box>
                    <Typography className="card-title">{doc.name}</Typography>
                    <Typography variant="body2" color="text.secondary">
                      {tab === "read" && doc.signedAt ? `Read ${formatDate(doc.signedAt)}` : `Assigned ${formatDate(doc.assignedAt)}`}
                    </Typography>
                  </Box>
                  <StatusBadge tone={tab === "read" ? "neutral" : "warning"}>{technicianAcknowledgementStatusLabel(doc.status)}</StatusBadge>
                </Stack>
                <Button variant={tab === "pending" ? "contained" : "outlined"} onClick={() => void onOpen(doc)}>
                  {tab === "pending" ? "Review" : "Open"}
                </Button>
              </AppCard>
            ))}
            {activeDocuments.length === 0 && <AppEmptyState title={tab === "pending" ? "You're all caught up" : "No read documents yet"} />}
          </Stack>
      </TabsContent>
    </Tabs>
  );
}
