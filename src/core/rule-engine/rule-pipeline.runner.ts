import { Injectable } from '@nestjs/common';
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
  async execute(
    input: TInput,
    ctx: FrozenRuleContext,
    strategies: RulePipelineStrategies<TInput, TFacts, TRuleOut, TRanked, TExplain>,
    actorId?: string,
  ): Promise<RuleExecutionResult<TRanked, TExplain>> {
    const executedAt = new Date();
    const totalStart = performance.now();

    // Stage 1: Facts
    const factsStart = performance.now();
    const facts = await strategies.factNormalizer.normalize(input, ctx);
    const factsMs = performance.now() - factsStart;

    // Stage 2: Rule
    const ruleStart = performance.now();
    const evaluated = await strategies.ruleEvaluator.evaluate(facts, ctx);
    const ruleMs = performance.now() - ruleStart;

    // Stage 3: Filter
    const filterStart = performance.now();
    const filtered = await strategies.filterStrategy.filter(evaluated, ctx);
    const filterMs = performance.now() - filterStart;

    // Stage 4: Rank
    const rankStart = performance.now();
    const ranked = await strategies.rankStrategy.rank(filtered, ctx);
    const rankMs = performance.now() - rankStart;

    const rankedCount = Array.isArray(ranked) ? ranked.length : ranked == null ? 0 : 1;

    // Build trace skeleton before Explain so ExplainBuilder can reference traceId & timings
    const explainStart = performance.now();
    const provisionalTrace: RuleExecutionTraceRecord = {
      traceId: randomUUID(),
      snapshotId: ctx.snapshotId,
      tenantId: ctx.tenantId,
      moduleKey: ctx.moduleKey,
      frozenHash: ctx.frozenHash,
      stageTimingsMs: {
        facts: roundMs(factsMs),
        rule: roundMs(ruleMs),
        filter: roundMs(filterMs),
        rank: roundMs(rankMs),
        explain: 0,
        total: roundMs(performance.now() - totalStart),
      },
      ruleMatchesCount: evaluated.length,
      filteredCount: filtered.length,
      rankedCount,
      executedAt,
      ...(actorId !== undefined ? { actorId } : {}),
    };

    // Stage 5: Explain
    const explain = await strategies.explainBuilder.build(
      facts,
      ranked,
      ctx,
      provisionalTrace,
    );
    const explainMs = performance.now() - explainStart;
    const totalMs = performance.now() - totalStart;

    const trace: RuleExecutionTraceRecord = {
      ...provisionalTrace,
      stageTimingsMs: {
        facts: roundMs(factsMs),
        rule: roundMs(ruleMs),
        filter: roundMs(filterMs),
        rank: roundMs(rankMs),
        explain: roundMs(explainMs),
        total: roundMs(totalMs),
      },
    };

    return {
      ranked,
      explain,
      trace,
    };
  }
}
