import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import type { PunchSourceKey } from '../../data-access/interfaces/attendance.repository.interface';

export class IngestPunchDto {
  @ApiProperty({ format: 'uuid' })
  tenantId!: string;

  @ApiProperty({ format: 'uuid' })
  employeeId!: string;

  @ApiProperty({ format: 'uuid' })
  branchId!: string;

  @ApiProperty({ example: '2026-12-24T01:00:00.000Z' })
  punchedAt!: string;

  @ApiProperty({
    enum: [
      'DEVICE_WS',
      'ADMS',
      'TCP',
      'PWA',
      'QR',
      'TELEGRAM',
      'MANUAL_ADJUSTED',
    ],
  })
  source!: PunchSourceKey;

  @ApiProperty({ example: '01941234-abcd-7000-8000-000000000001' })
  idempotencyKey!: string;

  @ApiPropertyOptional({ format: 'uuid' })
  shiftId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  dailySchedId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  deviceId?: string;

  @ApiPropertyOptional()
  accuracyMeters?: number;

  @ApiPropertyOptional()
  clockSkewSeconds?: number;
}

export class SplitOtPreviewDto {
  @ApiProperty({ example: '2026-12-23T14:00:00.000Z' })
  shiftStartAt!: string;

  @ApiProperty({ example: '2026-12-23T23:00:00.000Z' })
  shiftEndAt!: string;

  @ApiProperty({ example: 480 })
  scheduledMinutes!: number;

  @ApiPropertyOptional({ default: false })
  isRestDay?: boolean;

  @ApiPropertyOptional({ default: false })
  isPublicHoliday?: boolean;
}

export class LeaveOverlapCheckDto {
  @ApiProperty({ format: 'uuid' })
  tenantId!: string;

  @ApiProperty({ format: 'uuid' })
  employeeId!: string;

  @ApiProperty({ example: '2026-12-25T00:00:00.000Z' })
  startDate!: string;

  @ApiProperty({ example: '2026-12-27T00:00:00.000Z' })
  endDate!: string;

  @ApiPropertyOptional({ format: 'uuid' })
  excludeLeaveId?: string;
}
