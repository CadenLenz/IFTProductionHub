import assert from "node:assert/strict";
import test from "node:test";
import {
  SignatureGeometryError,
  pdfPointToDisplayedPoint,
  resolveSignatureGeometry,
  rotatedCropSize,
  type PdfCropBox,
  type SignatureTextMetrics
} from "./acknowledgementSignatureGeometry.js";

const cropBox: PdfCropBox = { x: 37, y: 53, width: 500, height: 700 };
const text: SignatureTextMetrics = { width: 120, ascent: 15, descent: 4 };

test("rotated CropBox dimensions are independent of MediaBox origin", () => {
  assert.deepEqual(rotatedCropSize(cropBox, 0), { width: 500, height: 700 });
  assert.deepEqual(rotatedCropSize(cropBox, 90), { width: 700, height: 500 });
  assert.deepEqual(rotatedCropSize(cropBox, 180), { width: 500, height: 700 });
  assert.deepEqual(rotatedCropSize(cropBox, 270), { width: 700, height: 500 });
});

for (const rotation of [0, 90, 180, 270] as const) {
  test(`top-left displayed CropBox ratios resolve exactly at ${rotation} degrees`, () => {
    const geometry = resolveSignatureGeometry({
      pageIndex: 1,
      xRatio: 0.1,
      yRatio: 0.2,
      fontSize: 18,
      cropBox,
      rotation,
      text,
      padding: 4
    });
    const expectedLeft = geometry.visibleWidth * 0.1;
    const expectedTop = geometry.visibleHeight * 0.2;
    const baseline = pdfPointToDisplayedPoint({ x: geometry.drawX, y: geometry.drawY }, cropBox, rotation);

    assert.ok(Math.abs(baseline.x - (expectedLeft + 4)) <= 1e-9);
    assert.ok(Math.abs(baseline.y - (expectedTop + 4 + text.ascent)) <= 1e-9);
    assert.ok(Math.abs(geometry.width - 128) <= 1e-9);
    assert.ok(Math.abs(geometry.height - 27) <= 1e-9);
    assert.ok(Math.abs(geometry.widthRatio - geometry.width / geometry.visibleWidth) <= 1e-12);
    assert.ok(Math.abs(geometry.heightRatio - geometry.height / geometry.visibleHeight) <= 1e-12);
    assert.equal(geometry.pageIndex, 1);
    assert.equal(geometry.pageNumber, 2);
  });
}

test("server-measured dimensions reject too-long and edge-overflow placements", () => {
  assert.throws(
    () => resolveSignatureGeometry({ pageIndex: 0, xRatio: 0, yRatio: 0, fontSize: 18, cropBox, rotation: 0, text: { ...text, width: 600 }, padding: 4 }),
    (error: unknown) => error instanceof SignatureGeometryError && error.code === "SIGNATURE_TEXT_DOES_NOT_FIT"
  );
  assert.throws(
    () => resolveSignatureGeometry({ pageIndex: 0, xRatio: 0.9, yRatio: 0, fontSize: 18, cropBox, rotation: 0, text, padding: 4 }),
    (error: unknown) => error instanceof SignatureGeometryError && error.code === "SIGNATURE_PLACEMENT_OUT_OF_BOUNDS"
  );
});

test("generated first, middle, and final-page fixtures stay within one PDF point", () => {
  const fixtures = [
    { pageIndex: 0, cropBox: { x: 0, y: 0, width: 612, height: 792 }, rotation: 0 as const, xRatio: 0.08, yRatio: 0.12, fontSize: 10, text: { width: 55, ascent: 8, descent: 2 } },
    { pageIndex: 1, cropBox: { x: 21, y: 34, width: 420, height: 640 }, rotation: 90 as const, xRatio: 0.31, yRatio: 0.44, fontSize: 22, text: { width: 174, ascent: 18, descent: 5 } },
    { pageIndex: 2, cropBox: { x: 73, y: 29, width: 760, height: 510 }, rotation: 270 as const, xRatio: 0.58, yRatio: 0.18, fontSize: 36, text: { width: 190, ascent: 29, descent: 8 } }
  ];

  for (const fixture of fixtures) {
    const geometry = resolveSignatureGeometry({ ...fixture, padding: 4 });
    const resolvedBaseline = pdfPointToDisplayedPoint({ x: geometry.drawX, y: geometry.drawY }, fixture.cropBox, fixture.rotation);
    const expectedX = geometry.visibleWidth * fixture.xRatio + 4;
    const expectedY = geometry.visibleHeight * fixture.yRatio + 4 + fixture.text.ascent;
    assert.ok(Math.abs(resolvedBaseline.x - expectedX) <= 1);
    assert.ok(Math.abs(resolvedBaseline.y - expectedY) <= 1);
  }
});
