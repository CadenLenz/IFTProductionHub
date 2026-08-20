import assert from "node:assert/strict";
import test from "node:test";
import {
  edgeAutoScrollDelta,
  hitTestSignaturePage,
  moveSignatureAcrossPages,
  nudgeSignaturePlacement,
  resizeSignaturePlacement
} from "./signaturePlacementGeometry";

const pages = [
  { pageIndex: 0, left: 20, top: 100, width: 600, height: 780 },
  { pageIndex: 1, left: 70, top: 920, width: 500, height: 700 },
  { pageIndex: 2, left: 10, top: 1660, width: 620, height: 420 }
];

test("hit testing examines first, middle, and final rendered pages", () => {
  assert.equal(hitTestSignaturePage(40, 120, pages)?.pageIndex, 0);
  assert.equal(hitTestSignaturePage(100, 1000, pages)?.pageIndex, 1);
  assert.equal(hitTestSignaturePage(300, 1800, pages)?.pageIndex, 2);
  assert.equal(hitTestSignaturePage(900, 120, pages), null);
});

test("cross-page dragging preserves the pointer grab offset", () => {
  const moved = moveSignatureAcrossPages({
    clientX: 250,
    clientY: 1100,
    pages,
    grabOffset: { x: 20, y: 8 },
    boxSize: { width: 125, height: 35 }
  });
  assert.deepEqual(moved && { pageIndex: moved.pageIndex, xRatio: moved.xRatio, yRatio: moved.yRatio }, {
    pageIndex: 1,
    xRatio: (250 - 70 - 20) / 500,
    yRatio: (1100 - 920 - 8) / 700
  });
});

test("cross-page dragging chooses the nearest page through inter-page gaps", () => {
  const moved = moveSignatureAcrossPages({
    clientX: 200,
    clientY: 900,
    pages,
    grabOffset: { x: 10, y: 10 },
    boxSize: { width: 100, height: 30 }
  });
  assert.equal(moved?.pageIndex, 1);
});

test("ResizeObserver measurements tightly resize and clamp placement", () => {
  assert.deepEqual(
    resizeSignaturePlacement({ pageIndex: 2, xRatio: 0.95, yRatio: 0.96, widthRatio: 0.2, heightRatio: 0.1 }, { width: 124, height: 42 }, pages[2]),
    { pageIndex: 2, xRatio: 0.8, yRatio: 0.9, widthRatio: 0.2, heightRatio: 0.1 }
  );
});

test("keyboard nudging and edge auto-scroll are bounded and deterministic", () => {
  const placement = { pageIndex: 0, xRatio: 0.1, yRatio: 0.1, widthRatio: 0.2, heightRatio: 0.1 };
  assert.equal(nudgeSignaturePlacement(placement, pages[0], "ArrowRight", false).xRatio, 0.1 + 8 / 600);
  assert.equal(nudgeSignaturePlacement(placement, pages[0], "ArrowUp", true).yRatio, Math.max(0, 0.1 - 24 / 780));
  assert.equal(edgeAutoScrollDelta(3, 800), -20);
  assert.equal(edgeAutoScrollDelta(797, 800), 20);
  assert.equal(edgeAutoScrollDelta(400, 800), 0);
});

test("normalized placement is invariant across zoom, resize, and device pixel ratio", () => {
  for (const zoom of [0.55, 1, 1.75, 2.5]) {
    for (const devicePixelRatio of [1, 1.25, 2, 3]) {
      const page = { pageIndex: 0, left: 30, top: 60, width: 612 * zoom, height: 792 * zoom };
      const moved = moveSignatureAcrossPages({
        clientX: page.left + 0.4 * page.width + 12 * zoom,
        clientY: page.top + 0.3 * page.height + 5 * zoom,
        pages: [page],
        grabOffset: { x: 12 * zoom, y: 5 * zoom },
        boxSize: { width: 120 * zoom, height: 28 * zoom }
      });
      assert.ok(moved, `zoom ${zoom}, DPR ${devicePixelRatio}`);
      assert.ok(Math.abs(moved.xRatio - 0.4) <= 1e-12);
      assert.ok(Math.abs(moved.yRatio - 0.3) <= 1e-12);
      assert.ok(Math.abs(moved.widthRatio - 120 / 612) <= 1e-12);
      assert.ok(Math.abs(moved.heightRatio - 28 / 792) <= 1e-12);
    }
  }
});
