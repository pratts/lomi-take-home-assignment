import { Injectable } from "@nestjs/common";
import type { CookieOptions, Request, Response } from "express";
import { AppConfig } from "../config/app-config";

export const ACCESS_COOKIE = "access_token";
export const REFRESH_COOKIE = "refresh_token";

/** The only place that knows about auth cookies. */
@Injectable()
export class AuthCookieService {
  constructor(private readonly config: AppConfig) {}

  set(res: Response, tokens: { access: string; refresh: string }): void {
    res.cookie(ACCESS_COOKIE, tokens.access, { ...this.base("/"), maxAge: this.config.accessTtlSeconds * 1000 });
    res.cookie(REFRESH_COOKIE, tokens.refresh, {
      ...this.base(this.config.cookie.authPath),
      maxAge: this.config.refreshTtlSeconds * 1000,
    });
  }

  clear(res: Response): void {
    res.clearCookie(ACCESS_COOKIE, this.base("/"));
    res.clearCookie(REFRESH_COOKIE, this.base(this.config.cookie.authPath));
  }

  readAccess(req: Request): string | undefined {
    return req.cookies?.[ACCESS_COOKIE];
  }

  readRefresh(req: Request): string | undefined {
    return req.cookies?.[REFRESH_COOKIE];
  }

  private base(path: string): CookieOptions {
    const { sameSite, secure, domain } = this.config.cookie;
    return { httpOnly: true, secure, sameSite, domain, path };
  }
}
