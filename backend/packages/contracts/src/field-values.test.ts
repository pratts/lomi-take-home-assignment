import { describe, expect, it } from "vitest";
import { fieldValueError } from "./field-values";

describe("fieldValueError", () => {
  it.each([["2025-09-14", true], ["2025-9-14", false], ["14/09/2025", false], ["2025-13-01", false], ["2025-02-30", false], ["2024-02-29", true], ["", false]])("date %j valid=%s", (v, ok) => {
    expect(fieldValueError("date", v) === null).toBe(ok);
  });
  it.each(["money", "number", "percent"] as const)("%s accepts plain numbers only", (t) => {
    for (const ok of ["0", "12", "-3", "4.25", "2350.00"]) expect(fieldValueError(t, ok)).toBeNull();
    for (const bad of ["$5", "5,000", "5%", "1e3", " 5", "4.", ".5", "abc", ""]) expect(fieldValueError(t, bad)).toMatch(/plain/);
  });
  it("accepts any string for strings", () => {
    expect(fieldValueError("string", "anything at all")).toBeNull();
  });
});
