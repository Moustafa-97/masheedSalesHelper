import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Req, Res } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request, Response } from 'express';
import { CurrentUser, Public, Roles } from '../common/auth.decorators.js';
import { Role, User } from '../users/user.entity.js';
import { ChangePasswordDto, LoginDto, TwoFactorDto, UpdateProfileDto, VerifyCodeDto } from './auth.dto.js';
import { AUTH_COOKIE } from './auth.guard.js';
import { AuthService, ClientInfo, TRUSTED_DAYS } from './auth.service.js';

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
export const DEVICE_COOKIE = 'trusted_device';

@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly config: ConfigService,
  ) {}

  private get secure() {
    return this.config.get('COOKIE_SECURE') === 'true';
  }

  private setSession(res: Response, token: string) {
    res.cookie(AUTH_COOKIE, token, { httpOnly: true, sameSite: 'lax', secure: this.secure, maxAge: SEVEN_DAYS_MS, path: '/' });
  }

  private client(req: Request): ClientInfo {
    return {
      ip: req.ip ?? null,
      userAgent: req.get('user-agent') ?? null,
      deviceToken: req.cookies?.[DEVICE_COOKIE],
    };
  }

  /** Step 1: the password. Either the session starts, or a code is emailed (two-step sign-in). */
  @Public()
  @Post('login')
  @HttpCode(200)
  async login(@Body() dto: LoginDto, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const result = await this.auth.login(dto.identifier, dto.password, this.client(req));
    if (result.needsCode) return { needsCode: true, challengeId: result.challengeId, sentTo: result.sentTo };
    this.setSession(res, result.token);
    return result.user;
  }

  /** Step 2: the emailed code. */
  @Public()
  @Post('login/verify')
  @HttpCode(200)
  async verify(@Body() dto: VerifyCodeDto, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const { token, user, deviceToken } = await this.auth.verifyCode(dto.challengeId, dto.code, !!dto.trustDevice, this.client(req));
    this.setSession(res, token);
    if (deviceToken) {
      res.cookie(DEVICE_COOKIE, deviceToken, {
        httpOnly: true,
        sameSite: 'strict',
        secure: this.secure,
        maxAge: TRUSTED_DAYS * 24 * 60 * 60 * 1000,
        path: '/',
      });
    }
    return user;
  }

  @Public()
  @Post('logout')
  @HttpCode(204)
  logout(@Res({ passthrough: true }) res: Response) {
    res.clearCookie(AUTH_COOKIE, { path: '/' });
  }

  @Get('me')
  me(@CurrentUser() user: User) {
    return user;
  }

  @Patch('me')
  updateMe(@CurrentUser() user: User, @Body() dto: UpdateProfileDto) {
    return this.auth.updateProfile(user, dto);
  }

  /** Every other session ends; this one continues with a fresh token. */
  @Post('change-password')
  @HttpCode(204)
  async changePassword(@CurrentUser() user: User, @Body() dto: ChangePasswordDto, @Res({ passthrough: true }) res: Response) {
    this.setSession(res, await this.auth.changePassword(user, dto));
  }

  @Get('security')
  security(@CurrentUser() user: User) {
    return this.auth.security(user);
  }

  @Post('two-factor')
  @HttpCode(200)
  twoFactor(@CurrentUser() user: User, @Body() dto: TwoFactorDto) {
    return this.auth.setTwoFactor(user, dto.enabled, dto.password);
  }

  @Delete('devices/:id')
  @HttpCode(204)
  forgetDevice(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string) {
    return this.auth.forgetDevice(user, id);
  }

  /** Signs out on every device (this one too) and forgets the trusted browsers. */
  @Post('sign-out-everywhere')
  @HttpCode(204)
  async signOutEverywhere(@CurrentUser() user: User, @Res({ passthrough: true }) res: Response) {
    await this.auth.signOutEverywhere(user);
    res.clearCookie(AUTH_COOKIE, { path: '/' });
    res.clearCookie(DEVICE_COOKIE, { path: '/' });
  }

  @Get('logins')
  @Roles(Role.ADMIN)
  logins() {
    return this.auth.logins();
  }
}
