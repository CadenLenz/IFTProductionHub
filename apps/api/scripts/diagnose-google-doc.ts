import { google } from "googleapis";
import { getDb } from "../src/db/database.js";
import { InstructionRepository } from "../src/db/repository.js";
import { parseGoogleDocUrl } from "../src/services/documentProvider.js";
import { getActiveGoogleTokenInfo, getAuthorizedOAuthClient, getSavedGoogleTokens } from "../src/services/googleOAuth.js";

function extractInputDocumentId(input: string | undefined) {
  if (input?.trim()) {
    const value = input.trim();
    if (value.startsWith("http://") || value.startsWith("https://")) return parseGoogleDocUrl(value);
    if (/^[A-Za-z0-9_-]+$/.test(value)) return value;
    throw Object.assign(new Error("Invalid Google Docs URL or document ID."), { code: "INVALID_DOCUMENT_URL" });
  }

  const latest = new InstructionRepository().listInstructions().find((instruction) => instruction.sourceDocumentId);
  if (!latest?.sourceDocumentId) throw Object.assign(new Error("No stored Google document ID was found."), { code: "INVALID_DOCUMENT_URL" });
  return latest.sourceDocumentId;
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
    reason: errors[0]?.reason ?? null,
    message: responseError?.message ?? candidate.message ?? "",
    apiStatus: responseError?.status ?? null
  };
}

const documentId = extractInputDocumentId(process.argv[2]);
const tokenOwner = getDb()
  .prepare("SELECT user_id as userId FROM google_oauth_tokens WHERE user_id IS NOT NULL ORDER BY updated_at DESC LIMIT 1")
  .get() as { userId: string } | undefined;
if (!tokenOwner?.userId) throw new Error("No user-specific Google OAuth connection was found.");
const saved = getSavedGoogleTokens(tokenOwner.userId);
const tokenInfo = await getActiveGoogleTokenInfo(tokenOwner.userId);
const oauth2Client = getAuthorizedOAuthClient(tokenOwner.userId);
const drive = google.drive({ version: "v3", auth: oauth2Client });

console.log(
  JSON.stringify(
    {
      phase: "tokeninfo",
      connectedEmail: saved?.connectedEmail ?? null,
      tokenInfoEmail: tokenInfo.tokenInfoEmail,
      grantedScopes: tokenInfo.grantedScopes,
      hasDriveReadonlyScope: tokenInfo.hasDriveReadonlyScope,
      hasUsableDriveReadScope: tokenInfo.hasUsableDriveReadScope,
      tokenInfoStatus: tokenInfo.status,
      tokenInfoError: tokenInfo.error
    },
    null,
    2
  )
);

try {
  const supportsAllDrives = true;
  const response = await drive.files.get({
    fileId: documentId,
    fields: "id,name,mimeType,trashed",
    supportsAllDrives
  });

  console.log(
    JSON.stringify(
      {
        phase: "drive.files.get",
        extractedDocumentId: documentId,
        connectedEmail: saved?.connectedEmail ?? null,
        supportsAllDrives,
        status: response.status,
        file: {
          id: response.data.id,
          name: response.data.name,
          mimeType: response.data.mimeType,
          trashed: response.data.trashed ?? false
        }
      },
      null,
      2
    )
  );
} catch (error) {
  const details = getGoogleErrorDetails(error);
  console.log(
    JSON.stringify(
      {
        phase: "drive.files.get",
        extractedDocumentId: documentId,
        connectedEmail: saved?.connectedEmail ?? null,
        supportsAllDrives: true,
        status: details.status,
        reason: details.reason,
        message: details.message,
        apiStatus: details.apiStatus
      },
      null,
      2
    )
  );
  process.exitCode = 1;
}
