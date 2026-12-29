import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import {
  BulkDeviceActionDto,
  BulkDeviceActionTypeDtoEnum,
  CreateBiometricDeviceDto,
  CreateDeviceEnrollmentDto,
  ExportDeviceRawLogsQueryDto,
  ExportDevicesQueryDto,
  ExportTelegramOutboxQueryDto,
  ImportDeviceEnrollmentsCsvDto,
  ListDeviceRawLogsQueryDto,
  QueueDeviceSyncCommandDto,
  UpsertNbcFxRateDto,
  UpsertTelegramGroupConfigDto,
} from './integrations.dto';

describe('integrations.dto validation hardening', () => {
  it('rejects impossible calendar dates, outlier years, leading zeros, and invalid FX rates in UpsertNbcFxRateDto', async () => {
    for (const badDate of ['2026-02-31', '1800-01-01', '2200-01-01']) {
      const dto = plainToInstance(UpsertNbcFxRateDto, {
        effectiveDate: badDate,
        usdToKhr: '4085',
      });
      expect(
        (await validate(dto)).length,
        `expected date ${badDate} to fail`,
      ).toBeGreaterThan(0);
    }

    for (const rate of [
      '0',
      '-4085',
      'NaN',
      'Infinity',
      '0x1000',
      '004085',
      '2999.999999',
      '6000.000001',
      '9000',
      '4085.1234567',
    ]) {
      const dto = plainToInstance(UpsertNbcFxRateDto, {
        effectiveDate: '2026-12-23',
        usdToKhr: rate,
      });
      expect(
        (await validate(dto)).length,
        `expected ${rate} to fail`,
      ).toBeGreaterThan(0);
    }

    for (const rate of ['3000', '4085.50', '6000.000000']) {
      const valid = plainToInstance(UpsertNbcFxRateDto, {
        effectiveDate: '2026-12-23',
        usdToKhr: rate,
      });
      expect(await validate(valid)).toHaveLength(0);
    }
  });

  it('rejects prototype-pollution keys in QueueDeviceSyncCommandDto.payloadRefJson', async () => {
    const dto = new QueueDeviceSyncCommandDto();
    dto.command = 'getnewlog';
    dto.payloadRefJson = JSON.parse(
      '{"cmd":"getnewlog","__proto__":{"polluted":true}}',
    );
    expect((await validate(dto)).length).toBeGreaterThan(0);

    const constructorDto = new QueueDeviceSyncCommandDto();
    constructorDto.command = 'getnewlog';
    constructorDto.payloadRefJson = JSON.parse(
      '{"cmd":"getnewlog","nested":{"prototype":{"polluted":true}}}',
    );
    expect((await validate(constructorDto)).length).toBeGreaterThan(0);
  });

  it('rejects oversized allowedCidrs, path-traversal serialNumber, control chars, and out-of-range enrollId', async () => {
    const dto = plainToInstance(CreateBiometricDeviceDto, {
      branchId: '11111111-1111-4111-8111-111111111111',
      serialNumber: 'BAD SN;\nDROP',
      allowedCidrs: ['1'.repeat(128)],
      hwFingerprint: 'fp\r\ninject',
    });
    const errors = await validate(dto);
    expect(errors.map((e) => e.property)).toEqual(
      expect.arrayContaining(['serialNumber', 'allowedCidrs', 'hwFingerprint']),
    );

    const traversalSn = plainToInstance(CreateBiometricDeviceDto, {
      branchId: '11111111-1111-4111-8111-111111111111',
      serialNumber: 'TM..001',
    });
    expect((await validate(traversalSn)).map((e) => e.property)).toContain(
      'serialNumber',
    );

    const badEnroll = plainToInstance(CreateDeviceEnrollmentDto, {
      employeeId: '33333333-3333-4333-8333-333333333333',
      enrollId: 1_000_000_000,
    });
    expect((await validate(badEnroll)).map((e) => e.property)).toContain(
      'enrollId',
    );
  });

  it('validates Telegram chatId format and ListDeviceRawLogsQueryDto status enum', async () => {
    const badTg = plainToInstance(UpsertTelegramGroupConfigDto, {
      botUsername: 'nexhr_bot',
      hrGroupChatId: 'invalid chat\r\nid',
    });
    expect((await validate(badTg)).length).toBeGreaterThan(0);

    const badStatus = plainToInstance(ListDeviceRawLogsQueryDto, {
      status: 'DROP_TABLE',
    });
    expect((await validate(badStatus)).length).toBeGreaterThan(0);
  });

  it('validates BulkDeviceActionDto (<= 200 case-insensitive unique UUIDs + strict action enum + no control chars)', async () => {
    const valid = plainToInstance(BulkDeviceActionDto, {
      ids: [
        '22222222-2222-4222-8222-222222222221',
        '22222222-2222-4222-8222-222222222222',
      ],
      action: BulkDeviceActionTypeDtoEnum.APPROVE,
      reason: 'Factory activation',
    });
    expect(await validate(valid)).toHaveLength(0);

    const dupCaseInsensitive = plainToInstance(BulkDeviceActionDto, {
      ids: [
        '22222222-2222-4222-8222-22222222222a',
        '22222222-2222-4222-8222-22222222222A',
      ],
      action: BulkDeviceActionTypeDtoEnum.QUARANTINE,
    });
    expect((await validate(dupCaseInsensitive)).map((e) => e.property)).toContain(
      'ids',
    );

    const tooMany = plainToInstance(BulkDeviceActionDto, {
      ids: Array.from(
        { length: 201 },
        (_, i) =>
          `22222222-2222-4222-8222-${String(i + 1).padStart(12, '0')}`,
      ),
      action: BulkDeviceActionTypeDtoEnum.SYNC_TIME,
    });
    expect((await validate(tooMany)).map((e) => e.property)).toContain('ids');

    const badAction = plainToInstance(BulkDeviceActionDto, {
      ids: ['22222222-2222-4222-8222-222222222221'],
      action: 'WIPE_ALL',
      reason: 'bad\nreason',
    });
    const badErrs = await validate(badAction);
    expect(badErrs.map((e) => e.property)).toEqual(
      expect.arrayContaining(['action', 'reason']),
    );
  });

  it('validates ImportDeviceEnrollmentsCsvDto and export query DTOs', async () => {
    const validImport = plainToInstance(ImportDeviceEnrollmentsCsvDto, {
      csvText: 'employeeCode,deviceUserId,biometricMethod\nEMP-001,101,FACE',
      dryRun: true,
    });
    expect(await validate(validImport)).toHaveLength(0);

    const emptyImport = plainToInstance(ImportDeviceEnrollmentsCsvDto, {
      csvText: '',
    });
    expect((await validate(emptyImport)).length).toBeGreaterThan(0);

    const badExportDevices = plainToInstance(ExportDevicesQueryDto, {
      sortBy: '__proto__',
      q: 'bad\x00query',
    });
    expect((await validate(badExportDevices)).map((e) => e.property)).toEqual(
      expect.arrayContaining(['sortBy', 'q']),
    );

    const badExportLogs = plainToInstance(ExportDeviceRawLogsQueryDto, {
      status: 'INVALID',
      sortBy: 'rawPayload',
    });
    expect((await validate(badExportLogs)).map((e) => e.property)).toEqual(
      expect.arrayContaining(['status', 'sortBy']),
    );

    const badExportOutbox = plainToInstance(ExportTelegramOutboxQueryDto, {
      status: 'UNKNOWN',
      sortBy: 'payloadJson',
    });
    expect((await validate(badExportOutbox)).map((e) => e.property)).toEqual(
      expect.arrayContaining(['status', 'sortBy']),
    );
  });
});
