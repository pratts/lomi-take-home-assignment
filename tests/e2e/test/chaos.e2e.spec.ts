import { execFileSync } from "node:child_process";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Harness, ROOT, sleep, waitFor } from "../src/harness";

const url = process.env.TEST_DATABASE_URL;
const dockerRedis = (() => {
  try {
    return execFileSync("docker", ["compose", "ps", "--status", "running", "--services"], { cwd: ROOT, stdio: "pipe" }).toString().includes("redis");
  } catch {
    return false;
  }
})();

describe.skipIf(!url)("chaos: restarts, kills and Redis wipes (real API + worker processes, mock LLM)", () => {
  let h: Harness;

  beforeAll(async () => {
    h = await Harness.create();
    await h.reset();
    await h.startApi();
  });

  beforeEach(async () => {
    await h.worker.kill("SIGKILL");
    await h.reset();
    await h.login();
  });

  afterAll(async () => {
    await h?.close();
  });

  const extracting = (versionId: string) => h.waitForStatus(versionId, "extracting");

  it("baseline: upload -> worker -> extracted, values carry verbatim evidence", async () => {
    await h.startWorker();
    const up = await h.upload("invoice", "invoice-001.pdf");
    await h.waitForStatus(up.versionId, "extracted");
    await h.expectExtractedOnce(up.versionId, 5);
    const version = await h.version(up.versionId);
    for (const v of await h.prisma.extractedValue.findMany({ where: { versionId: up.versionId } })) {
      expect(version.parsedText!.slice(v.evidenceStart!, v.evidenceEnd!)).toBe(v.evidence);
    }
  });

  it("upload responds immediately even when the LLM is slow, and the UI-visible status is queued then extracting", async () => {
    h.mock.delayMs = 4000;
    await h.startWorker();
    const t0 = Date.now();
    const up = await h.upload("invoice", "invoice-001.pdf");
    expect(Date.now() - t0).toBeLessThan(2000);
    await extracting(up.versionId);
    await h.waitForStatus(up.versionId, "extracted");
  });

  it("worker killed (SIGKILL) mid-extraction -> a new worker finishes it; no duplicates, never stuck", async () => {
    h.mock.delayMs = 5000;
    await h.startWorker();
    const up = await h.upload("invoice", "invoice-001.pdf");
    await extracting(up.versionId);
    await h.worker.kill("SIGKILL");
    expect(await h.status(up.versionId)).toBe("extracting"); // visibly mid-flight, the dead worker cannot update it

    h.mock.delayMs = 0;
    await h.startWorker();
    await h.waitForStatus(up.versionId, "extracted");
    await h.expectExtractedOnce(up.versionId, 5);
    expect((await h.job(up.versionId)).attempts).toBe(2);
    expect(await h.stuckVersions()).toBe(0);
  });

  it("FLUSHALL on Redis while the worker is down -> on restart the queued document is still extracted", async () => {
    const up = await h.upload("lease", "lease-excerpt-001.pdf"); // no worker running: job waits in Postgres + Redis
    expect(await h.status(up.versionId)).toBe("queued");
    await h.redis.flushall();
    await h.startWorker();
    await h.waitForStatus(up.versionId, "extracted");
    await h.expectExtractedOnce(up.versionId, 5);
  });

  it("FLUSHALL mid-extraction (worker alive) -> still completes, nothing lost", async () => {
    h.mock.delayMs = 3000;
    await h.startWorker();
    const up = await h.upload("market_report", "market-report-excerpt-001.pdf");
    await extracting(up.versionId);
    await h.redis.flushall();
    await h.waitForStatus(up.versionId, "extracted");
    await h.expectExtractedOnce(up.versionId, 6);
    const gaps = await h.prisma.extractedValue.findMany({ where: { versionId: up.versionId, isGap: true } });
    expect(gaps.map((g) => g.field)).toEqual(["median_household_income"]);
  });

  it("FLUSHALL + worker killed mid-extraction + restart -> recovered and completed", async () => {
    h.mock.delayMs = 5000;
    await h.startWorker();
    const up = await h.upload("invoice", "invoice-001.pdf");
    await extracting(up.versionId);
    await h.redis.flushall();
    await h.worker.kill("SIGKILL");

    h.mock.delayMs = 0;
    await h.startWorker();
    await h.waitForStatus(up.versionId, "extracted");
    await h.expectExtractedOnce(up.versionId, 5);
    expect(await h.stuckVersions()).toBe(0);
  });

  it("several documents in flight when everything dies: all of them complete", async () => {
    h.mock.delayMs = 4000;
    await h.startWorker();
    const ups = [await h.upload("invoice", "invoice-001.pdf"), await h.upload("lease", "lease-excerpt-001.pdf"), await h.upload("market_report", "market-report-excerpt-001.pdf")];
    await waitFor("work to start", async () => (await h.prisma.documentVersion.count({ where: { status: "extracting" } })) >= 1);
    await h.redis.flushall();
    await h.worker.kill("SIGKILL");

    h.mock.delayMs = 0;
    await h.startWorker();
    for (const u of ups) await h.waitForStatus(u.versionId, "extracted", 60_000);
    expect(await h.stuckVersions()).toBe(0);
    expect(await h.prisma.extractedValue.count()).toBe(5 + 5 + 6);
  });

  it.skipIf(!dockerRedis)("Redis container restarted (docker compose restart redis) mid-extraction -> completes", async () => {
    h.mock.delayMs = 4000;
    await h.startWorker();
    const up = await h.upload("invoice", "invoice-001.pdf");
    await extracting(up.versionId);
    execFileSync("docker", ["compose", "restart", "redis"], { cwd: ROOT, stdio: "pipe" });
    await h.waitForStatus(up.versionId, "extracted", 60_000);
    await h.expectExtractedOnce(up.versionId, 5);
  });

  it("LLM outage -> the document is visibly failed (not stuck); after recovery, Retry completes it", async () => {
    h.mock.mode = "error";
    await h.startWorker();
    const up = await h.upload("invoice", "invoice-001.pdf");
    await h.waitForStatus(up.versionId, "failed");
    const failed = await h.version(up.versionId);
    expect(failed.error).toBeTruthy();
    expect(await h.prisma.extractedValue.count({ where: { versionId: up.versionId } })).toBe(0);

    h.mock.mode = "ok";
    await h.login("reviewer@e2e.test");
    expect(await h.retry(up.versionId)).toBe(202);
    await h.waitForStatus(up.versionId, "extracted");
    await h.expectExtractedOnce(up.versionId, 5);
  });

  it("a worker that keeps dying on the same document eventually marks it failed instead of looping forever", async () => {
    h.mock.mode = "hang"; // every attempt hangs, then the worker is killed
    const up = await h.upload("invoice", "invoice-001.pdf");
    for (let attempt = 1; attempt <= 3; attempt++) {
      await h.startWorker();
      await waitFor(`attempt ${attempt} to start`, async () => (await h.job(up.versionId)).attempts >= attempt && (await h.status(up.versionId)) === "extracting");
      await h.worker.kill("SIGKILL");
      // wait out the lease so the next worker's sweeper reclaims it
      await sleep(3500);
    }
    h.mock.mode = "ok";
    await h.startWorker(); // its sweeper sees attempts >= max with an expired lease
    await h.waitForStatus(up.versionId, "failed", 30_000);
    expect((await h.version(up.versionId)).error).toMatch(/worker stopped responding/);
    expect(await h.stuckVersions()).toBe(0);
  });

  it("two versions of one document upload back to back: they run strictly in order", async () => {
    h.mock.delayMs = 2500;
    await h.startWorker();
    const v1 = await h.upload("invoice", "invoice-001.pdf");
    const v2 = await h.upload("invoice", "invoice-001.v2.pdf", v1.documentId);
    await extracting(v1.versionId);
    expect(await h.status(v2.versionId)).toBe("queued"); // not started while v1 is running
    await h.waitForStatus(v2.versionId, "extracted", 60_000);
    await h.expectExtractedOnce(v1.versionId, 5);
    await h.expectExtractedOnce(v2.versionId, 5);

    const [first, second] = h.mock.requests;
    expect(h.mock.requests).toHaveLength(2);
    expect(second.startedAt).toBeGreaterThanOrEqual(first.finishedAt!); // v2's LLM call began after v1's ended
    const dueDates = Object.fromEntries(
      await Promise.all([v1, v2].map(async (v) => [v.versionNo, (await h.prisma.extractedValue.findFirstOrThrow({ where: { versionId: v.versionId, field: "due_date" } })).value] as const)),
    );
    expect(dueDates).toEqual({ 1: "2025-10-14", 2: "2025-11-13" });
  });

  it("an API restart loses nothing: documents uploaded before it are still processed", async () => {
    const up = await h.upload("invoice", "invoice-001.pdf");
    await h.api.kill("SIGKILL");
    await h.startApi();
    await h.login();
    await h.startWorker();
    await h.waitForStatus(up.versionId, "extracted");
    await h.expectExtractedOnce(up.versionId, 5);
  });
});
