import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import type { ReactElement } from "react";
import { MemoryRouter } from "react-router-dom";
import { vi } from "vitest";
import { App } from "../App";
import type { Role } from "../api/types";
import { AuthProvider } from "../auth/AuthContext";
import { user } from "./factories";

export interface Reply {
  status?: number;
  body?: unknown;
}
export type Handler = Reply | ((req: { url: string; method: string; body: unknown }) => Reply | Promise<Reply>);

export interface Call {
  method: string;
  path: string;
  body: unknown;
}

/** Replaces fetch with a route table: "METHOD /path" -> reply. Unknown routes fail loudly. */
export function mockApi(routes: Record<string, Handler>) {
  const calls: Call[] = [];
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input).replace(/^\/api/, "");
    const method = init?.method ?? "GET";
    const [pathOnly] = url.split("?");
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : init?.body;
    calls.push({ method, path: url, body });
    const handler = routes[`${method} ${url}`] ?? routes[`${method} ${pathOnly}`];
    if (!handler) throw new Error(`mockApi: no handler for ${method} ${url}`);
    const reply = typeof handler === "function" ? await handler({ url, method, body }) : handler;
    const status = reply.status ?? 200;
    return new Response(status === 204 ? null : JSON.stringify(reply.body ?? {}), { status, headers: { "content-type": "application/json" } });
  });
  vi.stubGlobal("fetch", fn);
  return { calls, fn, called: (method: string, path: string) => calls.filter((c) => c.method === method && c.path === path) };
}

export function renderApp(opts: { route?: string; ui?: ReactElement } = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 0 } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[opts.route ?? "/"]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <AuthProvider>{opts.ui ?? <App />}</AuthProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/** The "who am I" answer for a signed-in user, or 401 for nobody. */
export const meAs = (role: Role | null): Record<string, Handler> =>
  role ? { "GET /auth/me": { body: { user: user(role) } } } : { "GET /auth/me": { status: 401, body: { message: "Not authenticated" } }, "POST /auth/refresh": { status: 401, body: {} } };
