import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import IORedis from "ioredis";
import { PrismaClient, Role, hashPassword } from "@app/db";
import { MockOpenAi } from "@app/mock-llm";

export const ROOT = resolve(__dirname, "../../..");
export const fixture = (name: string): Buffer => readFileSync(join(ROOT, "fixtures/documents", name));

const PASSWORD = "e2e-password-1";
const ADMIN_URL = process.env.TEST_DATABASE_URL;
const REDIS_BASE = (process.env.TEST_REDIS_URL ?? "redis://localhost:6380").replace(/\/\d+$/, "");

const dbUrl = (): string => {
  const u = new URL(ADMIN_URL!);
  u.pathname = "/app_e2e";
  return u.toString();
};

async function freePort(): Promise<number> {
  return new Promise((resolvePort) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address() as import("node:net").AddressInfo;
      s.close(() => resolvePort(port));
    });
  });
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function waitFor<T>(what: string, fn: () => Promise<T | false | undefined | null>, timeoutMs = 45_000, everyMs = 150): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out after ${timeoutMs}ms waiting for: ${what}`);
    await sleep(everyMs);
  }
}

class ManagedProcess {
  child?: ChildProcess;
  output = "";
  constructor(private readonly name: string, private readonly script: string, private readonly readyText: string | null) {}

  get alive(): boolean {
    return Boolean(this.child && this.child.exitCode === null && !this.child.killed);
  }

  async start(env: NodeJS.ProcessEnv): Promise<void> {
    this.output = "";
    this.child = spawn(process.execPath, [join(ROOT, this.script)], { env: { ...process.env, ...env }, cwd: ROOT, stdio: ["ignore", "pipe", "pipe"] });
    this.child.stdout!.on("data", (d) => (this.output += d));
    this.child.stderr!.on("data", (d) => (this.output += d));
    if (this.readyText) await waitFor(`${this.name} ready`, async () => this.output.includes(this.readyText!) || (this.child!.exitCode !== null ? Promise.reject(new Error(`${this.name} exited:\n${this.output}`)) : false), 30_000);
  }

  /** SIGKILL by default: no graceful shutdown, like a crashed container. */
  async kill(signal: NodeJS.Signals = "SIGKILL"): Promise<void> {
    const child = this.child;
    if (!child || child.exitCode !== null) return;
    const exited = new Promise<void>((r) => child.once("exit", () => r()));
    child.kill(signal);
    await exited;
  }
}

export interface UploadResult {
  documentId: string;
  versionId: string;
  versionNo: number;
}

/** Real API and worker processes against real Postgres and Redis, with a mock LLM. */
export class Harness {
  readonly mock = new MockOpenAi();
  readonly prisma = new PrismaClient({ datasources: { db: { url: dbUrl() } } });
  readonly redis = new IORedis(`${REDIS_BASE}/13`, { maxRetriesPerRequest: null });
  readonly api = new ManagedProcess("api", "backend/api/dist/main.js", "api listening");
  readonly worker = new ManagedProcess("worker", "backend/worker/dist/main.js", "consuming");
  port = 0;
  private cookie = "";
  private env: NodeJS.ProcessEnv = {};
  private readonly storageDir = mkdtempSync(join(tmpdir(), "e2e-uploads-"));
  private readonly logDir = mkdtempSync(join(tmpdir(), "e2e-logs-"));

  static async create(): Promise<Harness> {
    const h = new Harness();
    await h.init();
    return h;
  }

  private async init(): Promise<void> {
    const admin = new PrismaClient({ datasources: { db: { url: ADMIN_URL!.replace(/\/[^/]*$/, "/postgres") } } });
    try {
      if ((await admin.$queryRawUnsafe<unknown[]>("SELECT 1 FROM pg_database WHERE datname = 'app_e2e'")).length === 0) await admin.$executeRawUnsafe('CREATE DATABASE "app_e2e"');
    } finally {
      await admin.$disconnect();
    }
    execFileSync("pnpm", ["exec", "prisma", "migrate", "deploy"], { cwd: join(ROOT, "backend/packages/db"), env: { ...process.env, DATABASE_URL: dbUrl() }, stdio: "pipe" });
    await this.mock.start();
    this.port = await freePort();
    this.env = {
      DATABASE_URL: dbUrl(),
      REDIS_URL: `${REDIS_BASE}/13`,
      PORT: String(this.port),
      JWT_SECRET: "e2e-secret-e2e-secret-e2e-secret-e2e-secret",
      COOKIE_SAMESITE: "strict",
      COOKIE_SECURE: "false",
      ALLOWED_ORIGINS: "http://localhost:8080",
      STORAGE_DRIVER: "local",
      STORAGE_LOCAL_DIR: this.storageDir,
      STORAGE_SIGNING_SECRET: "e2e-storage-secret-e2e-storage-secret",
      STORAGE_PUBLIC_BASE_URL: `http://127.0.0.1:${this.port}`,
      UPLOAD_SWEEP_INTERVAL_MS: "0",
      LLM_PROVIDER: "openai",
      OPENAI_API_KEY: "e2e",
      OPENAI_MODEL: "mock",
      OPENAI_BASE_URL: this.mock.baseUrl,
      LLM_TIMEOUT_MS: "60000",
      EXTRACTION_LEASE_SECONDS: "3",
      SWEEP_INTERVAL_MS: "1000",
      REQUEUE_GRACE_SECONDS: "1",
      MAX_EXTRACTION_ATTEMPTS: "3",
      WORKER_CONCURRENCY: "2",
      QUEUE_LOCK_DURATION_MS: "4000",
      QUEUE_STALLED_INTERVAL_MS: "2000",
      LOG_DIR: this.logDir,
    };
  }

  /** Empties Postgres and Redis and recreates the creator user. Processes are left as they are. */
  async reset(): Promise<void> {
    const p = this.prisma;
    await p.review.deleteMany();
    await p.extractedValue.deleteMany();
    await p.extractionRun.deleteMany();
    await p.extractionJob.deleteMany();
    await p.document.updateMany({ data: { liveVersionId: null, latestVersionId: null } });
    await p.documentVersion.deleteMany();
    await p.document.deleteMany();
    await p.auditLog.deleteMany();
    await p.refreshToken.deleteMany();
    await p.user.deleteMany();
    await p.user.create({ data: { email: "creator@e2e.test", role: Role.creator, passwordHash: await hashPassword(PASSWORD) } });
    await p.user.create({ data: { email: "reviewer@e2e.test", role: Role.reviewer, passwordHash: await hashPassword(PASSWORD) } });
    await this.redis.flushall();
    this.mock.requests.length = 0;
    this.mock.mode = "ok";
    this.mock.delayMs = 0;
    this.cookie = "";
  }

  startApi = () => this.api.start(this.env);
  startWorker = () => this.worker.start(this.env);

  async close(): Promise<void> {
    await this.worker.kill("SIGKILL");
    await this.api.kill("SIGKILL");
    await this.mock.stop();
    this.redis.disconnect();
    await this.prisma.$disconnect();
  }

  async login(email = "creator@e2e.test"): Promise<void> {
    const res = await fetch(`${this.base}/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password: PASSWORD }) });
    if (res.status !== 200) throw new Error(`login failed: ${res.status}`);
    this.cookie = res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  }

  get base(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  async upload(type: string, file: string, documentId?: string): Promise<UploadResult> {
    const form = new FormData();
    if (!documentId) form.set("type", type);
    form.set("file", new Blob([new Uint8Array(fixture(file))], { type: "application/pdf" }), file);
    const res = await fetch(`${this.base}/documents${documentId ? `/${documentId}/versions` : ""}`, { method: "POST", headers: { cookie: this.cookie }, body: form });
    if (res.status !== 201) throw new Error(`upload failed: ${res.status} ${await res.text()}`);
    return (await res.json()) as UploadResult;
  }

  async getJson<T>(path: string): Promise<T> {
    const res = await fetch(`${this.base}${path}`, { headers: { cookie: this.cookie } });
    if (!res.ok) throw new Error(`GET ${path} -> ${res.status}`);
    return (await res.json()) as T;
  }

  async review(valueId: string, body: object): Promise<{ status: number; json: { versionIsLive?: boolean } }> {
    const res = await fetch(`${this.base}/values/${valueId}/review`, { method: "POST", headers: { cookie: this.cookie, "content-type": "application/json" }, body: JSON.stringify(body) });
    return { status: res.status, json: (await res.json()) as { versionIsLive?: boolean } };
  }

  async retry(versionId: string): Promise<number> {
    const res = await fetch(`${this.base}/versions/${versionId}/retry`, { method: "POST", headers: { cookie: this.cookie } });
    return res.status;
  }

  version = (id: string) => this.prisma.documentVersion.findUniqueOrThrow({ where: { id } });
  job = (versionId: string) => this.prisma.extractionJob.findFirstOrThrow({ where: { versionId } });
  status = async (id: string) => (await this.version(id)).status;

  waitForStatus(versionId: string, status: string, timeoutMs = 45_000) {
    return waitFor(`version ${versionId} to be ${status}`, async () => (await this.status(versionId)) === status, timeoutMs);
  }

  /** The invariants every recovery scenario must end in. */
  async expectExtractedOnce(versionId: string, fieldCount: number): Promise<void> {
    const v = await this.version(versionId);
    if (v.status !== "extracted") throw new Error(`version is ${v.status}: ${v.error}`);
    const values = await this.prisma.extractedValue.findMany({ where: { versionId } });
    if (values.length !== fieldCount) throw new Error(`expected ${fieldCount} values, found ${values.length}`);
    if (new Set(values.map((x) => x.field)).size !== values.length) throw new Error("duplicate values");
    const job = await this.job(versionId);
    if (job.status !== "succeeded") throw new Error(`job is ${job.status}`);
  }

  /** Nothing anywhere is left half-done. */
  async stuckVersions(): Promise<number> {
    return this.prisma.documentVersion.count({ where: { status: { in: ["queued", "extracting"] }, uploadStatus: "verified" } });
  }
}
