import { describe, expect, it } from 'vitest';
import type {
  FrozenRuleContext,
  RulePipelineStrategies,
} from './rule-engine.interfaces';
import { RulePipelineRunner } from './rule-pipeline.runner';

interface RawCandidate {
  readonly id: string;
  readonly score: number;
  readonly active: boolean;
}

interface NormalizedFacts {
  readonly candidates: readonly RawCandidate[];
}

interface EvaluatedRule {
  readonly id: string;
  readonly weightedScore: number;
  readonly passed: boolean;
}

const sampleContext: FrozenRuleContext = {
  snapshotId: 'snap-001',
  tenantId: 'tenant-jl',
  moduleKey: 'recruitment',
  frozenHash: 'abc123def456',
  validFrom: new Date('2026-01-01T00:00:00.000Z'),
  validTo: null,
  rulesPayload: { multiplier: 2, minScore: 50 },
};

describe('RulePipelineRunner', () => {
  it('executes all 5 stages in order and emits a complete RuleExecutionTraceRecord', async () => {
    const runner = new RulePipelineRunner<
      RawCandidate[],
      NormalizedFacts,
      EvaluatedRule,
      EvaluatedRule[],
      { summary: string; traceId: string }
    >();

    const executionOrder: string[] = [];

    const strategies: RulePipelineStrategies<
      RawCandidate[],
      NormalizedFacts,
      EvaluatedRule,
      EvaluatedRule[],
      { summary: string; traceId: string }
    > = {
      factNormalizer: {
        normalize(input) {
          executionOrder.push('facts');
          return { candidates: input };
        },
      },
      ruleEvaluator: {
        evaluate(facts, ctx) {
          executionOrder.push('rule');
          const multiplier = Number(ctx.rulesPayload.multiplier ?? 1);
          const minScore = Number(ctx.rulesPayload.minScore ?? 0);
          return facts.candidates.map((c) => {
            const weightedScore = c.score * multiplier;
            return {
              id: c.id,
              weightedScore,
              passed: c.active && weightedScore >= minScore,
            };
          });
        },
      },
      filterStrategy: {
        filter(items) {
          executionOrder.push('filter');
          return items.filter((item) => item.passed);
        },
      },
      rankStrategy: {
        rank(items) {
          executionOrder.push('rank');
          return [...items].sort((a, b) => b.weightedScore - a.weightedScore);
        },
      },
      explainBuilder: {
        build(_facts, ranked, ctx, trace) {
          executionOrder.push('explain');
          return {
            summary: `${ctx.moduleKey}: ranked ${String(ranked.length)} candidate(s)`,
            traceId: trace.traceId,
          };
        },
      },
    };

    const input: RawCandidate[] = [
      { id: 'c1', score: 20, active: true },
      { id: 'c2', score: 30, active: true },
      { id: 'c3', score: 40, active: false },
      { id: 'c4', score: 45, active: true },
    ];

    const result = await runner.execute(input, sampleContext, strategies, 'actor-1');

    expect(executionOrder).toEqual(['facts', 'rule', 'filter', 'rank', 'explain']);
    expect(result.ranked).toEqual([
      { id: 'c4', weightedScore: 90, passed: true },
      { id: 'c2', weightedScore: 60, passed: true },
    ]);
    expect(result.explain.summary).toBe('recruitment: ranked 2 candidate(s)');
    expect(result.explain.traceId).toBe(result.trace.traceId);

    expect(result.trace).toBeDefined();
    expect(result.trace.traceId.length).toBeGreaterThan(0);
    expect(result.trace.snapshotId).toBe('snap-001');
    expect(result.trace.tenantId).toBe('tenant-jl');
    expect(result.trace.moduleKey).toBe('recruitment');
    expect(result.trace.frozenHash).toBe('abc123def456');
    expect(result.trace.actorId).toBe('actor-1');
    expect(result.trace.ruleMatchesCount).toBe(4);
    expect(result.trace.filteredCount).toBe(2);
    expect(result.trace.rankedCount).toBe(2);
    expect(result.trace.executedAt).toBeInstanceOf(Date);
    expect(result.trace.stageTimingsMs.total).toBeGreaterThanOrEqual(0);
    expect(result.trace.stageTimingsMs.facts).toBeGreaterThanOrEqual(0);
    expect(result.trace.stageTimingsMs.rule).toBeGreaterThanOrEqual(0);
    expect(result.trace.stageTimingsMs.filter).toBeGreaterThanOrEqual(0);
    expect(result.trace.stageTimingsMs.rank).toBeGreaterThanOrEqual(0);
    expect(result.trace.stageTimingsMs.explain).toBeGreaterThanOrEqual(0);
  });

  it('produces deterministic output across repeated executions and strategy swaps', async () => {
    const runner = new RulePipelineRunner<number[], number[], number, number[], string>();

    const makeStrategies = (
      descending: boolean,
    ): RulePipelineStrategies<number[], number[], number, number[], string> => ({
      factNormalizer: { normalize: (input) => [...input] },
      ruleEvaluator: { evaluate: (facts) => facts.map((n) => n * 2) },
      filterStrategy: { filter: (items) => items.filter((n) => n >= 10) },
      rankStrategy: {
        rank: (items) => [...items].sort((a, b) => (descending ? b - a : a - b)),
      },
      explainBuilder: {
        build: (_facts, ranked) => ranked.join(','),
      },
    });

    const input = [3, 10, 5, 8];
    const first = await runner.execute(input, sampleContext, makeStrategies(true));
    const second = await runner.execute(input, sampleContext, makeStrategies(true));
    const swapped = await runner.execute(input, sampleContext, makeStrategies(false));

    expect(first.ranked).toEqual([20, 16, 10]);
    expect(second.ranked).toEqual(first.ranked);
    expect(second.explain).toBe(first.explain);
    expect(first.trace.traceId).not.toBe(second.trace.traceId);
    expect(swapped.ranked).toEqual([10, 16, 20]);
    expect(swapped.explain).toBe('10,16,20');
  });

  it('freezes emitted trace records and re-throws stage errors without swallowing', async () => {
    const runner = new RulePipelineRunner<number[], number[], number, number[], string>();
    const okResult = await runner.execute([1, 2], sampleContext, {
      factNormalizer: { normalize: (i) => i },
      ruleEvaluator: { evaluate: (f) => f },
      filterStrategy: { filter: (i) => i },
      rankStrategy: { rank: (i) => i },
      explainBuilder: { build: () => 'ok' },
    });
    expect(Object.isFrozen(okResult.trace)).toBe(true);
    expect(Object.isFrozen(okResult.trace.stageTimingsMs)).toBe(true);

    const boom = new Error('stage-rule-boom');
    await expect(
      runner.execute([1, 2], sampleContext, {
        factNormalizer: { normalize: (i) => i },
        ruleEvaluator: {
          evaluate: () => {
            throw boom;
          },
        },
        filterStrategy: { filter: (i) => i },
        rankStrategy: { rank: (i) => i },
        explainBuilder: { build: () => 'ok' },
      }),
    ).rejects.toBe(boom);

    await expect(
      runner.execute(
        [1],
        { ...sampleContext, snapshotId: '   ' },
        {
          factNormalizer: { normalize: (i) => i },
          ruleEvaluator: { evaluate: (f) => f },
          filterStrategy: { filter: (i) => i },
          rankStrategy: { rank: (i) => i },
          explainBuilder: { build: () => 'ok' },
        },
      ),
    ).rejects.toThrow(/non-empty snapshotId/);
  });

  it('deep-freezes FrozenRuleContext during execution and validates date/array stage invariants', async () => {
    const runner = new RulePipelineRunner<number[], number[], number, number[], string>();

    // Mid-pipeline mutation of rulesPayload must throw TypeError under strict mode
    await expect(
      runner.execute([1], sampleContext, {
        factNormalizer: {
          normalize: (input, ctx) => {
            (ctx.rulesPayload as Record<string, unknown>).multiplier = 999;
            return input;
          },
        },
        ruleEvaluator: { evaluate: (f) => f },
        filterStrategy: { filter: (i) => i },
        rankStrategy: { rank: (i) => i },
        explainBuilder: { build: () => 'ok' },
      }),
    ).rejects.toThrow(TypeError);
    expect(sampleContext.rulesPayload.multiplier).toBe(2);

    // Invalid validTo < validFrom fails closed
    await expect(
      runner.execute(
        [1],
        {
          ...sampleContext,
          validFrom: new Date('2026-06-01T00:00:00.000Z'),
          validTo: new Date('2026-01-01T00:00:00.000Z'),
        },
        {
          factNormalizer: { normalize: (i) => i },
          ruleEvaluator: { evaluate: (f) => f },
          filterStrategy: { filter: (i) => i },
          rankStrategy: { rank: (i) => i },
          explainBuilder: { build: () => 'ok' },
        },
      ),
    ).rejects.toThrow(/validTo/);

    // Non-array return from Stage 2 fails closed with clear message
    await expect(
      runner.execute([1], sampleContext, {
        factNormalizer: { normalize: (i) => i },
        ruleEvaluator: { evaluate: () => null as unknown as number[] },
        filterStrategy: { filter: (i) => i },
        rankStrategy: { rank: (i) => i },
        explainBuilder: { build: () => 'ok' },
      }),
    ).rejects.toThrow(/must return an array/);
  });
});
