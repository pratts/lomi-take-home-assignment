import { describe, expect, it } from "vitest";
import { can, hasRole } from "./roles";

describe("roles", () => {
  it.each([
    ["creator", { upload: true, review: true, retry: true }],
    ["reviewer", { upload: false, review: true, retry: true }],
    ["read_only", { upload: false, review: false, retry: false }],
  ] as const)("%s", (role, expected) => {
    for (const [action, allowed] of Object.entries(expected)) expect(can(role, action as "upload"), action).toBe(allowed);
  });
  it("nobody signed in can do nothing", () => {
    expect(can(undefined, "review")).toBe(false);
    expect(hasRole(undefined, "read_only")).toBe(false);
  });
  it("is hierarchical", () => {
    expect(hasRole("creator", "reviewer")).toBe(true);
    expect(hasRole("reviewer", "creator")).toBe(false);
    expect(hasRole("reviewer", "read_only")).toBe(true);
  });
});
