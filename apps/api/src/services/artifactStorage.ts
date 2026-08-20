import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Readable } from "node:stream";
import type { Response } from "express";

export type PdfArtifactMessages = {
  invalidPath?: string;
  missing?: string;
  invalidPdf?: string;
  permission?: string;
  unavailable?: string;
  invalidPathCode?: string;
  missingCode?: string;
  invalidPdfCode?: string;
  downloadName?: string;
};

let activeArtifactStreams = 0;
export function getActiveArtifactStreamCount() {
  return activeArtifactStreams;
}

function errorBody(message: string, code?: string) {
  return code ? { error: message, code } : { error: message };
}

function removeIfPresent(filePath: string) {
  try {
    fs.rmSync(filePath, { force: true });
  } catch {
    // Preserve the original persistence error. Recovery can safely retry UUID-named artifacts.
  }
}

function syncDirectory(directory: string) {
  if (process.platform === "win32") return;
  const descriptor = fs.openSync(directory, "r");
  try {
    fs.fsyncSync(descriptor);
  } finally {
    fs.closeSync(descriptor);
  }
}

export function writeArtifactAtomically(destination: string, bytes: Uint8Array) {
  const resolved = path.resolve(destination);
  const directory = path.dirname(resolved);
  fs.mkdirSync(directory, { recursive: true });
  if (fs.existsSync(resolved)) throw Object.assign(new Error("Artifact destination already exists."), { code: "ARTIFACT_ALREADY_EXISTS" });
  const temporary = path.join(directory, `.${path.basename(resolved)}.${crypto.randomUUID()}.tmp`);
  let descriptor: number | null = null;
  let destinationCreated = false;
  try {
    descriptor = fs.openSync(temporary, "wx", 0o600);
    fs.writeFileSync(descriptor, bytes);
    fs.fsyncSync(descriptor);
    fs.closeSync(descriptor);
    descriptor = null;
    fs.renameSync(temporary, resolved);
    destinationCreated = true;
    syncDirectory(directory);
  } catch (error) {
    if (descriptor !== null) {
      try {
        fs.closeSync(descriptor);
      } catch {
        // Preserve the write error.
      }
    }
    removeIfPresent(temporary);
    if (destinationCreated) {
      try {
        fs.rmSync(resolved, { force: true });
        syncDirectory(directory);
      } catch (cleanupError) {
        throw Object.assign(new AggregateError([error, cleanupError], "Artifact write failed and its destination could not be rolled back."), {
          code: "ARTIFACT_ROLLBACK_FAILED"
        });
      }
    }
    throw error;
  }
  return resolved;
}

export function writeArtifactAndPersist<T>(destination: string, bytes: Uint8Array, persist: () => T) {
  const resolved = writeArtifactAtomically(destination, bytes);
  try {
    return persist();
  } catch (error) {
    try {
      fs.rmSync(resolved, { force: true });
      syncDirectory(path.dirname(resolved));
    } catch (cleanupError) {
      throw Object.assign(new AggregateError([error, cleanupError], "Artifact database persistence failed and its file could not be rolled back."), {
        code: "ARTIFACT_ROLLBACK_FAILED"
      });
    }
    throw error;
  }
}

export function removeArtifact(destination: string) {
  removeIfPresent(path.resolve(destination));
}

function encodeRfc5987(value: string) {
  return encodeURIComponent(value).replace(/['()*]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
}

export function attachmentContentDisposition(filename: string) {
  const cleaned = Array.from(
    filename
      .normalize("NFC")
      .replace(/[\u0000-\u001f\u007f]/g, "")
      .replace(/[\\/]/g, "-")
      .replace(/"/g, "'")
      .trim()
  ).slice(0, 180).join("") || "download.pdf";
  const fallback = cleaned
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\x20-\x7e]/g, "_")
    .replace(/["\\]/g, "'");
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encodeRfc5987(cleaned)}`;
}

export function pipeArtifactStream(source: Readable, response: Response) {
  activeArtifactStreams += 1;
  let counted = true;
  const releaseCount = () => {
    if (!counted) return;
    counted = false;
    activeArtifactStreams -= 1;
  };
  const cleanupResponseListeners = () => {
    response.removeListener("close", onResponseClose);
    response.removeListener("finish", onResponseFinish);
  };
  const onResponseClose = () => {
    cleanupResponseListeners();
    source.destroy();
  };
  const onResponseFinish = () => cleanupResponseListeners();
  const onSourceClose = () => {
    releaseCount();
    cleanupResponseListeners();
    source.removeListener("error", onSourceError);
  };
  const onSourceError = (error: Error) => {
    releaseCount();
    cleanupResponseListeners();
    if (!response.headersSent && !response.writableEnded) {
      response.removeHeader("Content-Type");
      response.removeHeader("Content-Length");
      response.removeHeader("Content-Disposition");
      response.status(500).json({ error: "Unable to stream PDF artifact." });
    } else if (!response.writableEnded) {
      response.destroy(error);
    }
    source.destroy();
  };

  response.once("close", onResponseClose);
  response.once("finish", onResponseFinish);
  source.once("close", onSourceClose);
  source.once("error", onSourceError);
  source.pipe(response);
  return source;
}

function isInsideRoot(root: string, candidate: string) {
  const relative = path.relative(path.resolve(root), path.resolve(candidate));
  return Boolean(relative) && !relative.startsWith("..") && !path.isAbsolute(relative);
}

export function sendPdfArtifact(response: Response, filePath: string, allowedRoot: string, messages: PdfArtifactMessages = {}) {
  const resolved = path.resolve(filePath);
  const invalidPath = messages.invalidPath ?? "Invalid PDF storage path.";
  const missing = messages.missing ?? "Published PDF file missing.";
  const invalidPdf = messages.invalidPdf ?? "Published snapshot is not a valid PDF.";
  const permission = messages.permission ?? "Permission error reading published PDF.";
  const unavailable = messages.unavailable ?? "Unable to read published PDF.";
  if (!isInsideRoot(allowedRoot, resolved)) {
    return response.status(400).json(errorBody(invalidPath, messages.invalidPathCode));
  }

  let descriptor: number | null = null;
  try {
    const linkStat = fs.lstatSync(resolved);
    if (!linkStat.isFile() || linkStat.isSymbolicLink()) {
      return response.status(400).json(errorBody(invalidPath, messages.invalidPathCode));
    }
    descriptor = fs.openSync(resolved, "r");
    const stat = fs.fstatSync(descriptor);
    if (!stat.isFile() || stat.dev !== linkStat.dev || stat.ino !== linkStat.ino) {
      fs.closeSync(descriptor);
      descriptor = null;
      return response.status(400).json(errorBody(invalidPath, messages.invalidPathCode));
    }
    const header = Buffer.alloc(5);
    const bytesRead = fs.readSync(descriptor, header, 0, header.length, 0);
    if (bytesRead !== header.length || header.toString("utf8") !== "%PDF-") {
      fs.closeSync(descriptor);
      descriptor = null;
      return response.status(422).json(errorBody(invalidPdf, messages.invalidPdfCode));
    }
    response.setHeader("Content-Type", "application/pdf");
    response.setHeader("Content-Length", stat.size);
    response.setHeader("Cache-Control", "no-store, private");
    if (messages.downloadName) response.setHeader("Content-Disposition", attachmentContentDisposition(messages.downloadName));
    const stream = fs.createReadStream(resolved, { fd: descriptor, autoClose: true });
    descriptor = null;
    return pipeArtifactStream(stream, response);
  } catch (error) {
    if (descriptor !== null) {
      try {
        fs.closeSync(descriptor);
      } catch {
        // The original read error determines the response.
      }
    }
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return response.status(404).json(errorBody(missing, messages.missingCode));
    if (code === "EACCES" || code === "EPERM") return response.status(403).json({ error: permission });
    return response.status(500).json({ error: unavailable });
  }
}
