import test from "node:test";
import assert from "node:assert/strict";
import { GOOGLE_PDF_MIME_TYPE, GoogleDocumentProvider, normalizeGoogleDocUrl, parseGoogleDocUrl } from "./documentProvider.js";
import { GOOGLE_SCOPES, GoogleOAuthConfigurationError } from "./googleOAuth.js";

test("parses valid Google Docs URLs", () => {
  assert.equal(parseGoogleDocUrl("https://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/edit"), "1AbCdEfGhIjKlMnOpQrStUvWxYz");
  assert.equal(parseGoogleDocUrl("https://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/view?usp=sharing"), "1AbCdEfGhIjKlMnOpQrStUvWxYz");
  assert.equal(parseGoogleDocUrl("https://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/preview#heading=h.abc"), "1AbCdEfGhIjKlMnOpQrStUvWxYz");
  assert.equal(parseGoogleDocUrl("https://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/copy"), "1AbCdEfGhIjKlMnOpQrStUvWxYz");
  assert.equal(parseGoogleDocUrl("https://docs.google.com/document/u/0/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/edit?tab=t.0"), "1AbCdEfGhIjKlMnOpQrStUvWxYz");
  assert.equal(parseGoogleDocUrl("https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/view?usp=sharing"), "1AbCdEfGhIjKlMnOpQrStUvWxYz");
  assert.equal(parseGoogleDocUrl("https://drive.google.com/open?id=1AbCdEfGhIjKlMnOpQrStUvWxYz"), "1AbCdEfGhIjKlMnOpQrStUvWxYz");
});

test("rejects non-Google-Docs URLs", () => {
  assert.throws(() => parseGoogleDocUrl("https://drive.google.com/drive/folders/abc"), /Google Doc URL is invalid/);
  assert.throws(() => parseGoogleDocUrl("https://docs.google.com/spreadsheets/d/abc/edit"), /Google Doc URL is invalid/);
  assert.throws(() => parseGoogleDocUrl("https://docs.google.com/document/d/abc%2Fdef/edit"), /Google Doc ID is invalid/);
  assert.throws(() => parseGoogleDocUrl("file:///tmp/doc"), /Google Doc URL is invalid/);
});

test("normalizes Google Docs edit URLs", () => {
  assert.equal(normalizeGoogleDocUrl("abc123"), "https://docs.google.com/document/d/abc123/edit");
});

test("validates connected account access and exports PDF", async () => {
  let driveMetadataCalls = 0;
  let validationFields = "";
  const provider = new GoogleDocumentProvider(undefined, {
    files: {
      async get(args) {
        driveMetadataCalls += 1;
        validationFields = args.fields;
        return { data: { id: args.fileId, name: "Doc", mimeType: "application/vnd.google-apps.document", webViewLink: "https://docs.google.com/document/d/abc123/edit" } };
      },
      async export() {
        return { data: Buffer.from("%PDF-test") };
      }
    }
  });
  await provider.validateDocument("abc123");
  assert.equal(driveMetadataCalls, 1);
  assert.equal(validationFields, "id,name,mimeType,trashed,capabilities,webViewLink");
  assert.equal((await provider.exportAsPdf("abc123")).toString(), "%PDF-test");
});

test("downloads existing PDF files from Drive without Google Docs export", async () => {
  const provider = new GoogleDocumentProvider(undefined, {
    files: {
      async get(args) {
        return { data: { id: args.fileId, name: "Inspection.pdf", mimeType: GOOGLE_PDF_MIME_TYPE, modifiedTime: "2026-08-12T12:00:00.000Z" } };
      },
      async getMedia() {
        return { data: Buffer.from("%PDF-drive-file") };
      },
      async export() {
        assert.fail("Drive PDFs must be downloaded, not exported as Google Docs.");
      }
    }
  });
  assert.equal((await provider.downloadFile("pdf123")).toString(), "%PDF-drive-file");
});

test("validation distinguishes trashed and unsupported source files", async () => {
  const trashedProvider = new GoogleDocumentProvider(undefined, {
    files: {
      async get(args) {
        return { data: { id: args.fileId, name: "Doc", mimeType: "application/vnd.google-apps.document", trashed: true } };
      },
      async export() {
        return { data: Buffer.from("%PDF-test") };
      }
    }
  });
  await assert.rejects(() => trashedProvider.validateDocument("abc123"), /in trash/);

  const unsupportedProvider = new GoogleDocumentProvider(undefined, {
    files: {
      async get(args) {
        return { data: { id: args.fileId, name: "Sheet", mimeType: "application/vnd.google-apps.spreadsheet" } };
      },
      async export() {
        return { data: Buffer.from("%PDF-test") };
      }
    }
  });
  await assert.rejects(() => unsupportedProvider.validateDocument("abc123"), /not a Google Docs document/);
});

test("validation maps Google Drive API errors clearly", async () => {
  const provider = new GoogleDocumentProvider(undefined, {
    files: {
      async get() {
        const error = Object.assign(new Error("File not found: abc123."), {
          code: 404,
          errors: [{ reason: "notFound", message: "File not found: abc123." }]
        });
        throw error;
      },
      async export() {
        return { data: Buffer.from("%PDF-test") };
      }
    }
  });
  await assert.rejects(() => provider.validateDocument("abc123"), /could not be found/);
});

test("OAuth scopes include Drive readonly access and no Google Sheets access", () => {
  assert.deepEqual(GOOGLE_SCOPES, [
    "openid",
    "email",
    "profile",
    "https://www.googleapis.com/auth/drive.readonly"
  ]);
  assert.equal(GOOGLE_SCOPES.some((scope) => scope.includes("spreadsheets")), false);
});

test("reports missing OAuth configuration", () => {
  assert.throws(() => {
    throw new GoogleOAuthConfigurationError();
  }, /Google OAuth configuration is (missing|invalid)/);
});
