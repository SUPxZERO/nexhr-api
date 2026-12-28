import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type {
  FrozenRuleContext,
  RuleExecutionResult,
  RuleExecutionTraceRecord,
  RulePipelineStrategies,
} from './rule-engine.interfaces';

function roundMs(durationMs: number): number {
  return Math.round(durationMs * 1000) / 1000;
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
      !ctx.snapshotId?.trim() ||
      !ctx.tenantId?.trim() ||
      !ctx.moduleKey?.trim() ||
      !ctx.frozenHash?.trim()
    ) {
      throw new Error(
        'RulePipelineRunner requires non-empty snapshotId, tenantId, moduleKey, and frozenHash in FrozenRuleContext.',
      );
    }

    const traceId = randomUUID();
    const executedAt = new Date();
    const totalStart = performance.now();
    let activeStage: 'FACTS' | 'RULE' | 'FILTER' | 'RANK' | 'EXPLAIN' = 'FACTS';

    try {
      // Stage 1: Facts
      activeStage = 'FACTS';
      const factsStart = performance.now();
      const facts = await strategies.factNormalizer.normalize(input, ctx);
      const factsMs = performance.now() - factsStart;

      // Stage 2: Rule
      activeStage = 'RULE';
      const ruleStart = performance.now();
      const evaluated = await strategies.ruleEvaluator.evaluate(facts, ctx);
      const ruleMs = performance.now() - ruleStart;

      // Stage 3: Filter
      activeStage = 'FILTER';
      const filterStart = performance.now();
      const filtered = await strategies.filterStrategy.filter(evaluated, ctx);
      const filterMs = performance.now() - filterStart;

      // Stage 4: Rank
      activeStage = 'RANK';
      const rankStart = performance.now();
      const ranked = await strategies.rankStrategy.rank(filtered, ctx);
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
        snapshotId: ctx.snapshotId,
        tenantId: ctx.tenantId,
        moduleKey: ctx.moduleKey,
        frozenHash: ctx.frozenHash,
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
        ctx,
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
        `Rule pipeline failed at stage=${activeStage} traceId=${traceId} tenantId=${ctx.tenantId} moduleKey=${ctx.moduleKey} snapshotId=${ctx.snapshotId}: ${message}`,
      );
      throw error;
    }
  }
}
