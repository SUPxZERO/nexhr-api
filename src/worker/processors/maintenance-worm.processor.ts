export interface MaintenanceWormJobData {
  tenantId: string;
  maxRows?: number;
}

export interface WormAuditChainRow {
  auditId: string;
  tenantSeq: bigint | number | string;
  prevHash: string;
  rowHash: string;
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
  listAuditChainRows(tenantId: string, maxRows: number): Promise<WormAuditChainRow[]>;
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
  recordCheckpoint(input: {
    tenantId: string;
    valid: boolean;
    checkedCount: number;
    brokenAtAuditId: string | null;
    lastRowHash: string | null;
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
  overdueDeleteUserCount?: number;
  prunedSnapshotCount?: number;
}

export function verifyWormHashChain(rows: WormAuditChainRow[]): {
  valid: boolean;
  checkedCount: number;
  brokenAtAuditId: string | null;
  lastRowHash: string | null;
} {
  if (rows.length === 0) {
    return { valid: true, checkedCount: 0, brokenAtAuditId: null, lastRowHash: null };
  }

  for (let i = 1; i < rows.length; i += 1) {
    if (rows[i].prevHash !== rows[i - 1].rowHash) {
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

export async function processMaintenanceWormJob(
  job: { id?: string; data: MaintenanceWormJobData },
  port: MaintenanceWormPort,
): Promise<MaintenanceWormResult> {
  const { tenantId } = job.data;
  const maxRows = Math.min(Math.max(1, job.data.maxRows ?? 10000), 100000);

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
      lastRowHash: null,
    };
  } else {
    const rows = await port.listAuditChainRows(tenantId, maxRows);
    result = verifyWormHashChain(rows);
  }

  let overdueDeleteUserCount = 0;
  if (port.findOverdueDeleteUserCommands) {
    const fourHoursAgo = new Date(Date.now() - 4 * 60 * 60 * 1000);
    const overdue = await port.findOverdueDeleteUserCommands(tenantId, fourHoursAgo);
    overdueDeleteUserCount = overdue.length;
  }

  let prunedSnapshotCount = 0;
  if (port.pruneOldSnapshots) {
    const ninetyDaysAgo = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);
    prunedSnapshotCount = await port.pruneOldSnapshots(tenantId, ninetyDaysAgo);
  }

  await port.recordCheckpoint({
    tenantId,
    valid: result.valid,
    checkedCount: result.checkedCount,
    brokenAtAuditId: result.brokenAtAuditId,
    lastRowHash: result.lastRowHash,
    overdueDeleteUserCount,
    prunedSnapshotCount,
    checkedAt: new Date(),
  });

  return {
    ok: true,
    queue: 'maintenance-worm',
    jobId: job.id,
    tenantId,
    ...result,
    overdueDeleteUserCount,
    prunedSnapshotCount,
  };
}
