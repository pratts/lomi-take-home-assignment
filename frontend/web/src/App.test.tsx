import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { listPollInterval, POLL_MS } from "./api/hooks";
import type { VersionStatus } from "./api/types";
import { detail, progress, summary, user, value, version } from "./test/factories";
import { meAs, mockApi, renderApp } from "./test/mockApi";

afterEach(() => vi.unstubAllGlobals());

const list = (...items: ReturnType<typeof summary>[]) => ({ body: { items, total: items.length, limit: 200, offset: 0 } });

describe("signing in", () => {
  it("sends anonymous visitors to the sign-in page", async () => {
    mockApi({ ...meAs(null) });
    renderApp({ route: "/documents/doc-1" });
    expect(await screen.findByRole("heading", { name: "Sign in" })).toBeInTheDocument();
  });

  it("signs in and lands where the visitor was headed", async () => {
    let signedIn = false;
    const api = mockApi({
      "GET /auth/me": () => (signedIn ? { body: { user: user("reviewer") } } : { status: 401, body: {} }),
      "POST /auth/refresh": { status: 401, body: {} },
      "POST /auth/login": () => {
        signedIn = true;
        return { body: { user: user("reviewer") } };
      },
      "GET /documents?limit=200": list(summary()),
    });
    renderApp({ route: "/" });
    const u = userEvent.setup();
    await u.type(await screen.findByLabelText("Email"), "reviewer@test.com");
    await u.type(screen.getByLabelText("Password"), "pw");
    await u.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByRole("heading", { name: "Documents" })).toBeInTheDocument();
    expect(api.called("POST", "/auth/login")[0].body).toEqual({ email: "reviewer@test.com", password: "pw" });
  });

  it("says so plainly when the password is wrong", async () => {
    mockApi({ ...meAs(null), "POST /auth/login": { status: 401, body: { message: "Invalid email or password" } } });
    renderApp({ route: "/login" });
    const u = userEvent.setup();
    await u.type(await screen.findByLabelText("Email"), "a@b.com");
    await u.type(screen.getByLabelText("Password"), "nope");
    await u.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Wrong email or password.");
  });

  it("signing out returns to the sign-in page", async () => {
    let out = false;
    mockApi({ "GET /auth/me": () => (out ? { status: 401, body: {} } : { body: { user: user("creator") } }), "POST /auth/refresh": { status: 401, body: {} }, "POST /auth/logout": () => ((out = true), { status: 204 }), "GET /documents?limit=200": list() });
    renderApp({ route: "/" });
    await userEvent.click(await screen.findByRole("button", { name: "Sign out" }));
    expect(await screen.findByRole("heading", { name: "Sign in" })).toBeInTheDocument();
  });
});

describe("role-based pages", () => {
  const withRole = (role: Parameters<typeof meAs>[0], extra = {}) => mockApi({ ...meAs(role), "GET /documents?limit=200": list(summary()), ...extra });

  it("a read-only user does not see Upload anywhere", async () => {
    withRole("read_only");
    renderApp();
    await screen.findByRole("heading", { name: "Documents" });
    expect(screen.queryByRole("link", { name: /upload/i })).not.toBeInTheDocument();
    expect(screen.getByText("Read-only")).toBeInTheDocument();
  });

  it("a reviewer does not see Upload either", async () => {
    withRole("reviewer");
    renderApp();
    await screen.findByRole("heading", { name: "Documents" });
    expect(screen.queryByRole("link", { name: /upload/i })).not.toBeInTheDocument();
  });

  it("a creator sees Upload in the nav and on the page", async () => {
    withRole("creator");
    renderApp();
    await screen.findByRole("heading", { name: "Documents" });
    expect(screen.getAllByRole("link", { name: /upload/i }).length).toBeGreaterThanOrEqual(2);
  });

  it.each(["reviewer", "read_only"] as const)("%s opening /upload by URL sees the access error and a button home", async (role) => {
    const api = withRole(role);
    renderApp({ route: "/upload" });
    expect(await screen.findByRole("alert")).toHaveTextContent("You don't have access to this");
    expect(api.called("POST", "/uploads")).toHaveLength(0);
    await userEvent.click(screen.getByRole("button", { name: "Go to home page" }));
    expect(await screen.findByRole("heading", { name: "Documents" })).toBeInTheDocument();
  });

  it("a creator can open the upload page", async () => {
    withRole("creator");
    renderApp({ route: "/upload" });
    expect(await screen.findByRole("heading", { name: "Upload a document" })).toBeInTheDocument();
  });

  it("unknown URLs show not-found with a way home", async () => {
    withRole("reviewer");
    renderApp({ route: "/no/such/page" });
    expect(await screen.findByText("We can't find that")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Go to home page" })).toBeInTheDocument();
  });
});

describe("document list", () => {
  it("puts what needs attention first and summarises it", async () => {
    mockApi({
      ...meAs("reviewer"),
      "GET /documents?limit=200": list(
        summary({ id: "done", title: "Done doc", currentVersion: version({ progress: progress({ pending: 0, approved: 5 }), isLive: true }), liveVersionNo: 1 }),
        summary({ id: "fail", title: "Failed doc", currentVersion: version({ status: "failed", error: "boom" }) }),
        summary({ id: "rev", title: "Review me", currentVersion: version({ progress: progress({ pending: 3, approved: 2 }) }) }),
        summary({ id: "proc", title: "Processing doc", currentVersion: version({ status: "extracting" }) }),
      ),
    });
    renderApp();
    await screen.findByRole("heading", { name: "Documents" });
    const titles = screen.getAllByRole("row").slice(1).map((r) => within(r).getAllByRole("link")[0].textContent);
    expect(titles).toEqual(["Review me", "Failed doc", "Processing doc", "Done doc"]);
    const strip = screen.getByLabelText("Summary");
    expect(within(strip).getByText("1 to review")).toBeInTheDocument();
    expect(within(strip).getByText("1 failed")).toBeInTheDocument();
    expect(within(strip).getByText("1 processing")).toBeInTheDocument();
    expect(within(strip).getByText("1 fully reviewed")).toBeInTheDocument();
    expect(screen.getByText(/3 to review/)).toBeInTheDocument(); // per-row pending count
  });

  it("shows version, live version and status per row", async () => {
    mockApi({ ...meAs("reviewer"), "GET /documents?limit=200": list(summary({ liveVersionNo: 1, currentVersion: version({ versionNo: 2, status: "queued" }) })) });
    renderApp();
    await screen.findByText("Invoice A");
    expect(screen.getByText("v2")).toBeInTheDocument();
    expect(screen.getByText("live: v1")).toBeInTheDocument();
    expect(screen.getByText("Queued")).toBeInTheDocument();
  });

  it("empty state differs by role", async () => {
    mockApi({ ...meAs("creator"), "GET /documents?limit=200": list() });
    renderApp();
    expect(await screen.findByText(/Upload one to get started/)).toBeInTheDocument();
  });

  it("a server error shows the error page with retry and home", async () => {
    mockApi({ ...meAs("reviewer"), "GET /documents?limit=200": { status: 500, body: { message: "Internal server error" } } });
    renderApp();
    expect(await screen.findByRole("alert")).toHaveTextContent("Something went wrong");
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Go to home page" })).toBeInTheDocument();
  });

  it("a 403 from the API shows the access error, not a retry", async () => {
    mockApi({ ...meAs("reviewer"), "GET /documents?limit=200": { status: 403, body: { message: "Insufficient role" } } });
    renderApp();
    expect(await screen.findByText("You don't have access to this")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();
  });
});

describe("polling", () => {
  const data = (...status: VersionStatus[]) => ({ items: status.map((s) => summary({ currentVersion: version({ status: s }) })), total: status.length, limit: 200, offset: 0 });
  it("polls while any document is queued, extracting or uploading, and stops when all are settled", () => {
    expect(listPollInterval(data("extracted", "queued"))).toBe(POLL_MS);
    expect(listPollInterval(data("extracting"))).toBe(POLL_MS);
    expect(listPollInterval(data("awaiting_upload"))).toBe(POLL_MS);
    expect(listPollInterval(data("extracted", "failed", "rejected"))).toBe(false);
    expect(listPollInterval(undefined)).toBe(false);
  });
});

describe("document detail", () => {
  const getDoc = (d: ReturnType<typeof detail>) => ({ "GET /documents/doc-1": { body: d } });
  const text = { "GET /versions/ver-1/text": { body: { versionId: "ver-1", text: "Invoice Number: INV-1\nTotal Due: $5,230.29\n" } } };

  it("splits values into 'needs review' and 'reviewed' and shows gaps with their reason", async () => {
    mockApi({
      ...meAs("reviewer"),
      ...text,
      ...getDoc(
        detail({
          values: [
            value({ id: "a", field: "invoice_number", fieldType: "string", value: "INV-1", effectiveValue: "INV-1", state: "approved" }),
            value({ id: "b", field: "total_amount" }),
            value({ id: "c", field: "due_date", fieldType: "date", value: null, evidence: null, isGap: true, gapReason: "No due date stated", effectiveValue: null }),
          ],
        }),
      ),
    });
    renderApp({ route: "/documents/doc-1" });
    expect(await screen.findByText("Needs review (2)")).toBeInTheDocument();
    expect(screen.getByText("Reviewed (1)")).toBeInTheDocument();
    expect(screen.getByText(/No due date stated/)).toBeInTheDocument();
    expect(await screen.findByLabelText("Source text")).toHaveTextContent("Invoice Number: INV-1");
  });

  it("selecting a value highlights its evidence in the source text", async () => {
    mockApi({ ...meAs("reviewer"), ...text, ...getDoc(detail({ values: [value({ evidenceStart: 22, evidenceEnd: 42 })] })) });
    renderApp({ route: "/documents/doc-1" });
    await userEvent.click(await screen.findByRole("heading", { name: "Total amount" }));
    await waitFor(() => expect(screen.getByLabelText("Source text").querySelector("mark")?.textContent).toBe("Total Due: $5,230.29"));
  });

  it("approving posts the review and refreshes the document", async () => {
    let approved = false;
    const api = mockApi({
      ...meAs("reviewer"),
      ...text,
      "GET /documents/doc-1": () => ({ body: detail({ values: [approved ? value({ state: "approved", review: { id: "r", action: "approved", correctedValue: null, note: null, reviewerEmail: "reviewer@test.com", carriedFromReviewId: null, createdAt: "2026-01-03T09:00:00Z" } }) : value()] }) }),
      "POST /values/val-1/review": () => ((approved = true), { body: {} }),
      "GET /documents?limit=200": list(summary()),
    });
    renderApp({ route: "/documents/doc-1" });
    await userEvent.click(await screen.findByRole("button", { name: "Approve" }));
    expect(api.called("POST", "/values/val-1/review")[0].body).toEqual({ action: "approve" });
    expect(await screen.findByText("Reviewed (1)")).toBeInTheDocument();
    expect(screen.queryByText(/Needs review/)).not.toBeInTheDocument();
  });

  it("a read-only user can read everything but has no review buttons", async () => {
    mockApi({ ...meAs("read_only"), ...text, ...getDoc(detail()) });
    renderApp({ route: "/documents/doc-1" });
    await screen.findByText("$5,230.29");
    expect(screen.queryByRole("button", { name: /approve|correct/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /new version/i })).not.toBeInTheDocument();
  });

  it("only creators get 'Upload new version'", async () => {
    mockApi({ ...meAs("creator"), ...text, ...getDoc(detail()) });
    renderApp({ route: "/documents/doc-1" });
    expect(await screen.findByRole("button", { name: "Upload new version" })).toBeInTheDocument();
  });

  it("a failed extraction shows the reason, and a reviewer can retry it", async () => {
    const failed = detail({ currentVersion: version({ status: "failed", error: "LLM exploded" }), values: [] });
    const api = mockApi({ ...meAs("reviewer"), ...getDoc(failed), "POST /versions/ver-1/retry": { status: 202, body: {} }, "GET /documents?limit=200": list() });
    renderApp({ route: "/documents/doc-1" });
    expect(await screen.findByText(/LLM exploded/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Retry extraction" }));
    await waitFor(() => expect(api.called("POST", "/versions/ver-1/retry")).toHaveLength(1));
  });

  it("a read-only user sees the failure but no retry button", async () => {
    mockApi({ ...meAs("read_only"), ...getDoc(detail({ currentVersion: version({ status: "failed", error: "LLM exploded" }), values: [] })) });
    renderApp({ route: "/documents/doc-1" });
    expect(await screen.findByText(/LLM exploded/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /retry/i })).not.toBeInTheDocument();
  });

  it.each([
    ["extracting", /Extracting values/],
    ["queued", /Waiting in the queue/],
  ] as const)("%s: tells the user work is under way and that the page updates itself", async (status, message) => {
    mockApi({ ...meAs("reviewer"), ...getDoc(detail({ currentVersion: version({ status }), values: [] })) });
    renderApp({ route: "/documents/doc-1" });
    expect(await screen.findByRole("status")).toHaveTextContent(message);
    expect(screen.getByRole("status")).toHaveTextContent(/updates by itself/);
  });

  describe("a new version after review", () => {
    const prev = (changed: boolean, over = {}) => ({ versionNo: 1, value: "x", effectiveValue: "x", state: "approved" as const, reviewerEmail: "rev@x.com", changed, ...over });
    const v2 = version({ id: "ver-2", versionNo: 2, progress: progress({ versionId: "ver-2", versionNo: 2, total: 3, pending: 1, carriedOver: 2 }) });
    const v1 = version({ id: "ver-1", versionNo: 1, isLatest: false, isLive: true });
    const mixed = [
      value({ id: "a", field: "invoice_number", fieldType: "string", value: "INV-1", effectiveValue: "INV-1", state: "carried_over", previous: prev(false) }),
      value({ id: "b", field: "issue_date", fieldType: "date", value: "2025-09-14", effectiveValue: "2025-09-14", state: "carried_over", previous: prev(false) }),
      value({ id: "c", field: "due_date", fieldType: "date", value: "2025-11-13", effectiveValue: "2025-11-13", previous: prev(true) }),
    ];

    it("lists the changed value under 'Needs review' and the rest as carried over, with a one-line summary", async () => {
      mockApi({ ...meAs("reviewer"), "GET /documents/doc-1": { body: detail({ currentVersion: v2, liveVersionNo: 1, versions: [v2, v1], values: mixed }) }, "GET /versions/ver-2/text": { body: { versionId: "ver-2", text: "t" } } });
      renderApp({ route: "/documents/doc-1" });
      expect(await screen.findByText("Needs review (1)")).toBeInTheDocument();
      expect(screen.getByText("Carried over from the previous version (2)")).toBeInTheDocument();
      expect(screen.getByText(/Compared with v1: 1 changed, 2 carried over with their reviews kept\./)).toBeInTheDocument();
      expect(screen.getByText(/Changed since v1/)).toBeInTheDocument();
    });

    it("puts changed values before unchanged ones in 'Needs review'", async () => {
      const values = [value({ id: "s", field: "invoice_number", fieldType: "string", previous: prev(false) }), value({ id: "c", field: "due_date", fieldType: "date", previous: prev(true) })];
      mockApi({ ...meAs("reviewer"), "GET /documents/doc-1": { body: detail({ currentVersion: v2, versions: [v2, v1], values }) }, "GET /versions/ver-2/text": { body: { versionId: "ver-2", text: "t" } } });
      renderApp({ route: "/documents/doc-1" });
      await screen.findByText("Needs review (2)");
      const headings = screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent);
      expect(headings).toEqual(["Due date", "Invoice number"]);
    });

    it("for an identical document it explains that the values were copied but still need review", async () => {
      const values = [value({ id: "s", previous: prev(false) }), value({ id: "t", field: "due_date", fieldType: "date", previous: prev(false) })];
      mockApi({ ...meAs("reviewer"), "GET /documents/doc-1": { body: detail({ currentVersion: v2, versions: [v2, v1], values }) }, "GET /versions/ver-2/text": { body: { versionId: "ver-2", text: "t" } } });
      renderApp({ route: "/documents/doc-1" });
      expect(await screen.findByText(/Same text as v1\. The values were copied, but they still need review\./)).toBeInTheDocument();
    });

    it("the first version shows no comparison line", async () => {
      mockApi({ ...meAs("reviewer"), ...{ "GET /documents/doc-1": { body: detail() } }, "GET /versions/ver-1/text": { body: { versionId: "ver-1", text: "t" } } });
      renderApp({ route: "/documents/doc-1" });
      await screen.findByText("Needs review (1)");
      expect(screen.queryByText(/Compared with/)).not.toBeInTheDocument();
    });
  });

  it("an older version is read-only and labelled as such", async () => {
    const v2 = version({ id: "ver-2", versionNo: 2, isLatest: true });
    const v1 = version({ id: "ver-1", versionNo: 1, isLatest: false, isLive: true });
    mockApi({
      ...meAs("reviewer"),
      ...text,
      ...getDoc(detail({ currentVersion: v2, liveVersionNo: 1, versions: [v2, v1], values: [value({ versionId: "ver-2" })] })),
      "GET /versions/ver-1": { body: { documentId: "doc-1", version: v1, values: [value({ state: "approved" })] } },
    });
    renderApp({ route: "/documents/doc-1?version=ver-1" });
    expect(await screen.findByText(/older version/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /approve|correct/i })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /v1 · live/ })).toHaveAttribute("aria-pressed", "true");
  });

  it("an unknown document shows not-found; an API 403 shows the access error; both offer home", async () => {
    mockApi({ ...meAs("reviewer"), "GET /documents/doc-1": { status: 404, body: { message: "Document not found" } } });
    const { unmount } = renderApp({ route: "/documents/doc-1" });
    expect(await screen.findByText("We can't find that")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Go to home page" })).toBeInTheDocument();
    unmount();

    mockApi({ ...meAs("reviewer"), "GET /documents/doc-1": { status: 403, body: { message: "Insufficient role" } } });
    renderApp({ route: "/documents/doc-1" });
    expect(await screen.findByText("You don't have access to this")).toBeInTheDocument();
  });

  it("a refused review (409) is shown on the card without leaving the page", async () => {
    mockApi({ ...meAs("reviewer"), ...text, ...getDoc(detail()), "POST /values/val-1/review": { status: 409, body: { message: "Only the latest version of a document can be reviewed" } } });
    renderApp({ route: "/documents/doc-1" });
    await userEvent.click(await screen.findByRole("button", { name: "Approve" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Only the latest version of a document can be reviewed");
    expect(screen.getByRole("heading", { name: "Invoice A" })).toBeInTheDocument();
  });
});
