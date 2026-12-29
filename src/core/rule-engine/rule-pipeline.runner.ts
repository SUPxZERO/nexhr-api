import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type {
  FrozenRuleContext,
  RuleExecutionResult,
  RuleExecutionTraceRecord,
  RulePipelineStrategies,
} from './rule-engine.interfaces';

function roundMs(durationMs: number): number {
  if (!Number.isFinite(durationMs) || durationMs <= 0) {
    return 0;
  }
  return Math.round(durationMs * 1000) / 1000;
}

const MAX_FREEZE_DEPTH = 32;

function deepCloneAndFreeze<T>(
  value: T,
  depth = 0,
  seen = new WeakMap<object, unknown>(),
): T {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (depth > MAX_FREEZE_DEPTH) {
    throw new Error(
      `FrozenRuleContext exceeds maximum nesting depth (${MAX_FREEZE_DEPTH}).`,
    );
  }
  if (value instanceof Date) {
    return new Date(value.getTime()) as unknown as T;
  }
  if (seen.has(value as object)) {
    return seen.get(value as object) as T;
  }
  if (Array.isArray(value)) {
    const clone: unknown[] = [];
    seen.set(value as object, clone);
    for (let i = 0; i < value.length; i += 1) {
      clone.push(deepCloneAndFreeze(value[i], depth + 1, seen));
    }
    return Object.freeze(clone) as unknown as T;
  }
  const record = value as Record<string, unknown>;
  const clone: Record<string, unknown> = {};
  seen.set(value as object, clone);
  for (const key of Object.keys(record)) {
    clone[key] = deepCloneAndFreeze(record[key], depth + 1, seen);
  }
  return Object.freeze(clone) as unknown as T;
}

/**
 * Generic 5-stage deterministic rule pipeline orchestrator:
 *   1. Facts   (FactNormalizer)
 *   2. Rule    (RuleEvaluator)
 *   3. Filter  (FilterStrategy)
 *   4. Rank    (RankStrategy)
 *   5. Explain (ExplainBuilder)
 *
 * Domain modules plug in pure strategy implementations without modifying
 * this runner. Every execution emits a non-null RuleExecutionTraceRecord.
 */
@Injectable()
export class RulePipelineRunner<
  TInput = unknown,
  TFacts = unknown,
  TRuleOut = unknown,
  TRanked = unknown,
  TExplain = unknown,
> {
  private readonly logger = new Logger(RulePipelineRunner.name);

  async execute(
    input: TInput,
    ctx: FrozenRuleContext,
    strategies: RulePipelineStrategies<TInput, TFacts, TRuleOut, TRanked, TExplain>,
    actorId?: string,
  ): Promise<RuleExecutionResult<TRanked, TExplain>> {
    if (
      !ctx ||
      !ctx.snapshotId?.trim() ||
      !ctx.tenantId?.trim() ||
      !ctx.moduleKey?.trim() ||
      !ctx.frozenHash?.trim()
    ) {
      throw new Error(
        'RulePipelineRunner requires non-empty snapshotId, tenantId, moduleKey, and frozenHash in FrozenRuleContext.',
      );
    }

    if (!(ctx.validFrom instanceof Date) || Number.isNaN(ctx.validFrom.getTime())) {
      throw new Error(
        'RulePipelineRunner requires a valid Date for FrozenRuleContext.validFrom.',
      );
    }
    if (
      ctx.validTo !== null &&
      (!(ctx.validTo instanceof Date) ||
        Number.isNaN(ctx.validTo.getTime()) ||
        ctx.validTo.getTime() < ctx.validFrom.getTime())
    ) {
      throw new Error(
        'RulePipelineRunner requires FrozenRuleContext.validTo to be null or a valid Date >= validFrom.',
      );
    }

    if (
      !strategies?.factNormalizer ||
      !strategies?.ruleEvaluator ||
      !strategies?.filterStrategy ||
      !strategies?.rankStrategy ||
      !strategies?.explainBuilder
    ) {
      throw new Error(
        'RulePipelineRunner requires all 5 stage strategies (factNormalizer, ruleEvaluator, filterStrategy, rankStrategy, explainBuilder).',
      );
    }

    const frozenCtx: FrozenRuleContext = Object.freeze({
      snapshotId: ctx.snapshotId.trim(),
      tenantId: ctx.tenantId.trim(),
      moduleKey: ctx.moduleKey.trim(),
      frozenHash: ctx.frozenHash.trim(),
      validFrom: new Date(ctx.validFrom.getTime()),
      validTo: ctx.validTo ? new Date(ctx.validTo.getTime()) : null,
      rulesPayload: deepCloneAndFreeze(ctx.rulesPayload ?? {}),
      ...(ctx.metadata !== undefined
        ? { metadata: deepCloneAndFreeze(ctx.metadata) }
        : {}),
    });

    const traceId = randomUUID();
    const executedAt = new Date();
    const totalStart = performance.now();
    let activeStage: 'FACTS' | 'RULE' | 'FILTER' | 'RANK' | 'EXPLAIN' = 'FACTS';

    try {
      // Stage 1: Facts
      activeStage = 'FACTS';
      const factsStart = performance.now();
      const facts = await strategies.factNormalizer.normalize(input, frozenCtx);
      const factsMs = performance.now() - factsStart;

      // Stage 2: Rule
      activeStage = 'RULE';
      const ruleStart = performance.now();
      const evaluated = await strategies.ruleEvaluator.evaluate(
        facts,
        frozenCtx,
      );
      if (!Array.isArray(evaluated)) {
        throw new Error(
          'RulePipelineRunner Stage 2 (ruleEvaluator.evaluate) must return an array.',
        );
      }
      const ruleMs = performance.now() - ruleStart;

      // Stage 3: Filter
      activeStage = 'FILTER';
      const filterStart = performance.now();
      const filtered = await strategies.filterStrategy.filter(
        evaluated,
        frozenCtx,
      );
      if (!Array.isArray(filtered)) {
        throw new Error(
          'RulePipelineRunner Stage 3 (filterStrategy.filter) must return an array.',
        );
      }
      const filterMs = performance.now() - filterStart;

      // Stage 4: Rank
      activeStage = 'RANK';
      const rankStart = performance.now();
      const ranked = await strategies.rankStrategy.rank(filtered, frozenCtx);
      const rankMs = performance.now() - rankStart;

      const rankedCount = Array.isArray(ranked) ? ranked.length : ranked == null ? 0 : 1;

      // Build immutable provisional trace before Explain so ExplainBuilder can reference traceId & timings
      activeStage = 'EXPLAIN';
      const explainStart = performance.now();
      const provisionalTimings = Object.freeze({
        facts: roundMs(factsMs),
        rule: roundMs(ruleMs),
        filter: roundMs(filterMs),
        rank: roundMs(rankMs),
        explain: 0,
        total: roundMs(performance.now() - totalStart),
      });
      const provisionalTrace: RuleExecutionTraceRecord = Object.freeze({
        traceId,
        snapshotId: frozenCtx.snapshotId,
        tenantId: frozenCtx.tenantId,
        moduleKey: frozenCtx.moduleKey,
        frozenHash: frozenCtx.frozenHash,
        stageTimingsMs: provisionalTimings,
        ruleMatchesCount: evaluated.length,
        filteredCount: filtered.length,
        rankedCount,
        executedAt,
        ...(actorId !== undefined ? { actorId } : {}),
      });

      // Stage 5: Explain
      const explain = await strategies.explainBuilder.build(
        facts,
        ranked,
        frozenCtx,
        provisionalTrace,
      );
      const explainMs = performance.now() - explainStart;
      const totalMs = performance.now() - totalStart;

      const trace: RuleExecutionTraceRecord = Object.freeze({
        ...provisionalTrace,
        stageTimingsMs: Object.freeze({
          facts: roundMs(factsMs),
          rule: roundMs(ruleMs),
          filter: roundMs(filterMs),
          rank: roundMs(rankMs),
          explain: roundMs(explainMs),
          total: roundMs(totalMs),
        }),
      });

      return {
        ranked,
        explain,
        trace,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(
        `Rule pipeline failed at stage=${activeStage} traceId=${traceId} tenantId=${frozenCtx.tenantId} moduleKey=${frozenCtx.moduleKey} snapshotId=${frozenCtx.snapshotId}: ${message}`,
      );
      throw error;
    }
  }
}
