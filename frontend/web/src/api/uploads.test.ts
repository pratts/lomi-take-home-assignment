import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { uploadNewDocument, uploadNewVersion } from "./uploads";

const json = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const target = { documentId: "doc-1", versionId: "ver-1", versionNo: 1, upload: { url: "http://storage.test/put?sig=1", method: "PUT", headers: { "Content-Type": "application/pdf" }, expiresAt: "x" } };
const file = new File(["%PDF-1.4 hello %%EOF"], "inv.pdf", { type: "application/pdf" });
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("signed-URL uploads", () => {
  it("reserves, PUTs the file straight to the storage URL, then completes", async () => {
    fetchMock.mockResolvedValueOnce(json(201, target)).mockResolvedValueOnce(new Response(null, { status: 204 })).mockResolvedValueOnce(json(200, { alreadyCompleted: false }));
    expect(await uploadNewDocument({ type: "invoice", title: "T", file })).toEqual({ documentId: "doc-1", versionId: "ver-1" });
    const [reserve, put, complete] = fetchMock.mock.calls;
    expect(reserve[0]).toBe("/api/uploads");
    expect(JSON.parse(reserve[1].body)).toEqual({ type: "invoice", title: "T", filename: "inv.pdf", sizeBytes: file.size });
    expect(put[0]).toBe("http://storage.test/put?sig=1");
    expect(put[1]).toMatchObject({ method: "PUT", headers: { "Content-Type": "application/pdf" }, body: file });
    expect(put[1].credentials).toBeUndefined(); // no cookies go to the storage host
    expect(complete[0]).toBe("/api/versions/ver-1/complete");
  });

  it("a new version reserves under the document", async () => {
    fetchMock.mockResolvedValueOnce(json(201, { ...target, versionNo: 2 })).mockResolvedValueOnce(new Response(null, { status: 204 })).mockResolvedValueOnce(json(200));
    await uploadNewVersion("doc/1", file);
    expect(fetchMock.mock.calls[0][0]).toBe("/api/documents/doc%2F1/uploads");
  });

  it("does not complete when the PUT fails, and says so", async () => {
    fetchMock.mockResolvedValueOnce(json(201, target)).mockResolvedValueOnce(new Response("forbidden", { status: 403 }));
    await expect(uploadNewDocument({ type: "invoice", title: "T", file })).rejects.toMatchObject({ status: 403, message: expect.stringMatching(/could not be uploaded/) });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("reports a network failure during the PUT", async () => {
    fetchMock.mockResolvedValueOnce(json(201, target)).mockRejectedValueOnce(new TypeError("net"));
    await expect(uploadNewDocument({ type: "invoice", title: "T", file })).rejects.toMatchObject({ status: 0 });
  });

  it("surfaces the server's refusal to reserve (e.g. too large)", async () => {
    fetchMock.mockResolvedValueOnce(json(422, { message: "File exceeds the 10485760 byte limit" }));
    await expect(uploadNewDocument({ type: "invoice", title: "T", file })).rejects.toMatchObject({ status: 422, message: /exceeds/ });
  });
});
