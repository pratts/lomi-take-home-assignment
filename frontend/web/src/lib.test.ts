import { describe, expect, it } from "vitest";
import type { VersionStatus } from "./api/types";
import { attentionOf, byAttention, formatValue, humanize, validateInput } from "./lib";
import { progress, summary, version } from "./test/factories";

describe("formatValue", () => {
  it("formats money, percent, and leaves text and dates alone", () => {
    expect(formatValue("money", "5230.29")).toBe("$5,230.29");
    expect(formatValue("money", "1985")).toBe("$1,985.00");
    expect(formatValue("percent", "4.2")).toBe("4.2%");
    expect(formatValue("date", "2025-09-14")).toBe("2025-09-14");
    expect(formatValue("string", "INV-1")).toBe("INV-1");
    expect(formatValue("number", "24")).toBe("24");
  });
  it("shows a dash for nothing", () => {
    expect(formatValue("money", null)).toBe("—");
    expect(formatValue("string", "")).toBe("—");
  });
});

describe("validateInput", () => {
  it("mirrors the server's rules", () => {
    expect(validateInput("date", "2025-09-14")).toBeNull();
    expect(validateInput("date", "14/09/2025")).toMatch(/YYYY-MM-DD/);
    expect(validateInput("date", "2025-02-30")).toMatch(/YYYY-MM-DD/);
    expect(validateInput("money", "2350.00")).toBeNull();
    expect(validateInput("money", "$2,350")).toMatch(/plain number/);
    expect(validateInput("percent", "4.2%")).toMatch(/plain number/);
    expect(validateInput("string", "anything")).toBeNull();
    expect(validateInput("string", "   ")).toBe("Enter a value");
  });
});

describe("humanize", () => {
  it("makes field names readable", () => expect(humanize("year_over_year_rent_growth")).toBe("Year over year rent growth"));
});

describe("attention", () => {
  const doc = (id: string, status: VersionStatus, pending: number, createdAt = "2026-01-01T00:00:00Z") =>
    summary({ id, createdAt, currentVersion: version({ status, progress: progress({ pending, total: 5, approved: 5 - pending }) }) });

  it("classifies what a person has to do", () => {
    expect(attentionOf(doc("a", "extracted", 2))).toBe("review");
    expect(attentionOf(doc("a", "extracted", 0))).toBe("done");
    expect(attentionOf(doc("a", "failed", 0))).toBe("failed");
    expect(attentionOf(doc("a", "extracting", 0))).toBe("processing");
    expect(attentionOf(doc("a", "queued", 0))).toBe("processing");
    expect(attentionOf(doc("a", "rejected", 0))).toBe("other");
    expect(attentionOf(summary({ currentVersion: null }))).toBe("other");
  });

  it("sorts what needs attention first, newest first within a group", () => {
    const docs = [doc("done", "extracted", 0), doc("proc", "extracting", 0), doc("fail", "failed", 0), doc("rev-old", "extracted", 3, "2026-01-01T00:00:00Z"), doc("rev-new", "extracted", 1, "2026-02-01T00:00:00Z")];
    expect([...docs].sort(byAttention).map((d) => d.id)).toEqual(["rev-new", "rev-old", "fail", "proc", "done"]);
  });
});
