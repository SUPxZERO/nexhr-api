import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBody,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type {
  AuthenticationResponseJSON,
  RegistrationResponseJSON,
} from '@simplewebauthn/server';
import {
  AllowAuthenticated,
  CurrentUser,
  Public,
  type AuthenticatedUser,
} from '../../../common/decorators';
import { ProblemDetailsDto } from '../../../common/dto/problem-details.dto';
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
  TotpDisableRequestDto,
  TotpDisableResponseDto,
  TotpSetupRequestDto,
  TotpSetupResponseDto,
  TotpVerifyRequestDto,
  TotpVerifyResponseDto,
  WebAuthnCreationOptionsResponseDto,
  WebAuthnCredentialSummaryDto,
  WebAuthnEmailRequestDto,
  WebAuthnLoginVerifyRequestDto,
  WebAuthnRegisterVerifyRequestDto,
  WebAuthnRequestOptionsResponseDto,
  WebAuthnVerifyResponseDto,
  loginRequestSchema,
  switchTenantSchema,
  telegramResetConfirmSchema,
  telegramResetRequestSchema,
  totpDisableSchema,
  totpSetupSchema,
  totpVerifySchema,
  webAuthnLoginOptionsSchema,
  webAuthnLoginVerifySchema,
  webAuthnRegisterVerifySchema,
} from './dto/auth-iam.dto';

const ACCESS_COOKIE_NAME = 'nexhr_access';
const REFRESH_COOKIE_NAME = 'nexhr_refresh';
const CSRF_COOKIE_NAME = 'nexhr_csrf';
const SESSION_HINT_COOKIE_NAME = 'nexhr_has_session';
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
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @Post('login')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Authenticate with email/password (and optional TOTP) and set cookies',
  })
  @ApiBody({ type: LoginRequestDto })
  @ApiOkResponse({ type: AuthSessionResponseDto })
  @ApiBadRequestResponse({
    type: ProblemDetailsDto,
    description: 'Invalid login payload',
  })
  @ApiUnauthorizedResponse({
    type: ProblemDetailsDto,
    description:
      'Invalid credentials, TOTP code, or account temporarily locked',
  })
  @ApiTooManyRequestsResponse({
    type: ProblemDetailsDto,
    description: 'Too many authentication attempts',
  })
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
      activeTenantId: session.activeTenantId,
      roleKeys: session.roleKeys,
      permissions: session.permissions,
      employeeId: session.employeeId,
      memberships: session.memberships,
    };
  }

  @Public()
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Rotate session tokens using CSRF check and RTR' })
  @ApiOkResponse({ type: AuthSessionResponseDto })
  @ApiForbiddenResponse({
    type: ProblemDetailsDto,
    description: 'Invalid or missing CSRF token / origin',
  })
  @ApiUnauthorizedResponse({
    type: ProblemDetailsDto,
    description: 'Invalid, expired, or reused token',
  })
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
      // Clear stale auth/session-hint cookies when nexhr_access is absent or expired
      const accessToken = req.cookies?.[ACCESS_COOKIE_NAME];
      const validAccess = accessToken
        ? await this.leanAuthRtr.verifyToken(accessToken)
        : null;
      if (!validAccess || validAccess.typ !== 'access') {
        this.clearAuthCookies(res);
      }
      throw new ForbiddenException('Invalid or missing CSRF token.');
    }

    const refreshToken = req.cookies?.[REFRESH_COOKIE_NAME];
    let session;
    try {
      session = await this.authIamService.refresh(
        refreshToken,
        this.extractMeta(req),
      );
    } catch (error) {
      this.clearAuthCookies(res);
      throw error;
    }

    this.setAuthCookies(
      res,
      session.accessToken,
      session.refreshToken,
      session.csrfToken,
    );
    return {
      user: session.user,
      csrfToken: session.csrfToken,
      activeTenantId: session.activeTenantId,
      roleKeys: session.roleKeys,
      permissions: session.permissions,
      employeeId: session.employeeId,
      memberships: session.memberships,
    };
  }

  @AllowAuthenticated()
  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Revoke active session and clear authentication cookies',
  })
  @ApiNoContentResponse({ description: 'Logged out successfully' })
  @ApiUnauthorizedResponse({
    type: ProblemDetailsDto,
    description: 'Authentication required',
  })
  async logout(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Req() req: AuthRequestLike,
    @Res({ passthrough: true }) res: AuthResponseLike,
  ): Promise<void> {
    let sessionId: string | null = user?.sessionId ?? null;
    if (!sessionId) {
      const token =
        req.cookies?.[REFRESH_COOKIE_NAME] ?? req.cookies?.[ACCESS_COOKIE_NAME];
      sessionId = await this.authIamService.extractSessionIdFromToken(token);
    }
    await this.authIamService.logout(sessionId);
    this.clearAuthCookies(res);
  }

  @AllowAuthenticated()
  @Get('me')
  @ApiOperation({
    summary:
      'Return current authenticated user, active tenant context, and memberships',
  })
  @ApiOkResponse({ type: AuthMeUserResponseDto })
  @ApiUnauthorizedResponse({
    type: ProblemDetailsDto,
    description: 'Authentication required',
  })
  async getMe(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Req() req: AuthRequestLike,
  ): Promise<AuthMeUserResponseDto> {
    if (user?.userId) {
      return this.authIamService.getMeByUserId(
        user.userId,
        user.tokenVersion,
        user.tenantId,
      );
    }
    const accessToken = req.cookies?.[ACCESS_COOKIE_NAME];
    return this.authIamService.getMe(accessToken);
  }

  @AllowAuthenticated()
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  @Post('switch-tenant')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Switch active tenant after verifying active membership',
  })
  @ApiBody({ type: SwitchTenantRequestDto })
  @ApiOkResponse({ type: AuthSessionResponseDto })
  @ApiBadRequestResponse({
    type: ProblemDetailsDto,
    description: 'Invalid tenant switch payload',
  })
  @ApiForbiddenResponse({
    type: ProblemDetailsDto,
    description: 'User is not an active member of target tenant',
  })
  @ApiUnauthorizedResponse({
    type: ProblemDetailsDto,
    description: 'Authentication required',
  })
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
      activeTenantId: session.activeTenantId,
      roleKeys: session.roleKeys,
      permissions: session.permissions,
      employeeId: session.employeeId,
      memberships: session.memberships,
    };
  }

  // --- WebAuthn Passkeys ---

  @AllowAuthenticated()
  @Post('webauthn/register/options')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Generate WebAuthn registration options' })
  @ApiOkResponse({
    type: WebAuthnCreationOptionsResponseDto,
    description: 'PublicKeyCredentialCreationOptionsJSON',
  })
  @ApiUnauthorizedResponse({
    type: ProblemDetailsDto,
    description: 'Authentication required',
  })
  async webAuthnRegisterOptions(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<WebAuthnCreationOptionsResponseDto> {
    return (await this.authIamService.createWebAuthnRegistrationOptions(
      user.userId,
    )) as WebAuthnCreationOptionsResponseDto;
  }

  @AllowAuthenticated()
  @Post('webauthn/register/verify')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Verify WebAuthn registration attestation' })
  @ApiBody({ type: WebAuthnRegisterVerifyRequestDto })
  @ApiCreatedResponse({ type: WebAuthnVerifyResponseDto })
  @ApiBadRequestResponse({
    type: ProblemDetailsDto,
    description: 'Invalid WebAuthn registration payload',
  })
  @ApiUnauthorizedResponse({
    type: ProblemDetailsDto,
    description: 'Verification failed',
  })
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
      parsed.data.deviceName,
    );
  }

  @AllowAuthenticated()
  @Get('webauthn/credentials')
  @ApiOperation({
    summary: 'List enrolled WebAuthn passkeys / trusted devices for current user',
  })
  @ApiOkResponse({ type: [WebAuthnCredentialSummaryDto] })
  @ApiUnauthorizedResponse({
    type: ProblemDetailsDto,
    description: 'Authentication required',
  })
  async listWebAuthnCredentials(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<WebAuthnCredentialSummaryDto[]> {
    return this.authIamService.listWebAuthnCredentials(user.userId);
  }

  @AllowAuthenticated()
  @Delete('webauthn/credentials/:credentialId')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Revoke and delete an enrolled WebAuthn passkey for current user',
  })
  @ApiParam({ name: 'credentialId', type: String })
  @ApiOkResponse({ type: OkResponseDto })
  @ApiBadRequestResponse({
    type: ProblemDetailsDto,
    description: 'Invalid credential ID',
  })
  @ApiUnauthorizedResponse({
    type: ProblemDetailsDto,
    description: 'Authentication required',
  })
  @ApiNotFoundResponse({
    type: ProblemDetailsDto,
    description: 'Passkey credential not found',
  })
  async deleteWebAuthnCredential(
    @CurrentUser() user: AuthenticatedUser,
    @Param('credentialId') credentialId: string,
  ): Promise<OkResponseDto> {
    if (
      !credentialId ||
      credentialId.trim().length === 0 ||
      credentialId.length > 512
    ) {
      throw new BadRequestException('Invalid credential ID.');
    }
    return this.authIamService.deleteWebAuthnCredential(
      user.userId,
      credentialId,
      user.tenantId,
    );
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @Post('webauthn/login/options')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Generate WebAuthn authentication options without leaking account existence',
  })
  @ApiBody({ type: WebAuthnEmailRequestDto })
  @ApiOkResponse({
    type: WebAuthnRequestOptionsResponseDto,
    description: 'PublicKeyCredentialRequestOptionsJSON',
  })
  @ApiBadRequestResponse({
    type: ProblemDetailsDto,
    description: 'Invalid email payload',
  })
  @ApiTooManyRequestsResponse({
    type: ProblemDetailsDto,
    description: 'Too many requests',
  })
  async webAuthnLoginOptions(
    @Body() body: unknown,
  ): Promise<WebAuthnRequestOptionsResponseDto> {
    const parsed = webAuthnLoginOptionsSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException('Invalid email payload.');
    }
    return (await this.authIamService.createWebAuthnLoginOptions(
      parsed.data.email,
    )) as WebAuthnRequestOptionsResponseDto;
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @Post('webauthn/login/verify')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Verify WebAuthn passkey assertion and start session',
  })
  @ApiBody({ type: WebAuthnLoginVerifyRequestDto })
  @ApiOkResponse({ type: AuthSessionResponseDto })
  @ApiBadRequestResponse({
    type: ProblemDetailsDto,
    description: 'Invalid WebAuthn login payload',
  })
  @ApiUnauthorizedResponse({
    type: ProblemDetailsDto,
    description: 'Assertion invalid or replay detected',
  })
  @ApiTooManyRequestsResponse({
    type: ProblemDetailsDto,
    description: 'Too many requests',
  })
  async webAuthnLoginVerify(
    @Body() body: unknown,
    @Req() req: AuthRequestLike,
    @Res({ passthrough: true }) res: AuthResponseLike,
  ): Promise<AuthSessionResultLike> {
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
      activeTenantId: session.activeTenantId,
      roleKeys: session.roleKeys,
      permissions: session.permissions,
      employeeId: session.employeeId,
      memberships: session.memberships,
    };
  }

  // --- TOTP MFA ---

  @AllowAuthenticated()
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @Post('totp/setup')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Generate and store pending encrypted TOTP secret' })
  @ApiBody({ type: TotpSetupRequestDto, required: false })
  @ApiOkResponse({ type: TotpSetupResponseDto })
  @ApiBadRequestResponse({
    type: ProblemDetailsDto,
    description: 'Invalid TOTP setup payload',
  })
  @ApiForbiddenResponse({
    type: ProblemDetailsDto,
    description: 'MFA already enabled; step-up required',
  })
  @ApiUnauthorizedResponse({
    type: ProblemDetailsDto,
    description: 'Authentication required or invalid current password',
  })
  async totpSetup(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body?: unknown,
  ): Promise<TotpSetupResponseDto> {
    const parsed = totpSetupSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException('Invalid TOTP setup payload.');
    }
    return this.authIamService.setupTotp(
      user.userId,
      parsed.data.currentPassword,
    );
  }

  @AllowAuthenticated()
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @Post('totp/verify')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Verify TOTP code and enable MFA' })
  @ApiBody({ type: TotpVerifyRequestDto })
  @ApiOkResponse({ type: TotpVerifyResponseDto })
  @ApiBadRequestResponse({
    type: ProblemDetailsDto,
    description: 'Invalid TOTP payload or setup not initiated',
  })
  @ApiUnauthorizedResponse({
    type: ProblemDetailsDto,
    description: 'Invalid or replayed TOTP code',
  })
  @ApiTooManyRequestsResponse({
    type: ProblemDetailsDto,
    description: 'Too many TOTP verification attempts',
  })
  async totpVerify(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: unknown,
  ): Promise<TotpVerifyResponseDto> {
    const parsed = totpVerifySchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException('Invalid TOTP code payload.');
    }
    return this.authIamService.verifyAndEnableTotp(
      user.userId,
      parsed.data.code,
    );
  }

  @AllowAuthenticated()
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @Post('totp/disable')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Disable TOTP MFA after step-up password and current TOTP code verification',
  })
  @ApiBody({ type: TotpDisableRequestDto })
  @ApiOkResponse({ type: TotpDisableResponseDto })
  @ApiBadRequestResponse({
    type: ProblemDetailsDto,
    description: 'Invalid TOTP disable payload or MFA not enabled',
  })
  @ApiUnauthorizedResponse({
    type: ProblemDetailsDto,
    description: 'Invalid password, TOTP code, or account locked',
  })
  @ApiTooManyRequestsResponse({
    type: ProblemDetailsDto,
    description: 'Too many TOTP disable attempts',
  })
  async totpDisable(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: unknown,
  ): Promise<TotpDisableResponseDto> {
    const parsed = totpDisableSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException('Invalid TOTP disable payload.');
    }
    return this.authIamService.disableTotp(
      user.userId,
      parsed.data.password,
      parsed.data.totpCode,
      user.tenantId,
    );
  }

  // --- Telegram Password Reset ---

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @Post('password-reset/telegram/request')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Request password reset OTP via linked Telegram' })
  @ApiBody({ type: TelegramResetRequestDto })
  @ApiOkResponse({ type: OkResponseDto })
  @ApiBadRequestResponse({
    type: ProblemDetailsDto,
    description: 'Invalid reset request payload',
  })
  @ApiTooManyRequestsResponse({
    type: ProblemDetailsDto,
    description: 'Too many password reset requests',
  })
  async telegramResetRequest(@Body() body: unknown): Promise<OkResponseDto> {
    const parsed = telegramResetRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException('Invalid reset request payload.');
    }
    return this.authIamService.requestTelegramPasswordReset(parsed.data.email);
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @Post('password-reset/telegram/confirm')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Confirm Telegram OTP and reset password' })
  @ApiBody({ type: TelegramResetConfirmDto })
  @ApiOkResponse({ type: OkResponseDto })
  @ApiBadRequestResponse({
    type: ProblemDetailsDto,
    description: 'Invalid reset confirmation payload',
  })
  @ApiUnauthorizedResponse({
    type: ProblemDetailsDto,
    description: 'Invalid or expired reset code',
  })
  @ApiTooManyRequestsResponse({
    type: ProblemDetailsDto,
    description: 'Too many password reset confirmation attempts',
  })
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
    res.cookie(SESSION_HINT_COOKIE_NAME, '1', {
      ...base,
      httpOnly: true,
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
    res.clearCookie(SESSION_HINT_COOKIE_NAME, {
      ...base,
      httpOnly: true,
      path: '/',
    });
  }
}

type AuthSessionResultLike = AuthSessionResponseDto;
