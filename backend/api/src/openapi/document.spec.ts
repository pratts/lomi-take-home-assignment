import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildOpenApiDocument } from "./document";

describe("openapi.json", () => {
  const generated = JSON.parse(JSON.stringify(buildOpenApiDocument()));

  it("is up to date: the committed file equals what the code generates (run the api build to refresh)", () => {
    const committed = JSON.parse(readFileSync(join(__dirname, "../../openapi.json"), "utf8"));
    expect(committed).toEqual(generated);
  });

  it("uses cookie auth everywhere except the public auth routes", () => {
    expect(generated.components.securitySchemes.cookieAuth).toMatchObject({ type: "apiKey", in: "cookie", name: "access_token" });
    for (const [path, ops] of Object.entries<Record<string, { security: unknown[]; "x-min-role": string }>>(generated.paths)) {
      for (const [method, op] of Object.entries(ops)) {
        const open = op["x-min-role"] === "public";
        expect(op.security.length === 0, `${method} ${path}`).toBe(open);
      }
    }
  });

  it("names the shared schemas so clients get readable types", () => {
    expect(Object.keys(generated.components.schemas)).toEqual(expect.arrayContaining(["Value", "VersionSummary", "DocumentDetail", "ReviewRequest", "ReviewResponse", "Progress"]));
  });
});
