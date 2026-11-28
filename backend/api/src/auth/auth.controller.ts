import { Body, Controller, Get, HttpCode, Post, Req, Res, UnauthorizedException } from "@nestjs/common";
import type { Request, Response } from "express";
import { loginSchema, type AuthUser, type LoginDto } from "@app/contracts";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { AuthCookieService } from "./auth-cookie.service";
import { AuthService } from "./auth.service";
import { CurrentUser } from "./decorators/current-user";
import { MinRole } from "./decorators/min-role";
import { Public } from "./decorators/public";

@Controller("auth")
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly cookies: AuthCookieService,
  ) {}

  @Public()
  @Post("login")
  @HttpCode(200)
  async login(@Body(new ZodValidationPipe(loginSchema)) dto: LoginDto, @Res({ passthrough: true }) res: Response): Promise<{ user: AuthUser }> {
    const { user, access, refresh } = await this.auth.login(dto.email, dto.password);
    this.cookies.set(res, { access, refresh });
    return { user };
  }

  @Public()
  @Post("refresh")
  @HttpCode(200)
  async refresh(@Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<{ user: AuthUser }> {
    const token = this.cookies.readRefresh(req);
    if (!token) throw new UnauthorizedException("Missing refresh token");
    try {
      const { user, access, refresh } = await this.auth.refresh(token);
      this.cookies.set(res, { access, refresh });
      return { user };
    } catch (err) {
      this.cookies.clear(res);
      throw err;
    }
  }

  @Public()
  @Post("logout")
  @HttpCode(204)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<void> {
    await this.auth.logout(this.cookies.readRefresh(req));
    this.cookies.clear(res);
  }

  @MinRole("read_only")
  @Get("me")
  me(@CurrentUser() user: AuthUser): { user: AuthUser } {
    return { user };
  }
}
