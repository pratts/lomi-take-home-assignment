import { useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useParams, useSearchParams } from "react-router-dom";
import { keys, useDocument, useRetry, useReview, useVersion, useVersionText } from "../api/hooks";
import { ApiError } from "../api/errors";
import { uploadNewVersion } from "../api/uploads";
import type { Value, VersionSummary } from "../api/types";
import { useAuth } from "../auth/AuthContext";
import { can } from "../auth/roles";
import { QueryError } from "../components/ErrorPage";
import { EvidenceText } from "../components/EvidenceText";
import { ProgressBar } from "../components/ProgressBar";
import { StatusBadge } from "../components/StatusBadge";
import { ValueCard } from "../components/ValueCard";
import { formatDate, TYPE_LABEL } from "../lib";

/** One line on what a new version inherited: the answer to "what do I need to look at?". */
export function ComparisonSummary({ values }: { values: Value[] }) {
  const linked = values.filter((v) => v.previous);
  if (linked.length === 0) return null;
  const no = linked[0].previous!.versionNo;
  const changed = linked.filter((v) => v.previous!.changed).length;
  const carried = linked.filter((v) => v.state === "carried_over").length;
  const again = linked.filter((v) => v.state === "pending" && !v.previous!.changed).length;
  const text =
    changed === 0 && carried === 0 && again > 0
      ? `Same text as v${no}. The values were copied, but they still need review.`
      : `Compared with v${no}: ${changed} changed, ${carried} carried over with their reviews kept${again > 0 ? `, ${again} unchanged but needing review again` : ""}.`;
  return (
    <p className="banner info comparison" role="status">
      {text}
    </p>
  );
}

export function DocumentDetailPage() {
  const { id = "" } = useParams();
  const [search, setSearch] = useSearchParams();
  const { user } = useAuth();
  const doc = useDocument(id);
  const olderId = search.get("version") ?? undefined;
  const current = doc.data?.currentVersion ?? null;
  const viewingOlder = Boolean(olderId && current && olderId !== current.id);
  const older = useVersion(viewingOlder ? olderId : undefined);

  const shown: VersionSummary | null = viewingOlder ? (older.data?.version ?? null) : current;
  const values: Value[] = viewingOlder ? (older.data?.values ?? []) : (doc.data?.values ?? []);
  const text = useVersionText(shown?.status === "extracted" ? shown.id : undefined);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = values.find((v) => v.id === selectedId) ?? null;

  const review = useReview(id);
  const retry = useRetry(id);

  // Changed values first: they are what the reviewer came for.
  const pending = useMemo(() => values.filter((v) => v.state === "pending").sort((a, b) => Number(b.previous?.changed ?? false) - Number(a.previous?.changed ?? false)), [values]);
  const carried = useMemo(() => values.filter((v) => v.state === "carried_over"), [values]);
  const reviewed = useMemo(() => values.filter((v) => v.state === "approved" || v.state === "corrected"), [values]);

  if (doc.isLoading) return <p className="center muted">Loading…</p>;
  if (doc.error) return <QueryError error={doc.error} onRetry={() => void doc.refetch()} />;
  if (!doc.data) return null;
  if (viewingOlder && older.error) return <QueryError error={older.error} onRetry={() => void older.refetch()} />;

  const d = doc.data;
  const canReview = can(user?.role, "review") && !viewingOlder && shown?.status === "extracted";
  const highlight = selected && selected.evidenceStart !== null && selected.evidenceEnd !== null ? { start: selected.evidenceStart, end: selected.evidenceEnd } : null;

  const card = (v: Value) => (
    <ValueCard key={v.id} value={v} canReview={canReview} selected={v.id === selectedId} onSelect={() => setSelectedId(v.id)} onReview={(request) => review.mutateAsync({ valueId: v.id, request })} />
  );

  return (
    <section>
      <div className="page-head">
        <div>
          <h1>{d.title}</h1>
          <p className="muted">
            {TYPE_LABEL[d.type]} · {d.liveVersionNo ? `live version: v${d.liveVersionNo}` : "not live yet — review every value to publish it"}
          </p>
        </div>
        {can(user?.role, "upload") && <NewVersionButton documentId={d.id} />}
      </div>

      {d.versions.length > 1 && (
        <nav className="versions" aria-label="Versions">
          {d.versions.map((v) => {
            const active = (viewingOlder ? olderId : current?.id) === v.id;
            return (
              <button key={v.id} type="button" className={active ? "tab active" : "tab"} aria-pressed={active} onClick={() => setSearch(v.id === current?.id ? {} : { version: v.id })}>
                v{v.versionNo}
                {v.isLive ? " · live" : v.isLatest ? " · latest" : ""}
              </button>
            );
          })}
        </nav>
      )}

      {shown && (
        <div className="status-line">
          <StatusBadge status={shown.status} />
          <span className="muted">
            {shown.filename} · uploaded {formatDate(shown.createdAt)}
          </span>
          {shown.status === "extracted" && <ProgressBar progress={shown.progress} />}
        </div>
      )}

      {viewingOlder && (
        <p className="banner info" role="status">
          You are looking at an older version. It is read-only; reviews now happen on the latest version.
        </p>
      )}
      {shown && (shown.status === "queued" || shown.status === "extracting" || shown.status === "awaiting_upload") && (
        <p className="banner info" role="status">
          {shown.status === "extracting" ? "Extracting values from the document…" : shown.status === "awaiting_upload" ? "Waiting for the upload to finish…" : "Waiting in the queue…"} This page updates by itself.
        </p>
      )}
      {shown?.status === "rejected" && (
        <p className="banner error" role="alert">
          This upload was rejected: {shown.error ?? "the file could not be used"}. Upload a new file.
        </p>
      )}
      {shown?.status === "failed" && (
        <div className="banner error" role="alert">
          <p>
            <strong>Extraction failed.</strong> {shown.error}
          </p>
          {can(user?.role, "retry") && !viewingOlder && (
            <>
              <button type="button" className="primary" disabled={retry.isPending} onClick={() => retry.mutate(shown.id)}>
                {retry.isPending ? "Retrying…" : "Retry extraction"}
              </button>
              {retry.error && <p className="form-error">{retry.error instanceof ApiError ? retry.error.message : "Could not retry."}</p>}
            </>
          )}
        </div>
      )}

      {shown?.status === "extracted" && <ComparisonSummary values={values} />}

      {shown?.status === "extracted" && (
        <div className="split">
          <div className="values">
            {pending.length > 0 && (
              <>
                <h2 className="section-title">Needs review ({pending.length})</h2>
                {pending.map(card)}
              </>
            )}
            {carried.length > 0 && (
              <>
                <h2 className="section-title">Carried over from the previous version ({carried.length})</h2>
                {carried.map(card)}
              </>
            )}
            {reviewed.length > 0 && (
              <>
                <h2 className="section-title">Reviewed ({reviewed.length})</h2>
                {reviewed.map(card)}
              </>
            )}
          </div>
          <aside className="source" aria-label="Source text">
            <h2 className="section-title">Source text</h2>
            {text.isLoading && <p className="muted">Loading text…</p>}
            {text.data?.text ? <EvidenceText text={text.data.text} highlight={highlight} /> : !text.isLoading && <p className="muted">Text not available.</p>}
            {!selected && <p className="muted">Select a value to see where it came from.</p>}
          </aside>
        </div>
      )}
    </section>
  );
}

function NewVersionButton({ documentId }: { documentId: string }) {
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onFile(file: File | undefined) {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      await uploadNewVersion(documentId, file);
      await Promise.all([qc.invalidateQueries({ queryKey: keys.document(documentId) }), qc.invalidateQueries({ queryKey: keys.documents })]);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Upload failed.");
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  }

  return (
    <div>
      <input ref={input} type="file" accept="application/pdf,.pdf" hidden onChange={(e) => void onFile(e.target.files?.[0])} aria-label="New version file" />
      <button type="button" disabled={busy} onClick={() => input.current?.click()}>
        {busy ? "Uploading…" : "Upload new version"}
      </button>
      {error && <p className="form-error">{error}</p>}
    </div>
  );
}
