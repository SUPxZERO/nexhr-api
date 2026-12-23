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
  listAuditChainRows(tenantId: string, maxRows: number): Promise<WormAuditChainRow[]>;
  recordCheckpoint(input: {
    tenantId: string;
    valid: boolean;
    checkedCount: number;
    brokenAtAuditId: string | null;
    lastRowHash: string | null;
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
  const rows = await port.listAuditChainRows(tenantId, maxRows);
  const result = verifyWormHashChain(rows);

  await port.recordCheckpoint({
    tenantId,
    valid: result.valid,
    checkedCount: result.checkedCount,
    brokenAtAuditId: result.brokenAtAuditId,
    lastRowHash: result.lastRowHash,
    checkedAt: new Date(),
  });

  return {
    ok: true,
    queue: 'maintenance-worm',
    jobId: job.id,
    tenantId,
    ...result,
  };
}
