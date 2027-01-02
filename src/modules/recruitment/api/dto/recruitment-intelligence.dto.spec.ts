import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it } from 'vitest';
import { BatchUploadCandidatesBodyDto } from './recruitment-intelligence.dto';

describe('BatchUploadCandidatesBodyDto — DEF-M07-001 asyncMode FormData coercion', () => {
  it('keeps FormData string "false" as boolean false under enableImplicitConversion: true', async () => {
    const dto = plainToInstance(
      BatchUploadCandidatesBodyDto,
      { asyncMode: 'false', sourceChannel: 'BATCH_UPLOAD' },
      { enableImplicitConversion: true },
    );
    expect(dto.asyncMode).toBe(false);
    expect(await validate(dto)).toHaveLength(0);
  });

  it('coerces FormData string "true" and "1" to true and "0" to false', async () => {
    const dtoTrue = plainToInstance(
      BatchUploadCandidatesBodyDto,
      { asyncMode: 'true' },
      { enableImplicitConversion: true },
    );
    expect(dtoTrue.asyncMode).toBe(true);
    expect(await validate(dtoTrue)).toHaveLength(0);

    const dtoOne = plainToInstance(
      BatchUploadCandidatesBodyDto,
      { asyncMode: '1' },
      { enableImplicitConversion: true },
    );
    expect(dtoOne.asyncMode).toBe(true);

    const dtoZero = plainToInstance(
      BatchUploadCandidatesBodyDto,
      { asyncMode: '0' },
      { enableImplicitConversion: true },
    );
    expect(dtoZero.asyncMode).toBe(false);
  });

  it('leaves empty or omitted asyncMode as undefined', async () => {
    const dtoEmpty = plainToInstance(
      BatchUploadCandidatesBodyDto,
      { asyncMode: '' },
      { enableImplicitConversion: true },
    );
    expect(dtoEmpty.asyncMode).toBeUndefined();
    expect(await validate(dtoEmpty)).toHaveLength(0);
  });
});
