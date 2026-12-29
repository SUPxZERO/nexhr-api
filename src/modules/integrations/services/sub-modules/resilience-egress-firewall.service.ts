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
  'metadata',
  'metadata.goog',
  'metadata.google.internal',
  'metadata.aws.internal',
  'metadata.azure.internal',
  'instance-data',
  'kubernetes.default',
  'kubernetes.default.svc',
  'postgres',
  'redis',
  'r2',
]);

const MIN_CIRCUIT_TIMEOUT_MS = 500;
const MAX_CIRCUIT_TIMEOUT_MS = 30_000;
const MIN_RESET_TIMEOUT_MS = 1_000;
const MAX_RESET_TIMEOUT_MS = 120_000;
const MAX_REDIRECT_HOPS = 5;
const DEFAULT_SAFE_FETCH_TIMEOUT_MS = 10_000;
const MAX_URL_LENGTH = 2048;

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

/**
 * Detects non-canonical integer, octal, hex, or shorthand IPv4 hostnames
 * (e.g. `2130706433`, `0x7f000001`, `0177.0.0.1`, `127.1`) that could evade
 * strict dotted-quad `isIP()` checks if trailing dots or parser quirks leave them un-normalized.
 */
function isNonCanonicalNumericHost(hostname: string): boolean {
  const parts = hostname.split('.');
  if (parts.length === 0 || parts.length > 4) {
    return false;
  }
  return parts.every(
    (part) =>
      part.length > 0 &&
      (/^\d+$/.test(part) || /^0x[0-9a-f]+$/i.test(part)),
  );
}

export interface SafeFetchOptions {
  timeoutMs?: number;
  lookupFn?: DnsLookupFn;
  fetchFn?: typeof fetch;
}

function stripIpv6Brackets(hostname: string): string {
  if (hostname.startsWith('[') && hostname.endsWith(']')) {
    return hostname.slice(1, -1);
  }
  return hostname;
}

function normalizeHostnameValue(raw: string): string {
  return stripIpv6Brackets(raw.trim().toLowerCase()).replace(/\.+$/, '');
}

export function isBlockedSsrfIpv4(ip: string): boolean {
  const octets = ip.split('.').map((part) => Number(part));
  if (
    octets.length !== 4 ||
    octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)
  ) {
    return true;
  }
  const [a, b, c] = octets;
  if (a === 0 || a === 10 || a === 127) return true; // 0.0.0.0/8, 10.0.0.0/8, 127.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  if (a === 169 && b === 254) return true; // link-local / cloud metadata 169.254.0.0/16
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC 1918 172.16.0.0/12
  if (a === 192 && b === 0 && c === 0) return true; // IETF protocol assignments 192.0.0.0/24
  if (a === 192 && b === 88 && c === 99) return true; // 6to4 relay anycast 192.88.99.0/24
  if (a === 192 && b === 168) return true; // RFC 1918 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking 198.18.0.0/15
  if (a >= 224) return true; // multicast & reserved
  return false;
}

function expandIpv6Address(ip: string): number[] | null {
  const normalized = ip.toLowerCase();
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

export function isBlockedSsrfIpv6(ip: string): boolean {
  const hextets = expandIpv6Address(ip);
  if (!hextets) {
    return true;
  }
  const [h0, h1, h2, h3, h4, h5] = hextets;
  const isAllZeroPrefix =
    h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0;

  // ::/96 (deprecated IPv4-compatible IPv6 including ::, ::1, and ::127.0.0.1)
  if (isAllZeroPrefix && h5 === 0) {
    return true;
  }
  // ::ffff:0:0/96 (IPv4-mapped IPv6)
  if (isAllZeroPrefix && h5 === 0xffff) {
    return true;
  }
  // ::ffff:0:0:0/96 (RFC 2765 IPv4-translated IPv6)
  if (
    h0 === 0 &&
    h1 === 0 &&
    h2 === 0 &&
    h3 === 0 &&
    h4 === 0xffff &&
    h5 === 0
  ) {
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
  // 64:ff9b:1::/48 (RFC 8215 local-use NAT64 IPv4/IPv6 translation)
  if (h0 === 0x0064 && h1 === 0xff9b && h2 === 0x0001) {
    return true;
  }
  // 100::/64 (Discard-Only Address Block)
  if (h0 === 0x0100 && h1 === 0 && h2 === 0 && h3 === 0) {
    return true;
  }
  // 2001::/32 (Teredo tunneling — can encapsulate private IPv4)
  if (h0 === 0x2001 && h1 === 0x0000) {
    return true;
  }
  // 2001:2::/48 (Benchmarking) & 2001:10::/28, 2001:20::/28 (ORCHID)
  if (
    h0 === 0x2001 &&
    (h1 === 0x0002 || (h1 & 0xfff0) === 0x0010 || (h1 & 0xfff0) === 0x0020)
  ) {
    return true;
  }
  // 2002::/16 (6to4 tunneling — embeds arbitrary IPv4 in h1:h2)
  if (h0 === 0x2002) {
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
  // fec0::/10 (Deprecated Site-Local: fec0:: - feff::)
  if ((h0 & 0xffc0) === 0xfec0) {
    return true;
  }
  // ff00::/8 (Multicast)
  if ((h0 & 0xff00) === 0xff00) {
    return true;
  }
  return false;
}

/**
 * Single-source-of-truth SSRF host/IP validator shared by ResilienceEgressFirewallService
 * and SmsEmailWebhookAdapterService so webhook normalization and egress validation never drift.
 */
export function validateSsrfHostnameOrIp(rawHostname: string): EgressValidationResult {
  const rawParsedHost = stripIpv6Brackets(rawHostname.trim().toLowerCase());
  if (!rawParsedHost) {
    return { allowed: false, reason: 'URL hostname must not be empty' };
  }

  if (rawParsedHost.includes('..')) {
    return {
      allowed: false,
      hostname: rawParsedHost,
      reason: `Blocked malformed hostname with empty label: ${rawParsedHost}`,
    };
  }

  const hostname = normalizeHostnameValue(rawHostname);
  if (!hostname) {
    return { allowed: false, reason: 'URL hostname must not be empty' };
  }

  if (hostname.includes('%')) {
    return {
      allowed: false,
      hostname,
      reason: `Blocked IPv6 zone identifier in hostname: ${hostname}`,
    };
  }

  if (
    BLOCKED_HOSTNAMES.has(hostname) ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.localdomain') ||
    hostname.endsWith('.internal') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.railway.internal') ||
    hostname.endsWith('.home.arpa')
  ) {
    return {
      allowed: false,
      hostname,
      reason: `Blocked internal hostname: ${hostname}`,
    };
  }

  const ipVersion = isIP(hostname);
  if (ipVersion === 0 && isNonCanonicalNumericHost(hostname)) {
    return {
      allowed: false,
      hostname,
      reason: `Blocked non-canonical numeric/octal/hex IP host: ${hostname}`,
    };
  }
  if (ipVersion === 4 && isBlockedSsrfIpv4(hostname)) {
    return {
      allowed: false,
      hostname,
      reason: `Blocked private/link-local/metadata IPv4 address: ${hostname}`,
    };
  }
  if (ipVersion === 6 && isBlockedSsrfIpv6(hostname)) {
    return {
      allowed: false,
      hostname,
      reason: `Blocked private/link-local/reserved IPv6 address: ${hostname}`,
    };
  }

  return { allowed: true, hostname };
}

function clampNumber(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(Math.max(value, min), max);
}

@Injectable()
export class ResilienceEgressFirewallService {
  getCircuitBreakerPolicy(): CircuitBreakerPolicy {
    return DEFAULT_CIRCUIT_BREAKER_POLICY;
  }

  getBlockedInternalHostnames(): readonly string[] {
    return Array.from(BLOCKED_HOSTNAMES);
  }

  validateOutboundUrl(rawUrl: string): EgressValidationResult {
    if (typeof rawUrl !== 'string' || rawUrl.length === 0) {
      return { allowed: false, reason: 'URL must be a non-empty string' };
    }
    if (rawUrl.length > MAX_URL_LENGTH) {
      return {
        allowed: false,
        reason: `URL exceeds maximum allowed length of ${MAX_URL_LENGTH} characters`,
      };
    }
    if (hasControlChars(rawUrl)) {
      return {
        allowed: false,
        reason: 'URL must not contain control characters (CR, LF, TAB, NUL)',
      };
    }

    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      return { allowed: false, reason: 'Invalid URL syntax' };
    }

    if (parsed.protocol !== 'https:') {
      return {
        allowed: false,
        hostname: this.normalizeHostname(parsed.hostname) || undefined,
        reason: `HTTPS is required for external egress (got ${parsed.protocol})`,
      };
    }

    if (parsed.username || parsed.password) {
      return {
        allowed: false,
        hostname: this.normalizeHostname(parsed.hostname) || undefined,
        reason: 'Embedded URL credentials are forbidden for external egress',
      };
    }

    return validateSsrfHostnameOrIp(parsed.hostname);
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
      const addr = this.normalizeHostname(record.address);
      resolvedAddresses.push(addr);
      if (!addr || addr.includes('%')) {
        return {
          allowed: false,
          hostname,
          resolvedAddresses,
          reason: `DNS rebinding protection blocked malformed or zoned address "${record.address}" for ${hostname}`,
        };
      }
      const version = isIP(addr);
      if (version === 0) {
        return {
          allowed: false,
          hostname,
          resolvedAddresses,
          reason: `DNS rebinding protection blocked invalid IP address "${addr}" for ${hostname}`,
        };
      }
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
   * Executes an outbound HTTP request guarded by static + DNS rebinding SSRF checks,
   * mandatory `redirect: 'error'` (never follows redirects), and a bounded timeout.
   */
  async safeFetch(
    rawUrl: string,
    init?: RequestInit,
    options?: SafeFetchOptions,
  ): Promise<Response> {
    await this.assertSafeOutboundUrl(rawUrl, options?.lookupFn);
    const timeoutMs = clampNumber(
      options?.timeoutMs ?? DEFAULT_SAFE_FETCH_TIMEOUT_MS,
      MIN_CIRCUIT_TIMEOUT_MS,
      MAX_CIRCUIT_TIMEOUT_MS,
    );
    const fetchImpl = options?.fetchFn ?? fetch;
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const signal = init?.signal
      ? AbortSignal.any([init.signal, timeoutSignal])
      : timeoutSignal;
    return fetchImpl(rawUrl, {
      ...init,
      redirect: 'error',
      signal,
    });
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
   * Re-validates a redirect target URL (relative to the current URL) against
   * static and DNS SSRF checks to prevent redirect-based SSRF bypasses.
   */
  async validateRedirectTarget(
    currentUrl: string,
    locationHeader: string,
    hopCount: number,
    lookupFn?: DnsLookupFn,
  ): Promise<EgressValidationResult & { resolvedUrl?: string }> {
    if (hopCount >= MAX_REDIRECT_HOPS) {
      return {
        allowed: false,
        reason: `Exceeded maximum outbound redirect hops (${MAX_REDIRECT_HOPS})`,
      };
    }
    let nextUrl: string;
    try {
      nextUrl = new URL(locationHeader, currentUrl).toString();
    } catch {
      return {
        allowed: false,
        reason: `Invalid redirect Location URL: ${locationHeader}`,
      };
    }
    const check = await this.validateOutboundUrlWithDns(nextUrl, lookupFn);
    if (!check.allowed) {
      return check;
    }
    return { ...check, resolvedUrl: nextUrl };
  }

  /**
   * Wraps an async outbound integration call in an `opossum` circuit breaker
   * configured with NEXHR's Rule 8 failure policy and bounded timeout/threshold limits.
   */
  createCircuitBreaker<TArgs extends unknown[], TResult>(
    action: (...args: TArgs) => Promise<TResult>,
    options?: Partial<CircuitBreaker.Options<TArgs>>,
  ): CircuitBreaker<TArgs, TResult> {
    const policy = DEFAULT_CIRCUIT_BREAKER_POLICY;
    const timeout = clampNumber(
      typeof options?.timeout === 'number' ? options.timeout : policy.windowMs,
      MIN_CIRCUIT_TIMEOUT_MS,
      MAX_CIRCUIT_TIMEOUT_MS,
    );
    const errorThresholdPercentage = clampNumber(
      options?.errorThresholdPercentage ?? policy.failureThresholdPercent,
      1,
      100,
    );
    const resetTimeout = clampNumber(
      options?.resetTimeout ?? policy.windowMs,
      MIN_RESET_TIMEOUT_MS,
      MAX_RESET_TIMEOUT_MS,
    );
    return new CircuitBreaker<TArgs, TResult>(action, {
      ...options,
      timeout,
      errorThresholdPercentage,
      resetTimeout,
    });
  }

  private normalizeHostname(raw: string): string {
    return normalizeHostnameValue(raw);
  }

  private isBlockedIpv4(ip: string): boolean {
    return isBlockedSsrfIpv4(ip);
  }

  private isBlockedIpv6(ip: string): boolean {
    return isBlockedSsrfIpv6(ip);
  }
}
