import { Injectable } from '@nestjs/common';
import type { Agent as HttpAgent } from 'node:http';
import { isIP } from 'node:net';
import CircuitBreaker from 'opossum';
import ssrfReqFilter from 'ssrf-req-filter';

export interface CircuitBreakerPolicy {
  readonly failureThresholdPercent: number;
  readonly windowMs: number;
  readonly fallbackCostUsd: 0;
}

export interface EgressValidationResult {
  allowed: boolean;
  hostname?: string;
  reason?: string;
}

const DEFAULT_CIRCUIT_BREAKER_POLICY: CircuitBreakerPolicy = Object.freeze({
  failureThresholdPercent: 50,
  windowMs: 10_000,
  fallbackCostUsd: 0,
});

/**
 * Rule 8 internal infrastructure hostnames that MUST NEVER be reachable via
 * user-configured outbound webhooks or external integrations.
 */
const BLOCKED_HOSTNAMES = new Set<string>([
  'localhost',
  'localhost.localdomain',
  'metadata.google.internal',
  'metadata.aws.internal',
  'postgres',
  'redis',
  'r2',
]);

@Injectable()
export class ResilienceEgressFirewallService {
  getCircuitBreakerPolicy(): CircuitBreakerPolicy {
    return DEFAULT_CIRCUIT_BREAKER_POLICY;
  }

  getBlockedInternalHostnames(): readonly string[] {
    return Array.from(BLOCKED_HOSTNAMES);
  }

  validateOutboundUrl(rawUrl: string): EgressValidationResult {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      return { allowed: false, reason: 'Invalid URL syntax' };
    }

    if (parsed.protocol !== 'https:') {
      return {
        allowed: false,
        hostname: parsed.hostname.toLowerCase() || undefined,
        reason: `HTTPS is required for external egress (got ${parsed.protocol})`,
      };
    }

    const hostname = this.stripIpv6Brackets(parsed.hostname.toLowerCase());
    if (!hostname) {
      return { allowed: false, reason: 'URL hostname must not be empty' };
    }

    if (
      BLOCKED_HOSTNAMES.has(hostname) ||
      hostname.endsWith('.internal') ||
      hostname.endsWith('.local') ||
      hostname.endsWith('.railway.internal')
    ) {
      return {
        allowed: false,
        hostname,
        reason: `Blocked internal hostname: ${hostname}`,
      };
    }

    const ipVersion = isIP(hostname);
    if (ipVersion === 4 && this.isBlockedIpv4(hostname)) {
      return {
        allowed: false,
        hostname,
        reason: `Blocked private/link-local/metadata IPv4 address: ${hostname}`,
      };
    }
    if (ipVersion === 6 && this.isBlockedIpv6(hostname)) {
      return {
        allowed: false,
        hostname,
        reason: `Blocked private/link-local IPv6 address: ${hostname}`,
      };
    }

    return { allowed: true, hostname };
  }

  /**
   * Creates an SSRF-filtered HTTP(S) agent backed by `ssrf-req-filter` for
   * validated outbound `https:` requests.
   */
  createSsrfSafeAgent(rawUrl: string): HttpAgent {
    const check = this.validateOutboundUrl(rawUrl);
    if (!check.allowed) {
      throw new Error(check.reason ?? 'Outbound URL blocked by egress policy');
    }
    return ssrfReqFilter(rawUrl);
  }

  /**
   * Wraps an async outbound integration call in an `opossum` circuit breaker
   * configured with NEXHR's Rule 8 failure policy.
   */
  createCircuitBreaker<TArgs extends unknown[], TResult>(
    action: (...args: TArgs) => Promise<TResult>,
    options?: Partial<CircuitBreaker.Options<TArgs>>,
  ): CircuitBreaker<TArgs, TResult> {
    const policy = DEFAULT_CIRCUIT_BREAKER_POLICY;
    return new CircuitBreaker<TArgs, TResult>(action, {
      timeout: options?.timeout ?? policy.windowMs,
      errorThresholdPercentage:
        options?.errorThresholdPercentage ?? policy.failureThresholdPercent,
      resetTimeout: options?.resetTimeout ?? policy.windowMs,
      ...options,
    });
  }

  private stripIpv6Brackets(hostname: string): string {
    if (hostname.startsWith('[') && hostname.endsWith(']')) {
      return hostname.slice(1, -1);
    }
    return hostname;
  }

  private isBlockedIpv4(ip: string): boolean {
    const octets = ip.split('.').map((part) => Number(part));
    if (octets.length !== 4 || octets.some((n) => Number.isNaN(n))) {
      return true;
    }
    const [a, b] = octets;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT RFC 6598
    if (a === 169 && b === 254) return true; // link-local / cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // RFC 1918
    if (a === 192 && b === 168) return true; // RFC 1918
    return false;
  }

  private isBlockedIpv6(ip: string): boolean {
    const normalized = ip.toLowerCase();
    if (normalized === '::1' || normalized === '::') return true;
    if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true;
    if (normalized.startsWith('fe80:')) return true;
    if (normalized.startsWith('::ffff:')) {
      const mapped = normalized.slice('::ffff:'.length);
      if (isIP(mapped) === 4) {
        return this.isBlockedIpv4(mapped);
      }
      return true;
    }
    return false;
  }
}
