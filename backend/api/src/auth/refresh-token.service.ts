import { randomUUID } from "node:crypto";
import { Injectable, UnauthorizedException } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import { AuditService } from "../audit/audit.service";
import { AppConfig } from "../config/app-config";
import { TokenService } from "./token.service";

/** Stores hashed refresh tokens, rotates them on use, and revokes a family on reuse. */
@Injectable()
export class RefreshTokenService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tokens: TokenService,
    private readonly audit: AuditService,
    private readonly config: AppConfig,
  ) {}

  async issue(userId: string, familyId: string = randomUUID()): Promise<string> {
    const token = this.tokens.newRefreshToken();
    await this.prisma.refreshToken.create({
      data: {
        userId,
        familyId,
        tokenHash: this.tokens.hashRefreshToken(token),
        expiresAt: new Date(Date.now() + this.config.refreshTtlSeconds * 1000),
      },
    });
    return token;
  }

  /** Consumes `token` and returns the owner plus a replacement token in the same family. */
  async rotate(token: string): Promise<{ userId: string; refresh: string }> {
    const row = await this.prisma.refreshToken.findUnique({ where: { tokenHash: this.tokens.hashRefreshToken(token) } });
    if (!row) throw new UnauthorizedException("Invalid refresh token");

    if (row.revokedAt) {
      await this.revokeFamily(row.familyId);
      await this.audit.record({ actorId: row.userId, action: "auth.refresh_reuse_detected", entity: "refresh_token", entityId: row.familyId });
      throw new UnauthorizedException("Invalid refresh token");
    }
    if (row.expiresAt <= new Date()) throw new UnauthorizedException("Refresh token expired");

    // Atomic claim: only one concurrent caller can revoke this row.
    const claimed = await this.prisma.refreshToken.updateMany({ where: { id: row.id, revokedAt: null }, data: { revokedAt: new Date() } });
    if (claimed.count === 0) {
      await this.revokeFamily(row.familyId);
      throw new UnauthorizedException("Invalid refresh token");
    }
    return { userId: row.userId, refresh: await this.issue(row.userId, row.familyId) };
  }

  async revokeByToken(token: string): Promise<string | null> {
    const row = await this.prisma.refreshToken.findUnique({ where: { tokenHash: this.tokens.hashRefreshToken(token) } });
    if (!row) return null;
    await this.revokeFamily(row.familyId);
    return row.userId;
  }

  private revokeFamily(familyId: string): Promise<unknown> {
    return this.prisma.refreshToken.updateMany({ where: { familyId, revokedAt: null }, data: { revokedAt: new Date() } });
  }
}
