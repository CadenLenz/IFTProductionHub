import { google } from "googleapis";
import { redactSensitiveText } from "./securityPerimeter.js";
import { GoogleOAuthConnectionError, getAuthorizedOAuthClient, getGoogleTokenDiagnostics, getSavedGoogleTokens, isGoogleOAuthConfigured } from "./googleOAuth.js";

export interface DocumentProvider {
  name: "google";
  validateDocument(documentId: string): Promise<void>;
  getEditUrl(documentId: string): string;
  exportAsPdf(documentId: string): Promise<Buffer>;
}

export const GOOGLE_DOC_MIME_TYPE = "application/vnd.google-apps.document";
export const GOOGLE_FOLDER_MIME_TYPE = "application/vnd.google-apps.folder";
export const GOOGLE_PDF_MIME_TYPE = "application/pdf";

export type GoogleDriveFileMetadata = {
  id: string;
  name: string;
  mimeType: string;
  modifiedTime: string | null;
};

export interface GoogleFolderProvider extends DocumentProvider {
  validateFolder(folderId: string): Promise<void>;
  listFolderFiles(folderId: string, includeSubfolders: boolean): Promise<GoogleDriveFileMetadata[]>;
  getFileMetadata(fileId: string): Promise<GoogleDriveFileMetadata>;
  downloadFile(fileId: string): Promise<Buffer>;
}

export function parseGoogleDriveFolderUrl(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw Object.assign(new Error("The Google Drive folder URL is invalid."), { status: 400, code: "INVALID_DRIVE_FOLDER_URL" });
  }
  if (parsed.hostname !== "drive.google.com") {
    throw Object.assign(new Error("The Google Drive folder URL must use drive.google.com."), { status: 400, code: "INVALID_DRIVE_FOLDER_URL" });
  }
  const match = parsed.pathname.match(/^\/drive\/(?:u\/\d+\/)?folders\/([^/]+)\/?$/);
  if (!match?.[1]) {
    throw Object.assign(new Error("Paste a supported Google Drive folder link."), { status: 400, code: "INVALID_DRIVE_FOLDER_URL" });
  }
  return validateGoogleFileId(match[1]);
}

export function parseGoogleDocUrl(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw makeHttpError("The Google Doc URL is invalid.", 400, "INVALID_DOCUMENT_URL");
  }

  if (parsed.hostname === "docs.google.com") {
    const match = parsed.pathname.match(/^\/document\/(?:u\/\d+\/)?d\/([^/]+)(?:\/(?:edit|view|preview|copy))?\/?$/);
    if (match?.[1]) return parseDocumentId(match[1]);
  }

  if (parsed.hostname === "drive.google.com") {
    const fileMatch = parsed.pathname.match(/^\/(?:file\/)?d\/([^/]+)(?:\/(?:view|preview|edit))?\/?$/);
    const queryId = parsed.searchParams.get("id");
    if (fileMatch?.[1]) return parseDocumentId(fileMatch[1]);
    if (queryId) return parseDocumentId(queryId);
  }

  throw makeHttpError("The Google Doc URL is invalid. Paste a Google Docs URL or a Google Drive file link for a Google Docs document.", 400, "INVALID_DOCUMENT_URL");
}

export function normalizeGoogleDocUrl(documentId: string) {
  return `https://docs.google.com/document/d/${documentId}/edit`;
}

type DriveLike = {
  files: {
    get(args: { fileId: string; fields: string; supportsAllDrives?: boolean }): Promise<{
      data?: { id?: string; name?: string; mimeType?: string; modifiedTime?: string | null; trashed?: boolean; capabilities?: unknown; webViewLink?: string };
    }>;
    getMedia?(args: { fileId: string; alt: "media"; supportsAllDrives?: boolean }, options: { responseType: "arraybuffer" }): Promise<{ data: ArrayBuffer | Buffer }>;
    list?(args: { q: string; fields: string; pageSize: number; pageToken?: string; supportsAllDrives?: boolean; includeItemsFromAllDrives?: boolean }): Promise<{
      data?: { nextPageToken?: string | null; files?: Array<{ id?: string; name?: string; mimeType?: string; modifiedTime?: string | null; trashed?: boolean }> };
    }>;
    export(args: { fileId: string; mimeType: string; supportsAllDrives?: boolean }, options: { responseType: "arraybuffer" }): Promise<{ data: ArrayBuffer | Buffer }>;
  };
};

export type ValidationDiagnosticCode =
  | "INVALID_DOCUMENT_URL"
  | "INVALID_DOCUMENT_ID"
  | "DOCUMENT_NOT_FOUND_OR_INACCESSIBLE"
  | "OAUTH_SCOPE_MISSING"
  | "GOOGLE_TOKEN_EXPIRED"
  | "UNSUPPORTED_GOOGLE_FILE_TYPE"
  | "DOCUMENT_IN_TRASH"
  | "GOOGLE_DRIVE_API_DISABLED"
  | "GOOGLE_DRIVE_VALIDATION_FAILED";

type DriveListResult = { data?: { nextPageToken?: string | null; files?: Array<{ id?: string; name?: string; mimeType?: string; modifiedTime?: string | null; trashed?: boolean }> } };

type SafeGoogleDiagnostic = {
  code: ValidationDiagnosticCode;
  documentId?: string;
  connectedEmail?: string | null;
  grantedScopes?: string[];
  supportsAllDrives?: boolean;
  driveStatus?: number | null;
  googleReason?: string | null;
  googleMessage?: string;
};

function makeHttpError(message: string, status: number, code: ValidationDiagnosticCode, diagnostic?: Omit<SafeGoogleDiagnostic, "code">) {
  return Object.assign(new Error(message), { status, code, diagnostic: { code, ...diagnostic } });
}

function validateGoogleFileId(documentId: string) {
  if (!/^[A-Za-z0-9_-]+$/.test(documentId)) {
    throw makeHttpError("The Google Doc ID is invalid.", 400, "INVALID_DOCUMENT_ID", { documentId });
  }
  return documentId;
}

function parseDocumentId(value: string) {
  const documentId = value.trim();
  if (!documentId) throw makeHttpError("The Google Doc URL is invalid.", 400, "INVALID_DOCUMENT_URL");
  return validateGoogleFileId(documentId);
}

function getGoogleErrorDetails(error: unknown) {
  const candidate = error as {
    code?: number;
    status?: number;
    message?: string;
    errors?: Array<{ reason?: string; message?: string; domain?: string }>;
    response?: {
      status?: number;
      data?: {
        error?: {
          code?: number;
          status?: string;
          message?: string;
          errors?: Array<{ reason?: string; message?: string; domain?: string }>;
        };
      };
    };
  };
  const responseError = candidate.response?.data?.error;
  const errors = candidate.errors ?? responseError?.errors ?? [];
  return {
    status: candidate.code ?? candidate.status ?? candidate.response?.status ?? responseError?.code ?? null,
    message: responseError?.message ?? candidate.message ?? "",
    reasons: errors.map((entry) => entry.reason).filter(Boolean),
    domains: errors.map((entry) => entry.domain).filter(Boolean),
    apiStatus: responseError?.status ?? null
  };
}

function mapGoogleAccessError(
  error: unknown,
  context: { operation: "files.get" | "files.list" | "files.export"; documentId: string; connectedEmail?: string | null; grantedScopes?: string[]; supportsAllDrives: boolean }
): Error & { status: number; code: ValidationDiagnosticCode; diagnostic: SafeGoogleDiagnostic } {
  const details = getGoogleErrorDetails(error);
  const status = details.status;
  const reason = details.reasons[0] ?? null;
  const message = details.message;
  const diagnostic = {
    documentId: context.documentId,
    connectedEmail: context.connectedEmail ?? null,
    grantedScopes: context.grantedScopes ?? [],
    supportsAllDrives: context.supportsAllDrives,
    driveStatus: status,
    googleReason: reason,
    googleMessage: redactSensitiveText(message)
  };
  if (status === 400) return makeHttpError("The Google Doc ID is invalid.", 400, "INVALID_DOCUMENT_ID", diagnostic);
  if (status === 404 || reason === "notFound") {
    return makeHttpError("The Google Doc could not be found by the connected account.", 404, "DOCUMENT_NOT_FOUND_OR_INACCESSIBLE", diagnostic);
  }
  if (status === 401 || reason === "authError" || reason === "invalidCredentials" || reason === "invalid_grant") {
    return makeHttpError("Google authorization must be reconnected. Disconnect Google, reconnect, and try again.", 401, "GOOGLE_TOKEN_EXPIRED", diagnostic);
  }
  if (status === 403 && (reason === "insufficientPermissions" || message.toLowerCase().includes("insufficient authentication scopes"))) {
    return makeHttpError("Google authorization is missing the required Drive readonly scope. Disconnect Google, reconnect, and approve Drive access.", 403, "OAUTH_SCOPE_MISSING", diagnostic);
  }
  if (status === 403 && (reason === "accessNotConfigured" || reason === "dailyLimitExceededUnreg" || message.toLowerCase().includes("drive api"))) {
    return makeHttpError("Google Drive API is disabled or unavailable for this project.", 503, "GOOGLE_DRIVE_API_DISABLED", diagnostic);
  }
  if (status === 403) return makeHttpError("The connected Google account does not have permission to access this document.", 403, "DOCUMENT_NOT_FOUND_OR_INACCESSIBLE", diagnostic);
  return makeHttpError("Google Drive integration could not validate this document.", 502, "GOOGLE_DRIVE_VALIDATION_FAILED", diagnostic);
}

export class GoogleDocumentProvider implements GoogleFolderProvider {
  name = "google" as const;
  private drive: DriveLike;
  private traceContext: { connectedEmail?: string | null; grantedScopes?: string[] } | null = null;

  constructor(auth?: ReturnType<typeof getAuthorizedOAuthClient>, drive?: DriveLike, traceContext?: { connectedEmail?: string | null; grantedScopes?: string[] }) {
    if (drive) {
      this.drive = drive;
      this.traceContext = traceContext ?? null;
      return;
    }
    if (!auth) throw new GoogleOAuthConnectionError();
    const client = auth;
    const googleDriveApi = google.drive({ version: "v3", auth: client });
    this.drive = {
      files: {
        get: (args) => googleDriveApi.files.get(args) as never,
        getMedia: (args, options) => googleDriveApi.files.get(args, options as never) as never,
        list: (args) => googleDriveApi.files.list(args) as never,
        export: (args, options) => googleDriveApi.files.export(args, options) as never
      }
    };
    this.traceContext = traceContext ?? null;
  }

  async validateDocument(documentId: string) {
    validateGoogleFileId(documentId);
    let result: Awaited<ReturnType<DriveLike["files"]["get"]>>;
    const supportsAllDrives = true;
    try {
      result = await this.drive.files.get({
        fileId: documentId,
        fields: "id,name,mimeType,trashed,capabilities,webViewLink",
        supportsAllDrives
      });
    } catch (error) {
      throw mapGoogleAccessError(error, { operation: "files.get", documentId, supportsAllDrives, ...this.traceContext });
    }
    if (result.data?.trashed) {
      throw makeHttpError("The Google Doc is in trash. Restore it before adding or publishing this instruction.", 410, "DOCUMENT_IN_TRASH", {
        documentId,
        connectedEmail: this.traceContext?.connectedEmail ?? null,
        grantedScopes: this.traceContext?.grantedScopes ?? [],
        supportsAllDrives,
        driveStatus: 200
      });
    }
    if (result.data?.mimeType !== "application/vnd.google-apps.document") {
      throw makeHttpError("The linked file is not a Google Docs document.", 415, "UNSUPPORTED_GOOGLE_FILE_TYPE", {
        documentId,
        connectedEmail: this.traceContext?.connectedEmail ?? null,
        grantedScopes: this.traceContext?.grantedScopes ?? [],
        supportsAllDrives,
        driveStatus: 200
      });
    }
  }

  async getFileMetadata(fileId: string): Promise<GoogleDriveFileMetadata> {
    validateGoogleFileId(fileId);
    try {
      const result = await this.drive.files.get({ fileId, fields: "id,name,mimeType,modifiedTime,trashed", supportsAllDrives: true });
      if (result.data?.trashed || !result.data?.id || !result.data.name || !result.data.mimeType) {
        throw makeHttpError("The Google Drive item could not be found by the connected account.", 404, "DOCUMENT_NOT_FOUND_OR_INACCESSIBLE", { documentId: fileId });
      }
      return { id: result.data.id, name: result.data.name, mimeType: result.data.mimeType, modifiedTime: result.data.modifiedTime ?? null };
    } catch (error) {
      if ((error as { status?: number }).status) throw error;
      throw mapGoogleAccessError(error, { operation: "files.get", documentId: fileId, supportsAllDrives: true, ...this.traceContext });
    }
  }

  async validateFolder(folderId: string) {
    const metadata = await this.getFileMetadata(folderId);
    if (metadata.mimeType !== GOOGLE_FOLDER_MIME_TYPE) {
      throw Object.assign(new Error("The selected Google Drive item is not a folder."), { status: 415, code: "NOT_A_DRIVE_FOLDER" });
    }
  }

  async listFolderFiles(folderId: string, includeSubfolders: boolean) {
    await this.validateFolder(folderId);
    const pending = [folderId];
    const files: GoogleDriveFileMetadata[] = [];
    const visited = new Set<string>();
    while (pending.length > 0) {
      const currentFolderId = pending.shift()!;
      if (visited.has(currentFolderId)) continue;
      visited.add(currentFolderId);
      if (visited.size > 100) throw Object.assign(new Error("The folder contains too many nested folders for one import."), { status: 413, code: "DRIVE_FOLDER_LIMIT_EXCEEDED" });
      let pageToken: string | undefined;
      do {
        let result: DriveListResult;
        try {
          if (!this.drive.files.list) throw Object.assign(new Error("Google Drive folder listing is unavailable."), { status: 503, code: "DRIVE_FOLDER_LIST_UNAVAILABLE" });
          result = await this.drive.files.list({
            q: `'${currentFolderId.replaceAll("'", "\\'")}' in parents and trashed = false`,
            fields: "nextPageToken,files(id,name,mimeType,modifiedTime,trashed)",
            pageSize: 1000,
            pageToken,
            supportsAllDrives: true,
            includeItemsFromAllDrives: true
          });
        } catch (error) {
          throw mapGoogleAccessError(error, { operation: "files.list", documentId: currentFolderId, supportsAllDrives: true, ...this.traceContext });
        }
        for (const item of result.data?.files ?? []) {
          if (!item.id || !item.name || !item.mimeType || item.trashed) continue;
          if (item.mimeType === GOOGLE_FOLDER_MIME_TYPE) {
            if (includeSubfolders) pending.push(item.id);
            continue;
          }
          files.push({ id: item.id, name: item.name, mimeType: item.mimeType, modifiedTime: item.modifiedTime ?? null });
          if (files.length > 2000) throw Object.assign(new Error("The folder contains too many files for one import."), { status: 413, code: "DRIVE_FOLDER_LIMIT_EXCEEDED" });
        }
        pageToken = result.data?.nextPageToken ?? undefined;
      } while (pageToken);
    }
    return files.sort((left, right) => left.name.localeCompare(right.name));
  }

  getEditUrl(documentId: string) {
    return normalizeGoogleDocUrl(documentId);
  }

  async exportAsPdf(documentId: string) {
    await this.validateDocument(documentId);
    try {
      const response = await this.drive.files.export({ fileId: documentId, mimeType: "application/pdf", supportsAllDrives: true }, { responseType: "arraybuffer" });
      return Buffer.isBuffer(response.data) ? response.data : Buffer.from(new Uint8Array(response.data));
    } catch (error) {
      const mapped = mapGoogleAccessError(error, { operation: "files.export", documentId, supportsAllDrives: true, ...this.traceContext });
      if (mapped.status === 502) {
        throw makeHttpError("The PDF export failed. The currently published version was not changed.", 502, "GOOGLE_DRIVE_VALIDATION_FAILED", mapped.diagnostic);
      }
      throw mapped;
    }
  }

  async downloadFile(fileId: string) {
    const metadata = await this.getFileMetadata(fileId);
    if (metadata.mimeType !== GOOGLE_PDF_MIME_TYPE) {
      throw Object.assign(new Error("The selected Drive file is not a PDF."), { status: 415, code: "UNSUPPORTED_GOOGLE_FILE_TYPE" });
    }
    try {
      if (!this.drive.files.getMedia) throw Object.assign(new Error("Google Drive file download is unavailable."), { status: 503, code: "DRIVE_FILE_DOWNLOAD_UNAVAILABLE" });
      const response = await this.drive.files.getMedia({ fileId, alt: "media", supportsAllDrives: true }, { responseType: "arraybuffer" });
      return Buffer.isBuffer(response.data) ? response.data : Buffer.from(new Uint8Array(response.data));
    } catch (error) {
      throw mapGoogleAccessError(error, { operation: "files.get", documentId: fileId, supportsAllDrives: true, ...this.traceContext });
    }
  }
}

let providerOverride: (() => DocumentProvider) | null = null;

export function setDocumentProviderOverrideForTests(factory: (() => DocumentProvider) | null) {
  providerOverride = factory;
}

export function createDocumentProvider(userId: string): DocumentProvider {
  if (providerOverride) return providerOverride();
  if (!isGoogleOAuthConfigured()) throw Object.assign(new Error("Google OAuth is not configured. Check the server environment variables."), { status: 503 });
  const saved = getSavedGoogleTokens(userId);
  const client = getAuthorizedOAuthClient(userId);
  const tokenDiagnostics = getGoogleTokenDiagnostics(client.credentials);
  return new GoogleDocumentProvider(client, undefined, { connectedEmail: saved?.connectedEmail ?? null, grantedScopes: tokenDiagnostics.grantedScopes });
}

export function createGoogleFolderProvider(userId: string): GoogleFolderProvider {
  return createDocumentProvider(userId) as GoogleFolderProvider;
}
