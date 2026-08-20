import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import fontkit from "@pdf-lib/fontkit";
import { degrees, PDFDocument, rgb } from "pdf-lib";
import { resolveSignatureGeometry } from "./acknowledgementSignatureGeometry.js";
const moduleDirectory = path.dirname(fileURLToPath(import.meta.url));
const signatureFontCandidates = [
  path.resolve(moduleDirectory, "../../assets/signature/LiberationSans-Regular.ttf"),
  path.resolve(moduleDirectory, "../../../assets/signature/LiberationSans-Regular.ttf"),
  path.resolve(process.cwd(), "assets/signature/LiberationSans-Regular.ttf"),
  path.resolve(process.cwd(), "apps/api/assets/signature/LiberationSans-Regular.ttf")
];

export const SIGNATURE_FONT_SHA256 = "f8ace1f892b2bd9dc1792ba7f097fa7588f84fed48321480e04de5390828221f";
export const SIGNATURE_FONT_FAMILY = "MWI Acknowledgement Signature";
export const SIGNATURE_PADDING_POINTS = 4;
export const SIGNATURE_LINE_HEIGHT = 2288 / 2048;

let cachedFontBytes: Buffer | null = null;
let cachedFont: fontkit.Font | null = null;

export function signatureFontBytes() {
  if (cachedFontBytes) return cachedFontBytes;
  const fontPath = signatureFontCandidates.find((candidate) => fs.existsSync(candidate));
  if (!fontPath) throw Object.assign(new Error("The approved acknowledgement signature font is unavailable."), { status: 500, code: "SIGNATURE_FONT_MISSING" });
  const bytes = fs.readFileSync(fontPath);
  const actualChecksum = crypto.createHash("sha256").update(bytes).digest("hex");
  if (actualChecksum !== SIGNATURE_FONT_SHA256) {
    throw Object.assign(new Error("The approved acknowledgement signature font failed integrity validation."), { status: 500, code: "SIGNATURE_FONT_INVALID" });
  }
  cachedFontBytes = bytes;
  return bytes;
}

function signatureFont() {
  cachedFont ??= fontkit.create(signatureFontBytes());
  return cachedFont;
}

export function measureSignatureText(typedName: string, fontSize: number) {
  const normalizedName = typedName.trim();
  if (!normalizedName) throw Object.assign(new Error("Typed name is required."), { status: 400, code: "SIGNATURE_NAME_REQUIRED" });
  const font = signatureFont();
  const supported = new Set(font.characterSet);
  const unsupported = Array.from(normalizedName).find((character) => !supported.has(character.codePointAt(0)!));
  if (unsupported) {
    throw Object.assign(new Error("Typed name contains a character that the approved signature font cannot render."), { status: 400, code: "SIGNATURE_CHARACTER_UNSUPPORTED" });
  }
  return {
    normalizedName,
    width: font.layout(normalizedName).advanceWidth / font.unitsPerEm * fontSize,
    ascent: font.ascent / font.unitsPerEm * fontSize,
    descent: Math.abs(font.descent) / font.unitsPerEm * fontSize
  };
}

export async function createSignedAcknowledgementPdf(input: {
  originalPdfBytes: Uint8Array;
  typedName: string;
  pageIndex: number;
  xRatio: number;
  yRatio: number;
  fontSize: number;
  clientWidthRatio?: number;
  clientHeightRatio?: number;
}) {
  const pdf = await PDFDocument.load(input.originalPdfBytes);
  const pages = pdf.getPages();
  if (pages.length === 0) throw Object.assign(new Error("Original PDF has no pages."), { status: 422, code: "INVALID_PDF" });
  if (!Number.isInteger(input.pageIndex) || input.pageIndex < 0 || input.pageIndex >= pages.length) {
    throw Object.assign(new Error("Signature page index is outside the PDF page range."), { status: 400, code: "SIGNATURE_PLACEMENT_OUT_OF_BOUNDS" });
  }

  const page = pages[input.pageIndex];
  const cropBox = page.getCropBox();
  const text = measureSignatureText(input.typedName, input.fontSize);
  const placement = resolveSignatureGeometry({
    pageIndex: input.pageIndex,
    xRatio: input.xRatio,
    yRatio: input.yRatio,
    fontSize: input.fontSize,
    cropBox,
    rotation: page.getRotation().angle,
    text,
    padding: SIGNATURE_PADDING_POINTS
  });

  pdf.registerFontkit(fontkit);
  const font = await pdf.embedFont(signatureFontBytes(), { subset: false });
  const encodedSignatureText = font.encodeText(text.normalizedName).toString();
  page.drawText(text.normalizedName, {
    x: placement.drawX,
    y: placement.drawY,
    size: input.fontSize,
    font,
    color: rgb(0, 0, 0),
    rotate: degrees(placement.rotationAngle)
  });
  const signedPdfBytes = Buffer.from(await pdf.save({ useObjectStreams: false }));
  return { signedPdfBytes, placement, encodedSignatureText, pageCount: pages.length, typedName: text.normalizedName };
}
