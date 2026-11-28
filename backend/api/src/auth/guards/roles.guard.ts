import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { ROLE_LEVEL, type Role } from "@app/contracts";
import { MIN_ROLE_KEY } from "../decorators/min-role";
import { IS_PUBLIC_KEY } from "../decorators/public";
import type { RequestUser } from "../decorators/current-user";

/** Deny by default: an authenticated route must declare @MinRole(...) to be reachable. */
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, targets)) return true;

    const min = this.reflector.getAllAndOverride<Role | undefined>(MIN_ROLE_KEY, targets);
    const user = context.switchToHttp().getRequest<{ user?: RequestUser }>().user;
    if (!min || !user || ROLE_LEVEL[user.role] < ROLE_LEVEL[min]) {
      throw new ForbiddenException("Insufficient role");
    }
    return true;
  }
}
