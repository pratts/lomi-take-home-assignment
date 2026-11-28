import { CallHandler, ExecutionContext, HttpException, Injectable, NestInterceptor } from "@nestjs/common";
import type { Request, Response } from "express";
import { Observable, tap } from "rxjs";
import { AuditService } from "./audit.service";
import type { RequestUser } from "../auth/decorators/current-user";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Records every state-changing request (who, what route, outcome). Request bodies are
 * never stored. /auth/* is skipped because AuthService writes explicit, richer events.
 */
@Injectable()
export class AuditInterceptor implements NestInterceptor {
  constructor(private readonly audit: AuditService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = context.switchToHttp().getRequest<Request & { user?: RequestUser }>();
    if (SAFE_METHODS.has(req.method) || req.path.startsWith("/auth/")) return next.handle();

    const write = (status: number) =>
      void this.audit.record({
        actorId: req.user?.id,
        action: `http.${req.method}`,
        entity: "route",
        entityId: req.route?.path ?? req.path,
        payload: { path: req.path, status },
      });

    return next.handle().pipe(
      tap({
        next: () => write(context.switchToHttp().getResponse<Response>().statusCode),
        error: (err: unknown) => write(err instanceof HttpException ? err.getStatus() : 500),
      }),
    );
  }
}
