export type SignaturePlacement = {
  pageIndex: number;
  xRatio: number;
  yRatio: number;
  widthRatio: number;
  heightRatio: number;
};

export type RenderedSignaturePage = {
  pageIndex: number;
  left: number;
  top: number;
  width: number;
  height: number;
};

function distanceFromPage(clientX: number, clientY: number, page: RenderedSignaturePage) {
  const dx = clientX < page.left ? page.left - clientX : clientX > page.left + page.width ? clientX - page.left - page.width : 0;
  const dy = clientY < page.top ? page.top - clientY : clientY > page.top + page.height ? clientY - page.top - page.height : 0;
  return Math.hypot(dx, dy);
}

export function hitTestSignaturePage(clientX: number, clientY: number, pages: readonly RenderedSignaturePage[]) {
  return pages.find((page) => clientX >= page.left && clientX <= page.left + page.width && clientY >= page.top && clientY <= page.top + page.height) ?? null;
}

function nearestSignaturePage(clientX: number, clientY: number, pages: readonly RenderedSignaturePage[]) {
  let nearest: RenderedSignaturePage | null = null;
  let nearestDistance = Number.POSITIVE_INFINITY;
  for (const page of pages) {
    const distance = distanceFromPage(clientX, clientY, page);
    if (distance <= nearestDistance) {
      nearest = page;
      nearestDistance = distance;
    }
  }
  return nearest;
}

export function moveSignatureAcrossPages(input: {
  clientX: number;
  clientY: number;
  pages: readonly RenderedSignaturePage[];
  grabOffset: { x: number; y: number };
  boxSize: { width: number; height: number };
}): SignaturePlacement | null {
  const page = hitTestSignaturePage(input.clientX, input.clientY, input.pages) ?? nearestSignaturePage(input.clientX, input.clientY, input.pages);
  if (!page || page.width <= 0 || page.height <= 0) return null;
  const widthRatio = Math.min(1, Math.max(0, input.boxSize.width / page.width));
  const heightRatio = Math.min(1, Math.max(0, input.boxSize.height / page.height));
  const xRatio = (input.clientX - page.left - input.grabOffset.x) / page.width;
  const yRatio = (input.clientY - page.top - input.grabOffset.y) / page.height;
  return {
    pageIndex: page.pageIndex,
    xRatio: Math.max(0, Math.min(1 - widthRatio, xRatio)),
    yRatio: Math.max(0, Math.min(1 - heightRatio, yRatio)),
    widthRatio,
    heightRatio
  };
}

export function resizeSignaturePlacement(placement: SignaturePlacement, boxSize: { width: number; height: number }, page: RenderedSignaturePage): SignaturePlacement {
  if (page.width <= 0 || page.height <= 0) return placement;
  const widthRatio = Math.min(1, Math.max(0, boxSize.width / page.width));
  const heightRatio = Math.min(1, Math.max(0, boxSize.height / page.height));
  return {
    ...placement,
    widthRatio,
    heightRatio,
    xRatio: Math.max(0, Math.min(1 - widthRatio, placement.xRatio)),
    yRatio: Math.max(0, Math.min(1 - heightRatio, placement.yRatio))
  };
}

export function nudgeSignaturePlacement(placement: SignaturePlacement, page: RenderedSignaturePage, key: string, coarse: boolean): SignaturePlacement {
  const pixels = coarse ? 24 : 8;
  const dx = key === "ArrowRight" ? pixels / page.width : key === "ArrowLeft" ? -pixels / page.width : 0;
  const dy = key === "ArrowDown" ? pixels / page.height : key === "ArrowUp" ? -pixels / page.height : 0;
  return {
    ...placement,
    xRatio: Math.max(0, Math.min(1 - placement.widthRatio, placement.xRatio + dx)),
    yRatio: Math.max(0, Math.min(1 - placement.heightRatio, placement.yRatio + dy))
  };
}

export function edgeAutoScrollDelta(clientY: number, viewportHeight: number) {
  const edge = 56;
  if (clientY < edge) return -20;
  if (clientY > viewportHeight - edge) return 20;
  return 0;
}
