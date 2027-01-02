import 'reflect-metadata';
import { BadRequestException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type {
  CreateHolidayCalendarInput,
  HolidayCalendarRecord,
  IAttendanceRepository,
} from '../data-access/interfaces/attendance.repository.interface';
import { AttendanceLeaveService } from '../services/attendance-leave.service';
import { AttendanceModeRegistry } from '../services/attendance-mode.registry';
import { AntiSpoofingGeofenceService } from '../services/sub-modules/anti-spoofing-geofence.service';
import { CrossMidnightSplitOtService } from '../services/sub-modules/cross-midnight-split-ot.service';
import { HolidayCalendarClashService } from '../services/sub-modules/holiday-calendar-clash.service';
import { MultiPunchFsmIngestService } from '../services/sub-modules/multi-punch-fsm-ingest.service';
import { PolicyInheritanceScheduleService } from '../services/sub-modules/policy-inheritance-schedule.service';
import { StatutoryLeaveGistService } from '../services/sub-modules/statutory-leave-gist.service';
import { createHolidaySchema } from './dto/attendance-leave.dto';
import { LeaveController } from './leave.controller';

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const BRANCH_A = '22222222-2222-4222-8222-222222222221';
const BRANCH_FOREIGN = '99999999-9999-4999-8999-999999999999';

function buildHolidayTestContext() {
  const holidays: HolidayCalendarRecord[] = [
    {
      holidayId: '33333333-3333-4333-8333-333333333331',
      tenantId: TENANT_ID,
      branchId: null,
      source: 'COMPANY',
      officialKhDate: new Date('2026-04-14T00:00:00.000Z'),
      observedDate: new Date('2026-04-14T00:00:00.000Z'),
      holidayNameKh: 'ពិធីបុណ្យចូលឆ្នាំថ្មីប្រពៃណីជាតិ',
      holidayNameEn: 'Khmer New Year Day 1',
      calendarMode: 'FOLLOW',
      clashRules: { clashCase: 'WEEKDAY_NORMAL' },
      year: 2026,
    },
  ];

  const repo = {
    branchExistsInTenant: vi.fn(
      async (_tenantId: string, branchId: string) => branchId === BRANCH_A,
    ),
    findHolidayCalendar: vi.fn(
      async (
        _tenantId: string,
        year: number,
        options?: { branchId?: string | null },
      ) =>
        holidays.filter((h) => {
          if (h.year !== year) return false;
          if (options?.branchId) {
            return h.branchId === null || h.branchId === options.branchId;
          }
          return true;
        }),
    ),
    createHolidayCalendar: vi.fn(
      async (
        input: CreateHolidayCalendarInput,
      ): Promise<HolidayCalendarRecord> => {
        const branchId = input.branchId ?? null;
        const created: HolidayCalendarRecord = {
          holidayId: '33333333-3333-4333-8333-333333333339',
          tenantId: input.tenantId,
          branchId,
          source: branchId ? 'BRANCH' : 'COMPANY',
          officialKhDate: input.officialKhDate,
          observedDate: input.observedDate,
          holidayNameKh: input.holidayNameKh,
          holidayNameEn: input.holidayNameEn,
          calendarMode: input.calendarMode ?? 'FOLLOW',
          clashRules: input.clashRules,
          year: input.year,
        };
        holidays.push(created);
        return created;
      },
    ),
  } as unknown as IAttendanceRepository;

  const modeRegistry = new AttendanceModeRegistry();
  const holidayClash = new HolidayCalendarClashService(repo);
  const service = new AttendanceLeaveService(
    repo,
    modeRegistry,
    new PolicyInheritanceScheduleService(repo),
    new MultiPunchFsmIngestService(repo, modeRegistry),
    new AntiSpoofingGeofenceService(),
    new CrossMidnightSplitOtService(),
    holidayClash,
    new StatutoryLeaveGistService(repo),
  );
  const controller = new LeaveController(service);

  return { repo, service, controller };
}

describe('Per-Branch Observed Holidays (L2 HolidayCalendar overrides)', () => {
  it('creates company-wide and branch-specific holidays, tagging source COMPANY vs BRANCH', async () => {
    const { controller } = buildHolidayTestContext();

    const branchHoliday = await controller.createHoliday(TENANT_ID, {
      branchId: BRANCH_A,
      officialKhDate: '2026-04-17',
      holidayNameKh: 'ថ្ងៃឈប់សងប្រចាំសាខា',
      holidayNameEn: 'Prek Pnov Factory Substitution Day',
      calendarMode: 'MIX',
      year: 2026,
      isCustomTenantOverride: true,
    });

    expect(branchHoliday.branchId).toBe(BRANCH_A);
    expect(branchHoliday.source).toBe('BRANCH');

    const merged = await controller.getHolidayCalendar(
      TENANT_ID,
      '2026',
      undefined,
      undefined,
      undefined,
      undefined,
      BRANCH_A,
    );

    expect(merged).toHaveLength(2);
    expect(
      merged.map((h) => ({ branchId: h.branchId, source: h.source })),
    ).toEqual([
      { branchId: null, source: 'COMPANY' },
      { branchId: BRANCH_A, source: 'BRANCH' },
    ]);
  });

  it('rejects unknown/cross-tenant branchId on both POST and GET /holidays and invalid UUIDs in schema', async () => {
    const { controller } = buildHolidayTestContext();

    expect(
      createHolidaySchema.safeParse({
        branchId: 'not-a-uuid',
        officialKhDate: '2026-05-01',
        holidayNameKh: 'ទិវាពលកម្មអន្តរជាតិ',
        holidayNameEn: 'Labor Day',
      }).success,
    ).toBe(false);

    await expect(
      controller.createHoliday(TENANT_ID, {
        branchId: BRANCH_FOREIGN,
        officialKhDate: '2026-05-01',
        holidayNameKh: 'ទិវាពលកម្មអន្តរជាតិ',
        holidayNameEn: 'Labor Day',
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      controller.getHolidayCalendar(
        TENANT_ID,
        '2026',
        undefined,
        undefined,
        undefined,
        undefined,
        BRANCH_FOREIGN,
      ),
    ).rejects.toThrow(BadRequestException);
  });
});
