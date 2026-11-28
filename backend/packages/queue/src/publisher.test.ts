import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { Queue } from "bullmq";
import IORedis from "ioredis";
import { EXTRACTION_QUEUE, extractionJobId } from "@app/contracts";
import { ExtractionPublisher } from "./index";

const base = (process.env.TEST_REDIS_URL ?? "redis://localhost:6380").replace(/\/\d+$/, "");
const redisUrl = `${base}/12`;
const reachable = await new IORedis(redisUrl, { lazyConnect: true, maxRetriesPerRequest: 0, retryStrategy: () => null })
  .connect()
  .then(() => true, () => false);

describe.skipIf(!reachable)("ExtractionPublisher (real Redis)", () => {
  const conn = new IORedis(redisUrl, { maxRetriesPerRequest: null });
  const queue = new Queue(EXTRACTION_QUEUE, { connection: conn });
  const warnings: string[] = [];
  const publisher = new ExtractionPublisher({ redisUrl, onWarn: (m) => warnings.push(m) });

  beforeEach(async () => {
    await queue.obliterate({ force: true });
    warnings.length = 0;
  });
  afterAll(async () => {
    await publisher.close();
    await queue.close();
    conn.disconnect();
  });

  it("publishes a job with a deterministic id", async () => {
    expect(await publisher.enqueue("v-1")).toBe(true);
    const job = await queue.getJob(extractionJobId("v-1"));
    expect(job?.data).toEqual({ versionId: "v-1" });
  });

  it("publishing the same version twice leaves one job", async () => {
    await publisher.enqueue("v-2");
    await publisher.enqueue("v-2");
    expect(await queue.getWaitingCount()).toBe(1);
  });

  it("returns false (never throws) when Redis is unreachable", async () => {
    const down = new ExtractionPublisher({ redisUrl: "redis://127.0.0.1:6399", onWarn: (m) => warnings.push(m) });
    try {
      expect(await down.enqueue("v-3")).toBe(false);
      expect(warnings.some((w) => w.includes("could not enqueue"))).toBe(true);
    } finally {
      await down.close();
    }
  });

  it("replace() clears an existing entry for the same id and publishes a fresh one", async () => {
    await publisher.enqueue("v-5");
    const before = await queue.getJob(extractionJobId("v-5"));
    expect(await publisher.replace("v-5")).toBe(true);
    const after = await queue.getJob(extractionJobId("v-5"));
    expect(after).toBeTruthy();
    expect(await queue.getWaitingCount()).toBe(1);
    expect(after!.timestamp).toBeGreaterThanOrEqual(before!.timestamp);
  });

  it("replace() on a version with no entry just publishes it", async () => {
    expect(await publisher.replace("v-6")).toBe(true);
    expect(await queue.getJob(extractionJobId("v-6"))).toBeTruthy();
  });

  it("recovers after a FLUSHALL: the same version can be published again", async () => {
    await publisher.enqueue("v-4");
    await conn.flushall();
    expect(await queue.getJob(extractionJobId("v-4"))).toBeFalsy();
    expect(await publisher.enqueue("v-4")).toBe(true);
    expect(await queue.getJob(extractionJobId("v-4"))).toBeTruthy();
  });
});
