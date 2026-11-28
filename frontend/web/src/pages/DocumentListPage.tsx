import { useMemo } from "react";
import { Link } from "react-router-dom";
import { useDocuments } from "../api/hooks";
import { useAuth } from "../auth/AuthContext";
import { can } from "../auth/roles";
import { QueryError } from "../components/ErrorPage";
import { ProgressBar } from "../components/ProgressBar";
import { StatusBadge } from "../components/StatusBadge";
import { attentionOf, byAttention, formatDate, TYPE_LABEL, type Attention } from "../lib";

const SUMMARY: Array<[Attention, (n: number) => string]> = [
  ["review", (n) => `${n} to review`],
  ["failed", (n) => `${n} failed`],
  ["processing", (n) => `${n} processing`],
  ["done", (n) => `${n} fully reviewed`],
];

export function DocumentListPage() {
  const { user } = useAuth();
  const { data, error, isLoading, refetch } = useDocuments();
  const docs = useMemo(() => [...(data?.items ?? [])].sort(byAttention), [data]);

  const counts = useMemo(() => {
    const c: Record<Attention, number> = { review: 0, failed: 0, processing: 0, done: 0, other: 0 };
    for (const d of docs) c[attentionOf(d)]++;
    return c;
  }, [docs]);

  if (isLoading) return <p className="center muted">Loading documents…</p>;
  if (error) return <QueryError error={error} onRetry={() => void refetch()} />;

  return (
    <section>
      <div className="page-head">
        <h1>Documents</h1>
        {can(user?.role, "upload") && (
          <Link to="/upload" className="button primary">
            Upload document
          </Link>
        )}
      </div>

      {docs.length === 0 ? (
        <p className="empty">No documents yet.{can(user?.role, "upload") ? " Upload one to get started." : ""}</p>
      ) : (
        <>
          <p className="summary" aria-label="Summary">
            {SUMMARY.filter(([k]) => counts[k] > 0).map(([k, text]) => (
              <span key={k} className={`chip chip-${k}`}>
                {text(counts[k])}
              </span>
            ))}
          </p>
          <table className="docs">
            <thead>
              <tr>
                <th>Document</th>
                <th>Version</th>
                <th>Status</th>
                <th>Review progress</th>
                <th>Added</th>
              </tr>
            </thead>
            <tbody>
              {docs.map((d) => {
                const v = d.currentVersion;
                return (
                  <tr key={d.id} className={`row-${attentionOf(d)}`}>
                    <td>
                      <Link to={`/documents/${encodeURIComponent(d.id)}`} className="doc-link">
                        {d.title}
                      </Link>
                      <div className="muted">{TYPE_LABEL[d.type]}</div>
                    </td>
                    <td>
                      {v ? `v${v.versionNo}` : "—"}
                      <div className="muted">{d.liveVersionNo ? (v && d.liveVersionNo === v.versionNo ? "live" : `live: v${d.liveVersionNo}`) : "not live yet"}</div>
                    </td>
                    <td>{v ? <StatusBadge status={v.status} /> : "—"}</td>
                    <td>{v && v.status === "extracted" ? <ProgressBar progress={v.progress} /> : <span className="muted">{v?.status === "failed" ? "Extraction failed" : "—"}</span>}</td>
                    <td className="muted">{formatDate(d.createdAt)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </>
      )}
    </section>
  );
}
