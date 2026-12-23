import { createHash } from 'node:crypto';

export interface AttendanceIngestJobData {
  tenantId: string;
  rawLogId: string;
  deviceId: string;
  deviceSn: string;
  enrollId: number;
  deviceTime: string;
  verifyMode?: number | null;
  inoutFlag?: number | null;
  source?: 'DEVICE_WS' | 'ADMS' | 'TCP';
}

export interface AttendanceIngestPort {
  resolveEnrollment(
    tenantId: string,
    deviceId: string,
    enrollId: number,
  ): Promise<{ employeeId: string; branchId: string; enrollmentId: string } | null>;
  createIdempotentPunch(input: {
    tenantId: string;
    employeeId: string;
    branchId: string;
    deviceId: string;
    rawLogId: string;
    punchedAt: Date;
    source: 'DEVICE_WS' | 'ADMS' | 'TCP';
    idempotencyKey: string;
  }): Promise<{ punchId: string; duplicate: boolean }>;
  markRawLogStatus(
    tenantId: string,
    rawLogId: string,
    status: 'MAPPED' | 'UNMAPPED_ENROLL_ID' | 'DUPLICATE',
    mappedEmployeeId?: string | null,
    mappedEnrollmentId?: string | null,
  ): Promise<void>;
}

export interface AttendanceIngestResult {
  ok: true;
  queue: 'attendance-ingest';
  jobId: string | undefined;
  rawLogId: string;
  status: 'MAPPED' | 'UNMAPPED_ENROLL_ID' | 'DUPLICATE';
  punchId?: string;
  employeeId?: string;
}

export function buildAttendanceIdempotencyKey(
  tenantId: string,
  rawLogId: string,
): string {
  return createHash('sha256')
    .update(`${tenantId}:rawlog:${rawLogId}`)
    .digest('hex');
}

export async function processAttendanceIngestJob(
  job: { id?: string; data: AttendanceIngestJobData },
  port: AttendanceIngestPort,
): Promise<AttendanceIngestResult> {
  const { tenantId, rawLogId, deviceId, enrollId, deviceTime } = job.data;
  const source = job.data.source ?? 'DEVICE_WS';
  const enrollment = await port.resolveEnrollment(tenantId, deviceId, enrollId);

  if (!enrollment) {
    await port.markRawLogStatus(tenantId, rawLogId, 'UNMAPPED_ENROLL_ID', null, null);
    return {
      ok: true,
      queue: 'attendance-ingest',
      jobId: job.id,
      rawLogId,
      status: 'UNMAPPED_ENROLL_ID',
    };
  }

  const punchedAt = new Date(deviceTime);
  if (Number.isNaN(punchedAt.getTime())) {
    throw new Error(`Invalid deviceTime for rawLogId=${rawLogId}: "${deviceTime}"`);
  }

  const idempotencyKey = buildAttendanceIdempotencyKey(tenantId, rawLogId);
  const punch = await port.createIdempotentPunch({
    tenantId,
    employeeId: enrollment.employeeId,
    branchId: enrollment.branchId,
    deviceId,
    rawLogId,
    punchedAt,
    source,
    idempotencyKey,
  });

  const finalStatus = punch.duplicate ? 'DUPLICATE' : 'MAPPED';
  await port.markRawLogStatus(
    tenantId,
    rawLogId,
    finalStatus,
    enrollment.employeeId,
    enrollment.enrollmentId,
  );

  return {
    ok: true,
    queue: 'attendance-ingest',
    jobId: job.id,
    rawLogId,
    status: finalStatus,
    punchId: punch.punchId,
    employeeId: enrollment.employeeId,
  };
}
