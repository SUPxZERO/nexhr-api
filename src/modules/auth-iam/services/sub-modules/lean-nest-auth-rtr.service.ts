import { Injectable } from '@nestjs/common';

export interface RtrCookiePolicy {
  httpOnly: true;
  secure: boolean;
  sameSite: 'lax';
  domain: string;
  maxAgeMs: number;
  path: string;
}

export interface CsrfCheckInput {
  origin?: string;
  referer?: string;
  allowedOrigins: string[];
}

export interface TokenRotationDescriptor {
  algorithm: 'RS256' | 'EdDSA';
  accessTtlSeconds: number;
  refreshTtlDays: number;
  sessionRotationEnabled: boolean;
}

@Injectable()
export class LeanNestAuthRtrService {
  getCookiePolicy(isProduction: boolean, domain = '.nexhr.io'): RtrCookiePolicy {
    return {
      httpOnly: true,
      secure: isProduction,
      sameSite: 'lax',
      domain,
      maxAgeMs: 30 * 24 * 60 * 60 * 1000,
      path: '/api/v1/auth',
    };
  }

  getTokenPolicy(): TokenRotationDescriptor {
    return {
      algorithm: 'RS256',
      accessTtlSeconds: 900,
      refreshTtlDays: 30,
      sessionRotationEnabled: true,
    };
  }

  validateCsrfOrigin(input: CsrfCheckInput): boolean {
    const candidate = input.origin ?? input.referer;
    if (!candidate) {
      return false;
    }

    return input.allowedOrigins.some(
      (allowed) => candidate === allowed || candidate.startsWith(`${allowed}/`),
    );
  }
}
