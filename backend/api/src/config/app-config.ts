import { z } from "zod";

const envSchema = z.object({
  PORT: z.coerce.number().default(3000),
  JWT_SECRET: z.string().min(32, "JWT_SECRET must be at least 32 characters"),
  JWT_ACCESS_TTL: z.coerce.number().int().positive().default(900),
  JWT_REFRESH_TTL: z.coerce.number().int().positive().default(604800),
  COOKIE_SAMESITE: z.enum(["strict", "lax", "none"]).default("strict"),
  COOKIE_SECURE: z.enum(["true", "false"]).default("false"),
  COOKIE_DOMAIN: z.string().optional(),
  // Path prefix under which the browser sees the API (e.g. "/api" behind the nginx proxy).
  COOKIE_PATH_PREFIX: z.string().default(""),
  ALLOWED_ORIGINS: z.string().default(""),
});

export class AppConfig {
  readonly port: number;
  readonly jwtSecret: string;
  readonly accessTtlSeconds: number;
  readonly refreshTtlSeconds: number;
  readonly cookie: { sameSite: "strict" | "lax" | "none"; secure: boolean; domain?: string; authPath: string };
  readonly allowedOrigins: string[];

  constructor(env: NodeJS.ProcessEnv = process.env) {
    const e = envSchema.parse(env);
    this.port = e.PORT;
    this.jwtSecret = e.JWT_SECRET;
    this.accessTtlSeconds = e.JWT_ACCESS_TTL;
    this.refreshTtlSeconds = e.JWT_REFRESH_TTL;
    this.cookie = {
      sameSite: e.COOKIE_SAMESITE,
      // SameSite=None is rejected by browsers without Secure.
      secure: e.COOKIE_SECURE === "true" || e.COOKIE_SAMESITE === "none",
      domain: e.COOKIE_DOMAIN || undefined,
      authPath: `${e.COOKIE_PATH_PREFIX}/auth`,
    };
    this.allowedOrigins = e.ALLOWED_ORIGINS.split(",").map((o) => o.trim()).filter(Boolean);
  }
}
