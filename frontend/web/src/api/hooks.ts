import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./client";
import type { DocumentDetail, DocumentList, ReviewRequest, ReviewResponse, VersionDetail, VersionStatus } from "./types";

/** How often to re-check while something is still being worked on. Idle screens do not poll. */
export const POLL_MS = 3000;

const IN_FLIGHT: VersionStatus[] = ["awaiting_upload", "queued", "extracting"];
export const isInFlight = (status: VersionStatus | undefined): boolean => status !== undefined && IN_FLIGHT.includes(status);

export const keys = {
  documents: ["documents"] as const,
  document: (id: string) => ["document", id] as const,
  version: (id: string) => ["version", id] as const,
  text: (id: string) => ["version-text", id] as const,
};

/** Polling is on only while some document is queued or extracting; the screen is otherwise quiet. */
export function listPollInterval(data: DocumentList | undefined): number | false {
  return data?.items.some((d) => isInFlight(d.currentVersion?.status)) ? POLL_MS : false;
}

export function useDocuments() {
  return useQuery({ queryKey: keys.documents, queryFn: () => api<DocumentList>("/documents?limit=200"), refetchInterval: (q) => listPollInterval(q.state.data) });
}

export function useDocument(id: string) {
  return useQuery({
    queryKey: keys.document(id),
    queryFn: () => api<DocumentDetail>(`/documents/${encodeURIComponent(id)}`),
    refetchInterval: (q) => (isInFlight(q.state.data?.currentVersion?.status) ? POLL_MS : false),
  });
}

/** An older version, read-only. */
export function useVersion(id: string | undefined) {
  return useQuery({ queryKey: keys.version(id ?? ""), queryFn: () => api<VersionDetail>(`/versions/${id}`), enabled: Boolean(id) });
}

export function useVersionText(id: string | undefined) {
  return useQuery({ queryKey: keys.text(id ?? ""), queryFn: () => api<{ versionId: string; text: string | null }>(`/versions/${id}/text`), enabled: Boolean(id), staleTime: Infinity });
}

export function useReview(documentId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ valueId, request }: { valueId: string; request: ReviewRequest }) => api<ReviewResponse>(`/values/${valueId}/review`, { method: "POST", body: request }),
    onSuccess: () => Promise.all([qc.invalidateQueries({ queryKey: keys.document(documentId) }), qc.invalidateQueries({ queryKey: keys.documents })]),
  });
}

export function useRetry(documentId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (versionId: string) => api(`/versions/${versionId}/retry`, { method: "POST" }),
    onSuccess: () => Promise.all([qc.invalidateQueries({ queryKey: keys.document(documentId) }), qc.invalidateQueries({ queryKey: keys.documents })]),
  });
}
