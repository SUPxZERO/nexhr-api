import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import diff, { type Difference } from 'microdiff';
import type { SpreadsheetFormat } from '../../../../common/dto/spreadsheet-io.dto';
import {
  DEFAULT_MAX_EXPORT_ROWS,
  buildUtf8BomCsv,
} from '../../../../common/utils/csv-export.util';
import {
  CSV_MIME_TYPE,
  XLSX_MIME_TYPE,
  buildStyledExcelWorkbook,
  type ExcelColumnDef,
} from '../../../../common/utils/excel-workbook.util';
import {
  FORBIDDEN_PROTOTYPE_KEYS,
  assertNoPrototypePollution,
} from '../../../../common/utils/prototype-pollution.util';
import type { KnowledgeSnapshot } from '../../../../core/knowledge-prep/knowledge-prep.interfaces';
import { KnowledgePrepService } from '../../../../core/knowledge-prep/knowledge-prep.service';
import {
  DYNAMIC_CONFIG_REPOSITORY,
  type IDynamicConfigRepository,
  type ListFilterSortQuery,
  type RuleModuleKeyValue,
  type RuleSnapshotRecord,
  type SaveSnapshotAndDiffResult,
} from '../../data-access/interfaces/dynamic-config.repository.interface';
import { validateCambodiaStatutoryFloors } from './approval-condition-validator';

export const SNAPSHOT_EXPORT_CSV_HEADERS = [
  'snapshotId',
  'moduleKey',
  'entityType',
  'versionTag',
  'version',
  'status',
  'validFrom',
  'validTo',
  'isStatutoryOverride',
  'frozenHash',
  'entryKey',
  'entryValue',
] as const;

const SNAPSHOT_EXCEL_COLUMNS: readonly ExcelColumnDef[] = [
  { key: 'snapshotId', header: 'Snapshot ID', type: 'text', width: 38 },
  { key: 'moduleKey', header: 'Module Key', type: 'text', width: 22 },
  { key: 'entityType', header: 'Entity Type', type: 'text', width: 22 },
  { key: 'versionTag', header: 'Version Tag', type: 'text', width: 20 },
  { key: 'version', header: 'Version', type: 'integer', align: 'right', width: 12 },
  { key: 'status', header: 'Status', type: 'text', align: 'center', width: 16 },
  { key: 'validFrom', header: 'Valid From (UTC)', type: 'datetime', width: 20 },
  { key: 'validTo', header: 'Valid To (UTC)', type: 'datetime', width: 20 },
  {
    key: 'isStatutoryOverride',
    header: 'Statutory Override',
    type: 'text',
    align: 'center',
    width: 18,
  },
  { key: 'frozenHash', header: 'Frozen SHA-256 Hash', type: 'text', width: 42 },
  { key: 'entryKey', header: 'Policy Entry Key', type: 'text', width: 32 },
  { key: 'entryValue', header: 'Policy Entry Value', type: 'text', width: 42 },
];

const ROLLBACKABLE_SNAPSHOT_STATUSES = new Set(['PUBLISHED', 'SUPERSEDED']);
const MAX_SNAPSHOT_FLATTEN_DEPTH = 16;

function normalizeUuid(value: string | null | undefined): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function flattenPolicyPayload(
  value: unknown,
  prefix = '',
  depth = 0,
  out: Array<[string, string]> = [],
): Array<[string, string]> {
  if (depth > MAX_SNAPSHOT_FLATTEN_DEPTH) {
    out.push([prefix || 'root', JSON.stringify(value)]);
    return out;
  }
  if (value === null || value === undefined) {
    if (prefix) {
      out.push([prefix, '']);
    }
    return out;
  }
  if (typeof value !== 'object' || value instanceof Date) {
    if (prefix) {
      out.push([
        prefix,
        value instanceof Date ? value.toISOString() : String(value),
      ]);
    }
    return out;
  }
  if (Array.isArray(value)) {
    out.push([prefix || 'root', JSON.stringify(value)]);
    return out;
  }

  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((k) => !FORBIDDEN_PROTOTYPE_KEYS.has(k))
    .sort();
  if (keys.length === 0) {
    if (prefix) {
      out.push([prefix, '{}']);
    }
    return out;
  }
  for (const key of keys) {
    const nextPrefix = prefix ? `${prefix}.${key}` : key;
    flattenPolicyPayload(record[key], nextPrefix, depth + 1, out);
  }
  return out;
}

export interface SnapshotCsvExportResult {
  filename: string;
  frozenHash: string;
  rowCount: number;
  csv: string;
}

export interface SnapshotSpreadsheetExportResult {
  format: SpreadsheetFormat;
  filenameBase: string;
  filename: string;
  mimeType: string;
  frozenHash: string;
  rowCount: number;
  xlsxBuffer?: Buffer;
  csv?: string;
}

export interface RunSandboxDraftInput {
  tenantId: string;
  moduleKey: RuleModuleKeyValue;
  entityType: string;
  entityId?: string | null;
  versionTag: string;
  baseVersion: number;
  currentPayload: Record<string, unknown>;
  proposedPayload: Record<string, unknown>;
  impactJson?: Record<string, unknown> | null;
  summaryEn: string;
  summaryKh: string;
  validFrom: Date;
  validTo?: Date | null;
  isStatutoryOverride: boolean;
  overrideJustification?: string | null;
  supersedesId?: string | null;
  requestedById: string;
}

export interface PrepareRollbackInput {
  tenantId: string;
  moduleKey: RuleModuleKeyValue;
  entityType: string;
  entityId?: string | null;
  targetSnapshotId: string;
  newVersionTag: string;
  baseVersion: number;
  currentPayload: Record<string, unknown>;
  rollbackTargetPayload: Record<string, unknown>;
  summaryEn: string;
  summaryKh: string;
  validFrom: Date;
  requestedById: string;
}

export interface SandboxPreviewResult {
  diff: Difference[];
  hasChanges: boolean;
  frozenHash: string;
  persisted: SaveSnapshotAndDiffResult;
}

@Injectable()
export class SandboxRollbackGovernanceService {
  constructor(
    @Inject(DYNAMIC_CONFIG_REPOSITORY)
    private readonly repository: IDynamicConfigRepository,
    private readonly knowledgePrep: KnowledgePrepService,
  ) {}

  listSnapshots(
    tenantId: string,
    moduleKey?: RuleModuleKeyValue,
    options?: ListFilterSortQuery,
  ): Promise<RuleSnapshotRecord[]> {
    return this.repository.listSnapshots(tenantId, moduleKey, options);
  }

  async exportSnapshot(
    tenantId: string,
    snapshotId: string,
    format: SpreadsheetFormat = 'xlsx',
  ): Promise<SnapshotSpreadsheetExportResult> {
    const snapshot = await this.repository.findSnapshotById(
      tenantId,
      snapshotId,
    );
    if (!snapshot) {
      throw new NotFoundException(`Snapshot "${snapshotId}" not found.`);
    }

    const entries = flattenPolicyPayload(snapshot.rulePayload);
    const safeModule = snapshot.moduleKey
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, '_');
    const safeTag = snapshot.versionTag
      .replace(/[^A-Za-z0-9._-]/g, '_')
      .slice(0, 64);
    const filenameBase = `nexhr-snapshot-${safeModule}-${safeTag || snapshot.snapshotId}`;

    if (format === 'csv') {
      const baseMeta = [
        snapshot.snapshotId,
        snapshot.moduleKey,
        snapshot.entityType ?? '',
        snapshot.versionTag,
        snapshot.version,
        snapshot.status,
        snapshot.validFrom,
        snapshot.validTo ?? '',
        snapshot.isStatutoryOverride ? 'true' : 'false',
        snapshot.frozenHash,
      ] as const;

      const rows: Array<readonly unknown[]> =
        entries.length > 0
          ? entries.map(([k, v]) => [...baseMeta, k, v])
          : [[...baseMeta, '', '']];

      const csv = buildUtf8BomCsv(SNAPSHOT_EXPORT_CSV_HEADERS, rows, {
        maxRows: DEFAULT_MAX_EXPORT_ROWS,
      });

      return {
        format: 'csv',
        filenameBase,
        filename: `${filenameBase}.csv`,
        mimeType: CSV_MIME_TYPE,
        frozenHash: snapshot.frozenHash,
        rowCount: rows.length,
        csv,
      };
    }

    const baseRow = {
      snapshotId: snapshot.snapshotId,
      moduleKey: snapshot.moduleKey,
      entityType: snapshot.entityType ?? '',
      versionTag: snapshot.versionTag,
      version: snapshot.version,
      status: snapshot.status,
      validFrom: snapshot.validFrom,
      validTo: snapshot.validTo ?? '',
      isStatutoryOverride: snapshot.isStatutoryOverride ? 'Yes' : 'No',
      frozenHash: snapshot.frozenHash,
    };

    const excelRows =
      entries.length > 0
        ? entries.map(([entryKey, entryValue]) => ({
            ...baseRow,
            entryKey,
            entryValue,
          }))
        : [{ ...baseRow, entryKey: '', entryValue: '' }];

    const xlsxBuffer = await buildStyledExcelWorkbook({
      sheetName: 'Rule Snapshot',
      title: `NEXHR Knowledge Rule Snapshot — ${snapshot.moduleKey}`,
      subtitle: `Version: ${snapshot.versionTag} (v${snapshot.version}) | Status: ${snapshot.status} | Frozen SHA-256: ${snapshot.frozenHash.slice(0, 16)}…`,
      columns: SNAPSHOT_EXCEL_COLUMNS,
      rows: excelRows,
      footerNote: `Snapshot Frozen SHA-256: ${snapshot.frozenHash}`,
      maxRows: DEFAULT_MAX_EXPORT_ROWS,
    });

    return {
      format: 'xlsx',
      filenameBase,
      filename: `${filenameBase}.xlsx`,
      mimeType: XLSX_MIME_TYPE,
      frozenHash: snapshot.frozenHash,
      rowCount: excelRows.length,
      xlsxBuffer,
    };
  }

  async exportSnapshotCsv(
    tenantId: string,
    snapshotId: string,
  ): Promise<SnapshotCsvExportResult> {
    const exported = await this.exportSnapshot(tenantId, snapshotId, 'csv');
    return {
      filename: exported.filename,
      frozenHash: exported.frozenHash,
      rowCount: exported.rowCount,
      csv: exported.csv ?? '',
    };
  }

  computeDiff(
    before: Record<string, unknown>,
    after: Record<string, unknown>,
  ): Difference[] {
    return diff(before, after);
  }

  computeFrozenHash(payload: Record<string, unknown>): string {
    const canonical = this.canonicalize(payload);
    return createHash('sha256').update(canonical, 'utf8').digest('hex');
  }

  async runSandboxAndSaveSnapshot(
    input: RunSandboxDraftInput,
  ): Promise<SandboxPreviewResult> {
    assertNoPrototypePollution(input.currentPayload, 'currentPayload');
    assertNoPrototypePollution(input.proposedPayload, 'proposedPayload');
    if (input.impactJson !== undefined && input.impactJson !== null) {
      assertNoPrototypePollution(input.impactJson, 'impactJson');
    }

    if (input.isStatutoryOverride && !input.overrideJustification?.trim()) {
      throw new BadRequestException(
        'Statutory override changes require a non-empty overrideJustification for WORM governance.',
      );
    }

    validateCambodiaStatutoryFloors(
      input.moduleKey,
      input.proposedPayload,
      input.isStatutoryOverride,
      input.overrideJustification,
    );

    if (input.validTo && input.validTo.getTime() <= input.validFrom.getTime()) {
      throw new BadRequestException('validTo must be strictly after validFrom.');
    }

    const changes = this.computeDiff(input.currentPayload, input.proposedPayload);
    const frozenHash = this.computeFrozenHash(input.proposedPayload);

    const persisted = await this.repository.saveSnapshotAndDiff({
      tenantId: input.tenantId,
      moduleKey: input.moduleKey,
      entityType: input.entityType,
      entityId: input.entityId ?? null,
      versionTag: input.versionTag,
      baseVersion: input.baseVersion,
      rulePayload: input.proposedPayload,
      proposedJson: input.proposedPayload,
      diffJson: changes,
      impactJson: {
        ...(input.impactJson ?? {}),
        diffCount: changes.length,
        ...(input.isStatutoryOverride
          ? { overrideJustification: input.overrideJustification?.trim() }
          : {}),
      },
      frozenHash,
      summaryEn: input.summaryEn,
      summaryKh: input.summaryKh,
      validFrom: input.validFrom,
      validTo: input.validTo ?? null,
      isStatutoryOverride: input.isStatutoryOverride,
      status: 'SANDBOXED',
      supersedesId: input.supersedesId ?? null,
      revertOfId: null,
      requestedById: input.requestedById,
    });

    return {
      diff: changes,
      hasChanges: changes.length > 0,
      frozenHash,
      persisted,
    };
  }

  async freezeSnapshotById(
    tenantId: string,
    snapshotId: string,
    actorUserId: string,
  ): Promise<KnowledgeSnapshot<Record<string, unknown>>> {
    const source = await this.repository.findSnapshotById(tenantId, snapshotId);
    if (!source) {
      throw new NotFoundException(`Snapshot "${snapshotId}" not found.`);
    }

    if (source.status !== 'SANDBOXED' && source.status !== 'DRAFT') {
      throw new ConflictException(
        `Snapshot "${snapshotId}" cannot be frozen from status "${source.status}" (expected SANDBOXED or DRAFT).`,
      );
    }

    const workflows =
      (await this.repository.findRulePublishWorkflowsForSnapshot?.(
        tenantId,
        source.snapshotId,
        source.changeRequestId,
      )) ?? [];

    const rejectedWorkflow = workflows.find((wf) => wf.decision === 'REJECTED');
    if (rejectedWorkflow) {
      throw new ForbiddenException(
        `Cannot freeze snapshot "${snapshotId}" because rule.publish workflow "${rejectedWorkflow.workflowId}" was REJECTED.`,
      );
    }

    const creatorId = source.createdByUserId ?? null;
    const creatorNorm = normalizeUuid(creatorId);
    const actorNorm = normalizeUuid(actorUserId);
    const approvedWorkflow =
      workflows.find(
        (wf) =>
          wf.decision === 'APPROVED' &&
          Boolean(wf.approverId) &&
          normalizeUuid(wf.approverId) !== normalizeUuid(wf.requesterId) &&
          (!creatorNorm || normalizeUuid(wf.approverId) !== creatorNorm),
      ) ?? null;

    // Four-Eyes SoD: frozenBy !== createdBy (case-insensitive UUID) OR an APPROVED
    // ApprovalWorkflowInstance for rule.publish approved by a distinct approver.
    // Fail closed if creatorId is missing and no APPROVED rule.publish workflow exists.
    if ((!creatorNorm || actorNorm === creatorNorm) && !approvedWorkflow) {
      const reason =
        'Four-Eyes SoD violation: snapshot creator cannot freeze their own snapshot without an APPROVED rule.publish workflow instance.';
      if (typeof this.repository.appendWormAuditEntry === 'function') {
        await this.repository.appendWormAuditEntry({
          tenantId,
          actorUserId,
          actorKind: 'HUMAN',
          snapshotId: source.snapshotId,
          changeRequestId: source.changeRequestId ?? null,
          action: 'SNAPSHOT_FREEZE_SOD_DENIED',
          entityType: source.moduleKey,
          entityId: source.snapshotId,
          isStatutoryOverride: source.isStatutoryOverride,
          summaryEn: reason,
          summaryKh:
            'បដិសេធដោយសារការរំលោភគោលការណ៍ Four-Eyes SoD៖ អ្នកបង្កើត Snapshot មិនអាច Freeze Snapshot របស់ខ្លួនបានទេ។',
          beforeAfterJson: {
            snapshotId: source.snapshotId,
            moduleKey: source.moduleKey,
            versionTag: source.versionTag,
            createdByUserId: creatorId,
            attemptedFrozenBy: actorUserId,
            reason,
          },
        });
      }
      throw new ForbiddenException(reason);
    }

    // Promotes SANDBOXED -> PUBLISHED (preserving isStatutoryOverride, supersedesId, revertOfId),
    // marks prior PUBLISHED snapshots SUPERSEDED (validTo = now), updates linked ChangeRequest -> PUBLISHED,
    // and appends SNAPSHOT_FROZEN WORM entry inside a single transaction.
    return this.knowledgePrep.freezeSnapshot<Record<string, unknown>>({
      tenantId,
      moduleKey: source.moduleKey,
      payload: source.rulePayload,
      validFrom: source.validFrom,
      validTo: source.validTo,
      createdBy: creatorId ?? actorUserId,
      frozenBy: actorUserId,
      snapshotId: source.snapshotId,
      isStatutoryOverride: source.isStatutoryOverride,
      supersedesId: source.supersedesId,
      revertOfId: source.revertOfId,
      approvalWorkflowId:
        approvedWorkflow?.workflowId ?? source.approvalWorkflowId ?? null,
      changeRequestId: source.changeRequestId ?? null,
      recordWormAudit: true,
    });
  }

  async prepareRollbackSnapshot(
    input: PrepareRollbackInput,
  ): Promise<SandboxPreviewResult> {
    assertNoPrototypePollution(input.currentPayload, 'currentPayload');
    assertNoPrototypePollution(
      input.rollbackTargetPayload,
      'rollbackTargetPayload',
    );

    // Forward-only rollback (D18): never deletes or mutates prior frozen snapshots.
    const targetSnapshot = await this.repository.findSnapshotById(
      input.tenantId,
      input.targetSnapshotId,
    );
    if (!targetSnapshot) {
      throw new NotFoundException(
        `Target rollback snapshot "${input.targetSnapshotId}" not found.`,
      );
    }

    if (targetSnapshot.moduleKey !== input.moduleKey) {
      throw new BadRequestException(
        `Target rollback snapshot moduleKey "${targetSnapshot.moduleKey}" does not match requested moduleKey "${input.moduleKey}".`,
      );
    }

    if (!ROLLBACKABLE_SNAPSHOT_STATUSES.has(targetSnapshot.status)) {
      throw new ConflictException(
        `Target rollback snapshot "${input.targetSnapshotId}" has status "${targetSnapshot.status}" and cannot be used as a rollback target (expected PUBLISHED or SUPERSEDED).`,
      );
    }

    // Use the immutable stored rulePayload of the target snapshot when rolling back
    // so callers cannot spoof an arbitrary rollback target payload.
    const authoritativeRollbackPayload = targetSnapshot.rulePayload;
    const changes = this.computeDiff(
      input.currentPayload,
      authoritativeRollbackPayload,
    );
    const frozenHash = this.computeFrozenHash(authoritativeRollbackPayload);

    const persisted = await this.repository.saveSnapshotAndDiff({
      tenantId: input.tenantId,
      moduleKey: input.moduleKey,
      entityType: input.entityType,
      entityId: input.entityId ?? null,
      versionTag: input.newVersionTag,
      baseVersion: input.baseVersion,
      rulePayload: authoritativeRollbackPayload,
      proposedJson: authoritativeRollbackPayload,
      diffJson: changes,
      impactJson: {
        rollbackTargetSnapshotId: input.targetSnapshotId,
        diffCount: changes.length,
      },
      frozenHash,
      summaryEn: input.summaryEn,
      summaryKh: input.summaryKh,
      validFrom: input.validFrom,
      validTo: null,
      isStatutoryOverride: false,
      status: 'SANDBOXED',
      supersedesId: null,
      revertOfId: input.targetSnapshotId,
      requestedById: input.requestedById,
    });

    if (typeof this.repository.appendWormAuditEntry === 'function') {
      await this.repository.appendWormAuditEntry({
        tenantId: input.tenantId,
        actorUserId: input.requestedById,
        actorKind: 'HUMAN',
        snapshotId: persisted.snapshot.snapshotId,
        changeRequestId: persisted.changeRequest.changeRequestId,
        action: 'SNAPSHOT_ROLLBACK_PREPARED',
        entityType: input.moduleKey,
        entityId: persisted.snapshot.snapshotId,
        isStatutoryOverride: false,
        summaryEn: `Prepared forward-only rollback snapshot "${input.newVersionTag}" reverting to "${input.targetSnapshotId}".`,
        summaryKh: input.summaryKh,
        beforeAfterJson: {
          targetSnapshotId: input.targetSnapshotId,
          newSnapshotId: persisted.snapshot.snapshotId,
          versionTag: input.newVersionTag,
          diffCount: changes.length,
          frozenHash,
        },
      });
    }

    return {
      diff: changes,
      hasChanges: changes.length > 0,
      frozenHash,
      persisted,
    };
  }

  private canonicalize(value: unknown): string {
    if (value === null || typeof value !== 'object') {
      return JSON.stringify(value);
    }

    if (Array.isArray(value)) {
      return `[${value.map((item) => this.canonicalize(item)).join(',')}]`;
    }

    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    const entries = keys.map(
      (key) => `${JSON.stringify(key)}:${this.canonicalize(record[key])}`,
    );
    return `{${entries.join(',')}}`;
  }
}
