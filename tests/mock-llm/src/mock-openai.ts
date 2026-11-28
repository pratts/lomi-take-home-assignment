import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { DOCUMENT_FIELDS, type DocumentType } from "@app/contracts";

export interface MockRequest {
  documentType: string;
  /** The first line of the document, to tell versions apart in assertions. */
  documentHead: string;
  startedAt: number;
  finishedAt?: number;
}

type Found = { value: string; evidence: string } | null;

const isoDate = (text: string): string => new Date(`${text} UTC`).toISOString().slice(0, 10);
const money = (s: string): string => s.replace(/,/g, "");

/** Deterministic "model": pulls each field out of the document text with regexes and quotes the match. */
const FINDERS: Record<DocumentType, Record<string, (doc: string) => Found>> = {
  invoice: {
    invoice_number: (d) => hit(d, /Invoice Number: (\S+)/),
    issue_date: (d) => hit(d, /Issue Date: (\d{4}-\d{2}-\d{2})/),
    due_date: (d) => hit(d, /Due Date: (\d{4}-\d{2}-\d{2})/),
    vendor_name: (d) => ({ value: d.split("\n")[0], evidence: d.split("\n")[0] }),
    total_amount: (d) => hit(d, /Total Due: \$([\d,]+\.\d{2})/, money),
  },
  lease: {
    tenant_name: (d) => hit(d, /and (\w+ \w+) \("Tenant"\)/),
    monthly_rent: (d) => hit(d, /monthly rent of \$([\d,]+\.\d{2})/, money),
    security_deposit: (d) => hit(d, /the sum of \$([\d,]+\.\d{2}) as a security deposit/, money),
    lease_start: (d) => hit(d, /commencing on (\w+ \d{1,2}, \d{4})/, isoDate),
    term_months: (d) => hit(d, /\((\d+)\)\s+months/),
  },
  market_report: {
    report_quarter: (d) => hit(d, /Reporting Period: (Q\d \d{4})/),
    market_area: (d) => hit(d, /Market Area: ([^\n]+)/),
    vacancy_rate: (d) => hit(d, /vacancy rate declined to ([\d.]+)%/),
    average_rent_1br: (d) => hit(d, /one-bedroom unit reached \$([\d,]+)/, money),
    year_over_year_rent_growth: (d) => hit(d, /year-over-year increase of ([\d.]+)%/),
    median_household_income: () => null,
  },
};

function hit(doc: string, re: RegExp, map: (s: string) => string = (s) => s): Found {
  const m = re.exec(doc);
  return m ? { value: map(m[1]), evidence: m[0] } : null;
}

export function mockAnswer(prompt: string): string {
  const type = /Document type: (\w+)/.exec(prompt)?.[1] as DocumentType | undefined;
  const doc = prompt.split("<document>\n")[1]?.split("\n</document>")[0] ?? "";
  if (!type || !FINDERS[type]) throw new Error(`mock: unknown document type ${type}`);
  const values = DOCUMENT_FIELDS[type].map(({ field }) => {
    const found = FINDERS[type][field](doc);
    return found ? { field, ...found, reason: null } : { field, value: null, evidence: null, reason: "Not found in the document" };
  });
  return JSON.stringify({ values });
}

export interface MockOptions {
  port?: number;
  host?: string;
  delayMs?: number;
}

/** A local stand-in for the OpenAI chat completions API: slow on demand, failing on demand, free. */
export class MockOpenAi {
  delayMs: number;
  /** ok: answer; error: HTTP 500; hang: never answer. */
  mode: "ok" | "error" | "hang" = "ok";
  readonly requests: MockRequest[] = [];
  private server?: Server;
  private readonly sockets = new Set<import("node:net").Socket>();

  constructor(private readonly opts: MockOptions = {}) {
    this.delayMs = opts.delayMs ?? 0;
  }

  get baseUrl(): string {
    return `http://127.0.0.1:${(this.server!.address() as AddressInfo).port}/v1`;
  }

  async start(): Promise<void> {
    this.server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => void this.handle(Buffer.concat(chunks).toString("utf8"), res));
    });
    this.server.on("connection", (s) => {
      this.sockets.add(s);
      s.on("close", () => this.sockets.delete(s));
    });
    await new Promise<void>((resolve) => this.server!.listen(this.opts.port ?? 0, this.opts.host ?? "127.0.0.1", resolve));
  }

  async stop(): Promise<void> {
    for (const s of this.sockets) s.destroy();
    await new Promise<void>((resolve) => (this.server ? this.server.close(() => resolve()) : resolve()));
  }

  private async handle(body: string, res: import("node:http").ServerResponse): Promise<void> {
    const payload = JSON.parse(body) as { messages: Array<{ role: string; content: string }> };
    const user = payload.messages.find((m) => m.role === "user")?.content ?? "";
    const doc = user.split("<document>\n")[1] ?? "";
    const entry: MockRequest = { documentType: /Document type: (\w+)/.exec(user)?.[1] ?? "?", documentHead: doc.split("\n").slice(0, 4).join(" | "), startedAt: Date.now() };
    this.requests.push(entry);
    if (this.mode === "hang") return;
    if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
    if (res.destroyed) return;
    entry.finishedAt = Date.now();
    if (this.mode === "error") {
      res.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ error: { message: "mock upstream failure" } }));
      return;
    }
    const content = mockAnswer(user);
    res.writeHead(200, { "content-type": "application/json" }).end(
      JSON.stringify({ id: "chatcmpl-mock", object: "chat.completion", model: "mock", choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content, refusal: null } }] }),
    );
  }
}
