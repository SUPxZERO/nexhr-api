import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import safeRegex from 'safe-regex2';
import { z, type ZodTypeAny } from 'zod';
import { FieldEncryptionService } from '../../../../core/crypto/field-encryption.service';
import type { ListEnvelope } from '../../../../common/dto/list-query.dto';
import {
  buildFacetBuckets,
  normalizeBilingualQuery,
} from '../../../../common/utils/bilingual-search.util';
import {
  CONTRACT_TYPES,
  CORE_HR_REPOSITORY,
  type BranchRecord,
  type ContractTypeValue,
  type ContractWithPriorTenureRecord,
  type CoreHrCustomFieldDefinitionRecord,
  type CsvImportAtomicRowInput,
  type DepartmentRecord,
  type EmployeeRecord,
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
const MAX_CSV_IMPORT_ROWS = 500;
const REQUIRED_CSV_HEADERS = [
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

export interface EmployeePublicView
  extends Omit<
    EmployeeRecord,
    'nationalIdEnc' | 'bankAccountEnc' | 'opening6mWageHistory' | 'devicePin'
  > {
  nationalIdMasked: string | null;
  bankAccountMasked: string | null;
  fdcAlert?: FdcAlertSummary;
}

export interface EmployeeDetailView extends EmployeePublicView {
  opening6mWageHistory?: unknown | null;
  devicePin?: string | null;
  activeContract: DecryptedContractView | null;
  fdcTenure: FdcTenureEvaluation;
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
  csvText: string;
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
  includeSensitive: boolean,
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
  if (includeSensitive) {
    return { ...record };
  }

  const sensitivityByKey = new Map<string, string>(
    definitions.map((d) => [d.fieldKey, d.sensitivity]),
  );

  const filtered: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    const tier = sensitivityByKey.get(key) ?? 'Personal';
    // Strip Sensitive and Personal keys when caller lacks Sensitive clearance
    if (tier === 'Basic') {
      filtered[key] = value;
    }
  }
  return filtered;
}

/**
 * RFC 4180-compliant UTF-8 CSV parser handling BOM, CRLF/LF, quoted commas/newlines, and escaped `""`.
 */
export function parseCsvRecords(csvText: string): string[][] {
  const clean = csvText.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentCell = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          currentCell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        currentCell += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      currentRow.push(currentCell);
      currentCell = '';
    } else if (ch === '\r') {
      if (clean[i + 1] === '\n') {
        i += 1;
      }
      currentRow.push(currentCell);
      rows.push(currentRow);
      currentRow = [];
      currentCell = '';
    } else if (ch === '\n') {
      currentRow.push(currentCell);
      rows.push(currentRow);
      currentRow = [];
      currentCell = '';
    } else {
      currentCell += ch;
    }
  }

  if (inQuotes) {
    throw new BadRequestException(
      'Malformed CSV: unterminated double-quoted field.',
    );
  }

  if (currentCell.length > 0 || currentRow.length > 0) {
    currentRow.push(currentCell);
    rows.push(currentRow);
  }

  return rows.filter((r) => r.some((cell) => cell.trim().length > 0));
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
    options?: {
      fdcAlert?: FdcAlertSummary;
      definitions?: ReadonlyArray<CoreHrCustomFieldDefinitionRecord>;
      includeSensitive?: boolean;
    },
  ): EmployeePublicView {
    const {
      nationalIdEnc,
      bankAccountEnc,
      opening6mWageHistory: _opening6mWageHistory,
      devicePin: _devicePin,
      customFields,
      ...rest
    } = row;

    const includeSensitive = options?.includeSensitive ?? false;
    const sanitizedCustomFields = filterCustomFieldsByClearance(
      customFields,
      options?.definitions ?? [],
      includeSensitive,
    );

    return {
      ...rest,
      customFields: sanitizedCustomFields,
      nationalIdMasked: this.decryptToMask(
        row.tenantId,
        'national_id_enc',
        nationalIdEnc,
      ),
      bankAccountMasked: this.decryptToMask(
        row.tenantId,
        'bank_account_enc',
        bankAccountEnc,
      ),
      ...(options?.fdcAlert !== undefined
        ? { fdcAlert: options.fdcAlert }
        : {}),
    };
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
    options?: { includeSensitive?: boolean },
  ): Promise<EmployeePublicView[]> {
    const [rows, definitions] = await Promise.all([
      this.repository.listEmployees(tenantId, query),
      this.repository.listCustomFieldDefinitions(tenantId, 'employees'),
    ]);
    if (rows.length === 0) {
      return [];
    }

    const includeSensitive = options?.includeSensitive ?? false;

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
        includeSensitive,
      }),
    );
  }

  async listEmployeesPage(
    tenantId: string,
    query: ListEmployeesQuery,
    options?: { includeSensitive?: boolean },
  ): Promise<ListEnvelope<EmployeePublicView>> {
    const includeSensitive = options?.includeSensitive ?? false;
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
          includeSensitive,
        }),
      ),
      pageInfo: page.pageInfo,
      ...(mergedFacets ? { facets: mergedFacets } : {}),
    };
  }

  async getEmployeeById(
    tenantId: string,
    employeeId: string,
    options?: { includeSensitive?: boolean },
  ): Promise<EmployeeDetailView> {
    const [row, definitions] = await Promise.all([
      this.repository.findEmployeeById(tenantId, employeeId),
      this.repository.listCustomFieldDefinitions(tenantId, 'employees'),
    ]);
    if (!row) {
      throw new NotFoundException(`Employee ${employeeId} not found`);
    }

    const includeSensitive = options?.includeSensitive ?? false;

    const [contracts, fdcTenure] = await Promise.all([
      this.biTemporalContractFdc.listContracts(tenantId, employeeId, {
        includeSalary: includeSensitive,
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
      includeSensitive,
    });

    if (includeSensitive) {
      return {
        ...base,
        opening6mWageHistory: row.opening6mWageHistory,
        devicePin: row.devicePin,
        activeContract,
        fdcTenure,
      };
    }

    return {
      ...base,
      activeContract,
      fdcTenure,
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

    const { initialContract, ...employeeData } = input;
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
      return this.toPublicView(atomicResult.employee, {
        fdcAlert: buildFdcAlertSummary([atomicResult.contract]),
        definitions,
        includeSensitive: true,
      });
    }

    const created = await this.repository.createEmployee(preparedEmployee);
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
    const existing = await this.repository.findEmployeeById(
      tenantId,
      employeeId,
    );
    if (!existing) {
      throw new NotFoundException(`Employee ${employeeId} not found`);
    }

    if (input.status === 'TERMINATED' && existing.status !== 'TERMINATED') {
      throw new BadRequestException(
        'Use POST /employees/:id/offboard to terminate an employee so contracts, sessions, biometric enrollments, and WORM audit logs are processed atomically.',
      );
    }

    if (input.userId !== undefined) {
      await this.verifyUserMembershipIfLinked(tenantId, input.userId);
    }

    const nextBranchId = input.branchId ?? existing.branchId;
    const nextDepartmentId = input.departmentId ?? existing.departmentId;
    const shouldCheckBranchDept =
      input.branchId !== undefined || input.departmentId !== undefined;
    const shouldCheckManager =
      input.managerId !== undefined && input.managerId !== null;

    if (shouldCheckBranchDept || shouldCheckManager) {
      await this.validateOrgPlacementAndManager({
        tenantId,
        employeeId,
        branchId: nextBranchId,
        departmentId: nextDepartmentId,
        managerId:
          input.managerId === undefined ? existing.managerId : input.managerId,
        checkBranchAndDept: shouldCheckBranchDept,
        checkManager: shouldCheckManager,
      });
    }

    const { validated: validatedCustomFields, definitions } =
      await this.validateCustomFieldsForWrite(
        tenantId,
        input.customFields,
        'update',
      );

    const updated = await this.repository.updateEmployee(tenantId, employeeId, {
      ...input,
      customFields: validatedCustomFields,
      nationalIdEnc: this.encryptPiiField(
        tenantId,
        'national_id_enc',
        input.nationalIdEnc,
      ),
      bankAccountEnc: this.encryptPiiField(
        tenantId,
        'bank_account_enc',
        input.bankAccountEnc,
      ),
    });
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
   * plus unfiltered tenant-wide status summary counts (`activeCount`, `probationCount`,
   * `terminatedCount`, `fdcWarningCount`).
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

    const allContracts =
      allEmployees.length > 0
        ? await this.repository.listContractsByEmployeeIds(
            tenantId,
            allEmployees.map((e) => e.employeeId),
          )
        : [];

    const contractsByEmp = new Map<string, ContractWithPriorTenureRecord[]>();
    for (const c of allContracts) {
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

    for (const emp of allEmployees) {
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
      totalCount: allEmployees.length,
      activeCount,
      probationCount,
      onLeaveCount,
      suspendedCount,
      terminatedCount,
      fdcWarningCount,
    };

    // Scope visible employees, departments, and branches
    const scopedEmployees = allEmployees.filter((emp) => {
      if (scope.effectiveScope === 'TENANT') return true;
      if (scope.effectiveScope === 'BRANCH') {
        return Boolean(scope.actorBranchId) && emp.branchId === scope.actorBranchId;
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
    const records = parseCsvRecords(command.csvText);
    if (records.length < 2) {
      throw new BadRequestException(
        'CSV must contain a header row and at least one employee data row.',
      );
    }

    const headerCells = records[0].map((h) => h.trim());
    const dataRows = records.slice(1);
    if (dataRows.length > MAX_CSV_IMPORT_ROWS) {
      throw new BadRequestException(
        `CSV import exceeds maximum batch size of ${MAX_CSV_IMPORT_ROWS} rows.`,
      );
    }

    const colIndexByLower = new Map<string, number>();
    headerCells.forEach((h, idx) => {
      colIndexByLower.set(h.toLowerCase(), idx);
    });

    const missingHeaders = REQUIRED_CSV_HEADERS.filter(
      (reqHeader) => !colIndexByLower.has(reqHeader.toLowerCase()),
    );
    if (missingHeaders.length > 0) {
      throw new BadRequestException(
        `CSV is missing required column header(s): ${missingHeaders.join(', ')}.`,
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

    const getCell = (row: string[], headerName: string): string => {
      const idx = colIndexByLower.get(headerName.toLowerCase());
      return idx !== undefined && idx < row.length ? row[idx].trim() : '';
    };

    const previews: CsvImportRowPreview[] = [];
    const atomicPayloads: CsvImportAtomicRowInput[] = [];

    for (let i = 0; i < dataRows.length; i += 1) {
      const row = dataRows[i];
      const rowNumber = i + 2; // 1-based line number (header is line 1)
      const errors: string[] = [];

      const employeeCode = getCell(row, 'employeeCode');
      const fullNameKh = getCell(row, 'fullNameKh');
      const fullNameEn = getCell(row, 'fullNameEn');
      const rawGender = getCell(row, 'gender');
      const hireDateStr = getCell(row, 'hireDate');
      const branchCode = getCell(row, 'branchCode');
      const departmentCode = getCell(row, 'departmentCode');
      const contractTypeStr = getCell(row, 'contractType').toUpperCase();
      const validFromStr = getCell(row, 'validFrom');
      const validToStr = getCell(row, 'validTo');
      const baseSalaryStr = getCell(row, 'baseSalary');
      const salaryCurrencyStr =
        getCell(row, 'salaryCurrency').toUpperCase() || 'USD';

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
        !Number.isFinite(parsedSalary) ||
        parsedSalary < 0
      ) {
        errors.push(
          `Invalid baseSalary "${baseSalaryStr}"; expected non-negative number.`,
        );
      }

      if (salaryCurrencyStr.length < 3 || salaryCurrencyStr.length > 8) {
        errors.push(
          `Invalid salaryCurrency "${salaryCurrencyStr}"; expected 3-8 char currency code (e.g. USD or KHR).`,
        );
      }

      // Build and validate customFields from any CSV columns matching tenant custom_field_definitions
      const rowCustomFields: Record<string, unknown> = {};
      for (const def of defs) {
        if (def.fieldKey === 'gender' && normalizedGender) {
          rowCustomFields.gender = normalizedGender;
          continue;
        }
        const cellVal = getCell(row, def.fieldKey);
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

    const result = await this.repository.executeOffboardingBundle(input);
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
