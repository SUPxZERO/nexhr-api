import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { R2StorageService } from './r2-storage.service';

describe('R2StorageService (local fallback)', () => {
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

    const putResult = await service.putObject(key, payload, 'application/pdf');
    expect(putResult.storage).toBe('local-fallback');
    expect(putResult.size).toBe(payload.byteLength);

    const fetched = await service.getObject(key);
    expect(fetched.equals(payload)).toBe(true);

    const ranged = await service.getObjectRange(key, 'bytes=0-12');
    expect(ranged.data.toString('utf8')).toBe('NEXHR-PAYSLIP');
    expect(ranged.totalLength).toBe(payload.byteLength);
    expect(ranged.contentRange).toBe(`bytes 0-12/${payload.byteLength}`);

    const url = await service.getPresignedDownloadUrl(key, 120);
    expect(url).toContain('local-r2://');
    expect(url).toContain('expires=');

    await service.deleteObject(key);
    await expect(service.getObject(key)).rejects.toThrow();
  });

  it('rejects path traversal keys', async () => {
    const buf = Buffer.from('nope', 'utf8');
    await expect(service.putObject('../escape.txt', buf, 'text/plain')).rejects.toThrow();
    await expect(service.putObject('tenants/../../etc/passwd', buf, 'text/plain')).rejects.toThrow();
    await expect(service.putObject('/absolute/path.pdf', buf, 'application/pdf')).rejects.toThrow();
    await expect(service.getObject('a\\..\\b.pdf')).rejects.toThrow();
    await expect(service.deleteObject('bad\0key.pdf')).rejects.toThrow();
  });
});
