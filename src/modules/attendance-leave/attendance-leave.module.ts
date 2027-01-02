import { Module } from '@nestjs/common';
import { AttendanceController } from './api/attendance.controller';
import { LeaveController } from './api/leave.controller';
import { SchedulesController } from './api/schedules.controller';
import { ATTENDANCE_REPOSITORY } from './data-access/interfaces/attendance.repository.interface';
import { PrismaAttendanceRepository } from './data-access/prisma/prisma-attendance.repository';
import { AttendanceLeaveService } from './services/attendance-leave.service';
import { AttendanceModeRegistry } from './services/attendance-mode.registry';
import { AntiSpoofingGeofenceService } from './services/sub-modules/anti-spoofing-geofence.service';
import { AttendanceLeaveApprovalAdaptersService } from './services/sub-modules/attendance-leave-approval-adapters.service';
import { CrossMidnightSplitOtService } from './services/sub-modules/cross-midnight-split-ot.service';
import { HolidayCalendarClashService } from './services/sub-modules/holiday-calendar-clash.service';
import { MultiPunchFsmIngestService } from './services/sub-modules/multi-punch-fsm-ingest.service';
import { PolicyInheritanceScheduleService } from './services/sub-modules/policy-inheritance-schedule.service';
import { StatutoryLeaveGistService } from './services/sub-modules/statutory-leave-gist.service';

@Module({
  controllers: [AttendanceController, SchedulesController, LeaveController],
  providers: [
    {
      provide: ATTENDANCE_REPOSITORY,
      useClass: PrismaAttendanceRepository,
    },
    AttendanceModeRegistry,
    PolicyInheritanceScheduleService,
    MultiPunchFsmIngestService,
    AntiSpoofingGeofenceService,
    CrossMidnightSplitOtService,
    HolidayCalendarClashService,
    StatutoryLeaveGistService,
    AttendanceLeaveApprovalAdaptersService,
    AttendanceLeaveService,
  ],
  exports: [
    AttendanceLeaveService,
    AttendanceLeaveApprovalAdaptersService,
    AttendanceModeRegistry,
    ATTENDANCE_REPOSITORY,
  ],
})
export class AttendanceLeaveModule {}
