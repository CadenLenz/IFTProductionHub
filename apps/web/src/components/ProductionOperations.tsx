import { useEffect, useMemo, useState } from "react";
import { Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, TextField, Typography } from "@mui/material";
import { CheckCircleOutline, CloudUploadOutlined, ErrorOutline, HealthAndSafetyOutlined, PublishOutlined, Refresh } from "@mui/icons-material";
import type { Instruction, PublishAllResult, QcDocumentLink } from "../types/domain";
import { api, type HealthResponse } from "../services/api";
import { AppCard, AppEmptyState, AppSection, DataTableShell, StatusBadge } from "./PageLayout";
import { DocumentActionMenu } from "./DocumentActionMenu";
import { formatDate, formatDateTime } from "../utils/dateFormat";

const PAGE_SIZE = 25;

export function eligiblePublishAllInstructions(instructions: Instruction[]) {
  return instructions.filter((instruction) => instruction.status === "never_published" && !instruction.archivedAt && Boolean(instruction.sourceDocumentId));
}

function instructionHref(assemblyNumber: string) {
  return `/instructions/${encodeURIComponent(assemblyNumber)}?from=production`;
}

export function ProductionOperations({ instructions, onRefresh }: { instructions: Instruction[]; onRefresh: () => Promise<void> }) {
  const [documents, setDocuments] = useState<QcDocumentLink[]>([]);
  const [documentsLoading, setDocumentsLoading] = useState(true);
  const [documentsError, setDocumentsError] = useState("");
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [healthError, setHealthError] = useState("");
  const [lastCheckedAt, setLastCheckedAt] = useState<string | null>(null);
  const [healthLoading, setHealthLoading] = useState(false);
  const [publishOpen, setPublishOpen] = useState(false);
  const [publishBusy, setPublishBusy] = useState(false);
  const [publishResult, setPublishResult] = useState<PublishAllResult | null>(null);
  const [publishError, setPublishError] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);

  const eligible = eligiblePublishAllInstructions(instructions);

  async function loadDocuments() {
    setDocumentsLoading(true);
    setDocumentsError("");
    try {
      setDocuments(await api.qcDocuments());
    } catch (error) {
      setDocumentsError(error instanceof Error ? error.message : "Unable to load QC documents.");
    } finally {
      setDocumentsLoading(false);
    }
  }

  async function runHealthCheck() {
    setHealthLoading(true);
    setHealthError("");
    try {
      const result = await api.health();
      setHealth(result);
      setLastCheckedAt(result.timestamp ?? new Date().toISOString());
    } catch (error) {
      setHealth(null);
      setHealthError(error instanceof Error ? error.message : "System check failed.");
      setLastCheckedAt(new Date().toISOString());
    } finally {
      setHealthLoading(false);
    }
  }

  useEffect(() => {
    void Promise.all([loadDocuments(), runHealthCheck()]);
  }, []);

  const visibleDocuments = useMemo(() => {
    const query = search.trim().toLocaleLowerCase();
    const filtered = query
      ? documents.filter((document) => [document.assemblyNumber, document.assemblyName, document.title, document.reviewType, document.currentVersion].some((value) => value.toLocaleLowerCase().includes(query)))
      : documents;
    return [...filtered].sort((a, b) => new Date(b.updatedAt ?? 0).getTime() - new Date(a.updatedAt ?? 0).getTime());
  }, [documents, search]);

  const pageCount = Math.max(1, Math.ceil(visibleDocuments.length / PAGE_SIZE));
  const safePage = Math.min(page, pageCount - 1);
  const pageDocuments = visibleDocuments.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE);

  async function publishAll() {
    if (publishBusy || eligible.length === 0) return;
    setPublishBusy(true);
    setPublishError("");
    setPublishResult(null);
    try {
      const result = await api.publishAll();
      setPublishResult(result);
      await Promise.all([onRefresh(), loadDocuments()]);
    } catch (error) {
      setPublishError(error instanceof Error ? error.message : "Publish All failed.");
    } finally {
      setPublishBusy(false);
    }
  }

  const healthChecks = [
    { label: "Database Connection", value: health?.checks?.database },
    { label: "File Storage", value: health?.checks?.fileStorage },
    { label: "Application API", value: health ? true : undefined }
  ];

  return (
    <>
      <section className="production-operations-grid" aria-label="Production document operations">
        <AppCard className="production-operation-card">
          <div className="production-operation-heading">
            <span className="production-operation-title"><CloudUploadOutlined aria-hidden="true" />Document Upload</span>
            <StatusBadge tone="neutral">PDF only</StatusBadge>
          </div>
          <Typography color="text.secondary">Upload QC PDFs with their MWI association, review stage, and revision metadata.</Typography>
          <Button
            className="production-upload-entry"
            variant="outlined"
            onClick={() => window.location.assign("/engineering?view=qc-documents&action=add")}
          >
            Open QC Document Upload
          </Button>
          <Typography variant="body2" color="text.secondary">PDF content, size, and MIME checks are enforced by the existing upload service. Malware scanning is not configured.</Typography>
        </AppCard>

        <AppCard className="production-operation-card">
          <div className="production-operation-heading">
            <span className="production-operation-title"><PublishOutlined aria-hidden="true" />Publish Documents</span>
            <StatusBadge tone={eligible.length > 0 ? "warning" : "success"}>{eligible.length} ready</StatusBadge>
          </div>
          {eligible.length === 0 ? (
            <AppEmptyState title="No documents ready to publish" description="All eligible work instructions are up to date." />
          ) : (
            <Typography>{eligible.length} unpublished work instruction{eligible.length === 1 ? " is" : "s are"} ready.</Typography>
          )}
          <Button startIcon={<PublishOutlined />} disabled={eligible.length === 0 || publishBusy} onClick={() => { setPublishResult(null); setPublishError(""); setPublishOpen(true); }}>
            Publish All
          </Button>
          <Typography variant="body2" color="text.secondary">Publish all eligible linked work instructions.</Typography>
        </AppCard>

        <AppCard className="production-operation-card">
          <div className="production-operation-heading">
            <span className="production-operation-title"><HealthAndSafetyOutlined aria-hidden="true" />System Status</span>
            <StatusBadge tone={health?.status === "ok" ? "success" : health ? "danger" : "neutral"}>{health?.status === "ok" ? "Healthy" : health ? "Degraded" : "Unknown"}</StatusBadge>
          </div>
          <div className="production-health-list">
            {healthChecks.map((check) => (
              <div className="production-health-row" key={check.label}>
                {check.value === true ? <CheckCircleOutline className="production-health-ok" aria-hidden="true" /> : <ErrorOutline className="production-health-unknown" aria-hidden="true" />}
                <span>{check.label}</span>
                <span>{check.value === true ? "OK" : check.value === false ? "Unavailable" : "Unknown"}</span>
              </div>
            ))}
          </div>
          {healthError && <Alert severity="error" onClose={() => setHealthError("")}>{healthError}</Alert>}
          <Button variant="outlined" startIcon={<Refresh />} disabled={healthLoading} onClick={() => void runHealthCheck()}>{healthLoading ? "Checking..." : "Run System Check"}</Button>
          <Typography variant="body2" color="text.secondary">Last checked: {lastCheckedAt ? formatDateTime(lastCheckedAt) : "Not yet checked"}</Typography>
        </AppCard>
      </section>

      <AppSection
        className="production-documents-section"
        title="QC Documents"
        description={`${visibleDocuments.length} document${visibleDocuments.length === 1 ? "" : "s"}`}
        actions={<Button variant="outlined" onClick={() => window.location.assign("/engineering?view=qc-documents")}>Manage Documents</Button>}
      >
        <div className="production-documents-toolbar">
          <TextField
            size="small"
            label="Search QC Documents"
            placeholder="Search by assembly, name, review stage, or version..."
            value={search}
            onChange={(event) => { setSearch(event.target.value); setPage(0); }}
            fullWidth
          />
          {search && <Button variant="outlined" onClick={() => { setSearch(""); setPage(0); }}>Clear</Button>}
        </div>
        {documentsError && <Alert severity="error" onClose={() => setDocumentsError("")}>{documentsError}</Alert>}
        {documentsLoading ? (
          <AppEmptyState title="Loading QC documents" />
        ) : pageDocuments.length === 0 ? (
          <AppEmptyState title="No QC documents match this search" />
        ) : (
          <DataTableShell className="production-documents-table-shell">
            <TableContainer>
              <Table size="small" aria-label="Production QC documents">
                <TableHead><TableRow><TableCell>Assembly</TableCell><TableCell>Document</TableCell><TableCell>Review</TableCell><TableCell>Version</TableCell><TableCell>Updated</TableCell><TableCell align="right">Actions</TableCell></TableRow></TableHead>
                <TableBody>
                  {pageDocuments.map((document) => (
                    <TableRow key={document.id} hover>
                      <TableCell><a className="data-link" href={instructionHref(document.assemblyNumber)}>{document.assemblyNumber}</a></TableCell>
                      <TableCell><span className="document-table-name" title={document.title}>{document.title}</span></TableCell>
                      <TableCell><StatusBadge tone="neutral">{document.reviewType}</StatusBadge></TableCell>
                      <TableCell>{document.currentVersion || "-"}</TableCell>
                      <TableCell>{formatDate(document.updatedAt)}</TableCell>
                      <TableCell align="right">
                        <DocumentActionMenu
                          label={`Actions for ${document.title}`}
                          groups={{
                            document: [
                              ...(document.documentUrl ? [{ label: "Open Current Document", onClick: () => window.open(document.documentUrl!, "_blank", "noopener,noreferrer") }] : []),
                              ...(document.sourceDocumentUrl ? [{ label: "Open Source Google Doc", onClick: () => window.open(document.sourceDocumentUrl!, "_blank", "noopener,noreferrer") }] : []),
                              { label: "View Related Assembly", onClick: () => window.location.assign(instructionHref(document.assemblyNumber)) }
                            ],
                            manage: [{ label: "Manage Document", onClick: () => window.location.assign(`/engineering?view=qc-documents&assembly=${encodeURIComponent(document.assemblyNumber)}`) }]
                          }}
                        />
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableContainer>
          </DataTableShell>
        )}
        {visibleDocuments.length > PAGE_SIZE && (
          <div className="production-documents-pagination" aria-label="QC document pagination">
            <Button variant="outlined" disabled={safePage === 0} onClick={() => setPage((current) => Math.max(0, current - 1))}>Previous</Button>
            <Typography variant="body2">Page {safePage + 1} of {pageCount}</Typography>
            <Button variant="outlined" disabled={safePage >= pageCount - 1} onClick={() => setPage((current) => Math.min(pageCount - 1, current + 1))}>Next</Button>
          </div>
        )}
      </AppSection>

      <Dialog open={publishOpen} onClose={() => { if (!publishBusy) setPublishOpen(false); }} maxWidth="sm" fullWidth>
        <DialogTitle>Publish All Eligible Documents?</DialogTitle>
        <DialogContent className="production-publish-dialog">
          <Typography>Publish {eligible.length} currently unpublished linked work instruction{eligible.length === 1 ? "" : "s"}? Published and archived instructions will not be changed.</Typography>
          {publishBusy && <Alert severity="info">Publishing eligible documents...</Alert>}
          {publishError && <Alert severity="error" onClose={() => setPublishError("")}>{publishError}</Alert>}
          {publishResult && <Alert severity={publishResult.failed.length === 0 ? "success" : publishResult.succeeded.length > 0 ? "warning" : "error"} onClose={() => { setPublishResult(null); setPublishOpen(false); }}>Published {publishResult.succeeded.length} of {publishResult.total}; {publishResult.failed.length} failed.</Alert>}
          {publishResult?.failed.map((failure) => <Typography variant="body2" key={failure.assemblyNumber}>{failure.assemblyNumber}: {failure.error}</Typography>)}
        </DialogContent>
        <DialogActions>
          <Button variant="outlined" disabled={publishBusy} onClick={() => setPublishOpen(false)}>{publishResult ? "Close" : "Cancel"}</Button>
          {!publishResult && <Button disabled={publishBusy || eligible.length === 0} onClick={() => void publishAll()}>{publishBusy ? "Publishing..." : "Confirm Publish All"}</Button>}
        </DialogActions>
      </Dialog>
    </>
  );
}
