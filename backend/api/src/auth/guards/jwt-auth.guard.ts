import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { Request } from "express";
import { AuthCookieService } from "../auth-cookie.service";
import { IS_PUBLIC_KEY } from "../decorators/public";
import type { RequestUser } from "../decorators/current-user";
import { TokenService } from "../token.service";

/** Authenticates from the access-token cookie and attaches the user to the request. */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly cookies: AuthCookieService,
    private readonly tokens: TokenService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [context.getHandler(), context.getClass()])) return true;

    const req = context.switchToHttp().getRequest<Request & { user?: RequestUser }>();
    const token = this.cookies.readAccess(req);
    const payload = token ? await this.tokens.verifyAccess(token) : null;
    if (!payload) throw new UnauthorizedException("Not authenticated");
    req.user = { id: payload.sub, email: payload.email, role: payload.role };
    return true;
  }
}
