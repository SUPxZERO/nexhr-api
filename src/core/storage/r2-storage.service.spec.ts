import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  R2StorageService,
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
    const payload = Buffer.from('NEXHR-PAYSLIP-BINARY-CONTENT', 'utf8');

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
    expect(ranged.data.toString('utf8')).toBe('NEXHR-PAYSLIP');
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
});
