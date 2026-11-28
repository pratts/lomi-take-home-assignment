import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, setUnauthorizedHandler } from "./client";
import { ApiError } from "./errors";

const json = (status: number, body: unknown = {}) => new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
let fetchMock: ReturnType<typeof vi.fn>;
const unauthorized = vi.fn();

beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  unauthorized.mockReset();
  setUnauthorizedHandler(unauthorized);
});
afterEach(() => vi.unstubAllGlobals());

const paths = () => fetchMock.mock.calls.map((c) => `${c[1]?.method ?? "GET"} ${c[0]}`);

describe("api client", () => {
  it("sends cookies, JSON bodies and parses the answer", async () => {
    fetchMock.mockResolvedValueOnce(json(200, { ok: true }));
    expect(await api("/things", { method: "POST", body: { a: 1 } })).toEqual({ ok: true });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/things");
    expect(init).toMatchObject({ method: "POST", credentials: "include", body: '{"a":1}', headers: { "Content-Type": "application/json" } });
  });

  it("returns undefined for 204", async () => {
    fetchMock.mockResolvedValueOnce(json(204));
    expect(await api("/auth/logout", { method: "POST" })).toBeUndefined();
  });

  describe("401: expired access token", () => {
    it("refreshes once and replays the request", async () => {
      fetchMock.mockResolvedValueOnce(json(401)).mockResolvedValueOnce(json(200, { user: {} })).mockResolvedValueOnce(json(200, { data: 1 }));
      expect(await api("/documents")).toEqual({ data: 1 });
      expect(paths()).toEqual(["GET /api/documents", "POST /api/auth/refresh", "GET /api/documents"]);
      expect(unauthorized).not.toHaveBeenCalled();
    });

    it("ends the session when the refresh fails: handler runs and the 401 surfaces", async () => {
      fetchMock.mockResolvedValueOnce(json(401, { message: "Not authenticated" })).mockResolvedValueOnce(json(401));
      await expect(api("/documents")).rejects.toMatchObject({ status: 401 });
      expect(unauthorized).toHaveBeenCalledOnce();
      expect(paths()).toEqual(["GET /api/documents", "POST /api/auth/refresh"]);
    });

    it("gives up if the replay is rejected again (no refresh loop)", async () => {
      fetchMock.mockResolvedValueOnce(json(401)).mockResolvedValueOnce(json(200)).mockResolvedValueOnce(json(401));
      await expect(api("/documents")).rejects.toBeInstanceOf(ApiError);
      expect(paths().filter((p) => p.includes("refresh"))).toHaveLength(1);
      expect(unauthorized).toHaveBeenCalledOnce();
    });

    it("concurrent expired requests share one refresh call", async () => {
      let refreshes = 0;
      fetchMock.mockImplementation(async (url: string) => {
        if (url.endsWith("/auth/refresh")) {
          refreshes++;
          await new Promise((r) => setTimeout(r, 20));
          return json(200);
        }
        // first attempt of each request is 401, replays succeed
        return fetchMock.mock.calls.filter((c) => c[0] === url).length <= 1 ? json(401) : json(200, { url });
      });
      const results = await Promise.all([api("/a"), api("/b"), api("/c")]);
      expect(results).toHaveLength(3);
      expect(refreshes).toBe(1);
    });

    it("does not try to refresh when the login itself is refused", async () => {
      fetchMock.mockResolvedValueOnce(json(401, { message: "Invalid email or password" }));
      await expect(api("/auth/login", { method: "POST", body: {} })).rejects.toMatchObject({ status: 401, message: "Invalid email or password" });
      expect(paths()).toEqual(["POST /api/auth/login"]);
      expect(unauthorized).not.toHaveBeenCalled();
    });
  });

  describe("other failures become ApiError with the server's message", () => {
    it.each([
      [403, "Insufficient role", "isForbidden"],
      [404, "Document not found", "isNotFound"],
      [500, "Internal server error", "isServerError"],
      [503, "Unavailable", "isServerError"],
    ] as const)("%s", async (status, message, flag) => {
      fetchMock.mockResolvedValueOnce(json(status, { message }));
      const err = (await api("/x").catch((e: unknown) => e)) as ApiError;
      expect(err).toBeInstanceOf(ApiError);
      expect(err).toMatchObject({ status, message });
      expect(err[flag]).toBe(true);
      expect(unauthorized).not.toHaveBeenCalled();
      expect(fetchMock).toHaveBeenCalledOnce(); // not retried or refreshed
    });

    it("409 carries the conflict message for the UI to show inline", async () => {
      fetchMock.mockResolvedValueOnce(json(409, { message: "Only the latest version of a document can be reviewed" }));
      await expect(api("/values/1/review", { method: "POST", body: {} })).rejects.toMatchObject({ status: 409, message: "Only the latest version of a document can be reviewed" });
    });

    it("joins array messages and falls back to validation issues", async () => {
      fetchMock.mockResolvedValueOnce(json(400, { message: ["a is required", "b is invalid"] }));
      await expect(api("/x")).rejects.toMatchObject({ message: "a is required, b is invalid" });
      fetchMock.mockResolvedValueOnce(json(400, { message: "Validation failed", issues: [{ path: ["value"], message: "Required" }] }));
      await expect(api("/x")).rejects.toMatchObject({ message: "value: Required" });
    });

    it("uses the status text when the body is not JSON", async () => {
      fetchMock.mockResolvedValueOnce(new Response("<html>bad gateway</html>", { status: 502, statusText: "Bad Gateway" }));
      await expect(api("/x")).rejects.toMatchObject({ status: 502, message: "Bad Gateway" });
    });

    it("a network failure is an ApiError with status 0", async () => {
      fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
      const err = (await api("/x").catch((e: unknown) => e)) as ApiError;
      expect(err).toMatchObject({ status: 0, isServerError: true });
      expect(err.message).toMatch(/Cannot reach the server/);
    });
  });
});
