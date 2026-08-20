import { Component, type ErrorInfo, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  IconButton,
  Stack,
  TextField,
  Tooltip,
  Typography
} from "@mui/material";
import { Add, ChevronLeft, ChevronRight, FitScreen, Fullscreen, Home, Remove, RestartAlt, WidthFull } from "@mui/icons-material";
import { Document, Page, pdfjs } from "react-pdf";
import "react-pdf/dist/Page/TextLayer.css";
import "react-pdf/dist/Page/AnnotationLayer.css";
import type { Instruction, JobSession, Publication } from "../types/domain";
import { api } from "../services/api";
import { createSessionId } from "../utils/session";
import { formatDate } from "../utils/dateFormat";
import { readBoundedPdfResponse } from "./pdfResponse";
import { installPdfViewerFlushListeners } from "./pdfViewerLifecycle";

pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).toString();

interface Props {
  instruction: Instruction;
  publication: Publication | null;
  jobSession?: JobSession | null;
  flushSignal?: number;
  trackingPaused?: boolean;
  actions?: ReactNode;
  onReturnToSearch?: () => void;
  returnLabel?: string;
  productionExecutionHeader?: boolean;
}

interface BoundaryState {
  hasError: boolean;
}

class PdfViewerErrorBoundary extends Component<{ children: ReactNode }, BoundaryState> {
  state: BoundaryState = { hasError: false };

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("PDF viewer error", { message: error.message, stack: info.componentStack });
  }

  render() {
    if (this.state.hasError) {
      return <Alert severity="error">The PDF Viewer Encountered An Error. Refresh The Page Or Return To The Search Library.</Alert>;
    }
    return this.props.children;
  }
}

const inactivityTimeoutMs = 60_000;

type ViewMode = "fit-width" | "fit-page" | "custom";

function pageWidthForMode(mode: ViewMode, viewportWidth: number, zoom: number) {
  const baseWidth = Math.max(320, Math.min(1100, viewportWidth - 40));
  if (mode === "fit-page") return Math.max(280, Math.min(760, viewportWidth - 56)) * zoom;
  return baseWidth * zoom;
}

function supportsFullscreen(element: HTMLElement | null) {
  return Boolean(element?.requestFullscreen);
}

export function PdfInstructionViewer(props: Props) {
  return (
    <PdfViewerErrorBoundary>
      <PdfInstructionViewerInner {...props} />
    </PdfViewerErrorBoundary>
  );
}

function PdfInstructionViewerInner({ instruction, publication, jobSession, flushSignal = 0, trackingPaused = false, actions, onReturnToSearch, returnLabel, productionExecutionHeader = false }: Props) {
  const [pageCount, setPageCount] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);
  const [pageInput, setPageInput] = useState("1");
  const [zoom, setZoom] = useState(1);
  const [viewMode, setViewMode] = useState<ViewMode>("fit-width");
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [pdfBytes, setPdfBytes] = useState<Uint8Array | null>(null);
  const [viewportWidth, setViewportWidth] = useState(1000);
  const [visiblePages, setVisiblePages] = useState(new Set<number>([1]));
  const [clientTimingSessionId] = useState(() => createSessionId());
  const sequence = useRef(0);
  const viewerRef = useRef<HTMLDivElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const pageRefs = useRef(new Map<number, HTMLDivElement>());
  const intersectingPages = useRef(new Map<number, number>());
  const pageSeconds = useRef(new Map<number, number>());
  const lastTick = useRef(Date.now());
  const lastActivity = useRef(Date.now());
  const previousPage = useRef(1);
  const pdfUrl = publication?.snapshotUrl ?? instruction.publishedPdfUrl;
  const documentFile = useMemo(() => (pdfBytes ? { data: pdfBytes } : null), [pdfBytes]);
  const pageWidth = pageWidthForMode(viewMode, viewportWidth, zoom);

  async function flushTiming(page = currentPage, options?: { keepalive?: boolean }) {
    try {
      if (!jobSession || !publication || pageSeconds.current.size === 0) return;
      const activeSeconds = Math.floor(pageSeconds.current.get(page) ?? 0);
      if (activeSeconds <= 0) return;
      sequence.current += 1;
      const payload = {
        instructionId: instruction.id,
        publicationId: publication.id,
        pageNumber: page,
        clientTimingSessionId,
        sequence: sequence.current,
        cumulativeActiveSeconds: activeSeconds,
        viewedAt: new Date(lastActivity.current).toISOString()
      };
      if (options?.keepalive) {
        await api.recordJobTimingKeepalive(jobSession.id, payload);
      } else {
        await api.recordJobTiming(jobSession.id, payload);
      }
    } catch (error) {
      console.warn("Page timing update failed", error);
    }
  }

  async function flushAllTiming(options?: { keepalive?: boolean }) {
    for (const page of pageSeconds.current.keys()) {
      await flushTiming(page, options);
    }
  }

  function scrollToPage(page: number) {
    const next = Math.min(pageCount || 1, Math.max(1, page));
    const element = pageRefs.current.get(next);
    if (element) {
      element.scrollIntoView({ block: "start", behavior: "smooth" });
    }
    setCurrentPage(next);
    setPageInput(String(next));
  }

  function changePage(nextPage: number) {
    void flushTiming(currentPage);
    scrollToPage(nextPage);
  }

  useEffect(() => {
    const updateWidth = () => {
      setViewportWidth(viewerRef.current?.clientWidth ?? window.innerWidth);
    };
    updateWidth();
    window.addEventListener("resize", updateWidth);
    return () => window.removeEventListener("resize", updateWidth);
  }, []);

  useEffect(() => {
    if (!pdfUrl) {
      setPdfBytes(null);
      setPdfError(null);
      setPageCount(0);
      return;
    }

    const controller = new AbortController();
    setPdfBytes(null);
    setPdfError(null);
    setPageCount(0);
    setCurrentPage(1);
    setPageInput("1");
    setVisiblePages(new Set([1]));
    intersectingPages.current.clear();

    async function loadPdf() {
      try {
        const response = await fetch(pdfUrl!, {
          headers: { Accept: "application/pdf" },
          signal: controller.signal
        });

        if (!response.ok) {
          let detail = `The Backend Returned HTTP ${response.status}.`;
          const contentType = response.headers.get("content-type") ?? "";
          if (contentType.includes("application/json")) {
            const payload = await response.json() as { error?: string };
            if (payload.error) detail = payload.error;
          }
          throw new Error(detail);
        }

        const contentType = response.headers.get("content-type") ?? "";
        if (!contentType.includes("application/pdf")) {
          throw new Error(`The Backend Returned ${contentType || "An Unknown Content Type"} Instead Of application/pdf.`);
        }

        const bytes = await readBoundedPdfResponse(response, undefined, controller.signal);
        const header = new TextDecoder("ascii").decode(bytes.slice(0, 5));
        if (header !== "%PDF-") {
          throw new Error("The Published Snapshot Response Is Not A Valid PDF.");
        }

        setPdfBytes(bytes);
      } catch (error) {
        if (controller.signal.aborted) return;
        setPdfError(error instanceof Error ? error.message : "Unable To Load The Published PDF Snapshot.");
      }
    }

    void loadPdf();
    return () => controller.abort();
  }, [pdfUrl]);

  useEffect(() => {
    if (!pageCount) return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const page = Number((entry.target as HTMLElement).dataset.page);
          if (entry.isIntersecting) {
            intersectingPages.current.set(page, entry.intersectionRatio);
          } else {
            intersectingPages.current.delete(page);
          }
        }
        const visible = new Set(intersectingPages.current.keys());
        if (visible.size > 0) {
          setVisiblePages(visible);
          let bestPage = previousPage.current;
          let bestRatio = -1;
          for (const [page, ratio] of intersectingPages.current) {
            if (ratio > bestRatio) {
              bestRatio = ratio;
              bestPage = page;
            }
          }
          if (bestPage !== previousPage.current) {
            void flushTiming(previousPage.current);
            previousPage.current = bestPage;
            setCurrentPage(bestPage);
            setPageInput(String(bestPage));
            lastTick.current = Date.now();
          }
        }
      },
      { root: null, threshold: [0.25, 0.5, 0.75] }
    );
    pageRefs.current.forEach((element) => observer.observe(element));
    return () => {
      observer.disconnect();
      intersectingPages.current.clear();
    };
  }, [pageCount, jobSession?.id, publication?.id, instruction.id, clientTimingSessionId]);

  useEffect(() => {
    lastTick.current = Date.now();
    const markActive = () => {
      lastActivity.current = Date.now();
    };
    const events = ["mousemove", "mousedown", "keydown", "touchstart", "pointerdown", "wheel"];
    events.forEach((event) => window.addEventListener(event, markActive, { passive: true }));
    const interval = window.setInterval(() => {
      const now = Date.now();
      const elapsed = Math.max(0, (now - lastTick.current) / 1000);
      const active =
        Boolean(jobSession) &&
        jobSession?.status === "active" &&
        !trackingPaused &&
        Boolean(publication) &&
        pageCount > 0 &&
        !pdfError &&
        document.visibilityState === "visible" &&
        document.hasFocus() &&
        now - lastActivity.current < inactivityTimeoutMs;
      if (active) {
        pageSeconds.current.set(currentPage, (pageSeconds.current.get(currentPage) ?? 0) + elapsed);
      }
      lastTick.current = now;
    }, 5000);
    const heartbeat = window.setInterval(() => {
      if (jobSession?.status === "active" && document.visibilityState === "visible") {
        void api.heartbeatJob(jobSession.id).catch(() => undefined);
      }
    }, 30_000);
    const flush = () => {
      void flushAllTiming();
    };
    const flushKeepalive = () => {
      void flushAllTiming({ keepalive: true });
    };
    const removeFlushListeners = installPdfViewerFlushListeners({
      windowTarget: window,
      documentTarget: document,
      flush,
      flushKeepalive
    });
    return () => {
      events.forEach((event) => window.removeEventListener(event, markActive));
      window.clearInterval(interval);
      window.clearInterval(heartbeat);
      removeFlushListeners();
      flush();
    };
  }, [jobSession?.id, jobSession?.status, trackingPaused, publication?.id, pageCount, currentPage, clientTimingSessionId, pdfError]);

  useEffect(() => {
    if (flushSignal > 0) void flushAllTiming();
  }, [flushSignal]);

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.target instanceof HTMLInputElement) return;
      if (event.key === "ArrowLeft" || event.key === "PageUp") changePage(currentPage - 1);
      if (event.key === "ArrowRight" || event.key === "PageDown") changePage(currentPage + 1);
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [currentPage, pageCount]);

  function fitWidth() {
    setViewMode("fit-width");
    setZoom(1);
  }

  function fitPage() {
    setViewMode("fit-page");
    setZoom(1);
  }

  async function enterFullscreen() {
    try {
      if (supportsFullscreen(rootRef.current)) {
        await rootRef.current!.requestFullscreen();
      }
    } catch (error) {
      console.warn("Fullscreen request failed", error);
    }
  }

  if (!pdfUrl) {
    return (
      <Box sx={{ p: 3, bgcolor: "background.paper" }}>
        <Alert severity="warning">No Published PDF Exists For This Assembly.</Alert>
      </Box>
    );
  }

  return (
    <Box
      ref={rootRef}
      sx={{
        width: "100%",
        maxWidth: "100%",
        display: "grid",
        gap: 0,
        bgcolor: "#cfd6da",
        "&:fullscreen": {
          height: "100dvh",
          overflowY: "auto",
          overflowX: "hidden",
          alignContent: "start"
        }
      }}
    >
      <Stack
        className="no-print"
        direction="row"
        spacing={1}
        alignItems="center"
        sx={{
          px: { xs: 1, md: 1.5 },
          py: 0.75,
          bgcolor: "background.paper",
          borderBottom: "1px solid",
          borderColor: "divider",
          flexWrap: "wrap",
          overflowX: "visible",
          position: "sticky",
          top: 0,
          zIndex: "var(--z-sticky-content)"
        }}
      >
        <Button startIcon={<Home />} variant="outlined" onClick={onReturnToSearch}>{returnLabel ?? "Return To Search Library"}</Button>
        <Box sx={{ minWidth: 0, flex: "1 1 260px" }}>
          <Typography variant="h2">{instruction.title}</Typography>
          <Stack direction="row" spacing={0.5} alignItems="center" flexWrap="wrap">
            {!productionExecutionHeader && <Chip label={instruction.assemblyNumber} size="small" />}
            <Chip label={productionExecutionHeader ? `Rev ${publication?.formalRevision ?? instruction.formalRevision}` : `Revision: ${publication?.formalRevision ?? instruction.formalRevision}`} size="small" variant="outlined" />
            {!productionExecutionHeader && <Chip label={`Published: ${publication?.publishedAt ? formatDate(publication.publishedAt) : "Not Published"}`} size="small" variant="outlined" />}
          </Stack>
        </Box>
        {actions}
        <Tooltip title="Previous Page">
          <span><IconButton disabled={currentPage <= 1} onClick={() => changePage(currentPage - 1)}><ChevronLeft /></IconButton></span>
        </Tooltip>
        <TextField
          size="small"
          label="Page"
          value={pageInput}
          onChange={(event) => setPageInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") changePage(Number(pageInput));
          }}
          onBlur={() => setPageInput(String(currentPage))}
          sx={{ width: 86, flex: "0 0 auto" }}
        />
        <Typography>/ {pageCount || "-"}</Typography>
        <Tooltip title="Next Page">
          <span><IconButton disabled={pageCount === 0 || currentPage >= pageCount} onClick={() => changePage(currentPage + 1)}><ChevronRight /></IconButton></span>
        </Tooltip>
        <Tooltip title="Zoom Out"><IconButton onClick={() => { setViewMode("custom"); setZoom((value) => Math.max(0.55, value - 0.1)); }}><Remove /></IconButton></Tooltip>
        <Tooltip title="Zoom In"><IconButton onClick={() => { setViewMode("custom"); setZoom((value) => Math.min(2.5, value + 0.1)); }}><Add /></IconButton></Tooltip>
        <Tooltip title="Fit To Width"><IconButton onClick={fitWidth}><WidthFull /></IconButton></Tooltip>
        <Tooltip title="Fit Entire Page"><IconButton onClick={fitPage}><FitScreen /></IconButton></Tooltip>
        <Tooltip title="Reset Zoom"><IconButton onClick={fitWidth}><RestartAlt /></IconButton></Tooltip>
        <Tooltip title="Full Screen"><IconButton onClick={() => void enterFullscreen()}><Fullscreen /></IconButton></Tooltip>
      </Stack>

      <Box
        ref={viewerRef}
        sx={{
          width: "100%",
          maxWidth: "100%",
          overflow: "visible",
          px: { xs: 1, md: 3 },
          py: 2,
          bgcolor: "#cfd6da"
        }}
      >
        {pdfError && <Alert severity="error" sx={{ mb: 2 }}>{pdfError}</Alert>}
        {!documentFile && !pdfError && (
          <Stack alignItems="center" justifyContent="center" sx={{ height: "60vh" }}>
            <CircularProgress />
            <Typography sx={{ mt: 2 }}>Loading Instruction...</Typography>
          </Stack>
        )}
        {documentFile && (
          <Document
            file={documentFile}
            onLoadSuccess={({ numPages }) => {
              setPdfError(null);
              setPageCount(numPages);
              setCurrentPage(1);
              setPageInput("1");
              setVisiblePages(new Set([1, 2]));
            }}
            onLoadError={(error) => {
              setPdfError(error instanceof Error ? error.message : "Unable To Render The Published PDF Snapshot.");
              setPageCount(0);
            }}
            loading={null}
          >
            {Array.from({ length: pageCount || 0 }, (_value, index) => {
              const page = index + 1;
              const shouldRender = visiblePages.has(page) || visiblePages.has(page - 1) || visiblePages.has(page + 1);
              return (
                <Box
                  key={page}
                  data-page={page}
                  ref={(element: HTMLDivElement | null) => {
                    if (element) pageRefs.current.set(page, element);
                    else pageRefs.current.delete(page);
                  }}
                  sx={{
                    width: "100%",
                    maxWidth: "100%",
                    minHeight: shouldRender ? "auto" : Math.round(pageWidth * 1.3),
                    display: "flex",
                    justifyContent: "center",
                    mb: 2.5
                  }}
                >
                  {shouldRender ? (
                    <Page
                      className="pdf-page"
                      pageNumber={page}
                      width={pageWidth}
                      renderAnnotationLayer
                      renderTextLayer
                      loading={<Box sx={{ width: "100%", maxWidth: pageWidth, height: Math.round(pageWidth * 1.3), bgcolor: "background.paper" }} />}
                    />
                  ) : (
                    <Box sx={{ width: "100%", maxWidth: pageWidth, height: Math.round(pageWidth * 1.3), bgcolor: "rgba(255,255,255,0.65)" }} />
                  )}
                </Box>
              );
            })}
          </Document>
        )}
      </Box>
    </Box>
  );
}
