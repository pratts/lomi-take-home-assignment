import { useNavigate } from "react-router-dom";
import { ApiError } from "../api/errors";

export type ErrorKind = "forbidden" | "notFound" | "server" | "unauthorized";

const COPY: Record<ErrorKind, { title: string; text: string }> = {
  forbidden: { title: "You don't have access to this", text: "Your role does not allow this page or action. If you think it should, ask an administrator to change your role." },
  notFound: { title: "We can't find that", text: "The page or document you asked for does not exist, or it was removed." },
  unauthorized: { title: "Please sign in again", text: "Your session has ended." },
  server: { title: "Something went wrong", text: "The server could not complete the request." },
};

export function kindOf(error: unknown): ErrorKind {
  if (error instanceof ApiError) {
    if (error.isForbidden) return "forbidden";
    if (error.isNotFound) return "notFound";
    if (error.isUnauthorized) return "unauthorized";
  }
  return "server";
}

/** Full-page error with the way back. Used for route-level failures (403, 404, 5xx, network). */
export function ErrorPage({ kind, detail, onRetry }: { kind: ErrorKind; detail?: string; onRetry?: () => void }) {
  const navigate = useNavigate();
  const copy = COPY[kind];
  return (
    <div className="error-page" role="alert">
      <h1>{copy.title}</h1>
      <p>{copy.text}</p>
      {detail && kind === "server" && <p className="muted">{detail}</p>}
      <div className="row">
        {onRetry && kind === "server" && (
          <button type="button" onClick={onRetry}>
            Try again
          </button>
        )}
        <button type="button" className="primary" onClick={() => navigate(kind === "unauthorized" ? "/login" : "/")}>
          {kind === "unauthorized" ? "Go to sign in" : "Go to home page"}
        </button>
      </div>
    </div>
  );
}

/** Shows the right error page for a failed query. */
export function QueryError({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  return <ErrorPage kind={kindOf(error)} detail={error instanceof Error ? error.message : undefined} onRetry={onRetry} />;
}
