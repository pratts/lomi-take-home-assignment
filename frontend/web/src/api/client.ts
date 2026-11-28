import { ApiError, toApiError } from "./errors";

/** The API is reached at /api: proxied by Vite in dev and by nginx in production, so cookies stay first-party. */
export const API_BASE = "/api";

// Paths where a 401 means "wrong credentials / no session", not "your access token expired".
const NO_REFRESH = new Set(["/auth/login", "/auth/refresh", "/auth/logout"]);

let onUnauthorized: () => void = () => undefined;
/** The auth layer registers what to do when the session is definitely over. */
export function setUnauthorizedHandler(fn: () => void): void {
  onUnauthorized = fn;
}

let refreshing: Promise<boolean> | null = null;

/** One refresh at a time: ten requests that hit an expired token together share a single refresh call. */
function refreshSession(): Promise<boolean> {
  refreshing ??= fetch(`${API_BASE}/auth/refresh`, { method: "POST", credentials: "include" })
    .then((r) => r.ok)
    .catch(() => false)
    .finally(() => {
      refreshing = null;
    });
  return refreshing;
}

export interface RequestOptions {
  method?: "GET" | "POST";
  body?: unknown;
  /** Send a prepared body (e.g. FormData) instead of JSON. */
  rawBody?: BodyInit;
  signal?: AbortSignal;
}

async function send(path: string, opts: RequestOptions): Promise<Response> {
  const headers: Record<string, string> = {};
  let body: BodyInit | undefined = opts.rawBody;
  if (opts.body !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(opts.body);
  }
  try {
    return await fetch(`${API_BASE}${path}`, { method: opts.method ?? "GET", credentials: "include", headers, body, signal: opts.signal });
  } catch (err) {
    if ((err as Error).name === "AbortError") throw err;
    throw new ApiError(0, "Cannot reach the server. Check your connection and try again.");
  }
}

/**
 * Calls the API and returns the parsed JSON. Behaviour per status:
 *  401 -> refresh the session once and retry; if that fails, the session is over (handler runs).
 *  403, 404, 409, 4xx, 5xx -> ApiError carrying the server's message. Callers decide how to show it.
 */
export async function api<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  let res = await send(path, opts);
  if (res.status === 401 && !NO_REFRESH.has(path)) {
    if (await refreshSession()) res = await send(path, opts);
    if (res.status === 401) {
      onUnauthorized();
      throw await toApiError(res);
    }
  }
  if (!res.ok) throw await toApiError(res);
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}
