export const maxViewerPdfBytes = 50 * 1024 * 1024;

function sizeError(limit: number) {
  return new Error(`The PDF exceeds the ${limit} byte viewer limit.`);
}

function abortError() {
  return new DOMException("The PDF request was aborted.", "AbortError");
}

export async function readBoundedPdfResponse(response: Response, limit = maxViewerPdfBytes, signal?: AbortSignal) {
  const declaredLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > limit) {
    await response.body?.cancel().catch(() => undefined);
    throw sizeError(limit);
  }
  if (signal?.aborted) {
    await response.body?.cancel().catch(() => undefined);
    throw abortError();
  }
  if (!response.body) return new Uint8Array();

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let rejectAborted!: (error: Error) => void;
  const aborted = new Promise<never>((_resolve, reject) => { rejectAborted = reject; });
  const onAbort = () => {
    rejectAborted(abortError());
    void reader.cancel().catch(() => undefined);
  };
  signal?.addEventListener("abort", onAbort, { once: true });

  try {
    while (true) {
      const result = await Promise.race([reader.read(), aborted]);
      if (result.done) break;
      total += result.value.byteLength;
      if (total > limit) {
        await reader.cancel().catch(() => undefined);
        throw sizeError(limit);
      }
      chunks.push(result.value);
    }
  } finally {
    signal?.removeEventListener("abort", onAbort);
    reader.releaseLock();
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}
