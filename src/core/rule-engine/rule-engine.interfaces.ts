import type {
  IDryRunSandboxHook,
  ISnapshotFreezeHook,
  IWormChainRecorderHook,
} from '../knowledge-prep/knowledge-prep.interfaces';

/**
 * Shared RuleEngineCore contracts for the 5-stage deterministic pipeline:
 *   Facts -> Rule -> Filter -> Rank -> Explain
 *
 * Shared across all 4 rule-driven domain modules:
 *   1. AuthRbac (AuthIamModule)
 *   2. AttendanceLeave (AttendanceLeaveModule)
 *   3. PayrollCompliance (PayrollComplianceModule)
 *   4. Recruitment (RecruitmentModule)
 */

export interface FrozenRuleContext {
  readonly snapshotId: string;
  readonly tenantId: string;
  readonly moduleKey: string;
  readonly frozenHash: string;
  readonly validFrom: Date;
  readonly validTo: Date | null;
  readonly rulesPayload: Readonly<Record<string, unknown>>;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface RuleStageTimingsMs {
  readonly facts: number;
  readonly rule: number;
  readonly filter: number;
  readonly rank: number;
  readonly explain: number;
  readonly total: number;
}

export interface RuleExecutionTraceRecord {
  readonly traceId: string;
  readonly snapshotId: string;
  readonly tenantId: string;
  readonly moduleKey: string;
  readonly frozenHash: string;
  readonly stageTimingsMs: RuleStageTimingsMs;
  readonly ruleMatchesCount: number;
  readonly filteredCount: number;
  readonly rankedCount: number;
  readonly executedAt: Date;
  readonly actorId?: string;
}

export interface RuleExecutionResult<TRanked, TExplain> {
  readonly ranked: TRanked;
  readonly explain: TExplain;
  readonly trace: RuleExecutionTraceRecord;
}

export interface FactNormalizer<TInput, TFacts> {
  normalize(input: TInput, ctx: FrozenRuleContext): TFacts | Promise<TFacts>;
}

export interface RuleEvaluator<TFacts, TRuleOut> {
  evaluate(facts: TFacts, ctx: FrozenRuleContext): TRuleOut[] | Promise<TRuleOut[]>;
}

export interface FilterStrategy<TRuleOut> {
  filter(items: TRuleOut[], ctx: FrozenRuleContext): TRuleOut[] | Promise<TRuleOut[]>;
}

export interface RankStrategy<TRuleOut, TRanked> {
  rank(items: TRuleOut[], ctx: FrozenRuleContext): TRanked | Promise<TRanked>;
}

export interface ExplainBuilder<TFacts, TRanked, TExplain> {
  build(
    facts: TFacts,
    ranked: TRanked,
    ctx: FrozenRuleContext,
    trace: RuleExecutionTraceRecord,
  ): TExplain | Promise<TExplain>;
}

export interface RulePipelineStrategies<
  TInput,
  TFacts,
  TRuleOut,
  TRanked,
  TExplain,
> {
  readonly factNormalizer: FactNormalizer<TInput, TFacts>;
  readonly ruleEvaluator: RuleEvaluator<TFacts, TRuleOut>;
  readonly filterStrategy: FilterStrategy<TRuleOut>;
  readonly rankStrategy: RankStrategy<TRuleOut, TRanked>;
  readonly explainBuilder: ExplainBuilder<TFacts, TRanked, TExplain>;
}

/**
 * Single unified DI token shared across `core/rule-engine` and `core/knowledge-prep`.
 */
export const KNOWLEDGE_REPOSITORY_TOKEN = Symbol.for(
  'NEXHR_KNOWLEDGE_REPOSITORY_TOKEN',
);

/**
 * Unified `IKnowledgeRepository` contract combining runtime active-snapshot loading
 * and execution trace persistence with 6-stage KnowledgePrepCore sandbox/freeze/WORM hooks.
 */
export interface IKnowledgeRepository
  extends IDryRunSandboxHook,
    ISnapshotFreezeHook,
    IWormChainRecorderHook {
  findActiveSnapshot(
    tenantId: string,
    moduleKey: string,
    at?: Date,
    fallbackPayload?: Readonly<Record<string, unknown>>,
  ): Promise<FrozenRuleContext>;

  saveExecutionTraces(traces: readonly RuleExecutionTraceRecord[]): Promise<void>;
}
