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
const DEFAULT_MAX_OBJECT_BYTES = 25 * 1024 * 1024; // 25 MiB
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;
const MIME_TYPE_RE =
  /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+(?:\s*;\s*[a-z0-9._-]+=(?:[a-z0-9._-]+|"[^"\r\n]*"))*$/i;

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
    if (
      !segment ||
      segment === '.' ||
      segment === '..' ||
      lowerSegment === '%2e' ||
      lowerSegment === '%2e%2e' ||
      lowerSegment === '.%2e' ||
      lowerSegment === '%2e.'
    ) {
      throw new Error(`Invalid object key segment: "${segment}".`);
    }
    if (/^[a-zA-Z]:$/.test(segment)) {
      throw new Error('Invalid object key: drive prefix is not allowed.');
    }
  }

  return segments.join('/');
}

function validateContentType(contentType: string): string {
  if (typeof contentType !== 'string') {
    throw new Error('Invalid content type: must be a string.');
  }
  const trimmed = contentType.trim();
  if (!trimmed || CONTROL_CHAR_RE.test(trimmed) || !MIME_TYPE_RE.test(trimmed)) {
    throw new Error(`Invalid content type: "${trimmed}".`);
  }
  return trimmed;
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

    const envMaxBytes = Number.parseInt(process.env.R2_MAX_OBJECT_BYTES ?? '', 10);
    this.maxObjectBytes =
      options?.maxObjectBytes ??
      (Number.isFinite(envMaxBytes) && envMaxBytes > 0
        ? envMaxBytes
        : DEFAULT_MAX_OBJECT_BYTES);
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
    const rootWithSep = this.localRootDir.endsWith(path.sep)
      ? this.localRootDir
      : `${this.localRootDir}${path.sep}`;

    if (!target.startsWith(rootWithSep)) {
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

    if (this.useLocalFallback || !this.client) {
      const targetPath = this.resolveLocalPath(safeKey);
      const full = await fs.readFile(targetPath);
      const { start, end } = parseByteRange(range, full.byteLength);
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
        Range: range,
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
