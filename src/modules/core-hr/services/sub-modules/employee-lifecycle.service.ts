import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import safeRegex from 'safe-regex2';
import { z, type ZodTypeAny } from 'zod';
import { FieldEncryptionService } from '../../../../core/crypto/field-encryption.service';
import {
  BulkItemStatus,
  MAX_BULK_ITEMS,
  buildBulkActionResponse,
  type BulkActionResponseDto,
  type BulkItemResultDto,
} from '../../../../common/dto/bulk-action.dto';
import type { ListEnvelope } from '../../../../common/dto/list-query.dto';
import {
  buildFacetBuckets,
  normalizeBilingualQuery,
} from '../../../../common/utils/bilingual-search.util';
import { buildUtf8BomCsv } from '../../../../common/utils/csv-export.util';
import {
  DEFAULT_MAX_XLSX_UPLOAD_BYTES,
  buildStyledExcelWorkbook,
  buildTwoSheetTemplateWorkbook,
  parseSpreadsheetUpload,
  type ExcelColumnDef,
  type ExcelColumnType,
  type TemplateColumnSpec,
} from '../../../../common/utils/excel-workbook.util';
import { assertUuidArray } from '../../../../common/utils/uuid.util';
import {
  BULK_EMPLOYEE_ACTIONS,
  CONTRACT_TYPES,
  CORE_HR_REPOSITORY,
  EMPLOYEE_STATUSES,
  LAST_OWNER_AUDIT_RECORDED,
  type BranchRecord,
  type BulkEmployeeActionValue,
  type ContractTypeValue,
  type ContractWithPriorTenureRecord,
  type CoreHrCustomFieldDefinitionRecord,
  type CsvImportAtomicRowInput,
  type DepartmentRecord,
  type EmployeeRecord,
  type EmployeeStatusValue,
  type ICoreHrRepository,
  type ListEmployeesQuery,
  type OffboardingBundleInput,
  type OffboardingBundleResult,
  type UpdateEmployeeInput,
  type UpsertEmployeeInput,
} from '../../data-access/interfaces/core-hr.repository.interface';
import {
  BiTemporalContractFdcService,
  FDC_MAX_CUMULATIVE_MONTHS,
  buildFdcAlertSummary,
  computeFdcDurationMonths,
  type DecryptedContractView,
  type FdcAlertSummary,
  type FdcTenureEvaluation,
  type InitialContractCommand,
} from './bitemporal-contract-fdc.service';
import { isValidCalendarIsoDate } from './migration-opening-balances.service';

export const EMPLOYEE_OFFBOARDED_EVENT = 'core-hr.employee.offboarded';

const MAX_CUSTOM_REGEX_LENGTH = 200;
export const MAX_CSV_IMPORT_BYTES = 2_000_000;
export const MAX_CSV_IMPORT_ROWS = 500;
const STRICT_SALARY_DECIMAL_RE = /^\d{1,12}(?:\.\d{1,4})?$/;
const CURRENCY_CODE_RE = /^[A-Za-z]{3,8}$/;
const MAX_CSV_SALARY_AMOUNT = 999_999_999_999.99;

export const REQUIRED_CSV_HEADERS = [
  'employeeCode',
  'fullNameKh',
  'fullNameEn',
  'gender',
  'hireDate',
  'branchCode',
  'departmentCode',
  'contractType',
  'validFrom',
  'validTo',
  'baseSalary',
  'salaryCurrency',
] as const;

export const EMPLOYEES_EXPORT_CSV_HEADERS = [
  'employeeCode',
  'fullNameEn',
  'fullNameKh',
  'status',
  'branchName',
  'departmentName',
  'hireDate',
  'terminationDate',
  'residencyStatus',
  'dependentsCount',
  'nssfId',
  'bankCode',
  'nationalIdMasked',
  'bankAccountMasked',
  'activeContractType',
  'payBasis',
  'baseSalary',
  'salaryCurrency',
  'fdcCumulativeMonths',
  'fdcCapAlert',
] as const;

export const OPENING_BALANCES_TEMPLATE_HEADERS = [
  'employeeCode',
  'openingWorkedDaysInSemester',
  'priorCumulativeFdcMonths',
  'priorFdcStartDate',
  'priorFdcGrossWagesTotal',
  'annualLeaveDays',
  'leaveAsOfDate',
] as const;

const KNOWN_BRANCH_CODE_ALIASES: Readonly<Record<string, string>> = {
  'JL-PP-HQ': 'JL Enterprise PP',
  'TS-PP-PN': 'Theasreyneth Prek Pnov',
  'TS-PV-NL': 'Theasreyneth Neak Loeung',
};

const VALID_CSV_GENDERS = new Map<string, string>([
  ['M', 'MALE'],
  ['MALE', 'MALE'],
  ['F', 'FEMALE'],
  ['FEMALE', 'FEMALE'],
  ['OTHER', 'OTHER'],
]);

export interface EmployeeOffboardedEventPayload {
  tenantId: string;
  employeeId: string;
  terminationDate: Date;
  departureReason: string;
  biometricWipeQueued: boolean;
  auditId: string;
}

export interface EmployeePiiClearanceOptions {
  /** Legacy combined flag: enables both Identity/Banking & Compensation/Payroll packs when granular flags are omitted. */
  includeSensitive?: boolean;
  /** Pack 2 — HR Identity & Banking (`nssfId`, `bankCode`, `nationalIdMasked`, `bankAccountMasked`, Personal customFields). */
  hasIdentityBankingPii?: boolean;
  /** Pack 3 — Compensation & Payroll (`baseSalary`, `salaryCurrency`, `opening6mWageHistory`, `devicePin`, Sensitive customFields). */
  hasCompensationPayrollPii?: boolean;
}

function resolvePiiPacks(options?: EmployeePiiClearanceOptions): {
  hasIdentityBankingPii: boolean;
  hasCompensationPayrollPii: boolean;
} {
  const legacyAll = options?.includeSensitive === true;
  const hasIdentityBankingPii = options?.hasIdentityBankingPii ?? legacyAll;
  const hasCompensationPayrollPii =
    options?.hasCompensationPayrollPii ?? legacyAll;
  return { hasIdentityBankingPii, hasCompensationPayrollPii };
}

export interface EmployeePublicView
  extends Omit<
    EmployeeRecord,
    'nationalIdEnc' | 'bankAccountEnc' | 'opening6mWageHistory' | 'devicePin'
  > {
  nationalIdMasked: string | null;
  bankAccountMasked: string | null;
  fdcAlert?: FdcAlertSummary;
}

export type SanitizedFdcTenureContract = Omit<
  ContractWithPriorTenureRecord,
  'baseSalaryEnc' | 'salaryCurrency' | 'priorFdcGrossWagesTotal'
> & {
  salaryCurrency: string | null;
  priorFdcGrossWagesTotal: number | null;
};

export interface EmployeeDetailView extends EmployeePublicView {
  opening6mWageHistory?: unknown | null;
  devicePin?: string | null;
  activeContract: DecryptedContractView | null;
  fdcTenure: Omit<FdcTenureEvaluation, 'contracts'> & {
    contracts: SanitizedFdcTenureContract[];
  };
}

export interface CreateEmployeeCommand extends UpsertEmployeeInput {
  initialContract?: InitialContractCommand | null;
}

export interface OrgTreeScopeFilter {
  effectiveScope: 'SELF' | 'GROUP' | 'BRANCH' | 'TENANT';
  actorUserId: string;
  actorEmployeeId: string | null;
  actorBranchId: string | null;
  actorDepartmentId: string | null;
}

export interface OrgTreeNode {
  employeeId: string;
  employeeCode: string;
  fullNameEn: string;
  fullNameKh: string;
  status: string;
  branchId: string;
  branchName: string;
  departmentId: string;
  deptName: string;
  managerId: string | null;
  fdcAlert: FdcAlertSummary | null;
  directReports: OrgTreeNode[];
}

export interface OrgTreeDepartmentNode {
  departmentId: string;
  deptName: string;
  costCenterCode: string | null;
  branchId: string | null;
  parentDeptId: string | null;
  employeeCount: number;
  employees: OrgTreeNode[];
  childDepartments: OrgTreeDepartmentNode[];
}

export interface OrgTreeBranchNode {
  branchId: string;
  branchName: string;
  isPilot: boolean;
  employeeCount: number;
  departments: OrgTreeDepartmentNode[];
}

export interface OrgTreeStatusSummary {
  totalCount: number;
  activeCount: number;
  probationCount: number;
  onLeaveCount: number;
  suspendedCount: number;
  terminatedCount: number;
  fdcWarningCount: number;
}

export interface OrgTreeResult extends OrgTreeStatusSummary {
  tenantId: string;
  summary: OrgTreeStatusSummary;
  branches: OrgTreeBranchNode[];
  nodes: OrgTreeNode[];
}

export interface ImportEmployeesCsvCommand {
  csvText?: string;
  fileBase64?: string;
  fileName?: string;
  dryRun?: boolean;
}

export interface CsvImportRowPreview {
  rowNumber: number;
  employeeCode: string;
  fullNameKh: string;
  fullNameEn: string;
  gender: string | null;
  hireDate: string;
  branchCode: string;
  departmentCode: string;
  resolvedBranchId: string | null;
  resolvedDepartmentId: string | null;
  contractType: string;
  validFrom: string;
  validTo: string | null;
  baseSalary: string;
  salaryCurrency: string;
  computedFdcMonths: number;
  valid: boolean;
  errors: string[];
}

export interface ImportEmployeesCsvResult {
  dryRun: boolean;
  valid: boolean;
  totalRows: number;
  validRows: number;
  invalidRows: number;
  createdCount: number;
  auditId: string | null;
  rows: CsvImportRowPreview[];
}

export interface BulkEmployeesActionCommand {
  tenantId: string;
  ids: string[];
  action: BulkEmployeeActionValue;
  targetStatus?: EmployeeStatusValue;
  targetBranchId?: string;
  targetDepartmentId?: string;
  reason?: string;
  rbac: OrgTreeScopeFilter;
}

function isEmployeeInScope(
  rbac: OrgTreeScopeFilter,
  employee: Pick<
    EmployeeRecord,
    'employeeId' | 'userId' | 'branchId' | 'departmentId'
  >,
): boolean {
  if (rbac.effectiveScope === 'TENANT') {
    return true;
  }
  if (rbac.effectiveScope === 'BRANCH') {
    return (
      Boolean(rbac.actorBranchId) && employee.branchId === rbac.actorBranchId
    );
  }
  if (rbac.effectiveScope === 'GROUP') {
    return (
      Boolean(rbac.actorDepartmentId) &&
      employee.departmentId === rbac.actorDepartmentId
    );
  }
  const matchesEmployee =
    Boolean(rbac.actorEmployeeId) &&
    employee.employeeId === rbac.actorEmployeeId;
  const matchesUser =
    Boolean(rbac.actorUserId) &&
    Boolean(employee.userId) &&
    employee.userId === rbac.actorUserId;
  return matchesEmployee || matchesUser;
}

function formatIsoDateOnly(value: Date | null | undefined): string {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) {
    return '';
  }
  return value.toISOString().slice(0, 10);
}

function maskTail(
  value: string | null | undefined,
  visibleChars = 4,
): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length <= visibleChars) {
    return '*'.repeat(trimmed.length);
  }
  return `${'*'.repeat(Math.max(4, trimmed.length - visibleChars))}${trimmed.slice(-visibleChars)}`;
}

function slugifyCode(value: string): string {
  return value
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function compileSafeRegex(pattern: string): RegExp {
  if (pattern.length > MAX_CUSTOM_REGEX_LENGTH) {
    throw new BadRequestException(
      `Custom-field regex exceeds ${MAX_CUSTOM_REGEX_LENGTH} characters.`,
    );
  }
  let compiled: RegExp;
  try {
    compiled = new RegExp(pattern);
  } catch (err) {
    throw new BadRequestException(
      `Invalid custom-field regex: ${err instanceof Error ? err.message : 'syntax error'}.`,
    );
  }
  if (!safeRegex(pattern)) {
    throw new BadRequestException(
      'Unsafe custom-field regex rejected to prevent ReDoS.',
    );
  }
  return compiled;
}

function buildCustomFieldZodSchema(
  definitions: ReadonlyArray<CoreHrCustomFieldDefinitionRecord>,
): z.ZodObject<Record<string, ZodTypeAny>> {
  const shape: Record<string, ZodTypeAny> = {};
  for (const def of definitions) {
    const rules = def.validationJson ?? {};
    const minRule = rules.min ?? rules.minLength;
    const maxRule = rules.max ?? rules.maxLength;
    let fieldSchema: ZodTypeAny;

    switch (def.dataType) {
      case 'STRING': {
        let s = z.string();
        if (minRule !== undefined) s = s.min(minRule);
        if (maxRule !== undefined) s = s.max(maxRule);
        if (rules.pattern) s = s.regex(compileSafeRegex(rules.pattern));
        fieldSchema = s;
        break;
      }
      case 'NUMBER': {
        let n = z.number().finite();
        if (minRule !== undefined) n = n.min(minRule);
        if (maxRule !== undefined) n = n.max(maxRule);
        fieldSchema = n;
        break;
      }
      case 'BOOLEAN':
        fieldSchema = z.boolean();
        break;
      case 'DATE':
        fieldSchema = z
          .string()
          .datetime({ offset: true })
          .or(z.string().refine(isValidCalendarIsoDate, 'Expected YYYY-MM-DD'));
        break;
      case 'ENUM': {
        const values = rules.enumValues ?? [];
        fieldSchema =
          values.length === 0
            ? z.never()
            : z.enum([values[0], ...values.slice(1)]);
        break;
      }
      case 'ARRAY': {
        let arr = z.array(z.unknown());
        if (minRule !== undefined) arr = arr.min(minRule);
        if (maxRule !== undefined) arr = arr.max(maxRule);
        fieldSchema = arr;
        break;
      }
      default:
        fieldSchema = z.unknown();
    }

    if (!rules.required) {
      fieldSchema = fieldSchema.optional().nullable();
    }
    shape[def.fieldKey] = fieldSchema;
  }

  return z.object(shape).strict();
}

function filterCustomFieldsByClearance(
  customFields: unknown,
  definitions: ReadonlyArray<CoreHrCustomFieldDefinitionRecord>,
  clearance: {
    hasIdentityBankingPii: boolean;
    hasCompensationPayrollPii: boolean;
  },
): Record<string, unknown> | null {
  if (
    customFields === null ||
    customFields === undefined ||
    typeof customFields !== 'object' ||
    Array.isArray(customFields)
  ) {
    return null;
  }

  const record = customFields as Record<string, unknown>;
  if (
    clearance.hasIdentityBankingPii &&
    clearance.hasCompensationPayrollPii
  ) {
    return { ...record };
  }

  const sensitivityByKey = new Map<string, string>(
    definitions.map((d) => [d.fieldKey, d.sensitivity]),
  );

  const filtered: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    const tier = sensitivityByKey.get(key) ?? 'Personal';
    if (tier === 'Basic') {
      filtered[key] = value;
    } else if (tier === 'Personal' && clearance.hasIdentityBankingPii) {
      filtered[key] = value;
    } else if (tier === 'Sensitive' && clearance.hasCompensationPayrollPii) {
      filtered[key] = value;
    }
  }
  return filtered;
}

function resolveBranchByCode(
  rawCode: string,
  branches: ReadonlyArray<BranchRecord>,
): BranchRecord | null {
  const trimmed = rawCode.trim();
  if (!trimmed) return null;
  const upper = trimmed.toUpperCase();
  const slug = slugifyCode(trimmed);
  const aliasTarget = KNOWN_BRANCH_CODE_ALIASES[upper]?.toUpperCase();

  for (const b of branches) {
    if (
      b.branchId.toLowerCase() === trimmed.toLowerCase() ||
      b.branchName.trim().toUpperCase() === upper ||
      slugifyCode(b.branchName) === slug ||
      (aliasTarget && b.branchName.trim().toUpperCase() === aliasTarget)
    ) {
      return b;
    }
  }
  return null;
}

function resolveDepartmentByCode(
  rawCode: string,
  branchId: string | null,
  departments: ReadonlyArray<DepartmentRecord>,
): DepartmentRecord | null {
  const trimmed = rawCode.trim();
  if (!trimmed) return null;
  const upper = trimmed.toUpperCase();
  const slug = slugifyCode(trimmed);

  const matches = departments.filter((d) => {
    const cc = d.costCenterCode?.trim().toUpperCase();
    const ccStripped = cc?.startsWith('CC-') ? cc.slice(3) : cc;
    return (
      d.departmentId.toLowerCase() === trimmed.toLowerCase() ||
      (cc !== undefined && cc === upper) ||
      (ccStripped !== undefined && ccStripped === upper) ||
      d.deptName.trim().toUpperCase() === upper ||
      slugifyCode(d.deptName) === slug
    );
  });

  if (matches.length === 0) return null;
  if (branchId) {
    const exactBranch = matches.find((d) => d.branchId === branchId);
    if (exactBranch) return exactBranch;
    const globalDept = matches.find((d) => d.branchId === null);
    if (globalDept) return globalDept;
  }
  return matches[0];
}

function coerceCsvCustomFieldValue(
  raw: string,
  dataType: string,
): unknown {
  const trimmed = raw.trim();
  if (dataType === 'NUMBER') {
    const n = Number(trimmed);
    return Number.isNaN(n) ? raw : n;
  }
  if (dataType === 'BOOLEAN') {
    if (trimmed.toLowerCase() === 'true' || trimmed === '1') return true;
    if (trimmed.toLowerCase() === 'false' || trimmed === '0') return false;
    return raw;
  }
  if (dataType === 'ARRAY') {
    try {
      return JSON.parse(trimmed) as unknown;
    } catch {
      return trimmed
        .split(';')
        .map((s) => s.trim())
        .filter(Boolean);
    }
  }
  return trimmed;
}

@Injectable()
export class EmployeeLifecycleService {
  constructor(
    @Inject(CORE_HR_REPOSITORY)
    private readonly repository: ICoreHrRepository,
    private readonly eventEmitter: EventEmitter2,
    private readonly fieldEncryption: FieldEncryptionService,
    private readonly biTemporalContractFdc: BiTemporalContractFdcService,
  ) {}

  private encryptPiiField(
    tenantId: string,
    column: 'national_id_enc' | 'bank_account_enc',
    value: string | null | undefined,
  ): string | null | undefined {
    if (value === undefined) return undefined;
    if (value === null || value === '') return null;
    const aad = FieldEncryptionService.formatAad(tenantId, 'employees', column);

    if (this.fieldEncryption.isEncrypted(value)) {
      if (value.startsWith('v2:')) {
        try {
          this.fieldEncryption.decrypt(value, aad);
          return value;
        } catch {
          // Malformed or mismatched-AAD user input starting with v2: -> encrypt as plaintext
          return this.fieldEncryption.encrypt(value, aad);
        }
      }
      // Upgrade valid v1: ciphertext to AAD-bound v2:; encrypt bogus v1:a:b:c user input as plaintext
      try {
        const plain = this.fieldEncryption.decrypt(value);
        return this.fieldEncryption.encrypt(plain, aad);
      } catch {
        return this.fieldEncryption.encrypt(value, aad);
      }
    }

    return this.fieldEncryption.encrypt(value, aad);
  }

  private decryptToMask(
    tenantId: string,
    column: 'national_id_enc' | 'bank_account_enc',
    value: string | null | undefined,
  ): string | null {
    if (!value) return null;
    const aad = FieldEncryptionService.formatAad(tenantId, 'employees', column);
    try {
      const plaintext = this.fieldEncryption.decrypt(value, aad);
      return maskTail(plaintext, 4);
    } catch {
      return '****';
    }
  }

  private toPublicView(
    row: EmployeeRecord,
    options?: EmployeePiiClearanceOptions & {
      fdcAlert?: FdcAlertSummary;
      definitions?: ReadonlyArray<CoreHrCustomFieldDefinitionRecord>;
    },
  ): EmployeePublicView {
    const {
      nationalIdEnc,
      bankAccountEnc,
      nssfId,
      bankCode,
      opening6mWageHistory: _opening6mWageHistory,
      devicePin: _devicePin,
      customFields,
      ...rest
    } = row;

    const clearance = resolvePiiPacks(options);
    const sanitizedCustomFields = filterCustomFieldsByClearance(
      customFields,
      options?.definitions ?? [],
      clearance,
    );

    return {
      ...rest,
      nssfId: clearance.hasIdentityBankingPii ? nssfId : null,
      bankCode: clearance.hasIdentityBankingPii ? bankCode : null,
      customFields: sanitizedCustomFields,
      nationalIdMasked: clearance.hasIdentityBankingPii
        ? this.decryptToMask(row.tenantId, 'national_id_enc', nationalIdEnc)
        : null,
      bankAccountMasked: clearance.hasIdentityBankingPii
        ? this.decryptToMask(row.tenantId, 'bank_account_enc', bankAccountEnc)
        : null,
      ...(options?.fdcAlert !== undefined
        ? { fdcAlert: options.fdcAlert }
        : {}),
    };
  }

  async toEmployeePublicView(
    row: EmployeeRecord,
    options?: EmployeePiiClearanceOptions & { fdcAlert?: FdcAlertSummary },
  ): Promise<EmployeePublicView> {
    const definitions =
      (await this.repository.listCustomFieldDefinitions(
        row.tenantId,
        'employees',
      )) ?? [];
    return this.toPublicView(row, {
      fdcAlert: options?.fdcAlert,
      definitions,
      includeSensitive: options?.includeSensitive,
      hasIdentityBankingPii: options?.hasIdentityBankingPii,
      hasCompensationPayrollPii: options?.hasCompensationPayrollPii,
    });
  }

  private async verifyUserMembershipIfLinked(
    tenantId: string,
    userId: string | null | undefined,
  ): Promise<void> {
    if (!userId) return;
    const hasMembership = await this.repository.hasActiveTenantMembership(
      tenantId,
      userId,
    );
    if (!hasMembership) {
      throw new BadRequestException(
        `User ${userId} does not have an active membership in tenant ${tenantId}.`,
      );
    }
  }

  private async validateCustomFieldsForWrite(
    tenantId: string,
    customFields: Record<string, unknown> | null | undefined,
    mode: 'create' | 'update',
  ): Promise<{
    validated: Record<string, unknown> | null | undefined;
    definitions: CoreHrCustomFieldDefinitionRecord[];
  }> {
    const definitions =
      (await this.repository.listCustomFieldDefinitions(
        tenantId,
        'employees',
      )) ?? [];

    if (customFields === undefined) {
      if (mode === 'create') {
        const missingRequired = definitions.filter(
          (d) => d.validationJson?.required === true,
        );
        if (missingRequired.length > 0) {
          throw new BadRequestException({
            message: 'Missing required employee customFields.',
            errors: missingRequired.map((d) => ({
              field: `customFields.${d.fieldKey}`,
              code: 'custom_field_required',
              message: `Custom field "${d.fieldKey}" is required.`,
            })),
          });
        }
      }
      return { validated: undefined, definitions };
    }

    if (customFields === null) {
      const missingRequired = definitions.filter(
        (d) => d.validationJson?.required === true,
      );
      if (missingRequired.length > 0) {
        throw new BadRequestException({
          message: 'Cannot clear customFields when required custom fields exist.',
          errors: missingRequired.map((d) => ({
            field: `customFields.${d.fieldKey}`,
            code: 'custom_field_required',
            message: `Custom field "${d.fieldKey}" is required.`,
          })),
        });
      }
      return { validated: null, definitions };
    }

    const schema = buildCustomFieldZodSchema(definitions);
    const parsed = schema.safeParse(customFields);
    if (!parsed.success) {
      throw new BadRequestException({
        message: 'Custom-field validation failed against tenant schema.',
        errors: parsed.error.issues.map((issue) => ({
          field: `customFields.${issue.path.join('.')}`,
          code: issue.code,
          message: issue.message,
        })),
      });
    }

    return { validated: parsed.data, definitions };
  }

  private async validateOrgPlacementAndManager(params: {
    tenantId: string;
    employeeId?: string;
    branchId: string;
    departmentId: string;
    managerId?: string | null;
    checkBranchAndDept: boolean;
    checkManager: boolean;
  }): Promise<void> {
    if (params.checkBranchAndDept) {
      const [branch, dept] = await Promise.all([
        this.repository.findBranchById(params.tenantId, params.branchId),
        this.repository.findDepartmentById(
          params.tenantId,
          params.departmentId,
        ),
      ]);
      if (!branch) {
        throw new BadRequestException(
          `Branch ${params.branchId} not found in active tenant.`,
        );
      }
      if (!dept) {
        throw new BadRequestException(
          `Department ${params.departmentId} not found in active tenant.`,
        );
      }
      if (dept.branchId !== null && dept.branchId !== params.branchId) {
        throw new BadRequestException(
          `Department ${params.departmentId} belongs to branch ${dept.branchId}, which does not match employee branch ${params.branchId}.`,
        );
      }
    }

    if (params.checkManager && params.managerId) {
      if (params.employeeId && params.managerId === params.employeeId) {
        throw new BadRequestException(
          'Employee cannot be their own manager (self-parenting cycle detected).',
        );
      }

      const manager = await this.repository.findEmployeeById(
        params.tenantId,
        params.managerId,
      );
      if (!manager) {
        throw new BadRequestException(
          `Manager ${params.managerId} not found in active tenant.`,
        );
      }
      if (manager.status === 'TERMINATED') {
        throw new BadRequestException(
          `Cannot assign TERMINATED employee ${params.managerId} as manager.`,
        );
      }

      if (params.employeeId || manager.managerId) {
        const visited = new Set<string>(
          params.employeeId
            ? [params.employeeId, params.managerId]
            : [params.managerId],
        );
        if (manager.managerId && visited.has(manager.managerId)) {
          throw new BadRequestException(
            'Circular reporting line detected: managerId creates an ancestor cycle.',
          );
        }

        if (manager.managerId) {
          const allEmployees =
            (await this.repository.listEmployees(params.tenantId, {})) ?? [];
          const empById = new Map(
            allEmployees.map((e) => [e.employeeId, e]),
          );
          let cursor: string | null = manager.managerId;
          while (cursor) {
            if (visited.has(cursor)) {
              throw new BadRequestException(
                'Circular reporting line detected: managerId creates an ancestor cycle.',
              );
            }
            visited.add(cursor);
            cursor = empById.get(cursor)?.managerId ?? null;
          }
        }
      }
    }
  }

  async listEmployees(
    tenantId: string,
    query: ListEmployeesQuery,
    options?: EmployeePiiClearanceOptions,
  ): Promise<EmployeePublicView[]> {
    const [rows, definitions] = await Promise.all([
      this.repository.listEmployees(tenantId, query),
      this.repository.listCustomFieldDefinitions(tenantId, 'employees'),
    ]);
    if (rows.length === 0) {
      return [];
    }

    const clearance = resolvePiiPacks(options);

    // Batch-fetch contracts in a single query to avoid N+1 on /employees.
    const employeeIds = rows.map((r) => r.employeeId);
    const allContracts = await this.repository.listContractsByEmployeeIds(
      tenantId,
      employeeIds,
    );
    const contractsByEmp = new Map<string, ContractWithPriorTenureRecord[]>();
    for (const contract of allContracts) {
      const list = contractsByEmp.get(contract.employeeId);
      if (list) {
        list.push(contract);
      } else {
        contractsByEmp.set(contract.employeeId, [contract]);
      }
    }

    return rows.map((row) =>
      this.toPublicView(row, {
        fdcAlert: buildFdcAlertSummary(
          contractsByEmp.get(row.employeeId) ?? [],
        ),
        definitions: definitions ?? [],
        ...clearance,
      }),
    );
  }

  async listEmployeesPage(
    tenantId: string,
    query: ListEmployeesQuery,
    options?: EmployeePiiClearanceOptions,
  ): Promise<ListEnvelope<EmployeePublicView>> {
    const clearance = resolvePiiPacks(options);
    const limit = Math.min(200, Math.max(1, query.limit ?? 25));
    const needsFdcEvaluation = Boolean(query.fdcAlert || query.includeFacets);

    let preloadedContractsByEmp: Map<
      string,
      ContractWithPriorTenureRecord[]
    > | null = null;
    let fdcAlertFacets: Array<{ value: string; count: number }> | undefined;
    let effectiveQuery: ListEmployeesQuery = { ...query, limit };

    const definitionsPromise = this.repository.listCustomFieldDefinitions(
      tenantId,
      'employees',
    );

    if (needsFdcEvaluation) {
      const { fdcAlert: _fdcAlert, ...baseQueryWithoutFdc } = query;
      const baseEmployees = await this.repository.listEmployees(
        tenantId,
        baseQueryWithoutFdc,
      );
      const candidateIds = baseEmployees.map((r) => r.employeeId);
      const contracts =
        candidateIds.length > 0
          ? await this.repository.listContractsByEmployeeIds(
              tenantId,
              candidateIds,
            )
          : [];

      const byEmp = new Map<string, ContractWithPriorTenureRecord[]>();
      for (const contract of contracts) {
        const list = byEmp.get(contract.employeeId);
        if (list) {
          list.push(contract);
        } else {
          byEmp.set(contract.employeeId, [contract]);
        }
      }
      preloadedContractsByEmp = byEmp;

      const alertBucketInputs: Array<{ value: string; count: number }> = [];
      const matchedEmployeeIds: string[] = [];

      for (const emp of baseEmployees) {
        const summary = buildFdcAlertSummary(byEmp.get(emp.employeeId) ?? []);
        const alertKey = summary.fdcCapAlert ?? 'NONE';
        alertBucketInputs.push({ value: alertKey, count: 1 });
        if (!query.fdcAlert || alertKey === query.fdcAlert) {
          matchedEmployeeIds.push(emp.employeeId);
        }
      }

      if (query.includeFacets) {
        fdcAlertFacets = buildFacetBuckets(alertBucketInputs);
      }

      if (query.fdcAlert) {
        effectiveQuery = {
          ...effectiveQuery,
          employeeIds:
            query.employeeIds !== undefined
              ? matchedEmployeeIds.filter((id) =>
                  query.employeeIds!.includes(id),
                )
              : matchedEmployeeIds,
        };
      }
    }

    const [page, definitions] = await Promise.all([
      this.repository.listEmployeesPage
        ? this.repository.listEmployeesPage(tenantId, effectiveQuery)
        : this.repository
            .listEmployees(tenantId, effectiveQuery)
            .then((allRows) => {
              const sliced = allRows.slice(0, limit);
              return {
                items: sliced,
                pageInfo: {
                  nextCursor: null,
                  hasNextPage: allRows.length > limit,
                  limit,
                  total: allRows.length,
                },
                ...(query.includeFacets
                  ? {
                      facets: {
                        status: buildFacetBuckets(
                          allRows.map((r) => ({ value: r.status, count: 1 })),
                        ),
                        branchId: buildFacetBuckets(
                          allRows.map((r) => ({ value: r.branchId, count: 1 })),
                        ),
                        departmentId: buildFacetBuckets(
                          allRows.map((r) => ({
                            value: r.departmentId,
                            count: 1,
                          })),
                        ),
                        ...(fdcAlertFacets
                          ? { fdcAlert: fdcAlertFacets }
                          : {}),
                      },
                    }
                  : {}),
              };
            }),
      definitionsPromise,
    ]);

    const mergedFacets =
      page.facets || fdcAlertFacets
        ? {
            ...(page.facets ?? {}),
            ...(fdcAlertFacets ? { fdcAlert: fdcAlertFacets } : {}),
          }
        : undefined;

    if (page.items.length === 0) {
      return {
        items: [],
        pageInfo: page.pageInfo,
        ...(mergedFacets ? { facets: mergedFacets } : {}),
      };
    }

    let contractsByEmp: Map<string, ContractWithPriorTenureRecord[]>;
    if (preloadedContractsByEmp) {
      contractsByEmp = preloadedContractsByEmp;
    } else {
      const employeeIds = page.items.map((r) => r.employeeId);
      const allContracts = await this.repository.listContractsByEmployeeIds(
        tenantId,
        employeeIds,
      );
      contractsByEmp = new Map<string, ContractWithPriorTenureRecord[]>();
      for (const contract of allContracts) {
        const list = contractsByEmp.get(contract.employeeId);
        if (list) {
          list.push(contract);
        } else {
          contractsByEmp.set(contract.employeeId, [contract]);
        }
      }
    }

    return {
      items: page.items.map((row) =>
        this.toPublicView(row, {
          fdcAlert: buildFdcAlertSummary(
            contractsByEmp.get(row.employeeId) ?? [],
          ),
          definitions: definitions ?? [],
          ...clearance,
        }),
      ),
      pageInfo: page.pageInfo,
      ...(mergedFacets ? { facets: mergedFacets } : {}),
    };
  }

  async getEmployeeById(
    tenantId: string,
    employeeId: string,
    options?: EmployeePiiClearanceOptions,
  ): Promise<EmployeeDetailView> {
    const [row, definitions] = await Promise.all([
      this.repository.findEmployeeById(tenantId, employeeId),
      this.repository.listCustomFieldDefinitions(tenantId, 'employees'),
    ]);
    if (!row) {
      throw new NotFoundException(`Employee ${employeeId} not found`);
    }

    const clearance = resolvePiiPacks(options);

    const [contracts, fdcTenure] = await Promise.all([
      this.biTemporalContractFdc.listContracts(tenantId, employeeId, {
        includeSalary: clearance.hasCompensationPayrollPii,
      }),
      this.biTemporalContractFdc.evaluateFdcTenure(tenantId, employeeId),
    ]);

    const activeContract =
      contracts.find((c) => c.status === 'RUNNING') ?? contracts[0] ?? null;

    const base = this.toPublicView(row, {
      fdcAlert: {
        totalCumulativeFdcMonths: fdcTenure.totalCumulativeFdcMonths,
        remainingMonths: fdcTenure.remainingMonths,
        fdcCapAlert: fdcTenure.fdcCapAlert,
        tacitUdcConversionPending: fdcTenure.tacitUdcConversionPending,
      },
      definitions: definitions ?? [],
      ...clearance,
    });

    const sanitizedFdcTenure: EmployeeDetailView['fdcTenure'] = {
      ...fdcTenure,
      contracts: fdcTenure.contracts.map((contract) => {
        const {
          baseSalaryEnc: _baseSalaryEnc,
          salaryCurrency,
          priorFdcGrossWagesTotal,
          ...safeContract
        } = contract;
        return {
          ...safeContract,
          salaryCurrency: clearance.hasCompensationPayrollPii
            ? salaryCurrency
            : null,
          priorFdcGrossWagesTotal: clearance.hasCompensationPayrollPii
            ? priorFdcGrossWagesTotal
            : null,
        };
      }),
    };

    if (clearance.hasCompensationPayrollPii) {
      return {
        ...base,
        opening6mWageHistory: row.opening6mWageHistory,
        devicePin: row.devicePin,
        activeContract,
        fdcTenure: sanitizedFdcTenure,
      };
    }

    return {
      ...base,
      activeContract,
      fdcTenure: sanitizedFdcTenure,
    };
  }

  async createEmployee(
    input: CreateEmployeeCommand,
  ): Promise<EmployeePublicView> {
    await this.verifyUserMembershipIfLinked(input.tenantId, input.userId);
    await this.validateOrgPlacementAndManager({
      tenantId: input.tenantId,
      employeeId: input.employeeId,
      branchId: input.branchId,
      departmentId: input.departmentId,
      managerId: input.managerId ?? null,
      checkBranchAndDept: true,
      checkManager: Boolean(input.managerId),
    });

    const { validated: validatedCustomFields, definitions } =
      await this.validateCustomFieldsForWrite(
        input.tenantId,
        input.customFields,
        'create',
      );

    const { initialContract, actorUserId, ...employeeData } = input;
    const preparedEmployee: UpsertEmployeeInput = {
      ...employeeData,
      customFields: validatedCustomFields,
      nationalIdEnc: this.encryptPiiField(
        input.tenantId,
        'national_id_enc',
        input.nationalIdEnc,
      ),
      bankAccountEnc: this.encryptPiiField(
        input.tenantId,
        'bank_account_enc',
        input.bankAccountEnc,
      ),
    };

    if (initialContract) {
      const preparedContract =
        this.biTemporalContractFdc.prepareInitialContractInput(
          input.tenantId,
          initialContract,
        );
      const atomicResult =
        await this.repository.createEmployeeWithContractAtomic({
          employee: preparedEmployee,
          initialContract: preparedContract,
        });
      if (actorUserId && actorUserId.trim().length > 0) {
        await this.repository.writeAuditLog?.({
          tenantId: input.tenantId,
          actorUserId: actorUserId.trim(),
          actorKind: 'HUMAN',
          action: 'EMPLOYEE_CREATED',
          entityType: 'Employee',
          entityId: atomicResult.employee.employeeId,
          summaryEn: `Created employee ${atomicResult.employee.employeeCode} with initial ${atomicResult.contract.contractType} contract`,
          summaryKh: `បានបង្កើតបុគ្គលិក ${atomicResult.employee.employeeCode} និងកិច្ចសន្យាដំបូង`,
          beforeAfterJson: {
            after: {
              employeeId: atomicResult.employee.employeeId,
              employeeCode: atomicResult.employee.employeeCode,
              branchId: atomicResult.employee.branchId,
              departmentId: atomicResult.employee.departmentId,
              managerId: atomicResult.employee.managerId,
              status: atomicResult.employee.status,
              hireDate: atomicResult.employee.hireDate.toISOString(),
              initialContractId: atomicResult.contract.contractId,
              initialContractType: atomicResult.contract.contractType,
              hasNationalId: Boolean(atomicResult.employee.nationalIdEnc),
              hasBankAccount: Boolean(atomicResult.employee.bankAccountEnc),
            },
          },
        });
      }
      return this.toPublicView(atomicResult.employee, {
        fdcAlert: buildFdcAlertSummary([atomicResult.contract]),
        definitions,
        includeSensitive: true,
      });
    }

    const created = await this.repository.createEmployee(preparedEmployee);
    if (actorUserId && actorUserId.trim().length > 0) {
      await this.repository.writeAuditLog?.({
        tenantId: input.tenantId,
        actorUserId: actorUserId.trim(),
        actorKind: 'HUMAN',
        action: 'EMPLOYEE_CREATED',
        entityType: 'Employee',
        entityId: created.employeeId,
        summaryEn: `Created employee ${created.employeeCode} (${created.fullNameEn})`,
        summaryKh: `បានបង្កើតបុគ្គលិក ${created.employeeCode}`,
        beforeAfterJson: {
          after: {
            employeeId: created.employeeId,
            employeeCode: created.employeeCode,
            branchId: created.branchId,
            departmentId: created.departmentId,
            managerId: created.managerId,
            status: created.status,
            hireDate: created.hireDate.toISOString(),
            hasInitialContract: false,
            hasNationalId: Boolean(created.nationalIdEnc),
            hasBankAccount: Boolean(created.bankAccountEnc),
          },
        },
      });
    }
    return this.toPublicView(created, {
      definitions,
      includeSensitive: true,
    });
  }

  async updateEmployee(
    tenantId: string,
    employeeId: string,
    input: UpdateEmployeeInput,
  ): Promise<EmployeePublicView> {
    const { actorUserId, ...updateFields } = input;
    const existing = await this.repository.findEmployeeById(
      tenantId,
      employeeId,
    );
    if (!existing) {
      throw new NotFoundException(`Employee ${employeeId} not found`);
    }

    if (
      updateFields.status === 'TERMINATED' &&
      existing.status !== 'TERMINATED'
    ) {
      throw new BadRequestException(
        'Use POST /employees/:id/offboard to terminate an employee so contracts, sessions, biometric enrollments, and WORM audit logs are processed atomically.',
      );
    }

    if (updateFields.userId !== undefined) {
      await this.verifyUserMembershipIfLinked(tenantId, updateFields.userId);
    }

    const nextBranchId = updateFields.branchId ?? existing.branchId;
    const nextDepartmentId = updateFields.departmentId ?? existing.departmentId;
    const shouldCheckBranchDept =
      updateFields.branchId !== undefined ||
      updateFields.departmentId !== undefined;
    const shouldCheckManager =
      updateFields.managerId !== undefined && updateFields.managerId !== null;

    if (shouldCheckBranchDept || shouldCheckManager) {
      await this.validateOrgPlacementAndManager({
        tenantId,
        employeeId,
        branchId: nextBranchId,
        departmentId: nextDepartmentId,
        managerId:
          updateFields.managerId === undefined
            ? existing.managerId
            : updateFields.managerId,
        checkBranchAndDept: shouldCheckBranchDept,
        checkManager: shouldCheckManager,
      });
    }

    const { validated: validatedCustomFields, definitions } =
      await this.validateCustomFieldsForWrite(
        tenantId,
        updateFields.customFields,
        'update',
      );

    const updated = await this.repository.updateEmployee(tenantId, employeeId, {
      ...updateFields,
      customFields: validatedCustomFields,
      nationalIdEnc: this.encryptPiiField(
        tenantId,
        'national_id_enc',
        updateFields.nationalIdEnc,
      ),
      bankAccountEnc: this.encryptPiiField(
        tenantId,
        'bank_account_enc',
        updateFields.bankAccountEnc,
      ),
    });

    if (actorUserId && actorUserId.trim().length > 0) {
      await this.repository.writeAuditLog?.({
        tenantId,
        actorUserId: actorUserId.trim(),
        actorKind: 'HUMAN',
        action: 'EMPLOYEE_UPDATED',
        entityType: 'Employee',
        entityId: updated.employeeId,
        summaryEn: `Updated employee ${updated.employeeCode} (${updated.fullNameEn})`,
        summaryKh: `បានកែប្រែព័ត៌មានបុគ្គលិក ${updated.employeeCode}`,
        beforeAfterJson: {
          before: {
            branchId: existing.branchId,
            departmentId: existing.departmentId,
            managerId: existing.managerId,
            userId: existing.userId,
            fullNameEn: existing.fullNameEn,
            fullNameKh: existing.fullNameKh,
            status: existing.status,
            dependentsCount: existing.dependentsCount,
            residencyStatus: existing.residencyStatus,
            enableSalaryTax: existing.enableSalaryTax,
            enableSeniority: existing.enableSeniority,
            payGroupId: existing.payGroupId,
          },
          after: {
            branchId: updated.branchId,
            departmentId: updated.departmentId,
            managerId: updated.managerId,
            userId: updated.userId,
            fullNameEn: updated.fullNameEn,
            fullNameKh: updated.fullNameKh,
            status: updated.status,
            dependentsCount: updated.dependentsCount,
            residencyStatus: updated.residencyStatus,
            enableSalaryTax: updated.enableSalaryTax,
            enableSeniority: updated.enableSeniority,
            payGroupId: updated.payGroupId,
            piiRotated: {
              nationalId: updateFields.nationalIdEnc !== undefined,
              bankAccount: updateFields.bankAccountEnc !== undefined,
              devicePin: updateFields.devicePin !== undefined,
            },
          },
        },
      });
    }

    return this.toPublicView(updated, {
      definitions,
      includeSensitive: true,
    });
  }

  async upsertEmployee(input: UpsertEmployeeInput): Promise<EmployeeRecord> {
    await this.verifyUserMembershipIfLinked(input.tenantId, input.userId);
    await this.validateOrgPlacementAndManager({
      tenantId: input.tenantId,
      employeeId: input.employeeId,
      branchId: input.branchId,
      departmentId: input.departmentId,
      managerId: input.managerId ?? null,
      checkBranchAndDept: true,
      checkManager: Boolean(input.managerId),
    });

    const { validated: validatedCustomFields } =
      await this.validateCustomFieldsForWrite(
        input.tenantId,
        input.customFields,
        'create',
      );

    return this.repository.upsertEmployee({
      ...input,
      customFields: validatedCustomFields,
      nationalIdEnc: this.encryptPiiField(
        input.tenantId,
        'national_id_enc',
        input.nationalIdEnc,
      ),
      bankAccountEnc: this.encryptPiiField(
        input.tenantId,
        'bank_account_enc',
        input.bankAccountEnc,
      ),
    });
  }

  /**
   * Builds hierarchical Org Tree (`PEO-08`: Branches -> Departments -> Manager/Direct-Report nodes)
   * plus actor-scoped status summary counts (`activeCount`, `probationCount`,
   * `terminatedCount`, `fdcWarningCount`) — strictly bounded to caller RBAC scope (`CHR-02`).
   */
  async getOrgTree(
    tenantId: string,
    scope: OrgTreeScopeFilter,
    q?: string,
  ): Promise<OrgTreeResult> {
    const [allBranches, allDepartments, allEmployees] = await Promise.all([
      this.repository.listBranches(tenantId),
      this.repository.listDepartments(tenantId),
      this.repository.listEmployees(tenantId, {}),
    ]);

    // CHR-02: Scope visible employees FIRST so KPI summary counts NEVER leak out-of-scope tenant totals.
    const scopedEmployees = allEmployees.filter((emp) => {
      if (scope.effectiveScope === 'TENANT') return true;
      if (scope.effectiveScope === 'BRANCH') {
        return (
          Boolean(scope.actorBranchId) && emp.branchId === scope.actorBranchId
        );
      }
      if (scope.effectiveScope === 'GROUP') {
        return (
          Boolean(scope.actorDepartmentId) &&
          emp.departmentId === scope.actorDepartmentId
        );
      }
      // SELF: employee + direct reports of self
      const isSelf =
        (Boolean(scope.actorEmployeeId) &&
          emp.employeeId === scope.actorEmployeeId) ||
        emp.userId === scope.actorUserId;
      const isDirectReport =
        Boolean(scope.actorEmployeeId) &&
        emp.managerId === scope.actorEmployeeId;
      return isSelf || isDirectReport;
    });

    const scopedContracts =
      scopedEmployees.length > 0
        ? await this.repository.listContractsByEmployeeIds(
            tenantId,
            scopedEmployees.map((e) => e.employeeId),
          )
        : [];

    const contractsByEmp = new Map<string, ContractWithPriorTenureRecord[]>();
    for (const c of scopedContracts) {
      const arr = contractsByEmp.get(c.employeeId);
      if (arr) {
        arr.push(c);
      } else {
        contractsByEmp.set(c.employeeId, [c]);
      }
    }

    const fdcAlertByEmp = new Map<string, FdcAlertSummary>();
    let activeCount = 0;
    let probationCount = 0;
    let onLeaveCount = 0;
    let suspendedCount = 0;
    let terminatedCount = 0;
    let fdcWarningCount = 0;

    for (const emp of scopedEmployees) {
      const alert = buildFdcAlertSummary(
        contractsByEmp.get(emp.employeeId) ?? [],
      );
      fdcAlertByEmp.set(emp.employeeId, alert);

      switch (emp.status) {
        case 'ACTIVE':
          activeCount += 1;
          break;
        case 'PROBATION':
          probationCount += 1;
          break;
        case 'ON_LEAVE':
          onLeaveCount += 1;
          break;
        case 'SUSPENDED':
          suspendedCount += 1;
          break;
        case 'TERMINATED':
          terminatedCount += 1;
          break;
        default:
          break;
      }

      if (emp.status !== 'TERMINATED' && alert.fdcCapAlert !== null) {
        fdcWarningCount += 1;
      }
    }

    const summary: OrgTreeStatusSummary = {
      totalCount: scopedEmployees.length,
      activeCount,
      probationCount,
      onLeaveCount,
      suspendedCount,
      terminatedCount,
      fdcWarningCount,
    };

    const normalizedQ = normalizeBilingualQuery(q)?.toLowerCase();
    let visibleEmployees = scopedEmployees;
    if (normalizedQ) {
      const empById = new Map(
        scopedEmployees.map((emp) => [emp.employeeId, emp]),
      );
      const matchedIds = new Set<string>();
      for (const emp of scopedEmployees) {
        const matches =
          emp.employeeCode.normalize('NFC').toLowerCase().includes(normalizedQ) ||
          emp.fullNameEn.normalize('NFC').toLowerCase().includes(normalizedQ) ||
          emp.fullNameKh.normalize('NFC').toLowerCase().includes(normalizedQ);
        if (matches) {
          matchedIds.add(emp.employeeId);
          // Preserve ancestor chain so matched employees remain anchored in the org hierarchy
          let cursor = emp.managerId;
          const seen = new Set<string>([emp.employeeId]);
          while (cursor && !seen.has(cursor)) {
            seen.add(cursor);
            const mgr = empById.get(cursor);
            if (!mgr) break;
            matchedIds.add(mgr.employeeId);
            cursor = mgr.managerId;
          }
        }
      }
      visibleEmployees = scopedEmployees.filter((emp) =>
        matchedIds.has(emp.employeeId),
      );
    }

    const visibleBranchIds = new Set<string>(
      visibleEmployees.map((e) => e.branchId),
    );
    if (
      !normalizedQ &&
      scope.effectiveScope === 'BRANCH' &&
      scope.actorBranchId
    ) {
      visibleBranchIds.add(scope.actorBranchId);
    }

    const visibleBranches =
      scope.effectiveScope === 'TENANT' && !normalizedQ
        ? allBranches
        : allBranches.filter((b) => visibleBranchIds.has(b.branchId));

    const branchNameById = new Map(
      allBranches.map((b) => [b.branchId, b.branchName]),
    );
    const deptNameById = new Map(
      allDepartments.map((d) => [d.departmentId, d.deptName]),
    );

    const buildEmployeeForest = (
      pool: ReadonlyArray<EmployeeRecord>,
    ): OrgTreeNode[] => {
      const poolIds = new Set(pool.map((e) => e.employeeId));
      const childrenByManager = new Map<string, EmployeeRecord[]>();
      const roots: EmployeeRecord[] = [];

      for (const emp of pool) {
        if (
          emp.managerId &&
          emp.managerId !== emp.employeeId &&
          poolIds.has(emp.managerId)
        ) {
          const list = childrenByManager.get(emp.managerId);
          if (list) {
            list.push(emp);
          } else {
            childrenByManager.set(emp.managerId, [emp]);
          }
        } else {
          roots.push(emp);
        }
      }

      const visited = new Set<string>();
      const toNode = (emp: EmployeeRecord): OrgTreeNode => {
        visited.add(emp.employeeId);
        const rawChildren = childrenByManager.get(emp.employeeId) ?? [];
        const directReports = rawChildren
          .filter((child) => !visited.has(child.employeeId))
          .map(toNode);

        return {
          employeeId: emp.employeeId,
          employeeCode: emp.employeeCode,
          fullNameEn: emp.fullNameEn,
          fullNameKh: emp.fullNameKh,
          status: emp.status,
          branchId: emp.branchId,
          branchName: branchNameById.get(emp.branchId) ?? '',
          departmentId: emp.departmentId,
          deptName: deptNameById.get(emp.departmentId) ?? '',
          managerId: emp.managerId,
          fdcAlert: fdcAlertByEmp.get(emp.employeeId) ?? null,
          directReports,
        };
      };

      const tree = roots.map(toNode);
      // Recover any cycle-orphaned nodes defensively so zero employees disappear
      for (const emp of pool) {
        if (!visited.has(emp.employeeId)) {
          tree.push(toNode(emp));
        }
      }
      return tree;
    };

    const topLevelNodes = buildEmployeeForest(visibleEmployees);

    const branchNodes: OrgTreeBranchNode[] = visibleBranches.map((branch) => {
      const branchEmployees = visibleEmployees.filter(
        (e) => e.branchId === branch.branchId,
      );
      const empDeckByDept = new Map<string, EmployeeRecord[]>();
      for (const emp of branchEmployees) {
        const arr = empDeckByDept.get(emp.departmentId);
        if (arr) {
          arr.push(emp);
        } else {
          empDeckByDept.set(emp.departmentId, [emp]);
        }
      }

      const branchDepts = allDepartments.filter((dept) => {
        if (
          scope.effectiveScope === 'GROUP' &&
          dept.departmentId !== scope.actorDepartmentId
        ) {
          return false;
        }
        if (
          scope.effectiveScope === 'SELF' &&
          !empDeckByDept.has(dept.departmentId)
        ) {
          return false;
        }
        return (
          dept.branchId === branch.branchId ||
          (dept.branchId === null && empDeckByDept.has(dept.departmentId))
        );
      });

      const deptIds = new Set(branchDepts.map((d) => d.departmentId));
      const childDeptsByParent = new Map<string, DepartmentRecord[]>();
      const rootDepts: DepartmentRecord[] = [];

      for (const dept of branchDepts) {
        if (
          dept.parentDeptId &&
          dept.parentDeptId !== dept.departmentId &&
          deptIds.has(dept.parentDeptId)
        ) {
          const list = childDeptsByParent.get(dept.parentDeptId);
          if (list) {
            list.push(dept);
          } else {
            childDeptsByParent.set(dept.parentDeptId, [dept]);
          }
        } else {
          rootDepts.push(dept);
        }
      }

      const visitedDepts = new Set<string>();
      const toDeptNode = (dept: DepartmentRecord): OrgTreeDepartmentNode => {
        visitedDepts.add(dept.departmentId);
        const deptEmps = empDeckByDept.get(dept.departmentId) ?? [];
        const childDepartments = (
          childDeptsByParent.get(dept.departmentId) ?? []
        )
          .filter((child) => !visitedDepts.has(child.departmentId))
          .map(toDeptNode);

        return {
          departmentId: dept.departmentId,
          deptName: dept.deptName,
          costCenterCode: dept.costCenterCode,
          branchId: dept.branchId,
          parentDeptId: dept.parentDeptId,
          employeeCount: deptEmps.length,
          employees: buildEmployeeForest(deptEmps),
          childDepartments,
        };
      };

      const departmentsTree = rootDepts.map(toDeptNode);
      for (const dept of branchDepts) {
        if (!visitedDepts.has(dept.departmentId)) {
          departmentsTree.push(toDeptNode(dept));
        }
      }

      return {
        branchId: branch.branchId,
        branchName: branch.branchName,
        isPilot: branch.isPilot,
        employeeCount: branchEmployees.length,
        departments: departmentsTree,
      };
    });

    return {
      tenantId,
      ...summary,
      summary,
      branches: branchNodes,
      nodes: topLevelNodes,
    };
  }

  private async prepareEmployeesExportRows(
    tenantId: string,
    query: ListEmployeesQuery,
    options?: EmployeePiiClearanceOptions,
  ): Promise<{
    hasIdentityBankingPii: boolean;
    hasCompensationPayrollPii: boolean;
    rows: Array<{
      employeeCode: string;
      fullNameEn: string;
      fullNameKh: string;
      status: string;
      branchName: string;
      departmentName: string;
      hireDate: string;
      terminationDate: string;
      residencyStatus: string;
      dependentsCount: number;
      nssfId: string;
      bankCode: string;
      nationalIdMasked: string;
      bankAccountMasked: string;
      activeContractType: string;
      payBasis: string;
      baseSalary: string;
      salaryCurrency: string;
      fdcCumulativeMonths: number;
      fdcCapAlert: string;
    }>;
  }> {
    const { hasIdentityBankingPii, hasCompensationPayrollPii } =
      resolvePiiPacks(options);
    const { fdcAlert: fdcAlertFilter, ...repoQuery } = query;

    const [rawEmployees, branches, departments] = await Promise.all([
      this.repository.listEmployees(tenantId, repoQuery),
      this.repository.listBranches(tenantId),
      this.repository.listDepartments(tenantId),
    ]);

    const tenantEmployees = (rawEmployees ?? []).filter(
      (emp) => emp.tenantId === tenantId,
    );

    const allContracts =
      tenantEmployees.length > 0
        ? await this.repository.listContractsByEmployeeIds(
            tenantId,
            tenantEmployees.map((e) => e.employeeId),
          )
        : [];

    const contractsByEmp = new Map<string, ContractWithPriorTenureRecord[]>();
    for (const contract of allContracts) {
      const list = contractsByEmp.get(contract.employeeId);
      if (list) {
        list.push(contract);
      } else {
        contractsByEmp.set(contract.employeeId, [contract]);
      }
    }

    const branchNameById = new Map(
      (branches ?? []).map((b) => [b.branchId, b.branchName]),
    );
    const deptNameById = new Map(
      (departments ?? []).map((d) => [d.departmentId, d.deptName]),
    );

    const filtered = fdcAlertFilter
      ? tenantEmployees.filter((emp) => {
          const alert = buildFdcAlertSummary(
            contractsByEmp.get(emp.employeeId) ?? [],
          );
          return (alert.fdcCapAlert ?? 'NONE') === fdcAlertFilter;
        })
      : tenantEmployees;

    const sortDir = query.sortDir === 'desc' ? -1 : 1;
    const sortBy = query.sortBy ?? 'employeeCode';
    const sorted = [...filtered].sort((a, b) => {
      let cmp = 0;
      switch (sortBy) {
        case 'hireDate':
          cmp = a.hireDate.getTime() - b.hireDate.getTime();
          break;
        case 'createdAt':
          cmp = a.createdAt.getTime() - b.createdAt.getTime();
          break;
        case 'fullNameEn':
          cmp = a.fullNameEn.localeCompare(b.fullNameEn);
          break;
        case 'fullNameKh':
          cmp = a.fullNameKh.localeCompare(b.fullNameKh);
          break;
        case 'status':
          cmp = a.status.localeCompare(b.status);
          break;
        case 'employeeCode':
        default:
          cmp = a.employeeCode.localeCompare(b.employeeCode);
          break;
      }
      if (cmp !== 0) return cmp * sortDir;
      return a.employeeId.localeCompare(b.employeeId) * sortDir;
    });

    const salaryAad = FieldEncryptionService.formatAad(
      tenantId,
      'employment_contracts',
      'base_salary_enc',
    );

    const rows = sorted.map((emp) => {
      const empContracts = contractsByEmp.get(emp.employeeId) ?? [];
      const activeContract =
        empContracts.find(
          (c) => c.status === 'RUNNING' || c.status === 'ACTIVE',
        ) ??
        empContracts[0] ??
        null;
      const fdcAlert = buildFdcAlertSummary(empContracts);

      let decryptedSalary = '';
      if (hasCompensationPayrollPii && activeContract) {
        try {
          decryptedSalary = this.fieldEncryption.decrypt(
            activeContract.baseSalaryEnc,
            salaryAad,
          );
        } catch {
          decryptedSalary = '****';
        }
      }

      return {
        employeeCode: emp.employeeCode,
        fullNameEn: emp.fullNameEn,
        fullNameKh: emp.fullNameKh,
        status: emp.status,
        branchName: branchNameById.get(emp.branchId) ?? '',
        departmentName: deptNameById.get(emp.departmentId) ?? '',
        hireDate: formatIsoDateOnly(emp.hireDate),
        terminationDate: formatIsoDateOnly(emp.terminationDate),
        residencyStatus: emp.residencyStatus,
        dependentsCount: emp.dependentsCount,
        nssfId: hasIdentityBankingPii ? (emp.nssfId ?? '') : '',
        bankCode: hasIdentityBankingPii ? (emp.bankCode ?? '') : '',
        nationalIdMasked: hasIdentityBankingPii
          ? (this.decryptToMask(
              emp.tenantId,
              'national_id_enc',
              emp.nationalIdEnc,
            ) ?? '')
          : '',
        bankAccountMasked: hasIdentityBankingPii
          ? (this.decryptToMask(
              emp.tenantId,
              'bank_account_enc',
              emp.bankAccountEnc,
            ) ?? '')
          : '',
        activeContractType: activeContract?.contractType ?? '',
        payBasis: activeContract?.payBasis ?? '',
        baseSalary: decryptedSalary,
        salaryCurrency: hasCompensationPayrollPii
          ? (activeContract?.salaryCurrency ?? '')
          : '',
        fdcCumulativeMonths: fdcAlert.totalCumulativeFdcMonths,
        fdcCapAlert: fdcAlert.fdcCapAlert ?? '',
      };
    });

    return { hasIdentityBankingPii, hasCompensationPayrollPii, rows };
  }

  async exportEmployeesCsv(
    tenantId: string,
    query: ListEmployeesQuery,
    options?: EmployeePiiClearanceOptions,
  ): Promise<string> {
    const { rows } = await this.prepareEmployeesExportRows(
      tenantId,
      query,
      options,
    );

    const csvRows = rows.map((row) => [
      row.employeeCode,
      row.fullNameEn,
      row.fullNameKh,
      row.status,
      row.branchName,
      row.departmentName,
      row.hireDate,
      row.terminationDate,
      row.residencyStatus,
      row.dependentsCount,
      row.nssfId,
      row.bankCode,
      row.nationalIdMasked,
      row.bankAccountMasked,
      row.activeContractType,
      row.payBasis,
      row.baseSalary,
      row.salaryCurrency,
      row.fdcCumulativeMonths,
      row.fdcCapAlert,
    ]);

    return buildUtf8BomCsv(EMPLOYEES_EXPORT_CSV_HEADERS, csvRows);
  }

  async exportEmployeesXlsx(
    tenantId: string,
    query: ListEmployeesQuery,
    options?: EmployeePiiClearanceOptions,
  ): Promise<Buffer> {
    const { hasIdentityBankingPii, hasCompensationPayrollPii, rows } =
      await this.prepareEmployeesExportRows(tenantId, query, options);

    let salaryColType: ExcelColumnType = 'text';
    if (hasCompensationPayrollPii) {
      const currencies = new Set(
        rows
          .map((r) => r.salaryCurrency.trim().toUpperCase())
          .filter((c) => c.length > 0),
      );
      if (currencies.size === 1 && currencies.has('KHR')) {
        salaryColType = 'currency_khr';
      } else if (currencies.size <= 1 && (currencies.size === 0 || currencies.has('USD'))) {
        salaryColType = 'currency_usd';
      } else {
        salaryColType = 'decimal';
      }
    }

    const columns: readonly ExcelColumnDef[] = [
      { key: 'employeeCode', header: 'Employee Code', type: 'text' },
      { key: 'fullNameEn', header: 'Full Name (EN)', type: 'text' },
      { key: 'fullNameKh', header: 'ឈ្មោះ (KH)', type: 'text' },
      { key: 'status', header: 'Status', type: 'text', align: 'center' },
      { key: 'branchName', header: 'Branch', type: 'text' },
      { key: 'departmentName', header: 'Department', type: 'text' },
      { key: 'hireDate', header: 'Hire Date', type: 'date' },
      { key: 'terminationDate', header: 'Termination Date', type: 'date' },
      {
        key: 'residencyStatus',
        header: 'Residency',
        type: 'text',
        align: 'center',
      },
      { key: 'dependentsCount', header: 'Dependents', type: 'integer' },
      { key: 'nssfId', header: 'NSSF ID', type: 'text' },
      { key: 'bankCode', header: 'Bank Code', type: 'text', align: 'center' },
      {
        key: 'nationalIdMasked',
        header: 'National ID (Masked)',
        type: 'text',
      },
      {
        key: 'bankAccountMasked',
        header: 'Bank Account (Masked)',
        type: 'text',
      },
      {
        key: 'activeContractType',
        header: 'Contract Type',
        type: 'text',
        align: 'center',
      },
      { key: 'payBasis', header: 'Pay Basis', type: 'text' },
      { key: 'baseSalary', header: 'Base Salary', type: salaryColType },
      {
        key: 'salaryCurrency',
        header: 'Currency',
        type: 'text',
        align: 'center',
      },
      {
        key: 'fdcCumulativeMonths',
        header: 'FDC Months',
        type: 'decimal',
      },
      {
        key: 'fdcCapAlert',
        header: 'FDC Cap Alert',
        type: 'text',
        align: 'center',
      },
    ];

    const exportSubtitle =
      hasIdentityBankingPii && hasCompensationPayrollPii
        ? 'RBAC-Scoped Employee Directory (Authorized Compensation & Masked PII)'
        : hasCompensationPayrollPii
          ? 'RBAC-Scoped Employee Directory (Authorized Compensation; Identity & Banking Masked)'
          : hasIdentityBankingPii
            ? 'RBAC-Scoped Employee Directory (Authorized Identity & Banking; Compensation Masked)'
            : 'RBAC-Scoped Employee Directory (PII & Compensation Masked)';

    return buildStyledExcelWorkbook({
      sheetName: 'Employees',
      title: 'NEXHR Employee Directory',
      subtitle: exportSubtitle,
      columns,
      rows,
    });
  }

  getEmployeesImportTemplateCsv(): string {
    return buildUtf8BomCsv(REQUIRED_CSV_HEADERS, [
      [
        'EMP-0101',
        'សុខ ដារ៉ា',
        'Sok Dara',
        'M',
        '2026-01-15',
        'JL-PP-HQ',
        'CC-PRODUCTION',
        'FDC',
        '2026-01-15',
        '2026-12-31',
        '450.00',
        'USD',
      ],
    ]);
  }

  getEmployeesImportTemplateXlsx(): Promise<Buffer> {
    const columns: readonly TemplateColumnSpec[] = [
      {
        key: 'employeeCode',
        header: 'employeeCode',
        type: 'text',
        required: true,
        formatHint: '1-64 chars (e.g. EMP-0101)',
        descriptionEn: 'Unique employee code within the active tenant.',
        descriptionKh: 'លេខកូដសម្គាល់បុគ្គលិកតែមួយគត់ក្នុងស្ថាប័ន។',
      },
      {
        key: 'fullNameKh',
        header: 'fullNameKh',
        type: 'text',
        required: true,
        formatHint: '1-200 chars (Khmer Unicode)',
        descriptionEn: 'Legal full name in Khmer script.',
        descriptionKh: 'គោត្តនាម និងនាមផ្លូវការជាភាសាខ្មែរ។',
      },
      {
        key: 'fullNameEn',
        header: 'fullNameEn',
        type: 'text',
        required: true,
        formatHint: '1-200 chars (Latin)',
        descriptionEn: 'Legal full name in English / Latin script.',
        descriptionKh: 'គោត្តនាម និងនាមជាអក្សរឡាតាំង (អង់គ្លេស)។',
      },
      {
        key: 'gender',
        header: 'gender',
        type: 'text',
        align: 'center',
        required: false,
        formatHint: 'MALE, FEMALE, OTHER (or M, F)',
        allowedValues: ['MALE', 'FEMALE', 'OTHER'],
        descriptionEn:
          'Employee gender (optional; accepts MALE, FEMALE, OTHER, M, or F).',
        descriptionKh:
          'ភេទរបស់បុគ្គលិក (ជាជម្រើស៖ MALE, FEMALE, OTHER ឬ M, F)។',
      },
      {
        key: 'hireDate',
        header: 'hireDate',
        type: 'date',
        required: true,
        formatHint: 'YYYY-MM-DD',
        descriptionEn: 'Official hire date in ISO calendar format (YYYY-MM-DD).',
        descriptionKh: 'ថ្ងៃខែឆ្នាំចូលបម្រើការងារតាមទម្រង់ YYYY-MM-DD។',
      },
      {
        key: 'branchCode',
        header: 'branchCode',
        type: 'text',
        required: true,
        formatHint: 'Branch code, name, or UUID',
        descriptionEn:
          'Target branch code, exact branch name, or branch UUID in the active tenant.',
        descriptionKh: 'លេខកូដសាខា ឈ្មោះសាខា ឬ UUID សាខាក្នុងស្ថាប័ន។',
      },
      {
        key: 'departmentCode',
        header: 'departmentCode',
        type: 'text',
        required: true,
        formatHint: 'Cost center code, name, or UUID',
        descriptionEn:
          'Target department cost center code, exact department name, or UUID belonging to the branch.',
        descriptionKh: 'លេខកូដផ្នែក ឈ្មោះផ្នែក ឬ UUID ផ្នែកដែលស្ថិតក្រោមសាខា។',
      },
      {
        key: 'contractType',
        header: 'contractType',
        type: 'text',
        align: 'center',
        required: true,
        formatHint: 'FDC or UDC',
        allowedValues: ['FDC', 'UDC'],
        descriptionEn:
          'Initial contract type: Fixed-Duration (FDC) or Undetermined-Duration (UDC).',
        descriptionKh:
          'ប្រភេទកិច្ចសន្យាការងារដំបូង៖ មានកំណត់ (FDC) ឬមិនមានកំណត់ (UDC)។',
      },
      {
        key: 'validFrom',
        header: 'validFrom',
        type: 'date',
        required: true,
        formatHint: 'YYYY-MM-DD',
        descriptionEn: 'Initial contract effective start date (YYYY-MM-DD).',
        descriptionKh: 'ថ្ងៃខែឆ្នាំចាប់ផ្តើមសុពលភាពកិច្ចសន្យា (YYYY-MM-DD)។',
      },
      {
        key: 'validTo',
        header: 'validTo',
        type: 'date',
        required: false,
        formatHint: 'YYYY-MM-DD (Required for FDC; blank for UDC)',
        descriptionEn:
          'Contract end date in YYYY-MM-DD (mandatory for FDC under the 24-month statutory cap; leave blank for UDC).',
        descriptionKh:
          'ថ្ងៃខែឆ្នាំផុតកំណត់កិច្ចសន្យា (ចាំបាច់សម្រាប់ FDC ក្រោម ២៤ ខែ; ទុកទទេសម្រាប់ UDC)។',
      },
      {
        key: 'baseSalary',
        header: 'baseSalary',
        type: 'decimal',
        required: true,
        formatHint: 'Non-negative decimal (up to 4 decimals)',
        descriptionEn:
          'Monthly fixed base salary amount (non-negative decimal, encrypted server-side).',
        descriptionKh:
          'ប្រាក់បៀវត្សរ៍គោលប្រចាំខែ (ចំនួនទសភាគមិនអវិជ្ជមាន រក្សាទុកដោយអ៊ិនគ្រីប)។',
      },
      {
        key: 'salaryCurrency',
        header: 'salaryCurrency',
        type: 'text',
        align: 'center',
        required: true,
        formatHint: 'USD or KHR',
        allowedValues: ['USD', 'KHR'],
        descriptionEn: 'Contract salary currency code (USD or KHR).',
        descriptionKh: 'រូបិយប័ណ្ណប្រាក់បៀវត្សរ៍ (USD ឬ KHR)។',
      },
    ];

    return buildTwoSheetTemplateWorkbook({
      title: 'NEXHR Employee Bulk Import Template',
      titleKh: 'ទម្រង់នាំចូលបុគ្គលិកជាក្រុម NEXHR',
      subtitle:
        'Fill rows starting on Row 2 of "Template" without renaming Row 1 headers. Initial RUNNING contracts are created atomically.',
      columns,
      sampleRows: [
        {
          employeeCode: 'EMP-0101',
          fullNameKh: 'សុខ ដារ៉ា',
          fullNameEn: 'Sok Dara',
          gender: 'MALE',
          hireDate: '2026-01-15',
          branchCode: 'JL-PP-HQ',
          departmentCode: 'CC-PRODUCTION',
          contractType: 'FDC',
          validFrom: '2026-01-15',
          validTo: '2026-12-31',
          baseSalary: 450,
          salaryCurrency: 'USD',
        },
      ],
    });
  }

  getOpeningBalancesTemplateCsv(): string {
    return buildUtf8BomCsv(OPENING_BALANCES_TEMPLATE_HEADERS, [
      ['EMP-0001', '78', '6', '2025-07-01', '2100.00', '9', '2026-01-01'],
    ]);
  }

  getOpeningBalancesTemplateXlsx(): Promise<Buffer> {
    const columns: readonly TemplateColumnSpec[] = [
      {
        key: 'employeeCode',
        header: 'employeeCode',
        type: 'text',
        required: true,
        formatHint: 'Existing employee code (e.g. EMP-0001)',
        descriptionEn:
          'Existing employee code in the active tenant to attach Day-1 opening balances.',
        descriptionKh:
          'លេខកូដបុគ្គលិកដែលមានស្រាប់ក្នុងស្ថាប័នសម្រាប់ផ្ទេរសមតុល្យបើក។',
      },
      {
        key: 'openingWorkedDaysInSemester',
        header: 'openingWorkedDaysInSemester',
        type: 'decimal',
        required: true,
        formatHint: 'Decimal 0–156',
        descriptionEn:
          'Worked days already accumulated in the current 6-month seniority semester (0 to 156).',
        descriptionKh:
          'ចំនួនថ្ងៃធ្វើការដែលបានសន្សំក្នុងឆមាសបច្ចុប្បន្នសម្រាប់ប្រាក់អតីតភាព (០ ដល់ ១៥៦ ថ្ងៃ)។',
      },
      {
        key: 'priorCumulativeFdcMonths',
        header: 'priorCumulativeFdcMonths',
        type: 'decimal',
        required: false,
        formatHint: 'Decimal 0–600',
        descriptionEn:
          'Cumulative FDC months worked prior to NEXHR cutover for the 24-month Art. 67 statutory cap.',
        descriptionKh:
          'ចំនួនខែកិច្ចសន្យា FDC សរុបមុនពេលប្រើប្រាស់ NEXHR សម្រាប់តាមដានកម្រិត ២៤ ខែ។',
      },
      {
        key: 'priorFdcStartDate',
        header: 'priorFdcStartDate',
        type: 'date',
        required: false,
        formatHint: 'YYYY-MM-DD',
        descriptionEn:
          'Start date of prior continuous FDC tenure before cutover (YYYY-MM-DD).',
        descriptionKh:
          'ថ្ងៃខែឆ្នាំចាប់ផ្តើមកិច្ចសន្យា FDC មុនពេលផ្ទេរទិន្នន័យ (YYYY-MM-DD)។',
      },
      {
        key: 'priorFdcGrossWagesTotal',
        header: 'priorFdcGrossWagesTotal',
        type: 'currency_usd',
        required: false,
        formatHint: 'USD Amount >= 0',
        descriptionEn:
          'Total prior FDC gross wages earned before cutover (used for 5% FDC severance calculation).',
        descriptionKh:
          'ប្រាក់ឈ្នួលសរុបមុនកាត់ពន្ធនៃកិច្ចសន្យា FDC មុនពេលផ្ទេរ (សម្រាប់គណនាប្រាក់បំណាច់ ៥%)។',
      },
      {
        key: 'annualLeaveDays',
        header: 'annualLeaveDays',
        type: 'decimal',
        required: false,
        formatHint: 'Decimal 0–3650',
        descriptionEn:
          'Opening Annual Leave (AL) carry-forward balance in days.',
        descriptionKh:
          'សមតុល្យថ្ងៃឈប់សម្រាកប្រចាំឆ្នាំ (AL) ដែលនៅសល់ត្រូវផ្ទេរចូល។',
      },
      {
        key: 'leaveAsOfDate',
        header: 'leaveAsOfDate',
        type: 'date',
        required: false,
        formatHint: 'YYYY-MM-DD (Required if annualLeaveDays is provided)',
        descriptionEn:
          'Effective cutoff date for the opening leave balance (YYYY-MM-DD; required when annualLeaveDays is set).',
        descriptionKh:
          'ថ្ងៃខែឆ្នាំកាត់ផ្តាច់សមតុល្យថ្ងៃឈប់សម្រាក (ចាំបាច់ពេលបញ្ចូល annualLeaveDays)។',
      },
    ];

    return buildTwoSheetTemplateWorkbook({
      title: 'NEXHR Day-1 Opening Balances Migration Template',
      titleKh: 'ទម្រង់នាំចូលសមតុល្យបើកថ្ងៃដំបូង NEXHR',
      subtitle:
        'Enter opening seniority, prior FDC tenure, and annual leave carry-forward balances starting on Row 2 of "Template".',
      columns,
      sampleRows: [
        {
          employeeCode: 'EMP-0001',
          openingWorkedDaysInSemester: 78,
          priorCumulativeFdcMonths: 6,
          priorFdcStartDate: '2025-07-01',
          priorFdcGrossWagesTotal: 2100,
          annualLeaveDays: 9,
          leaveAsOfDate: '2026-01-01',
        },
      ],
    });
  }

  async bulkUpdateEmployees(
    command: BulkEmployeesActionCommand,
  ): Promise<BulkActionResponseDto> {
    const {
      tenantId,
      action,
      targetStatus,
      targetBranchId,
      targetDepartmentId,
      reason,
      rbac,
    } = command;

    const validatedIds = assertUuidArray(command.ids, 'ids', {
      min: 1,
      max: MAX_BULK_ITEMS,
      unique: true,
    });

    if (!(BULK_EMPLOYEE_ACTIONS as readonly string[]).includes(action)) {
      throw new BadRequestException(`Unsupported bulk action "${action}".`);
    }

    let targetDepartment: DepartmentRecord | null = null;

    if (action === 'CHANGE_STATUS') {
      if (
        !targetStatus ||
        !(EMPLOYEE_STATUSES as readonly string[]).includes(targetStatus)
      ) {
        throw new BadRequestException(
          'targetStatus must be a valid employee status when action is CHANGE_STATUS.',
        );
      }
    } else if (action === 'TRANSFER_BRANCH') {
      if (!targetBranchId) {
        throw new BadRequestException(
          'targetBranchId is required when action is TRANSFER_BRANCH.',
        );
      }
      if (rbac.effectiveScope === 'SELF' || rbac.effectiveScope === 'GROUP') {
        throw new ForbiddenException(
          'Access denied: insufficient scope to transfer employees across branches.',
        );
      }
      if (
        rbac.effectiveScope === 'BRANCH' &&
        targetBranchId !== rbac.actorBranchId
      ) {
        throw new ForbiddenException(
          'Access denied: BRANCH-scoped actors cannot transfer employees outside their assigned branch.',
        );
      }

      const targetBranch = await this.repository.findBranchById(
        tenantId,
        targetBranchId,
      );
      if (!targetBranch) {
        throw new BadRequestException(
          `Target branch ${targetBranchId} not found in active tenant.`,
        );
      }

      if (targetDepartmentId) {
        targetDepartment = await this.repository.findDepartmentById(
          tenantId,
          targetDepartmentId,
        );
        if (!targetDepartment) {
          throw new BadRequestException(
            `Target department ${targetDepartmentId} not found in active tenant.`,
          );
        }
        if (
          targetDepartment.branchId !== null &&
          targetDepartment.branchId !== targetBranchId
        ) {
          throw new BadRequestException(
            `Target department ${targetDepartmentId} belongs to branch ${targetDepartment.branchId}, not target branch ${targetBranchId}.`,
          );
        }
      }
    } else if (action === 'TRANSFER_DEPARTMENT') {
      if (!targetDepartmentId) {
        throw new BadRequestException(
          'targetDepartmentId is required when action is TRANSFER_DEPARTMENT.',
        );
      }
      if (rbac.effectiveScope === 'SELF') {
        throw new ForbiddenException(
          'Access denied: SELF-scoped actors cannot transfer employees between departments.',
        );
      }

      targetDepartment = await this.repository.findDepartmentById(
        tenantId,
        targetDepartmentId,
      );
      if (!targetDepartment) {
        throw new BadRequestException(
          `Target department ${targetDepartmentId} not found in active tenant.`,
        );
      }

      if (
        rbac.effectiveScope === 'GROUP' &&
        targetDepartment.departmentId !== rbac.actorDepartmentId
      ) {
        throw new ForbiddenException(
          'Access denied: GROUP-scoped actors cannot transfer employees outside their assigned department.',
        );
      }
      if (
        rbac.effectiveScope === 'BRANCH' &&
        targetDepartment.branchId !== null &&
        targetDepartment.branchId !== rbac.actorBranchId
      ) {
        throw new ForbiddenException(
          'Access denied: BRANCH-scoped actors cannot transfer employees to a department outside their assigned branch.',
        );
      }

      if (targetBranchId) {
        if (
          rbac.effectiveScope === 'BRANCH' &&
          targetBranchId !== rbac.actorBranchId
        ) {
          throw new ForbiddenException(
            'Access denied: BRANCH-scoped actors cannot transfer employees outside their assigned branch.',
          );
        }
        const targetBranch = await this.repository.findBranchById(
          tenantId,
          targetBranchId,
        );
        if (!targetBranch) {
          throw new BadRequestException(
            `Target branch ${targetBranchId} not found in active tenant.`,
          );
        }
        if (
          targetDepartment.branchId !== null &&
          targetDepartment.branchId !== targetBranchId
        ) {
          throw new BadRequestException(
            `Target department ${targetDepartmentId} belongs to branch ${targetDepartment.branchId}, not target branch ${targetBranchId}.`,
          );
        }
      }
    }

    const [loadedEmployees, allDepartments] = await Promise.all([
      this.repository.listEmployees(tenantId, { employeeIds: validatedIds }),
      this.repository.listDepartments(tenantId),
    ]);

    const empById = new Map<string, EmployeeRecord>(
      (loadedEmployees ?? [])
        .filter((e) => e.tenantId === tenantId)
        .map((e) => [e.employeeId.toLowerCase(), e]),
    );
    const deptById = new Map<string, DepartmentRecord>(
      (allDepartments ?? []).map((d) => [d.departmentId, d]),
    );

    const results: BulkItemResultDto[] = [];

    for (const rawId of validatedIds) {
      const employee = empById.get(rawId.toLowerCase());
      if (!employee) {
        results.push({
          id: rawId,
          status: BulkItemStatus.FAILED,
          ok: false,
          errorCode: 'NOT_FOUND',
          message: 'Employee not found in active tenant.',
        });
        continue;
      }

      if (!isEmployeeInScope(rbac, employee)) {
        results.push({
          id: rawId,
          status: BulkItemStatus.FAILED,
          ok: false,
          errorCode: 'OUT_OF_SCOPE',
          message: 'Employee is outside actor RBAC scope.',
        });
        continue;
      }

      if (action === 'CHANGE_STATUS') {
        if (targetStatus === 'TERMINATED') {
          const isSelf =
            (Boolean(employee.userId) &&
              employee.userId === rbac.actorUserId) ||
            (Boolean(rbac.actorEmployeeId) &&
              employee.employeeId === rbac.actorEmployeeId);
          if (isSelf) {
            results.push({
              id: rawId,
              status: BulkItemStatus.FAILED,
              ok: false,
              errorCode: 'SELF_TERMINATION_FORBIDDEN',
              message:
                'Four-eyes control violation: actors cannot terminate their own employee record.',
            });
            continue;
          }
          results.push({
            id: rawId,
            status: BulkItemStatus.FAILED,
            ok: false,
            errorCode: 'OFFBOARDING_REQUIRED',
            message:
              'Use POST /employees/:id/offboard to terminate employees atomically so contracts, sessions, and biometric enrollments are revoked.',
          });
          continue;
        }

        if (employee.status === 'TERMINATED') {
          results.push({
            id: rawId,
            status: BulkItemStatus.FAILED,
            ok: false,
            errorCode: 'EMPLOYEE_TERMINATED',
            message:
              'Cannot modify status of an already TERMINATED employee via bulk action.',
          });
          continue;
        }

        try {
          await this.repository.updateEmployee(tenantId, employee.employeeId, {
            status: targetStatus,
          });
          results.push({
            id: rawId,
            status: BulkItemStatus.SUCCEEDED,
            ok: true,
            errorCode: null,
            message: null,
          });
        } catch (err) {
          results.push({
            id: rawId,
            status: BulkItemStatus.FAILED,
            ok: false,
            errorCode: 'UPDATE_FAILED',
            message:
              err instanceof Error ? err.message : 'Failed to update employee.',
          });
        }
        continue;
      }

      if (employee.status === 'TERMINATED') {
        results.push({
          id: rawId,
          status: BulkItemStatus.FAILED,
          ok: false,
          errorCode: 'EMPLOYEE_TERMINATED',
          message: 'Cannot transfer an already TERMINATED employee.',
        });
        continue;
      }

      if (action === 'TRANSFER_BRANCH') {
        const nextDepartmentId = targetDepartmentId ?? employee.departmentId;
        const nextDept = targetDepartment ?? deptById.get(nextDepartmentId);
        if (
          !nextDept ||
          (nextDept.branchId !== null && nextDept.branchId !== targetBranchId)
        ) {
          results.push({
            id: rawId,
            status: BulkItemStatus.FAILED,
            ok: false,
            errorCode: 'DEPARTMENT_BRANCH_MISMATCH',
            message:
              'Employee current department belongs to another branch; specify a compatible targetDepartmentId.',
          });
          continue;
        }

        try {
          await this.repository.updateEmployee(tenantId, employee.employeeId, {
            branchId: targetBranchId,
            ...(targetDepartmentId ? { departmentId: targetDepartmentId } : {}),
          });
          results.push({
            id: rawId,
            status: BulkItemStatus.SUCCEEDED,
            ok: true,
            errorCode: null,
            message: null,
          });
        } catch (err) {
          results.push({
            id: rawId,
            status: BulkItemStatus.FAILED,
            ok: false,
            errorCode: 'UPDATE_FAILED',
            message:
              err instanceof Error
                ? err.message
                : 'Failed to transfer employee branch.',
          });
        }
        continue;
      }

      // action === 'TRANSFER_DEPARTMENT'
      const nextBranchId = targetBranchId ?? employee.branchId;
      if (
        targetDepartment!.branchId !== null &&
        targetDepartment!.branchId !== nextBranchId
      ) {
        results.push({
          id: rawId,
          status: BulkItemStatus.FAILED,
          ok: false,
          errorCode: 'DEPARTMENT_BRANCH_MISMATCH',
          message:
            'Target department belongs to a different branch than the employee.',
        });
        continue;
      }

      try {
        await this.repository.updateEmployee(tenantId, employee.employeeId, {
          departmentId: targetDepartmentId,
          ...(targetBranchId ? { branchId: targetBranchId } : {}),
        });
        results.push({
          id: rawId,
          status: BulkItemStatus.SUCCEEDED,
          ok: true,
          errorCode: null,
          message: null,
        });
      } catch (err) {
        results.push({
          id: rawId,
          status: BulkItemStatus.FAILED,
          ok: false,
          errorCode: 'UPDATE_FAILED',
          message:
            err instanceof Error
              ? err.message
              : 'Failed to transfer employee department.',
        });
      }
    }

    const response = buildBulkActionResponse(results);

    await this.repository.writeAuditLog?.({
      tenantId,
      actorUserId: rbac.actorUserId,
      actorKind: 'HUMAN',
      action: 'EMPLOYEES_BULK_ACTION',
      entityType: 'Employee',
      entityId: null,
      summaryEn: `Bulk ${action}: ${response.succeeded}/${response.total} succeeded, ${response.failed} failed`,
      summaryKh: `សកម្មភាពជាក្រុម ${action}: ជោគជ័យ ${response.succeeded}/${response.total}`,
      beforeAfterJson: {
        after: {
          action,
          targetStatus: targetStatus ?? null,
          targetBranchId: targetBranchId ?? null,
          targetDepartmentId: targetDepartmentId ?? null,
          reason: reason ?? null,
          total: response.total,
          succeeded: response.succeeded,
          failed: response.failed,
          succeededIds: response.results
            .filter((r) => r.ok)
            .map((r) => r.id),
          failedItems: response.results
            .filter((r) => !r.ok)
            .map((r) => ({ id: r.id, errorCode: r.errorCode })),
        },
      },
    });

    return response;
  }

  /**
   * Bulk CSV employee + initial `RUNNING` contract importer (`PEO-05`).
   * Parses `employeeCode,fullNameKh,fullNameEn,gender,hireDate,branchCode,departmentCode,contractType,validFrom,validTo,baseSalary,salaryCurrency`
   * (+ optional tenant custom-field columns), returns a row-by-row validation preview when `dryRun: true`,
   * and executes an all-or-nothing single-transaction write when `dryRun: false`.
   */
  async importEmployeesCsv(
    tenantId: string,
    command: ImportEmployeesCsvCommand,
    actorUserId: string,
  ): Promise<ImportEmployeesCsvResult> {
    const dryRun = Boolean(command.dryRun);
    const parsedCsv = await parseSpreadsheetUpload(
      {
        base64: command.fileBase64,
        fileName: command.fileName,
        csvText: command.csvText,
      },
      {
        maxBytes: DEFAULT_MAX_XLSX_UPLOAD_BYTES,
        maxRows: MAX_CSV_IMPORT_ROWS,
        normalizeHeaders: true,
        requiredHeaders: REQUIRED_CSV_HEADERS,
      },
    );

    if (parsedCsv.rows.length === 0) {
      throw new BadRequestException(
        'Spreadsheet must contain a header row and at least one employee data row.',
      );
    }

    const [branches, departments, existingEmployees, customFieldDefs] =
      await Promise.all([
        this.repository.listBranches(tenantId),
        this.repository.listDepartments(tenantId),
        this.repository.listEmployees(tenantId, {}),
        this.repository.listCustomFieldDefinitions(tenantId, 'employees'),
      ]);

    const defs = customFieldDefs ?? [];
    const customFieldSchema = buildCustomFieldZodSchema(defs);
    const existingCodesUpper = new Set(
      (existingEmployees ?? []).map((e) => e.employeeCode.trim().toUpperCase()),
    );
    const seenBatchCodesUpper = new Set<string>();

    const getCell = (
      values: Record<string, string>,
      headerName: string,
    ): string => (values[headerName.toLowerCase()] ?? '').trim();

    const previews: CsvImportRowPreview[] = [];
    const atomicPayloads: CsvImportAtomicRowInput[] = [];

    for (const parsedRow of parsedCsv.rows) {
      const rowValues = parsedRow.values;
      const rowNumber = parsedRow.lineNumber;
      const errors: string[] = [];

      const employeeCode = getCell(rowValues, 'employeeCode');
      const fullNameKh = getCell(rowValues, 'fullNameKh');
      const fullNameEn = getCell(rowValues, 'fullNameEn');
      const rawGender = getCell(rowValues, 'gender');
      const hireDateStr = getCell(rowValues, 'hireDate');
      const branchCode = getCell(rowValues, 'branchCode');
      const departmentCode = getCell(rowValues, 'departmentCode');
      const contractTypeStr = getCell(rowValues, 'contractType').toUpperCase();
      const validFromStr = getCell(rowValues, 'validFrom');
      const validToStr = getCell(rowValues, 'validTo');
      const baseSalaryStr = getCell(rowValues, 'baseSalary');
      const salaryCurrencyStr =
        getCell(rowValues, 'salaryCurrency').toUpperCase() || 'USD';

      if (!employeeCode || employeeCode.length > 64) {
        errors.push('employeeCode is required (1-64 chars).');
      } else {
        const upperCode = employeeCode.toUpperCase();
        if (seenBatchCodesUpper.has(upperCode)) {
          errors.push(`Duplicate employeeCode "${employeeCode}" in CSV batch.`);
        } else {
          seenBatchCodesUpper.add(upperCode);
        }
        if (existingCodesUpper.has(upperCode)) {
          errors.push(
            `employeeCode "${employeeCode}" already exists in active tenant.`,
          );
        }
      }

      if (!fullNameKh || fullNameKh.length > 200) {
        errors.push('fullNameKh is required (1-200 chars).');
      }
      if (!fullNameEn || fullNameEn.length > 200) {
        errors.push('fullNameEn is required (1-200 chars).');
      }

      let normalizedGender: string | null = null;
      if (rawGender) {
        const mappedGender = VALID_CSV_GENDERS.get(rawGender.toUpperCase());
        if (!mappedGender) {
          errors.push(
            `Invalid gender "${rawGender}"; expected M, F, MALE, FEMALE, or OTHER.`,
          );
        } else {
          normalizedGender = mappedGender;
        }
      }

      if (!isValidCalendarIsoDate(hireDateStr)) {
        errors.push(
          `Invalid hireDate "${hireDateStr}"; expected ISO YYYY-MM-DD.`,
        );
      }

      const resolvedBranch = resolveBranchByCode(branchCode, branches ?? []);
      if (!resolvedBranch) {
        errors.push(`Unknown branchCode "${branchCode}" in active tenant.`);
      }

      const resolvedDept = resolveDepartmentByCode(
        departmentCode,
        resolvedBranch?.branchId ?? null,
        departments ?? [],
      );
      if (!resolvedDept) {
        errors.push(
          `Unknown departmentCode "${departmentCode}" in active tenant.`,
        );
      } else if (
        resolvedBranch &&
        resolvedDept.branchId !== null &&
        resolvedDept.branchId !== resolvedBranch.branchId
      ) {
        errors.push(
          `Department "${departmentCode}" does not belong to branch "${branchCode}".`,
        );
      }

      if (
        !(CONTRACT_TYPES as readonly string[]).includes(contractTypeStr)
      ) {
        errors.push(
          `Invalid contractType "${contractTypeStr}"; expected UDC or FDC.`,
        );
      }

      if (!isValidCalendarIsoDate(validFromStr)) {
        errors.push(
          `Invalid validFrom "${validFromStr}"; expected ISO YYYY-MM-DD.`,
        );
      }

      let validToDate: Date | null = null;
      if (validToStr) {
        if (!isValidCalendarIsoDate(validToStr)) {
          errors.push(
            `Invalid validTo "${validToStr}"; expected ISO YYYY-MM-DD.`,
          );
        } else {
          validToDate = new Date(`${validToStr}T00:00:00.000Z`);
        }
      } else if (contractTypeStr === 'FDC') {
        errors.push(
          'Fixed-Duration Contracts (FDC) require an explicit validTo date (YYYY-MM-DD).',
        );
      }

      let computedFdcMonths = 0;
      const validFromDate = isValidCalendarIsoDate(validFromStr)
        ? new Date(`${validFromStr}T00:00:00.000Z`)
        : null;
      if (validFromDate && validToDate) {
        if (validFromDate.getTime() > validToDate.getTime()) {
          errors.push('validFrom must be on or before validTo.');
        } else if (contractTypeStr === 'FDC') {
          computedFdcMonths = computeFdcDurationMonths(
            validFromDate,
            validToDate,
          );
          if (computedFdcMonths >= FDC_MAX_CUMULATIVE_MONTHS) {
            errors.push(
              `FDC duration (${computedFdcMonths} months) meets or exceeds the ${FDC_MAX_CUMULATIVE_MONTHS}-month statutory cap (Art. 67).`,
            );
          }
        }
      }

      const parsedSalary = Number(baseSalaryStr);
      if (
        !baseSalaryStr ||
        !STRICT_SALARY_DECIMAL_RE.test(baseSalaryStr) ||
        !Number.isFinite(parsedSalary) ||
        parsedSalary < 0 ||
        parsedSalary > MAX_CSV_SALARY_AMOUNT
      ) {
        errors.push(
          `Invalid baseSalary "${baseSalaryStr}"; expected non-negative decimal (up to 4 decimal places).`,
        );
      }

      if (!CURRENCY_CODE_RE.test(salaryCurrencyStr)) {
        errors.push(
          `Invalid salaryCurrency "${salaryCurrencyStr}"; expected 3-8 letter currency code (e.g. USD or KHR).`,
        );
      }

      // Build and validate customFields from any CSV columns matching tenant custom_field_definitions
      const rowCustomFields: Record<string, unknown> = {};
      for (const def of defs) {
        if (def.fieldKey === 'gender' && normalizedGender) {
          rowCustomFields.gender = normalizedGender;
          continue;
        }
        const cellVal = getCell(rowValues, def.fieldKey);
        if (cellVal !== '') {
          rowCustomFields[def.fieldKey] = coerceCsvCustomFieldValue(
            cellVal,
            def.dataType,
          );
        }
      }

      let validatedCustomFields: Record<string, unknown> | null = null;
      if (
        Object.keys(rowCustomFields).length > 0 ||
        defs.some((d) => d.validationJson?.required === true)
      ) {
        const cfParsed = customFieldSchema.safeParse(rowCustomFields);
        if (!cfParsed.success) {
          for (const issue of cfParsed.error.issues) {
            errors.push(
              `customFields.${issue.path.join('.')}: ${issue.message}`,
            );
          }
        } else if (Object.keys(cfParsed.data).length > 0) {
          validatedCustomFields = cfParsed.data;
        }
      }

      const isRowValid = errors.length === 0;
      previews.push({
        rowNumber,
        employeeCode,
        fullNameKh,
        fullNameEn,
        gender: normalizedGender,
        hireDate: hireDateStr,
        branchCode,
        departmentCode,
        resolvedBranchId: resolvedBranch?.branchId ?? null,
        resolvedDepartmentId: resolvedDept?.departmentId ?? null,
        contractType: contractTypeStr,
        validFrom: validFromStr,
        validTo: validToStr || null,
        baseSalary: baseSalaryStr,
        salaryCurrency: salaryCurrencyStr,
        computedFdcMonths,
        valid: isRowValid,
        errors,
      });

      if (
        isRowValid &&
        resolvedBranch &&
        resolvedDept &&
        validFromDate
      ) {
        const contractType = contractTypeStr as ContractTypeValue;
        const preparedContract =
          this.biTemporalContractFdc.prepareInitialContractInput(tenantId, {
            contractType,
            payBasis: 'MONTHLY_FIXED',
            baseSalary: String(baseSalaryStr),
            salaryCurrency: salaryCurrencyStr,
            validFrom: validFromDate,
            validTo: validToDate,
            status: 'RUNNING',
          });

        atomicPayloads.push({
          employee: {
            tenantId,
            branchId: resolvedBranch.branchId,
            departmentId: resolvedDept.departmentId,
            employeeCode,
            fullNameEn,
            fullNameKh,
            hireDate: new Date(`${hireDateStr}T00:00:00.000Z`),
            status: 'ACTIVE',
            enableSalaryTax: true,
            enableSeniority: contractType === 'UDC',
            customFields: validatedCustomFields,
          },
          contract: preparedContract,
        });
      }
    }

    const validRows = previews.filter((p) => p.valid).length;
    const invalidRows = previews.length - validRows;

    if (dryRun) {
      return {
        dryRun: true,
        valid: invalidRows === 0,
        totalRows: previews.length,
        validRows,
        invalidRows,
        createdCount: 0,
        auditId: null,
        rows: previews,
      };
    }

    if (invalidRows > 0) {
      throw new BadRequestException({
        message: `CSV validation failed on ${invalidRows} of ${previews.length} row(s).`,
        errors: previews
          .filter((p) => !p.valid)
          .flatMap((p) =>
            p.errors.map((msg) => ({
              field: `row[${p.rowNumber}]`,
              code: 'csv_row_invalid',
              message: `Row ${p.rowNumber} (${p.employeeCode || 'missing-code'}): ${msg}`,
            })),
          ),
        rows: previews,
      });
    }

    const committed =
      await this.repository.importEmployeesWithContractsAtomic(
        tenantId,
        atomicPayloads,
        actorUserId,
      );

    return {
      dryRun: false,
      valid: true,
      totalRows: previews.length,
      validRows,
      invalidRows: 0,
      createdCount: committed.createdCount,
      auditId: committed.auditId,
      rows: previews,
    };
  }

  /**
   * Single-action atomic offboarding kill switch (EMP-20).
   * Revokes tenant membership/sessions, suspends global account only when no other
   * active memberships remain, closes active contracts, writes WORM audit log,
   * and emits an event for downstream biometric wipe & Telegram revocation.
   */
  async executeOffboardingBundle(
    input: OffboardingBundleInput,
  ): Promise<OffboardingBundleResult> {
    if (!input.actorUserId || !input.actorUserId.trim()) {
      throw new BadRequestException(
        'Authenticated actorUserId is required to execute offboarding.',
      );
    }
    if (
      !(input.terminationDate instanceof Date) ||
      Number.isNaN(input.terminationDate.getTime())
    ) {
      throw new BadRequestException(
        'A valid terminationDate is required to execute offboarding.',
      );
    }

    const existing = await this.repository.findEmployeeById(
      input.tenantId,
      input.employeeId,
    );
    if (!existing) {
      throw new NotFoundException(
        `Employee ${input.employeeId} not found in tenant ${input.tenantId}`,
      );
    }

    // CHR-03: Four-Eyes / Anti-self-offboarding SoD control (fail closed + WORM audit).
    const isSelfOffboard =
      (Boolean(existing.userId) && existing.userId === input.actorUserId) ||
      (Boolean(input.actorEmployeeId) &&
        existing.employeeId === input.actorEmployeeId);
    if (isSelfOffboard) {
      await this.repository.writeAuditLog?.({
        tenantId: input.tenantId,
        actorUserId: input.actorUserId,
        actorKind: 'HUMAN',
        action: 'EMPLOYEE_SELF_OFFBOARD_DENIED',
        entityType: 'Employee',
        entityId: existing.employeeId,
        summaryEn: `Blocked self-offboarding attempt on employee ${existing.employeeCode} (Four-Eyes SoD violation)`,
        summaryKh: `បានរារាំងការបញ្ចប់កិច្ចសន្យាខ្លួនឯងសម្រាប់បុគ្គលិក ${existing.employeeCode}`,
        beforeAfterJson: {
          denied: true,
          reason: 'FOUR_EYES_SELF_OFFBOARDING_FORBIDDEN',
          employeeId: existing.employeeId,
          employeeCode: existing.employeeCode,
          departureReason: input.departureReason,
          terminationDate: input.terminationDate.toISOString(),
        },
      });
      throw new ForbiddenException(
        'Four-eyes control violation: actors cannot offboard their own linked employee record.',
      );
    }

    if (existing.status === 'TERMINATED') {
      throw new ConflictException(
        `Employee ${existing.employeeCode} is already TERMINATED.`,
      );
    }
    if (
      existing.hireDate instanceof Date &&
      !Number.isNaN(existing.hireDate.getTime()) &&
      input.terminationDate.getTime() < existing.hireDate.getTime()
    ) {
      throw new BadRequestException(
        'terminationDate cannot be earlier than employee hireDate.',
      );
    }

    let result: OffboardingBundleResult;
    try {
      result = await this.repository.executeOffboardingBundle(input);
    } catch (err) {
      const isLastOwnerConflict =
        err instanceof ConflictException &&
        err.message.includes('LAST_OWNER_LOCKOUT');
      const alreadyAudited =
        isLastOwnerConflict &&
        Boolean((err as unknown as Record<symbol, unknown>)[LAST_OWNER_AUDIT_RECORDED]);
      if (isLastOwnerConflict && !alreadyAudited) {
        await this.repository.writeAuditLog?.({
          tenantId: input.tenantId,
          actorUserId: input.actorUserId,
          actorKind: 'HUMAN',
          action: 'EMPLOYEE_OFFBOARD_LAST_OWNER_DENIED',
          entityType: 'Employee',
          entityId: existing.employeeId,
          summaryEn: `Blocked offboarding of sole active OWNER ${existing.employeeCode} (LAST_OWNER_LOCKOUT)`,
          summaryKh: `បានរារាំងការបញ្ចប់កិច្ចសន្យាម្ចាស់ស្ថាប័នតែម្នាក់គត់ ${existing.employeeCode}`,
          beforeAfterJson: {
            denied: true,
            reason: 'LAST_OWNER_LOCKOUT',
            employeeId: existing.employeeId,
            employeeCode: existing.employeeCode,
            targetUserId: existing.userId,
            departureReason: input.departureReason,
            terminationDate: input.terminationDate.toISOString(),
          },
        });
      }
      throw err;
    }
    const payload: EmployeeOffboardedEventPayload = {
      tenantId: result.tenantId,
      employeeId: result.employeeId,
      terminationDate: result.terminationDate,
      departureReason: result.departureReason,
      biometricWipeQueued: result.biometricWipeQueued,
      auditId: result.auditId,
    };
    this.eventEmitter.emit(EMPLOYEE_OFFBOARDED_EVENT, payload);
    return result;
  }
}
