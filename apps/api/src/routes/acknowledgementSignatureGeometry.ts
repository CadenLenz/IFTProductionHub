export type PdfCropBox = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type SignatureTextMetrics = {
  width: number;
  ascent: number;
  descent: number;
};

export type QuarterTurn = 0 | 90 | 180 | 270;

export class SignatureGeometryError extends Error {
  readonly status = 400;

  constructor(message: string, readonly code: "SIGNATURE_TEXT_DOES_NOT_FIT" | "SIGNATURE_PLACEMENT_OUT_OF_BOUNDS") {
    super(message);
    this.name = "SignatureGeometryError";
  }
}

export function normalizeQuarterTurn(angle: number): QuarterTurn {
  const normalized = ((angle % 360) + 360) % 360;
  if (normalized !== 0 && normalized !== 90 && normalized !== 180 && normalized !== 270) {
    throw new SignatureGeometryError("The selected PDF page has an unsupported rotation.", "SIGNATURE_PLACEMENT_OUT_OF_BOUNDS");
  }
  return normalized;
}

export function rotatedCropSize(cropBox: PdfCropBox, rotation: number) {
  const normalized = normalizeQuarterTurn(rotation);
  return normalized === 90 || normalized === 270
    ? { width: cropBox.height, height: cropBox.width }
    : { width: cropBox.width, height: cropBox.height };
}

export function displayedPointToPdfPoint(point: { x: number; y: number }, cropBox: PdfCropBox, rotation: number) {
  const normalized = normalizeQuarterTurn(rotation);
  if (normalized === 90) return { x: cropBox.x + point.y, y: cropBox.y + point.x };
  if (normalized === 180) return { x: cropBox.x + cropBox.width - point.x, y: cropBox.y + point.y };
  if (normalized === 270) return { x: cropBox.x + cropBox.width - point.y, y: cropBox.y + cropBox.height - point.x };
  return { x: cropBox.x + point.x, y: cropBox.y + cropBox.height - point.y };
}

export function pdfPointToDisplayedPoint(point: { x: number; y: number }, cropBox: PdfCropBox, rotation: number) {
  const normalized = normalizeQuarterTurn(rotation);
  if (normalized === 90) return { x: point.y - cropBox.y, y: point.x - cropBox.x };
  if (normalized === 180) return { x: cropBox.x + cropBox.width - point.x, y: point.y - cropBox.y };
  if (normalized === 270) return { x: cropBox.y + cropBox.height - point.y, y: cropBox.x + cropBox.width - point.x };
  return { x: point.x - cropBox.x, y: cropBox.y + cropBox.height - point.y };
}

export function resolveSignatureGeometry(input: {
  pageIndex: number;
  xRatio: number;
  yRatio: number;
  fontSize: number;
  cropBox: PdfCropBox;
  rotation: number;
  text: SignatureTextMetrics;
  padding: number;
}) {
  const rotationAngle = normalizeQuarterTurn(input.rotation);
  const { width: visibleWidth, height: visibleHeight } = rotatedCropSize(input.cropBox, rotationAngle);
  const width = input.text.width + input.padding * 2;
  const height = input.text.ascent + input.text.descent + input.padding * 2;
  const values = [input.pageIndex, input.xRatio, input.yRatio, input.fontSize, visibleWidth, visibleHeight, width, height];
  if (!values.every(Number.isFinite) || !Number.isInteger(input.pageIndex) || input.pageIndex < 0 || input.xRatio < 0 || input.yRatio < 0 || input.xRatio > 1 || input.yRatio > 1) {
    throw new SignatureGeometryError("Signature placement is outside the selected PDF page.", "SIGNATURE_PLACEMENT_OUT_OF_BOUNDS");
  }
  if (width <= 0 || height <= 0 || width > visibleWidth + 0.001 || height > visibleHeight + 0.001) {
    throw new SignatureGeometryError("The typed signature is too large to fit on the selected PDF page.", "SIGNATURE_TEXT_DOES_NOT_FIT");
  }

  const widthRatio = width / visibleWidth;
  const heightRatio = height / visibleHeight;
  if (input.xRatio + widthRatio > 1.001 || input.yRatio + heightRatio > 1.001) {
    throw new SignatureGeometryError("Signature placement is outside the selected PDF page.", "SIGNATURE_PLACEMENT_OUT_OF_BOUNDS");
  }

  const left = input.xRatio * visibleWidth;
  const top = input.yRatio * visibleHeight;
  const baseline = displayedPointToPdfPoint(
    { x: left + input.padding, y: top + input.padding + input.text.ascent },
    input.cropBox,
    rotationAngle
  );

  return {
    pageNumber: input.pageIndex + 1,
    pageIndex: input.pageIndex,
    x: baseline.x,
    y: baseline.y,
    drawX: baseline.x,
    drawY: baseline.y,
    width,
    height,
    xRatio: input.xRatio,
    yRatio: input.yRatio,
    widthRatio,
    heightRatio,
    rotationAngle,
    fontSize: input.fontSize,
    visibleWidth,
    visibleHeight,
    padding: input.padding,
    textWidth: input.text.width,
    textAscent: input.text.ascent,
    textDescent: input.text.descent
  };
}
