import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { degrees, PDFDocument } from "pdf-lib";
import {
  SIGNATURE_FONT_SHA256,
  createSignedAcknowledgementPdf,
  signatureFontBytes
} from "./acknowledgementSignaturePdf.js";

function checksum(bytes: Uint8Array) {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

function popplerExecutable() {
  if (process.platform !== "win32") return "pdftoppm";
  const located = spawnSync("where.exe", ["pdftoppm"], { encoding: "utf8" }).stdout.split(/\r?\n/).find(Boolean);
  if (!located) return "pdftoppm";
  if (!located.toLowerCase().endsWith(".cmd")) return located;
  const nativeExecutable = path.resolve(path.dirname(located), "../../native/poppler/Library/bin/pdftoppm.exe");
  return fs.existsSync(nativeExecutable) ? nativeExecutable : located;
}

async function blankFixture() {
  const pdf = await PDFDocument.create();
  const pages = [
    { media: [700, 850] as [number, number], crop: { x: 31, y: 29, width: 612, height: 792 }, rotation: 0 },
    { media: [700, 900] as [number, number], crop: { x: 47, y: 61, width: 500, height: 700 }, rotation: 90 },
    { media: [900, 700] as [number, number], crop: { x: 73, y: 41, width: 760, height: 510 }, rotation: 270 }
  ];
  for (const fixture of pages) {
    const page = pdf.addPage(fixture.media);
    page.setCropBox(fixture.crop.x, fixture.crop.y, fixture.crop.width, fixture.crop.height);
    page.setRotation(degrees(fixture.rotation));
  }
  return { bytes: Buffer.from(await pdf.save()), pages };
}

function ppmBounds(buffer: Buffer) {
  let cursor = 0;
  const token = () => {
    while (cursor < buffer.length) {
      if (buffer[cursor] === 35) while (cursor < buffer.length && buffer[cursor] !== 10) cursor += 1;
      if (buffer[cursor] > 32) break;
      cursor += 1;
    }
    const start = cursor;
    while (cursor < buffer.length && buffer[cursor] > 32) cursor += 1;
    return buffer.subarray(start, cursor).toString("ascii");
  };
  assert.equal(token(), "P6");
  const width = Number(token());
  const height = Number(token());
  assert.equal(Number(token()), 255);
  while (buffer[cursor] <= 32) cursor += 1;
  const pixels = buffer.subarray(cursor);
  let left = width;
  let top = height;
  let right = -1;
  let bottom = -1;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * 3;
      if (pixels[offset] < 235 || pixels[offset + 1] < 235 || pixels[offset + 2] < 235) {
        left = Math.min(left, x);
        top = Math.min(top, y);
        right = Math.max(right, x);
        bottom = Math.max(bottom, y);
      }
    }
  }
  return { width, height, left, top, right, bottom };
}

test("the approved Liberation Sans bytes are stable", () => {
  assert.equal(SIGNATURE_FONT_SHA256, "f8ace1f892b2bd9dc1792ba7f097fa7588f84fed48321480e04de5390828221f");
  assert.equal(checksum(signatureFontBytes()), SIGNATURE_FONT_SHA256);
});

test("server-authoritative measurement ignores supplied client dimensions", async () => {
  const fixture = await blankFixture();
  const base = { originalPdfBytes: fixture.bytes, typedName: "Ada Lovelace", pageIndex: 1, xRatio: 0.15, yRatio: 0.2, fontSize: 18 };
  const first = await createSignedAcknowledgementPdf({ ...base, clientWidthRatio: 0.01, clientHeightRatio: 0.99 });
  const second = await createSignedAcknowledgementPdf({ ...base, clientWidthRatio: 0.9, clientHeightRatio: 0.01 });
  assert.equal(first.placement.width, second.placement.width);
  assert.equal(first.placement.height, second.placement.height);
  assert.equal(first.placement.widthRatio, second.placement.widthRatio);
  assert.equal(first.placement.heightRatio, second.placement.heightRatio);
});

test("generated first, middle, and final page rasters preserve preview placement", async (t) => {
  const executable = popplerExecutable();
  const probe = spawnSync(executable, ["-h"], { encoding: "utf8" });
  if (probe.error || probe.status === 127) return t.skip("Poppler is unavailable");
  const fixture = await blankFixture();
  const cases = [
    { pageIndex: 0, typedName: "Li", fontSize: 10, xRatio: 0.08, yRatio: 0.11 },
    { pageIndex: 1, typedName: "Jordan Manufacturing", fontSize: 22, xRatio: 0.21, yRatio: 0.35 },
    { pageIndex: 2, typedName: "M. Rivera", fontSize: 36, xRatio: 0.48, yRatio: 0.14 }
  ];
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-signature-raster-"));
  try {
    for (const item of cases) {
      const signed = await createSignedAcknowledgementPdf({ originalPdfBytes: fixture.bytes, ...item });
      const pdfPath = path.join(tempDir, `page-${item.pageIndex}.pdf`);
      const prefix = path.join(tempDir, `page-${item.pageIndex}`);
      fs.writeFileSync(pdfPath, signed.signedPdfBytes);
      const rendered = spawnSync(executable, ["-f", String(item.pageIndex + 1), "-l", String(item.pageIndex + 1), "-singlefile", "-cropbox", "-r", "72", pdfPath, prefix], { encoding: "utf8" });
      assert.equal(rendered.status, 0, rendered.stderr);
      const bounds = ppmBounds(fs.readFileSync(`${prefix}.ppm`));
      assert.ok(Math.abs(bounds.width - signed.placement.visibleWidth) <= 1);
      assert.ok(Math.abs(bounds.height - signed.placement.visibleHeight) <= 1);
      const expectedLeft = signed.placement.xRatio * signed.placement.visibleWidth;
      const expectedTop = signed.placement.yRatio * signed.placement.visibleHeight;
      assert.ok(bounds.left >= Math.floor(expectedLeft + signed.placement.padding) - 1);
      assert.ok(bounds.right <= Math.ceil(expectedLeft + signed.placement.width - signed.placement.padding) + 1);
      assert.ok(bounds.top >= Math.floor(expectedTop + signed.placement.padding) - 1);
      assert.ok(bounds.bottom <= Math.ceil(expectedTop + signed.placement.height - signed.placement.padding) + 1);
    }
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test("rotation 180 honors a non-zero CropBox origin", async () => {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([800, 900]);
  page.setCropBox(51, 83, 620, 730);
  page.setRotation(degrees(180));
  const signed = await createSignedAcknowledgementPdf({
    originalPdfBytes: Buffer.from(await pdf.save()),
    typedName: "Rotation 180",
    pageIndex: 0,
    xRatio: 0.23,
    yRatio: 0.31,
    fontSize: 18
  });
  assert.equal(signed.placement.rotationAngle, 180);
  assert.equal(signed.placement.visibleWidth, 620);
  assert.equal(signed.placement.visibleHeight, 730);
});
