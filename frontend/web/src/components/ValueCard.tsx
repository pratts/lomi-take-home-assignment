import { useState } from "react";
import { ApiError } from "../api/errors";
import type { ReviewRequest, Value } from "../api/types";
import { formatDate, formatValue, humanize, INPUT_HINT, validateInput } from "../lib";
import { StateBadge } from "./StatusBadge";

const PREVIOUS_STATE: Record<NonNullable<Value["previous"]>["state"], string> = { pending: "not reviewed", approved: "approved", corrected: "corrected", carried_over: "carried over" };

interface Props {
  value: Value;
  /** Show approve / correct. False for read-only users and for older versions. */
  canReview: boolean;
  selected: boolean;
  onSelect(): void;
  /** Rejects with ApiError when the server refuses. */
  onReview(request: ReviewRequest): Promise<unknown>;
}

export function ValueCard({ value, canReview, selected, onSelect, onReview }: Props) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const label = humanize(value.field);
  const corrected = value.state === "corrected" && value.review?.correctedValue != null;

  // What can still be done depends on where the value stands. An approved value has nothing left to approve.
  const approveLabel =
    value.state === "pending" ? (value.isGap ? "Confirm missing" : "Approve") : value.state === "corrected" ? (value.isGap ? "Mark as missing" : "Restore extracted value") : null;
  const editLabel = value.state === "corrected" ? "Edit correction" : value.isGap ? "Enter value" : "Correct";

  async function run(request: ReviewRequest): Promise<boolean> {
    setBusy(true);
    setError(null);
    try {
      await onReview(request);
      return true;
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not save. Try again.");
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    const invalid = validateInput(value.fieldType, draft);
    if (invalid) return setError(invalid);
    if (await run({ action: "correct", value: draft.trim(), note: note.trim() || undefined })) setEditing(false);
  }

  function startEditing() {
    setDraft(value.effectiveValue ?? "");
    setNote("");
    setError(null);
    setEditing(true);
  }

  return (
    <article className={`card ${value.state} ${selected ? "selected" : ""}`} aria-label={label} onClick={onSelect}>
      <header>
        <h3>{label}</h3>
        <StateBadge state={value.state} />
      </header>

      {value.previous && <PreviousNote value={value} />}

      {value.isGap ? (
        <div className="gap">
          <p className="gap-label">{value.state === "corrected" ? <>Entered by a reviewer: <strong>{formatValue(value.fieldType, value.effectiveValue)}</strong></> : "Not found in the document"}</p>
          <p className="muted">Reason: {value.gapReason ?? "no reason given"}</p>
        </div>
      ) : (
        <div className="value-row">
          <div>
            <div className="value">{formatValue(value.fieldType, value.effectiveValue)}</div>
            {corrected && <div className="muted was">Extracted as {formatValue(value.fieldType, value.value)}</div>}
          </div>
          {value.evidence && (
            <blockquote className="quote" title="Exact passage from the document">
              {value.evidence}
            </blockquote>
          )}
        </div>
      )}

      {value.review && (
        <p className="muted review-line">
          {value.review.action === "corrected" ? "Corrected" : value.review.action === "carried_over" ? "Carried over" : "Approved"}
          {value.review.reviewerEmail ? ` by ${value.review.reviewerEmail}` : ""} · {formatDate(value.review.createdAt)}
          {value.review.note ? ` — “${value.review.note}”` : ""}
        </p>
      )}

      {canReview && !editing && (
        <div className="row actions" onClick={(e) => e.stopPropagation()}>
          {approveLabel && (
            <button type="button" className={value.state === "pending" ? "primary" : undefined} disabled={busy} onClick={() => void run({ action: "approve" })}>
              {approveLabel}
            </button>
          )}
          <button type="button" disabled={busy} onClick={startEditing}>
            {editLabel}
          </button>
        </div>
      )}

      {canReview && editing && (
        <form
          className="correct-form"
          onClick={(e) => e.stopPropagation()}
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <label>
            Correct value
            <input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder={INPUT_HINT[value.fieldType]} autoFocus />
          </label>
          <label>
            Note (optional)
            <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} maxLength={1000} />
          </label>
          <div className="row">
            <button type="submit" className="primary" disabled={busy || !draft.trim()}>
              Save correction
            </button>
            <button type="button" disabled={busy} onClick={() => setEditing(false)}>
              Cancel
            </button>
          </div>
        </form>
      )}

      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}

      {value.reviewHistory.length > 1 && (
        <details className="history" onClick={(e) => e.stopPropagation()}>
          <summary>Review history ({value.reviewHistory.length})</summary>
          <ul>
            {value.reviewHistory.map((r) => (
              <li key={r.id}>
                {r.action === "corrected" ? `Corrected to ${r.correctedValue}` : r.action === "carried_over" ? "Carried over" : "Approved"} · {r.reviewerEmail ?? "system"} · {formatDate(r.createdAt)}
                {r.note ? ` — “${r.note}”` : ""}
              </li>
            ))}
          </ul>
        </details>
      )}
    </article>
  );
}

/** How this value relates to the same field in the previous version. */
function PreviousNote({ value }: { value: Value }) {
  const p = value.previous!;
  const was = formatValue(value.fieldType, p.effectiveValue);
  const how = `${PREVIOUS_STATE[p.state]}${p.reviewerEmail ? ` by ${p.reviewerEmail}` : ""}`;
  if (value.state === "carried_over") {
    return <p className="prev-note same">Unchanged since v{p.versionNo}: the review was kept ({how}).</p>;
  }
  if (p.changed) {
    return (
      <p className="prev-note changed">
        <strong>Changed since v{p.versionNo}.</strong> It was {was} ({how}).
      </p>
    );
  }
  return <p className="prev-note same">Same as v{p.versionNo} ({was}, {how}), but it needs review again.</p>;
}
