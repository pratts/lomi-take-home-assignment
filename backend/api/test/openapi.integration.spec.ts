import "reflect-metadata";
import { RequestMethod, type INestApplication } from "@nestjs/common";
import { METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants";
import { ModulesContainer } from "@nestjs/core";
import { Test } from "@nestjs/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MIN_ROLE_KEY } from "../src/auth/decorators/min-role";
import { IS_PUBLIC_KEY } from "../src/auth/decorators/public";
import { AppModule } from "../src/app.module";
import { buildOpenApiDocument } from "../src/openapi/document";
import { ensureDatabase, testDatabaseUrl } from "./helpers/env";

const url = testDatabaseUrl;
// Served for the local storage driver only; authenticated by its signed URL, not part of the public API.
const INTERNAL = new Set(["PUT /storage/upload/*key"]);

interface Found {
  key: string;
  access: string | undefined;
}

describe.skipIf(!url)("openapi.json describes the real API (integration)", () => {
  let app: INestApplication;

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    await ensureDatabase(url!);
    Object.assign(process.env, { UPLOAD_SWEEP_INTERVAL_MS: "0" });
    app = (await Test.createTestingModule({ imports: [AppModule] }).compile()).createNestApplication();
    await app.init();
  });
  afterAll(async () => app?.close());

  function liveRoutes(): Found[] {
    const out: Found[] = [];
    for (const mod of app.get(ModulesContainer).values()) {
      for (const wrapper of mod.controllers.values()) {
        const ctrl = wrapper.metatype as (new () => object) | null;
        if (!ctrl) continue;
        const prefix = String(Reflect.getMetadata(PATH_METADATA, ctrl) ?? "");
        for (const name of Object.getOwnPropertyNames(ctrl.prototype)) {
          const handler = (ctrl.prototype as Record<string, unknown>)[name] as object;
          const method = Reflect.getMetadata(METHOD_METADATA, handler) as RequestMethod | undefined;
          if (method === undefined) continue;
          const path = `/${[prefix, String(Reflect.getMetadata(PATH_METADATA, handler) ?? "")].join("/")}`.replace(/\/+/g, "/").replace(/\/$/, "") || "/";
          const isPublic = Reflect.getMetadata(IS_PUBLIC_KEY, handler) ?? Reflect.getMetadata(IS_PUBLIC_KEY, ctrl);
          const role = Reflect.getMetadata(MIN_ROLE_KEY, handler) ?? Reflect.getMetadata(MIN_ROLE_KEY, ctrl);
          out.push({ key: `${RequestMethod[method]} ${path}`, access: isPublic ? "public" : role });
        }
      }
    }
    return out.filter((r) => !INTERNAL.has(r.key));
  }

  it("documents every route the API serves, and nothing it does not", () => {
    const live = liveRoutes().map((r) => r.key).sort();
    const doc = buildOpenApiDocument() as { paths: Record<string, Record<string, unknown>> };
    const documented = Object.entries(doc.paths)
      .flatMap(([path, ops]) => Object.keys(ops).map((m) => `${m.toUpperCase()} ${path.replace(/\{(\w+)\}/g, ":$1")}`))
      .sort();
    expect(documented).toEqual(live);
  });

  it("states, for every route, the same minimum role the controller enforces", () => {
    const live = new Map(liveRoutes().map((r) => [r.key, r.access]));
    const doc = buildOpenApiDocument() as { paths: Record<string, Record<string, Record<string, string>>> };
    for (const [path, ops] of Object.entries(doc.paths)) {
      for (const [method, op] of Object.entries(ops)) {
        const key = `${method.toUpperCase()} ${path.replace(/\{(\w+)\}/g, ":$1")}`;
        expect(op["x-min-role"], key).toBe(live.get(key));
      }
    }
  });

  it("no live route is left without a role or an explicit @Public (deny by default stays true)", () => {
    for (const r of liveRoutes()) expect(r.access, r.key).toBeTruthy();
  });
});


