import {
  BadRequestException,
  Injectable,
  Optional,
  type PipeTransform,
} from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDefined,
  IsEmail,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { z } from 'zod';
import {
  TenantBrandingHydrationDto,
  UserPreferencesResponseDto,
} from './user-preferences.dto';

export * from './user-preferences.dto';

export const WEBAUTHN_CREDENTIAL_ID_REGEX = /^[A-Za-z0-9_-]{1,512}$/;

/**
 * Strictly validates a WebAuthn Base64URL credential ID (1..512 chars, no
 * whitespace, traversal, or control chars) or throws RFC 9457 400 Bad Request.
 */
export function assertWebAuthnCredentialId(
  value: unknown,
  fieldName = 'credentialId',
): string {
  if (
    typeof value !== 'string' ||
    !WEBAUTHN_CREDENTIAL_ID_REGEX.test(value)
  ) {
    throw new BadRequestException({
      type: 'https://docs.nexhr.io/problems/invalid-parameter',
      title: 'Bad Request',
      detail: `${fieldName} must be a valid WebAuthn base64url credential ID (1..512 characters).`,
      errors: [
        {
          field: fieldName,
          code: 'INVALID_CREDENTIAL_ID',
          message: `${fieldName} must match [A-Za-z0-9_-]{1,512}.`,
        },
      ],
    });
  }
  return value;
}

@Injectable()
export class StrictWebAuthnCredentialIdPipe
  implements PipeTransform<unknown, string>
{
  constructor(@Optional() private readonly fieldName = 'credentialId') {}

  transform(value: unknown): string {
    return assertWebAuthnCredentialId(value, this.fieldName);
  }
}

const WEBAUTHN_TRANSPORTS = [
  'ble',
  'cable',
  'hybrid',
  'internal',
  'nfc',
  'smart-card',
  'usb',
] as const;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const DANGEROUS_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function hasDangerousKeys(value: unknown, depth = 0): boolean {
  if (depth > 8 || value === null || typeof value !== 'object') {
    return false;
  }
  if (Array.isArray(value)) {
    return value.some((item) => hasDangerousKeys(item, depth + 1));
  }
  for (const key of Object.keys(value)) {
    if (DANGEROUS_OBJECT_KEYS.has(key)) {
      return true;
    }
    if (hasDangerousKeys((value as Record<string, unknown>)[key], depth + 1)) {
      return true;
    }
  }
  return false;
}

function isSafeBoundedRecord(
  value: Record<string, unknown>,
  maxKeys: number,
  maxBytes: number,
): boolean {
  if (Object.keys(value).length > maxKeys || hasDangerousKeys(value)) {
    return false;
  }
  try {
    return JSON.stringify(value).length <= maxBytes;
  } catch {
    return false;
  }
}

const safePermissionStringSchema = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .refine((val) => !hasControlChars(val), {
    message: 'Permission string must not contain control characters.',
  });

const boundedRecordSchema = z
  .unknown()
  .refine(
    (val): val is Record<string, unknown> =>
      isPlainRecord(val) && isSafeBoundedRecord(val, 50, 8192),
    {
      message: 'Object exceeds allowed size/key bounds or contains forbidden keys.',
    },
  )
  .pipe(z.record(z.unknown()));

const clientExtensionResultsSchema = z
  .unknown()
  .refine(
    (val): val is Record<string, unknown> =>
      isPlainRecord(val) && isSafeBoundedRecord(val, 20, 4096),
    {
      message: 'clientExtensionResults exceeds allowed bounds or contains forbidden keys.',
    },
  )
  .pipe(z.record(z.unknown()));

// --- Zod Schemas ---

export const loginRequestSchema = z
  .object({
    email: z.string().trim().email().max(255),
    password: z.string().min(1).max(128),
    totpCode: z
      .string()
      .trim()
      .regex(/^\d{6,8}$/, 'TOTP code must be 6 to 8 digits.')
      .optional(),
  })
  .strict();

export const switchTenantSchema = z
  .object({
    tenantId: z.string().uuid(),
  })
  .strict();

export const totpSetupSchema = z
  .object({
    currentPassword: z.string().min(1).max(128).optional(),
  })
  .strict()
  .optional()
  .default({});

export const totpVerifySchema = z
  .object({
    code: z
      .string()
      .trim()
      .regex(/^\d{6,8}$/, 'TOTP code must be 6 to 8 digits.'),
  })
  .strict();

export const totpDisableSchema = z
  .object({
    password: z.string().min(1).max(128),
    totpCode: z
      .string()
      .trim()
      .regex(/^\d{6,8}$/, 'TOTP code must be 6 to 8 digits.'),
  })
  .strict();

export const webAuthnLoginOptionsSchema = z
  .object({
    email: z.string().trim().email().max(255),
  })
  .strict();

const webAuthnRegistrationResponseObjectSchema = z
  .object({
    id: z.string().min(1).max(1024),
    rawId: z.string().min(1).max(1024),
    type: z.literal('public-key'),
    response: z
      .object({
        clientDataJSON: z.string().min(1).max(16_384),
        attestationObject: z.string().min(1).max(65_536),
        authenticatorData: z.string().max(16_384).optional(),
        transports: z.array(z.enum(WEBAUTHN_TRANSPORTS)).max(10).optional(),
        publicKeyAlgorithm: z.number().int().optional(),
        publicKey: z.string().max(4096).optional(),
      })
      .passthrough()
      .refine((val) => !hasDangerousKeys(val), {
        message: 'Forbidden key in WebAuthn attestation response.',
      }),
    clientExtensionResults: clientExtensionResultsSchema.optional().default({}),
    authenticatorAttachment: z.enum(['platform', 'cross-platform']).optional(),
  })
  .passthrough()
  .refine((val) => isSafeBoundedRecord(val, 25, 98_304), {
    message:
      'WebAuthn registration payload exceeds allowed bounds or contains forbidden keys.',
  });

const webAuthnAuthenticationResponseObjectSchema = z
  .object({
    id: z.string().min(1).max(1024),
    rawId: z.string().min(1).max(1024),
    type: z.literal('public-key'),
    response: z
      .object({
        clientDataJSON: z.string().min(1).max(16_384),
        authenticatorData: z.string().min(1).max(16_384),
        signature: z.string().min(1).max(4096),
        userHandle: z.string().max(1024).optional(),
      })
      .passthrough()
      .refine((val) => !hasDangerousKeys(val), {
        message: 'Forbidden key in WebAuthn assertion response.',
      }),
    clientExtensionResults: clientExtensionResultsSchema.optional().default({}),
    authenticatorAttachment: z.enum(['platform', 'cross-platform']).optional(),
  })
  .passthrough()
  .refine((val) => isSafeBoundedRecord(val, 25, 65_536), {
    message:
      'WebAuthn authentication payload exceeds allowed bounds or contains forbidden keys.',
  });

/**
 * Accepts EITHER `{ response: RegistrationResponseJSON, deviceName?: string }` (canonical OpenAPI shape)
 * OR top-level `RegistrationResponseJSON` fallback (`{ id, rawId, response: { clientDataJSON, attestationObject }, type: 'public-key' }`)
 * without stripping outer `id`/`rawId`/`type`.
 */
export const webAuthnRegisterVerifySchema = z.preprocess(
  (raw) => {
    if (!isPlainRecord(raw)) {
      return raw;
    }
    // Wrapped `{ response: { id, rawId, response: { ... }, type } }`
    if (
      isPlainRecord(raw.response) &&
      typeof raw.response.id === 'string' &&
      typeof raw.response.rawId === 'string'
    ) {
      return {
        response: raw.response,
        ...(typeof raw.deviceName === 'string'
          ? { deviceName: raw.deviceName }
          : {}),
      };
    }
    // Top-level `RegistrationResponseJSON` fallback (`{ id, rawId, response: { clientDataJSON, attestationObject }, type }`)
    if (
      typeof raw.id === 'string' &&
      typeof raw.rawId === 'string' &&
      isPlainRecord(raw.response)
    ) {
      const { deviceName, ...attestation } = raw;
      return {
        response: attestation,
        ...(typeof deviceName === 'string' ? { deviceName } : {}),
      };
    }
    return raw;
  },
  z
    .object({
      response: webAuthnRegistrationResponseObjectSchema,
      deviceName: z
        .string()
        .trim()
        .min(1)
        .max(128)
        .refine((val) => !hasControlChars(val), {
          message: 'deviceName must not contain control characters.',
        })
        .optional(),
    })
    .strict(),
);

/**
 * Accepts EITHER `{ email, response: AuthenticationResponseJSON }` (canonical OpenAPI shape)
 * OR top-level `{ email, id, rawId, response: { clientDataJSON, authenticatorData, signature }, type: 'public-key' }` fallback.
 */
export const webAuthnLoginVerifySchema = z.preprocess(
  (raw) => {
    if (!isPlainRecord(raw)) {
      return raw;
    }
    if (
      isPlainRecord(raw.response) &&
      typeof raw.response.id === 'string' &&
      typeof raw.response.rawId === 'string'
    ) {
      return {
        email: raw.email,
        response: raw.response,
      };
    }
    if (
      typeof raw.email === 'string' &&
      typeof raw.id === 'string' &&
      typeof raw.rawId === 'string' &&
      isPlainRecord(raw.response)
    ) {
      const { email, ...assertion } = raw;
      return {
        email,
        response: assertion,
      };
    }
    return raw;
  },
  z
    .object({
      email: z.string().trim().email().max(255),
      response: webAuthnAuthenticationResponseObjectSchema,
    })
    .strict(),
);

export const telegramResetRequestSchema = z
  .object({
    email: z.string().trim().email().max(255),
  })
  .strict();

export const telegramResetConfirmSchema = z
  .object({
    email: z.string().trim().email().max(255),
    otp: z
      .string()
      .trim()
      .min(4)
      .max(16)
      .regex(/^[A-Za-z0-9]+$/, 'OTP must be alphanumeric.'),
    newPassword: z.string().min(8).max(128),
  })
  .strict();

export const createRoleSchema = z
  .object({
    roleName: z
      .string()
      .trim()
      .min(2)
      .max(128)
      .refine((val) => !hasControlChars(val), {
        message: 'Role name must not contain control characters.',
      }),
    permissionStrings: z.array(safePermissionStringSchema).max(200).default([]),
  })
  .strict();

export const replaceRoleGrantsSchema = z
  .object({
    grants: z
      .array(
        z
          .object({
            effect: z.enum(['ALLOW', 'DENY']),
            permissionTarget: safePermissionStringSchema,
            scopeTier: z
              .enum(['SELF', 'TEAM', 'DEPARTMENT', 'GROUP', 'BRANCH', 'TENANT'])
              .default('SELF'),
            conditionsJson: boundedRecordSchema.nullable().optional(),
          })
          .strict(),
      )
      .max(500),
  })
  .strict();

export const rbacEvaluateSchema = z
  .object({
    userId: z.string().uuid().optional(),
    permissionTarget: safePermissionStringSchema,
    requestedScope: z
      .enum(['SELF', 'TEAM', 'DEPARTMENT', 'GROUP', 'BRANCH', 'TENANT'])
      .default('TENANT'),
    fieldSensitivity: z.enum(['Basic', 'Personal', 'Sensitive']).optional(),
  })
  .strict();

export const createBreakGlassSchema = z
  .object({
    reason: z.string().trim().min(10).max(500),
    ttlMinutes: z.number().int().min(1).max(240),
    grantedScopes: z
      .array(
        safePermissionStringSchema.refine((scope) => !scope.includes('*'), {
          message:
            'Wildcard (*) scopes are forbidden in break-glass leases (ADM-15).',
        }),
      )
      .min(1)
      .max(32),
  })
  .strict();

export const revokeBreakGlassSchema = z
  .object({
    reason: z.string().trim().min(3).max(500).optional(),
  })
  .strict()
  .optional()
  .default({});

// --- Swagger DTOs (Strict OpenAPI 3.1 — ZERO bare `type: object` properties) ---

export class LoginRequestDto {
  @ApiProperty({ example: 'owner@jl-enterprise.local', maxLength: 255 })
  @IsEmail()
  @MaxLength(255)
  email!: string;

  @ApiProperty({ example: 'ChangeMe123!', minLength: 1, maxLength: 128 })
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  password!: string;

  @ApiPropertyOptional({ example: '123456', minLength: 6, maxLength: 8 })
  @IsOptional()
  @IsString()
  @MinLength(6)
  @MaxLength(8)
  @Matches(/^\d{6,8}$/, { message: 'totpCode must be 6 to 8 digits.' })
  totpCode?: string;
}

export class SwitchTenantRequestDto {
  @ApiProperty({
    example: '00000000-0000-0000-0000-000000000001',
    format: 'uuid',
  })
  @IsUUID()
  tenantId!: string;
}

export class TotpSetupRequestDto {
  @ApiPropertyOptional({
    example: 'ChangeMe123!',
    minLength: 1,
    maxLength: 128,
    description: 'Optional current password for step-up verification',
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  currentPassword?: string;
}

export class TotpVerifyRequestDto {
  @ApiProperty({ example: '123456', minLength: 6, maxLength: 8 })
  @IsString()
  @MinLength(6)
  @MaxLength(8)
  @Matches(/^\d{6,8}$/, { message: 'code must be 6 to 8 digits.' })
  code!: string;
}

export class TotpDisableRequestDto {
  @ApiProperty({ example: 'ChangeMe123!', minLength: 1, maxLength: 128 })
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  password!: string;

  @ApiProperty({ example: '123456', minLength: 6, maxLength: 8 })
  @IsString()
  @MinLength(6)
  @MaxLength(8)
  @Matches(/^\d{6,8}$/, { message: 'totpCode must be 6 to 8 digits.' })
  totpCode!: string;
}

export class TotpSetupResponseDto {
  @ApiProperty({ example: 'JBSWY3DPEHPK3PXP' })
  secret!: string;

  @ApiProperty({
    example: 'otpauth://totp/NEXHR:owner@jl-enterprise.local?secret=...',
  })
  otpauthUrl!: string;
}

export class TotpVerifyResponseDto {
  @ApiProperty({ example: true })
  enabled!: boolean;
}

export class TotpDisableResponseDto {
  @ApiProperty({ example: true })
  ok!: boolean;

  @ApiProperty({ example: false })
  enabled!: boolean;
}

export class WebAuthnEmailRequestDto {
  @ApiProperty({ example: 'owner@jl-enterprise.local', maxLength: 255 })
  @IsEmail()
  @MaxLength(255)
  email!: string;
}

// --- W3C WebAuthn Options & Verification DTOs ---

export class WebAuthnRpEntityDto {
  @ApiProperty({ example: 'NEXHR' })
  name!: string;

  @ApiPropertyOptional({ example: 'localhost' })
  id?: string;
}

export class WebAuthnUserEntityDto {
  @ApiProperty({ example: 'MDAwMDAwMDAtMDAwMC0wMDAwLTAwMDAtMDAwMDAwMDAwMDAx' })
  id!: string;

  @ApiProperty({ example: 'owner@jl-enterprise.local' })
  name!: string;

  @ApiProperty({ example: 'owner@jl-enterprise.local' })
  displayName!: string;
}

export class WebAuthnPubKeyCredParamDto {
  @ApiProperty({ example: -7 })
  alg!: number;

  @ApiProperty({ enum: ['public-key'], example: 'public-key' })
  type!: 'public-key';
}

export class WebAuthnCredentialDescriptorDto {
  @ApiProperty({ example: 'cred-id-base64url' })
  id!: string;

  @ApiProperty({ enum: ['public-key'], example: 'public-key' })
  type!: 'public-key';

  @ApiPropertyOptional({
    type: [String],
    enum: [...WEBAUTHN_TRANSPORTS],
    example: ['internal', 'hybrid'],
  })
  transports?: Array<(typeof WEBAUTHN_TRANSPORTS)[number]>;
}

export class WebAuthnAuthenticatorSelectionDto {
  @ApiPropertyOptional({
    enum: ['platform', 'cross-platform'],
    example: 'platform',
  })
  authenticatorAttachment?: 'platform' | 'cross-platform';

  @ApiPropertyOptional({ example: false })
  requireResidentKey?: boolean;

  @ApiPropertyOptional({
    enum: ['discouraged', 'preferred', 'required'],
    example: 'preferred',
  })
  residentKey?: 'discouraged' | 'preferred' | 'required';

  @ApiPropertyOptional({
    enum: ['discouraged', 'preferred', 'required'],
    example: 'required',
  })
  userVerification?: 'discouraged' | 'preferred' | 'required';
}

export class WebAuthnAuthenticationExtensionsClientInputsDto {
  @ApiPropertyOptional({ example: 'https://nexhr.io' })
  appid?: string;

  @ApiPropertyOptional({ example: true })
  credProps?: boolean;

  @ApiPropertyOptional({ example: false })
  hmacCreateSecret?: boolean;
}

export class WebAuthnCreationOptionsResponseDto {
  @ApiProperty({ type: () => WebAuthnRpEntityDto })
  rp!: WebAuthnRpEntityDto;

  @ApiProperty({ type: () => WebAuthnUserEntityDto })
  user!: WebAuthnUserEntityDto;

  @ApiProperty({ example: 'dGhpcy1pcy1hLWJhc2U2NHVybC1jaGFsbGVuZ2U' })
  challenge!: string;

  @ApiProperty({ type: () => [WebAuthnPubKeyCredParamDto] })
  pubKeyCredParams!: WebAuthnPubKeyCredParamDto[];

  @ApiPropertyOptional({ example: 60000 })
  timeout?: number;

  @ApiPropertyOptional({ type: () => [WebAuthnCredentialDescriptorDto] })
  excludeCredentials?: WebAuthnCredentialDescriptorDto[];

  @ApiPropertyOptional({ type: () => WebAuthnAuthenticatorSelectionDto })
  authenticatorSelection?: WebAuthnAuthenticatorSelectionDto;

  @ApiPropertyOptional({
    type: [String],
    enum: ['security-key', 'client-device', 'hybrid'],
  })
  hints?: Array<'security-key' | 'client-device' | 'hybrid'>;

  @ApiPropertyOptional({
    enum: ['none', 'indirect', 'direct', 'enterprise'],
    example: 'none',
  })
  attestation?: 'none' | 'indirect' | 'direct' | 'enterprise';

  @ApiPropertyOptional({ type: [String] })
  attestationFormats?: string[];

  @ApiPropertyOptional({
    type: () => WebAuthnAuthenticationExtensionsClientInputsDto,
  })
  extensions?: WebAuthnAuthenticationExtensionsClientInputsDto;
}

export class WebAuthnRequestOptionsResponseDto {
  @ApiProperty({ example: 'dGhpcy1pcy1hLWJhc2U2NHVybC1jaGFsbGVuZ2U' })
  challenge!: string;

  @ApiPropertyOptional({ example: 60000 })
  timeout?: number;

  @ApiPropertyOptional({ example: 'localhost' })
  rpId?: string;

  @ApiPropertyOptional({ type: () => [WebAuthnCredentialDescriptorDto] })
  allowCredentials?: WebAuthnCredentialDescriptorDto[];

  @ApiPropertyOptional({
    enum: ['discouraged', 'preferred', 'required'],
    example: 'required',
  })
  userVerification?: 'discouraged' | 'preferred' | 'required';

  @ApiPropertyOptional({
    type: [String],
    enum: ['security-key', 'client-device', 'hybrid'],
  })
  hints?: Array<'security-key' | 'client-device' | 'hybrid'>;

  @ApiPropertyOptional({
    type: () => WebAuthnAuthenticationExtensionsClientInputsDto,
  })
  extensions?: WebAuthnAuthenticationExtensionsClientInputsDto;
}

export class WebAuthnCredPropsOutputDto {
  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  rk?: boolean;
}

export class WebAuthnClientExtensionResultsDto {
  @ApiPropertyOptional({ example: false })
  @IsOptional()
  @IsBoolean()
  appid?: boolean;

  @ApiPropertyOptional({ type: () => WebAuthnCredPropsOutputDto })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => WebAuthnCredPropsOutputDto)
  credProps?: WebAuthnCredPropsOutputDto;

  @ApiPropertyOptional({ example: false })
  @IsOptional()
  @IsBoolean()
  hmacCreateSecret?: boolean;
}

export class WebAuthnAttestationInnerResponseDto {
  @ApiProperty({ example: 'eyJ0eXBlIjoid2ViYXV0aG4uY3JlYXRlIn0', maxLength: 16384 })
  @IsString()
  @MinLength(1)
  @MaxLength(16_384)
  clientDataJSON!: string;

  @ApiProperty({ example: 'o2NmbXRkbm9uZWdhdHRTdG10oGhhdXRoRGF0YVjE', maxLength: 65536 })
  @IsString()
  @MinLength(1)
  @MaxLength(65_536)
  attestationObject!: string;

  @ApiPropertyOptional({ example: 'SZYN5YgOjGh0NBcPZHZgW4_krrmihjLHmVzzuoMdl2M', maxLength: 16384 })
  @IsOptional()
  @IsString()
  @MaxLength(16_384)
  authenticatorData?: string;

  @ApiPropertyOptional({
    type: [String],
    enum: [...WEBAUTHN_TRANSPORTS],
    example: ['internal'],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsIn(WEBAUTHN_TRANSPORTS, { each: true })
  transports?: Array<(typeof WEBAUTHN_TRANSPORTS)[number]>;

  @ApiPropertyOptional({ example: -7 })
  @IsOptional()
  @IsInt()
  publicKeyAlgorithm?: number;

  @ApiPropertyOptional({ example: 'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE', maxLength: 4096 })
  @IsOptional()
  @IsString()
  @MaxLength(4096)
  publicKey?: string;
}

export class WebAuthnRegistrationResponsePayloadDto {
  @ApiProperty({ example: 'cred-id-base64url', maxLength: 1024 })
  @IsString()
  @MinLength(1)
  @MaxLength(1024)
  id!: string;

  @ApiProperty({ example: 'cred-id-base64url', maxLength: 1024 })
  @IsString()
  @MinLength(1)
  @MaxLength(1024)
  rawId!: string;

  @ApiProperty({ type: () => WebAuthnAttestationInnerResponseDto })
  @IsDefined()
  @IsObject()
  @ValidateNested()
  @Type(() => WebAuthnAttestationInnerResponseDto)
  response!: WebAuthnAttestationInnerResponseDto;

  @ApiPropertyOptional({
    enum: ['platform', 'cross-platform'],
    example: 'platform',
  })
  @IsOptional()
  @IsIn(['platform', 'cross-platform'])
  authenticatorAttachment?: 'platform' | 'cross-platform';

  @ApiPropertyOptional({ type: () => WebAuthnClientExtensionResultsDto })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => WebAuthnClientExtensionResultsDto)
  clientExtensionResults?: WebAuthnClientExtensionResultsDto;

  @ApiProperty({ enum: ['public-key'], example: 'public-key' })
  @IsIn(['public-key'])
  type!: 'public-key';
}

export class WebAuthnRegisterVerifyRequestDto {
  @ApiProperty({ type: () => WebAuthnRegistrationResponsePayloadDto })
  @IsDefined()
  @IsObject()
  @ValidateNested()
  @Type(() => WebAuthnRegistrationResponsePayloadDto)
  response!: WebAuthnRegistrationResponsePayloadDto;

  @ApiPropertyOptional({ example: 'MacBook Pro Touch ID', maxLength: 128 })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  deviceName?: string;
}

export class WebAuthnAssertionInnerResponseDto {
  @ApiProperty({ example: 'eyJ0eXBlIjoid2ViYXV0aG4uZ2V0In0', maxLength: 16384 })
  @IsString()
  @MinLength(1)
  @MaxLength(16_384)
  clientDataJSON!: string;

  @ApiProperty({ example: 'SZYN5YgOjGh0NBcPZHZgW4_krrmihjLHmVzzuoMdl2M', maxLength: 16384 })
  @IsString()
  @MinLength(1)
  @MaxLength(16_384)
  authenticatorData!: string;

  @ApiProperty({ example: 'MEUCIQDf1xK7bL1t...', maxLength: 4096 })
  @IsString()
  @MinLength(1)
  @MaxLength(4096)
  signature!: string;

  @ApiPropertyOptional({ example: 'MDAwMDAwMDAtMDAwMC0wMDAwLTAwMDAtMDAwMDAwMDAwMDAx', maxLength: 1024 })
  @IsOptional()
  @IsString()
  @MaxLength(1024)
  userHandle?: string;
}

export class WebAuthnAuthenticationResponsePayloadDto {
  @ApiProperty({ example: 'cred-id-base64url', maxLength: 1024 })
  @IsString()
  @MinLength(1)
  @MaxLength(1024)
  id!: string;

  @ApiProperty({ example: 'cred-id-base64url', maxLength: 1024 })
  @IsString()
  @MinLength(1)
  @MaxLength(1024)
  rawId!: string;

  @ApiProperty({ type: () => WebAuthnAssertionInnerResponseDto })
  @IsDefined()
  @IsObject()
  @ValidateNested()
  @Type(() => WebAuthnAssertionInnerResponseDto)
  response!: WebAuthnAssertionInnerResponseDto;

  @ApiPropertyOptional({
    enum: ['platform', 'cross-platform'],
    example: 'platform',
  })
  @IsOptional()
  @IsIn(['platform', 'cross-platform'])
  authenticatorAttachment?: 'platform' | 'cross-platform';

  @ApiPropertyOptional({ type: () => WebAuthnClientExtensionResultsDto })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => WebAuthnClientExtensionResultsDto)
  clientExtensionResults?: WebAuthnClientExtensionResultsDto;

  @ApiProperty({ enum: ['public-key'], example: 'public-key' })
  @IsIn(['public-key'])
  type!: 'public-key';
}

export class WebAuthnLoginVerifyRequestDto {
  @ApiProperty({ example: 'owner@jl-enterprise.local', maxLength: 255 })
  @IsEmail()
  @MaxLength(255)
  email!: string;

  @ApiProperty({ type: () => WebAuthnAuthenticationResponsePayloadDto })
  @IsDefined()
  @IsObject()
  @ValidateNested()
  @Type(() => WebAuthnAuthenticationResponsePayloadDto)
  response!: WebAuthnAuthenticationResponsePayloadDto;
}

export class WebAuthnVerifyResponseDto {
  @ApiProperty({ example: true })
  verified!: boolean;

  @ApiPropertyOptional({ example: 'cred-id-base64url' })
  credentialId?: string;
}

export class WebAuthnCredentialSummaryDto {
  @ApiProperty({ example: 'cred-id-base64url' })
  credentialId!: string;

  @ApiProperty({
    type: String,
    nullable: true,
    example: 'MacBook Pro Touch ID',
  })
  deviceName!: string | null;

  @ApiProperty({ type: [String], example: ['internal'] })
  transports!: string[];

  @ApiProperty({ example: '2026-12-24T00:00:00.000Z' })
  createdAt!: string;

  @ApiProperty({
    type: String,
    nullable: true,
    example: '2026-12-24T01:00:00.000Z',
  })
  lastUsedAt!: string | null;
}

export class TelegramResetRequestDto {
  @ApiProperty({ example: 'owner@jl-enterprise.local', maxLength: 255 })
  @IsEmail()
  @MaxLength(255)
  email!: string;
}

export class TelegramResetConfirmDto {
  @ApiProperty({ example: 'owner@jl-enterprise.local', maxLength: 255 })
  @IsEmail()
  @MaxLength(255)
  email!: string;

  @ApiProperty({ example: '123456', minLength: 4, maxLength: 16 })
  @IsString()
  @MinLength(4)
  @MaxLength(16)
  @Matches(/^[A-Za-z0-9]+$/, { message: 'OTP must be alphanumeric.' })
  otp!: string;

  @ApiProperty({
    example: 'NewStrongPassword123!',
    minLength: 8,
    maxLength: 128,
  })
  @IsString()
  @MinLength(8)
  @MaxLength(128)
  newPassword!: string;
}

export class OkResponseDto {
  @ApiProperty({ example: true })
  @IsBoolean()
  ok!: boolean;
}

export class MembershipSummaryDto {
  @ApiProperty({ example: '00000000-0000-0000-0000-000000000010' })
  membershipId!: string;

  @ApiProperty({ example: '00000000-0000-0000-0000-000000000001' })
  tenantId!: string;

  @ApiProperty({ example: 'JL Enterprise' })
  companyName!: string;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: 'សិប្បកម្ម ជេអិល',
  })
  khmerName!: string | null;

  @ApiProperty({ example: 'jl-enterprise' })
  domainSlug!: string;

  @ApiProperty({ example: true })
  isDefault!: boolean;

  @ApiProperty({ example: 'ACTIVE' })
  status!: string;
}

export class AuthUserDto {
  @ApiProperty({ example: '00000000-0000-0000-0000-000000000001' })
  userId!: string;

  @ApiProperty({ example: 'owner@jl-enterprise.local' })
  email!: string;

  @ApiProperty({ example: false })
  mfaEnabled!: boolean;

  @ApiProperty({ example: false })
  isSystemPrincipal!: boolean;

  @ApiProperty({ example: 'ACTIVE' })
  status!: string;
}

export class AuthScopeBindingsDto {
  @ApiPropertyOptional({ type: [String], format: 'uuid' })
  branchIds?: string[];

  @ApiPropertyOptional({ type: [String], format: 'uuid' })
  departmentIds?: string[];

  @ApiPropertyOptional({ example: false })
  includeSubDepts?: boolean;
}

export class AuthPiiTiersDto {
  @ApiProperty({ example: false })
  identityBanking!: boolean;

  @ApiProperty({ example: false })
  compensationPayroll!: boolean;
}

export class AuthSessionResponseDto {
  @ApiProperty({ type: () => AuthUserDto })
  user!: AuthUserDto;

  @ApiProperty({ example: 'a1b2c3d4...' })
  csrfToken!: string;

  @ApiProperty({
    type: String,
    nullable: true,
    example: '00000000-0000-0000-0000-000000000001',
  })
  activeTenantId!: string | null;

  @ApiProperty({ type: [String], example: ['OWNER'] })
  roleKeys!: string[];

  @ApiProperty({ type: [String], example: ['*:*', 'core-hr:employees:read'] })
  permissions!: string[];

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    description:
      'Map of permissionTarget to effective scope tier (SELF | TEAM | DEPARTMENT | GROUP | BRANCH | TENANT)',
  })
  scopeByTarget?: Record<string, string>;

  @ApiPropertyOptional({
    type: () => AuthScopeBindingsDto,
    nullable: true,
  })
  scopeBindings?: AuthScopeBindingsDto | null;

  @ApiPropertyOptional({ type: () => AuthPiiTiersDto })
  piiTiers?: AuthPiiTiersDto;

  @ApiPropertyOptional({ example: 1 })
  rbacVersion?: number;

  @ApiProperty({
    type: String,
    nullable: true,
    example: '00000000-0000-0000-0000-000000000099',
  })
  employeeId!: string | null;

  @ApiProperty({ type: () => [MembershipSummaryDto] })
  memberships!: MembershipSummaryDto[];
}

export class AuthMeUserResponseDto {
  @ApiProperty({ type: () => AuthUserDto })
  user!: AuthUserDto;

  @ApiProperty({
    type: String,
    nullable: true,
    example: '00000000-0000-0000-0000-000000000001',
  })
  activeTenantId!: string | null;

  @ApiProperty({ type: [String], example: ['OWNER'] })
  roleKeys!: string[];

  @ApiProperty({ type: [String], example: ['*:*', 'core-hr:employees:read'] })
  permissions!: string[];

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    description:
      'Map of permissionTarget to effective scope tier (SELF | TEAM | DEPARTMENT | GROUP | BRANCH | TENANT)',
  })
  scopeByTarget?: Record<string, string>;

  @ApiPropertyOptional({
    type: () => AuthScopeBindingsDto,
    nullable: true,
  })
  scopeBindings?: AuthScopeBindingsDto | null;

  @ApiPropertyOptional({ type: () => AuthPiiTiersDto })
  piiTiers?: AuthPiiTiersDto;

  @ApiPropertyOptional({ example: 1 })
  rbacVersion?: number;

  @ApiProperty({
    type: String,
    nullable: true,
    example: '00000000-0000-0000-0000-000000000099',
  })
  employeeId!: string | null;

  @ApiProperty({ type: () => [MembershipSummaryDto] })
  memberships!: MembershipSummaryDto[];

  @ApiPropertyOptional({
    type: () => UserPreferencesResponseDto,
    description: 'L4 global personal preferences synced across devices & tenants',
  })
  preferences?: UserPreferencesResponseDto;

  @ApiPropertyOptional({
    type: () => TenantBrandingHydrationDto,
    nullable: true,
    description:
      'Active tenant L1 branding, theme lock policy, asset URLs, and WCAG AA token bundle',
  })
  tenantBranding?: TenantBrandingHydrationDto | null;
}

export class AuthStatusResponseDto {
  @ApiProperty({ example: 'auth-iam' })
  module!: string;

  @ApiProperty({ example: 'ok' })
  status!: string;

  @ApiProperty({
    type: [String],
    example: [
      'lean-nest-auth-rtr',
      'webauthn-passkey',
      'dynamic-rbac-engine',
      'break-glass-jit',
    ],
  })
  subModules!: string[];

  @ApiProperty({ example: 'RS256', enum: ['RS256'] })
  tokenAlgorithm!: 'RS256';

  @ApiProperty({ example: 30 })
  refreshTtlDays!: number;

  @ApiProperty({ example: 240 })
  maxBreakGlassTtlMinutes!: number;
}

export class CreateRoleRequestDto {
  @ApiProperty({ example: 'HR_MANAGER', minLength: 2, maxLength: 128 })
  @IsString()
  @MinLength(2)
  @MaxLength(128)
  roleName!: string;

  @ApiProperty({
    type: [String],
    example: ['core-hr:employees:read', 'leave:requests:approve'],
  })
  @IsArray()
  @ArrayMaxSize(200)
  @IsString({ each: true })
  @MinLength(1, { each: true })
  @MaxLength(255, { each: true })
  permissionStrings!: string[];
}

export class RoleGrantItemDto {
  @ApiProperty({ enum: ['ALLOW', 'DENY'], example: 'ALLOW' })
  @IsIn(['ALLOW', 'DENY'])
  effect!: 'ALLOW' | 'DENY';

  @ApiProperty({ example: 'payroll:cycles:read', maxLength: 255 })
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  permissionTarget!: string;

  @ApiProperty({
    enum: ['SELF', 'TEAM', 'DEPARTMENT', 'GROUP', 'BRANCH', 'TENANT'],
    example: 'BRANCH',
  })
  @IsIn(['SELF', 'TEAM', 'DEPARTMENT', 'GROUP', 'BRANCH', 'TENANT'])
  scopeTier!: 'SELF' | 'TEAM' | 'DEPARTMENT' | 'GROUP' | 'BRANCH' | 'TENANT';

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    nullable: true,
    example: null,
  })
  @IsOptional()
  @IsObject()
  conditionsJson?: Record<string, unknown> | null;
}

export class ReplaceRoleGrantsRequestDto {
  @ApiProperty({ type: () => [RoleGrantItemDto] })
  @IsArray()
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => RoleGrantItemDto)
  grants!: RoleGrantItemDto[];
}

export class RoleGrantResponseDto extends RoleGrantItemDto {
  @ApiProperty({ example: '00000000-0000-0000-0000-000000000001' })
  grantId!: string;

  @ApiProperty({ example: '00000000-0000-0000-0000-000000000001' })
  tenantId!: string;

  @ApiProperty({ example: '00000000-0000-0000-0000-000000000001' })
  roleId!: string;

  @ApiProperty({ example: 1 })
  version!: number;
}

export class RoleResponseDto {
  @ApiProperty({ example: '00000000-0000-0000-0000-000000000001' })
  roleId!: string;

  @ApiProperty({ example: '00000000-0000-0000-0000-000000000001' })
  tenantId!: string;

  @ApiProperty({ example: 'HR_ADMIN' })
  roleName!: string;

  @ApiPropertyOptional({ type: String, nullable: true, example: 'អ្នកគ្រប់គ្រងធនធានមនុស្ស' })
  displayNameKh?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  descriptionEn?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  descriptionKh?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, example: '/employees' })
  landingRoute?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, example: 'HR_ADMIN' })
  presetKey?: string | null;

  @ApiProperty({ type: [String], example: ['core-hr:employees:read'] })
  permissionStrings!: string[];

  @ApiProperty({ type: () => [RoleGrantResponseDto] })
  grants!: RoleGrantResponseDto[];

  @ApiProperty({ example: 1 })
  roleVersion!: number;

  @ApiPropertyOptional({ example: 1 })
  version?: number;

  @ApiProperty({ example: false })
  isSystemDefault!: boolean;

  @ApiPropertyOptional({ example: 3 })
  assignedUserCount?: number;
}

export class RbacEvaluateRequestDto {
  @ApiPropertyOptional({
    example: '00000000-0000-0000-0000-000000000001',
    format: 'uuid',
  })
  @IsOptional()
  @IsUUID()
  userId?: string;

  @ApiProperty({ example: 'core-hr:employees:read', maxLength: 255 })
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  permissionTarget!: string;

  @ApiPropertyOptional({
    enum: ['SELF', 'TEAM', 'DEPARTMENT', 'GROUP', 'BRANCH', 'TENANT'],
    example: 'TENANT',
  })
  @IsOptional()
  @IsIn(['SELF', 'TEAM', 'DEPARTMENT', 'GROUP', 'BRANCH', 'TENANT'])
  requestedScope?: 'SELF' | 'TEAM' | 'DEPARTMENT' | 'GROUP' | 'BRANCH' | 'TENANT';

  @ApiPropertyOptional({
    enum: ['Basic', 'Personal', 'Sensitive'],
    example: 'Personal',
  })
  @IsOptional()
  @IsIn(['Basic', 'Personal', 'Sensitive'])
  fieldSensitivity?: 'Basic' | 'Personal' | 'Sensitive';
}

export class RbacEvaluateResponseDto {
  @ApiProperty({ example: true })
  allowed!: boolean;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    enum: ['SELF', 'TEAM', 'DEPARTMENT', 'GROUP', 'BRANCH', 'TENANT'],
  })
  effectiveScope!:
    | 'SELF'
    | 'TEAM'
    | 'DEPARTMENT'
    | 'GROUP'
    | 'BRANCH'
    | 'TENANT'
    | null;

  @ApiProperty({ example: 1 })
  roleVersion!: number;

  @ApiProperty({ example: 'ALLOWED' })
  decisionCode!: string;

  @ApiProperty({ type: [String] })
  matchedAllowGrantIds!: string[];

  @ApiProperty({ type: [String] })
  matchedDenyGrantIds!: string[];

  @ApiProperty({ type: [String] })
  evaluatedRoles!: string[];

  @ApiPropertyOptional({ type: [String] })
  matchedBreakGlassLeaseIds?: string[];

  @ApiPropertyOptional({ type: String })
  traceId?: string;
}

export class CreateBreakGlassRequestDto {
  @ApiProperty({
    example: 'Emergency payroll correction for period close.',
    minLength: 10,
    maxLength: 500,
  })
  @IsString()
  @MinLength(10)
  @MaxLength(500)
  reason!: string;

  @ApiProperty({ example: 60, minimum: 1, maximum: 240 })
  @IsInt()
  @Min(1)
  @Max(240)
  ttlMinutes!: number;

  @ApiProperty({ type: [String], example: ['payroll:cycles:approve'] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(32)
  @IsString({ each: true })
  @MinLength(1, { each: true })
  @MaxLength(255, { each: true })
  @Matches(/^[^*]+$/, {
    each: true,
    message:
      'Wildcard (*) scopes are forbidden in break-glass leases (ADM-15).',
  })
  grantedScopes!: string[];
}

export class RevokeBreakGlassRequestDto {
  @ApiPropertyOptional({
    example: 'Incident resolved ahead of schedule.',
    minLength: 3,
    maxLength: 500,
  })
  @IsOptional()
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason?: string;
}

export class BreakGlassLeaseResponseDto {
  @ApiProperty({ example: '00000000-0000-0000-0000-000000000001' })
  leaseId!: string;

  @ApiProperty({ example: '00000000-0000-0000-0000-000000000001' })
  tenantId!: string;

  @ApiProperty({ example: '00000000-0000-0000-0000-000000000002' })
  requesterUserId!: string;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: '00000000-0000-0000-0000-000000000003',
  })
  approverUserId!: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: null,
  })
  revokedByUserId?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: null,
  })
  revokedAt?: string | null;

  @ApiProperty({ example: 'Emergency payroll correction' })
  reason!: string;

  @ApiProperty({ example: 60 })
  ttlMinutes!: number;

  @ApiProperty({ type: [String] })
  grantedScopes!: string[];

  @ApiProperty({ enum: ['PENDING_APPROVAL', 'APPROVED', 'REVOKED'] })
  status!: 'PENDING_APPROVAL' | 'APPROVED' | 'REVOKED';

  @ApiProperty({ example: '2026-12-24T00:00:00.000Z' })
  expiresAt!: string;

  @ApiProperty({ example: '2026-12-23T23:00:00.000Z' })
  createdAt!: string;
}
