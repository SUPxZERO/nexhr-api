import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import {
  ApiBody,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { AuthIamService } from '../services/auth-iam.service';
import {
  AuthMeUserResponseDto,
  AuthSessionResponseDto,
  AuthStatusResponseDto,
  LoginRequestDto,
  LogoutResponseDto,
  loginRequestSchema,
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
  constructor(private readonly authIamService: AuthIamService) {}

  @Get('status')
  @ApiOperation({ summary: 'Return Auth & IAM module status and policies' })
  @ApiOkResponse({ type: AuthStatusResponseDto })
  getStatus(): AuthStatusResponseDto {
    return this.authIamService.getModuleStatus();
  }

  @Post('login')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Authenticate with email/password and set session cookies' })
  @ApiBody({ type: LoginRequestDto })
  @ApiOkResponse({ type: AuthSessionResponseDto })
  @ApiUnauthorizedResponse({ description: 'Invalid email or password' })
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
    );

    this.setAuthCookies(res, session.accessToken, session.refreshToken, session.csrfToken);
    return {
      user: session.user,
      csrfToken: session.csrfToken,
    };
  }

  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Rotate session tokens using the refresh cookie' })
  @ApiOkResponse({ type: AuthSessionResponseDto })
  @ApiUnauthorizedResponse({ description: 'Invalid or expired refresh token' })
  async refresh(
    @Req() req: AuthRequestLike,
    @Res({ passthrough: true }) res: AuthResponseLike,
  ): Promise<AuthSessionResponseDto> {
    const refreshToken = req.cookies?.[REFRESH_COOKIE_NAME];
    const session = await this.authIamService.refresh(
      refreshToken,
      this.extractMeta(req),
    );

    this.setAuthCookies(res, session.accessToken, session.refreshToken, session.csrfToken);
    return {
      user: session.user,
      csrfToken: session.csrfToken,
    };
  }

  @Post('logout')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Revoke active session and clear authentication cookies' })
  @ApiOkResponse({ type: LogoutResponseDto })
  async logout(
    @Req() req: AuthRequestLike,
    @Res({ passthrough: true }) res: AuthResponseLike,
  ): Promise<LogoutResponseDto> {
    const token =
      req.cookies?.[REFRESH_COOKIE_NAME] ?? req.cookies?.[ACCESS_COOKIE_NAME];
    const sessionId = this.authIamService.extractSessionIdFromToken(token);
    await this.authIamService.logout(sessionId);
    this.clearAuthCookies(res);
    return { ok: true };
  }

  @Get('me')
  @ApiOperation({ summary: 'Return current authenticated user from access cookie' })
  @ApiOkResponse({ type: AuthMeUserResponseDto })
  @ApiUnauthorizedResponse({ description: 'Authentication required' })
  async getMe(@Req() req: AuthRequestLike): Promise<AuthMeUserResponseDto> {
    const accessToken = req.cookies?.[ACCESS_COOKIE_NAME];
    return this.authIamService.getMe(accessToken);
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

  private getBaseCookieOptions(): Pick<CookieOptions, 'secure' | 'sameSite' | 'domain'> {
    const domain = process.env.COOKIE_DOMAIN || undefined;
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
