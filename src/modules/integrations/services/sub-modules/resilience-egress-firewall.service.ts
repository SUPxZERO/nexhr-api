import { ForbiddenException, Injectable } from '@nestjs/common';
import { lookup as dnsLookupPromise } from 'node:dns/promises';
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
  resolvedAddresses?: string[];
}

export type DnsLookupFn = (
  hostname: string,
) => Promise<Array<{ address: string; family: number }>>;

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
        reason: `Blocked private/link-local/reserved IPv6 address: ${hostname}`,
      };
    }

    return { allowed: true, hostname };
  }

  /**
   * Async SSRF guard with DNS resolution check to defeat DNS rebinding (SEC-18).
   * Blocks all reserved IPv4/IPv6 ranges both for literal hosts and resolved A/AAAA records.
   */
  async validateOutboundUrlWithDns(
    rawUrl: string,
    lookupFn: DnsLookupFn = (host) =>
      dnsLookupPromise(host, { all: true, verbatim: true }),
  ): Promise<EgressValidationResult> {
    const staticCheck = this.validateOutboundUrl(rawUrl);
    if (!staticCheck.allowed || !staticCheck.hostname) {
      return staticCheck;
    }

    const hostname = staticCheck.hostname;
    if (isIP(hostname) !== 0) {
      return { ...staticCheck, resolvedAddresses: [hostname] };
    }

    let records: Array<{ address: string; family: number }>;
    try {
      records = await lookupFn(hostname);
    } catch {
      return {
        allowed: false,
        hostname,
        reason: `DNS lookup failed for hostname: ${hostname}`,
      };
    }

    if (!records || records.length === 0) {
      return {
        allowed: false,
        hostname,
        reason: `DNS lookup returned no addresses for hostname: ${hostname}`,
      };
    }

    const resolvedAddresses: string[] = [];
    for (const record of records) {
      const addr = this.stripIpv6Brackets(record.address.trim().toLowerCase());
      resolvedAddresses.push(addr);
      const version = isIP(addr) || (record.family === 6 ? 6 : 4);
      if (version === 4 && this.isBlockedIpv4(addr)) {
        return {
          allowed: false,
          hostname,
          resolvedAddresses,
          reason: `DNS rebinding protection blocked reserved IPv4 address ${addr} for ${hostname}`,
        };
      }
      if (version === 6 && this.isBlockedIpv6(addr)) {
        return {
          allowed: false,
          hostname,
          resolvedAddresses,
          reason: `DNS rebinding protection blocked reserved IPv6 address ${addr} for ${hostname}`,
        };
      }
    }

    return { allowed: true, hostname, resolvedAddresses };
  }

  /**
   * Throws ForbiddenException if the outbound URL fails static or DNS SSRF checks.
   */
  async assertSafeOutboundUrl(
    rawUrl: string,
    lookupFn?: DnsLookupFn,
  ): Promise<{ allowed: true; hostname: string; resolvedAddresses: string[] }> {
    const result = await this.validateOutboundUrlWithDns(rawUrl, lookupFn);
    if (!result.allowed || !result.hostname) {
      throw new ForbiddenException(
        result.reason ?? 'Outbound URL blocked by SSRF egress policy',
      );
    }
    return {
      allowed: true,
      hostname: result.hostname,
      resolvedAddresses: result.resolvedAddresses ?? [],
    };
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
    if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
      return true;
    }
    const [a, b] = octets;
    if (a === 0 || a === 10 || a === 127) return true; // 0.0.0.0/8, 10.0.0.0/8, 127.0.0.0/8
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
    if (a === 169 && b === 254) return true; // link-local / cloud metadata 169.254.0.0/16
    if (a === 172 && b >= 16 && b <= 31) return true; // RFC 1918 172.16.0.0/12
    if (a === 192 && b === 168) return true; // RFC 1918 192.168.0.0/16
    if (a >= 224) return true; // multicast & reserved
    return false;
  }

  private expandIpv6(ip: string): number[] | null {
    const normalized = ip.toLowerCase();
    // Handle embedded IPv4 dotted quad in the last 32 bits (e.g. ::ffff:127.0.0.1, 64:ff9b::127.0.0.1)
    let work = normalized;
    const lastColon = work.lastIndexOf(':');
    if (lastColon !== -1 && work.includes('.')) {
      const ipv4Part = work.slice(lastColon + 1);
      if (isIP(ipv4Part) !== 4) {
        return null;
      }
      const octets = ipv4Part.split('.').map((part) => Number(part));
      const hi = ((octets[0] << 8) | octets[1]).toString(16);
      const lo = ((octets[2] << 8) | octets[3]).toString(16);
      work = `${work.slice(0, lastColon + 1)}${hi}:${lo}`;
    }

    const parts = work.split('::');
    if (parts.length > 2) {
      return null;
    }

    const left = parts[0] ? parts[0].split(':') : [];
    const right = parts.length === 2 && parts[1] ? parts[1].split(':') : [];
    const missing = parts.length === 2 ? 8 - (left.length + right.length) : 0;
    if (parts.length === 2 && missing < 0) {
      return null;
    }
    const groups =
      parts.length === 2
        ? [...left, ...Array<string>(missing).fill('0'), ...right]
        : left;

    if (groups.length !== 8) {
      return null;
    }

    const hextets = groups.map((g) => Number.parseInt(g, 16));
    if (hextets.some((h) => !Number.isInteger(h) || h < 0 || h > 0xffff)) {
      return null;
    }
    return hextets;
  }

  private isBlockedIpv6(ip: string): boolean {
    const hextets = this.expandIpv6(ip);
    if (!hextets) {
      return true;
    }
    const [h0, h1, h2, h3, h4, h5, h6, h7] = hextets;
    const isAllZeroPrefix =
      h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0;

    // ::/128 (unspecified) and ::1/128 (loopback)
    if (isAllZeroPrefix && h5 === 0 && h6 === 0 && (h7 === 0 || h7 === 1)) {
      return true;
    }
    // ::ffff:0:0/96 (IPv4-mapped IPv6)
    if (isAllZeroPrefix && h5 === 0xffff) {
      return true;
    }
    // 64:ff9b::/96 (NAT64 well-known prefix)
    if (
      h0 === 0x0064 &&
      h1 === 0xff9b &&
      h2 === 0 &&
      h3 === 0 &&
      h4 === 0 &&
      h5 === 0
    ) {
      return true;
    }
    // fc00::/7 (Unique Local Address: fc00:: - fdff::)
    if ((h0 & 0xfe00) === 0xfc00) {
      return true;
    }
    // fe80::/10 (Link-Local: fe80:: - febf::)
    if ((h0 & 0xffc0) === 0xfe80) {
      return true;
    }
    // ff00::/8 (Multicast)
    if ((h0 & 0xff00) === 0xff00) {
      return true;
    }
    return false;
  }
}
