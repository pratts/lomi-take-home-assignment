import { ForbiddenException, type ExecutionContext } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { describe, expect, it } from "vitest";
import { ROLES, type Role } from "@app/contracts";
import { IS_PUBLIC_KEY } from "../decorators/public";
import { MIN_ROLE_KEY } from "../decorators/min-role";
import { RolesGuard } from "./roles.guard";

function ctx(user: { role: Role } | undefined, meta: Record<string, unknown>): ExecutionContext {
  const handler = () => undefined;
  const klass = class {};
  const reflector = { getAllAndOverride: (key: string) => meta[key] } as unknown as Reflector;
  const context = { getHandler: () => handler, getClass: () => klass, switchToHttp: () => ({ getRequest: () => ({ user }) }) } as unknown as ExecutionContext;
  (context as unknown as { reflector: Reflector }).reflector = reflector;
  return context;
}

function guardFor(meta: Record<string, unknown>) {
  return new RolesGuard({ getAllAndOverride: (key: string) => meta[key] } as unknown as Reflector);
}

describe("RolesGuard", () => {
  const expected: Record<Role, Role[]> = {
    // minimum role -> roles that may pass
    creator: ["creator"],
    reviewer: ["creator", "reviewer"],
    read_only: ["creator", "reviewer", "read_only"],
  };

  for (const min of ROLES) {
    for (const role of ROLES) {
      const allowed = expected[min].includes(role);
      it(`${role} ${allowed ? "may" : "may not"} access a route requiring ${min}`, () => {
        const guard = guardFor({ [MIN_ROLE_KEY]: min });
        const run = () => guard.canActivate(ctx({ role }, { [MIN_ROLE_KEY]: min }));
        if (allowed) expect(run()).toBe(true);
        else expect(run).toThrow(ForbiddenException);
      });
    }
  }

  it("denies an authenticated route that declares no minimum role", () => {
    expect(() => guardFor({}).canActivate(ctx({ role: "creator" }, {}))).toThrow(ForbiddenException);
  });

  it("denies when no user is attached", () => {
    expect(() => guardFor({ [MIN_ROLE_KEY]: "read_only" }).canActivate(ctx(undefined, {}))).toThrow(ForbiddenException);
  });

  it("lets public routes through", () => {
    expect(guardFor({ [IS_PUBLIC_KEY]: true }).canActivate(ctx(undefined, {}))).toBe(true);
  });
});
