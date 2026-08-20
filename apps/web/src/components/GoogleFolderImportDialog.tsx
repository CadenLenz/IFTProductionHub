import { useEffect, useMemo, useState } from "react";
import {
  Alert,
  Box,
  Button,
  Checkbox,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  LinearProgress,
  MenuItem,
  Paper,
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
import { StatusBadge } from "./PageLayout";
import { api } from "../services/api";
import type { FolderImportConvention, FolderImportItem, FolderImportPlan, FolderImportResult } from "../types/domain";

const conventionOptions: Array<{ value: FolderImportConvention; label: string; template: string; example: string }> = [
  { value: "number-dash-name", label: "{assemblyNumber} - {name}", template: "{assemblyNumber} - {name}", example: "100-204 - Motor Mount Assembly" },
  { value: "number-underscore-name", label: "{assemblyNumber}_{name}", template: "{assemblyNumber}_{name}", example: "100-204_Motor Mount Assembly" },
  { value: "name-dash-number", label: "{name} - {assemblyNumber}", template: "{name} - {assemblyNumber}", example: "Motor Mount Assembly - 100-204" },
  { value: "custom", label: "Custom", template: "{assemblyNumber}__{name}", example: "100-204__Motor Mount Assembly" }
];
type FolderImportResultItem = FolderImportResult["items"][number];

function isResultItem(item: FolderImportItem | FolderImportResultItem): item is FolderImportResultItem {
  return "outcome" in item;
}

function plannedActionLabel(action: FolderImportPlan["items"][number]["plannedAction"]) {
  if (action === "publish_new_version") return "Publish New Version";
  if (action === "create") return "Create MWI";
  return "Skip";
}

function statusTone(status: string): "neutral" | "success" | "warning" | "danger" {
  if (status === "ready" || status === "existing" || status === "created" || status === "updated") return "success";
  if (status === "warning" || status === "skip" || status === "skipped") return "warning";
  if (status === "error" || status === "failed") return "danger";
  return "neutral";
}

export function GoogleFolderImportDialog({ open, jobTypes, onClose, onImported }: { open: boolean; jobTypes: string[]; onClose: () => void; onImported: () => Promise<void> | void }) {
  const [folderUrl, setFolderUrl] = useState("");
  const [convention, setConvention] = useState<FolderImportConvention>("number-dash-name");
  const [customTemplate, setCustomTemplate] = useState("{assemblyNumber}__{name}");
  const [jobType, setJobType] = useState("");
  const [includeSubfolders, setIncludeSubfolders] = useState(false);
  const [plan, setPlan] = useState<FolderImportPlan | null>(null);
  const [result, setResult] = useState<FolderImportResult | null>(null);
  const [confirmationOpen, setConfirmationOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const selectedConvention = useMemo(() => conventionOptions.find((item) => item.value === convention)!, [convention]);

  useEffect(() => {
    if (!open) return;
    setJobType((current) => jobTypes.includes(current) ? current : jobTypes[0] ?? "");
  }, [open, jobTypes]);

  function resetAndClose() {
    if (busy) return;
    setPlan(null);
    setResult(null);
    setConfirmationOpen(false);
    setError("");
    onClose();
  }

  async function connectGoogle() {
    try {
      const { url } = await api.googleAuthUrl();
      window.location.assign(url);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to connect Google.");
    }
  }

  async function scan() {
    setBusy(true);
    setError("");
    try {
      setPlan(await api.scanGoogleFolderImport({ folderUrl, convention, customTemplate: convention === "custom" ? customTemplate : undefined, includeSubfolders, jobType }));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Folder scan failed.");
    } finally {
      setBusy(false);
    }
  }

  async function confirm() {
    if (!plan) return;
    setConfirmationOpen(false);
    setBusy(true);
    setError("");
    try {
      const completed = await api.confirmGoogleFolderImport(plan.id);
      setResult(completed);
      await onImported();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Folder import failed.");
    } finally {
      setBusy(false);
    }
  }

  const stage = result ? "Import Results" : plan ? "Review" : "Configure";
  const rows = result?.items ?? plan?.items ?? [];

  return (
    <>
      <Dialog open={open} onClose={resetAndClose} maxWidth={plan || result ? "xl" : "md"} fullWidth disableEscapeKeyDown={busy}>
        <DialogTitle>Import Folder · {stage}</DialogTitle>
        <DialogContent sx={{ display: "grid", gap: 2, pt: 1, maxHeight: "78vh" }}>
          {error && (
            <Alert severity="error" action={/Google|OAuth|connected/i.test(error) ? <Button color="inherit" size="small" onClick={() => void connectGoogle()}>Connect Google</Button> : undefined}>
              {error}
            </Alert>
          )}
          {!plan && !result && (
            <>
              <TextField required label="Google Drive Folder URL" placeholder="https://drive.google.com/drive/folders/..." value={folderUrl} onChange={(event) => setFolderUrl(event.target.value)} fullWidth />
              <Stack direction={{ xs: "column", sm: "row" }} spacing={2}>
                <TextField select required label="Naming Convention" value={convention} onChange={(event) => setConvention(event.target.value as FolderImportConvention)} fullWidth>
                  {conventionOptions.map((item) => <MenuItem key={item.value} value={item.value}>{item.label}</MenuItem>)}
                </TextField>
                <TextField select required label="Job Type" value={jobType} onChange={(event) => setJobType(event.target.value)} fullWidth>
                  {jobTypes.map((item) => <MenuItem key={item} value={item}>{item}</MenuItem>)}
                </TextField>
              </Stack>
              {convention === "custom" && <TextField required label="Custom Template" value={customTemplate} onChange={(event) => setCustomTemplate(event.target.value)} helperText="Use {assemblyNumber} and {name} once each. Use {ignore} for filename segments that should be disregarded; it may be repeated." fullWidth />}
              <FormControlLabel control={<Checkbox checked={includeSubfolders} onChange={(event) => setIncludeSubfolders(event.target.checked)} />} label="Include subfolders" />
              <Paper variant="outlined" sx={{ p: 2 }}>
                <Typography variant="subtitle2">Naming Preview</Typography>
                <Box sx={{ display: "grid", gridTemplateColumns: "max-content 1fr", gap: 0.75, mt: 1 }}>
                  <Typography color="text.secondary">Convention</Typography><Typography>{convention === "custom" ? customTemplate : selectedConvention.template}</Typography>
                  <Typography color="text.secondary">Example filename</Typography><Typography>{selectedConvention.example}</Typography>
                  <Typography color="text.secondary">Assembly Number</Typography><Typography>100-204</Typography>
                  <Typography color="text.secondary">Assembly Name</Typography><Typography>Motor Mount Assembly</Typography>
                </Box>
              </Paper>
            </>
          )}
          {plan && !result && (
            <>
              <Box sx={{ display: "grid", gridTemplateColumns: "repeat(5, minmax(0, 1fr))", gap: 1 }}>
                {[["Documents Found", plan.summary.documentsFound], ["Ready to Import", plan.summary.readyToImport], ["Existing MWIs", plan.summary.existingMwis], ["Skipped", plan.summary.skipped], ["Errors", plan.summary.errors]].map(([label, value]) => (
                  <Paper key={String(label)} variant="outlined" sx={{ p: 1.5 }}><Typography variant="caption" color="text.secondary">{label}</Typography><Typography variant="h6">{value}</Typography></Paper>
                ))}
              </Box>
              <Alert severity="info">{plan.summary.createCount} MWIs will be created · {plan.summary.updateCount} existing MWIs will receive a new publication · {plan.summary.skipped} files will be skipped · {plan.summary.errors} files have errors.</Alert>
            </>
          )}
          {result && (
            <>
              <Alert severity={result.summary.failed > 0 ? "warning" : "success"}>Import Complete · Created: {result.summary.created} · Updated: {result.summary.updated} · Skipped: {result.summary.skipped} · Failed: {result.summary.failed}</Alert>
              <Typography>{result.summary.processed} of {result.summary.total} processed</Typography>
              <LinearProgress variant="determinate" value={result.summary.total ? (result.summary.processed / result.summary.total) * 100 : 100} />
            </>
          )}
          {(plan || result) && (
            <TableContainer component={Paper} variant="outlined" sx={{ maxHeight: "52vh" }}>
              <Table stickyHeader size="small" aria-label="Google folder import plan">
                <TableHead><TableRow><TableCell>File</TableCell><TableCell>Assembly Number</TableCell><TableCell>Assembly Name</TableCell><TableCell>Existing MWI</TableCell><TableCell>Planned Action</TableCell><TableCell>Status</TableCell></TableRow></TableHead>
                <TableBody>{rows.map((item) => {
                  const finalItem = isResultItem(item) ? item : null;
                  const displayedStatus = finalItem?.outcome ?? item.status;
                  return <TableRow key={item.fileId}><TableCell>{item.fileName}</TableCell><TableCell>{item.assemblyNumber ?? "—"}</TableCell><TableCell>{item.assemblyName ?? "—"}</TableCell><TableCell>{item.existingMwi ? "Yes" : "No"}</TableCell><TableCell>{plannedActionLabel(item.plannedAction)}</TableCell><TableCell><Stack spacing={0.5}><StatusBadge tone={statusTone(displayedStatus)}>{displayedStatus.replaceAll("_", " ")}</StatusBadge>{(finalItem?.message ?? item.reason) && <Typography variant="caption" color="text.secondary">{finalItem?.message ?? item.reason}</Typography>}</Stack></TableCell></TableRow>;
                })}</TableBody>
              </Table>
            </TableContainer>
          )}
          {busy && <LinearProgress />}
        </DialogContent>
        <DialogActions>
          {!plan && !result && <><Button variant="outlined" onClick={resetAndClose}>Cancel</Button><Button disabled={busy || !folderUrl.trim() || (convention === "custom" && !customTemplate.trim())} onClick={() => void scan()}>{busy ? "Scanning..." : "Scan Folder"}</Button></>}
          {plan && !result && <><Button variant="outlined" disabled={busy} onClick={() => setPlan(null)}>Back</Button><Button disabled={busy || plan.summary.readyToImport === 0} onClick={() => setConfirmationOpen(true)}>Confirm Import</Button></>}
          {result && <Button onClick={resetAndClose}>Done</Button>}
        </DialogActions>
      </Dialog>
      <Dialog open={confirmationOpen} onClose={() => setConfirmationOpen(false)} maxWidth="sm" fullWidth>
        <DialogTitle>Import {plan?.summary.readyToImport ?? 0} MWIs?</DialogTitle>
        <DialogContent><Typography>This will create new assembly records and/or publish new versions using the documents shown in Review.</Typography></DialogContent>
        <DialogActions><Button variant="outlined" onClick={() => setConfirmationOpen(false)}>Cancel</Button><Button onClick={() => void confirm()}>Confirm Import</Button></DialogActions>
      </Dialog>
    </>
  );
}
