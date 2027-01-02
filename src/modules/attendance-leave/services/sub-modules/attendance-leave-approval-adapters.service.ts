import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import {
  ApprovalRegistryService,
  type ApprovalEntityAdapter,
  type MutationExecutor,
} from '../../../../core/approvals';
import {
  ATTENDANCE_REPOSITORY,
  type IAttendanceRepository,
} from '../../data-access/interfaces/attendance.repository.interface';
import {
  formatExceptionReviewContext,
  formatLeaveReviewContext,
  formatUtcYmd,
} from './attendance-leave-review-context.util';
import { HolidayCalendarClashService } from './holiday-calendar-clash.service';

function mapRepoError(err: unknown): never {
  const msg = err instanceof Error ? err.message : String(err);
  if (msg.startsWith('LEAVE_NOT_FOUND:') || msg.startsWith('EXCEPTION_NOT_FOUND:')) {
    throw new NotFoundException(msg);
  }
  if (
    msg.startsWith('LEAVE_INVALID_STATUS:') ||
    msg.startsWith('LEAVE_OVERLAP_CONFLICT:') ||
    msg.startsWith('EXCEPTION_INVALID_STATUS:')
  ) {
    throw new ConflictException(msg);
  }
  if (msg.startsWith('FOUR_EYES_VIOLATION:')) {
    throw new ForbiddenException(msg);
  }
  if (msg.startsWith('INSUFFICIENT_LEAVE_BALANCE:')) {
    throw new BadRequestException(msg);
  }
  throw err;
}

/**
 * Layer 3 Universal Approval adapters & executors for Attendance & Leave.
 * - Pattern A Native Adapters: `LeaveRequest` (`leave.requests.create`),
 *   `AttendanceException` (`attendance.exceptions.resolve`).
 * - Pattern B Maker-Checker Executors: `schedules.templates.write`,
 *   `holidays.calendar.write`.
 */
@Injectable()
export class AttendanceLeaveApprovalAdaptersService implements OnModuleInit {
  constructor(
    @Inject(ATTENDANCE_REPOSITORY)
    private readonly repository: IAttendanceRepository,
    private readonly holidayClash: HolidayCalendarClashService,
    @Optional()
    private readonly approvalRegistry?: ApprovalRegistryService,
  ) {}

  onModuleInit(): void {
    if (!this.approvalRegistry) return;

    for (const adapter of [
      this.buildLeaveRequestAdapter(),
      this.buildAttendanceExceptionAdapter(),
    ]) {
      if (!this.approvalRegistry.getEntityAdapterByEntityType(adapter.entityType)) {
        this.approvalRegistry.registerEntityAdapter(adapter);
      }
    }

    for (const executor of [
      this.buildShiftTemplateExecutor(),
      this.buildHolidayCalendarExecutor(),
    ]) {
      if (!this.approvalRegistry.getMutationExecutor(executor.actionId)) {
        this.approvalRegistry.registerMutationExecutor(executor);
      }
    }
  }

  buildLeaveRequestAdapter(): ApprovalEntityAdapter {
    return {
      entityType: 'LeaveRequest',
      actionIds: ['leave.requests.create'],
      loadReviewContext: async (uow, tenantId, entityId) => {
        if (!this.repository.loadLeaveReviewSnapshotInUow) {
          throw new NotFoundException('Leave review context loader unavailable.');
        }
        const snap = await this.repository.loadLeaveReviewSnapshotInUow(
          uow,
          tenantId,
          entityId,
        );
        if (!snap) {
          throw new NotFoundException(`Leave request ${entityId} not found.`);
        }
        return formatLeaveReviewContext(snap);
      },
      onFinalApproved: async (uow, wf, decisionMeta) => {
        if (!this.repository.approveLeaveRequestInUow) {
          throw new NotFoundException('Leave UoW approval handler unavailable.');
        }
        try {
          const result = await this.repository.approveLeaveRequestInUow(uow, {
            tenantId: wf.tenantId,
            leaveId: wf.targetEntityId,
            approverUserId: decisionMeta.actorUserId,
            workflowId: wf.workflowId,
            comment: decisionMeta.comment ?? undefined,
            soloOwnerOverride: decisionMeta.soloOwnerOverride,
          });
          return {
            leaveId: result.leave.leaveId,
            status: result.leave.status,
            deductedRemainingDays: result.deductedRemainingDays,
            postCutoffAdjustmentCreated: result.postCutoffAdjustmentCreated,
            adjustmentIds: result.adjustmentIds,
            lockedCycleIds: result.lockedCycleIds,
          };
        } catch (err) {
          mapRepoError(err);
        }
      },
      onRevisionRequested: async (uow, wf, decisionMeta) => {
        if (!this.repository.transitionLeaveRequestStatusInUow) return;
        const res = await this.repository.transitionLeaveRequestStatusInUow(uow, {
          tenantId: wf.tenantId,
          leaveId: wf.targetEntityId,
          nextStatus: 'PENDING',
          actorUserId: decisionMeta.actorUserId,
          workflowId: wf.workflowId,
          note: decisionMeta.comment ?? null,
          auditAction: 'LEAVE_REQUEST_REVISION_REQUESTED',
        });
        return {
          leaveId: res.leave.leaveId,
          status: res.leave.status,
          revisionRequested: true,
          revisionTargetStage: decisionMeta.revisionTargetStage ?? null,
        };
      },
      onRejected: async (uow, wf, decisionMeta) => {
        if (!this.repository.transitionLeaveRequestStatusInUow) return;
        const res = await this.repository.transitionLeaveRequestStatusInUow(uow, {
          tenantId: wf.tenantId,
          leaveId: wf.targetEntityId,
          nextStatus: 'REJECTED',
          actorUserId: decisionMeta.actorUserId,
          workflowId: wf.workflowId,
          note: decisionMeta.comment ?? null,
          auditAction: 'LEAVE_REQUEST_REJECTED',
        });
        return { leaveId: res.leave.leaveId, status: res.leave.status };
      },
      onCancelled: async (uow, wf, decisionMeta) => {
        if (!this.repository.transitionLeaveRequestStatusInUow) return;
        const res = await this.repository.transitionLeaveRequestStatusInUow(uow, {
          tenantId: wf.tenantId,
          leaveId: wf.targetEntityId,
          nextStatus: 'CANCELLED',
          actorUserId: decisionMeta.actorUserId,
          workflowId: wf.workflowId,
          note: decisionMeta.comment ?? null,
          auditAction: 'LEAVE_REQUEST_CANCELLED',
          refundIfApproved: true,
        });
        return {
          leaveId: res.leave.leaveId,
          status: res.leave.status,
          refundedRemainingDays: res.refundedRemainingDays,
        };
      },
    };
  }

  buildAttendanceExceptionAdapter(): ApprovalEntityAdapter {
    return {
      entityType: 'AttendanceException',
      actionIds: ['attendance.exceptions.resolve'],
      loadReviewContext: async (uow, tenantId, entityId) => {
        if (!this.repository.loadAttendanceExceptionReviewSnapshotInUow) {
          throw new NotFoundException(
            'Attendance exception review context loader unavailable.',
          );
        }
        const snap =
          await this.repository.loadAttendanceExceptionReviewSnapshotInUow(
            uow,
            tenantId,
            entityId,
          );
        if (!snap) {
          throw new NotFoundException(
            `Attendance exception ${entityId} not found.`,
          );
        }
        return formatExceptionReviewContext(snap);
      },
      onFinalApproved: async (uow, wf, decisionMeta) => {
        if (!this.repository.resolveAttendanceExceptionInUow) {
          throw new NotFoundException(
            'Attendance exception UoW resolver unavailable.',
          );
        }
        try {
          const res = await this.repository.resolveAttendanceExceptionInUow(uow, {
            tenantId: wf.tenantId,
            exceptionId: wf.targetEntityId,
            actorUserId: decisionMeta.actorUserId,
            action: 'APPROVE',
            resolutionNote:
              decisionMeta.comment?.trim() ||
              'Approved via Universal Approval Center',
            workflowId: wf.workflowId,
            soloOwnerOverride: decisionMeta.soloOwnerOverride,
          });
          return {
            exceptionId: res.exception.exceptionId,
            status: res.exception.status,
            postCutoffAdjustmentCreated: res.postCutoffAdjustmentCreated,
            adjustmentId: res.adjustmentId,
            lockedByCycleId: res.lockedByCycleId,
            presentDayFraction: res.summary?.presentDayFraction ?? null,
          };
        } catch (err) {
          mapRepoError(err);
        }
      },
      onRejected: async (uow, wf, decisionMeta) => {
        if (!this.repository.resolveAttendanceExceptionInUow) return;
        try {
          const res = await this.repository.resolveAttendanceExceptionInUow(uow, {
            tenantId: wf.tenantId,
            exceptionId: wf.targetEntityId,
            actorUserId: decisionMeta.actorUserId,
            action: 'REJECT',
            resolutionNote:
              decisionMeta.comment?.trim() ||
              'Rejected via Universal Approval Center',
            workflowId: wf.workflowId,
            soloOwnerOverride: decisionMeta.soloOwnerOverride,
          });
          return {
            exceptionId: res.exception.exceptionId,
            status: res.exception.status,
            postCutoffAdjustmentCreated: res.postCutoffAdjustmentCreated,
            lockedByCycleId: res.lockedByCycleId,
          };
        } catch (err) {
          mapRepoError(err);
        }
      },
    };
  }

  buildShiftTemplateExecutor(): MutationExecutor {
    return {
      actionId: 'schedules.templates.write',
      entityType: 'ShiftSchedule',
      loadBeforeSnapshot: async (uow, tenantId, entityId) => {
        if (!entityId || !this.repository.findShiftTemplateById) {
          return { version: 1, snapshot: null };
        }
        const existing = await this.repository.findShiftTemplateById(
          tenantId,
          entityId,
          uow,
        );
        if (!existing) {
          throw new NotFoundException(`Shift template ${entityId} not found.`);
        }
        return {
          version: 1,
          snapshot: {
            shiftName: existing.shiftName,
            branchId: existing.branchId,
            startTime: existing.startTime,
            endTime: existing.endTime,
            crossesMidnight: existing.crossesMidnight,
            breakMinutes: existing.breakMinutes,
            graceMinutes: existing.graceMinutes,
          },
          branchId: existing.branchId,
        };
      },
      execute: async (uow, tenantId, ctx) => {
        const p = ctx.payload;
        const shiftName = String(p.shiftName ?? '').trim();
        if (!shiftName) {
          throw new BadRequestException('shiftName is required.');
        }
        const created = await this.repository.createShiftTemplate(
          {
            tenantId,
            branchId: typeof p.branchId === 'string' ? p.branchId : null,
            shiftName,
            startTime: typeof p.startTime === 'string' ? p.startTime : null,
            endTime: typeof p.endTime === 'string' ? p.endTime : null,
            endDayOffset:
              typeof p.endDayOffset === 'number' ? p.endDayOffset : 0,
            durationMinutes:
              typeof p.durationMinutes === 'number' ? p.durationMinutes : null,
            crossesMidnight: Boolean(p.crossesMidnight),
            breakMinutes:
              typeof p.breakMinutes === 'number' ? p.breakMinutes : 60,
            breakPaid: Boolean(p.breakPaid),
            graceMinutes:
              typeof p.graceMinutes === 'number' ? p.graceMinutes : 15,
            roundingMinutes:
              typeof p.roundingMinutes === 'number' ? p.roundingMinutes : 5,
            priority: typeof p.priority === 'number' ? p.priority : 100,
            weeklyPatternJson:
              (p.weeklyPatternJson as Record<string, unknown>) ?? {},
          },
          uow,
        );
        if (this.repository.writeAuditLogInUow) {
          await this.repository.writeAuditLogInUow(uow, {
            tenantId,
            actorUserId: ctx.approverUserId,
            workflowId: ctx.workflowId ?? null,
            action: 'SHIFT_TEMPLATE_APPROVED_CREATED',
            entityType: 'ShiftSchedule',
            entityId: created.shiftId,
            summaryEn: `Committed approved shift template ${created.shiftName}`,
            summaryKh: `បានអនុវត្តគំរូវេនការងារដែលបានអនុម័ត ${created.shiftName}`,
            beforeAfterJson: {
              changeRequestId: ctx.changeRequestId,
              requesterUserId: ctx.actorUserId,
              after: {
                shiftId: created.shiftId,
                shiftName: created.shiftName,
                branchId: created.branchId,
              },
            },
          });
        }
        return {
          entityId: created.shiftId,
          summary: { shiftName: created.shiftName, branchId: created.branchId },
        };
      },
    };
  }

  buildHolidayCalendarExecutor(): MutationExecutor {
    return {
      actionId: 'holidays.calendar.write',
      entityType: 'HolidayCalendar',
      loadBeforeSnapshot: async (uow, tenantId, entityId) => {
        if (!entityId || !this.repository.findHolidayById) {
          return { version: 1, snapshot: null };
        }
        const h = await this.repository.findHolidayById(tenantId, entityId, uow);
        if (!h) {
          throw new NotFoundException(`Holiday ${entityId} not found.`);
        }
        return {
          version: 1,
          snapshot: {
            officialKhDate: formatUtcYmd(h.officialKhDate),
            observedDate: formatUtcYmd(h.observedDate),
            holidayNameEn: h.holidayNameEn,
            holidayNameKh: h.holidayNameKh,
            calendarMode: h.calendarMode,
            year: h.year,
          },
        };
      },
      execute: async (uow, tenantId, ctx) => {
        const p = ctx.payload;
        const officialKhDate = new Date(String(p.officialKhDate ?? ''));
        if (Number.isNaN(officialKhDate.getTime())) {
          throw new BadRequestException('officialKhDate must be a valid date.');
        }
        const holidayNameEn = String(p.holidayNameEn ?? '').trim();
        const holidayNameKh = String(p.holidayNameKh ?? '').trim();
        if (!holidayNameEn || !holidayNameKh) {
          throw new BadRequestException(
            'holidayNameEn and holidayNameKh are required.',
          );
        }
        const clash = this.holidayClash.resolveClash(officialKhDate, {
          isAnnualLeaveOverlap: Boolean(p.isAnnualLeaveOverlap),
          isConsecutiveHoliday: Boolean(p.isConsecutiveHoliday),
          hasRestDaySwap: Boolean(p.hasRestDaySwap),
          isCustomTenantOverride: Boolean(p.isCustomTenantOverride),
          weekendRestDayIndexes: Array.isArray(p.weekendRestDayIndexes)
            ? (p.weekendRestDayIndexes as number[])
            : undefined,
        });
        const year =
          typeof p.year === 'number'
            ? p.year
            : officialKhDate.getUTCFullYear();
        const created = await this.repository.createHolidayCalendar(
          {
            tenantId,
            officialKhDate,
            observedDate: clash.observedDate,
            holidayNameKh,
            holidayNameEn,
            calendarMode:
              typeof p.calendarMode === 'string' ? p.calendarMode : 'FOLLOW',
            clashRules: {
              clashCase: clash.clashCase,
              compensationAction: clash.compensationAction,
              weekendRestDayIndexes: Array.isArray(p.weekendRestDayIndexes)
                ? p.weekendRestDayIndexes
                : [0],
            },
            year,
          },
          uow,
        );
        if (this.repository.writeAuditLogInUow) {
          await this.repository.writeAuditLogInUow(uow, {
            tenantId,
            actorUserId: ctx.approverUserId,
            workflowId: ctx.workflowId ?? null,
            action: 'HOLIDAY_CALENDAR_APPROVED_CREATED',
            entityType: 'HolidayCalendar',
            entityId: created.holidayId,
            summaryEn: `Committed approved holiday ${created.holidayNameEn} (${formatUtcYmd(created.observedDate)})`,
            summaryKh: `បានអនុវត្តថ្ងៃឈប់សម្រាកដែលបានអនុម័ត ${created.holidayNameKh}`,
            beforeAfterJson: {
              changeRequestId: ctx.changeRequestId,
              requesterUserId: ctx.actorUserId,
              after: {
                holidayId: created.holidayId,
                observedDate: formatUtcYmd(created.observedDate),
                clashCase: clash.clashCase,
              },
            },
          });
        }
        return {
          entityId: created.holidayId,
          summary: {
            holidayNameEn: created.holidayNameEn,
            observedDate: formatUtcYmd(created.observedDate),
            clashCase: clash.clashCase,
          },
        };
      },
    };
  }
}
