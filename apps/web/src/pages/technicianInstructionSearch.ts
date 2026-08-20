export type InstructionSearchResult = {
  id: string;
  label: string;
  assemblyNumber: string;
  title: string;
  workOrderNumber: string | null;
  jobId: string | null;
};

type SearchResponse = {
  data?: Array<{ assemblyNumber: string; title: string; workOrderNumber: string | null; jobId?: string | null }>;
  error?: string;
};

type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export function canExecuteTechnicianWorkflow(role: string | undefined) {
  return role === "technician" || role === "core_technician";
}

export async function searchTechnicianInstructions(search: string, apiBaseUrl: string, fetchImpl: FetchLike = globalThis.fetch) {
  const response = await fetchImpl(`${apiBaseUrl}/technician/instructions/search?search=${encodeURIComponent(search.trim())}`, {
    headers: { Accept: "application/json" },
    credentials: "include"
  });
  const payload = await response.json() as SearchResponse;
  if (!response.ok) throw new Error(payload.error ?? "Unable to search work instructions.");
  return (payload.data ?? []).map((item) => ({
    id: item.assemblyNumber,
    label: `${item.assemblyNumber} - ${item.title}`,
    ...item,
    jobId: item.jobId ?? null
  } satisfies InstructionSearchResult));
}

export function instructionOriginFromSearch(search: string) {
  return new URLSearchParams(search).get("from") === "production" ? "production" : null;
}

export function instructionViewerHref(assemblyNumber: string, origin: string | null = null) {
  return `/instructions/${encodeURIComponent(assemblyNumber)}${origin === "production" ? "?from=production" : ""}`;
}

export function instructionReturnHref(origin: string | null) {
  return origin === "production" ? "/production" : "/";
}

export function instructionReturnLabel(origin: string | null) {
  return origin === "production" ? "Return to Production" : "Return To Search Library";
}
