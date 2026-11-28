import { createHash, randomBytes } from "node:crypto";
import { Injectable } from "@nestjs/common";
import { JwtService } from "@nestjs/jwt";
import { ROLES, type AccessTokenPayload } from "@app/contracts";
import { AppConfig } from "../config/app-config";

/** Signs and verifies access tokens and generates opaque refresh tokens. */
@Injectable()
export class TokenService {
  constructor(
    private readonly jwt: JwtService,
    private readonly config: AppConfig,
  ) {}

  signAccess(payload: AccessTokenPayload): Promise<string> {
    return this.jwt.signAsync(payload, { algorithm: "HS256", expiresIn: this.config.accessTtlSeconds });
  }

  /** Returns the payload, or null for any invalid, expired or tampered token. */
  async verifyAccess(token: string): Promise<AccessTokenPayload | null> {
    try {
      const p = await this.jwt.verifyAsync<AccessTokenPayload>(token, { algorithms: ["HS256"] });
      if (!p.sub || !p.email || !ROLES.includes(p.role)) return null;
      return { sub: p.sub, email: p.email, role: p.role };
    } catch {
      return null;
    }
  }

  newRefreshToken(): string {
    return randomBytes(32).toString("base64url");
  }

  hashRefreshToken(token: string): string {
    return createHash("sha256").update(token).digest("hex");
  }
}
