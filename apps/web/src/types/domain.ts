export type Role = "technician" | "core_technician" | "qc" | "production_manager" | "engineer" | "administrator";
export type AccountType = "technician_pin" | "google_oauth";
export type SourceProvider = "google" | "pdf";

export interface Team {
  id: string;
  name: string;
  normalizedName: string;
  jobType: string;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface Instruction {
  id: string;
  partNumber: string;
  assemblyNumber: string;
  title: string;
  jobType: string;
  workOrderPattern: string;
  description: string | null;
  sourceProvider: SourceProvider;
  sourceDocumentId: string | null;
  sourceDocumentUrl: string | null;
  formalRevision: string;
  currentPublicationId: string | null;
  lastPublishedAt: string | null;
  publishedPdfUrl: string | null;
  requiresIpqc: boolean;
  status: "never_published" | "published" | "archived";
  createdAt: string;
  updatedAt: string;
  archivedAt: string | null;
  archivedByUserId?: string | null;
  archivedBy?: string | null;
}

export type FolderImportConvention = "number-dash-name" | "number-underscore-name" | "name-dash-number" | "custom";
export type FolderImportItem = {
  fileId: string;
  fileName: string;
  mimeType: string;
  modifiedTime: string | null;
  assemblyNumber: string | null;
  assemblyName: string | null;
  existingInstructionId: string | null;
  existingSourceDocumentId: string | null;
  existingMwi: boolean;
  plannedAction: "create" | "publish_new_version" | "skip";
  status: "ready" | "existing" | "skip" | "warning" | "error";
  reason: string | null;
};
export type FolderImportPlan = {
  id: string;
  folderId: string;
  folderUrl: string;
  template: string;
  convention: FolderImportConvention;
  includeSubfolders: boolean;
  jobType: string;
  createdAt: string;
  expiresAt: string;
  summary: { documentsFound: number; readyToImport: number; existingMwis: number; skipped: number; errors: number; createCount: number; updateCount: number };
  items: FolderImportItem[];
};
export type FolderImportResult = {
  planId: string;
  summary: { created: number; updated: number; skipped: number; failed: number; processed: number; total: number };
  items: Array<FolderImportItem & { outcome: "created" | "updated" | "skipped" | "failed"; revision: string | null; message: string }>;
};

export interface ArchivedInstructionSummary extends Instruction {
  archivedByUserId: string | null;
  archivedBy: string | null;
  latestPublishedVersion: string | null;
  latestPublishedAt: string | null;
  versionCount: number;
  hasHistoricalRecords: boolean;
}

export interface Publication {
  id: string;
  instructionId: string;
  formalRevision: string;
  snapshotPath: string;
  snapshotFilename: string;
  snapshotUrl: string;
  publishNotes: string | null;
  publishedBy: string;
  publishedAt: string;
  sourceDocumentId: string;
  isCurrent: boolean;
}

export interface DocumentVersion {
  id: string;
  documentId: string;
  instructionId: string;
  publicationId: string | null;
  assemblyNumberSnapshot: string;
  titleSnapshot: string;
  versionNumber: string;
  sourceType: "google_doc" | "uploaded_pdf";
  artifactPath: string;
  artifactChecksum: string | null;
  publishedAt: string;
  publishedBySnapshot: string;
  status: string;
  acknowledgementRequired: boolean;
  acknowledgementStatement: string | null;
  artifactUrl?: string;
  downloadUrl?: string;
}

export interface TechnicianAcknowledgement {
  id: string;
  technicianUserId: string;
  technicianDisplayNameSnapshot: string;
  documentId: string;
  documentVersionId: string;
  assemblyNumberSnapshot: string;
  acknowledgedAt: string;
  acknowledgementStatement: string;
  confirmation: string | null;
}

export interface AcknowledgementDocumentType {
  id: string;
  name: string;
  description: string | null;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AcknowledgementDocumentSummary {
  id: string;
  name?: string;
  typeId?: string;
  typeName?: string;
  title: string;
  description: string | null;
  sourceProvider?: SourceProvider;
  sourceDocumentId?: string | null;
  sourceDocumentUrl?: string | null;
  currentVersionId?: string | null;
  currentVersionNumber?: string | null;
  lastPublishedAt?: string | null;
  originalArtifactId?: string;
  uploadedByUserId?: string | null;
  uploadedBySnapshot?: string;
  uploadDate?: string;
  originalPdfUrl?: string;
  archivedAt: string | null;
  createdAt: string;
  updatedAt?: string;
  assignedCount?: number;
  applicableTechnicianCount: number;
  viewedCount: number;
  signedCount: number;
  unsignedCount: number;
  completionPercent: number;
  overallStatus?: string;
}

export interface AcknowledgementAssignment {
  id: string;
  documentId: string;
  name: string;
  description: string | null;
  technicianUserId?: string;
  technicianNameSnapshot?: string;
  technicianEmail?: string | null;
  assignedAt: string;
  firstViewedAt: string | null;
  signedAt: string | null;
  status: "not_viewed" | "viewed" | "signed";
  originalPdfUrl?: string;
  signedPdfUrl?: string | null;
  signedPdfDownloadUrl?: string | null;
}

export interface AcknowledgementDocumentDetail extends AcknowledgementDocumentSummary {
  assignments: AcknowledgementAssignment[];
}

export interface AcknowledgementSignatureV2 {
  id: string;
  assignmentId: string;
  typedName: string;
  pageNumber: number;
  pageIndex?: number | null;
  x: number;
  y: number;
  width: number;
  height: number;
  xRatio?: number | null;
  yRatio?: number | null;
  widthRatio?: number | null;
  heightRatio?: number | null;
  fontSize: number;
  signedArtifactId: string;
  originalChecksum: string;
  signedChecksum: string;
  createdAt: string;
}

export interface AcknowledgementSignRequest {
  typedName: string;
  pageIndex: number;
  xRatio: number;
  yRatio: number;
  widthRatio: number;
  heightRatio: number;
  fontSize: number;
}

export interface AcknowledgementDocumentVersion {
  id: string;
  acknowledgementDocumentId: string;
  title: string;
  typeId: string;
  typeName: string;
  versionNumber: string;
  sourceType: "google_doc" | "uploaded_pdf";
  artifactPath: string;
  artifactChecksum: string | null;
  publishedAt: string;
  publishedByUserId: string | null;
  publishedBySnapshot: string;
  isCurrent: boolean;
  archivedAt: string | null;
  signatureStatement: string;
  applicablePopulation: string;
  artifactUrl: string;
  downloadUrl: string;
}

export interface AcknowledgementSignature {
  id: string;
  assignmentId: string | null;
  technicianUserId: string;
  technicianNameSnapshot: string;
  acknowledgementDocumentId: string;
  acknowledgementVersionId: string;
  originalPdfChecksum: string;
  signedAt: string;
  signatureStatement: string;
  typedSignature: string;
  signaturePageNumber: number | null;
  signatureX: number | null;
  signatureY: number | null;
  signatureWidth: number | null;
  signatureHeight: number | null;
  signedArtifactPath: string;
  signedArtifactChecksum: string | null;
  title?: string;
  versionNumber?: string;
  signedArtifactUrl?: string;
  signedArtifactDownloadUrl?: string;
}

export interface WorkOrder {
  id: string;
  workOrderNumber: string;
  partNumber: string;
  quantity: number;
  dueDate: string;
  instructionId: string;
}

export interface ResolvedWorkOrder extends WorkOrder {
  instruction: Instruction;
  publication: Publication | null;
}

export interface ResolvedInstruction {
  assemblyNumber: string;
  instruction: Instruction;
  publication: Publication | null;
}

export interface PageTimingReportRow {
  assemblyNumber: string;
  instructionName: string;
  technicianName: string;
  pageNumber: number;
  activeSeconds: number;
  sessionCount: number;
  sessionDate: string;
  publicationId: string;
  formalRevision: string;
}

export type JobSessionStatus = "active" | "paused" | "completed" | "superseded";

export interface JobSession {
  id: string;
  userId: string;
  technicianName: string | null;
  instructionId: string;
  instructionName: string;
  assemblyNumber: string;
  publicationId: string;
  pdfGenerationId: string;
  pdfPublishedAt: string | null;
  startedAt: string;
  activeStartedAt: string | null;
  accumulatedActiveSeconds: number;
  pausedAt: string | null;
  completedAt: string | null;
  endedAt: string | null;
  totalElapsedSeconds: number;
  activeViewingSeconds: number;
  status: JobSessionStatus;
  viewingStatus: JobSessionStatus;
  abandonmentReason: string | null;
  lastActivityAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface ActiveViewingSession extends JobSession {
  currentElapsedSeconds: number;
  currentPage: number | null;
  connectionStatus: "current" | "stale";
}

export interface TimeDashboardRow {
  instructionId: string;
  assemblyNumber: string;
  instructionName: string;
  completedJobCount: number;
  activeJobCount: number;
  abandonedJobCount: number;
  averageCompletedJobSeconds: number | null;
  maximumCompletedJobSeconds: number | null;
  averageActiveViewingSeconds: number | null;
  mostRecentCompletedAt: string | null;
  insufficientData: boolean;
}

export type TimeAnalyticsRange = "7d" | "30d" | "90d" | "6m" | "12m" | "all";
export type TimeAnalyticsLaborType = "all" | "technician" | "ipqc" | "final_qc";

export interface TimeAnalyticsPoint {
  key: string;
  label: string;
  sampleCount: number;
  technicianSeconds: number;
  qcSeconds: number;
  totalSeconds: number;
}

export interface TimeAssemblyQuality {
  passes: number;
  fails: number;
  totalReviews: number;
  passRate: number | null;
  passFailRatio: { passes: number; fails: number };
  ipqc: { passes: number; fails: number };
  finalQc: { passes: number; fails: number };
}

export interface TimeAssemblyAnalytics {
  instructionId: string;
  assemblyNumber: string;
  instructionName: string;
  sampleCount: number;
  averageTechnicianSeconds: number | null;
  averageIpqcSeconds: number | null;
  averageFinalQcSeconds: number | null;
  averageQcSeconds: number | null;
  averageTotalSeconds: number | null;
  totalLaborSeconds: number;
  trendPercent: number | null;
  quality: TimeAssemblyQuality;
}

export interface TimeDashboardAnalytics {
  generatedAt: string;
  range: { from: string; to: string; bucket: "day" | "week" | "month"; comparisonAvailable: boolean };
  options: {
    assemblies: Array<{ id: string; assemblyNumber: string; name: string }>;
    teams: Array<{ id: string; name: string }>;
    employees: Array<{ id: string; name: string; role: Role }>;
  };
  summary: {
    sampleCount: number;
    averageTechnicianSeconds: number | null;
    averageQcSeconds: number | null;
    averageTotalSeconds: number | null;
    completedJobs: number;
    completedJobsChangePercent: number | null;
    activeTechnicianSeconds: number;
    activeQcSeconds: number;
    activeLaborSeconds: number;
  };
  trend: TimeAnalyticsPoint[];
  assemblyPerformance: TimeAssemblyAnalytics[];
  distribution: Array<{ label: string; count: number }>;
  teamPerformance: Array<{ teamId: string; teamName: string; sampleCount: number; averageTotalSeconds: number | null; totalLaborSeconds: number }>;
  qcPerformance: { averageIpqcSeconds: number | null; averageFinalQcSeconds: number | null; ipqcSampleCount: number; finalQcSampleCount: number; reviewsCompleted: number; activeQcSeconds: number };
  qcByAssembly: Array<{ instructionId: string; assemblyNumber: string; instructionName: string; ipqcSeconds: number | null; finalQcSeconds: number | null; ipqcSampleCount: number; finalQcSampleCount: number }>;
  technicianQuality: Array<{
    userId: string;
    displayName: string;
    teams: string[];
    jobs: number;
    failedJobs: number;
    totalFailures: number;
    ipqcFailures: number;
    finalQcFailures: number;
    failRate: number | null;
    failuresPerJob: number | null;
    trackedSeconds: number;
    failsPerTrackedHour: number | null;
  }>;
  qcOutcomes: Array<{
    userId: string;
    displayName: string;
    reviews: number;
    passes: number;
    fails: number;
    passRate: number | null;
    failRate: number | null;
    ipqcPasses: number;
    ipqcFails: number;
    finalQcPasses: number;
    finalQcFails: number;
    trackedSeconds: number;
    failsPerTrackedHour: number | null;
  }>;
  employeeSummary: Array<{ employeeId: string; employeeName: string; role: Role; teams: string[]; activeLaborSeconds: number; technicianSeconds: number; qcSeconds: number; activityCount: number; averageActiveSeconds: number | null }>;
  recentCompletedJobs: Array<{ jobId: string; workOrderNumber: string | null; instructionId: string; assemblyNumber: string; instructionName: string; technicianName: string | null; technicianSeconds: number; qcReviewerName: string | null; qcSeconds: number; totalSeconds: number; completedAt: string }>;
  invalidIntervalCount: number;
}

export interface JobSessionPageTiming {
  jobSessionId: string;
  pageNumber: number;
  activeSeconds: number;
  firstViewedAt: string;
  lastViewedAt: string;
  visitCount: number;
  pdfGenerationId: string;
}

export interface PageTimeSummaryRow {
  pageNumber: number;
  averageActiveViewingSeconds: number;
  maximumActiveViewingSeconds: number;
  totalActiveViewingSeconds: number;
  viewedJobCount: number;
  completedJobViewPercent: number;
  pdfGenerationId: string;
  insufficientData: boolean;
}

export interface TechnicianTimeSummaryRow {
  technicianUserId: string;
  technicianName: string;
  completedJobCount: number;
  averageCompletedJobSeconds: number | null;
  averageActiveViewingSeconds: number | null;
}

export interface AssemblyTimeDetail {
  summary: TimeDashboardRow;
  quality: TimeAssemblyQuality;
  minimumCompletedJobSeconds: number | null;
  pageSummary: PageTimeSummaryRow[];
  technicianSummary: TechnicianTimeSummaryRow[];
  recentJobs: JobSession[];
}

export interface FullTimeLogResult {
  jobs: JobSession[];
  pageTimings: JobSessionPageTiming[];
}

export type ProductionJobStatus = "AVAILABLE" | "ASSIGNED" | "IN_PROGRESS" | "PAUSED" | "AWAITING_QC" | "QC_FAILED" | "COMPLETE" | "CANCELLED" | "ARCHIVED";
export type ProductionAssignedGroup = "floor" | "core" | "both";
export type ProductionPriority = "normal" | "high";
export type QcResult = "pass" | "fail" | null;
export type QcReviewType = "IPQC" | "QC";

export interface QcTimingSummary {
  ipqcCompletedSeconds: number;
  finalQcCompletedSeconds: number;
  activeReviewType: QcReviewType | null;
  activeStartedAt: string | null;
}

export interface ProductionJob {
  id: string;
  instructionId: string;
  mwiPublicationId: string | null;
  workOrderId: string | null;
  workOrderNumber: string | null;
  instructionName: string;
  jobType?: string;
  originTeamId?: string | null;
  originTeamName?: string | null;
  assemblyNumber: string;
  requiresIpqc: boolean;
  status: ProductionJobStatus;
  statusLabel?: string;
  priority: ProductionPriority;
  assignedTechnicianId: string | null;
  assignedTechnicianName: string | null;
  assignedGroup: ProductionAssignedGroup;
  teams: Team[];
  startedByTechnicianId: string | null;
  startedByTechnicianName: string | null;
  startedAt: string | null;
  accumulatedExecutionSeconds: number;
  activeExecutionStartedAt: string | null;
  pausedAt: string | null;
  submittedToQcAt: string | null;
  submittedReviewType: QcReviewType | null;
  qcStartedAt: string | null;
  qcCompletedAt: string | null;
  qcResult: QcResult;
  qcReviewerId: string | null;
  qcReviewerName: string | null;
  qcTiming: QcTimingSummary;
  completedAt: string | null;
  failureReason: string | null;
  reworkCount: number;
  notes: string | null;
  createdByUserId: string | null;
  assignedByUserId: string | null;
  assignedAt: string | null;
  dueDate: string | null;
  archivedAt?: string | null;
  deletedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface QcDocumentLink {
  id: string;
  instructionId: string;
  assemblyNumber: string;
  assemblyName: string;
  requiresIpqc: boolean;
  title: string;
  reviewType: "IPQC" | "QC";
  sourceType: SourceProvider;
  currentVersion: string;
  currentVersionId?: string | null;
  status?: "draft" | "published" | "archived";
  archivedAt?: string | null;
  updatedAt: string | null;
  documentUrl: string | null;
  sourceDocumentUrl: string | null;
}

export interface QcDocumentVersion {
  id: string;
  qcDocumentId: string;
  versionNumber: string;
  titleSnapshot: string;
  assemblyNumberSnapshot: string;
  assemblyNameSnapshot: string;
  reviewType: "IPQC" | "QC";
  sourceType: "google_doc" | "uploaded_pdf";
  sourceDocumentId: string | null;
  sourceDocumentUrl: string | null;
  artifactPath: string;
  artifactChecksum: string;
  sizeBytes: number;
  publishNotes: string | null;
  publishedByUserId: string | null;
  publishedBySnapshot: string;
  publishedAt: string;
  status: "published" | "superseded" | "archived";
  isCurrent: boolean;
  artifactUrl?: string;
  downloadUrl?: string;
}

export interface QcJob extends ProductionJob {
  reviewType: QcReviewType;
  qcStatusLabel: string;
  productionTechnicianName: string | null;
  qcReviewerId: string | null;
  qcReviewerName: string | null;
  qcDocument: QcDocumentLink | null;
}

export interface PublishAllResult {
  total: number;
  succeeded: Array<{ assemblyNumber: string; publicationId: string }>;
  failed: Array<{ assemblyNumber: string; error: string }>;
}

export interface UserAccount {
  id: string;
  displayName: string;
  disambiguationLabel: string | null;
  email: string | null;
  role: Role;
  accountType: AccountType;
  owner: boolean;
  active: boolean;
  mustChangePin: boolean;
  lastLoginAt: string | null;
  teams: Team[];
  createdAt: string;
}

export interface AuthSession {
  authenticated: boolean;
  locked: boolean;
  mustChangePin: boolean;
  authMethod?: "technician_pin" | "google_oauth" | "cloudflare_access" | null;
  verifiedIdentityEmail?: string | null;
  accountSelectionRequired?: boolean;
  availableAccounts?: UserAccount[];
  user: UserAccount | null;
  csrfToken?: string;
}

export type AuthMeResponse = ({ authenticated: true } & UserAccount) | { authenticated: false };

export interface TechnicianLoginOption {
  id: string;
  displayLabel: string;
  displayName?: string;
  email?: string;
  role?: "technician" | "core_technician" | "qc";
  isActive?: boolean;
  disambiguationLabel: string | null;
  teams?: Team[];
}
