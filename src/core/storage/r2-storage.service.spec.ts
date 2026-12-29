import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  R2StorageService,
  assertMagicBytesMatchContentType,
  assertTenantKeyPrefix,
} from './r2-storage.service';

vi.mock('@aws-sdk/s3-request-presigner', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@aws-sdk/s3-request-presigner')>();
  return {
    ...actual,
    getSignedUrl: vi.fn(
      async (
        _client: unknown,
        command: GetObjectCommand,
        opts: { expiresIn: number },
      ) => {
        const disposition = encodeURIComponent(
          command.input.ResponseContentDisposition ?? '',
        );
        return `https://r2.example/${command.input.Bucket}/${command.input.Key}?X-Amz-Expires=${opts.expiresIn}&response-content-disposition=${disposition}`;
      },
    ),
  };
});

describe('R2StorageService (local fallback & tenant isolation)', () => {
  let tempDir: string;
  let originalEndpoint: string | undefined;
  let originalAccessKey: string | undefined;
  let originalSecretKey: string | undefined;
  let originalLocalDir: string | undefined;
  let service: R2StorageService;

  beforeEach(() => {
    tempDir = mkdtempSync(path.join(tmpdir(), 'nexhr-r2-test-'));
    originalEndpoint = process.env.R2_ENDPOINT;
    originalAccessKey = process.env.R2_ACCESS_KEY_ID;
    originalSecretKey = process.env.R2_SECRET_ACCESS_KEY;
    originalLocalDir = process.env.LOCAL_R2_DIR;

    delete process.env.R2_ENDPOINT;
    delete process.env.R2_ACCESS_KEY_ID;
    delete process.env.R2_SECRET_ACCESS_KEY;
    process.env.LOCAL_R2_DIR = tempDir;

    service = new R2StorageService();
  });

  afterEach(() => {
    service.onModuleDestroy();
    if (originalEndpoint === undefined) delete process.env.R2_ENDPOINT;
    else process.env.R2_ENDPOINT = originalEndpoint;
    if (originalAccessKey === undefined) delete process.env.R2_ACCESS_KEY_ID;
    else process.env.R2_ACCESS_KEY_ID = originalAccessKey;
    if (originalSecretKey === undefined) delete process.env.R2_SECRET_ACCESS_KEY;
    else process.env.R2_SECRET_ACCESS_KEY = originalSecretKey;
    if (originalLocalDir === undefined) delete process.env.LOCAL_R2_DIR;
    else process.env.LOCAL_R2_DIR = originalLocalDir;

    rmSync(tempDir, { recursive: true, force: true });
  });

  it('stores, reads, ranges, presigns, and deletes objects in local fallback', async () => {
    expect(service.isLocalFallback()).toBe(true);

    const key = 'tenants/t1/payroll/2026-12/payslip-1.pdf';
    const payload = Buffer.from(
      '%PDF-1.4\nNEXHR-PAYSLIP-BINARY-CONTENT\n%%EOF',
      'utf8',
    );

    const putResult = await service.putObject(
      key,
      payload,
      'application/pdf',
      't1',
    );
    expect(putResult.storage).toBe('local-fallback');
    expect(putResult.size).toBe(payload.byteLength);

    const fetched = await service.getObject(key, 't1');
    expect(fetched.equals(payload)).toBe(true);

    const ranged = await service.getObjectRange(key, 'bytes=0-12', 't1');
    expect(ranged.data.toString('utf8')).toBe('%PDF-1.4\nNEXH');
    expect(ranged.totalLength).toBe(payload.byteLength);
    expect(ranged.contentRange).toBe(`bytes 0-12/${payload.byteLength}`);

    const url = await service.getPresignedDownloadUrl(key, 120, {
      tenantId: 't1',
    });
    expect(url).toContain('local-r2://');
    expect(url).toContain('expires=');
    expect(url).toContain('response-content-disposition=attachment');

    await service.deleteObject(key, 't1');
    await expect(service.getObject(key)).rejects.toThrow();
  });

  it('enforces assertTenantKeyPrefix(tenantId, key) against cross-tenant and unprefixed keys', () => {
    expect(
      assertTenantKeyPrefix('tenant-a', 'tenants/tenant-a/cvs/resume.pdf'),
    ).toBe('tenants/tenant-a/cvs/resume.pdf');
    expect(
      service.assertTenantKeyPrefix(
        'tenant-a',
        'tenants\\tenant-a\\cvs\\resume.pdf',
      ),
    ).toBe('tenants/tenant-a/cvs/resume.pdf');

    expect(() =>
      assertTenantKeyPrefix('tenant-a', 'tenants/tenant-b/cvs/resume.pdf'),
    ).toThrow(/Cross-tenant storage key violation/);
    expect(() =>
      assertTenantKeyPrefix('tenant-a', 'tenants/tenant-a-spoof/cvs/resume.pdf'),
    ).toThrow(/Cross-tenant storage key violation/);
    expect(() =>
      assertTenantKeyPrefix('tenant-a', 'cvs/resume.pdf'),
    ).toThrow(/Cross-tenant storage key violation/);
    expect(() =>
      assertTenantKeyPrefix('tenant-a', 'tenants/tenant-a/'),
    ).toThrow();
    expect(() =>
      assertTenantKeyPrefix('../evil', 'tenants/../evil/a.pdf'),
    ).toThrow();
  });

  it('sets ResponseContentDisposition: attachment on S3/R2 presigned download URLs', async () => {
    const fakeClient = { destroy: vi.fn() } as unknown as S3Client;
    const r2 = new R2StorageService({
      client: fakeClient,
      bucket: 'nexhr-documents',
    });

    try {
      const signed = await r2.getPresignedDownloadUrl(
        'tenants/t1/payslips/2026-11.pdf',
        300,
        { tenantId: 't1' },
      );
      expect(signed).toContain('response-content-disposition=attachment');

      await expect(
        r2.getPresignedDownloadUrl('tenants/t2/payslips/2026-11.pdf', 300, {
          tenantId: 't1',
        }),
      ).rejects.toThrow(/Cross-tenant storage key violation/);
    } finally {
      r2.onModuleDestroy();
    }
  });

  it('rejects path traversal keys', async () => {
    const buf = Buffer.from('nope', 'utf8');
    await expect(
      service.putObject('../escape.txt', buf, 'text/plain'),
    ).rejects.toThrow();
    await expect(
      service.putObject('tenants/../../etc/passwd', buf, 'text/plain'),
    ).rejects.toThrow();
    await expect(
      service.putObject('/absolute/path.pdf', buf, 'application/pdf'),
    ).rejects.toThrow();
    await expect(service.getObject('a\\..\\b.pdf')).rejects.toThrow();
    await expect(service.deleteObject('bad\0key.pdf')).rejects.toThrow();
    await expect(
      service.putObject('tenants/t1/%2e%2e/secret.pdf', buf, 'application/pdf'),
    ).rejects.toThrow();
    await expect(
      service.putObject('tenants/t1/bad\r\nkey.pdf', buf, 'application/pdf'),
    ).rejects.toThrow();
  });

  it('enforces MIME header validation, max size bounds, and safe TTL on NaN', async () => {
    await expect(
      service.putObject(
        'tenants/t1/ok.pdf',
        Buffer.from('ok'),
        'application/pdf\r\nX-Injected: 1',
        't1',
      ),
    ).rejects.toThrow(/Invalid content type/);

    const smallStorage = new R2StorageService({ maxObjectBytes: 4 });
    try {
      await expect(
        smallStorage.putObject(
          'tenants/t1/too-big.bin',
          Buffer.from('12345'),
          'application/octet-stream',
          't1',
        ),
      ).rejects.toThrow(/exceeds maximum allowed size/);
    } finally {
      smallStorage.onModuleDestroy();
    }

    const url = await service.getPresignedDownloadUrl(
      'tenants/t1/payslip.pdf',
      Number.NaN,
      { tenantId: 't1', filename: 'a/b\\c\r\n.pdf' },
    );
    expect(url).not.toContain('expires=NaN');
    expect(url).toContain('response-content-disposition=attachment');
  });

  it('rejects MIME spoofing via magic bytes, active XSS MIME types, double-encoded traversal, and invalid R2_MAX_OBJECT_BYTES', async () => {
    // HTML disguised as PDF -> rejected
    await expect(
      service.putObject(
        'tenants/t1/fake.pdf',
        Buffer.from('<html><script>alert(1)</script></html>', 'utf8'),
        'application/pdf',
        't1',
      ),
    ).rejects.toThrow(/Magic bytes mismatch/);

    // ELF executable disguised as PNG or CSV -> rejected
    const elfBuf = Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01, 0x00]);
    await expect(
      service.putObject('tenants/t1/fake.png', elfBuf, 'image/png', 't1'),
    ).rejects.toThrow(/Magic bytes mismatch/);
    await expect(
      service.putObject('tenants/t1/fake.csv', elfBuf, 'text/csv', 't1'),
    ).rejects.toThrow(/Magic bytes mismatch/);

    // Non-ZIP disguised as DOCX -> rejected
    await expect(
      service.putObject(
        'tenants/t1/fake.docx',
        Buffer.from('not-a-zip', 'utf8'),
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        't1',
      ),
    ).rejects.toThrow(/Magic bytes mismatch/);

    // Forbidden active web content types -> rejected
    await expect(
      service.putObject(
        'tenants/t1/xss.svg',
        Buffer.from('<svg onload="alert(1)"/>', 'utf8'),
        'image/svg+xml',
        't1',
      ),
    ).rejects.toThrow(/Forbidden active content type/);
    await expect(
      service.putObject(
        'tenants/t1/xss.html',
        Buffer.from('<h1>x</h1>', 'utf8'),
        'text/html',
        't1',
      ),
    ).rejects.toThrow(/Forbidden active content type/);

    // Valid signatures pass
    const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
    const jpegSig = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    const webpSig = Buffer.from('RIFF\x00\x00\x00\x00WEBP', 'binary');
    const zipSig = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]);
    expect(() => assertMagicBytesMatchContentType(pngSig, 'image/png')).not.toThrow();
    expect(() => assertMagicBytesMatchContentType(jpegSig, 'image/jpeg')).not.toThrow();
    expect(() => assertMagicBytesMatchContentType(webpSig, 'image/webp')).not.toThrow();
    expect(() =>
      assertMagicBytesMatchContentType(
        zipSig,
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      ),
    ).not.toThrow();
    expect(() =>
      assertMagicBytesMatchContentType(Buffer.from('{"ok":true}'), 'application/json'),
    ).not.toThrow();

    // Double-encoded & percent-encoded path separator traversal -> rejected
    await expect(
      service.putObject(
        'tenants/t1/%252e%252e/secret.pdf',
        Buffer.from('%PDF-1.4\n'),
        'application/pdf',
        't1',
      ),
    ).rejects.toThrow(/Invalid object key segment/);
    await expect(
      service.putObject(
        'tenants/t1/sub%2f..%2fsecret.pdf',
        Buffer.from('%PDF-1.4\n'),
        'application/pdf',
        't1',
      ),
    ).rejects.toThrow(/Invalid object key segment/);

    // Invalid Range header rejected even in S3/R2 client mode
    const fakeClient = { send: vi.fn(), destroy: vi.fn() } as unknown as S3Client;
    const r2 = new R2StorageService({ client: fakeClient, bucket: 'nexhr-documents' });
    try {
      await expect(
        r2.getObjectRange('tenants/t1/doc.pdf', 'bytes=0-10, 20-30', 't1'),
      ).rejects.toThrow(/Invalid Range header/);
    } finally {
      r2.onModuleDestroy();
    }

    // Strict R2_MAX_OBJECT_BYTES env validation
    const prevMax = process.env.R2_MAX_OBJECT_BYTES;
    try {
      process.env.R2_MAX_OBJECT_BYTES = '10mb';
      expect(() => new R2StorageService()).toThrow(/Invalid R2_MAX_OBJECT_BYTES/);
      process.env.R2_MAX_OBJECT_BYTES = '512';
      expect(() => new R2StorageService()).toThrow(/Invalid R2_MAX_OBJECT_BYTES/);
    } finally {
      if (prevMax === undefined) delete process.env.R2_MAX_OBJECT_BYTES;
      else process.env.R2_MAX_OBJECT_BYTES = prevMax;
    }
  });
});
