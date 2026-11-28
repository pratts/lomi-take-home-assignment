import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from "@nestjs/common";
import type { Request } from "express";
import { AppConfig } from "../../config/app-config";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * CSRF defence on top of SameSite cookies: a state-changing request that carries an
 * Origin header must come from an allowed origin. Browsers always send Origin on
 * cross-site POSTs; non-browser clients (curl, tests) omit it and are unaffected.
 */
@Injectable()
export class OriginGuard implements CanActivate {
  constructor(private readonly config: AppConfig) {}

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request>();
    if (SAFE_METHODS.has(req.method)) return true;
    const origin = req.headers.origin;
    if (origin === undefined) return true;
    if (this.config.allowedOrigins.includes(origin)) return true;
    throw new ForbiddenException("Origin not allowed");
  }
}
