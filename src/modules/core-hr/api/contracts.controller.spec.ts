import 'reflect-metadata';
import { inflateRawSync } from 'node:zlib';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { PATH_METADATA } from '@nestjs/common/constants';
import { describe, expect, it, vi } from 'vitest';
import {
  REQUIRE_PERMISSION_KEY,
  type AuthenticatedUser,
  type PermissionRequirement,
} from '../../../common/decorators';
import { UTF8_BOM } from '../../../common/utils/csv-export.util';
import {
  CSV_MIME_TYPE,
  XLSX_MIME_TYPE,
  inspectZipSafety,
  parseSpreadsheetUpload,
  type SpreadsheetHttpResponseLike,
} from '../../../common/utils/excel-workbook.util';
import type { CoreHrService } from '../services/core-hr.service';
import { BranchesController } from './branches.controller';
import { ContractsController } from './contracts.controller';
import {
  canViewSensitiveSalary,
  resolveRbacContext,
} from './core-hr-context.util';
import { DepartmentsController } from './departments.controller';
import { TenantsController } from './tenants.controller';

const SWAGGER_API_PRODUCES = 'swagger/apiProduces';
const SWAGGER_API_RESPONSE = 'swagger/apiResponse';

function createMockSpreadsheetResponse() {
  const headers: Record<string, string> = {};
  let body: Buffer | string | undefined;
  const res: SpreadsheetHttpResponseLike = {
    setHeader: (name, value) => {
      headers[name] = value;
    },
    send: (payload) => {
      body = payload;
    },
  };
  return { res, headers, getBody: () => body };
}

function readZipXmlEntries(zipBuf: Buffer): Record<string, string> {
  const out: Record<string, string> = {};
  let eocdPos = -1;
  for (
    let pos = zipBuf.byteLength - 22;
    pos >= Math.max(0, zipBuf.byteLength - 22 - 65535);
    pos -= 1
  ) {
    if (zipBuf.readUInt32LE(pos) === 0x06054b50) {
      eocdPos = pos;
      break;
    }
  }
  if (eocdPos < 0) return out;
  const totalEntries = zipBuf.readUInt16LE(eocdPos + 10);
  const cdOffset = zipBuf.readUInt32LE(eocdPos + 16);
  let cursor = cdOffset;
  for (let i = 0; i < totalEntries; i += 1) {
    const method = zipBuf.readUInt16LE(cursor + 10);
    const compSize = zipBuf.readUInt32LE(cursor + 20);
    const nameLen = zipBuf.readUInt16LE(cursor + 28);
    const extraLen = zipBuf.readUInt16LE(cursor + 30);
    const commentLen = zipBuf.readUInt16LE(cursor + 32);
    const localOffset = zipBuf.readUInt32LE(cursor + 42);
    const name = zipBuf.toString('utf8', cursor + 46, cursor + 46 + nameLen);
    cursor += 46 + nameLen + extraLen + commentLen;
    if (!name.endsWith('.xml')) continue;
    const localNameLen = zipBuf.readUInt16LE(localOffset + 26);
    const localExtraLen = zipBuf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const slice = zipBuf.subarray(dataStart, dataStart + compSize);
    out[name] = (method === 8 ? inflateRawSync(slice) : slice).toString('utf8');
  }
  return out;
}

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const EMP_ID = '44444444-4444-4444-8444-444444444441';
const CONTRACT_ID = '77777777-7777-4777-8777-777777777771';
const BRANCH_ID = '22222222-2222-4222-8222-222222222221';
const BRANCH_2_ID = '22222222-2222-4222-8222-222222222222';
const DEPT_ID = '33333333-3333-4333-8333-333333333331';
const DEPT_2_ID = '33333333-3333-4333-8333-333333333332';
const USER_ID = '55555555-5555-4555-8555-555555555551';

const hrAdminUser: AuthenticatedUser = {
  userId: USER_ID,
  email: 'hr@jl-enterprise.kh',
  tenantId: TENANT_ID,
  sessionId: '66666666-6666-4666-8666-666666666661',
  tokenVersion: 1,
  roleKeys: ['HR_ADMIN'],
};

const customSalaryReviewerUser: AuthenticatedUser = {
  userId: USER_ID,
  email: 'auditor@jl-enterprise.kh',
  tenantId: TENANT_ID,
  sessionId: '66666666-6666-4666-8666-666666666662',
  tokenVersion: 1,
  roleKeys: ['CUSTOM_COMP_AUDITOR'],
};

describe('Core-HR Org, Tenants & Contracts Controllers — Wave 3 RBAC, UUID, Export & Audit Hardening', () => {
  describe('CHR-01 Dynamic RBAC canViewSensitiveSalary (zero hardcoded role-name fallbacks)', () => {
    it('allows custom role when rbacContext.hasSensitiveSalaryGrant === true', async () => {
      const rbac = resolveRbacContext(
        {
          rbacContext: {
            effectiveScope: 'TENANT',
            actorUserId: USER_ID,
            hasSensitiveSalaryGrant: true,
          },
        },
        customSalaryReviewerUser,
      );
      expect(canViewSensitiveSalary(rbac, customSalaryReviewerUser)).toBe(true);

      const getEmployeeById = vi.fn().mockResolvedValue({
        employeeId: EMP_ID,
        userId: USER_ID,
        branchId: BRANCH_ID,
        departmentId: DEPT_ID,
      });
      const listContracts = vi.fn().mockResolvedValue([]);
      const controller = new ContractsController({
        getEmployeeById,
        listContracts,
      } as unknown as CoreHrService);

      await controller.listContracts(
        TENANT_ID,
        customSalaryReviewerUser,
        {
          rbacContext: {
            effectiveScope: 'TENANT',
            actorUserId: USER_ID,
            hasSensitiveSalaryGrant: true,
          },
        },
        EMP_ID,
      );

      expect(listContracts).toHaveBeenCalledWith(TENANT_ID, EMP_ID, {
        includeSalary: true,
      });
    });

    it('denies named HR_ADMIN / OWNER when hasSensitiveSalaryGrant is false or omitted (revoked grant)', async () => {
      const ownerUser: AuthenticatedUser = {
        ...hrAdminUser,
        roleKeys: ['OWNER', 'HR_ADMIN', 'PAYROLL_ADMIN', 'SUPER_ADMIN'],
      };

      const rbacFalse = resolveRbacContext(
        {
          rbacContext: {
            effectiveScope: 'TENANT',
            actorUserId: USER_ID,
            hasSensitiveSalaryGrant: false,
          },
        },
        ownerUser,
      );
      expect(canViewSensitiveSalary(rbacFalse, ownerUser)).toBe(false);

      const rbacOmitted = resolveRbacContext(
        {
          rbacContext: {
            effectiveScope: 'TENANT',
            actorUserId: USER_ID,
          },
        },
        ownerUser,
      );
      expect(canViewSensitiveSalary(rbacOmitted, ownerUser)).toBe(false);

      const getEmployeeById = vi.fn().mockResolvedValue({
        employeeId: EMP_ID,
        userId: USER_ID,
        branchId: BRANCH_ID,
        departmentId: DEPT_ID,
      });
      const listContracts = vi.fn().mockResolvedValue([]);
      const controller = new ContractsController({
        getEmployeeById,
        listContracts,
      } as unknown as CoreHrService);

      await controller.listContracts(
        TENANT_ID,
        ownerUser,
        {
          rbacContext: {
            effectiveScope: 'TENANT',
            actorUserId: USER_ID,
            hasSensitiveSalaryGrant: false,
          },
        },
        EMP_ID,
      );

      expect(listContracts).toHaveBeenCalledWith(TENANT_ID, EMP_ID, {
        includeSalary: false,
      });
    });
  });

  describe('ContractsController — scope, UUID, limit, sorting, audit actor & CSV export', () => {
    it('enforces fail-closed scope, UUID validation, limit validation, null-last validTo sorting, and actorUserId forwarding', async () => {
      const getEmployeeById = vi.fn().mockResolvedValue({
        employeeId: EMP_ID,
        userId: USER_ID,
        branchId: BRANCH_ID,
        departmentId: DEPT_ID,
      });
      const listContracts = vi.fn().mockResolvedValue([
        {
          contractId: CONTRACT_ID,
          tenantId: TENANT_ID,
          employeeId: EMP_ID,
          contractType: 'UDC',
          payBasis: 'MONTHLY_FIXED',
          baseSalary: null,
          salaryCurrency: null,
          status: 'RUNNING',
          validFrom: new Date('2026-01-01T00:00:00.000Z'),
          validTo: null,
          createdAt: new Date('2026-01-01T00:00:00.000Z'),
          updatedAt: new Date('2026-01-01T00:00:00.000Z'),
          version: 1,
        },
        {
          contractId: '77777777-7777-4777-8777-777777777772',
          tenantId: TENANT_ID,
          employeeId: EMP_ID,
          contractType: 'FDC',
          payBasis: 'MONTHLY_FIXED',
          baseSalary: null,
          salaryCurrency: null,
          status: 'EXPIRED',
          validFrom: new Date('2025-01-01T00:00:00.000Z'),
          validTo: new Date('2025-12-31T00:00:00.000Z'),
          createdAt: new Date('2025-01-01T00:00:00.000Z'),
          updatedAt: new Date('2025-12-31T00:00:00.000Z'),
          version: 1,
        },
      ]);
      const createContract = vi.fn().mockResolvedValue({ contractId: CONTRACT_ID });
      const updateContract = vi.fn().mockResolvedValue({ contractId: CONTRACT_ID });

      const controller = new ContractsController({
        getEmployeeById,
        listContracts,
        createContract,
        updateContract,
      } as unknown as CoreHrService);

      await expect(
        controller.listContracts(TENANT_ID, hrAdminUser, {}, 'not-a-uuid'),
      ).rejects.toThrow(BadRequestException);

      await expect(
        controller.listContracts(
          TENANT_ID,
          hrAdminUser,
          {},
          EMP_ID,
          undefined,
          undefined,
          undefined,
          '0',
        ),
      ).rejects.toThrow(BadRequestException);

      await expect(
        controller.listContracts(
          TENANT_ID,
          hrAdminUser,
          {},
          EMP_ID,
          undefined,
          undefined,
          undefined,
          '201',
        ),
      ).rejects.toThrow(BadRequestException);

      await expect(
        controller.listContracts(
          TENANT_ID,
          hrAdminUser,
          {},
          EMP_ID,
          undefined,
          undefined,
          'sideways',
        ),
      ).rejects.toThrow(BadRequestException);

      const sorted = await controller.listContracts(
        TENANT_ID,
        hrAdminUser,
        { rbacContext: { effectiveScope: 'TENANT', actorUserId: USER_ID } },
        EMP_ID,
        undefined,
        'validTo',
        'asc',
      );
      expect(sorted.map((c) => c.contractType)).toEqual(['FDC', 'UDC']);

      // Fails closed when user/rbacContext missing on createContract
      await expect(
        controller.createContract(TENANT_ID, undefined, {}, EMP_ID, {
          contractType: 'UDC',
          payBasis: 'MONTHLY_FIXED',
          baseSalary: '500.00',
          validFrom: '2026-01-01',
        }),
      ).rejects.toThrow(ForbiddenException);
      expect(createContract).not.toHaveBeenCalled();

      // Rejects impossible calendar date 2026-02-31
      await expect(
        controller.createContract(
          TENANT_ID,
          hrAdminUser,
          { rbacContext: { effectiveScope: 'TENANT', actorUserId: USER_ID } },
          EMP_ID,
          {
            contractType: 'FDC',
            payBasis: 'MONTHLY_FIXED',
            baseSalary: '500.00',
            validFrom: '2026-01-01',
            validTo: '2026-02-31',
          },
        ),
      ).rejects.toThrow(BadRequestException);

      // Verifies employee belongs to tenant and forwards actorUserId on create & update
      await controller.createContract(
        TENANT_ID,
        hrAdminUser,
        { rbacContext: { effectiveScope: 'TENANT', actorUserId: USER_ID } },
        EMP_ID,
        {
          contractType: 'UDC',
          payBasis: 'MONTHLY_FIXED',
          baseSalary: '500.00',
          validFrom: '2026-01-01',
        },
      );
      expect(getEmployeeById).toHaveBeenCalledWith(TENANT_ID, EMP_ID, {
        includeSensitive: false,
      });
      expect(createContract).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantId: TENANT_ID,
          employeeId: EMP_ID,
          actorUserId: USER_ID,
        }),
      );

      await expect(
        controller.updateContract(
          TENANT_ID,
          hrAdminUser,
          { rbacContext: { effectiveScope: 'TENANT', actorUserId: USER_ID } },
          EMP_ID,
          'bad-contract-uuid',
          { status: 'EXPIRED' },
        ),
      ).rejects.toThrow(BadRequestException);

      await controller.updateContract(
        TENANT_ID,
        hrAdminUser,
        { rbacContext: { effectiveScope: 'TENANT', actorUserId: USER_ID } },
        EMP_ID,
        CONTRACT_ID,
        { status: 'EXPIRED' },
      );
      expect(updateContract).toHaveBeenCalledWith(
        TENANT_ID,
        EMP_ID,
        CONTRACT_ID,
        expect.objectContaining({
          status: 'EXPIRED',
          actorUserId: USER_ID,
        }),
      );
    });

    it('exports styled .xlsx (with USD/KHR currency format & strict salary masking) and ?format=csv fallback on GET /employees/:employeeId/contracts/export', async () => {
      const getEmployeeById = vi.fn().mockResolvedValue({
        employeeId: EMP_ID,
        userId: USER_ID,
        branchId: BRANCH_ID,
        departmentId: DEPT_ID,
      });
      let mockCurrency: 'USD' | 'KHR' = 'USD';
      let mockSalary = '650.00';
      const listContracts = vi.fn().mockImplementation(
        async (_t: string, _e: string, opts?: { includeSalary?: boolean }) => [
          {
            contractId: CONTRACT_ID,
            tenantId: TENANT_ID,
            employeeId: EMP_ID,
            contractType: 'FDC',
            payBasis: 'MONTHLY_FIXED',
            baseSalary: opts?.includeSalary ? mockSalary : null,
            salaryCurrency: opts?.includeSalary ? mockCurrency : null,
            validFrom: new Date('2026-01-01T00:00:00.000Z'),
            validTo: new Date('2026-12-31T00:00:00.000Z'),
            systemValidFrom: new Date('2026-01-01T00:00:00.000Z'),
            supersedesContractId: null,
            version: 1,
            cumulativeFdcMonths: 12,
            priorCumulativeFdcMonths: 6,
            priorFdcStartDate: new Date('2025-07-01T00:00:00.000Z'),
            priorFdcGrossWagesTotal: opts?.includeSalary ? 3000 : null,
            probationMonths: 3,
            tacitUdcConversionPending: false,
            status: 'RUNNING',
            createdAt: new Date('2026-01-01T00:00:00.000Z'),
            updatedAt: new Date('2026-01-01T00:00:00.000Z'),
          },
        ],
      );

      const controller = new ContractsController({
        getEmployeeById,
        listContracts,
      } as unknown as CoreHrService);

      // 1) Revoked HR_ADMIN without Sensitive grant -> default .xlsx MUST mask salary completely
      const maskedXlsxRes = createMockSpreadsheetResponse();
      await controller.exportContracts(
        TENANT_ID,
        hrAdminUser,
        {
          rbacContext: {
            effectiveScope: 'TENANT',
            actorUserId: USER_ID,
            hasSensitiveSalaryGrant: false,
          },
        },
        maskedXlsxRes.res,
        EMP_ID,
      );
      expect(maskedXlsxRes.headers['Content-Type']).toBe(XLSX_MIME_TYPE);
      expect(maskedXlsxRes.headers['Content-Disposition']).toContain(
        'nexhr-employee-contracts.xlsx',
      );
      expect(maskedXlsxRes.headers['Cache-Control']).toBe('no-store');
      expect(maskedXlsxRes.headers['X-Content-Type-Options']).toBe('nosniff');

      const maskedBuf = maskedXlsxRes.getBody() as Buffer;
      expect(Buffer.isBuffer(maskedBuf)).toBe(true);
      expect(maskedBuf.subarray(0, 4)).toEqual(
        Buffer.from([0x50, 0x4b, 0x03, 0x04]),
      );
      expect(inspectZipSafety(maskedBuf).entryCount).toBeGreaterThan(3);

      const maskedEntries = readZipXmlEntries(maskedBuf);
      const maskedDataXml = `${maskedEntries['xl/worksheets/sheet1.xml'] ?? ''}\n${maskedEntries['xl/sharedStrings.xml'] ?? ''}`;
      expect(maskedDataXml).not.toContain('650');
      expect(maskedDataXml).not.toContain('3000');

      const maskedParsed = await parseSpreadsheetUpload(
        { buffer: maskedBuf, fileName: 'contracts.xlsx' },
        { maxRows: 50, headerRowNumber: 3 },
      );
      expect(maskedParsed.rows[0].values['Base Salary']).toBe('');
      expect(maskedParsed.rows[0].values['Currency']).toBe('');
      expect(maskedParsed.rows[0].values['Prior FDC Gross Wages']).toBe('');

      // 2) Authorized Sensitive grant with USD salary -> native USD currency format in .xlsx
      const usdXlsxRes = createMockSpreadsheetResponse();
      await controller.exportContracts(
        TENANT_ID,
        customSalaryReviewerUser,
        {
          rbacContext: {
            effectiveScope: 'TENANT',
            actorUserId: USER_ID,
            hasSensitiveSalaryGrant: true,
          },
        },
        usdXlsxRes.res,
        EMP_ID,
      );
      const usdBuf = usdXlsxRes.getBody() as Buffer;
      const usdEntries = readZipXmlEntries(usdBuf);
      expect(usdEntries['xl/styles.xml']).toContain('$#,##0.00');
      const usdParsed = await parseSpreadsheetUpload(
        { buffer: usdBuf, fileName: 'contracts-usd.xlsx' },
        { maxRows: 50, headerRowNumber: 3 },
      );
      expect(usdParsed.rows[0].values['Base Salary']).toBe('650');
      expect(usdParsed.rows[0].values['Currency']).toBe('USD');
      expect(usdParsed.rows[0].values['Prior FDC Gross Wages']).toBe('3000');

      // 3) Authorized Sensitive grant with KHR salary -> native KHR currency format in .xlsx
      mockCurrency = 'KHR';
      mockSalary = '2650000';
      const khrXlsxRes = createMockSpreadsheetResponse();
      await controller.exportContracts(
        TENANT_ID,
        customSalaryReviewerUser,
        {
          rbacContext: {
            effectiveScope: 'TENANT',
            actorUserId: USER_ID,
            hasSensitiveSalaryGrant: true,
          },
        },
        khrXlsxRes.res,
        EMP_ID,
      );
      const khrBuf = khrXlsxRes.getBody() as Buffer;
      const khrEntries = readZipXmlEntries(khrBuf);
      expect(khrEntries['xl/styles.xml']).toContain('៛');

      // 4) ?format=csv fallback with masking & CWE-1236 neutralization
      mockCurrency = 'USD';
      mockSalary = '=650.00';
      const maskedCsvRes = createMockSpreadsheetResponse();
      await controller.exportContracts(
        TENANT_ID,
        hrAdminUser,
        {
          rbacContext: {
            effectiveScope: 'TENANT',
            actorUserId: USER_ID,
            hasSensitiveSalaryGrant: false,
          },
        },
        maskedCsvRes.res,
        EMP_ID,
        undefined,
        undefined,
        undefined,
        'csv',
      );
      expect(maskedCsvRes.headers['Content-Type']).toBe(CSV_MIME_TYPE);
      const maskedCsv = maskedCsvRes.getBody() as string;
      expect(maskedCsv.startsWith(UTF8_BOM)).toBe(true);
      expect(maskedCsv).not.toContain('650.00');
      expect(maskedCsv).not.toContain('3000');

      const unmaskedCsvRes = createMockSpreadsheetResponse();
      await controller.exportContracts(
        TENANT_ID,
        customSalaryReviewerUser,
        {
          rbacContext: {
            effectiveScope: 'TENANT',
            actorUserId: USER_ID,
            hasSensitiveSalaryGrant: true,
          },
        },
        unmaskedCsvRes.res,
        EMP_ID,
        undefined,
        undefined,
        undefined,
        'csv',
      );
      const unmaskedCsv = unmaskedCsvRes.getBody() as string;
      expect(unmaskedCsv.startsWith(UTF8_BOM)).toBe(true);
      expect(unmaskedCsv).toContain("'=650.00");
      expect(unmaskedCsv).toContain(',USD,');
      expect(unmaskedCsv).toContain(',3000,');

      // 5) Invalid ?format=pdf rejected with 400
      await expect(
        controller.exportContracts(
          TENANT_ID,
          hrAdminUser,
          { rbacContext: { effectiveScope: 'TENANT', actorUserId: USER_ID } },
          createMockSpreadsheetResponse().res,
          EMP_ID,
          undefined,
          undefined,
          undefined,
          'pdf',
        ),
      ).rejects.toThrow(BadRequestException);

      // Swagger dual content map & RBAC metadata parity
      expect(
        Reflect.getMetadata(
          SWAGGER_API_PRODUCES,
          ContractsController.prototype.exportContracts,
        ),
      ).toEqual([XLSX_MIME_TYPE, CSV_MIME_TYPE]);
      const responses = Reflect.getMetadata(
        SWAGGER_API_RESPONSE,
        ContractsController.prototype.exportContracts,
      ) as Record<string, { content?: Record<string, unknown> }>;
      expect(responses['200']?.content?.[XLSX_MIME_TYPE]).toBeDefined();
      expect(responses['200']?.content?.[CSV_MIME_TYPE]).toBeDefined();

      const exportPerm = Reflect.getMetadata(
        REQUIRE_PERMISSION_KEY,
        ContractsController.prototype.exportContracts,
      ) as PermissionRequirement;
      expect(exportPerm).toEqual({
        target: 'core-hr:contracts:export',
        scope: 'TENANT',
        sensitivity: 'Sensitive',
      });
      const updatePerm = Reflect.getMetadata(
        REQUIRE_PERMISSION_KEY,
        ContractsController.prototype.updateContract,
      ) as PermissionRequirement;
      expect(updatePerm).toEqual({
        target: 'core-hr:salary:write',
        scope: 'TENANT',
        sensitivity: 'Sensitive',
      });
    });
  });

  describe('BranchesController, DepartmentsController & TenantsController — UUID pipes, scope exports & audit actor', () => {
    it('exports scoped branches CSV with UTF-8 BOM + CWE-1236 neutralization and validates UUID on PATCH :id', async () => {
      const now = new Date('2026-01-01T00:00:00.000Z');
      const listBranches = vi.fn().mockResolvedValue([
        {
          branchId: BRANCH_ID,
          tenantId: TENANT_ID,
          branchName: '=CMD() Phnom Penh HQ សាខាភ្នំពេញ',
          isPilot: true,
          radiusMeters: 150,
          deviceIps: ['192.168.1.10'],
          latitude: 11.5564,
          longitude: 104.9282,
          geofencePolygon: null,
          createdAt: now,
          updatedAt: now,
        },
        {
          branchId: BRANCH_2_ID,
          tenantId: TENANT_ID,
          branchName: 'Prek Pnov Branch',
          isPilot: false,
          radiusMeters: 200,
          deviceIps: [],
          latitude: 11.65,
          longitude: 104.86,
          geofencePolygon: null,
          createdAt: now,
          updatedAt: now,
        },
      ]);
      const createBranch = vi.fn().mockResolvedValue({ branchId: BRANCH_ID });
      const updateBranch = vi.fn().mockResolvedValue({ branchId: BRANCH_ID });

      const controller = new BranchesController({
        listBranches,
        createBranch,
        updateBranch,
      } as unknown as CoreHrService);

      // BRANCH scope exports styled .xlsx by default with numeric geofence columns + CWE-1236 neutralization
      const xlsxRes = createMockSpreadsheetResponse();
      await controller.exportBranches(
        TENANT_ID,
        hrAdminUser,
        {
          rbacContext: {
            effectiveScope: 'BRANCH',
            actorUserId: USER_ID,
            actorBranchId: BRANCH_ID,
          },
        },
        xlsxRes.res,
      );
      expect(xlsxRes.headers['Content-Type']).toBe(XLSX_MIME_TYPE);
      expect(xlsxRes.headers['Content-Disposition']).toContain(
        'nexhr-branches.xlsx',
      );
      const branchBuf = xlsxRes.getBody() as Buffer;
      expect(branchBuf.subarray(0, 4)).toEqual(
        Buffer.from([0x50, 0x4b, 0x03, 0x04]),
      );
      expect(inspectZipSafety(branchBuf).entryCount).toBeGreaterThan(3);
      const parsedBranches = await parseSpreadsheetUpload(
        { buffer: branchBuf, fileName: 'nexhr-branches.xlsx' },
        { maxRows: 50, headerRowNumber: 3 },
      );
      expect(parsedBranches.totalRows).toBe(1);
      expect(parsedBranches.rows[0].values['Branch Name']).toBe(
        "'=CMD() Phnom Penh HQ សាខាភ្នំពេញ",
      );
      expect(parsedBranches.rows[0].values['Geofence Radius (m)']).toBe('150');
      expect(parsedBranches.rows[0].values['Latitude']).toBe('11.5564');
      expect(parsedBranches.rows[0].values['Longitude']).toBe('104.9282');

      // BRANCH scope ?format=csv fallback sees only own branch
      const csvRes = createMockSpreadsheetResponse();
      await controller.exportBranches(
        TENANT_ID,
        hrAdminUser,
        {
          rbacContext: {
            effectiveScope: 'BRANCH',
            actorUserId: USER_ID,
            actorBranchId: BRANCH_ID,
          },
        },
        csvRes.res,
        undefined,
        undefined,
        undefined,
        'csv',
      );
      expect(csvRes.headers['Content-Type']).toBe(CSV_MIME_TYPE);
      const csv = csvRes.getBody() as string;
      expect(csv.startsWith(UTF8_BOM)).toBe(true);
      expect(csv).toContain("'=CMD() Phnom Penh HQ សាខាភ្នំពេញ");
      expect(csv).not.toContain('Prek Pnov Branch');

      // Rejects invalid limit and invalid UUID on PATCH :id
      await expect(
        controller.listBranches(
          TENANT_ID,
          hrAdminUser,
          { rbacContext: { effectiveScope: 'TENANT', actorUserId: USER_ID } },
          undefined,
          undefined,
          undefined,
          '0',
        ),
      ).rejects.toThrow(BadRequestException);

      expect(() =>
        controller.updateBranch(TENANT_ID, hrAdminUser, 'not-a-uuid', {
          branchName: 'HQ',
        }),
      ).toThrow(BadRequestException);

      // Forwards actorUserId on create & update
      await controller.createBranch(TENANT_ID, hrAdminUser, {
        branchName: 'HQ',
      });
      expect(createBranch).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantId: TENANT_ID,
          branchName: 'HQ',
          actorUserId: USER_ID,
        }),
      );

      await controller.updateBranch(TENANT_ID, hrAdminUser, BRANCH_ID, {
        branchName: 'HQ Main',
      });
      expect(updateBranch).toHaveBeenCalledWith(
        TENANT_ID,
        BRANCH_ID,
        expect.objectContaining({
          branchName: 'HQ Main',
          actorUserId: USER_ID,
        }),
      );

      // Verify export route path metadata & same permission as GET /branches
      expect(
        Reflect.getMetadata(
          PATH_METADATA,
          BranchesController.prototype.exportBranches,
        ),
      ).toBe('export');
      expect(
        Reflect.getMetadata(
          REQUIRE_PERMISSION_KEY,
          BranchesController.prototype.exportBranches,
        ),
      ).toEqual(
        Reflect.getMetadata(
          REQUIRE_PERMISSION_KEY,
          BranchesController.prototype.listBranches,
        ),
      );
    });

    it('exports scoped departments CSV, validates optional branchId/parentDeptId UUIDs, blocks cross-branch query, and forwards actorUserId', async () => {
      const now = new Date('2026-01-01T00:00:00.000Z');
      const listDepartments = vi.fn().mockResolvedValue([
        {
          departmentId: DEPT_ID,
          tenantId: TENANT_ID,
          branchId: BRANCH_ID,
          parentDeptId: null,
          deptName: '+SUM(A1) Production ផលិតកម្ម',
          costCenterCode: 'CC-PROD',
          createdAt: now,
          updatedAt: now,
        },
        {
          departmentId: DEPT_2_ID,
          tenantId: TENANT_ID,
          branchId: BRANCH_2_ID,
          parentDeptId: null,
          deptName: 'Logistics',
          costCenterCode: 'CC-LOG',
          createdAt: now,
          updatedAt: now,
        },
      ]);
      const createDepartment = vi.fn().mockResolvedValue({ departmentId: DEPT_ID });
      const updateDepartment = vi.fn().mockResolvedValue({ departmentId: DEPT_ID });

      const controller = new DepartmentsController({
        listDepartments,
        createDepartment,
        updateDepartment,
      } as unknown as CoreHrService);

      // Malformed optional branchId UUID -> 400
      await expect(
        controller.listDepartments(
          TENANT_ID,
          hrAdminUser,
          { rbacContext: { effectiveScope: 'TENANT', actorUserId: USER_ID } },
          undefined,
          undefined,
          undefined,
          undefined,
          'not-a-uuid',
        ),
      ).rejects.toThrow(BadRequestException);

      // Cross-branch query under BRANCH scope -> 403
      await expect(
        controller.exportDepartments(
          TENANT_ID,
          hrAdminUser,
          {
            rbacContext: {
              effectiveScope: 'BRANCH',
              actorUserId: USER_ID,
              actorBranchId: BRANCH_ID,
            },
          },
          createMockSpreadsheetResponse().res,
          undefined,
          BRANCH_2_ID,
        ),
      ).rejects.toThrow(ForbiddenException);

      // GROUP scope exports styled .xlsx by default with CWE-1236 neutralization & Khmer Unicode
      const deptXlsxRes = createMockSpreadsheetResponse();
      await controller.exportDepartments(
        TENANT_ID,
        hrAdminUser,
        {
          rbacContext: {
            effectiveScope: 'GROUP',
            actorUserId: USER_ID,
            actorDepartmentId: DEPT_ID,
          },
        },
        deptXlsxRes.res,
      );
      expect(deptXlsxRes.headers['Content-Type']).toBe(XLSX_MIME_TYPE);
      expect(deptXlsxRes.headers['Content-Disposition']).toContain(
        'nexhr-departments.xlsx',
      );
      const deptBuf = deptXlsxRes.getBody() as Buffer;
      expect(deptBuf.subarray(0, 4)).toEqual(
        Buffer.from([0x50, 0x4b, 0x03, 0x04]),
      );
      const parsedDepts = await parseSpreadsheetUpload(
        { buffer: deptBuf, fileName: 'nexhr-departments.xlsx' },
        { maxRows: 50, headerRowNumber: 3 },
      );
      expect(parsedDepts.totalRows).toBe(1);
      expect(parsedDepts.rows[0].values['Department Name']).toBe(
        "'+SUM(A1) Production ផលិតកម្ម",
      );
      expect(parsedDepts.rows[0].values['Cost Center Code']).toBe('CC-PROD');

      // GROUP scope ?format=csv fallback exports only own department with CWE-1236 neutralization
      const deptCsvRes = createMockSpreadsheetResponse();
      await controller.exportDepartments(
        TENANT_ID,
        hrAdminUser,
        {
          rbacContext: {
            effectiveScope: 'GROUP',
            actorUserId: USER_ID,
            actorDepartmentId: DEPT_ID,
          },
        },
        deptCsvRes.res,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        'csv',
      );
      expect(deptCsvRes.headers['Content-Type']).toBe(CSV_MIME_TYPE);
      const csv = deptCsvRes.getBody() as string;
      expect(csv.startsWith(UTF8_BOM)).toBe(true);
      expect(csv).toContain("'+SUM(A1) Production ផលិតកម្ម");
      expect(csv).not.toContain('Logistics');

      // PATCH :id rejects malformed UUID
      expect(() =>
        controller.updateDepartment(TENANT_ID, hrAdminUser, 'bad-id', {
          deptName: 'Updated',
        }),
      ).toThrow(BadRequestException);

      await controller.createDepartment(TENANT_ID, hrAdminUser, {
        deptName: 'Engineering',
      });
      expect(createDepartment).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantId: TENANT_ID,
          deptName: 'Engineering',
          actorUserId: USER_ID,
        }),
      );

      await controller.updateDepartment(TENANT_ID, hrAdminUser, DEPT_ID, {
        deptName: 'Engineering QA',
      });
      expect(updateDepartment).toHaveBeenCalledWith(
        TENANT_ID,
        DEPT_ID,
        expect.objectContaining({
          deptName: 'Engineering QA',
          actorUserId: USER_ID,
        }),
      );
    });

    it('forwards actorUserId on TenantsController.updateCurrentTenant and fails closed without user', async () => {
      const updateTenant = vi.fn().mockResolvedValue({ tenantId: TENANT_ID });
      const controller = new TenantsController({
        updateTenant,
      } as unknown as CoreHrService);

      expect(() =>
        controller.updateCurrentTenant(TENANT_ID, undefined, {
          companyName: 'JL Enterprise',
        }),
      ).toThrow(ForbiddenException);

      await controller.updateCurrentTenant(TENANT_ID, hrAdminUser, {
        companyName: 'JL Enterprise Updated',
      });
      expect(updateTenant).toHaveBeenCalledWith(
        TENANT_ID,
        expect.objectContaining({
          companyName: 'JL Enterprise Updated',
          actorUserId: USER_ID,
        }),
      );
    });
  });
});

