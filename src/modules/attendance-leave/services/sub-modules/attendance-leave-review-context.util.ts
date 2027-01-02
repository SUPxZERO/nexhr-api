import Decimal from 'decimal.js';
import type {
  ApprovalReviewContext,
  ApprovalReviewMetric,
} from '../../../../core/approvals';
import type {
  AttendanceExceptionReviewSnapshotRecord,
  LeaveReviewSnapshotRecord,
} from '../../data-access/interfaces/attendance.repository.interface';

const HIGH_SEVERITY_EXCEPTIONS = new Set([
  'MOCK_LOCATION_FLAG',
  'IMPOSSIBLE_TRAVEL',
  'OUTSIDE_GEOFENCE',
  'MISSING_GPS',
  'INVALID_GPS_COORDINATES',
]);

export function formatUtcYmd(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function formatLeaveReviewContext(
  snap: LeaveReviewSnapshotRecord,
): ApprovalReviewContext {
  const empName = snap.employeeNameEn || snap.employeeCode || snap.employeeId;
  const empNameKh = snap.employeeNameKh || empName;
  const leaveLabelEn = snap.leaveTypeNameEn
    ? `${snap.leaveTypeNameEn} (${snap.leaveTypeCode})`
    : snap.leaveTypeCode;
  const leaveLabelKh = snap.leaveTypeNameKh || leaveLabelEn;
  const rangeLabel = `${formatUtcYmd(snap.startDate)} → ${formatUtcYmd(snap.endDate)}`;
  const orgLabel = [snap.branchName, snap.departmentName]
    .filter(Boolean)
    .join(' · ');

  const metrics: ApprovalReviewMetric[] = [
    {
      labelEn: 'Leave Type',
      labelKh: 'ប្រភេទច្បាប់',
      value: leaveLabelEn,
      tone: 'info',
    },
    {
      labelEn: 'Dates & Working Days',
      labelKh: 'កាលបរិច្ឆេទ និងចំនួនថ្ងៃ',
      value: `${rangeLabel} (${snap.totalDays}d)`,
      tone: 'neutral',
    },
    {
      labelEn: 'Branch / Department',
      labelKh: 'សាខា / ផ្នែក',
      value: orgLabel || 'Unassigned',
      tone: 'neutral',
    },
  ];

  const warnings: string[] = [];

  if (
    snap.balanceRemainingBefore !== null &&
    snap.balanceRemainingAfter !== null
  ) {
    const afterDec = new Decimal(snap.balanceRemainingAfter);
    metrics.push({
      labelEn: 'Remaining Balance (Before → After)',
      labelKh: 'សមតុល្យច្បាប់ (មុន → ក្រោយ)',
      value: `${snap.balanceRemainingBefore}d → ${snap.balanceRemainingAfter}d`,
      tone: afterDec.lt(0)
        ? 'danger'
        : afterDec.lte(2)
          ? 'warning'
          : 'success',
    });
    if (afterDec.lt(0)) {
      warnings.push(
        `Insufficient leave balance: remaining drops to ${snap.balanceRemainingAfter}d after deduction.`,
      );
    }
  }

  metrics.push({
    labelEn: 'Team Overlap (Dept / Branch)',
    labelKh: 'បុគ្គលិកសុំច្បាប់ជាន់ថ្ងៃគ្នា',
    value: `Dept: ${snap.overlappingDeptLeaveCount} · Branch: ${snap.overlappingBranchLeaveCount}`,
    tone:
      snap.overlappingDeptLeaveCount > 0 ||
      snap.overlappingBranchLeaveCount > 0
        ? 'warning'
        : 'neutral',
  });

  if (snap.reason && snap.reason.trim().length > 0) {
    metrics.push({
      labelEn: 'Reason',
      labelKh: 'មូលហេតុ',
      value: snap.reason.trim(),
      tone: 'neutral',
    });
  }

  if (snap.sickMonthTier !== null) {
    metrics.push({
      labelEn: 'Sick Leave Statutory Tier',
      labelKh: 'កម្រិតច្បាប់ឈឺតាមច្បាប់ការងារ',
      value: `Tier ${snap.sickMonthTier}`,
      tone: 'info',
    });
  }

  if (snap.overlappingDeptLeaveCount > 0) {
    warnings.push(
      `${snap.overlappingDeptLeaveCount} teammate(s) in the same department have overlapping PENDING/APPROVED leave during ${rangeLabel}.`,
    );
  }

  if (
    snap.requesterUserId &&
    snap.subjectUserId &&
    snap.requesterUserId.toLowerCase() !== snap.subjectUserId.toLowerCase()
  ) {
    warnings.push(
      `Proxy submission: submitted by ${snap.requesterName ?? snap.requesterUserId} on behalf of ${empName}.`,
    );
  }

  if (snap.lockedCycleIds.length > 0) {
    warnings.push(
      `Post-payroll cutoff: attendance on ${snap.lockedWorkDates.join(', ')} is already locked by payroll cycle (${snap.lockedCycleIds.join(', ')}). Approval will NOT mutate locked summaries and will create a forward-only LATE_LEAVE_POST_CUTOFF PayrollAdjustment.`,
    );
  }

  return {
    titleEn: `Leave Request — ${leaveLabelEn} (${snap.totalDays}d)`,
    titleKh: `សំណើសុំច្បាប់ — ${leaveLabelKh} (${snap.totalDays} ថ្ងៃ)`,
    summaryEn: `${empName} requested ${snap.totalDays}d ${leaveLabelEn} (${rangeLabel})${snap.reason ? ` — "${snap.reason.trim()}"` : ''}.`,
    summaryKh: `${empNameKh} សុំច្បាប់ ${leaveLabelKh} ចំនួន ${snap.totalDays} ថ្ងៃ (${rangeLabel})។`,
    requesterName: snap.requesterName ?? empName,
    subjectName: empName,
    subjectEmployeeCode: snap.employeeCode,
    metrics,
    warnings,
    deepLinkPath: '/leave',
  };
}

export function formatExceptionReviewContext(
  snap: AttendanceExceptionReviewSnapshotRecord,
): ApprovalReviewContext {
  const empName =
    snap.employeeNameEn || snap.employeeCode || snap.employeeId || 'Unknown';
  const empNameKh = snap.employeeNameKh || empName;
  const dayStr = formatUtcYmd(snap.workDate);
  const severity = HIGH_SEVERITY_EXCEPTIONS.has(snap.exceptionType)
    ? 'HIGH'
    : 'MEDIUM';
  const details = snap.detailsJson ?? {};
  const orgLabel = [snap.branchName, snap.departmentName]
    .filter(Boolean)
    .join(' · ');

  const shiftText = snap.scheduledShift
    ? `${snap.scheduledShift.shiftName ?? 'Shift'} (${snap.scheduledShift.startTime ?? '--:--'}–${snap.scheduledShift.endTime ?? '--:--'} · ${snap.scheduledShift.attendanceMode})`
    : 'No scheduled shift snapshot';

  const punchText = snap.actualPunch
    ? `${snap.actualPunch.punchedAt.toISOString()} · ${snap.actualPunch.source} · risk ${snap.actualPunch.riskScore}`
    : 'No punch recorded';

  const distVal =
    typeof details.distanceMeters === 'number'
      ? `${Math.round(details.distanceMeters)}m`
      : null;
  const geoText = [
    distVal ? `Distance: ${distVal}` : null,
    snap.actualPunch
      ? `Geofence: ${snap.actualPunch.geofenceValid ? 'Valid' : 'Outside / Invalid'}`
      : null,
    Array.isArray(details.signals) && details.signals.length > 0
      ? `Signals: ${(details.signals as string[]).join(', ')}`
      : null,
  ]
    .filter(Boolean)
    .join(' · ');

  const metrics: ApprovalReviewMetric[] = [
    {
      labelEn: 'Work Date',
      labelKh: 'កាលបរិច្ឆេទការងារ',
      value: dayStr,
      tone: 'neutral',
    },
    {
      labelEn: 'Exception & Severity',
      labelKh: 'ប្រភេទករណីលើកលែង',
      value: `${snap.exceptionType} (${severity})`,
      tone: severity === 'HIGH' ? 'danger' : 'warning',
    },
    {
      labelEn: 'Scheduled Shift',
      labelKh: 'វេនការងារតាមកាលវិភាគ',
      value: shiftText,
      tone: 'neutral',
    },
    {
      labelEn: 'Actual Punch',
      labelKh: 'ម៉ោងស្កេនជាក់ស្តែង',
      value: punchText,
      tone:
        snap.actualPunch && snap.actualPunch.riskScore >= 40
          ? 'warning'
          : 'info',
    },
    {
      labelEn: 'Geofence / Anti-Spoofing',
      labelKh: 'ទីតាំង GPS / ការផ្ទៀងផ្ទាត់',
      value: geoText || 'N/A',
      tone: snap.actualPunch?.geofenceValid === false ? 'danger' : 'neutral',
    },
    {
      labelEn: 'Branch / Department',
      labelKh: 'សាខា / ផ្នែក',
      value: orgLabel || 'Unassigned',
      tone: 'neutral',
    },
  ];

  const warnings: string[] = [];
  if (snap.actualPunch && snap.actualPunch.riskScore >= 40) {
    warnings.push(
      `Elevated anti-spoofing risk score (${snap.actualPunch.riskScore}/100) — verify punch evidence before approving.`,
    );
  }
  if (snap.lockedByCycleId) {
    warnings.push(
      `Post-payroll cutoff: DailyAttendanceSummary for ${dayStr} is locked by payroll cycle ${snap.lockedByCycleId}. Approving will NOT mutate the locked summary and will create a forward-only LATE_ATTENDANCE_POST_CUTOFF PayrollAdjustment.`,
    );
  }

  return {
    titleEn: `Attendance Exception — ${snap.exceptionType} (${dayStr})`,
    titleKh: `ករណីលើកលែងវត្តមាន — ${snap.exceptionType} (${dayStr})`,
    summaryEn: `${empName} flagged for ${snap.exceptionType} on ${dayStr} (${severity} severity).`,
    summaryKh: `បុគ្គលិក ${empNameKh} មានករណីលើកលែង ${snap.exceptionType} នៅថ្ងៃ ${dayStr}។`,
    requesterName: empName,
    subjectName: empName,
    subjectEmployeeCode: snap.employeeCode,
    metrics,
    warnings,
    deepLinkPath: '/attendance?tab=split-ot',
  };
}
