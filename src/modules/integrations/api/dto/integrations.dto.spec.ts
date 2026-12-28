import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import {
  CreateBiometricDeviceDto,
  ListDeviceRawLogsQueryDto,
  QueueDeviceSyncCommandDto,
  UpsertNbcFxRateDto,
  UpsertTelegramGroupConfigDto,
} from './integrations.dto';

describe('integrations.dto validation hardening', () => {
  it('rejects impossible calendar dates and invalid FX rates in UpsertNbcFxRateDto', async () => {
    const badDate = plainToInstance(UpsertNbcFxRateDto, {
      effectiveDate: '2026-02-31',
      usdToKhr: '4085',
    });
    expect((await validate(badDate)).length).toBeGreaterThan(0);

    for (const rate of ['0', '-4085', 'NaN', 'Infinity', '0x1000', '9000', '4085.1234567']) {
      const dto = plainToInstance(UpsertNbcFxRateDto, {
        effectiveDate: '2026-12-23',
        usdToKhr: rate,
      });
      expect((await validate(dto)).length, `expected ${rate} to fail`).toBeGreaterThan(0);
    }

    const valid = plainToInstance(UpsertNbcFxRateDto, {
      effectiveDate: '2026-12-23',
      usdToKhr: '4085.50',
    });
    expect(await validate(valid)).toHaveLength(0);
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

  it('rejects oversized allowedCidrs items and malformed serialNumber', async () => {
    const dto = plainToInstance(CreateBiometricDeviceDto, {
      branchId: '11111111-1111-4111-8111-111111111111',
      serialNumber: 'BAD SN;\nDROP',
      allowedCidrs: ['1'.repeat(128)],
    });
    const errors = await validate(dto);
    expect(errors.map((e) => e.property)).toEqual(
      expect.arrayContaining(['serialNumber', 'allowedCidrs']),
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
});
