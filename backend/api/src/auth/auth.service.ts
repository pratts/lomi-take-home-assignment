import { Injectable, UnauthorizedException } from "@nestjs/common";
import type { AuthUser } from "@app/contracts";
import { hashPassword, verifyPassword, type User } from "@app/db";
import { AuditService } from "../audit/audit.service";
import { UsersService } from "../users/users.service";
import { RefreshTokenService } from "./refresh-token.service";
import { TokenService } from "./token.service";

export interface AuthResult {
  user: AuthUser;
  access: string;
  refresh: string;
}

// Verified against when the email is unknown, so timing does not reveal which emails exist.
let dummyHash: Promise<string> | undefined;

@Injectable()
export class AuthService {
  constructor(
    private readonly users: UsersService,
    private readonly tokens: TokenService,
    private readonly refreshTokens: RefreshTokenService,
    private readonly audit: AuditService,
  ) {}

  async login(email: string, password: string): Promise<AuthResult> {
    const user = await this.users.findByEmail(email);
    const hash = user?.passwordHash ?? (await (dummyHash ??= hashPassword("dummy-password")));
    const ok = await verifyPassword(hash, password);
    if (!user || !ok) {
      await this.audit.record({ action: "auth.login_failed", entity: "user", payload: { email: email.toLowerCase() } });
      throw new UnauthorizedException("Invalid email or password");
    }
    await this.audit.record({ actorId: user.id, action: "auth.login", entity: "user", entityId: user.id });
    return this.issueFor(user, await this.refreshTokens.issue(user.id));
  }

  async refresh(refreshToken: string): Promise<AuthResult> {
    const { userId, refresh } = await this.refreshTokens.rotate(refreshToken);
    const user = await this.users.findById(userId);
    if (!user) throw new UnauthorizedException("Invalid refresh token");
    await this.audit.record({ actorId: user.id, action: "auth.refresh", entity: "user", entityId: user.id });
    return this.issueFor(user, refresh);
  }

  async logout(refreshToken: string | undefined): Promise<void> {
    if (!refreshToken) return;
    const userId = await this.refreshTokens.revokeByToken(refreshToken);
    if (userId) await this.audit.record({ actorId: userId, action: "auth.logout", entity: "user", entityId: userId });
  }

  private async issueFor(user: User, refresh: string): Promise<AuthResult> {
    const access = await this.tokens.signAccess({ sub: user.id, email: user.email, role: user.role });
    return { user: { id: user.id, email: user.email, role: user.role }, access, refresh };
  }
}
