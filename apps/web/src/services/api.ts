import type { AcknowledgementAssignment, AcknowledgementDocumentDetail, AcknowledgementDocumentSummary, AcknowledgementDocumentType, AcknowledgementDocumentVersion, AcknowledgementSignRequest, AcknowledgementSignature, AcknowledgementSignatureV2, ActiveViewingSession, ArchivedInstructionSummary, AssemblyTimeDetail, AuthMeResponse, AuthSession, DocumentVersion, FolderImportConvention, FolderImportPlan, FolderImportResult, FullTimeLogResult, Instruction, JobSession, PageTimingReportRow, ProductionAssignedGroup, ProductionJob, ProductionPriority, Publication, PublishAllResult, QcDocumentLink, QcDocumentVersion, QcJob, ResolvedInstruction, Team, TechnicianLoginOption, TimeDashboardAnalytics, TimeDashboardRow, UserAccount } from "../types/domain";

export type QcFolderPreviewStatus = "Ready" | "Invalid Filename" | "Assembly Not Found" | "Duplicate" | "Invalid PDF";
export type QcFolderPreviewFile = { fileName: string; relativePath?: string; sizeBytes: number; checksum: string };
export type QcFolderPreviewItem = QcFolderPreviewFile & {
  assemblyNumber: string | null;
  documentName: string | null;
  instructionId: string | null;
  matchedAssembly: string | null;
  reviewType: QcDocumentLink["reviewType"];
  status: QcFolderPreviewStatus;
  reason: string | null;
};
export type QcFolderPreviewResult = {
  items: QcFolderPreviewItem[];
  summary: { selected: number; ready: number; unmatched: number; invalid: number; duplicates: number };
};
export type QcDriveFolderItem = QcFolderPreviewItem & { fileId: string; mimeType: string; modifiedTime: string | null };
export type QcDriveFolderPlan = {
  id: string;
  folderUrl: string;
  folderId: string;
  reviewType: QcDocumentLink["reviewType"];
  convention: FolderImportConvention;
  customTemplate?: string;
  template: string;
  includeSubfolders: boolean;
  expiresAt: string;
  items: QcDriveFolderItem[];
  summary: QcFolderPreviewResult["summary"];
};
export type QcDriveFolderResult = {
  planId: string;
  items: Array<QcDriveFolderItem & { outcome: "Imported" | "Skipped" | "Upload Failed"; message: string | null }>;
  summary: { selected: number; imported: number; skipped: number; failed: number };
};

const viteEnv = import.meta.env as { VITE_API_BASE_URL?: string } | undefined;
const configuredApiBaseUrl = viteEnv?.VITE_API_BASE_URL;
export const API_BASE_URL = configuredApiBaseUrl && !/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/api\/?$/i.test(configuredApiBaseUrl)
  ? configuredApiBaseUrl.replace(/\/$/, "")
  : "/api";
export const API_ORIGIN = /^https?:\/\//.test(API_BASE_URL) ? API_BASE_URL.replace(/\/api\/?$/, "") : "";
let csrfToken: string | null = null;

function captureCsrfToken(response: Response, payload?: unknown) {
  const headerToken = response.headers.get("x-csrf-token");
  const bodyToken = payload && typeof payload === "object" && "data" in payload
    && (payload as { data?: unknown }).data && typeof (payload as { data: unknown }).data === "object"
    && "csrfToken" in ((payload as { data: Record<string, unknown> }).data)
    ? (payload as { data: { csrfToken?: unknown } }).data.csrfToken
    : undefined;
  const nextToken = headerToken ?? (typeof bodyToken === "string" ? bodyToken : null);
  if (nextToken) csrfToken = nextToken;
}

async function refreshCsrfToken() {
  const response = await fetch(`${API_BASE_URL}/auth/session`, { credentials: "include", cache: "no-store" });
  const payload = await response.clone().json().catch(() => undefined) as unknown;
  captureCsrfToken(response, payload);
  if (!response.ok || !csrfToken) throw new Error("Unable to initialize request verification. Refresh the page and try again.");
}

function isUnsafeMethod(method: string | undefined) {
  return !["GET", "HEAD", "OPTIONS"].includes((method ?? "GET").toUpperCase());
}

async function csrfFetch(url: string, init: RequestInit = {}) {
  const unsafe = isUnsafeMethod(init.method);
  if (unsafe && !csrfToken) await refreshCsrfToken();
  const headers = new Headers(init.headers);
  if (unsafe && csrfToken) headers.set("X-CSRF-Token", csrfToken);
  const response = await fetch(url, { ...init, headers });
  captureCsrfToken(response);
  return response;
}

function absoluteUrl(url: string | null | undefined) {
  if (!url) return null;
  if (/^https?:\/\//.test(url)) return url;
  return `${API_ORIGIN}${url.startsWith("/") ? url : `/${url}`}`;
}

function normalizeInstruction(instruction: Instruction): Instruction {
  return {
    ...instruction,
    assemblyNumber: instruction.assemblyNumber ?? instruction.partNumber,
    publishedPdfUrl: absoluteUrl(instruction.publishedPdfUrl),
    sourceDocumentUrl: absoluteUrl(instruction.sourceDocumentUrl)
  };
}

export function normalizeUserAccount(user: UserAccount): UserAccount {
  return { ...user, teams: Array.isArray(user.teams) ? user.teams : [] };
}

export function normalizeProductionJob(job: ProductionJob): ProductionJob {
  return { ...job, teams: Array.isArray(job.teams) ? job.teams : [] };
}

function normalizeTeamContext(context: { teams?: Team[]; userTeams?: Team[] }) {
  return {
    teams: Array.isArray(context.teams) ? context.teams : [],
    userTeams: Array.isArray(context.userTeams) ? context.userTeams : []
  };
}

function normalizeQcDocument(document: QcDocumentLink): QcDocumentLink {
  return {
    ...document,
    documentUrl: absoluteUrl(document.documentUrl),
    sourceDocumentUrl: absoluteUrl(document.sourceDocumentUrl)
  };
}

function normalizeQcDocumentVersion(version: QcDocumentVersion): QcDocumentVersion {
  return {
    ...version,
    artifactUrl: absoluteUrl(version.artifactUrl) ?? undefined,
    downloadUrl: absoluteUrl(version.downloadUrl) ?? undefined,
    sourceDocumentUrl: absoluteUrl(version.sourceDocumentUrl)
  };
}

function normalizeQcJob(job: QcJob): QcJob {
  return {
    ...job,
    qcDocument: job.qcDocument ? normalizeQcDocument(job.qcDocument) : null
  };
}

function normalizePublication(publication: Publication): Publication {
  return { ...publication, snapshotUrl: absoluteUrl(publication.snapshotUrl)! };
}

function normalizeAcknowledgementDocument(document: AcknowledgementDocumentSummary): AcknowledgementDocumentSummary {
  const assignedCount = document.assignedCount ?? document.applicableTechnicianCount ?? 0;
  const signedCount = document.signedCount ?? 0;
  const name = document.name ?? document.title;
  return {
    ...document,
    name,
    title: name,
    applicableTechnicianCount: assignedCount,
    assignedCount,
    viewedCount: document.viewedCount ?? 0,
    signedCount,
    unsignedCount: document.unsignedCount ?? Math.max(0, assignedCount - signedCount),
    completionPercent: document.completionPercent ?? (assignedCount ? Math.round((signedCount / assignedCount) * 100) : 0),
    originalPdfUrl: absoluteUrl(document.originalPdfUrl) ?? undefined
  };
}

function normalizeAcknowledgementAssignment(assignment: AcknowledgementAssignment): AcknowledgementAssignment {
  return {
    ...assignment,
    originalPdfUrl: absoluteUrl(assignment.originalPdfUrl) ?? undefined,
    signedPdfUrl: absoluteUrl(assignment.signedPdfUrl) ?? null,
    signedPdfDownloadUrl: absoluteUrl(assignment.signedPdfDownloadUrl) ?? null
  };
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await csrfFetch(`${API_BASE_URL}${path}`, {
    ...init,
    credentials: "include",
    headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) }
  });
  const text = await response.text();
  let payload: { data?: T; error?: string; details?: { fieldErrors?: Record<string, unknown> } } = {};
  try {
    payload = text ? JSON.parse(text) : {};
  } catch {
    payload = { error: text };
  }
  captureCsrfToken(response, payload);
  if (!response.ok) {
    const detailMessages = payload.details?.fieldErrors
      ? Object.entries(payload.details.fieldErrors)
          .flatMap(([field, values]) => (Array.isArray(values) ? values.map((value) => `${field}: ${value}`) : []))
      : [];
    throw new Error(detailMessages.length > 0 ? detailMessages.join(" ") : payload.error ?? `Request failed with HTTP ${response.status}`);
  }
  return payload.data as T;
}

export interface InstructionFormInput {
  name: string;
  assemblyNumber: string;
  jobType: string;
  googleDocUrl: string;
}

export const api = {
  async health() {
    const response = await fetch(`${API_BASE_URL}/health`, { credentials: "include" });
    if (!response.ok) throw new Error(`Request failed with HTTP ${response.status}`);
    return response.json() as Promise<HealthResponse>;
  },
  async googleAuthStatus() {
    return request<GoogleAuthStatus>("/auth/google/status");
  },
  async session() {
    return request<AuthSession>("/auth/session");
  },
  async me() {
    const me = await request<AuthMeResponse>("/auth/me");
    return me.authenticated ? me : null;
  },
  async logout() {
    const result = await request<{ authenticated: false; authMethod: "cloudflare_access"; verifiedIdentityEmail: string; accountSelectionRequired: boolean; availableAccounts: UserAccount[]; csrfToken: string } | undefined>("/auth/logout", { method: "POST" });
    csrfToken = null;
    return result;
  },
  async selectAccount(userId: string) {
    return request<{ user: UserAccount; returnTo: string; csrfToken: string }>("/auth/select-account", { method: "POST", body: JSON.stringify({ userId }) });
  },
  async googleAuthUrl() {
    return request<{ url: string }>("/auth/google/url");
  },
  async disconnectGoogle() {
    return request<GoogleAuthStatus>("/auth/google/disconnect", { method: "POST" });
  },
  async resolveTechnician(input: { assemblyNumber: string }) {
    const params = new URLSearchParams();
    params.set("assemblyNumber", input.assemblyNumber);
    const resolved = await request<ResolvedInstruction>(`/technician/resolve?${params}`);
    return { ...resolved, instruction: normalizeInstruction(resolved.instruction), publication: resolved.publication ? normalizePublication(resolved.publication) : null };
  },
  async resolveAssemblyRoute(assemblyNumber: string) {
    const resolved = await request<ResolvedInstruction>(`/technician/instructions/${encodeURIComponent(assemblyNumber)}`);
    return { ...resolved, instruction: normalizeInstruction(resolved.instruction), publication: resolved.publication ? normalizePublication(resolved.publication) : null };
  },
  async currentDocumentVersion(assemblyNumber: string) {
    return request<DocumentVersion | null>(`/technician/instructions/${encodeURIComponent(assemblyNumber)}/current-version`);
  },
  async listInstructions() {
    return (await request<Instruction[]>("/instructions")).map(normalizeInstruction);
  },
  async listArchivedInstructions() {
    return (await request<ArchivedInstructionSummary[]>("/instructions/archived")).map((instruction) => normalizeInstruction(instruction) as ArchivedInstructionSummary);
  },
  async createInstruction(input: InstructionFormInput) {
    return normalizeInstruction(await request<Instruction>("/instructions", { method: "POST", body: JSON.stringify(input) }));
  },
  async uploadPdfInstruction(input: { name: string; assemblyNumber: string; jobType: string; revision: string; file: File }) {
    const params = new URLSearchParams({
      name: input.name,
      assemblyNumber: input.assemblyNumber,
      jobType: input.jobType,
      revision: input.revision || "A",
      originalFilename: input.file.name
    });
    const response = await csrfFetch(`${API_BASE_URL}/instructions/upload-pdf?${params}`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/pdf" },
      body: await input.file.arrayBuffer()
    });
    const payload = await response.json() as { data?: { instruction: Instruction; publication: Publication }; error?: string };
    if (!response.ok) throw new Error(payload.error ?? `Request failed with HTTP ${response.status}`);
    return { instruction: normalizeInstruction(payload.data!.instruction), publication: normalizePublication(payload.data!.publication) };
  },
  async updateSource(instructionId: string, googleDocUrl: string) {
    return normalizeInstruction(await request<Instruction>(`/instructions/${instructionId}/source`, { method: "POST", body: JSON.stringify({ googleDocUrl }) }));
  },
  async updateInstructionRevision(instructionId: string, revision: string) {
    return normalizeInstruction(await request<Instruction>(`/instructions/${instructionId}/revision`, { method: "PATCH", body: JSON.stringify({ revision }) }));
  },
  async setInstructionRequiresIpqc(instructionId: string, requiresIpqc: boolean) {
    return normalizeInstruction(await request<Instruction>(`/instructions/${instructionId}/ipqc`, { method: "PATCH", body: JSON.stringify({ requiresIpqc }) }));
  },
  async instructionVersions(instructionId: string) {
    return request<DocumentVersion[]>(`/instructions/${instructionId}/versions`);
  },
  async archiveInstruction(instructionId: string) {
    await request<void>(`/instructions/${instructionId}`, { method: "DELETE" });
  },
  async restoreArchivedInstruction(instructionId: string) {
    return normalizeInstruction(await request<Instruction>(`/instructions/archived/${instructionId}/restore`, { method: "POST" }));
  },
  async permanentlyDeleteArchivedInstruction(instructionId: string) {
    await request<void>(`/instructions/archived/${instructionId}/permanent`, { method: "DELETE" });
  },
  async publishInstruction(instructionId: string, revision: string, notes?: string) {
    const result = await request<{ instruction: Instruction; publication: Publication }>(`/instructions/${instructionId}/publish`, {
      method: "POST",
      body: JSON.stringify({ publishedBy: "engineer", revision, notes })
    });
    return { instruction: normalizeInstruction(result.instruction), publication: normalizePublication(result.publication) };
  },
  async publishAll() {
    return request<PublishAllResult>("/instructions/publish-all", { method: "POST" });
  },
  async scanGoogleFolderImport(input: { folderUrl: string; convention: FolderImportConvention; customTemplate?: string; includeSubfolders: boolean; jobType: string }) {
    return request<FolderImportPlan>("/import/google-folder/scan", { method: "POST", body: JSON.stringify(input) });
  },
  async confirmGoogleFolderImport(planId: string) {
    return request<FolderImportResult>(`/import/google-folder/${encodeURIComponent(planId)}/confirm`, { method: "POST", body: "{}" });
  },
  async getTimeReport(instructionId: string) {
    return request<PageTimingReportRow[]>(`/instructions/${instructionId}/time-report`);
  },
  async listUsers() {
    return (await request<UserAccount[]>("/users")).map(normalizeUserAccount);
  },
  async listTeams() {
    return request<Team[]>("/users/teams");
  },
  async createTeam(name: string) {
    return request<Team>("/users/teams", { method: "POST", body: JSON.stringify({ name }) });
  },
  async updateTeam(teamId: string, input: { name: string }) {
    return request<Team>(`/users/teams/${teamId}`, { method: "PATCH", body: JSON.stringify(input) });
  },
  async deleteTeam(teamId: string) {
    return request<void>(`/users/teams/${teamId}`, { method: "DELETE" });
  },
  async setUserTeams(userId: string, teamIds: string[]) {
    return request<UserAccount>(`/users/${userId}/teams`, { method: "PUT", body: JSON.stringify({ teamIds }) });
  },
  async createTechnician(input: { displayName: string; email: string; disambiguationLabel?: string; role?: "technician" | "core_technician" | "qc" }) {
    return request<UserAccount>("/users/technicians", { method: "POST", body: JSON.stringify(input) });
  },
  async addEngineer(input: { displayName: string; email: string }) {
    return request<UserAccount>("/users/engineers", { method: "POST", body: JSON.stringify(input) });
  },
  async addProductionManager(input: { displayName: string; email: string }) {
    return request<UserAccount>("/users/production-managers", { method: "POST", body: JSON.stringify(input) });
  },
  async updateUser(userId: string, input: Partial<Pick<UserAccount, "displayName" | "email" | "active" | "role">> & { disambiguationLabel?: string | null }) {
    return request<UserAccount>(`/users/${userId}`, { method: "PATCH", body: JSON.stringify(input) });
  },
  async deleteUser(userId: string) {
    await request<void>(`/users/${userId}`, { method: "DELETE" });
  },
  async activeJob() {
    return request<JobSession | null>("/technician/jobs/active");
  },
  async technicianJobs() {
    return request<JobSession[]>("/technician/jobs");
  },
  async resumableJob(input: { instructionId: string; assemblyNumber: string }) {
    const params = new URLSearchParams(input);
    return request<JobSession | null>(`/technician/jobs/resumable?${params}`);
  },
  async startJob(input: { instructionId: string; assemblyNumber: string; publicationId: string; productionJobId?: string; startNew?: boolean }) {
    return request<{ job: JobSession; resumed: boolean }>("/technician/jobs/start", { method: "POST", body: JSON.stringify(input) });
  },
  async resumeJob(jobId: string) {
    return request<JobSession>(`/technician/jobs/${jobId}/resume`, { method: "POST" });
  },
  async recordJobTiming(jobId: string, input: {
    instructionId: string;
    publicationId: string;
    pageNumber: number;
    clientTimingSessionId: string;
    sequence: number;
    cumulativeActiveSeconds: number;
    viewedAt: string;
  }) {
    await request<void>(`/technician/jobs/${jobId}/timing`, { method: "POST", body: JSON.stringify(input) });
  },
  recordJobTimingKeepalive(jobId: string, input: {
    instructionId: string;
    publicationId: string;
    pageNumber: number;
    clientTimingSessionId: string;
    sequence: number;
    cumulativeActiveSeconds: number;
    viewedAt: string;
  }) {
    return csrfFetch(`${API_BASE_URL}/technician/jobs/${jobId}/timing`, {
      method: "POST",
      credentials: "include",
      keepalive: true,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input)
    });
  },
  async completeJob(jobId: string) {
    return request<JobSession>(`/technician/jobs/${jobId}/complete`, { method: "POST" });
  },
  async pauseJob(jobId: string) {
    return request<JobSession>(`/technician/jobs/${jobId}/pause`, { method: "POST" });
  },
  pauseJobBeacon(jobId: string) {
    const url = `${API_BASE_URL}/technician/jobs/${jobId}/pause`;
    const requestBody = JSON.stringify(csrfToken ? { _csrf: csrfToken } : {});
    const body = new Blob([requestBody], { type: "application/json" });
    if (csrfToken && navigator.sendBeacon?.(url, body)) return true;
    void csrfFetch(url, { method: "POST", credentials: "include", keepalive: true, headers: { "Content-Type": "application/json" }, body: requestBody }).catch(() => undefined);
    return false;
  },
  async heartbeatJob(jobId: string) {
    return request<JobSession>(`/technician/jobs/${jobId}/heartbeat`, { method: "POST" });
  },
  async abandonJob(jobId: string, reason?: string) {
    return request<JobSession>(`/technician/jobs/${jobId}/abandon`, { method: "POST", body: JSON.stringify({ reason }) });
  },
  async timeDashboard(params: URLSearchParams) {
    return request<TimeDashboardRow[]>(`/time/dashboard?${params}`);
  },
  async timeAnalytics(params: URLSearchParams) {
    return request<TimeDashboardAnalytics>(`/time/analytics?${params}`);
  },
  async activeViewingSessions() {
    return request<ActiveViewingSession[]>("/time/active-sessions");
  },
  async assemblyTimeDetail(instructionId: string, params: URLSearchParams) {
    return request<AssemblyTimeDetail>(`/time/assemblies/${instructionId}?${params}`);
  },
  async fullTimeLog(params: URLSearchParams) {
    return request<FullTimeLogResult>(`/time/log?${params}`);
  },
  async productionJobs(scope?: "all" | "available" | "my" | "awaiting_qc" | "history", team?: "my" | "all" | "unassigned" | string) {
    const params = new URLSearchParams();
    if (scope) params.set("scope", scope);
    if (team) params.set("team", team);
    return (await request<ProductionJob[]>(`/production/jobs${params.size ? `?${params}` : ""}`)).map(normalizeProductionJob);
  },
  async productionTeams() {
    return normalizeTeamContext(await request<{ teams: Team[]; userTeams: Team[] }>("/production/teams"));
  },
  async productionInstructions() {
    return (await request<Instruction[]>("/production/instructions")).map(normalizeInstruction);
  },
  async productionJobContext(jobId: string) {
    return request<{ job: ProductionJob; instruction: Instruction; publication: Publication }>(`/production/jobs/${encodeURIComponent(jobId)}/context`);
  },
  async createProductionJob(input: { instructionId: string; workOrderNumber: string; assignedGroup: ProductionAssignedGroup; priority: ProductionPriority; assignedTechnicianId?: string | null; requiredTeamIds?: string[]; dueDate?: string | null; notes?: string | null }) {
    return request<ProductionJob>("/production/jobs", { method: "POST", body: JSON.stringify(input) });
  },
  async assignProductionJob(jobId: string, input: { technicianId?: string | null; workOrderNumber?: string; assignedGroup: ProductionAssignedGroup; priority?: ProductionPriority; requiredTeamIds?: string[]; dueDate?: string | null; notes?: string | null }) {
    return request<ProductionJob>(`/production/jobs/${jobId}/assign`, { method: "PATCH", body: JSON.stringify(input) });
  },
  async deleteProductionJob(jobId: string) {
    return request<void>(`/production/jobs/${jobId}`, { method: "DELETE" });
  },
  async startProductionJob(jobId: string) {
    return request<ProductionJob>(`/production/jobs/${jobId}/start`, { method: "POST" });
  },
  async resumeProductionJob(jobId: string) {
    return request<ProductionJob>(`/production/jobs/${jobId}/resume`, { method: "POST" });
  },
  async pauseProductionJob(jobId: string) {
    return request<ProductionJob>(`/production/jobs/${jobId}/pause`, { method: "POST" });
  },
  async submitProductionJobToQc(jobId: string, reviewType: "QC" | "IPQC" = "QC") {
    return request<ProductionJob>(`/production/jobs/${jobId}/submit-qc`, { method: "POST", body: JSON.stringify({ reviewType }) });
  },
  async reviewQcJob(jobId: string, input: { result: "pass" | "fail"; notes?: string }) {
    return request<ProductionJob>(`/qc/jobs/${jobId}/review`, { method: "POST", body: JSON.stringify(input) });
  },
  async qcJobs() {
    return (await request<QcJob[]>("/qc/jobs")).map(normalizeQcJob);
  },
  async qcDocuments(options: { includeArchived?: boolean } = {}) {
    const params = new URLSearchParams();
    if (options.includeArchived) params.set("includeArchived", "true");
    return (await request<QcDocumentLink[]>(`/qc/documents${params.size ? `?${params}` : ""}`)).map(normalizeQcDocument);
  },
  async previewQcDocumentFolder(input: { reviewType: QcDocumentLink["reviewType"]; convention: FolderImportConvention; customTemplate?: string; files: QcFolderPreviewFile[] }) {
    return request<QcFolderPreviewResult>("/qc/documents/bulk-preview", { method: "POST", body: JSON.stringify(input) });
  },
  async scanQcDriveFolder(input: { folderUrl: string; reviewType: QcDocumentLink["reviewType"]; convention: FolderImportConvention; customTemplate?: string; includeSubfolders: boolean }) {
    return request<QcDriveFolderPlan>("/qc/documents/drive-folder/scan", { method: "POST", body: JSON.stringify(input) });
  },
  async confirmQcDriveFolder(planId: string) {
    return request<QcDriveFolderResult>(`/qc/documents/drive-folder/${encodeURIComponent(planId)}/confirm`, { method: "POST" });
  },
  async uploadQcDocumentFromFolder(input: { reviewType: QcDocumentLink["reviewType"]; convention: FolderImportConvention; customTemplate?: string; revision?: string; file: File }) {
    const params = new URLSearchParams({
      reviewType: input.reviewType,
      convention: input.convention,
      revision: input.revision ?? "A",
      originalFilename: input.file.name
    });
    if (input.customTemplate) params.set("customTemplate", input.customTemplate);
    const response = await csrfFetch(`${API_BASE_URL}/qc/documents/bulk-upload-pdf?${params}`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/pdf" },
      body: await input.file.arrayBuffer()
    });
    const payload = await response.json() as { data?: { document: QcDocumentLink; version: QcDocumentVersion }; error?: string; code?: string };
    if (!response.ok) throw new Error(payload.error ?? `Request failed with HTTP ${response.status}`);
    return { document: normalizeQcDocument(payload.data!.document), version: normalizeQcDocumentVersion(payload.data!.version) };
  },
  async createQcDocument(input: { title: string; instructionId: string; reviewType: QcDocumentLink["reviewType"]; googleDocUrl: string; revision: string; notes?: string }) {
    const result = await request<{ document: QcDocumentLink; version: QcDocumentVersion }>("/qc/documents", { method: "POST", body: JSON.stringify(input) });
    return { document: normalizeQcDocument(result.document), version: normalizeQcDocumentVersion(result.version) };
  },
  async uploadQcDocumentPdf(input: { title: string; instructionId: string; reviewType: QcDocumentLink["reviewType"]; revision: string; file: File }) {
    const params = new URLSearchParams({
      title: input.title,
      instructionId: input.instructionId,
      reviewType: input.reviewType,
      revision: input.revision,
      originalFilename: input.file.name
    });
    const response = await csrfFetch(`${API_BASE_URL}/qc/documents/upload-pdf?${params}`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/pdf" },
      body: await input.file.arrayBuffer()
    });
    const payload = await response.json() as { data?: { document: QcDocumentLink; version: QcDocumentVersion }; error?: string };
    if (!response.ok) throw new Error(payload.error ?? `Request failed with HTTP ${response.status}`);
    return { document: normalizeQcDocument(payload.data!.document), version: normalizeQcDocumentVersion(payload.data!.version) };
  },
  async publishQcDocument(documentId: string, input: { revision: string; notes?: string }) {
    const result = await request<{ document: QcDocumentLink; version: QcDocumentVersion }>(`/qc/documents/${documentId}/publish`, { method: "POST", body: JSON.stringify(input) });
    return { document: normalizeQcDocument(result.document), version: normalizeQcDocumentVersion(result.version) };
  },
  async uploadQcDocumentRevision(documentId: string, input: { revision: string; file: File }) {
    const params = new URLSearchParams({ revision: input.revision, originalFilename: input.file.name });
    const response = await csrfFetch(`${API_BASE_URL}/qc/documents/${documentId}/upload-pdf?${params}`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/pdf" },
      body: await input.file.arrayBuffer()
    });
    const payload = await response.json() as { data?: { document: QcDocumentLink; version: QcDocumentVersion }; error?: string };
    if (!response.ok) throw new Error(payload.error ?? `Request failed with HTTP ${response.status}`);
    return { document: normalizeQcDocument(payload.data!.document), version: normalizeQcDocumentVersion(payload.data!.version) };
  },
  async qcDocumentVersions(documentId: string) {
    return (await request<QcDocumentVersion[]>(`/qc/documents/${documentId}/versions`)).map(normalizeQcDocumentVersion);
  },
  async archiveQcDocument(documentId: string) {
    return request<void>(`/qc/documents/${documentId}`, { method: "DELETE" });
  },
  async restoreQcDocument(documentId: string) {
    return normalizeQcDocument(await request<QcDocumentLink>(`/qc/documents/archived/${documentId}/restore`, { method: "POST" }));
  },
  async permanentlyDeleteQcDocument(documentId: string) {
    return request<void>(`/qc/documents/archived/${documentId}/permanent`, { method: "DELETE" });
  },
  async claimQcReview(jobId: string) {
    return request<ProductionJob>(`/qc/jobs/${jobId}/claim`, { method: "POST" });
  },
  async reviewNextQcJob(orderedJobIds: string[]) {
    return request<ProductionJob>("/qc/jobs/review-next", { method: "POST", body: JSON.stringify({ orderedJobIds }) });
  },
  async pauseQcReview(jobId: string) {
    return request<ProductionJob>(`/qc/jobs/${jobId}/pause`, { method: "POST" });
  },
  async resumeQcReview(jobId: string) {
    return request<ProductionJob>(`/qc/jobs/${jobId}/resume`, { method: "POST" });
  },
  async stopQcReview(jobId: string) {
    return request<ProductionJob>(`/qc/jobs/${jobId}/stop`, { method: "POST" });
  },
  timeLogCsvUrl(params: URLSearchParams) {
    return `${API_BASE_URL}/time/log.csv?${params}`;
  },
  async acknowledgementTypes() {
    return request<AcknowledgementDocumentType[]>("/acknowledgement-documents/types");
  },
  async createAcknowledgementType(input: { name: string; description?: string }) {
    return request<AcknowledgementDocumentType>("/acknowledgement-documents/types", { method: "POST", body: JSON.stringify(input) });
  },
  async acknowledgementDocuments() {
    return (await request<AcknowledgementDocumentSummary[]>("/acknowledgement-documents")).map(normalizeAcknowledgementDocument);
  },
  async archivedAcknowledgementDocuments() {
    return (await request<AcknowledgementDocumentSummary[]>("/acknowledgement-documents/archived")).map(normalizeAcknowledgementDocument);
  },
  async acknowledgementDocument(documentId: string) {
    const detail = await request<AcknowledgementDocumentDetail>(`/acknowledgement-documents/${documentId}`);
    return { ...normalizeAcknowledgementDocument(detail), assignments: detail.assignments.map(normalizeAcknowledgementAssignment) } as AcknowledgementDocumentDetail;
  },
  async archiveAcknowledgementDocument(documentId: string) {
    return request<void>(`/acknowledgement-documents/${documentId}`, { method: "DELETE" });
  },
  async restoreAcknowledgementDocument(documentId: string) {
    return normalizeAcknowledgementDocument(await request<AcknowledgementDocumentSummary>(`/acknowledgement-documents/archived/${documentId}/restore`, { method: "POST" }));
  },
  async permanentlyDeleteAcknowledgementDocument(documentId: string) {
    return request<void>(`/acknowledgement-documents/archived/${documentId}/permanent`, { method: "DELETE" });
  },
  async acknowledgementTechnicians() {
    return request<TechnicianLoginOption[]>("/acknowledgement-documents/technicians");
  },
  async createAcknowledgementDocument(input: { typeId: string; title: string; description?: string; googleDocUrl?: string }) {
    return normalizeAcknowledgementDocument(await request<AcknowledgementDocumentSummary>("/acknowledgement-documents", { method: "POST", body: JSON.stringify(input) }));
  },
  async uploadAcknowledgementPdf(input: { name: string; description?: string; assignmentMode: "all" | "selected"; technicianIds?: string[]; technicianUserIds?: string[]; file: File }) {
    const technicianIds = input.technicianIds ?? input.technicianUserIds ?? [];
    const params = new URLSearchParams({
      name: input.name,
      description: input.description ?? "",
      originalFilename: input.file.name,
      assignmentMode: input.assignmentMode,
      technicianIds: technicianIds.join(",")
    });
    const response = await csrfFetch(`${API_BASE_URL}/acknowledgement-documents/upload-pdf?${params}`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/pdf" },
      body: await input.file.arrayBuffer()
    });
    const payload = await response.json() as { data?: AcknowledgementDocumentSummary; error?: string };
    if (!response.ok) throw new Error(payload.error ?? `Request failed with HTTP ${response.status}`);
    return normalizeAcknowledgementDocument(payload.data!);
  },
  async publishAcknowledgementDocument(documentId: string, input: { versionNumber: string; signatureStatement: string; notes?: string }) {
    return request<{ document: AcknowledgementDocumentSummary; version: AcknowledgementDocumentVersion }>(`/acknowledgement-documents/${documentId}/publish`, { method: "POST", body: JSON.stringify(input) });
  },
  async acknowledgementVersions(documentId: string) {
    return request<AcknowledgementDocumentVersion[]>(`/acknowledgement-documents/${documentId}/versions`);
  },
  async technicianUnsignedAcknowledgements() {
    return request<AcknowledgementDocumentVersion[]>("/acknowledgement-documents/technician/unsigned");
  },
  async technicianSignedAcknowledgements() {
    return request<AcknowledgementSignature[]>("/acknowledgement-documents/technician/signed");
  },
  async technicianAcknowledgements() {
    return (await request<AcknowledgementAssignment[]>("/acknowledgement-documents/technician")).map(normalizeAcknowledgementAssignment);
  },
  async markAcknowledgementViewed(_documentId: string, assignmentId: string) {
    return request<AcknowledgementAssignment>(`/acknowledgement-documents/technician/assignments/${assignmentId}/viewed`, { method: "POST" });
  },
  async confirmAcknowledgementRead(_documentId: string, assignmentId: string) {
    return request<AcknowledgementAssignment>(`/acknowledgement-documents/technician/assignments/${assignmentId}/acknowledged`, { method: "POST" });
  },
  async signAcknowledgement(_documentId: string, assignmentId: string, input: AcknowledgementSignRequest) {
    return request<AcknowledgementSignatureV2>(`/acknowledgement-documents/technician/assignments/${assignmentId}/sign`, { method: "POST", body: JSON.stringify(input) });
  },
  async acknowledgementSignatureStatus(documentId: string, versionId: string) {
    return request<{ signed: AcknowledgementSignature[]; unsigned: TechnicianLoginOption[] }>(`/acknowledgement-documents/${documentId}/versions/${versionId}/signatures`);
  },
  signedAcknowledgementZipUrl(documentId: string, versionId: string) {
    return `${API_BASE_URL}/acknowledgement-documents/${documentId}/versions/${versionId}/signatures.zip`;
  }
};

export interface GoogleAuthStatus {
  configured: boolean;
  connected: boolean;
  connectedEmail: string | null;
  connectedAt: string | null;
  configurationError: string | null;
}

export interface HealthResponse {
  status: "ok" | "degraded";
  checks?: {
    database: boolean;
    fileStorage: boolean;
  };
  googleConfigured: boolean;
  timeDataRetentionDays: number;
  timestamp?: string;
  provider?: "google";
  configurationError?: string | null;
  googleAuth?: GoogleAuthStatus;
  technicianInactivityMinutes?: number;
  cloudflareAccessEnabled?: boolean;
  cloudflareAccess?: { teamDomain: string; audience: string } | null;
}
