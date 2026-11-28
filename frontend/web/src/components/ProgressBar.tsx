import type { Progress } from "../api/types";

/** "3 of 5 reviewed" with a bar. Carried-over values count as reviewed: their review was kept. */
export function ProgressBar({ progress }: { progress: Progress }) {
  const reviewed = progress.approved + progress.corrected + progress.carriedOver;
  const pct = progress.total === 0 ? 0 : Math.round((reviewed / progress.total) * 100);
  return (
    <div className="progress" aria-label={`${reviewed} of ${progress.total} values reviewed`}>
      <div className="bar" role="progressbar" aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={reviewed}>
        <span style={{ width: `${pct}%` }} />
      </div>
      <span className="progress-text">
        {progress.total === 0 ? "No values yet" : `${reviewed} of ${progress.total} reviewed`}
        {progress.pending > 0 && <strong className="pending-count"> · {progress.pending} to review</strong>}
      </span>
    </div>
  );
}
