import { Inject, Injectable, Optional } from '@nestjs/common';
import { createHash } from 'node:crypto';
import diff from 'microdiff';
import {
  KNOWLEDGE_REPOSITORY_TOKEN,
  type FrozenRuleContext,
  type IKnowledgeRepository,
  type RuleExecutionTraceRecord,
} from '../rule-engine/rule-engine.interfaces';
import type {
  AppendWormRecordInput,
  DryRunSandboxInput,
  DryRunVarianceReport,
  FreezeSnapshotInput,
  IDryRunSandboxHook,
  ISnapshotFreezeHook,
  IWormChainRecorderHook,
  KnowledgeSnapshot,
  WormAuditEntry,
} from './knowledge-prep.interfaces';

const MAX_CANONICAL_DEPTH = 64;
const FORBIDDEN_CANONICAL_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

function canonicalize(
  value: unknown,
  depth = 0,
  ancestors = new WeakSet<object>(),
): unknown {
  if (typeof value === 'bigint') {
    return value.toString();
  }
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (depth > MAX_CANONICAL_DEPTH) {
    throw new Error(
      `Canonical payload exceeds maximum nesting depth (${MAX_CANONICAL_DEPTH}).`,
    );
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (ancestors.has(value)) {
    throw new Error('Circular reference detected in canonical payload.');
  }
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map((item) => canonicalize(item, depth + 1, ancestors));
    }
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = Object.create(null) as Record<
      string,
      unknown
    >;
    for (const key of Object.keys(record).sort()) {
      if (FORBIDDEN_CANONICAL_KEYS.has(key)) {
        throw new Error(
          `Forbidden key "${key}" rejected in canonical payload.`,
        );
      }
      sorted[key] = canonicalize(record[key], depth + 1, ancestors);
    }
    return sorted;
  } finally {
    ancestors.delete(value);
  }
}

/**
 * Shared KnowledgePrepCore service implementing the 6-stage lifecycle helpers
 * (`Define -> Create -> Rule -> Freeze -> Execute -> Record`).
 *
 * Pure deterministic helpers (`computeDiff`, `computeFrozenHash`, `computeWormEntryHash`)
 * work out of the box; persistence hooks (`runDryRunSandbox`, `freezeSnapshot`,
 * `appendWormRecord`, `findActiveSnapshot`, `saveExecutionTraces`) delegate to the
 * unified `IKnowledgeRepository`.
 */
@Injectable()
export class KnowledgePrepService {
  private dryRunHook?: IDryRunSandboxHook;
  private freezeHook?: ISnapshotFreezeHook;
  private wormHook?: IWormChainRecorderHook;

  constructor(
    @Optional()
    @Inject(KNOWLEDGE_REPOSITORY_TOKEN)
    private readonly repository?: IKnowledgeRepository,
  ) {
    if (repository) {
      this.dryRunHook = repository;
      this.freezeHook = repository;
      this.wormHook = repository;
    }
  }

  registerDryRunHook(hook: IDryRunSandboxHook): void {
    this.dryRunHook = hook;
  }

  registerFreezeHook(hook: ISnapshotFreezeHook): void {
    this.freezeHook = hook;
  }

  registerWormHook(hook: IWormChainRecorderHook): void {
    this.wormHook = hook;
  }

  /**
   * Computes a structured variance report between baseline and proposed config
   * objects using `microdiff`.
   */
  computeDiff(
    moduleKey: string,
    before: Record<string, unknown>,
    after: Record<string, unknown>,
  ): DryRunVarianceReport {
    const changes = diff(before, after);
    let addedCount = 0;
    let changedCount = 0;
    let removedCount = 0;

    for (const change of changes) {
      if (change.type === 'CREATE') {
        addedCount += 1;
      } else if (change.type === 'CHANGE') {
        changedCount += 1;
      } else if (change.type === 'REMOVE') {
        removedCount += 1;
      }
    }

    return {
      moduleKey,
      hasChanges: changes.length > 0,
      changes,
      addedCount,
      changedCount,
      removedCount,
      executedAt: new Date(),
    };
  }

  /**
   * Computes a deterministic SHA-256 hex digest over canonicalized JSON payload.
   */
  computeFrozenHash(payload: unknown): string {
    const serialized = JSON.stringify(canonicalize(payload));
    return createHash('sha256').update(serialized, 'utf8').digest('hex');
  }

  /**
   * Computes the chained SHA-256 digest for an append-only WORM audit record:
   *   SHA256(prevHash || canonicalJson(entryWithoutHash))
   */
  computeWormEntryHash(
    prevHash: string,
    entry: Omit<WormAuditEntry, 'entryHash'>,
  ): string {
    const serialized = JSON.stringify(canonicalize(entry));
    return createHash('sha256')
      .update(`${prevHash}||${serialized}`, 'utf8')
      .digest('hex');
  }

  /**
   * Resolves the active `PUBLISHED` snapshot for `(tenantId, moduleKey)` with
   * deterministic fallback when no published snapshot exists yet.
   */
  async findActiveSnapshot(
    tenantId: string,
    moduleKey: string,
    at: Date = new Date(),
    fallbackPayload: Readonly<Record<string, unknown>> = {},
  ): Promise<FrozenRuleContext> {
    if (this.repository) {
      return this.repository.findActiveSnapshot(
        tenantId,
        moduleKey,
        at,
        fallbackPayload,
      );
    }
    return {
      snapshotId: `fallback:${tenantId}:${moduleKey}`,
      tenantId,
      moduleKey,
      frozenHash: this.computeFrozenHash({
        tenantId,
        moduleKey,
        payload: fallbackPayload,
      }),
      validFrom: new Date(0),
      validTo: null,
      rulesPayload: fallbackPayload,
      metadata: {
        source: 'DETERMINISTIC_FALLBACK',
        isFallback: true,
      },
    };
  }

  async saveExecutionTraces(
    traces: readonly RuleExecutionTraceRecord[],
  ): Promise<void> {
    if (this.repository) {
      await this.repository.saveExecutionTraces(traces);
    }
  }

  /**
   * Stage 3 (Rule): Executes proposed changes inside a rolled-back DB sandbox
   * and returns the `microdiff` variance report.
   */
  async runDryRunSandbox(
    input: DryRunSandboxInput,
  ): Promise<DryRunVarianceReport> {
    if (this.dryRunHook) {
      return this.dryRunHook.execute(input);
    }
    return this.computeDiff(input.moduleKey, input.baseline, input.proposed);
  }

  /**
   * Stage 4 (Freeze): Mints or promotes an immutable `KnowledgeSnapshot` stamped
   * with its canonical SHA-256 `frozenHash`.
   */
  async freezeSnapshot<TPayload = Record<string, unknown>>(
    input: FreezeSnapshotInput<TPayload>,
  ): Promise<KnowledgeSnapshot<TPayload>> {
    const frozenHash = this.computeFrozenHash(input.payload);
    const hook = this.freezeHook ?? this.repository;
    if (!hook) {
      throw new Error(
        'KnowledgePrepService.freezeSnapshot requires IKnowledgeRepository or a registered freeze hook.',
      );
    }
    return hook.freeze(input, frozenHash);
  }

  /**
   * Stage 6 (Record): Appends a tamper-evident entry into `worm_audit_logs`.
   */
  async appendWormRecord(input: AppendWormRecordInput): Promise<WormAuditEntry> {
    const hook = this.wormHook ?? this.repository;
    if (!hook) {
      throw new Error(
        'KnowledgePrepService.appendWormRecord requires IKnowledgeRepository or a registered worm hook.',
      );
    }
    return hook.append(input);
  }
}
