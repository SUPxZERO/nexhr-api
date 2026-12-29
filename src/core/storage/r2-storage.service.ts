import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  Optional,
} from '@nestjs/common';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';

export interface PutObjectResult {
  readonly key: string;
  readonly storage: 'r2' | 'local-fallback';
  readonly size: number;
  readonly contentType: string;
}

export interface GetObjectRangeResult {
  readonly data: Buffer;
  readonly contentRange?: string;
  readonly totalLength: number;
}

export interface PresignedDownloadOptions {
  readonly tenantId?: string;
  readonly filename?: string;
}

interface ParsedByteRange {
  readonly start: number;
  readonly end: number;
}

const MAX_OBJECT_KEY_BYTES = 1024;
const MIN_R2_MAX_OBJECT_BYTES = 1024;
const MAX_R2_MAX_OBJECT_BYTES = 104_857_600; // 100 MiB
const DEFAULT_MAX_OBJECT_BYTES = 25 * 1024 * 1024; // 25 MiB
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;
const MIME_TYPE_RE =
  /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+(?:\s*;\s*[a-z0-9._-]+=(?:[a-z0-9._-]+|"[^"\r\n]*"))*$/i;
const FORBIDDEN_ACTIVE_MIME_TYPES: ReadonlySet<string> = new Set([
  'text/html',
  'application/xhtml+xml',
  'image/svg+xml',
  'application/javascript',
  'text/javascript',
  'application/x-javascript',
]);
const RANGE_HEADER_RE = /^bytes=(\d+-\d*|-\d+)$/i;

function decodeUpToTwice(segment: string): string {
  let current = segment;
  for (let i = 0; i < 2; i += 1) {
    try {
      const next = decodeURIComponent(current);
      if (next === current) break;
      current = next;
    } catch {
      break;
    }
  }
  return current;
}

function sanitizeObjectKey(rawKey: string): string {
  if (typeof rawKey !== 'string') {
    throw new Error('Object key must be a string.');
  }
  if (CONTROL_CHAR_RE.test(rawKey)) {
    throw new Error('Invalid object key: control character or null byte detected.');
  }

  const normalized = rawKey.replace(/\\/g, '/').trim();
  if (!normalized || normalized.startsWith('/')) {
    throw new Error('Invalid object key: must be a non-empty relative path.');
  }
  if (Buffer.byteLength(normalized, 'utf8') > MAX_OBJECT_KEY_BYTES) {
    throw new Error(
      `Invalid object key: exceeds maximum length of ${MAX_OBJECT_KEY_BYTES} bytes.`,
    );
  }

  const segments = normalized.split('/');
  for (const segment of segments) {
    const lowerSegment = segment.toLowerCase();
    const decoded = decodeUpToTwice(segment);
    if (
      !segment ||
      segment === '.' ||
      segment === '..' ||
      lowerSegment === '%2e' ||
      lowerSegment === '%2e%2e' ||
      lowerSegment === '.%2e' ||
      lowerSegment === '%2e.' ||
      lowerSegment.includes('%00') ||
      lowerSegment.includes('%2f') ||
      lowerSegment.includes('%5c') ||
      decoded === '.' ||
      decoded === '..' ||
      decoded.includes('/') ||
      decoded.includes('\\') ||
      CONTROL_CHAR_RE.test(decoded)
    ) {
      throw new Error(`Invalid object key segment: "${segment}".`);
    }
    if (/^[a-zA-Z]:$/.test(segment) || /^[a-zA-Z]:/.test(decoded)) {
      throw new Error('Invalid object key: drive prefix is not allowed.');
    }
  }

  return segments.join('/');
}

function extractBaseMimeType(contentType: string): string {
  return contentType.split(';')[0].trim().toLowerCase();
}

function validateContentType(contentType: string): string {
  if (typeof contentType !== 'string') {
    throw new Error('Invalid content type: must be a string.');
  }
  const trimmed = contentType.trim();
  if (!trimmed || CONTROL_CHAR_RE.test(trimmed) || !MIME_TYPE_RE.test(trimmed)) {
    throw new Error(`Invalid content type: "${trimmed}".`);
  }
  const baseMime = extractBaseMimeType(trimmed);
  if (FORBIDDEN_ACTIVE_MIME_TYPES.has(baseMime)) {
    throw new Error(
      `Forbidden active content type "${baseMime}" rejected for object storage.`,
    );
  }
  return trimmed;
}

function startsWithBytes(buffer: Buffer, signature: readonly number[]): boolean {
  if (buffer.byteLength < signature.length) {
    return false;
  }
  for (let i = 0; i < signature.length; i += 1) {
    if (buffer[i] !== signature[i]) {
      return false;
    }
  }
  return true;
}

function isZipMagic(buffer: Buffer): boolean {
  return (
    startsWithBytes(buffer, [0x50, 0x4b, 0x03, 0x04]) ||
    startsWithBytes(buffer, [0x50, 0x4b, 0x05, 0x06]) ||
    startsWithBytes(buffer, [0x50, 0x4b, 0x07, 0x08])
  );
}

function isExecutableBinaryMagic(buffer: Buffer): boolean {
  return (
    startsWithBytes(buffer, [0x4d, 0x5a]) || // PE/MZ
    startsWithBytes(buffer, [0x7f, 0x45, 0x4c, 0x46]) || // ELF
    startsWithBytes(buffer, [0xfe, 0xed, 0xfa, 0xce]) || // Mach-O
    startsWithBytes(buffer, [0xfe, 0xed, 0xfa, 0xcf]) ||
    startsWithBytes(buffer, [0xcf, 0xfa, 0xed, 0xfe]) ||
    startsWithBytes(buffer, [0xca, 0xfe, 0xba, 0xbe])
  );
}

/**
 * Verifies binary magic bytes match the declared `contentType` to prevent
 * MIME spoofing and polyglot/active-content smuggling into R2 storage.
 */
export function assertMagicBytesMatchContentType(
  buffer: Buffer,
  contentType: string,
): void {
  const baseMime = extractBaseMimeType(contentType);

  switch (baseMime) {
    case 'application/pdf': {
      // %PDF-
      if (!startsWithBytes(buffer, [0x25, 0x50, 0x44, 0x46, 0x2d])) {
        throw new Error(
          'Magic bytes mismatch: payload does not start with valid PDF signature (%PDF-).',
        );
      }
      return;
    }
    case 'image/png': {
      if (
        !startsWithBytes(
          buffer,
          [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
        )
      ) {
        throw new Error(
          'Magic bytes mismatch: payload does not match PNG signature.',
        );
      }
      return;
    }
    case 'image/jpeg':
    case 'image/jpg': {
      if (!startsWithBytes(buffer, [0xff, 0xd8, 0xff])) {
        throw new Error(
          'Magic bytes mismatch: payload does not match JPEG signature.',
        );
      }
      return;
    }
    case 'image/gif': {
      const isGif87 = startsWithBytes(buffer, [0x47, 0x49, 0x46, 0x38, 0x37, 0x61]);
      const isGif89 = startsWithBytes(buffer, [0x47, 0x49, 0x46, 0x38, 0x39, 0x61]);
      if (!isGif87 && !isGif89) {
        throw new Error(
          'Magic bytes mismatch: payload does not match GIF signature.',
        );
      }
      return;
    }
    case 'image/webp': {
      const isRiff = startsWithBytes(buffer, [0x52, 0x49, 0x46, 0x46]);
      const isWebp =
        buffer.byteLength >= 12 &&
        buffer[8] === 0x57 &&
        buffer[9] === 0x45 &&
        buffer[10] === 0x42 &&
        buffer[11] === 0x50;
      if (!isRiff || !isWebp) {
        throw new Error(
          'Magic bytes mismatch: payload does not match WEBP signature.',
        );
      }
      return;
    }
    case 'application/zip':
    case 'application/vnd.openxmlformats-officedocument.wordprocessingml.document':
    case 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': {
      if (!isZipMagic(buffer)) {
        throw new Error(
          `Magic bytes mismatch: payload for "${baseMime}" does not match ZIP/OOXML signature.`,
        );
      }
      return;
    }
    case 'application/msword': {
      if (
        !startsWithBytes(
          buffer,
          [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1],
        )
      ) {
        throw new Error(
          'Magic bytes mismatch: payload does not match OLE2 MS Word signature.',
        );
      }
      return;
    }
    case 'application/json': {
      if (buffer.includes(0x00)) {
        throw new Error(
          'Magic bytes mismatch: JSON payload must not contain null bytes.',
        );
      }
      try {
        JSON.parse(buffer.toString('utf8'));
      } catch {
        throw new Error(
          'Magic bytes mismatch: payload is not valid UTF-8 JSON.',
        );
      }
      return;
    }
    case 'text/csv':
    case 'text/plain': {
      if (buffer.includes(0x00) || isExecutableBinaryMagic(buffer)) {
        throw new Error(
          `Magic bytes mismatch: binary/executable payload rejected for "${baseMime}".`,
        );
      }
      return;
    }
    default:
      return;
  }
}

function parseEnvMaxObjectBytes(raw: string | undefined): number {
  if (!raw || raw.trim() === '') {
    return DEFAULT_MAX_OBJECT_BYTES;
  }
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(
      `Invalid R2_MAX_OBJECT_BYTES="${trimmed}": must be an integer between ${MIN_R2_MAX_OBJECT_BYTES} and ${MAX_R2_MAX_OBJECT_BYTES}.`,
    );
  }
  const parsed = Number(trimmed);
  if (
    !Number.isSafeInteger(parsed) ||
    parsed < MIN_R2_MAX_OBJECT_BYTES ||
    parsed > MAX_R2_MAX_OBJECT_BYTES
  ) {
    throw new Error(
      `Invalid R2_MAX_OBJECT_BYTES="${trimmed}": must be an integer between ${MIN_R2_MAX_OBJECT_BYTES} and ${MAX_R2_MAX_OBJECT_BYTES}.`,
    );
  }
  return parsed;
}

/**
 * Enforces strict multi-tenant Cloudflare R2 key isolation (`tenants/${tenantId}/...`).
 * Sanitizes path traversal vectors and returns the canonical normalized key.
 */
export function assertTenantKeyPrefix(tenantId: string, key: string): string {
  if (typeof tenantId !== 'string') {
    throw new Error('Invalid tenantId for storage key isolation.');
  }
  const cleanTenantId = tenantId.trim();
  if (
    !cleanTenantId ||
    cleanTenantId === '.' ||
    cleanTenantId === '..' ||
    /[\\/\0]/.test(cleanTenantId)
  ) {
    throw new Error('Invalid tenantId for storage key isolation.');
  }

  const safeKey = sanitizeObjectKey(key);
  const expectedPrefix = `tenants/${cleanTenantId}/`;
  if (!safeKey.startsWith(expectedPrefix) || safeKey.length <= expectedPrefix.length) {
    throw new Error(
      `Cross-tenant storage key violation: key "${safeKey}" must start with "${expectedPrefix}".`,
    );
  }

  return safeKey;
}

function parseByteRange(
  rangeHeader: string,
  totalLength: number,
): ParsedByteRange {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
  if (!match) {
    throw new Error(`Invalid Range header: "${rangeHeader}".`);
  }

  const [, startStr, endStr] = match;
  if (totalLength === 0) {
    return { start: 0, end: -1 };
  }

  if (startStr === '' && endStr !== '') {
    const suffixLength = Number.parseInt(endStr, 10);
    if (!Number.isFinite(suffixLength) || suffixLength <= 0) {
      throw new Error(`Invalid suffix Range header: "${rangeHeader}".`);
    }
    const start = Math.max(0, totalLength - suffixLength);
    return { start, end: totalLength - 1 };
  }

  const start = startStr === '' ? 0 : Number.parseInt(startStr, 10);
  const end =
    endStr === ''
      ? totalLength - 1
      : Math.min(totalLength - 1, Number.parseInt(endStr, 10));

  if (
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    start < 0 ||
    start > end ||
    start >= totalLength
  ) {
    throw new Error(
      `Range not satisfiable: "${rangeHeader}" for length ${totalLength}.`,
    );
  }

  return { start, end };
}

/**
 * Cloudflare R2 (S3-compatible) object storage adapter.
 *
 * Uses AWS SDK v3 configured for R2 compatibility:
 * - `region: 'auto'`
 * - `requestChecksumCalculation: 'WHEN_REQUIRED'`
 * - `responseChecksumValidation: 'WHEN_REQUIRED'`
 *
 * Falls back cleanly to `.local-r2/` on local disk when `R2_ENDPOINT` or
 * `R2_ACCESS_KEY_ID` are unset during local development/testing.
 */
@Injectable()
export class R2StorageService implements OnModuleDestroy {
  private readonly logger = new Logger(R2StorageService.name);
  private readonly client: S3Client | null;
  private readonly bucket: string;
  private readonly localRootDir: string;
  private readonly useLocalFallback: boolean;
  private readonly maxObjectBytes: number;
  private readonly requestTimeoutMs: number;

  constructor(
    @Optional()
    @Inject('R2_STORAGE_OPTIONS')
    options?: {
      client?: S3Client;
      bucket?: string;
      maxObjectBytes?: number;
      requestTimeoutMs?: number;
    },
  ) {
    const endpoint = process.env.R2_ENDPOINT?.trim();
    const accessKeyId = process.env.R2_ACCESS_KEY_ID?.trim();
    const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY?.trim();
    const configuredBucket =
      options?.bucket?.trim() ||
      process.env.R2_BUCKET_NAME?.trim() ||
      process.env.R2_BUCKET?.trim();
    const isProd = process.env.NODE_ENV === 'production';

    if (
      !options?.client &&
      isProd &&
      (!endpoint || !accessKeyId || !secretAccessKey || !configuredBucket)
    ) {
      throw new Error(
        'FATAL R2 CONFIG: In NODE_ENV=production, R2_ENDPOINT, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, and R2_BUCKET_NAME (or R2_BUCKET) are strictly required.',
      );
    }

    this.maxObjectBytes =
      options?.maxObjectBytes ??
      parseEnvMaxObjectBytes(process.env.R2_MAX_OBJECT_BYTES);
    this.requestTimeoutMs =
      options?.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;

    this.bucket = configuredBucket || 'nexhr-storage';
    this.localRootDir = path.resolve(
      process.env.LOCAL_R2_DIR?.trim() || path.join(process.cwd(), '.local-r2'),
    );

    if (options?.client) {
      this.client = options.client;
      this.useLocalFallback = false;
    } else if (endpoint && accessKeyId && secretAccessKey) {
      const parsedEndpoint = new URL(endpoint);
      if (isProd && parsedEndpoint.protocol !== 'https:') {
        throw new Error(
          'FATAL R2 CONFIG: In NODE_ENV=production, R2_ENDPOINT must use https:.',
        );
      }
      this.client = new S3Client({
        region: 'auto',
        endpoint,
        maxAttempts: 3,
        credentials: {
          accessKeyId,
          secretAccessKey,
        },
        requestChecksumCalculation: 'WHEN_REQUIRED',
        responseChecksumValidation: 'WHEN_REQUIRED',
      });
      this.useLocalFallback = false;
    } else {
      this.client = null;
      this.useLocalFallback = true;
      this.logger.warn(
        `R2 credentials unset; using local fallback storage at ${this.localRootDir}`,
      );
    }
  }

  onModuleDestroy(): void {
    this.client?.destroy();
  }

  isLocalFallback(): boolean {
    return this.useLocalFallback;
  }

  assertTenantKeyPrefix(tenantId: string, key: string): string {
    return assertTenantKeyPrefix(tenantId, key);
  }

  private resolveSafeKey(key: string, tenantId?: string): string {
    return tenantId
      ? assertTenantKeyPrefix(tenantId, key)
      : sanitizeObjectKey(key);
  }

  private resolveLocalPath(safeKey: string): string {
    const target = path.resolve(this.localRootDir, safeKey);
    const rel = path.relative(this.localRootDir, target);

    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new Error(`Object key escapes local storage root: "${safeKey}".`);
    }
    return target;
  }

  async putObject(
    key: string,
    buffer: Buffer,
    contentType: string,
    tenantId?: string,
  ): Promise<PutObjectResult> {
    const safeKey = this.resolveSafeKey(key, tenantId);
    const safeContentType = validateContentType(contentType);
    if (!Buffer.isBuffer(buffer)) {
      throw new Error('Object payload must be a Buffer.');
    }
    if (buffer.byteLength > this.maxObjectBytes) {
      throw new Error(
        `Object payload exceeds maximum allowed size (${this.maxObjectBytes} bytes).`,
      );
    }
    assertMagicBytesMatchContentType(buffer, safeContentType);

    if (this.useLocalFallback || !this.client) {
      const targetPath = this.resolveLocalPath(safeKey);
      await fs.mkdir(path.dirname(targetPath), { recursive: true });
      await fs.writeFile(targetPath, buffer);
      return {
        key: safeKey,
        storage: 'local-fallback',
        size: buffer.byteLength,
        contentType: safeContentType,
      };
    }

    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: safeKey,
        Body: buffer,
        ContentType: safeContentType,
      }),
      { abortSignal: AbortSignal.timeout(this.requestTimeoutMs) },
    );

    return {
      key: safeKey,
      storage: 'r2',
      size: buffer.byteLength,
      contentType: safeContentType,
    };
  }

  async getObject(key: string, tenantId?: string): Promise<Buffer> {
    const safeKey = this.resolveSafeKey(key, tenantId);

    if (this.useLocalFallback || !this.client) {
      const targetPath = this.resolveLocalPath(safeKey);
      return fs.readFile(targetPath);
    }

    const result = await this.client.send(
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: safeKey,
      }),
      { abortSignal: AbortSignal.timeout(this.requestTimeoutMs) },
    );

    if (!result.Body) {
      throw new Error(`R2 object body missing for key: "${safeKey}".`);
    }
    const bytes = await result.Body.transformToByteArray();
    return Buffer.from(bytes);
  }

  async getObjectRange(
    key: string,
    range: string,
    tenantId?: string,
  ): Promise<GetObjectRangeResult> {
    const safeKey = this.resolveSafeKey(key, tenantId);
    const trimmedRange = typeof range === 'string' ? range.trim() : '';
    if (!RANGE_HEADER_RE.test(trimmedRange)) {
      throw new Error(`Invalid Range header: "${range}".`);
    }

    if (this.useLocalFallback || !this.client) {
      const targetPath = this.resolveLocalPath(safeKey);
      const full = await fs.readFile(targetPath);
      const { start, end } = parseByteRange(trimmedRange, full.byteLength);
      if (end < start) {
        return {
          data: Buffer.alloc(0),
          contentRange: `bytes */${full.byteLength}`,
          totalLength: full.byteLength,
        };
      }
      const slice = full.subarray(start, end + 1);
      return {
        data: Buffer.from(slice),
        contentRange: `bytes ${start}-${end}/${full.byteLength}`,
        totalLength: full.byteLength,
      };
    }

    const result = await this.client.send(
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: safeKey,
        Range: trimmedRange,
      }),
      { abortSignal: AbortSignal.timeout(this.requestTimeoutMs) },
    );

    if (!result.Body) {
      throw new Error(`R2 object body missing for ranged key: "${safeKey}".`);
    }
    const bytes = await result.Body.transformToByteArray();
    const contentRange = result.ContentRange;
    const totalFromRange = contentRange?.split('/')[1];
    const parsedTotal =
      totalFromRange && totalFromRange !== '*'
        ? Number.parseInt(totalFromRange, 10)
        : (result.ContentLength ?? bytes.byteLength);

    return {
      data: Buffer.from(bytes),
      contentRange,
      totalLength: Number.isFinite(parsedTotal)
        ? parsedTotal
        : bytes.byteLength,
    };
  }

  async deleteObject(key: string, tenantId?: string): Promise<void> {
    const safeKey = this.resolveSafeKey(key, tenantId);

    if (this.useLocalFallback || !this.client) {
      const targetPath = this.resolveLocalPath(safeKey);
      await fs.rm(targetPath, { force: true });
      return;
    }

    await this.client.send(
      new DeleteObjectCommand({
        Bucket: this.bucket,
        Key: safeKey,
      }),
      { abortSignal: AbortSignal.timeout(this.requestTimeoutMs) },
    );
  }

  async getPresignedDownloadUrl(
    key: string,
    ttlSeconds = 300,
    options?: PresignedDownloadOptions,
  ): Promise<string> {
    const safeKey = this.resolveSafeKey(key, options?.tenantId);
    const safeTtl = Number.isFinite(ttlSeconds) ? ttlSeconds : 300;
    const boundedTtl = Math.max(1, Math.min(3600, Math.floor(safeTtl)));
    const sanitizedFilename = options?.filename
      ?.trim()
      // eslint-disable-next-line no-control-regex
      .replace(/["\\/\r\n\x00-\x1f\x7f]/g, '_')
      .slice(0, 180);
    const responseContentDisposition = sanitizedFilename
      ? `attachment; filename="${sanitizedFilename}"`
      : 'attachment';

    if (this.useLocalFallback || !this.client) {
      const expiresAt = Math.floor(Date.now() / 1000) + boundedTtl;
      const encodedKey = safeKey
        .split('/')
        .map((segment) => encodeURIComponent(segment))
        .join('/');
      return `local-r2://${encodedKey}?expires=${expiresAt}&response-content-disposition=${encodeURIComponent(responseContentDisposition)}`;
    }

    const command = new GetObjectCommand({
      Bucket: this.bucket,
      Key: safeKey,
      ResponseContentDisposition: responseContentDisposition,
    });
    return getSignedUrl(this.client, command, { expiresIn: boundedTtl });
  }
}
