const MAX_LENGTH = 500;

/** A message safe to store and show: no API keys, bounded length. */
export function toSafeMessage(err: unknown): string {
  const raw = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  return raw.replace(/\b(sk|key|sess)-[A-Za-z0-9_-]{8,}/gi, "[redacted]").replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [redacted]").slice(0, MAX_LENGTH);
}
