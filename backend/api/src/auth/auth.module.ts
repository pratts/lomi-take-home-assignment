import { Module } from "@nestjs/common";
import { APP_GUARD, APP_INTERCEPTOR } from "@nestjs/core";
import { JwtModule } from "@nestjs/jwt";
import { AuditInterceptor } from "../audit/audit.interceptor";
import { AppConfig } from "../config/app-config";
import { UsersService } from "../users/users.service";
import { AuthCookieService } from "./auth-cookie.service";
import { AuthController } from "./auth.controller";
import { AuthService } from "./auth.service";
import { JwtAuthGuard } from "./guards/jwt-auth.guard";
import { OriginGuard } from "./guards/origin.guard";
import { RolesGuard } from "./guards/roles.guard";
import { RefreshTokenService } from "./refresh-token.service";
import { TokenService } from "./token.service";

@Module({
  imports: [
    JwtModule.registerAsync({
      inject: [AppConfig],
      useFactory: (config: AppConfig) => ({ secret: config.jwtSecret }),
    }),
  ],
  controllers: [AuthController],
  providers: [
    UsersService,
    AuthService,
    TokenService,
    RefreshTokenService,
    AuthCookieService,
    // Guards run in registration order: origin (CSRF) -> authentication -> role.
    { provide: APP_GUARD, useClass: OriginGuard },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
    { provide: APP_INTERCEPTOR, useExisting: AuditInterceptor },
  ],
  exports: [TokenService, AuthCookieService],
})
export class AuthModule {}
