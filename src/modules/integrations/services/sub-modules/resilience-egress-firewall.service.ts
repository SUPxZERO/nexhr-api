import { Injectable } from '@nestjs/common';
import { isIP } from 'node:net';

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

const BLOCKED_HOSTNAMES = new Set<string>([
  'localhost',
  'localhost.localdomain',
  'metadata.google.internal',
  'postgres',
  'redis-cache',
  'redis-queue',
  'seaweedfs',
]);

@Injectable()
export class ResilienceEgressFirewallService {
  getCircuitBreakerPolicy(): CircuitBreakerPolicy {
    return DEFAULT_CIRCUIT_BREAKER_POLICY;
  }

  validateOutboundUrl(rawUrl: string): EgressValidationResult {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      return { allowed: false, reason: 'Invalid URL syntax' };
    }

    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return {
        allowed: false,
        hostname: parsed.hostname,
        reason: `Unsupported egress protocol: ${parsed.protocol}`,
      };
    }

    const hostname = parsed.hostname.toLowerCase();
    if (
      BLOCKED_HOSTNAMES.has(hostname) ||
      hostname.endsWith('.internal') ||
      hostname.endsWith('.local')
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
        reason: `Blocked private/link-local IPv4 address: ${hostname}`,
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

  private isBlockedIpv4(ip: string): boolean {
    const octets = ip.split('.').map((part) => Number(part));
    if (octets.length !== 4 || octets.some((n) => Number.isNaN(n))) {
      return true;
    }
    const [a, b] = octets;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    return false;
  }

  private isBlockedIpv6(ip: string): boolean {
    const normalized = ip.toLowerCase();
    return (
      normalized === '::1' ||
      normalized.startsWith('fc') ||
      normalized.startsWith('fd') ||
      normalized.startsWith('fe80:')
    );
  }
}
