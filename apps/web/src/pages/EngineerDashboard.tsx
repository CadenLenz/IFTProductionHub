import { useEffect, useState, type ReactNode } from "react";
import {
  Alert,
  Autocomplete,
  Box,
  Button,
  Checkbox,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  MenuItem,
  Paper,
  Stack,
  Tab,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Tabs,
  TextField,
  Tooltip,
  Typography
} from "@mui/material";
import { Add, UploadFile } from "@mui/icons-material";
import { CheckCircle2, ChevronRight, Eye, FileInput, FileText, Send, Upload } from "lucide-react";
import { DocumentActionMenu } from "../components/DocumentActionMenu";
import { GoogleFolderImportDialog } from "../components/GoogleFolderImportDialog";
import { filterSearchableRecords } from "../components/SearchableRecordSelect";
import { AppCard, AppEmptyState, AppSection, DataTableShell, EmptyState, PageContent, PageHeader, PageLayout, PageTabs, PageToolbar, StatusBadge } from "../components/PageLayout";
import type { AcknowledgementAssignment, AcknowledgementDocumentDetail, AcknowledgementDocumentSummary, ArchivedInstructionSummary, DocumentVersion, Instruction, PublishAllResult, TechnicianLoginOption } from "../types/domain";
import { api, type InstructionFormInput } from "../services/api";
import { formatDate } from "../utils/dateFormat";
import { acknowledgementRecipientTeams, addAcknowledgementTeamRecipients } from "../utils/acknowledgementRecipients";
import { TimeDashboard } from "./TimeDashboard";
import { EngineeringQCDocuments } from "./QCDashboard";

const emptyForm: InstructionFormInput = {
  name: "",
  assemblyNumber: "",
  jobType: "",
  googleDocUrl: ""
};

function validGoogleSourceUrl(url: string | null) {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    const allowed = parsed.hostname === "docs.google.com" || parsed.hostname === "drive.google.com";
    return allowed ? parsed.toString() : null;
  } catch {
    return null;
  }
}

function qcDocumentsHref(instruction: Instruction, add = false) {
  const params = new URLSearchParams({ assembly: instruction.assemblyNumber });
  if (add) params.set("action", "add");
  return `/engineering?tab=qc-documents&${params.toString()}`;
}

function acknowledgementStatus(document: AcknowledgementDocumentSummary) {
  if (document.overallStatus) return document.overallStatus;
  if (document.archivedAt) return "Archived";
  if (document.applicableTechnicianCount === 0) return "No technicians";
  if (document.signedCount === document.applicableTechnicianCount) return "Complete";
  if (document.signedCount === 0) return "Pending";
  return "Partially read";
}

function acknowledgementStatusTone(status: string): "neutral" | "success" | "warning" | "danger" {
  if (status === "Archived") return "neutral";
  if (status === "No signers") return "danger";
  return "neutral";
}

function formatInstructionStatus(status: string) {
  if (status === "published") return "Published";
  if (status === "draft") return "Draft";
  if (status === "archived") return "Archived";
  return status.replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function formatInstructionDate(value: string | null) {
  return formatDate(value, "Never");
}

type EngineeringDashboardView = "instructions" | "assemblies" | "qc-documents" | "acknowledgements" | "time" | "archived";

export function EngineerDashboard({ view = "instructions", timeAssemblyId = null }: { view?: EngineeringDashboardView; timeAssemblyId?: string | null }) {
  const [dashboardView, setDashboardView] = useState(view);
  const [instructions, setInstructions] = useState<Instruction[]>([]);
  const [acknowledgementDocuments, setAcknowledgementDocuments] = useState<AcknowledgementDocumentSummary[]>([]);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [formOpen, setFormOpen] = useState(false);
  const [publishTarget, setPublishTarget] = useState<Instruction | null>(null);
  const [publishAllOpen, setPublishAllOpen] = useState(false);
  const [publishAllResult, setPublishAllResult] = useState<PublishAllResult | null>(null);
  const [archiveTarget, setArchiveTarget] = useState<Instruction | null>(null);
  const [historyTarget, setHistoryTarget] = useState<Instruction | null>(null);
  const [versions, setVersions] = useState<DocumentVersion[]>([]);
  const [form, setForm] = useState(emptyForm);
  const [pdfUploadOpen, setPdfUploadOpen] = useState(false);
  const [folderImportOpen, setFolderImportOpen] = useState(false);
  const [pdfFile, setPdfFile] = useState<File | null>(null);
  const [pdfRevision, setPdfRevision] = useState("A");
  const [publishRevision, setPublishRevision] = useState("");
  const [revisionTarget, setRevisionTarget] = useState<Instruction | null>(null);
  const [correctedRevision, setCorrectedRevision] = useState("");
  const [publishNotes, setPublishNotes] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [jobTypes, setJobTypes] = useState<string[]>([]);

  async function load() {
    setInstructions(await api.listInstructions());
  }

  async function loadJobTypes() {
    const activeTeams = await api.listTeams();
    setJobTypes(activeTeams.map((team) => team.name));
  }

  async function loadAcknowledgementSummary() {
    setAcknowledgementDocuments(await api.acknowledgementDocuments());
  }

  useEffect(() => {
    void load().catch((err) => setError(err instanceof Error ? err.message : "Failed To Load Instructions."));
    void loadJobTypes().catch((err) => setError(err instanceof Error ? err.message : "Failed To Load Job Types."));
    void loadAcknowledgementSummary().catch(() => setAcknowledgementDocuments([]));
  }, []);

  useEffect(() => {
    setDashboardView(view);
  }, [view]);

  function selectDashboardView(nextView: typeof dashboardView) {
    setDashboardView(nextView);
    window.history.pushState(null, "", nextView === "instructions" ? "/engineering" : `/engineering?tab=${nextView}`);
  }

  function engineeringDashboardTabs() {
    const mainViews: EngineeringDashboardView[] = ["instructions", "qc-documents", "acknowledgements", "archived"];
    return (
      <Tabs
        className="engineering-section-tabs"
        aria-label="Engineering dashboard sections"
        value={mainViews.includes(dashboardView) ? dashboardView : false}
        onChange={(_event, nextView: EngineeringDashboardView) => selectDashboardView(nextView)}
        variant="scrollable"
        scrollButtons="auto"
      >
        <Tab value="instructions" label="MWIs" />
        <Tab value="qc-documents" label="QC Documents" />
        <Tab value="acknowledgements" label="Acknowledgments" />
        <Tab value="archived" label="Archived" />
      </Tabs>
    );
  }

  function embeddedWorkspace(content: ReactNode) {
    return (
      <PageLayout>
        <header className="engineering-workspace-header">
          <div>
            <h1>Engineering Dashboard</h1>
          </div>
        </header>
        {engineeringDashboardTabs()}
        <section className="engineering-dashboard-embedded">{content}</section>
      </PageLayout>
    );
  }

  async function createInstruction() {
    setError("");
    const nextForm = {
      name: form.name.trim(),
      assemblyNumber: form.assemblyNumber.trim(),
      jobType: form.jobType,
      googleDocUrl: form.googleDocUrl.trim()
    };
    const missing = [
      !nextForm.assemblyNumber ? "Assembly Number" : "",
      !nextForm.name ? "Name" : "",
      !nextForm.jobType ? "Job Type" : "",
      !nextForm.googleDocUrl ? "Google Document URL" : ""
    ].filter(Boolean);
    if (missing.length > 0) {
      setError(`Missing Required Fields: ${missing.join(", ")}.`);
      return;
    }
    try {
      await api.createInstruction(nextForm);
      setForm(emptyForm);
      setFormOpen(false);
      setMessage("Work Instruction Added.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The Google Document URL Is Invalid.");
    }
  }

  async function uploadPdfInstruction() {
    setError("");
    if (!pdfFile) {
      setError("Choose a PDF file to upload.");
      return;
    }
    if (!form.jobType) {
      setError("Choose a job type.");
      return;
    }
    try {
      await api.uploadPdfInstruction({
        name: form.name.trim(),
        assemblyNumber: form.assemblyNumber.trim(),
        jobType: form.jobType,
        revision: pdfRevision.trim() || "A",
        file: pdfFile
      });
      setForm(emptyForm);
      setPdfFile(null);
      setPdfRevision("A");
      setPdfUploadOpen(false);
      setMessage("PDF Work Instruction Uploaded And Published.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "PDF upload failed.");
    }
  }

  async function publish() {
    if (!publishTarget) return;
    setError("");
    try {
      const result = await api.publishInstruction(publishTarget.id, publishRevision || publishTarget.formalRevision, publishNotes);
      setMessage(`${result.instruction.assemblyNumber} Revision ${result.publication.formalRevision} Published And Live.`);
      setPublishTarget(null);
      setPublishNotes("");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The PDF Export Failed. The Currently Published Version Was Not Changed.");
    }
  }

  async function saveRevisionCorrection() {
    if (!revisionTarget || !correctedRevision.trim()) return;
    setBusy(true);
    setError("");
    try {
      await api.updateInstructionRevision(revisionTarget.id, correctedRevision);
      setMessage(`${revisionTarget.assemblyNumber} revision updated.`);
      setRevisionTarget(null);
      setCorrectedRevision("");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to update the revision.");
    } finally {
      setBusy(false);
    }
  }

  async function publishAll() {
    setBusy(true);
    setError("");
    setPublishAllResult(null);
    try {
      const result = await api.publishAll();
      setPublishAllResult(result);
      if (result.failed.length === 0) {
        setMessage(`Publish All Complete: ${result.succeeded.length} Published.`);
      } else if (result.succeeded.length === 0) {
        setError(`Publish All Failed For All ${result.failed.length} Eligible Instructions.`);
      }
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Publish All Failed.");
    } finally {
      setBusy(false);
    }
  }

  async function archive() {
    if (!archiveTarget) return;
    await api.archiveInstruction(archiveTarget.id);
    setArchiveTarget(null);
    setMessage("Instruction Archived.");
    await load();
  }

  async function toggleIpqc(instruction: Instruction) {
    setError("");
    try {
      await api.setInstructionRequiresIpqc(instruction.id, !instruction.requiresIpqc);
      setMessage(`IPQC ${instruction.requiresIpqc ? "Disabled" : "Enabled"} For ${instruction.assemblyNumber}.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to update the IPQC requirement.");
    }
  }

  async function openHistory(instruction: Instruction) {
    setHistoryTarget(instruction);
    setVersions(await api.instructionVersions(instruction.id));
  }

  if (dashboardView === "time") return <TimeDashboard detailAssemblyId={timeAssemblyId} onReturn={() => selectDashboardView("instructions")} />;
  if (dashboardView === "acknowledgements") return embeddedWorkspace(<AcknowledgementManagement onReturn={() => undefined} />);
  if (dashboardView === "archived") return embeddedWorkspace(<ArchivedInstructionsManagement onReturn={() => { void load(); }} onHistory={(instruction) => void openHistory(instruction)} />);
  if (dashboardView === "qc-documents") return embeddedWorkspace(<EngineeringQCDocuments />);
  const normalizedSearch = search.trim().toLowerCase();
  const visibleInstructions = instructions
    .filter((instruction) => statusFilter === "all" || instruction.status === statusFilter)
    .filter((instruction) => normalizedSearch
      ? (
        instruction.assemblyNumber.toLowerCase().includes(normalizedSearch) ||
        instruction.title.toLowerCase().includes(normalizedSearch) ||
        instruction.formalRevision.toLowerCase().includes(normalizedSearch)
      )
      : true);
  const publishAllEligible = instructions.filter((instruction) => instruction.status === "never_published" && !instruction.archivedAt && Boolean(instruction.sourceDocumentId));
  const pendingAcknowledgements = acknowledgementDocuments.reduce((total, document) => total + document.unsignedCount, 0);
  const recentlyModified = [...instructions]
    .sort((left, right) => new Date(right.updatedAt).getTime() - new Date(left.updatedAt).getTime())
    .slice(0, 5);

  function openCreateInstruction() {
    setForm(emptyForm);
    void loadJobTypes();
    setFormOpen(true);
  }

  function openPdfUpload() {
    setForm(emptyForm);
    void loadJobTypes();
    setPdfUploadOpen(true);
  }

  function openFolderImport() {
    void loadJobTypes();
    setFolderImportOpen(true);
  }

  return (
    <PageLayout>
      <header className="engineering-workspace-header">
        <div>
          <h1>Engineering Dashboard</h1>
        </div>
        <div className="engineering-workspace-actions">
          <Button startIcon={<Add />} onClick={openCreateInstruction}>Add Google Doc</Button>
          <Button startIcon={<UploadFile />} onClick={openPdfUpload} variant="outlined">Upload PDF</Button>
          <Button startIcon={<FileInput />} onClick={openFolderImport} variant="outlined">Import Folder</Button>
        </div>
      </header>
      <PageContent>
      {message && <Alert severity="success" onClose={() => setMessage("")}>{message}</Alert>}
      {error && <Alert severity="error" onClose={() => setError("")}>{error}</Alert>}
      <div className="engineering-global-search">
        <TextField
          size="small"
          placeholder="Search"
          inputProps={{ "aria-label": "Search engineering documents" }}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          fullWidth
        />
      </div>

      <section className="engineering-attention-grid" aria-label="Engineering attention items">
        <article className="engineering-attention-card">
          <div className="engineering-attention-icon is-purple"><CheckCircle2 aria-hidden="true" /></div>
          <div className="engineering-attention-copy">
            <strong>Pending Acknowledgements</strong>
            <b>{pendingAcknowledgements}</b>
          </div>
          <Button variant="outlined" onClick={() => selectDashboardView("acknowledgements")}>View All <ChevronRight size={16} /></Button>
        </article>
        <article className="engineering-attention-card">
          <div className="engineering-attention-icon is-orange"><Send aria-hidden="true" /></div>
          <div className="engineering-attention-copy">
            <strong>Ready to Publish</strong>
            <b>{publishAllEligible.length} <small>MWI{publishAllEligible.length === 1 ? "" : "s"}</small></b>
          </div>
          <Button
            disabled={publishAllEligible.length === 0 || busy}
            onClick={() => { setPublishAllResult(null); setPublishAllOpen(true); }}
          >Publish All</Button>
        </article>
      </section>

      <section className="engineering-library-card">
        {engineeringDashboardTabs()}
        <div className="engineering-filter-row">
          <TextField select size="small" label="Status" value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}>
            <MenuItem value="all">All Status</MenuItem>
            <MenuItem value="never_published">Never Published</MenuItem>
            <MenuItem value="published">Published</MenuItem>
          </TextField>
          {search.trim() && <Button variant="text" onClick={() => setSearch("")}>Clear Search</Button>}
        </div>

      <DataTableShell className="engineer-instructions-table-shell document-table-responsive">
      <TableContainer>
        <Table className="engineer-instructions-table" size="small" aria-label="Engineer Instruction Dashboard">
          <colgroup>
            <col className="engineer-col-instructions-name" />
            <col className="engineer-col-instructions-assembly" />
            <col className="engineer-col-instructions-revision" />
            <col className="engineer-col-instructions-status" />
            <col className="engineer-col-instructions-updated" />
            <col className="engineer-col-instructions-actions" />
          </colgroup>
          <TableHead>
            <TableRow>
              <TableCell>Name</TableCell>
              <TableCell>Assembly</TableCell>
              <TableCell>Revision</TableCell>
              <TableCell>Status</TableCell>
              <TableCell>Updated</TableCell>
              <TableCell align="right">Actions</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {visibleInstructions.map((instruction) => (
              <TableRow key={instruction.id} hover>
                <TableCell data-label="Name"><a className="data-link document-table-name" href={`/instructions/${encodeURIComponent(instruction.assemblyNumber)}`} title={instruction.title}>{instruction.title}</a></TableCell>
                <TableCell data-label="Assembly">{instruction.assemblyNumber}</TableCell>
                <TableCell data-label="Revision">
                  <Button
                    size="small"
                    variant="text"
                    aria-label={`Edit revision for ${instruction.assemblyNumber}`}
                    onClick={() => { setRevisionTarget(instruction); setCorrectedRevision(instruction.formalRevision); }}
                  >
                    Rev {instruction.formalRevision}
                  </Button>
                </TableCell>
                <TableCell data-label="Status"><Stack direction="row" spacing={0.5} useFlexGap flexWrap="wrap"><StatusBadge tone="neutral">{formatInstructionStatus(instruction.status)}</StatusBadge>{instruction.requiresIpqc && <StatusBadge tone="warning">IPQC Required</StatusBadge>}</Stack></TableCell>
                <TableCell data-label="Updated">{formatInstructionDate(instruction.lastPublishedAt)}</TableCell>
                <TableCell data-label="Actions" align="right">
                  <Stack direction="row" spacing={1} justifyContent="flex-end" alignItems="center" style={{ flexWrap: "nowrap", minWidth: "max-content" }}>
                    <DocumentActionMenu
                      label={`Actions for ${instruction.assemblyNumber}`}
                      groups={{
                        document: [
                          { label: "View QC Document", onClick: () => window.open(qcDocumentsHref(instruction), "_self") },
                          { label: "Add QC Document", onClick: () => window.open(qcDocumentsHref(instruction, true), "_self") },
                          { label: "View History", onClick: () => void openHistory(instruction) }
                        ],
                        publishing: [
                          { label: "Publish New Version", onClick: () => { setPublishTarget(instruction); setPublishRevision(instruction.formalRevision); }, isDisabled: !instruction.sourceDocumentId }
                        ],
                        manage: [
                          { label: instruction.requiresIpqc ? "Disable IPQC" : "Enable IPQC", onClick: () => void toggleIpqc(instruction) },
                          { label: "Archive", onClick: () => setArchiveTarget(instruction) }
                        ]
                      }}
                    />
                    {validGoogleSourceUrl(instruction.sourceDocumentUrl) ? (
                      <Button
                        size="small"
                        variant="outlined"
                        href={validGoogleSourceUrl(instruction.sourceDocumentUrl)!}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        Open
                      </Button>
                    ) : (
                      <Tooltip title="Source Document Unavailable">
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
      <Dialog open={Boolean(revisionTarget)} onClose={() => !busy && setRevisionTarget(null)} maxWidth="xs" fullWidth>
        <DialogTitle>Update MWI Revision</DialogTitle>
        <DialogContent sx={{ pt: 1 }}>
          <TextField
            autoFocus
            fullWidth
            label="Revision"
            value={correctedRevision}
            onChange={(event) => setCorrectedRevision(event.target.value)}
            inputProps={{ maxLength: 32 }}
          />
        </DialogContent>
        <DialogActions>
          <Button variant="outlined" disabled={busy} onClick={() => setRevisionTarget(null)}>Cancel</Button>
          <Button disabled={busy || !correctedRevision.trim()} onClick={() => void saveRevisionCorrection()}>Save</Button>
        </DialogActions>
      </Dialog>
      {visibleInstructions.length === 0 && <EmptyState>No instructions match the current search.</EmptyState>}
      </section>

      <section className="engineering-lower-grid">
        <article className="engineering-panel">
          <header><div><strong>Recently Modified</strong></div></header>
          <div className="engineering-recent-list">
            {recentlyModified.map((instruction) => (
              <button key={instruction.id} type="button" onClick={() => void openHistory(instruction)}>
                <span className="engineering-row-icon"><FileText aria-hidden="true" /></span>
                <span><strong>{instruction.title} · Rev {instruction.formalRevision}</strong><small>Assembly {instruction.assemblyNumber}</small></span>
                <time>{formatDate(instruction.updatedAt)}</time>
              </button>
            ))}
            {recentlyModified.length === 0 && <p className="engineering-panel-empty">No recently modified instructions.</p>}
          </div>
        </article>
        <article className="engineering-panel">
          <header><div><strong>Quick Actions</strong></div></header>
          <div className="engineering-quick-actions">
            <EngineeringQuickAction icon={<FileText />} label="Add Google Doc" onClick={openCreateInstruction} />
            <EngineeringQuickAction icon={<Upload />} label="Upload PDF" onClick={openPdfUpload} />
            <EngineeringQuickAction icon={<Eye />} label="View Acknowledgments" onClick={() => selectDashboardView("acknowledgements")} />
          </div>
        </article>
      </section>
      </PageContent>

      <Dialog open={formOpen} onClose={() => setFormOpen(false)} maxWidth="sm" fullWidth>
        <DialogTitle>Add Google Docs Work Instruction</DialogTitle>
        <DialogContent sx={{ display: "grid", gap: 1.5, pt: 1 }}>
          <TextField label="Assembly Number" value={form.assemblyNumber} onChange={(event) => setForm((current) => ({ ...current, assemblyNumber: event.target.value }))} fullWidth />
          <TextField label="Name" value={form.name} onChange={(event) => setForm((current) => ({ ...current, name: event.target.value }))} fullWidth />
          <TextField select required label="Job Type" value={form.jobType} onChange={(event) => setForm((current) => ({ ...current, jobType: event.target.value as InstructionFormInput["jobType"] }))} fullWidth>
            {jobTypes.map((jobType) => <MenuItem key={jobType} value={jobType}>{jobType}</MenuItem>)}
          </TextField>
          <TextField label="Google Document URL" value={form.googleDocUrl} onChange={(event) => setForm((current) => ({ ...current, googleDocUrl: event.target.value }))} fullWidth />
        </DialogContent>
        <DialogActions>
          <Button variant="outlined" onClick={() => setFormOpen(false)}>Cancel</Button>
          <Button onClick={() => void createInstruction()}>Save</Button>
        </DialogActions>
      </Dialog>

      <GoogleFolderImportDialog open={folderImportOpen} jobTypes={jobTypes} onClose={() => setFolderImportOpen(false)} onImported={load} />

      <Dialog open={pdfUploadOpen} onClose={() => setPdfUploadOpen(false)} maxWidth="sm" fullWidth>
        <DialogTitle>Upload PDF Work Instruction</DialogTitle>
        <DialogContent sx={{ display: "grid", gap: 1.5, pt: 1 }}>
          <TextField label="Assembly Number" value={form.assemblyNumber} onChange={(event) => setForm((current) => ({ ...current, assemblyNumber: event.target.value }))} fullWidth />
          <TextField label="Name" value={form.name} onChange={(event) => setForm((current) => ({ ...current, name: event.target.value }))} fullWidth />
          <TextField select required label="Job Type" value={form.jobType} onChange={(event) => setForm((current) => ({ ...current, jobType: event.target.value as InstructionFormInput["jobType"] }))} fullWidth>
            {jobTypes.map((jobType) => <MenuItem key={jobType} value={jobType}>{jobType}</MenuItem>)}
          </TextField>
          <TextField label="Version" value={pdfRevision} onChange={(event) => setPdfRevision(event.target.value)} fullWidth />
          <Button variant="outlined" component="label" startIcon={<UploadFile />}>
            {pdfFile ? pdfFile.name : "Choose PDF"}
            <input hidden type="file" accept="application/pdf,.pdf" onChange={(event) => setPdfFile(event.target.files?.[0] ?? null)} />
          </Button>
        </DialogContent>
        <DialogActions>
          <Button variant="outlined" onClick={() => setPdfUploadOpen(false)}>Cancel</Button>
          <Button onClick={() => void uploadPdfInstruction()}>Upload And Publish</Button>
        </DialogActions>
      </Dialog>

      <Dialog open={Boolean(publishTarget)} onClose={() => setPublishTarget(null)} maxWidth="sm" fullWidth>
        <DialogTitle>Confirm Publication</DialogTitle>
        <DialogContent sx={{ display: "grid", gap: 1.5, pt: 1 }}>
          <Typography>Publish The Current Source Document As The Live Technician Snapshot?</Typography>
          <TextField label="Formal Revision" value={publishRevision} onChange={(event) => setPublishRevision(event.target.value)} />
          <TextField label="Publish Notes" value={publishNotes} onChange={(event) => setPublishNotes(event.target.value)} multiline minRows={3} />
        </DialogContent>
        <DialogActions>
          <Button variant="outlined" onClick={() => setPublishTarget(null)}>Cancel</Button>
          <Button onClick={() => void publish()}>Confirm Publish</Button>
        </DialogActions>
      </Dialog>

      <Dialog open={publishAllOpen} onClose={() => { if (!busy) setPublishAllOpen(false); }} maxWidth="sm" fullWidth>
        <DialogTitle>Publish All</DialogTitle>
        <DialogContent sx={{ display: "grid", gap: 1.5, pt: 1 }}>
          <Typography>
            Publish {publishAllEligible.length} eligible unpublished work instruction{publishAllEligible.length === 1 ? "" : "s"} from the linked source documents?
            Published or archived instructions will not be changed.
          </Typography>
          {busy && <Alert severity="info">Publishing All Instructions Sequentially...</Alert>}
          {publishAllResult && (
            <Alert severity={publishAllResult.failed.length === 0 ? "success" : publishAllResult.succeeded.length > 0 ? "warning" : "error"} onClose={() => { setPublishAllResult(null); setPublishAllOpen(false); }}>
              Total: {publishAllResult.total}. Successfully Published: {publishAllResult.succeeded.length}. Failed: {publishAllResult.failed.length}.
            </Alert>
          )}
          {publishAllResult?.failed.map((failure) => (
            <Typography key={failure.assemblyNumber} variant="body2">{failure.assemblyNumber}: {failure.error}</Typography>
          ))}
        </DialogContent>
        <DialogActions>
          <Button variant="outlined" disabled={busy} onClick={() => setPublishAllOpen(false)}>{publishAllResult ? "Close" : "Cancel"}</Button>
          {!publishAllResult && <Button disabled={busy || publishAllEligible.length === 0} onClick={() => void publishAll()}>{busy ? "Publishing..." : "Confirm Publish All"}</Button>}
        </DialogActions>
      </Dialog>

      <Dialog open={Boolean(archiveTarget)} onClose={() => setArchiveTarget(null)}>
        <DialogTitle>Archive Instruction</DialogTitle>
        <DialogContent>Archive {archiveTarget?.assemblyNumber}? Technicians Will No Longer Resolve This Instruction, And The Assembly Number Will Remain Reserved Permanently.</DialogContent>
        <DialogActions>
          <Button variant="outlined" onClick={() => setArchiveTarget(null)}>Cancel</Button>
          <Button color="error" onClick={() => void archive()}>Archive</Button>
        </DialogActions>
      </Dialog>

      <Dialog open={Boolean(historyTarget)} onClose={() => setHistoryTarget(null)} maxWidth="md" fullWidth>
        <DialogTitle>Version History</DialogTitle>
        <DialogContent>
          <Table size="small">
            <TableHead>
              <TableRow>
                <TableCell>Version</TableCell>
                <TableCell>Source</TableCell>
                <TableCell>Published</TableCell>
                <TableCell>Engineer</TableCell>
                <TableCell>Status</TableCell>
                <TableCell align="right">PDF</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {versions.map((version) => (
                <TableRow key={version.id}>
                  <TableCell>{version.versionNumber}</TableCell>
                  <TableCell>{version.sourceType}</TableCell>
                  <TableCell>{formatDate(version.publishedAt)}</TableCell>
                  <TableCell>{version.publishedBySnapshot}</TableCell>
                  <TableCell>{version.status}</TableCell>
                  <TableCell align="right">
                    <div className="version-history-actions">
                      {version.artifactUrl && <Button size="small" variant="outlined" href={version.artifactUrl} target="_blank" rel="noopener noreferrer">View</Button>}
                      {version.downloadUrl && <Button size="small" variant="outlined" href={version.downloadUrl}>Download</Button>}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {versions.length === 0 && <Alert severity="info">No published versions yet.</Alert>}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setHistoryTarget(null)}>Close</Button>
        </DialogActions>
      </Dialog>

    </PageLayout>
  );
}

function EngineeringQuickAction({ icon, label, onClick }: { icon: ReactNode; label: string; onClick: () => void }) {
  return (
    <button type="button" className="engineering-quick-action" onClick={onClick}>
      <span className="engineering-row-icon">{icon}</span>
      <strong>{label}</strong>
      <ChevronRight aria-hidden="true" />
    </button>
  );
}

function ArchivedInstructionsManagement({ onReturn: _onReturn, onHistory: _onHistory }: { onReturn: () => void; onHistory?: (instruction: Instruction) => void }) {
  const [archived, setArchived] = useState<ArchivedInstructionSummary[]>([]);
  const [search, setSearch] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<ArchivedInstructionSummary | null>(null);
  const [deleteConfirmation, setDeleteConfirmation] = useState("");
  const [historyTarget, setHistoryTarget] = useState<ArchivedInstructionSummary | null>(null);
  const [versions, setVersions] = useState<DocumentVersion[]>([]);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  async function load() {
    setArchived(await api.listArchivedInstructions());
  }

  useEffect(() => {
    void load().catch((err) => setError(err instanceof Error ? err.message : "Unable to load archived instructions."));
  }, []);

  async function restore(instruction: ArchivedInstructionSummary) {
    setError("");
    try {
      await api.restoreArchivedInstruction(instruction.id);
      setMessage(`${instruction.assemblyNumber} restored to the active library.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to restore instruction.");
    }
  }

  async function deletePermanently() {
    if (!deleteTarget || deleteConfirmation !== deleteTarget.assemblyNumber) return;
    setError("");
    try {
      await api.permanentlyDeleteArchivedInstruction(deleteTarget.id);
      setMessage(`${deleteTarget.assemblyNumber} permanently deleted.`);
      setDeleteTarget(null);
      setDeleteConfirmation("");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to permanently delete archived instruction.");
    }
  }

  async function openHistory(instruction: ArchivedInstructionSummary) {
    setHistoryTarget(instruction);
    setVersions(await api.instructionVersions(instruction.id));
  }

  const normalizedSearch = search.trim().toLowerCase();
  const visibleArchived = normalizedSearch
    ? archived.filter((instruction) =>
        instruction.assemblyNumber.toLowerCase().includes(normalizedSearch) ||
        instruction.title.toLowerCase().includes(normalizedSearch)
      )
    : archived;

  return (
    <PageLayout>
      <PageHeader title="Archived" />
      <PageContent>
      {message && <Alert severity="success" onClose={() => setMessage("")}>{message}</Alert>}
      {error && <Alert severity="error" onClose={() => setError("")}>{error}</Alert>}
      <PageToolbar>
        <TextField
          size="small"
          label="Search Archived Instructions"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          fullWidth
        />
        {search.trim() && <Button variant="outlined" onClick={() => setSearch("")}>Clear</Button>}
      </PageToolbar>
      <DataTableShell>
      <TableContainer>
        <Table size="small" aria-label="Archived Instruction Management">
          <TableHead>
            <TableRow>
              <TableCell>Assembly Number</TableCell>
              <TableCell>Name</TableCell>
              <TableCell>Archived Date</TableCell>
              <TableCell>Latest Version</TableCell>
              <TableCell align="right">Actions</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {visibleArchived.map((instruction) => (
              <TableRow key={instruction.id} hover>
                <TableCell><span className="table-identifier">{instruction.assemblyNumber}</span></TableCell>
                <TableCell><span className="table-truncate" title={instruction.title}>{instruction.title}</span></TableCell>
                <TableCell>{formatDate(instruction.archivedAt, "Unknown")}</TableCell>
                <TableCell>{instruction.latestPublishedVersion ?? "Never published"}</TableCell>
                <TableCell align="right">
                  <DocumentActionMenu
                    label={`Actions for ${instruction.assemblyNumber}`}
                    groups={{
                      document: [
                        { label: "Open", onClick: () => void openHistory(instruction) },
                        { label: "Version History", onClick: () => void openHistory(instruction) }
                      ],
                      manage: [
                        { label: "Restore", onClick: () => void restore(instruction) },
                        {
                          label: "Delete Permanently",
                          onClick: () => {
                            setDeleteTarget(instruction);
                            setDeleteConfirmation("");
                          }
                        }
                      ]
                    }}
                  />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>
      </DataTableShell>
      {visibleArchived.length === 0 && <EmptyState>No archived instructions match the current search.</EmptyState>}
      </PageContent>

      <Dialog open={Boolean(deleteTarget)} onClose={() => setDeleteTarget(null)} maxWidth="sm" fullWidth>
        <DialogTitle>Permanently Delete Archived Instruction</DialogTitle>
        <DialogContent sx={{ display: "grid", gap: 1.5, pt: 1 }}>
          <Alert severity="warning">This cannot be undone. Type the assembly number exactly to confirm deletion.</Alert>
          <Typography>{deleteTarget?.assemblyNumber} - {deleteTarget?.title}</Typography>
          <TextField
            label="Confirm Assembly Number"
            value={deleteConfirmation}
            onChange={(event) => setDeleteConfirmation(event.target.value)}
            fullWidth
          />
        </DialogContent>
        <DialogActions>
          <Button variant="outlined" onClick={() => setDeleteTarget(null)}>Cancel</Button>
          <Button color="error" disabled={!deleteTarget || deleteConfirmation !== deleteTarget.assemblyNumber} onClick={() => void deletePermanently()}>
            Permanently Delete
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog open={Boolean(historyTarget)} onClose={() => setHistoryTarget(null)} maxWidth="md" fullWidth>
        <DialogTitle>Version History</DialogTitle>
        <DialogContent>
          <Table size="small">
            <TableHead>
              <TableRow>
                <TableCell>Version</TableCell>
                <TableCell>Source</TableCell>
                <TableCell>Published</TableCell>
                <TableCell>Engineer</TableCell>
                <TableCell>Status</TableCell>
                <TableCell align="right">PDF</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {versions.map((version) => (
                <TableRow key={version.id}>
                  <TableCell>{version.versionNumber}</TableCell>
                  <TableCell>{version.sourceType}</TableCell>
                  <TableCell>{formatDate(version.publishedAt)}</TableCell>
                  <TableCell>{version.publishedBySnapshot}</TableCell>
                  <TableCell>{version.status}</TableCell>
                  <TableCell align="right">
                    <div className="version-history-actions">
                      {version.artifactUrl && <Button size="small" variant="outlined" href={version.artifactUrl} target="_blank" rel="noopener noreferrer">View</Button>}
                      {version.downloadUrl && <Button size="small" variant="outlined" href={version.downloadUrl}>Download</Button>}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {versions.length === 0 && <Alert severity="info">No published versions yet.</Alert>}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setHistoryTarget(null)}>Close</Button>
        </DialogActions>
      </Dialog>
    </PageLayout>
  );
}

function AcknowledgementManagement({ onReturn: _onReturn }: { onReturn: () => void }) {
  const [documents, setDocuments] = useState<AcknowledgementDocumentSummary[]>([]);
  const [archivedDocuments, setArchivedDocuments] = useState<AcknowledgementDocumentSummary[]>([]);
  const [technicians, setTechnicians] = useState<TechnicianLoginOption[]>([]);
  const [selectedDocument, setSelectedDocument] = useState<AcknowledgementDocumentDetail | null>(null);
  const [search, setSearch] = useState("");
  const [documentTab, setDocumentTab] = useState<"active" | "archived">("active");
  const [detailTab, setDetailTab] = useState<AcknowledgementAssignment["status"]>("not_viewed");
  const [deleteTarget, setDeleteTarget] = useState<AcknowledgementDocumentSummary | null>(null);
  const [deleteConfirmation, setDeleteConfirmation] = useState("");
  const [uploadOpen, setUploadOpen] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [assignmentMode, setAssignmentMode] = useState<"all" | "selected">("all");
  const [selectedTechnicianIds, setSelectedTechnicianIds] = useState<string[]>([]);
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  async function load() {
    const [nextDocuments, nextArchivedDocuments, nextTechnicians] = await Promise.all([api.acknowledgementDocuments(), api.archivedAcknowledgementDocuments(), api.acknowledgementTechnicians()]);
    setDocuments(nextDocuments);
    setArchivedDocuments(nextArchivedDocuments);
    setTechnicians(nextTechnicians);
  }

  useEffect(() => {
    void load().catch((err) => setError(err instanceof Error ? err.message : "Unable to load acknowledgement documents."));
  }, []);

  async function upload() {
    if (!file || !name.trim()) {
      setError("Enter a document name and choose a PDF file.");
      return;
    }
    if (assignmentMode === "selected" && selectedTechnicianIds.length === 0) {
      setError("Select at least one technician.");
      return;
    }
    setError("");
    try {
      const document = await api.uploadAcknowledgementPdf({
        name: name.trim(),
        description: description.trim() || undefined,
        assignmentMode,
        technicianIds: assignmentMode === "all" ? technicians.map((technician) => technician.id) : selectedTechnicianIds,
        file
      });
      setMessage(`${document.title} uploaded and assigned.`);
      setUploadOpen(false);
      setName("");
      setDescription("");
      setAssignmentMode("all");
      setSelectedTechnicianIds([]);
      setFile(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Upload failed.");
    }
  }

  async function openDocument(document: AcknowledgementDocumentSummary) {
    setSelectedDocument(await api.acknowledgementDocument(document.id));
    setDetailTab("not_viewed");
  }

  async function archiveDocument(document: AcknowledgementDocumentSummary) {
    if (!window.confirm(`Archive ${document.title}?`)) return;
    setError("");
    try {
      await api.archiveAcknowledgementDocument(document.id);
      setMessage(`${document.title} archived.`);
      if (selectedDocument?.id === document.id) setSelectedDocument(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to archive document.");
    }
  }

  async function restoreDocument(document: AcknowledgementDocumentSummary) {
    setError("");
    try {
      await api.restoreAcknowledgementDocument(document.id);
      setMessage(`${document.title} restored.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to restore document.");
    }
  }

  async function deleteDocumentPermanently() {
    if (!deleteTarget || deleteConfirmation !== deleteTarget.title) return;
    setError("");
    try {
      await api.permanentlyDeleteAcknowledgementDocument(deleteTarget.id);
      setMessage(`${deleteTarget.title} permanently deleted.`);
      setDeleteTarget(null);
      setDeleteConfirmation("");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to permanently delete document.");
    }
  }

  const normalizedSearch = search.trim().toLowerCase();
  const currentDocuments = documentTab === "active" ? documents : archivedDocuments;
  const visibleDocuments = currentDocuments.filter((document) => {
    const matchesSearch = !normalizedSearch || document.title.toLowerCase().includes(normalizedSearch);
    return matchesSearch;
  });
  const selectedTechnicianOptions = technicians.filter((technician) => selectedTechnicianIds.includes(technician.id));
  const recipientTeams = acknowledgementRecipientTeams(technicians);
  const selectedCount = assignmentMode === "all" ? technicians.length : selectedTechnicianIds.length;

  if (selectedDocument) {
    const notViewed = selectedDocument.assignments.filter((assignment) => assignment.status === "not_viewed");
    const viewed = selectedDocument.assignments.filter((assignment) => assignment.status === "viewed");
    const read = selectedDocument.assignments.filter((assignment) => assignment.status === "signed");
    const activeAssignments = detailTab === "signed" ? read : detailTab === "viewed" ? viewed : notViewed;
    const timestampLabel = detailTab === "signed" ? "Read" : detailTab === "viewed" ? "Viewed" : "Assigned";
    const timestampFor = (assignment: AcknowledgementAssignment) => {
      const value = detailTab === "signed" ? assignment.signedAt : detailTab === "viewed" ? assignment.firstViewedAt : assignment.assignedAt;
      return formatDate(value, "-");
    };
    return (
      <PageLayout>
        <PageHeader
          title={selectedDocument.title}
          actions={
            <>
            <Button variant="outlined" onClick={() => setSelectedDocument(null)}>Back To Documents</Button>
            <Button variant="outlined" color="error" onClick={() => void archiveDocument(selectedDocument)}>Archive</Button>
            </>
          }
        />
        <PageContent>
        <AppSection
          title="Original PDF"
          actions={
            <Stack direction="row" spacing={1} flexWrap="wrap">
              <StatusBadge tone="success">{read.length} Read</StatusBadge>
              <StatusBadge tone="warning">{viewed.length} Viewed</StatusBadge>
              <StatusBadge tone="neutral">{notViewed.length} Not Viewed</StatusBadge>
            </Stack>
          }
        >
        <AppCard>
          <Box component="iframe" src={selectedDocument.originalPdfUrl} title={selectedDocument.title} sx={{ width: "100%", minHeight: { xs: "58dvh", md: "68dvh" }, border: "1px solid", borderColor: "divider", borderRadius: "var(--mwi-radius-md)" }} />
        </AppCard>
        </AppSection>
        <DataTableShell>
          <Tabs value={detailTab} onChange={(_event, value: AcknowledgementAssignment["status"]) => setDetailTab(value)} variant="scrollable" allowScrollButtonsMobile>
            <Tab value="not_viewed" label="Not Viewed" />
            <Tab value="viewed" label="Viewed" />
            <Tab value="signed" label="Read" />
          </Tabs>
          <Table size="small">
            <TableHead>
              <TableRow>
                <TableCell>Technician</TableCell>
                <TableCell>{timestampLabel}</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {activeAssignments.map((assignment) => (
                <TableRow key={assignment.id}>
                  <TableCell>{assignment.technicianNameSnapshot}</TableCell>
                  <TableCell>{timestampFor(assignment)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {activeAssignments.length === 0 && <AppEmptyState title="No technicians in this status" />}
        </DataTableShell>
        </PageContent>
      </PageLayout>
    );
  }

  return (
    <PageLayout>
      <PageHeader
        title="Acknowledgments"
        actions={<Button className="primary-button" onClick={() => setUploadOpen(true)}>Upload Document</Button>}
      />
      {message && <Alert severity="success" onClose={() => setMessage("")}>{message}</Alert>}
      {error && <Alert severity="error" onClose={() => setError("")}>{error}</Alert>}
      <PageTabs>
      <Tabs value={documentTab} onChange={(_event, value: "active" | "archived") => setDocumentTab(value)}>
        <Tab value="active" label="Active" />
        <Tab value="archived" label="Archived" />
      </Tabs>
      </PageTabs>
      <PageToolbar>
      <TextField size="small" label="Search Documents" value={search} onChange={(event) => setSearch(event.target.value)} fullWidth />
      </PageToolbar>
      <PageContent>
      <DataTableShell>
      <TableContainer>
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell>Document Name</TableCell>
              <TableCell>Upload Date</TableCell>
              <TableCell>Status</TableCell>
              <TableCell align="right">Actions</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {visibleDocuments.map((document) => (
              <TableRow key={document.id} hover>
                <TableCell><button className="table-link-button" type="button" onClick={() => void openDocument(document)}>{document.title}</button></TableCell>
                <TableCell>{formatDate(document.createdAt)}</TableCell>
                <TableCell><StatusBadge tone={acknowledgementStatusTone(acknowledgementStatus(document))}>{document.signedCount} of {document.applicableTechnicianCount} read</StatusBadge></TableCell>
                <TableCell align="right">
                  <Stack direction="row" spacing={1} justifyContent="flex-end" style={{ flexWrap: "nowrap", minWidth: "max-content" }}>
                    <DocumentActionMenu
                      label={`Actions for ${document.title}`}
                      groups={documentTab === "active"
                        ? {
                            document: [
                              { label: "Open", onClick: () => void openDocument(document) },
                              { label: "View Status", onClick: () => void openDocument(document) }
                            ],
                            manage: [{ label: "Archive", onClick: () => void archiveDocument(document) }]
                          }
                        : {
                            document: [{ label: "Open", onClick: () => void openDocument(document) }],
                            manage: [
                              { label: "Restore", onClick: () => void restoreDocument(document) },
                              { label: "Delete Permanently", onClick: () => { setDeleteTarget(document); setDeleteConfirmation(""); } }
                            ]
                      }}
                    />
                    {documentTab === "active" && <Button size="small" variant="outlined" onClick={() => void openDocument(document)}>Open</Button>}
                  </Stack>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>
      </DataTableShell>
      {visibleDocuments.length === 0 && <AppEmptyState title="No acknowledgement documents" />}
      </PageContent>

      <Dialog open={uploadOpen} onClose={() => setUploadOpen(false)} maxWidth="sm" fullWidth>
        <DialogTitle>Upload Document</DialogTitle>
        <DialogContent sx={{ display: "grid", gap: 1.5, pt: 1 }}>
          <TextField label="Document Name" value={name} onChange={(event) => setName(event.target.value)} fullWidth />
          <TextField label="Description" value={description} onChange={(event) => setDescription(event.target.value)} fullWidth />
          <Button variant="outlined" component="label" startIcon={<UploadFile />}>
            {file ? file.name : "Choose PDF"}
            <input hidden type="file" accept="application/pdf,.pdf" onChange={(event) => setFile(event.target.files?.[0] ?? null)} />
          </Button>
          <TextField select label="Assignment" value={assignmentMode} onChange={(event) => setAssignmentMode(event.target.value as "all" | "selected")}>
            <MenuItem value="all">All active technicians</MenuItem>
            <MenuItem value="selected">Selected technicians</MenuItem>
          </TextField>
          <Typography variant="body2" color="text.secondary">Selected technicians required to sign: {selectedCount}</Typography>
          {assignmentMode === "selected" && (
            <Box sx={{ display: "grid", gap: 1 }}>
              <Stack direction="row" spacing={1} flexWrap="wrap">
                <Button variant="outlined" size="small" onClick={() => setSelectedTechnicianIds(technicians.map((technician) => technician.id))}>Select All Active Technicians</Button>
                <Button variant="outlined" size="small" onClick={() => setSelectedTechnicianIds([])} disabled={selectedTechnicianIds.length === 0}>Clear Selection</Button>
              </Stack>
              {recipientTeams.length > 0 && (
                <Stack direction="row" spacing={1} useFlexGap flexWrap="wrap" alignItems="center">
                  <Typography variant="body2" color="text.secondary">Add team:</Typography>
                  {recipientTeams.map((team) => (
                    <Button
                      key={team.id}
                      variant="outlined"
                      size="small"
                      onClick={() => setSelectedTechnicianIds((current) => addAcknowledgementTeamRecipients(current, technicians, team.id))}
                    >
                      {team.name}
                    </Button>
                  ))}
                </Stack>
              )}
            <Autocomplete
              multiple
              options={technicians}
              value={selectedTechnicianOptions}
              onChange={(_event, value) => setSelectedTechnicianIds(value.map((technician) => technician.id))}
              disableCloseOnSelect
              getOptionLabel={(option) => option.displayLabel}
              filterOptions={(options, state) => filterSearchableRecords(
                options,
                state.inputValue,
                (option) => [option.displayLabel, option.displayName, option.disambiguationLabel, option.email].filter(Boolean).join(" ")
              )}
              isOptionEqualToValue={(option, value) => option.id === value.id}
              renderOption={(props, option, { selected }) => (
                <li {...props} key={option.id}>
                  <Checkbox checked={selected} tabIndex={-1} sx={{ mr: 1 }} />
                  <Box>
                    <Typography>{option.displayLabel}</Typography>
                    <Typography variant="body2" color="text.secondary">{option.email || "No email on file"}</Typography>
                  </Box>
                </li>
              )}
              renderInput={(params) => <TextField {...params} label="Select technicians required to sign" error={assignmentMode === "selected" && selectedTechnicianIds.length === 0} helperText={assignmentMode === "selected" && selectedTechnicianIds.length === 0 ? "Select at least one technician." : "Search active technicians by name or email."} />}
            />
            </Box>
          )}
        </DialogContent>
        <DialogActions>
          <Button variant="outlined" onClick={() => setUploadOpen(false)}>Cancel</Button>
          <Button className="primary-button" disabled={!file || !name.trim() || (assignmentMode === "selected" && selectedTechnicianIds.length === 0)} onClick={() => void upload()}>Upload</Button>
        </DialogActions>
      </Dialog>

      <Dialog open={Boolean(deleteTarget)} onClose={() => setDeleteTarget(null)} maxWidth="sm" fullWidth>
        <DialogTitle>Permanently Delete Acknowledgement Document</DialogTitle>
        <DialogContent sx={{ display: "grid", gap: 1.5, pt: 1 }}>
          <Alert severity="warning">This removes the original PDF, signed PDFs, assignments, and signature records. Type the document name exactly to confirm.</Alert>
          <Typography>{deleteTarget?.title}</Typography>
          <TextField label="Confirm Document Name" value={deleteConfirmation} onChange={(event) => setDeleteConfirmation(event.target.value)} fullWidth />
        </DialogContent>
        <DialogActions>
          <Button variant="outlined" onClick={() => setDeleteTarget(null)}>Cancel</Button>
          <Button color="error" disabled={!deleteTarget || deleteConfirmation !== deleteTarget.title} onClick={() => void deleteDocumentPermanently()}>Permanently Delete</Button>
        </DialogActions>
      </Dialog>
    </PageLayout>
  );
}
