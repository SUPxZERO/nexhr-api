import { createHash, createHmac } from 'node:crypto';
import { UnrecoverableError } from 'bullmq';
import { assertTenantKeyPrefix } from '../../core/storage/r2-storage.service';
import {
  assertCanonicalTenantId,
  assertJobPayloadObject,
} from '../worker-queues';
import type { ObjectStoragePort } from './payroll-pdf-generate.processor';

export interface MaintenanceWormJobData {
  tenantId: string;
  maxRows?: number;
  anchorDate?: string;
}

export interface WormAuditChainRow {
  auditId: string;
  tenantSeq: bigint | number | string;
  prevHash: string;
  rowHash: string;
}

export interface SignedWormCheckpointArtifact {
  schemaVersion: 1;
  tenantId: string;
  anchorDate: string;
  checkedAt: string;
  valid: boolean;
  checkedCount: number;
  brokenAtAuditId: string | null;
  lastRowHash: string | null;
  merkleRoot: string;
  overdueDeleteUserCount: number;
  prunedSnapshotCount: number;
  payloadSha256: string;
  signatureHmacSha256: string;
}

export interface MaintenanceWormPort {
  /**
   * Executes PostgreSQL `verify_worm_audit_chain(tenant_id)` when available.
   */
  verifyChainViaSql?(tenantId: string): Promise<{
    isValid: boolean;
    totalRows: number;
    brokenAtAuditId: string | null;
    reason?: string;
  }>;
  listAuditChainRows(
    tenantId: string,
    maxRows: number,
  ): Promise<WormAuditChainRow[]>;
  /**
   * Checks for overdue `deleteuser` commands pending longer than 4 hours (SLA).
   */
  findOverdueDeleteUserCommands?(
    tenantId: string,
    olderThan: Date,
  ): Promise<Array<{ commandId: string; deviceId: string; createdAt: Date }>>;
  /**
   * Prunes superseded/draft snapshots older than 90 days (never mutates PUBLISHED/FROZEN).
   */
  pruneOldSnapshots?(tenantId: string, olderThan: Date): Promise<number>;
  /**
   * R2 / object storage port used to anchor signed SHA-256 Merkle checkpoint JSON.
   */
  storage?: ObjectStoragePort;
  /**
   * Optional HMAC signing key override for WORM Merkle checkpoints.
   */
  signingSecret?: string;
  recordCheckpoint(input: {
    tenantId: string;
    valid: boolean;
    checkedCount: number;
    brokenAtAuditId: string | null;
    lastRowHash: string | null;
    merkleRoot: string;
    anchorObjectKey?: string;
    signatureHmacSha256: string;
    overdueDeleteUserCount?: number;
    prunedSnapshotCount?: number;
    checkedAt: Date;
  }): Promise<void>;
}

export interface MaintenanceWormResult {
  ok: true;
  queue: 'maintenance-worm';
  jobId: string | undefined;
  tenantId: string;
  valid: boolean;
  checkedCount: number;
  brokenAtAuditId: string | null;
  lastRowHash: string | null;
  merkleRoot: string;
  anchorObjectKey?: string;
  signatureHmacSha256: string;
  overdueDeleteUserCount?: number;
  prunedSnapshotCount?: number;
}

/**
 * Computes a binary SHA-256 Merkle root over ordered WORM row hashes.
 */
export function computeWormMerkleRoot(rowHashes: readonly string[]): string {
  if (rowHashes.length === 0) {
    return createHash('sha256').update('EMPTY_WORM_CHAIN', 'utf8').digest('hex');
  }

  let level = rowHashes.map((h) =>
    createHash('sha256').update(`leaf:${h}`, 'utf8').digest('hex'),
  );

  while (level.length > 1) {
    const nextLevel: string[] = [];
    for (let i = 0; i < level.length; i += 2) {
      const left = level[i];
      const right = i + 1 < level.length ? level[i + 1] : left;
      nextLevel.push(
        createHash('sha256')
          .update(`node:${left}:${right}`, 'utf8')
          .digest('hex'),
      );
    }
    level = nextLevel;
  }

  return level[0];
}

export function buildSignedWormCheckpoint(input: {
  tenantId: string;
  anchorDate: string;
  checkedAt: Date;
  valid: boolean;
  checkedCount: number;
  brokenAtAuditId: string | null;
  lastRowHash: string | null;
  merkleRoot: string;
  overdueDeleteUserCount: number;
  prunedSnapshotCount: number;
  signingSecret: string;
}): SignedWormCheckpointArtifact {
  const checkedAtIso = input.checkedAt.toISOString();
  const canonicalPayload = JSON.stringify({
    schemaVersion: 1,
    tenantId: input.tenantId,
    anchorDate: input.anchorDate,
    checkedAt: checkedAtIso,
    valid: input.valid,
    checkedCount: input.checkedCount,
    brokenAtAuditId: input.brokenAtAuditId,
    lastRowHash: input.lastRowHash,
    merkleRoot: input.merkleRoot,
    overdueDeleteUserCount: input.overdueDeleteUserCount,
    prunedSnapshotCount: input.prunedSnapshotCount,
  });

  const payloadSha256 = createHash('sha256')
    .update(canonicalPayload, 'utf8')
    .digest('hex');
  const signatureHmacSha256 = createHmac('sha256', input.signingSecret)
    .update(canonicalPayload, 'utf8')
    .digest('hex');

  return {
    schemaVersion: 1,
    tenantId: input.tenantId,
    anchorDate: input.anchorDate,
    checkedAt: checkedAtIso,
    valid: input.valid,
    checkedCount: input.checkedCount,
    brokenAtAuditId: input.brokenAtAuditId,
    lastRowHash: input.lastRowHash,
    merkleRoot: input.merkleRoot,
    overdueDeleteUserCount: input.overdueDeleteUserCount,
    prunedSnapshotCount: input.prunedSnapshotCount,
    payloadSha256,
    signatureHmacSha256,
  };
}

export function verifyWormHashChain(rows: WormAuditChainRow[]): {
  valid: boolean;
  checkedCount: number;
  brokenAtAuditId: string | null;
  lastRowHash: string | null;
} {
  if (rows.length === 0) {
    return {
      valid: true,
      checkedCount: 0,
      brokenAtAuditId: null,
      lastRowHash: null,
    };
  }

  if (!rows[0].rowHash) {
    return {
      valid: false,
      checkedCount: 1,
      brokenAtAuditId: rows[0].auditId,
      lastRowHash: null,
    };
  }

  for (let i = 1; i < rows.length; i += 1) {
    if (!rows[i].rowHash || rows[i].prevHash !== rows[i - 1].rowHash) {
      return {
        valid: false,
        checkedCount: i + 1,
        brokenAtAuditId: rows[i].auditId,
        lastRowHash: rows[i - 1].rowHash || null,
      };
    }
  }

  return {
    valid: true,
    checkedCount: rows.length,
    brokenAtAuditId: null,
    lastRowHash: rows[rows.length - 1].rowHash || null,
  };
}

function resolveWormSigningSecret(explicitSecret?: string): string {
  const secret = (
    explicitSecret ??
    process.env.WORM_ANCHOR_SIGNING_KEY ??
    process.env.PII_ENCRYPTION_KEY ??
    (process.env.NODE_ENV === 'production' ? '' : 'nexhr-dev-worm-anchor-secret')
  ).trim();
  if (!secret) {
    throw new Error(
      'WORM_ANCHOR_SIGNING_KEY (or PII_ENCRYPTION_KEY) is required to sign WORM Merkle checkpoints in production.',
    );
  }
  return secret;
}

function resolveAnchorDate(rawAnchorDate: unknown, fallbackDate: Date): string {
  if (rawAnchorDate === undefined) {
    return fallbackDate.toISOString().slice(0, 10);
  }
  if (typeof rawAnchorDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(rawAnchorDate)) {
    throw new UnrecoverableError(
      '[maintenance-worm] Invalid job payload: "anchorDate" must be a valid YYYY-MM-DD calendar date.',
    );
  }
  const [yStr, mStr, dStr] = rawAnchorDate.split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  const d = Number(dStr);
  const utc = new Date(Date.UTC(y, m - 1, d));
  if (
    utc.getUTCFullYear() !== y ||
    utc.getUTCMonth() + 1 !== m ||
    utc.getUTCDate() !== d
  ) {
    throw new UnrecoverableError(
      '[maintenance-worm] Invalid job payload: "anchorDate" is not a valid calendar date.',
    );
  }
  return rawAnchorDate;
}

export async function processMaintenanceWormJob(
  job: { id?: string; data: MaintenanceWormJobData },
  port: MaintenanceWormPort,
): Promise<MaintenanceWormResult> {
  const raw = assertJobPayloadObject(job?.data, 'maintenance-worm');
  const tenantId = assertCanonicalTenantId(raw.tenantId, 'maintenance-worm');
  const checkedAt = new Date();
  const anchorDate = resolveAnchorDate(raw.anchorDate, checkedAt);
  const rawMaxRows = typeof raw.maxRows === 'number' && Number.isFinite(raw.maxRows) ? raw.maxRows : 10000;
  const maxRows = Math.min(Math.max(1, Math.floor(rawMaxRows)), 100000);
  const rows = await port.listAuditChainRows(tenantId, maxRows);
  const merkleRoot = computeWormMerkleRoot(rows.map((r) => r.rowHash));
  const lastRowHash =
    rows.length > 0 ? rows[rows.length - 1].rowHash || null : null;

  let result: {
    valid: boolean;
    checkedCount: number;
    brokenAtAuditId: string | null;
    lastRowHash: string | null;
  };

  if (port.verifyChainViaSql) {
    const sqlRes = await port.verifyChainViaSql(tenantId);
    result = {
      valid: sqlRes.isValid,
      checkedCount: sqlRes.totalRows,
      brokenAtAuditId: sqlRes.brokenAtAuditId,
      lastRowHash,
    };
  } else {
    result = verifyWormHashChain(rows);
  }

  let overdueDeleteUserCount = 0;
  if (port.findOverdueDeleteUserCommands) {
    const fourHoursAgo = new Date(Date.now() - 4 * 60 * 60 * 1000);
    const overdue = await port.findOverdueDeleteUserCommands(
      tenantId,
      fourHoursAgo,
    );
    overdueDeleteUserCount = overdue.length;
  }

  let prunedSnapshotCount = 0;
  if (port.pruneOldSnapshots) {
    const ninetyDaysAgo = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);
    prunedSnapshotCount = await port.pruneOldSnapshots(tenantId, ninetyDaysAgo);
  }

  const signingSecret = resolveWormSigningSecret(port.signingSecret);

  const artifact = buildSignedWormCheckpoint({
    tenantId,
    anchorDate,
    checkedAt,
    valid: result.valid,
    checkedCount: result.checkedCount,
    brokenAtAuditId: result.brokenAtAuditId,
    lastRowHash: result.lastRowHash,
    merkleRoot,
    overdueDeleteUserCount,
    prunedSnapshotCount,
    signingSecret,
  });

  let anchorObjectKey: string | undefined;
  if (port.storage) {
    const rawTargetKey = `tenants/${tenantId}/worm-anchors/${anchorDate}.json`;
    let targetKey: string;
    try {
      targetKey = assertTenantKeyPrefix(tenantId, rawTargetKey);
    } catch (err) {
      throw new UnrecoverableError(
        err instanceof Error ? err.message : String(err),
      );
    }
    const stored = await port.storage.putObject({
      key: targetKey,
      body: Buffer.from(JSON.stringify(artifact, null, 2), 'utf8'),
      contentType: 'application/json',
      tenantId,
    });
    anchorObjectKey = stored.objectKey;
  }

  await port.recordCheckpoint({
    tenantId,
    valid: result.valid,
    checkedCount: result.checkedCount,
    brokenAtAuditId: result.brokenAtAuditId,
    lastRowHash: result.lastRowHash,
    merkleRoot,
    anchorObjectKey,
    signatureHmacSha256: artifact.signatureHmacSha256,
    overdueDeleteUserCount,
    prunedSnapshotCount,
    checkedAt,
  });

  return {
    ok: true,
    queue: 'maintenance-worm',
    jobId: job.id,
    tenantId,
    ...result,
    merkleRoot,
    ...(anchorObjectKey ? { anchorObjectKey } : {}),
    signatureHmacSha256: artifact.signatureHmacSha256,
    overdueDeleteUserCount,
    prunedSnapshotCount,
  };
}
