import { describe, expect, it } from 'vitest';
import { REQUIRE_PERMISSION_KEY } from '../../../../common/decorators';
import { AttendanceController } from '../attendance.controller';
import { LeaveController } from '../leave.controller';
import { SchedulesController } from '../schedules.controller';
import { PUNCH_SOURCES } from './attendance-leave.dto';

describe('attendance-leave API DTO & RBAC metadata', () => {
  it('excludes legacy ADMS from REST DTO PUNCH_SOURCES', () => {
    expect((PUNCH_SOURCES as readonly string[]).includes('ADMS')).toBe(false);
    expect(PUNCH_SOURCES).toContain('DEVICE_WS');
    expect(PUNCH_SOURCES).toContain('QR');
    expect(PUNCH_SOURCES).toContain('PWA');
  });

  it('declares @RequirePermission on every route across all 3 controllers (22 routes)', () => {
    const controllers = [
      AttendanceController,
      SchedulesController,
      LeaveController,
    ];
    let routeCount = 0;

    for (const Ctrl of controllers) {
      const proto = Ctrl.prototype as unknown as Record<string, unknown>;
      const methods = Object.getOwnPropertyNames(proto).filter(
        (name) => name !== 'constructor' && typeof proto[name] === 'function',
      );
      for (const method of methods) {
        const perm = Reflect.getMetadata(
          REQUIRE_PERMISSION_KEY,
          proto[method] as object,
        );
        expect(perm, `${Ctrl.name}.${method} missing @RequirePermission`).toBeTruthy();
        routeCount += 1;
      }
    }

    expect(routeCount).toBe(22);

    const qrPerm = Reflect.getMetadata(
      REQUIRE_PERMISSION_KEY,
      AttendanceController.prototype.getQrToken,
    );
    expect(qrPerm).toEqual({
      target: 'attendance:qr:issue',
      scope: 'BRANCH',
    });
  });
});
