import { Controller, Get, ServiceUnavailableException } from "@nestjs/common";
import { Public } from "./auth/decorators/public";
import { PrismaService } from "./prisma/prisma.service";

/** Liveness + database reachability, for container and load-balancer health checks. No data is exposed. */
@Controller("health")
export class HealthController {
  constructor(private readonly prisma: PrismaService) {}

  @Public()
  @Get()
  async check(): Promise<{ status: "ok" }> {
    try {
      await this.prisma.$queryRaw`SELECT 1`;
    } catch {
      throw new ServiceUnavailableException("Database unreachable");
    }
    return { status: "ok" };
  }
}
