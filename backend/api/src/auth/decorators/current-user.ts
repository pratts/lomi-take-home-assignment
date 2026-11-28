import { createParamDecorator, ExecutionContext } from "@nestjs/common";
import type { AuthUser } from "@app/contracts";

/** The user as read from the access token. Never from the request body. */
export type RequestUser = AuthUser;

export const CurrentUser = createParamDecorator((_data: unknown, ctx: ExecutionContext): RequestUser => {
  return ctx.switchToHttp().getRequest<{ user: RequestUser }>().user;
});
