import "./extend-zod";
import { OpenAPIRegistry, OpenApiGeneratorV3 } from "@asteasolutions/zod-to-openapi";
import { z } from "zod";
import { ROUTES } from "./routes";

const toOpenApiPath = (path: string) => path.replace(/:(\w+)/g, "{$1}");

/** Builds the OpenAPI document from the shared zod contracts and the route table. Pure and deterministic. */
export function buildOpenApiDocument(): object {
  const registry = new OpenAPIRegistry();
  registry.registerComponent("securitySchemes", "cookieAuth", { type: "apiKey", in: "cookie", name: "access_token" });

  for (const r of ROUTES) {
    const content = (schema: z.ZodTypeAny) => ({ "application/json": { schema } });
    registry.registerPath({
      method: r.method,
      path: toOpenApiPath(r.path),
      summary: r.summary,
      tags: [r.tag],
      security: r.access === "public" ? [] : [{ cookieAuth: [] }],
      // Read by a test that compares it with the role the controller really enforces.
      "x-min-role": r.access,
      request: {
        params: r.params ? z.object(r.params) : undefined,
        query: r.query,
        body: r.body
          ? { required: true, content: content(r.body) }
          : r.multipart
            ? { required: true, content: { "multipart/form-data": { schema: r.multipart } } }
            : undefined,
      },
      responses: Object.fromEntries(
        Object.entries(r.responses).map(([status, schema]) => [status, typeof schema === "string" ? { description: schema } : { description: status.startsWith("2") ? "Success" : "Error", content: content(schema) }]),
      ),
    } as Parameters<OpenAPIRegistry["registerPath"]>[0]);
  }

  return new OpenApiGeneratorV3(registry.definitions).generateDocument({
    openapi: "3.0.3",
    info: { title: "Document review API", version: "1.0.0", description: "Cookie-authenticated. Roles: creator > reviewer > read_only. Generated from @app/contracts; do not edit by hand." },
    servers: [{ url: "/api" }],
  });
}
