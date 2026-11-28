import type { ValueState, VersionStatus } from "../api/types";
import { STATE_LABEL, STATUS_LABEL } from "../lib";

export function StatusBadge({ status }: { status: VersionStatus }) {
  return <span className={`badge status-${status}`}>{STATUS_LABEL[status]}</span>;
}

export function StateBadge({ state }: { state: ValueState }) {
  return <span className={`badge state-${state}`}>{STATE_LABEL[state]}</span>;
}
