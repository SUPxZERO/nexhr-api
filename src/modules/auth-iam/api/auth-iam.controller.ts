import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import {
  ApiBody,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type {
  AuthenticationResponseJSON,
  RegistrationResponseJSON,
} from '@simplewebauthn/server';
import {
  CurrentUser,
  Public,
  type AuthenticatedUser,
} from '../../../common/decorators';
import { AuthIamService } from '../services/auth-iam.service';
import { LeanNestAuthRtrService } from '../services/sub-modules/lean-nest-auth-rtr.service';
import {
  AuthMeUserResponseDto,
  AuthSessionResponseDto,
  AuthStatusResponseDto,
  LoginRequestDto,
  OkResponseDto,
  SwitchTenantRequestDto,
  TelegramResetConfirmDto,
  TelegramResetRequestDto,
  TotpSetupResponseDto,
  TotpVerifyRequestDto,
  TotpVerifyResponseDto,
  WebAuthnEmailRequestDto,
  WebAuthnVerifyResponseDto,
  loginRequestSchema,
  switchTenantSchema,
  telegramResetConfirmSchema,
  telegramResetRequestSchema,
  totpVerifySchema,
  webAuthnLoginOptionsSchema,
  webAuthnLoginVerifySchema,
  webAuthnRegisterVerifySchema,
} from './dto/auth-iam.dto';

const ACCESS_COOKIE_NAME = 'nexhr_access';
const REFRESH_COOKIE_NAME = 'nexhr_refresh';
const CSRF_COOKIE_NAME = 'nexhr_csrf';
const ACCESS_COOKIE_MAX_AGE_MS = 15 * 60 * 1000;
const REFRESH_COOKIE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

interface CookieOptions {
  httpOnly?: boolean;
  secure?: boolean;
  sameSite?: 'lax' | 'strict' | 'none';
  path?: string;
  domain?: string;
  maxAge?: number;
}

interface AuthRequestLike {
  cookies?: Record<string, string | undefined>;
  headers?: Record<string, string | string[] | undefined>;
  ip?: string;
}

interface AuthResponseLike {
  cookie(name: string, value: string, options: CookieOptions): void;
  clearCookie(name: string, options: CookieOptions): void;
}

@ApiTags('auth-iam')
@Controller('auth')
export class AuthIamController {
  constructor(
    private readonly authIamService: AuthIamService,
    private readonly leanAuthRtr: LeanNestAuthRtrService,
  ) {}

  @Public()
  @Get('status')
  @ApiOperation({ summary: 'Return Auth & IAM module status and policies' })
  @ApiOkResponse({ type: AuthStatusResponseDto })
  getStatus(): AuthStatusResponseDto {
    return this.authIamService.getModuleStatus();
  }

  @Public()
  @Post('login')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Authenticate with email/password (and optional TOTP) and set cookies',
  })
  @ApiBody({ type: LoginRequestDto })
  @ApiOkResponse({ type: AuthSessionResponseDto })
  @ApiUnauthorizedResponse({ description: 'Invalid credentials or TOTP code' })
  async login(
    @Body() body: unknown,
    @Req() req: AuthRequestLike,
    @Res({ passthrough: true }) res: AuthResponseLike,
  ): Promise<AuthSessionResponseDto> {
    const parsed = loginRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException('Invalid login payload.');
    }

    const session = await this.authIamService.login(
      parsed.data.email,
      parsed.data.password,
      this.extractMeta(req),
      parsed.data.totpCode,
    );

    this.setAuthCookies(
      res,
      session.accessToken,
      session.refreshToken,
      session.csrfToken,
    );
    return {
      user: session.user,
      csrfToken: session.csrfToken,
      memberships: session.memberships,
    };
  }

  @Public()
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Rotate session tokens using CSRF check and RTR' })
  @ApiOkResponse({ type: AuthSessionResponseDto })
  @ApiUnauthorizedResponse({ description: 'Invalid, expired, or reused token' })
  async refresh(
    @Req() req: AuthRequestLike,
    @Res({ passthrough: true }) res: AuthResponseLike,
  ): Promise<AuthSessionResponseDto> {
    const csrfCookie = req.cookies?.[CSRF_COOKIE_NAME];
    const csrfHeaderRaw = req.headers?.['x-csrf-token'];
    const csrfHeader =
      typeof csrfHeaderRaw === 'string' ? csrfHeaderRaw : undefined;

    if (
      !csrfCookie ||
      !csrfHeader ||
      !this.leanAuthRtr.safeEqualString(csrfHeader, csrfCookie)
    ) {
      throw new ForbiddenException('Invalid or missing CSRF token.');
    }

    const refreshToken = req.cookies?.[REFRESH_COOKIE_NAME];
    const session = await this.authIamService.refresh(
      refreshToken,
      this.extractMeta(req),
    );

    this.setAuthCookies(
      res,
      session.accessToken,
      session.refreshToken,
      session.csrfToken,
    );
    return {
      user: session.user,
      csrfToken: session.csrfToken,
      memberships: session.memberships,
    };
  }

  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Revoke active session and clear authentication cookies',
  })
  @ApiNoContentResponse({ description: 'Logged out successfully' })
  async logout(
    @Req() req: AuthRequestLike,
    @Res({ passthrough: true }) res: AuthResponseLike,
  ): Promise<void> {
    const token =
      req.cookies?.[REFRESH_COOKIE_NAME] ?? req.cookies?.[ACCESS_COOKIE_NAME];
    const sessionId = await this.authIamService.extractSessionIdFromToken(token);
    await this.authIamService.logout(sessionId);
    this.clearAuthCookies(res);
  }

  @Get('me')
  @ApiOperation({
    summary: 'Return current authenticated user and tenant memberships',
  })
  @ApiOkResponse({ type: AuthMeUserResponseDto })
  @ApiUnauthorizedResponse({ description: 'Authentication required' })
  async getMe(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Req() req: AuthRequestLike,
  ): Promise<AuthMeUserResponseDto> {
    if (user?.userId) {
      return this.authIamService.getMeByUserId(user.userId, user.tokenVersion);
    }
    const accessToken = req.cookies?.[ACCESS_COOKIE_NAME];
    return this.authIamService.getMe(accessToken);
  }

  @Post('switch-tenant')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Switch active tenant after verifying active membership',
  })
  @ApiBody({ type: SwitchTenantRequestDto })
  @ApiOkResponse({ type: AuthSessionResponseDto })
  async switchTenant(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: unknown,
    @Req() req: AuthRequestLike,
    @Res({ passthrough: true }) res: AuthResponseLike,
  ): Promise<AuthSessionResponseDto> {
    const parsed = switchTenantSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException('Invalid tenant switch payload.');
    }

    const session = await this.authIamService.switchTenant(
      user.userId,
      user.sessionId,
      parsed.data.tenantId,
      this.extractMeta(req),
    );

    this.setAuthCookies(
      res,
      session.accessToken,
      session.refreshToken,
      session.csrfToken,
    );
    return {
      user: session.user,
      csrfToken: session.csrfToken,
      memberships: session.memberships,
    };
  }

  // --- WebAuthn Passkeys ---

  @Post('webauthn/register/options')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Generate WebAuthn registration options' })
  @ApiOkResponse({ description: 'PublicKeyCredentialCreationOptionsJSON' })
  async webAuthnRegisterOptions(@CurrentUser() user: AuthenticatedUser) {
    return this.authIamService.createWebAuthnRegistrationOptions(user.userId);
  }

  @Post('webauthn/register/verify')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Verify WebAuthn registration attestation' })
  @ApiCreatedResponse({ type: WebAuthnVerifyResponseDto })
  async webAuthnRegisterVerify(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: unknown,
  ): Promise<WebAuthnVerifyResponseDto> {
    const parsed = webAuthnRegisterVerifySchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException('Invalid WebAuthn registration payload.');
    }
    return this.authIamService.verifyWebAuthnRegistration(
      user.userId,
      parsed.data.response as unknown as RegistrationResponseJSON,
    );
  }

  @Public()
  @Post('webauthn/login/options')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Generate WebAuthn authentication options' })
  @ApiBody({ type: WebAuthnEmailRequestDto })
  @ApiOkResponse({ description: 'PublicKeyCredentialRequestOptionsJSON' })
  async webAuthnLoginOptions(@Body() body: unknown) {
    const parsed = webAuthnLoginOptionsSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException('Invalid email payload.');
    }
    return this.authIamService.createWebAuthnLoginOptions(parsed.data.email);
  }

  @Public()
  @Post('webauthn/login/verify')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Verify WebAuthn passkey assertion and start session' })
  @ApiOkResponse({ type: AuthSessionResponseDto })
  async webAuthnLoginVerify(
    @Body() body: unknown,
    @Req() req: AuthRequestLike,
    @Res({ passthrough: true }) res: AuthResponseLike,
  ): Promise<AuthSessionResponseDto> {
    const parsed = webAuthnLoginVerifySchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException('Invalid WebAuthn login payload.');
    }

    const session = await this.authIamService.verifyWebAuthnLogin(
      parsed.data.email,
      parsed.data.response as unknown as AuthenticationResponseJSON,
      this.extractMeta(req),
    );
    this.setAuthCookies(
      res,
      session.accessToken,
      session.refreshToken,
      session.csrfToken,
    );
    return {
      user: session.user,
      csrfToken: session.csrfToken,
      memberships: session.memberships,
    };
  }

  // --- TOTP MFA ---

  @Post('totp/setup')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Generate and store encrypted TOTP secret' })
  @ApiOkResponse({ type: TotpSetupResponseDto })
  async totpSetup(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<TotpSetupResponseDto> {
    return this.authIamService.setupTotp(user.userId);
  }

  @Post('totp/verify')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Verify TOTP code and enable MFA' })
  @ApiBody({ type: TotpVerifyRequestDto })
  @ApiOkResponse({ type: TotpVerifyResponseDto })
  async totpVerify(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: unknown,
  ): Promise<TotpVerifyResponseDto> {
    const parsed = totpVerifySchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException('Invalid TOTP code payload.');
    }
    return this.authIamService.verifyAndEnableTotp(user.userId, parsed.data.code);
  }

  // --- Telegram Password Reset ---

  @Public()
  @Post('password-reset/telegram/request')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Request password reset OTP via linked Telegram' })
  @ApiBody({ type: TelegramResetRequestDto })
  @ApiOkResponse({ type: OkResponseDto })
  async telegramResetRequest(@Body() body: unknown): Promise<OkResponseDto> {
    const parsed = telegramResetRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException('Invalid reset request payload.');
    }
    return this.authIamService.requestTelegramPasswordReset(parsed.data.email);
  }

  @Public()
  @Post('password-reset/telegram/confirm')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Confirm Telegram OTP and reset password' })
  @ApiBody({ type: TelegramResetConfirmDto })
  @ApiOkResponse({ type: OkResponseDto })
  async telegramResetConfirm(@Body() body: unknown): Promise<OkResponseDto> {
    const parsed = telegramResetConfirmSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException('Invalid reset confirmation payload.');
    }
    return this.authIamService.confirmTelegramPasswordReset(
      parsed.data.email,
      parsed.data.otp,
      parsed.data.newPassword,
    );
  }

  private extractMeta(req: AuthRequestLike): {
    userAgent: string | null;
    ipAddress: string | null;
  } {
    const ua = req.headers?.['user-agent'];
    return {
      userAgent: typeof ua === 'string' ? ua.slice(0, 512) : null,
      ipAddress: typeof req.ip === 'string' ? req.ip.slice(0, 64) : null,
    };
  }

  private getBaseCookieOptions(): Pick<
    CookieOptions,
    'secure' | 'sameSite' | 'domain'
  > {
    const domain = process.env.COOKIE_DOMAIN?.trim() || undefined;
    return {
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      ...(domain ? { domain } : {}),
    };
  }

  private setAuthCookies(
    res: AuthResponseLike,
    accessToken: string,
    refreshToken: string,
    csrfToken: string,
  ): void {
    const base = this.getBaseCookieOptions();
    res.cookie(ACCESS_COOKIE_NAME, accessToken, {
      ...base,
      httpOnly: true,
      path: '/',
      maxAge: ACCESS_COOKIE_MAX_AGE_MS,
    });
    res.cookie(REFRESH_COOKIE_NAME, refreshToken, {
      ...base,
      httpOnly: true,
      path: '/api/v1/auth',
      maxAge: REFRESH_COOKIE_MAX_AGE_MS,
    });
    res.cookie(CSRF_COOKIE_NAME, csrfToken, {
      ...base,
      httpOnly: false,
      path: '/',
      maxAge: REFRESH_COOKIE_MAX_AGE_MS,
    });
  }

  private clearAuthCookies(res: AuthResponseLike): void {
    const base = this.getBaseCookieOptions();
    res.clearCookie(ACCESS_COOKIE_NAME, { ...base, httpOnly: true, path: '/' });
    res.clearCookie(REFRESH_COOKIE_NAME, {
      ...base,
      httpOnly: true,
      path: '/api/v1/auth',
    });
    res.clearCookie(CSRF_COOKIE_NAME, { ...base, httpOnly: false, path: '/' });
  }
}
