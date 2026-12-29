import { BadRequestException, Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { deflateRawSync } from 'node:zlib';
import {
  TypstPayslipService,
  type PayslipRenderInput,
  type PayslipRenderResult,
} from '../../../../core/typst/typst-payslip.service';
import { R2StorageService } from '../../../../core/storage/r2-storage.service';
import {
  PAYSLIP_QUEUE_DISPATCHER,
  type PayslipQueueDispatcherPort,
} from '../../../../core/queues/queues.tokens';

export { PAYSLIP_QUEUE_DISPATCHER };

export const DEFAULT_MAX_BULK_ZIP_BYTES = 50 * 1024 * 1024; // 50 MB
export const MAX_BULK_ZIP_ENTRIES = 500;
const MAX_ZIP_FILENAME_UTF8_BYTES = 180;
const ZIP_UTF8_FLAG = 0x0800;
const ZIP_METHOD_STORE = 0;
const ZIP_METHOD_DEFLATE = 8;

const CRC32_TABLE: Uint32Array = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export interface BulkPayslipZipEntry {
  filename: string;
  pdfBuffer: Buffer;
}

export interface BulkPayslipZipOptions {
  /** Maximum cumulative uncompressed & archive byte size (default 50 MB, hard cap 50 MB). */
  maxTotalBytes?: number;
  /** Compression mode (`DEFLATE` auto-falls back to `STORE` if deflated >= raw). Defaults to `DEFLATE`. */
  compression?: 'STORE' | 'DEFLATE';
  /** Optional deterministic modification timestamp for ZIP headers. */
  modifiedAt?: Date;
}

export interface PayslipRenderJob {
  queue: 'payroll-pdf-generate';
  concurrencyLimit: 4;
  tenantId: string;
  cycleId: string;
  employeeId: string;
  payslipSeq: number;
  objectKey: string;
  renderer: 'TYPST';
  fonts: readonly ['Battambang', 'Noto Sans Khmer'];
  status: 'QUEUED' | 'DISPATCHED';
  [key: string]: unknown;
}

export type PayslipQueueDispatcher = PayslipQueueDispatcherPort;

function stripControlChars(input: string): string {
  let out = '';
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (code > 0x1f && code !== 0x7f) {
      out += input[i];
    }
  }
  return out;
}

function assertSafePathSegment(value: string, label: string): string {
  if (typeof value !== 'string') {
    throw new BadRequestException(`${label} must be a non-empty string`);
  }
  const trimmed = value.trim();
  if (
    !trimmed ||
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    trimmed.includes('..') ||
    stripControlChars(trimmed) !== trimmed
  ) {
    throw new BadRequestException(`${label} contains invalid path characters`);
  }
  return trimmed;
}

function encodeDosDateTime(date: Date): { dosTime: number; dosDate: number } {
  const safeDate = Number.isNaN(date.getTime()) ? new Date() : date;
  const year = Math.min(2107, Math.max(1980, safeDate.getUTCFullYear()));
  const month = safeDate.getUTCMonth() + 1;
  const day = safeDate.getUTCDate();
  const hours = safeDate.getUTCHours();
  const minutes = safeDate.getUTCMinutes();
  const seconds = safeDate.getUTCSeconds();

  const dosTime =
    ((hours & 0x1f) << 11) |
    ((minutes & 0x3f) << 5) |
    ((seconds >> 1) & 0x1f);
  const dosDate =
    (((year - 1980) & 0x7f) << 9) |
    ((month & 0x0f) << 5) |
    (day & 0x1f);

  return { dosTime, dosDate };
}

function truncateToUtf8Bytes(input: string, maxBytes: number): string {
  if (Buffer.byteLength(input, 'utf8') <= maxBytes) {
    return input;
  }
  let out = '';
  let used = 0;
  for (const ch of input) {
    const chBytes = Buffer.byteLength(ch, 'utf8');
    if (used + chBytes > maxBytes) {
      break;
    }
    out += ch;
    used += chBytes;
  }
  return out;
}

/**
 * Payslip PDF Delivery sub-module.
 * - Prepares deterministic BullMQ `payroll-pdf-generate` (concurrency 4) jobs
 *   targeting Typst rendering with Khmer shaping fonts.
 * - Gracefully skips live queue dispatch when Redis/BullMQ is unavailable (e.g. unit tests).
 * - Streams frozen R2 PDFs once a payslip is LOCKED and `pdfObjectKey` exists.
 * - Renders Khmer-ready PDFs via `TypstPayslipService` and persists to `R2StorageService`.
 * - Builds spec-compliant, zero-dependency `.zip` archives for bulk payslip PDF downloads.
 */
@Injectable()
export class PayslipPdfDeliveryService {
  private readonly logger = new Logger(PayslipPdfDeliveryService.name);

  constructor(
    @Optional() private readonly typstService?: TypstPayslipService,
    @Optional() private readonly storageService?: R2StorageService,
    @Optional() @Inject(PAYSLIP_QUEUE_DISPATCHER) private readonly queueDispatcher?: PayslipQueueDispatcher,
  ) {}

  buildRenderJob(
    tenantId: string,
    cycleId: string,
    employeeId: string,
    payslipSeq: number,
  ): PayslipRenderJob {
    const safeTenantId = assertSafePathSegment(tenantId, 'tenantId');
    const safeCycleId = assertSafePathSegment(cycleId, 'cycleId');
    const safeEmployeeId = assertSafePathSegment(employeeId, 'employeeId');
    if (!Number.isSafeInteger(payslipSeq) || payslipSeq <= 0) {
      throw new BadRequestException('payslipSeq must be a positive integer');
    }

    return {
      queue: 'payroll-pdf-generate',
      concurrencyLimit: 4,
      tenantId: safeTenantId,
      cycleId: safeCycleId,
      employeeId: safeEmployeeId,
      payslipSeq,
      objectKey: `tenants/${safeTenantId}/payroll/${safeCycleId}/payslip-${payslipSeq}.pdf`,
      renderer: 'TYPST',
      fonts: ['Battambang', 'Noto Sans Khmer'],
      status: 'QUEUED',
    };
  }

  enqueueBatch(
    tenantId: string,
    cycleId: string,
    items: Array<{ employeeId: string; payslipSeq: number }>,
  ): { queue: 'payroll-pdf-generate'; concurrency: 4; jobs: PayslipRenderJob[] } {
    const jobs = items.map((item) =>
      this.buildRenderJob(tenantId, cycleId, item.employeeId, item.payslipSeq),
    );
    return {
      queue: 'payroll-pdf-generate',
      concurrency: 4,
      jobs,
    };
  }

  async enqueueBatchSafe(
    tenantId: string,
    cycleId: string,
    items: Array<{ employeeId: string; payslipSeq: number }>,
  ): Promise<{ queue: 'payroll-pdf-generate'; concurrency: 4; jobs: PayslipRenderJob[]; dispatched: boolean }> {
    const batch = this.enqueueBatch(tenantId, cycleId, items);
    if (!this.queueDispatcher || batch.jobs.length === 0) {
      return { ...batch, dispatched: false };
    }
    try {
      await this.queueDispatcher.addBulk(batch.jobs);
      return {
        queue: batch.queue,
        concurrency: batch.concurrency,
        jobs: batch.jobs.map((job) => ({ ...job, status: 'DISPATCHED' as const })),
        dispatched: true,
      };
    } catch (err) {
      this.logger.warn(
        `BullMQ payroll-pdf-generate dispatch skipped (Redis unreachable?): ${err instanceof Error ? err.message : String(err)}`,
      );
      return { ...batch, dispatched: false };
    }
  }

  /**
   * Attempts to fetch an already-rendered frozen PDF from R2 (or `.local-r2` fallback).
   * Enforces strict tenant prefix isolation (`tenants/<tenantId>/`) and rejects path traversal.
   * Returns `null` if storage is unconfigured, the key is unsafe, or the object does not exist yet.
   */
  async tryFetchStoredPayslipPdf(
    tenantId: string,
    objectKey: string,
  ): Promise<Buffer | null> {
    if (!this.storageService) {
      return null;
    }
    const safeTenant = typeof tenantId === 'string' ? tenantId.trim() : '';
    const safeKey = typeof objectKey === 'string' ? objectKey.trim() : '';
    if (
      !safeTenant ||
      !safeKey ||
      safeTenant.includes('/') ||
      safeTenant.includes('\\') ||
      safeTenant.includes('..') ||
      safeKey.includes('..') ||
      safeKey.includes('\\') ||
      !safeKey.startsWith(`tenants/${safeTenant}/`)
    ) {
      return null;
    }
    try {
      const buf = await this.storageService.getObject(safeKey, safeTenant);
      return buf && buf.byteLength > 0 ? buf : null;
    } catch {
      return null;
    }
  }

  async renderAndStorePayslipPdf(
    objectKey: string,
    input: PayslipRenderInput,
    tenantId?: string,
  ): Promise<PayslipRenderResult & { objectKey: string; stored: boolean }> {
    if (!this.typstService) {
      throw new Error('TypstPayslipService is not registered');
    }
    const rendered = await this.typstService.renderPayslip(input);
    let stored = false;
    if (this.storageService) {
      try {
        await this.storageService.putObject(
          objectKey,
          rendered.buffer,
          rendered.contentType,
          tenantId,
        );
        stored = true;
      } catch (err) {
        this.logger.warn(
          `R2 payslip upload skipped for ${objectKey}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    return {
      ...rendered,
      objectKey,
      stored,
    };
  }

  /**
   * Computes standard IEEE 802.3 CRC-32 (reflected polynomial 0xEDB88320).
   */
  public computeCrc32(buffer: Buffer): number {
    let crc = 0xffffffff;
    for (let i = 0; i < buffer.byteLength; i += 1) {
      crc = CRC32_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  /**
   * Sanitizes a ZIP archive entry filename against Zip Slip (`../`, `/`, `\`),
   * control bytes, reserved Windows/POSIX filename chars, and overly long UTF-8 names.
   */
  public sanitizeZipEntryFilename(raw: string, fallback = 'payslip.pdf'): string {
    const input = typeof raw === 'string' ? raw : '';
    // Keep only flat basename semantics by replacing separators & stripping traversal sequences.
    const cleaned = stripControlChars(input)
      .replace(/[/\\]+/g, '_')
      .replace(/[<>:"|?*]/g, '_')
      .replace(/\.{2,}/g, '.')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/^[._\s-]+|[._\s]+$/g, '');

    const rawBase = cleaned.toLowerCase().endsWith('.pdf')
      ? cleaned.slice(0, -4).replace(/[._\s]+$/g, '')
      : cleaned;

    const safeBase = truncateToUtf8Bytes(
      rawBase || fallback.replace(/\.pdf$/i, '') || 'payslip',
      MAX_ZIP_FILENAME_UTF8_BYTES - 4,
    ).replace(/[._\s]+$/g, '');

    return `${safeBase || 'payslip'}.pdf`;
  }

  /**
   * Zero-dependency, PKWARE APPNOTE.TXT spec-compliant ZIP archive builder for bulk payslip PDFs:
   * - Local File Headers (`PK\x03\x04`), Central Directory (`PK\x01\x02`), and EOCD (`PK\x05\x06`)
   * - UTF-8 general-purpose bit flag `0x0800` for Khmer/Unicode filenames
   * - IEEE 802.3 CRC-32 integrity checksum on every uncompressed entry
   * - Auto DEFLATE (method 8) with automatic STORE (method 0) fallback when DEFLATE does not shrink
   * - Strict Zip Slip filename sanitization + case-insensitive filename deduplication
   * - Bounded entry count (<= 500) and total archive byte cap (default 50 MB)
   */
  public buildBulkPayslipZipBuffer(
    entries: ReadonlyArray<BulkPayslipZipEntry>,
    opts?: BulkPayslipZipOptions,
  ): Buffer {
    if (!Array.isArray(entries) || entries.length === 0) {
      throw new BadRequestException({
        type: 'https://docs.nexhr.io/problems/empty-zip-archive',
        title: 'Empty Payslip Archive',
        message: 'At least one payslip PDF entry is required to build a ZIP archive.',
        detail: 'At least one payslip PDF entry is required to build a ZIP archive.',
        code: 'PAYROLL_BULK_ZIP_EMPTY',
      });
    }

    if (entries.length > MAX_BULK_ZIP_ENTRIES) {
      throw new BadRequestException({
        type: 'https://docs.nexhr.io/problems/zip-entry-limit-exceeded',
        title: 'Payslip Archive Entry Limit Exceeded',
        message: `Bulk payslip ZIP archive supports at most ${MAX_BULK_ZIP_ENTRIES} entries per request.`,
        detail: `Bulk payslip ZIP archive supports at most ${MAX_BULK_ZIP_ENTRIES} entries per request.`,
        code: 'PAYROLL_BULK_ZIP_TOO_MANY_ENTRIES',
      });
    }

    const maxTotalBytes = opts?.maxTotalBytes ?? DEFAULT_MAX_BULK_ZIP_BYTES;
    if (
      !Number.isSafeInteger(maxTotalBytes) ||
      maxTotalBytes <= 0 ||
      maxTotalBytes > DEFAULT_MAX_BULK_ZIP_BYTES
    ) {
      throw new BadRequestException(
        `maxTotalBytes must be a positive integer up to ${DEFAULT_MAX_BULK_ZIP_BYTES} bytes.`,
      );
    }

    const compressionMode = opts?.compression ?? 'DEFLATE';
    const { dosTime, dosDate } = encodeDosDateTime(opts?.modifiedAt ?? new Date());

    const seenLowerNames = new Set<string>();
    const localParts: Buffer[] = [];
    const centralParts: Buffer[] = [];
    let currentOffset = 0;
    let cumulativeRawBytes = 0;

    for (let idx = 0; idx < entries.length; idx += 1) {
      const entry = entries[idx];
      if (!entry || !Buffer.isBuffer(entry.pdfBuffer) || entry.pdfBuffer.byteLength === 0) {
        throw new BadRequestException({
          type: 'https://docs.nexhr.io/problems/invalid-zip-entry',
          title: 'Invalid Payslip PDF Entry',
          message: `ZIP archive entry at index ${idx} must contain a non-empty PDF Buffer.`,
          detail: `ZIP archive entry at index ${idx} must contain a non-empty PDF Buffer.`,
          code: 'PAYROLL_BULK_ZIP_INVALID_ENTRY',
        });
      }

      const rawBuffer = entry.pdfBuffer;
      cumulativeRawBytes += rawBuffer.byteLength;
      if (cumulativeRawBytes > maxTotalBytes) {
        throw new BadRequestException({
          type: 'https://docs.nexhr.io/problems/zip-size-limit-exceeded',
          title: 'Payslip Archive Size Limit Exceeded',
          message: `Bulk payslip archive exceeds maximum allowed size of ${maxTotalBytes} bytes.`,
          detail: `Bulk payslip archive exceeds maximum allowed size of ${maxTotalBytes} bytes.`,
          code: 'PAYROLL_BULK_ZIP_TOO_LARGE',
        });
      }

      // Sanitize filename and deduplicate case-insensitively for Windows/macOS compatibility.
      const baseSafeName = this.sanitizeZipEntryFilename(
        entry.filename,
        `payslip-${idx + 1}.pdf`,
      );
      let uniqueName = baseSafeName;
      if (seenLowerNames.has(uniqueName.toLowerCase())) {
        const stem = baseSafeName.slice(0, -4);
        let suffix = 2;
        while (seenLowerNames.has(uniqueName.toLowerCase())) {
          const suffixTag = `-${suffix}`;
          const trimmedStem = truncateToUtf8Bytes(
            stem,
            MAX_ZIP_FILENAME_UTF8_BYTES - 4 - Buffer.byteLength(suffixTag, 'utf8'),
          );
          uniqueName = `${trimmedStem}${suffixTag}.pdf`;
          suffix += 1;
        }
      }
      seenLowerNames.add(uniqueName.toLowerCase());

      const nameBuf = Buffer.from(uniqueName, 'utf8');
      const crc32 = this.computeCrc32(rawBuffer);

      let method = ZIP_METHOD_STORE;
      let payloadBuf = rawBuffer;
      if (compressionMode === 'DEFLATE') {
        const deflated = deflateRawSync(rawBuffer, { level: 6 });
        if (deflated.byteLength < rawBuffer.byteLength) {
          method = ZIP_METHOD_DEFLATE;
          payloadBuf = deflated;
        }
      }

      // Local File Header (30 bytes + filename)
      const localHeader = Buffer.alloc(30 + nameBuf.byteLength);
      localHeader.writeUInt32LE(0x04034b50, 0); // Local file header signature
      localHeader.writeUInt16LE(20, 4); // Version needed to extract (2.0)
      localHeader.writeUInt16LE(ZIP_UTF8_FLAG, 6); // UTF-8 filename flag
      localHeader.writeUInt16LE(method, 8); // Compression method
      localHeader.writeUInt16LE(dosTime, 10); // Mod time
      localHeader.writeUInt16LE(dosDate, 12); // Mod date
      localHeader.writeUInt32LE(crc32, 14); // CRC-32
      localHeader.writeUInt32LE(payloadBuf.byteLength, 18); // Compressed size
      localHeader.writeUInt32LE(rawBuffer.byteLength, 22); // Uncompressed size
      localHeader.writeUInt16LE(nameBuf.byteLength, 26); // Filename length
      localHeader.writeUInt16LE(0, 28); // Extra field length
      nameBuf.copy(localHeader, 30);

      // Central Directory File Header (46 bytes + filename)
      const centralHeader = Buffer.alloc(46 + nameBuf.byteLength);
      centralHeader.writeUInt32LE(0x02014b50, 0); // Central directory signature
      centralHeader.writeUInt16LE(0x0314, 4); // Version made by (Unix, 2.0)
      centralHeader.writeUInt16LE(20, 6); // Version needed to extract (2.0)
      centralHeader.writeUInt16LE(ZIP_UTF8_FLAG, 8); // UTF-8 filename flag
      centralHeader.writeUInt16LE(method, 10); // Compression method
      centralHeader.writeUInt16LE(dosTime, 12); // Mod time
      centralHeader.writeUInt16LE(dosDate, 14); // Mod date
      centralHeader.writeUInt32LE(crc32, 16); // CRC-32
      centralHeader.writeUInt32LE(payloadBuf.byteLength, 20); // Compressed size
      centralHeader.writeUInt32LE(rawBuffer.byteLength, 24); // Uncompressed size
      centralHeader.writeUInt16LE(nameBuf.byteLength, 28); // Filename length
      centralHeader.writeUInt16LE(0, 30); // Extra field length
      centralHeader.writeUInt16LE(0, 32); // File comment length
      centralHeader.writeUInt16LE(0, 34); // Disk number start
      centralHeader.writeUInt16LE(0, 36); // Internal file attributes
      centralHeader.writeUInt32LE((0o100644 << 16) >>> 0, 38); // External file attributes (-rw-r--r--)
      centralHeader.writeUInt32LE(currentOffset, 42); // Relative offset of local header
      nameBuf.copy(centralHeader, 46);

      localParts.push(localHeader, payloadBuf);
      centralParts.push(centralHeader);
      currentOffset += localHeader.byteLength + payloadBuf.byteLength;
    }

    const centralDirOffset = currentOffset;
    const centralDirSize = centralParts.reduce((sum, part) => sum + part.byteLength, 0);

    // End of Central Directory Record (22 bytes)
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0); // EOCD signature
    eocd.writeUInt16LE(0, 4); // Disk number
    eocd.writeUInt16LE(0, 6); // Disk with start of central directory
    eocd.writeUInt16LE(entries.length, 8); // Entries on this disk
    eocd.writeUInt16LE(entries.length, 10); // Total entries
    eocd.writeUInt32LE(centralDirSize, 12); // Size of central directory
    eocd.writeUInt32LE(centralDirOffset, 16); // Offset of central directory
    eocd.writeUInt16LE(0, 20); // Comment length

    const finalArchiveSize = centralDirOffset + centralDirSize + eocd.byteLength;
    if (finalArchiveSize > maxTotalBytes) {
      throw new BadRequestException({
        type: 'https://docs.nexhr.io/problems/zip-size-limit-exceeded',
        title: 'Payslip Archive Size Limit Exceeded',
        message: `Generated bulk payslip ZIP archive (${finalArchiveSize} bytes) exceeds maximum allowed size of ${maxTotalBytes} bytes.`,
        detail: `Generated bulk payslip ZIP archive (${finalArchiveSize} bytes) exceeds maximum allowed size of ${maxTotalBytes} bytes.`,
        code: 'PAYROLL_BULK_ZIP_TOO_LARGE',
      });
    }

    return Buffer.concat([...localParts, ...centralParts, eocd], finalArchiveSize);
  }
}
