import { useMemo, useRef, useState } from "react";
import { Alert, Box, Button, Checkbox, Dialog, DialogActions, DialogContent, DialogTitle, FormControlLabel, MenuItem, Paper, Stack, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, TextField, Typography } from "@mui/material";
import { FolderUp } from "lucide-react";
import { api, type QcFolderPreviewItem } from "../services/api";
import type { FolderImportConvention } from "../types/domain";
import { DataTableShell, StatusBadge } from "./PageLayout";

type ImportStatus = QcFolderPreviewItem["status"] | "Importing" | "Imported" | "Skipped" | "Upload Failed";
type ImportRow = QcFolderPreviewItem & { clientId: string; file?: File; importStatus: ImportStatus; importReason: string | null };

const MAX_PDF_BYTES = 50 * 1024 * 1024;

const conventionOptions: Array<{ value: FolderImportConvention; label: string; template: string; example: string; assemblyNumber: string; documentName: string }> = [
  { value: "number-dash-name", label: "{assemblyNumber} - {name}", template: "{assemblyNumber} - {name}", example: "100-204 - Motor Mount Inspection.pdf", assemblyNumber: "100-204", documentName: "Motor Mount Inspection" },
  { value: "number-underscore-name", label: "{assemblyNumber}_{name}", template: "{assemblyNumber}_{name}", example: "100-204_Motor Mount Inspection.pdf", assemblyNumber: "100-204", documentName: "Motor Mount Inspection" },
  { value: "name-dash-number", label: "{name} - {assemblyNumber}", template: "{name} - {assemblyNumber}", example: "Motor Mount Inspection - 100-204.pdf", assemblyNumber: "100-204", documentName: "Motor Mount Inspection" },
  { value: "custom", label: "Custom", template: "{assemblyNumber}__{name}", example: "100-204__Motor Mount Inspection.pdf", assemblyNumber: "100-204", documentName: "Motor Mount Inspection" }
];

function statusTone(status: ImportStatus): "success" | "warning" | "danger" | "neutral" {
  if (status === "Ready" || status === "Imported") return "success";
  if (status === "Importing" || status === "Skipped") return "warning";
  if (status === "Duplicate") return "neutral";
  return "danger";
}

function relativePath(file: File) {
  return file.webkitRelativePath || file.name;
}

async function sha256(file: File) {
  if (!/\.pdf$/i.test(file.name) || file.size > MAX_PDF_BYTES) return "0".repeat(64);
  const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function mapWithConcurrency(items: ImportRow[], limit: number, task: (item: ImportRow) => Promise<void>) {
  let nextIndex = 0;
  async function worker() {
    while (nextIndex < items.length) {
      const item = items[nextIndex++];
      await task(item);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
}

export function QcFolderUploadDialog({ open, onClose, onImported }: { open: boolean; onClose: () => void; onImported: (summary: { imported: number; skipped: number; failed: number }) => Promise<void> | void }) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [source, setSource] = useState<"local" | "drive">("local");
  const [files, setFiles] = useState<File[]>([]);
  const [driveFolderUrl, setDriveFolderUrl] = useState("");
  const [includeSubfolders, setIncludeSubfolders] = useState(false);
  const [drivePlanId, setDrivePlanId] = useState<string | null>(null);
  const [convention, setConvention] = useState<FolderImportConvention>("number-dash-name");
  const [customTemplate, setCustomTemplate] = useState("{assemblyNumber}__{name}");
  const [rows, setRows] = useState<ImportRow[]>([]);
  const [stage, setStage] = useState<"select" | "review" | "results">("select");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  function resetAndClose() {
    if (busy) return;
    setFiles([]);
    setDriveFolderUrl("");
    setIncludeSubfolders(false);
    setDrivePlanId(null);
    setConvention("number-dash-name");
    setCustomTemplate("{assemblyNumber}__{name}");
    setRows([]);
    setStage("select");
    setError("");
    onClose();
  }

  async function preview() {
    if ((convention === "custom" && !customTemplate.trim()) || (source === "local" ? files.length === 0 : !driveFolderUrl.trim())) return;
    setBusy(true);
    setError("");
    try {
      if (source === "drive") {
        const plan = await api.scanQcDriveFolder({ folderUrl: driveFolderUrl.trim(), reviewType: "QC", convention, customTemplate: convention === "custom" ? customTemplate : undefined, includeSubfolders });
        setDrivePlanId(plan.id);
        setRows(plan.items.map((item) => ({ ...item, clientId: item.fileId, importStatus: item.status, importReason: item.reason })));
        setStage("review");
        return;
      }
      const metadata = [];
      for (const file of files) {
        metadata.push({ fileName: file.name, relativePath: relativePath(file), sizeBytes: file.size, checksum: await sha256(file) });
      }
      const result = await api.previewQcDocumentFolder({ reviewType: "QC", convention, customTemplate: convention === "custom" ? customTemplate : undefined, files: metadata });
      setRows(result.items.map((item, index) => ({ ...item, clientId: String(index), file: files[index], importStatus: item.status, importReason: item.reason })));
      setStage("review");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to preview this folder.");
    } finally {
      setBusy(false);
    }
  }

  async function importReady() {
    const ready = rows.filter((row) => row.importStatus === "Ready");
    if (ready.length === 0) return;
    setBusy(true);
    setError("");
    if (source === "drive") {
      if (!drivePlanId) {
        setBusy(false);
        return;
      }
      try {
        const result = await api.confirmQcDriveFolder(drivePlanId);
        setRows((current) => current.map((row) => {
          const completed = result.items.find((item) => item.fileId === row.clientId);
          return completed ? { ...row, importStatus: completed.outcome, importReason: completed.message } : row;
        }));
        await onImported({ imported: result.summary.imported, skipped: result.summary.skipped, failed: result.summary.failed });
        setStage("results");
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : "Drive folder import failed.");
      } finally {
        setBusy(false);
      }
      return;
    }
    let imported = 0;
    let failed = 0;
    await mapWithConcurrency(ready, 3, async (row) => {
      setRows((current) => current.map((item) => item.clientId === row.clientId ? { ...item, importStatus: "Importing", importReason: null } : item));
      try {
        if (!row.file) throw new Error("The selected local file is unavailable.");
        await api.uploadQcDocumentFromFolder({ reviewType: "QC", convention, customTemplate: convention === "custom" ? customTemplate : undefined, file: row.file });
        imported += 1;
        setRows((current) => current.map((item) => item.clientId === row.clientId ? { ...item, importStatus: "Imported", importReason: null } : item));
      } catch (cause) {
        failed += 1;
        setRows((current) => current.map((item) => item.clientId === row.clientId ? { ...item, importStatus: "Upload Failed", importReason: cause instanceof Error ? cause.message : "Upload failed." } : item));
      }
    });
    await onImported({ imported, skipped: rows.length - imported - failed, failed });
    setStage("results");
    setBusy(false);
  }

  const readyCount = rows.filter((row) => row.importStatus === "Ready").length;
  const importedCount = rows.filter((row) => row.importStatus === "Imported").length;
  const failedCount = rows.filter((row) => row.importStatus === "Upload Failed").length;
  const unmatchedCount = rows.filter((row) => row.status === "Assembly Not Found").length;
  const invalidCount = rows.filter((row) => row.status === "Invalid Filename" || row.status === "Invalid PDF").length;
  const duplicateCount = rows.filter((row) => row.status === "Duplicate").length;
  const selectedConvention = useMemo(() => conventionOptions.find((item) => item.value === convention)!, [convention]);

  async function connectGoogle() {
    try {
      const { url } = await api.googleAuthUrl();
      window.location.assign(url);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to connect Google.");
    }
  }

  return <Dialog open={open} onClose={resetAndClose} maxWidth={stage === "select" ? "sm" : "lg"} fullWidth disableEscapeKeyDown={busy}>
    <DialogTitle>{stage === "results" ? "Folder Import Results" : "Upload QC Document Folder"}</DialogTitle>
    <DialogContent sx={{ display: "grid", gap: 2, pt: 1, maxHeight: "78dvh" }}>
      {error && <Alert severity="error" action={source === "drive" && /Google|OAuth|connected/i.test(error) ? <Button color="inherit" size="small" onClick={() => void connectGoogle()}>Connect Google</Button> : undefined}>{error}</Alert>}
      {stage === "select" ? <Stack spacing={2}>
        <TextField select required label="Upload Source" value={source} onChange={(event) => { setSource(event.target.value as "local" | "drive"); setRows([]); setDrivePlanId(null); }}>
          <MenuItem value="local">Local Folder</MenuItem>
          <MenuItem value="drive">Google Drive Folder Link</MenuItem>
        </TextField>
        <TextField select required label="Naming Convention" value={convention} onChange={(event) => setConvention(event.target.value as FolderImportConvention)}>
          {conventionOptions.map((item) => <MenuItem key={item.value} value={item.value}>{item.label}</MenuItem>)}
        </TextField>
        {convention === "custom" && <TextField required label="Custom Template" value={customTemplate} onChange={(event) => setCustomTemplate(event.target.value)} helperText="Use {assemblyNumber} and {name} once each. Use {ignore} for filename segments that should be disregarded; it may be repeated." />}
        <Paper variant="outlined" sx={{ p: 1.5 }}>
          <Stack spacing={0.75}>
            <Typography variant="subtitle2">Naming Preview</Typography>
            <Box sx={{ display: "grid", gridTemplateColumns: "minmax(7rem, auto) minmax(0, 1fr)", columnGap: 2, rowGap: 0.5 }}>
              <Typography color="text.secondary">Convention</Typography><Typography noWrap>{convention === "custom" ? customTemplate : selectedConvention.template}</Typography>
              <Typography color="text.secondary">Example File</Typography><Typography noWrap>{selectedConvention.example}</Typography>
              <Typography color="text.secondary">Assembly Match</Typography><Typography noWrap>{selectedConvention.assemblyNumber}</Typography>
              <Typography color="text.secondary">Document Name</Typography><Typography noWrap>{selectedConvention.documentName}</Typography>
            </Box>
          </Stack>
        </Paper>
        {source === "local" ? <>
          <Button variant="outlined" startIcon={<FolderUp size={18} />} onClick={() => inputRef.current?.click()}>
            {files.length ? `${files.length} files selected` : "Choose Folder"}
          </Button>
          <input
            ref={inputRef}
            hidden
            type="file"
            multiple
            accept="application/pdf,.pdf"
            {...({ webkitdirectory: "", directory: "" } as Record<string, string>)}
            onChange={(event) => { setFiles(Array.from(event.target.files ?? [])); setRows([]); setError(""); }}
          />
        </> : <>
          <TextField required label="Google Drive Folder URL" placeholder="https://drive.google.com/drive/folders/..." value={driveFolderUrl} onChange={(event) => setDriveFolderUrl(event.target.value)} />
          <FormControlLabel control={<Checkbox checked={includeSubfolders} onChange={(event) => setIncludeSubfolders(event.target.checked)} />} label="Include subfolders" />
        </>}
      </Stack> : <>
        <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap>
          <StatusBadge tone="neutral">{rows.length} selected</StatusBadge>
          <StatusBadge tone="success">{stage === "results" ? importedCount : readyCount} {stage === "results" ? "imported" : "ready"}</StatusBadge>
          {unmatchedCount > 0 && <StatusBadge tone="danger">{unmatchedCount} unmatched</StatusBadge>}
          {invalidCount > 0 && <StatusBadge tone="danger">{invalidCount} invalid</StatusBadge>}
          {duplicateCount > 0 && <StatusBadge tone="neutral">{duplicateCount} duplicate</StatusBadge>}
          {failedCount > 0 && <StatusBadge tone="danger">{failedCount} failed</StatusBadge>}
        </Stack>
        <DataTableShell>
          <TableContainer sx={{ maxHeight: "52dvh" }}>
            <Table stickyHeader size="small" aria-label="QC folder import preview">
              <TableHead><TableRow><TableCell>File</TableCell><TableCell>Assembly Match</TableCell><TableCell>Document Name</TableCell><TableCell>Matched Assembly</TableCell><TableCell>Status</TableCell></TableRow></TableHead>
              <TableBody>{rows.map((row, index) => <TableRow key={`${row.relativePath}-${index}`}>
                <TableCell><Typography noWrap title={row.relativePath}>{row.relativePath}</Typography></TableCell>
                <TableCell>{row.assemblyNumber ?? "—"}</TableCell>
                <TableCell><Typography noWrap title={row.documentName ?? undefined}>{row.documentName ?? "—"}</Typography></TableCell>
                <TableCell><Typography noWrap title={row.matchedAssembly ?? undefined}>{row.matchedAssembly ?? "—"}</Typography></TableCell>
                <TableCell><Box title={row.importReason ?? undefined}><StatusBadge tone={statusTone(row.importStatus)}>{row.importStatus}</StatusBadge></Box></TableCell>
              </TableRow>)}</TableBody>
            </Table>
          </TableContainer>
        </DataTableShell>
      </>}
    </DialogContent>
    <DialogActions>
      {stage === "select" ? <>
        <Button variant="outlined" onClick={resetAndClose} disabled={busy}>Cancel</Button>
        <Button onClick={() => void preview()} disabled={busy || (convention === "custom" && !customTemplate.trim()) || (source === "local" ? files.length === 0 : !driveFolderUrl.trim())}>{busy ? "Preparing Preview…" : source === "drive" ? "Scan Drive Folder" : "Preview Documents"}</Button>
      </> : stage === "review" ? <>
        <Button variant="outlined" onClick={() => setStage("select")} disabled={busy}>Back</Button>
        <Button onClick={() => void importReady()} disabled={busy || readyCount === 0}>{busy ? "Importing…" : `Import ${readyCount} Document${readyCount === 1 ? "" : "s"}`}</Button>
      </> : <Button onClick={resetAndClose}>Done</Button>}
    </DialogActions>
  </Dialog>;
}
