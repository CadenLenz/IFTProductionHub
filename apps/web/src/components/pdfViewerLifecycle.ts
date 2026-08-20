export function installPdfViewerFlushListeners(input: {
  windowTarget: Pick<Window, "addEventListener" | "removeEventListener">;
  documentTarget: Pick<Document, "addEventListener" | "removeEventListener">;
  flush: () => void;
  flushKeepalive: () => void;
}) {
  input.documentTarget.addEventListener("visibilitychange", input.flush);
  input.windowTarget.addEventListener("blur", input.flush);
  input.windowTarget.addEventListener("beforeunload", input.flushKeepalive);
  return () => {
    input.documentTarget.removeEventListener("visibilitychange", input.flush);
    input.windowTarget.removeEventListener("blur", input.flush);
    input.windowTarget.removeEventListener("beforeunload", input.flushKeepalive);
  };
}
