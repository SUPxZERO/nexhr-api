import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { randomUUID } from 'node:crypto';
import { FieldEncryptionService } from '../../../../core/crypto/field-encryption.service';
import { KnowledgePrepService } from '../../../../core/knowledge-prep/knowledge-prep.service';
import { CV_EVAL_QUEUE } from '../../../../core/queues/queues.tokens';
import type {
  FrozenRuleContext,
  RulePipelineStrategies,
} from '../../../../core/rule-engine/rule-engine.interfaces';
import { RulePipelineRunner } from '../../../../core/rule-engine/rule-pipeline.runner';
import { R2StorageService } from '../../../../core/storage/r2-storage.service';
import {
  IRecruitmentRepository,
  JobWithRubricRecord,
  RECRUITMENT_REPOSITORY,
  RecruitmentRankTier,
  RubricWeightsRecord,
  SavedCandidateRecord,
  SkillGraphEdgeRecord,
  SkillGraphRelationType,
  UpsertInterviewScorecardInput,
  UpsertSkillGraphEdgeInput,
} from '../../data-access/interfaces/recruitment.repository.interface';
import {
  BilingualSkillGraphService,
  type CanonicalSkillNode,
  type SkillGraphMatchResult,
} from './bilingual-skill-graph.service';
import {
  CriteriaInterviewIntelService,
  type AggregatedScorecardsResult,
  type CriteriaEvaluationMatrixResult,
  type CriterionVerdict,
  type CriterionVerdictStatus,
  type ExecutiveCandidateDigest,
  type ParsedNaturalLanguageQuery,
  type TailoredInterviewGuideResult,
} from './criteria-interview-intel.service';
import {
  CvAuthenticityExtractorService,
  type AuthenticityReport,
  type EvidenceSpan,
  type PiiRedactionBox,
  type SkillEvidenceTarget,
  type StructuredCvProfile,
} from './cv-authenticity-extractor.service';
import {
  computeBm25CorpusStats,
  extractSnapshotScoringOverrides,
  HybridScoringTaxonomyService,
  normalizeRubricConfig,
  type EducationTier,
  type EmbeddingEngineTag,
  type HybridEvaluationResult,
  type TierCutoffs,
} from './hybrid-scoring-taxonomy.service';
import {
  JobPipelineBlindScreeningService,
  type BlindSafeCandidateView,
  type BlindScreenResult,
  type CandidatePiiFields,
} from './job-pipeline-blind-screening.service';
import {
  LocalOnnxEmbeddingService,
  type EmbeddingEngineKind,
  type RerankerEngineKind,
} from './local-onnx-embedding.service';
import {
  INTEGRATIONS_TELEGRAM_CV_RECEIVED_EVENT,
  RecruitmentEcosystemService,
  type CambodianOfferCostSimulation,
  type CompileOfferLetterPdfInput,
  type SimulateCambodianOfferCostInput,
  type StoredRecruitmentPdfResult,
  type SuggestedInterviewSlotsResult,
  type TelegramApplyLinkResult,
  type TelegramCvReceivedEvent,
  type TimeBoxedBlindUnmaskResult,
} from './recruitment-ecosystem.service';
import {
  RubricSimulatorService,
  type RubricSimulationResult,
  type SimulatableCandidate,
  type SimulatableRubricInput,
} from './rubric-simulator.service';
import {
  LOCAL_CV_PARSER_CONFIG,
  ZeroCostParserOcrService,
  type CvSectionKey,
  type ParsedCvDocument,
} from './zero-cost-parser-ocr.service';

const CANDIDATE_APPLICATIONS_TABLE = 'candidate_applications';
const CANDIDATE_PII_ENC_COLUMN = 'candidate_pii_enc';
const MAX_BATCH_UPLOAD_FILES = 25;
const PRESIGNED_CV_TTL_SECONDS = 300;
const TELEGRAM_API_HOST = 'api.telegram.org';
const MAX_TELEGRAM_DOWNLOAD_BYTES = LOCAL_CV_PARSER_CONFIG.maxFileSizeBytes;

export interface CvEvalQueueBatchPort {
  add(
    name: string,
    data: Record<string, unknown>,
    opts?: Record<string, unknown>,
  ): Promise<unknown>;
}

export interface GlassBoxEvaluationInput {
  tenantId: string;
  actorUserId: string;
  job: JobWithRubricRecord;
  parsedCv: ParsedCvDocument;
  candidateName?: string;
  candidateEmail?: string;
  candidatePhone?: string;
  jobDescriptionText?: string;
  yearsSinceRelevantExperience?: number;
  educationTier?: EducationTier;
}

export interface GlassBoxEvaluationBundle {
  snapshotId: string;
  frozenHash: string;
  snapshotSource: string;
  authenticityReport: AuthenticityReport;
  structuredProfile: StructuredCvProfile;
  sanitizedSections: Record<CvSectionKey, string>;
  blindScreen: BlindScreenResult;
  skillGraphMatch: SkillGraphMatchResult;
  evaluation: HybridEvaluationResult;
  evidenceSpans: EvidenceSpan[];
  piiRedactionBoxes: PiiRedactionBox[];
  criteriaMatrix: CriteriaEvaluationMatrixResult;
  executiveDigest: ExecutiveCandidateDigest;
  embeddingEngine: EmbeddingEngineKind;
  pipelineTraceId: string;
  stageTimingsMs: Record<string, number>;
  resolvedCandidateName: string | null;
  resolvedCandidateEmail: string | null;
  resolvedCandidatePhone: string | null;
  parsedCvJson: Record<string, unknown>;
}

export interface BatchUploadedFileLike {
  originalname: string;
  mimetype: string;
  buffer: Buffer;
  size: number;
}

export interface BatchUploadItemOutcome {
  fileName: string;
  ok: boolean;
  applicationId?: string;
  evalStatus?: string;
  rankTier?: RecruitmentRankTier | null;
  compositeScore?: number | null;
  error?: string;
}

export interface BatchUploadCandidatesResult {
  jobId: string;
  totalFiles: number;
  succeeded: number;
  failed: number;
  asyncMode: boolean;
  results: BatchUploadItemOutcome[];
}

interface CandidatePipelineFacts {
  scrubbedText: string;
  sections: Record<CvSectionKey, string>;
  requiredSkills: string[];
  jobDescriptionText: string;
  rubric: ReturnType<typeof normalizeRubricConfig>;
  yearsSinceRelevantExperience?: number | null;
  educationTier?: EducationTier | 'UNKNOWN' | null;
  inferredYearsExperience?: number | null;
  usedOcr: boolean;
}

function toHybridEmbeddingTag(kind: EmbeddingEngineKind): EmbeddingEngineTag {
  return kind === 'ONNX_E5_SMALL_INT8'
    ? 'ONNX_E5_SMALL_INT8'
    : 'HASH_FALLBACK_384';
}

function sanitizeFileName(raw: string): string {
  const base = raw.split(/[\\/]/).pop() ?? 'cv-upload.bin';
  const cleaned = base.replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 120);
  return cleaned || 'cv-upload.bin';
}

function resolveSafeExtension(fileName: string): string {
  const lower = fileName.trim().toLowerCase();
  const dotIdx = lower.lastIndexOf('.');
  if (dotIdx < 0) return '.bin';
  const ext = lower.slice(dotIdx);
  return /^\.[a-z0-9]{1,8}$/.test(ext) ? ext : '.bin';
}

function buildFullQueueRubricPayload(
  rubric: ReturnType<typeof normalizeRubricConfig>,
): Record<string, unknown> {
  return {
    detWeight: rubric.detWeight,
    bm25Weight: rubric.bm25Weight,
    semanticWeight: rubric.semanticWeight,
    knockoutSkills: rubric.knockoutSkills ?? [],
    preferredEducationTier: rubric.preferredEducationTier ?? 'BACHELOR',
    recencyMultipliers: rubric.recencyMultipliers,
    ...(rubric.minYearsExperience !== undefined
      ? { minYearsExperience: rubric.minYearsExperience }
      : {}),
    ...(rubric.tierCutoffs !== undefined ? { tierCutoffs: rubric.tierCutoffs } : {}),
  };
}

function buildEvidenceTargets(
  requiredSkills: readonly string[],
  knockoutSkills: readonly string[],
  graphMatch: SkillGraphMatchResult,
  structuredProfile: StructuredCvProfile,
): SkillEvidenceTarget[] {
  const targets: SkillEvidenceTarget[] = [];
  const knockoutSet = new Set(knockoutSkills.map((s) => s.trim().toLowerCase()));
  const seen = new Set<string>();

  for (const m of graphMatch.directMatches) {
    const key = `skill:${m.canonicalSkill}`;
    if (seen.has(key)) continue;
    seen.add(key);
    targets.push({
      criterionKey: key,
      label: m.requiredSkill,
      matchType: knockoutSet.has(m.requiredSkill.trim().toLowerCase())
        ? 'KNOCKOUT'
        : 'DIRECT',
      searchTerms: [m.matchedTerm, m.requiredSkill, m.canonicalSkill],
    });
  }

  for (const a of graphMatch.aliasMatches) {
    const key = `skill:${a.canonicalSkill}`;
    if (seen.has(key)) continue;
    seen.add(key);
    targets.push({
      criterionKey: key,
      label: a.requiredSkill,
      matchType: 'ALIAS',
      searchTerms: [a.matchedAlias, a.requiredSkill, a.canonicalSkill],
    });
  }

  for (const adj of graphMatch.adjacentInferences) {
    const key = `skill:${adj.requiredSkill.trim().toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    targets.push({
      criterionKey: key,
      label: adj.requiredSkill,
      matchType: 'ADJACENT',
      searchTerms: [adj.matchedEvidenceSkill, adj.matchedVia],
    });
  }

  for (const req of requiredSkills) {
    const norm = req.trim().toLowerCase();
    const key = `skill:${norm}`;
    if (seen.has(key) || !norm) continue;
    seen.add(key);
    targets.push({
      criterionKey: key,
      label: req,
      matchType: knockoutSet.has(norm) ? 'KNOCKOUT' : 'DIRECT',
      searchTerms: [req],
    });
  }

  if (structuredProfile.inferredEducationSnippet) {
    targets.push({
      criterionKey: 'education:preferred',
      label: `Education (${structuredProfile.inferredEducationTier})`,
      matchType: 'EDUCATION',
      searchTerms: [structuredProfile.inferredEducationSnippet.slice(0, 64)],
    });
  }

  if (structuredProfile.workHistory.length > 0) {
    const topRole = structuredProfile.workHistory[0];
    targets.push({
      criterionKey: 'experience:min_years',
      label: topRole.title || 'Experience',
      matchType: 'EXPERIENCE',
      searchTerms: [topRole.title, topRole.company].filter(
        (s): s is string => typeof s === 'string' && s.trim().length >= 3,
      ),
    });
  }

  return targets;
}

@Injectable()
export class RecruitmentIntelligenceOrchestratorService {
  private readonly logger = new Logger(
    RecruitmentIntelligenceOrchestratorService.name,
  );
  private readonly runner: RulePipelineRunner<
    {
      cvText: string;
      sections: Record<CvSectionKey, string>;
      requiredSkills: string[];
      jobDescriptionText: string;
      rubric: unknown;
      yearsSinceRelevantExperience?: number | null;
      educationTier?: EducationTier | 'UNKNOWN' | null;
      inferredYearsExperience?: number | null;
      usedOcr: boolean;
    },
    CandidatePipelineFacts,
    HybridEvaluationResult,
    HybridEvaluationResult,
    { lines: string[]; traceId: string; stageTimingsMs: Record<string, number> }
  >;

  constructor(
    @Inject(RECRUITMENT_REPOSITORY)
    private readonly recruitmentRepo: IRecruitmentRepository,
    private readonly pipelineService: JobPipelineBlindScreeningService,
    private readonly parserOcrService: ZeroCostParserOcrService,
    private readonly hybridScoringService: HybridScoringTaxonomyService,
    private readonly authenticityExtractor: CvAuthenticityExtractorService,
    private readonly skillGraphService: BilingualSkillGraphService,
    private readonly embeddingService: LocalOnnxEmbeddingService,
    private readonly criteriaInterviewIntel: CriteriaInterviewIntelService,
    private readonly rubricSimulator: RubricSimulatorService,
    private readonly r2StorageService: R2StorageService,
    private readonly fieldEncryptionService: FieldEncryptionService,
    @Optional() private readonly knowledgePrep?: KnowledgePrepService,
    @Optional() private readonly ecosystemService?: RecruitmentEcosystemService,
    @Optional() rulePipelineRunner?: RulePipelineRunner,
    @Optional()
    @Inject(CV_EVAL_QUEUE)
    private readonly cvEvalQueue?: CvEvalQueueBatchPort,
  ) {
    this.runner =
      (rulePipelineRunner as typeof this.runner) ?? new RulePipelineRunner();
  }

  private decryptCandidatePiiObject(
    candidatePiiEnc: string,
    tenantId: string,
  ): CandidatePiiFields {
    const aad = FieldEncryptionService.formatAad(
      tenantId,
      CANDIDATE_APPLICATIONS_TABLE,
      CANDIDATE_PII_ENC_COLUMN,
    );
    const decrypted = this.fieldEncryptionService.decrypt(candidatePiiEnc, aad);
    try {
      const parsed = JSON.parse(decrypted) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const r = parsed as Record<string, unknown>;
        return {
          ...(typeof r.name === 'string' || r.name === null
            ? { name: r.name as string | null }
            : {}),
          ...(typeof r.email === 'string' || r.email === null
            ? { email: r.email as string | null }
            : {}),
          ...(typeof r.phone === 'string' || r.phone === null
            ? { phone: r.phone as string | null }
            : {}),
          ...(typeof r.fileName === 'string' || r.fileName === null
            ? { fileName: r.fileName as string | null }
            : {}),
          ...(typeof r.candidate_id === 'string' || r.candidate_id === null
            ? { candidate_id: r.candidate_id as string | null }
            : {}),
          ...(typeof r.anonymized_code === 'string' || r.anonymized_code === null
            ? { anonymized_code: r.anonymized_code as string | null }
            : {}),
        };
      }
      return { raw: decrypted };
    } catch {
      return { raw: decrypted };
    }
  }

  private resolveMaskedIdentity(
    candidatePiiEnc: string,
    applicationId: string,
    tenantId: string,
    options: { blindMode: boolean; hasPiiUnmask: boolean },
  ): {
    anonymizedCode: string;
    effectiveBlindMode: boolean;
    candidate: BlindSafeCandidateView | null;
  } {
    const anonymizedCode = `ANON-${applicationId.slice(0, 8).toUpperCase()}`;
    const effectiveBlind =
      options.blindMode !== false || options.hasPiiUnmask !== true;
    const rawPii = effectiveBlind
      ? null
      : this.decryptCandidatePiiObject(candidatePiiEnc, tenantId);
    const masked = this.pipelineService.applyBlindScreeningMask(
      rawPii,
      anonymizedCode,
      options,
    );
    return {
      anonymizedCode,
      effectiveBlindMode: masked.effectiveBlindMode,
      candidate: masked.candidate,
    };
  }

  async resolveRecruitmentRuleContext(
    tenantId: string,
    job: JobWithRubricRecord,
  ): Promise<{
    ctx: FrozenRuleContext;
    snapshotOverrides: ReturnType<typeof extractSnapshotScoringOverrides>;
    snapshotSource: string;
  }> {
    if (this.knowledgePrep) {
      try {
        const activeSnap = await this.knowledgePrep.findActiveSnapshot(
          tenantId,
          'RECRUITMENT',
        );
        const overrides = extractSnapshotScoringOverrides(
          activeSnap.rulesPayload,
        );
        const isFallback = Boolean(activeSnap.metadata?.isFallback);
        const effectiveSnapshotId =
          !isFallback && activeSnap.snapshotId ? activeSnap.snapshotId : job.snapshotId;
        return {
          ctx: {
            ...activeSnap,
            snapshotId: effectiveSnapshotId,
            tenantId: activeSnap.tenantId || tenantId,
            moduleKey: activeSnap.moduleKey || 'RECRUITMENT',
            frozenHash: activeSnap.frozenHash || `snapshot:${effectiveSnapshotId}`,
            validFrom: activeSnap.validFrom ?? job.createdAt,
            validTo: activeSnap.validTo ?? null,
            rulesPayload: {
              ...(activeSnap.rulesPayload ?? {}),
              requiredSkills: job.requiredSkills,
              rubricWeights: job.rubricWeights,
            },
          },
          snapshotOverrides: overrides,
          snapshotSource: isFallback
            ? 'JOB_LINKED_WITH_FALLBACK_DEFAULTS'
            : 'PUBLISHED_KNOWLEDGE_SNAPSHOT',
        };
      } catch (err) {
        this.logger.warn(
          `KnowledgePrepService.findActiveSnapshot fallback for tenant=${tenantId}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    return {
      ctx: {
        snapshotId: job.snapshotId,
        tenantId,
        moduleKey: 'RECRUITMENT',
        frozenHash: `snapshot:${job.snapshotId}`,
        validFrom: job.createdAt,
        validTo: null,
        rulesPayload: {
          requiredSkills: job.requiredSkills,
          rubricWeights: job.rubricWeights,
        },
      },
      snapshotOverrides: {},
      snapshotSource: 'JOB_LINKED_SNAPSHOT',
    };
  }

  async runQueryEmbedding(text: string): Promise<number[]> {
    const embedded = await this.embeddingService.embedQuery(text);
    return embedded.vector;
  }

  async computeAndPersistJobEmbedding(
    tenantId: string,
    job: JobWithRubricRecord,
  ): Promise<{ vector: number[]; engine: EmbeddingEngineKind } | null> {
    if (typeof this.recruitmentRepo.updateJobEmbedding !== 'function') {
      return null;
    }
    try {
      const queryText = [
        job.jobTitle,
        job.jobDescription ?? '',
        ...job.requiredSkills,
      ]
        .map((s) => s.trim())
        .filter(Boolean)
        .join(' ');
      if (!queryText) return null;

      const embedded = await this.embeddingService.embedQuery(queryText);
      await this.recruitmentRepo.updateJobEmbedding(
        tenantId,
        job.jobId,
        embedded.vector,
      );
      return { vector: embedded.vector, engine: embedded.engine };
    } catch (err) {
      this.logger.warn(
        `Job embedding persistence skipped for job=${job.jobId}: ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }

  async runGlassBoxEvaluation(
    input: GlassBoxEvaluationInput,
  ): Promise<GlassBoxEvaluationBundle> {
    const { job, parsedCv } = input;
    const jobDescriptionText =
      input.jobDescriptionText?.trim() ||
      job.jobDescription?.trim() ||
      job.jobTitle;

    const { ctx: ruleCtx, snapshotOverrides, snapshotSource } =
      await this.resolveRecruitmentRuleContext(input.tenantId, job);

    const normalizedRubric = normalizeRubricConfig(
      job.rubricWeights,
      snapshotOverrides.defaultRubricWeights,
    );
    const effectiveTierCutoffs: Partial<TierCutoffs> | undefined =
      job.rubricWeights?.tierCutoffs ?? snapshotOverrides.tierCutoffs;

    // 1. Authenticity / Fraud Shield BEFORE scoring (strips hidden white-text / <3pt / prompt injection!)
    const authenticityReport = this.authenticityExtractor.analyzeAuthenticity({
      rawText: parsedCv.rawText,
      sections: parsedCv.sections,
      pdfOperatorAnomalies: parsedCv.pdfOperatorAnomalies,
      jobDescriptionText,
      requiredSkills: job.requiredSkills,
    });

    const sanitizedText = authenticityReport.sanitizedText;
    const sanitizedSections =
      sanitizedText === parsedCv.rawText
        ? parsedCv.sections
        : this.parserOcrService.segmentSections(sanitizedText);

    // 2. Auto-Structured Profile Extraction (fixes silent BACHELOR & 1.2x distortion + auto-fills contact)
    const structuredProfile = this.authenticityExtractor.extractStructuredProfile({
      rawText: sanitizedText,
      sections: sanitizedSections,
      requiredSkills: job.requiredSkills,
    });

    const resolvedCandidateName =
      input.candidateName?.trim() || structuredProfile.inferredContact.name || null;
    const resolvedCandidateEmail =
      input.candidateEmail?.trim() || structuredProfile.inferredContact.email || null;
    const resolvedCandidatePhone =
      input.candidatePhone?.trim() || structuredProfile.inferredContact.phone || null;

    const resolvedEducationTier: EducationTier | 'UNKNOWN' | null =
      input.educationTier ??
      (structuredProfile.inferredEducationTier !== 'UNKNOWN'
        ? structuredProfile.inferredEducationTier
        : 'UNKNOWN');
    const resolvedYearsSinceRelevant: number | null | undefined =
      input.yearsSinceRelevantExperience !== undefined
        ? input.yearsSinceRelevantExperience
        : structuredProfile.inferredYearsSinceRelevantExperience;

    // 3. Hardened BR-22 PII Scrubbing
    const blindScreen = this.pipelineService.scrubCandidatePii(
      sanitizedText,
      resolvedCandidateName ?? undefined,
    );

    // 4. ESCO EN/KM Skill Graph (curated 159 skills + tenant DB SkillGraphEdge)
    const customEdges: SkillGraphEdgeRecord[] =
      typeof this.recruitmentRepo.listSkillGraphEdges === 'function'
        ? await this.recruitmentRepo
            .listSkillGraphEdges(input.tenantId)
            .catch(() => [])
        : [];

    const skillGraphMatch = this.skillGraphService.matchSkillsWithGraph(
      blindScreen.scrubbedText,
      sanitizedSections,
      job.requiredSkills,
      normalizedRubric.knockoutSkills ?? [],
      customEdges,
    );

    // 5. Corpus Stats for Real Robertson-Sparck Jones BM25+ IDF
    const corpusStatsRaw =
      typeof this.recruitmentRepo.getCorpusDocumentStats === 'function'
        ? await this.recruitmentRepo
            .getCorpusDocumentStats(input.tenantId, job.jobId, 300)
            .catch(() => null)
        : null;
    const corpusDocs = [
      ...(corpusStatsRaw?.scrubbedDocs.map((d) => d.scrubbedText) ?? []),
      blindScreen.scrubbedText,
    ];
    const corpusStats =
      corpusDocs.length >= 2 ? computeBm25CorpusStats(corpusDocs) : undefined;

    // 6. Local Multilingual ONNX (E5-Small INT8) Section-Chunk Embeddings ($0.00)
    const queryText = [jobDescriptionText, ...job.requiredSkills].join(' ');
    const [cvEmbedRes, jobEmbedRes] = await Promise.all([
      this.embeddingService.embedCvSections(
        sanitizedSections,
        blindScreen.scrubbedText,
      ),
      this.embeddingService.embedQuery(queryText),
    ]);
    const hybridEngineTag = toHybridEmbeddingTag(cvEmbedRes.engine);

    // 7. 5-Stage RulePipelineRunner -> HybridScoringTaxonomyService
    const strategies: RulePipelineStrategies<
      {
        cvText: string;
        sections: Record<CvSectionKey, string>;
        requiredSkills: string[];
        jobDescriptionText: string;
        rubric: unknown;
        yearsSinceRelevantExperience?: number | null;
        educationTier?: EducationTier | 'UNKNOWN' | null;
        inferredYearsExperience?: number | null;
        usedOcr: boolean;
      },
      CandidatePipelineFacts,
      HybridEvaluationResult,
      HybridEvaluationResult,
      { lines: string[]; traceId: string; stageTimingsMs: Record<string, number> }
    > = {
      factNormalizer: {
        normalize: (raw) => ({
          scrubbedText: raw.cvText,
          sections: raw.sections,
          requiredSkills: raw.requiredSkills,
          jobDescriptionText: raw.jobDescriptionText,
          rubric: normalizeRubricConfig(
            raw.rubric,
            snapshotOverrides.defaultRubricWeights,
          ),
          yearsSinceRelevantExperience: raw.yearsSinceRelevantExperience,
          educationTier: raw.educationTier,
          inferredYearsExperience: raw.inferredYearsExperience,
          usedOcr: raw.usedOcr,
        }),
      },
      ruleEvaluator: {
        evaluate: (facts) => [
          this.hybridScoringService.evaluateCandidate({
            cvText: facts.scrubbedText,
            sections: facts.sections,
            requiredSkills: facts.requiredSkills,
            jobDescriptionText: facts.jobDescriptionText,
            rubric: facts.rubric,
            yearsSinceRelevantExperience: facts.yearsSinceRelevantExperience,
            educationTier: facts.educationTier,
            inferredYearsExperience: facts.inferredYearsExperience,
            minYearsExperience: facts.rubric.minYearsExperience,
            cvEmbedding: cvEmbedRes.vector,
            jobEmbedding: jobEmbedRes.vector,
            embeddingEngine: hybridEngineTag,
            skillAliases: snapshotOverrides.skillAliases,
            bm25PlusParams: snapshotOverrides.bm25Plus,
            defaultRubricWeights: snapshotOverrides.defaultRubricWeights,
            tierCutoffs: effectiveTierCutoffs,
            corpusStats,
            expandedQueryTerms: skillGraphMatch.expandedQueryTerms,
            adjacentSkillMatches: skillGraphMatch.scoringAdjacentMatches,
          }),
        ],
      },
      filterStrategy: {
        filter: (items) => items,
      },
      rankStrategy: {
        rank: (items) => items[0],
      },
      explainBuilder: {
        build: (_facts, ranked, _ctx, trace) => ({
          lines: ranked.explainLines,
          traceId: trace.traceId,
          stageTimingsMs: { ...trace.stageTimingsMs },
        }),
      },
    };

    const pipelineResult = await this.runner.execute(
      {
        cvText: blindScreen.scrubbedText,
        sections: sanitizedSections,
        requiredSkills: job.requiredSkills,
        jobDescriptionText,
        rubric: normalizedRubric,
        yearsSinceRelevantExperience: resolvedYearsSinceRelevant,
        educationTier: resolvedEducationTier,
        inferredYearsExperience: structuredProfile.inferredYearsExperience,
        usedOcr: parsedCv.usedOcr,
      },
      ruleCtx,
      strategies,
      input.actorUserId,
    );

    const evaluation = pipelineResult.ranked;

    // 8. PDF Evidence-Span Grounding + Solid BR-22 Redaction Boxes
    const evidenceTargets = buildEvidenceTargets(
      job.requiredSkills,
      normalizedRubric.knockoutSkills ?? [],
      skillGraphMatch,
      structuredProfile,
    );
    const grounding = this.authenticityExtractor.buildEvidenceSpans({
      rawText: sanitizedText,
      sections: sanitizedSections,
      pageTextSpans: parsedCv.pageTextSpans,
      targets: evidenceTargets,
      candidateName: resolvedCandidateName ?? undefined,
    });

    // 9. Criteria Matrix & Bilingual Executive Digest
    const criteriaMatrix = this.criteriaInterviewIntel.evaluateCriteriaMatrix({
      cvText: blindScreen.scrubbedText,
      jobTitle: job.jobTitle,
      jobDescriptionText,
      requiredSkills: job.requiredSkills,
      knockoutSkills: normalizedRubric.knockoutSkills ?? [],
      preferredEducationTier: normalizedRubric.preferredEducationTier ?? 'BACHELOR',
      minYearsExperience: normalizedRubric.minYearsExperience ?? null,
      directMatchedSkills: skillGraphMatch.directMatches.map((m) => m.requiredSkill),
      aliasMatchedSkills: skillGraphMatch.aliasMatches.map((a) => ({
        requiredSkill: a.requiredSkill,
        matchedVia: a.matchedAlias,
        section: a.section,
      })),
      adjacentInferences: skillGraphMatch.adjacentInferences.map((adj) => ({
        requiredSkill: adj.requiredSkill,
        matchedEvidenceSkill: adj.matchedEvidenceSkill,
        matchedVia: adj.matchedVia,
        relationType: adj.relationType,
        creditWeight: adj.creditWeight,
        section: adj.section,
      })),
      inferredEducationTier: structuredProfile.inferredEducationTier,
      inferredYearsExperience: structuredProfile.inferredYearsExperience,
      inferredLanguages: structuredProfile.inferredLanguages,
      evidenceSpans: grounding.evidenceSpans.map((s) => ({
        id: s.id,
        criterionKey: s.criterionKey,
        label: s.label,
        matchType: s.matchType,
        snippet: s.snippet,
        section: s.section,
        page: s.page,
      })),
      skillAliases: snapshotOverrides.skillAliases,
    });

    const executiveDigest = this.criteriaInterviewIntel.buildExecutiveDigest({
      jobTitle: job.jobTitle,
      compositeScore: evaluation.scores.compositeScore,
      detScore: evaluation.scores.detScore,
      bm25Score: evaluation.scores.bm25Score,
      semanticScore: evaluation.scores.semanticScore,
      knockoutPassed: evaluation.knockoutPassed,
      missingKnockoutSkills: evaluation.missingKnockoutSkills,
      matchedSkills: evaluation.skillMatch.matchedSkills,
      adjacentSkills: skillGraphMatch.adjacentInferences.map((a) => ({
        requiredSkill: a.requiredSkill,
        matchedEvidenceSkill: a.matchedEvidenceSkill,
        matchedVia: a.matchedVia,
        relationType: a.relationType,
        creditWeight: a.creditWeight,
        section: a.section,
      })),
      missingSkills: skillGraphMatch.missingSkills,
      verdicts: criteriaMatrix.verdicts,
      inferredYearsExperience: structuredProfile.inferredYearsExperience,
      inferredEducationTier: structuredProfile.inferredEducationTier,
      preferredEducationTier: normalizedRubric.preferredEducationTier ?? 'BACHELOR',
      inferredLanguages: structuredProfile.inferredLanguages,
      authenticityTrustScore: authenticityReport.trustScore,
      authenticityRiskLevel: authenticityReport.riskLevel,
      authenticityFlags: authenticityReport.flags.map((f) => ({
        code: f.code,
        severity: f.severity,
        message: f.detailEn,
        evidence: f.evidenceSnippet,
      })),
    });

    const parsedCvJson: Record<string, unknown> = {
      fileName: parsedCv.fileName,
      mimeType: parsedCv.mimeType,
      pageCount: parsedCv.pageCount,
      usedOcr: parsedCv.usedOcr,
      ocrLanguages: [...parsedCv.ocrLanguages],
      ocrPages: parsedCv.ocrPages ?? [],
      pagesMeta: parsedCv.pagesMeta ?? [],
      sections: sanitizedSections,
      workHistory: structuredProfile.workHistory,
      inferredYearsExperience: structuredProfile.inferredYearsExperience,
      inferredYearsSinceRelevantExperience:
        structuredProfile.inferredYearsSinceRelevantExperience,
      inferredEducationTier: structuredProfile.inferredEducationTier,
      inferredEducationSnippet: structuredProfile.inferredEducationSnippet,
      inferredLanguages: structuredProfile.inferredLanguages,
      matchedSkills: evaluation.skillMatch.matchedSkills,
      adjacentInferences: skillGraphMatch.adjacentInferences,
      missingSkills: skillGraphMatch.missingSkills,
      missingKnockoutSkills: evaluation.missingKnockoutSkills,
      knockoutReasons: evaluation.knockoutReasons,
      embeddingEngine: cvEmbedRes.engine,
      sectionBreakdown: cvEmbedRes.sectionBreakdown,
      piiRedactionBoxes: grounding.piiRedactionBoxes,
      redactedCounts: blindScreen.redactedCounts,
      executiveDigest,
    };

    return {
      snapshotId: ruleCtx.snapshotId,
      frozenHash: ruleCtx.frozenHash,
      snapshotSource,
      authenticityReport,
      structuredProfile,
      sanitizedSections,
      blindScreen,
      skillGraphMatch,
      evaluation,
      evidenceSpans: grounding.evidenceSpans,
      piiRedactionBoxes: grounding.piiRedactionBoxes,
      criteriaMatrix,
      executiveDigest,
      embeddingEngine: cvEmbedRes.engine,
      pipelineTraceId: pipelineResult.trace.traceId,
      stageTimingsMs: { ...pipelineResult.trace.stageTimingsMs },
      resolvedCandidateName,
      resolvedCandidateEmail,
      resolvedCandidatePhone,
      parsedCvJson,
    };
  }

  async notifyTierAIfEligible(params: {
    tenantId: string;
    job: JobWithRubricRecord;
    candidate: SavedCandidateRecord;
    evaluation: HybridEvaluationResult;
    actorUserId: string;
  }): Promise<void> {
    if (!this.ecosystemService || params.evaluation.rankTier !== 'A') {
      return;
    }
    try {
      await this.ecosystemService.enqueueBlindTierAAlert({
        tenantId: params.tenantId,
        jobId: params.job.jobId,
        jobTitle: params.job.jobTitle,
        applicationId: params.candidate.applicationId,
        compositeScore: params.evaluation.scores.compositeScore,
        rankTier: params.evaluation.rankTier,
        detScore: params.evaluation.scores.detScore,
        bm25Score: params.evaluation.scores.bm25Score,
        semanticScore: params.evaluation.scores.semanticScore,
        matchedSkillsCount: params.evaluation.skillMatch.matchCount,
        requiredSkillsCount: params.job.requiredSkills.length,
        sourceChannel: params.candidate.sourceChannel,
        actorUserId: params.actorUserId,
      });
    } catch (err) {
      this.logger.warn(
        `Non-fatal Tier-A blind Telegram alert skipped for ${params.candidate.applicationId}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  async batchUploadCandidates(params: {
    tenantId: string;
    actorUserId: string;
    jobId: string;
    files: BatchUploadedFileLike[];
    sourceChannel?: string;
    asyncMode?: boolean;
  }): Promise<BatchUploadCandidatesResult> {
    if (!Array.isArray(params.files) || params.files.length === 0) {
      throw new BadRequestException('Provide at least 1 CV file to batch upload.');
    }
    if (params.files.length > MAX_BATCH_UPLOAD_FILES) {
      throw new BadRequestException(
        `Batch upload supports at most ${MAX_BATCH_UPLOAD_FILES} files per request.`,
      );
    }

    const job = await this.recruitmentRepo.findJobWithRubric(
      params.jobId,
      params.tenantId,
    );
    if (!job) {
      throw new NotFoundException(`Job requisition ${params.jobId} not found.`);
    }
    if (job.status !== 'OPEN') {
      throw new BadRequestException(
        `Job requisition ${params.jobId} is "${job.status}" and not OPEN for uploads.`,
      );
    }

    const asyncMode = Boolean(params.asyncMode && this.cvEvalQueue);
    const normalizedRubric = normalizeRubricConfig(job.rubricWeights);
    const results: BatchUploadItemOutcome[] = [];

    for (const file of params.files) {
      const safeFileName = sanitizeFileName(file.originalname || 'cv.pdf');
      try {
        const parsedCv = await this.parserOcrService.extractTextFromBuffer(
          file.buffer,
          safeFileName,
          file.mimetype,
        );
        const safeExt = resolveSafeExtension(safeFileName);
        const cvObjectKey = `tenants/${params.tenantId}/recruitment/${job.jobId}/${randomUUID()}${safeExt}`;
        const storedMime =
          parsedCv.mimeType === 'UNKNOWN'
            ? 'application/octet-stream'
            : parsedCv.mimeType;
        await this.r2StorageService.putObject(cvObjectKey, file.buffer, storedMime);

        if (asyncMode && this.cvEvalQueue) {
          const authPre = this.authenticityExtractor.analyzeAuthenticity({
            rawText: parsedCv.rawText,
            sections: parsedCv.sections,
            pdfOperatorAnomalies: parsedCv.pdfOperatorAnomalies,
            jobDescriptionText: job.jobDescription ?? job.jobTitle,
            requiredSkills: job.requiredSkills,
          });
          const profile = this.authenticityExtractor.extractStructuredProfile({
            rawText: authPre.sanitizedText,
            sections: parsedCv.sections,
            requiredSkills: job.requiredSkills,
          });
          const blind = this.pipelineService.scrubCandidatePii(
            authPre.sanitizedText,
            profile.inferredContact.name ?? undefined,
          );
          const candidatePiiEnc = this.fieldEncryptionService.encrypt(
            JSON.stringify({
              name: profile.inferredContact.name,
              email: profile.inferredContact.email,
              phone: profile.inferredContact.phone,
              fileName: safeFileName,
            }),
            FieldEncryptionService.formatAad(
              params.tenantId,
              CANDIDATE_APPLICATIONS_TABLE,
              CANDIDATE_PII_ENC_COLUMN,
            ),
          );

          const created = await this.recruitmentRepo.saveCandidateAndParsedCv(
            {
              tenantId: params.tenantId,
              jobId: job.jobId,
              candidatePiiEnc,
              sourceChannel: params.sourceChannel ?? 'BATCH_UPLOAD',
              cvObjectKey,
              evalStatus: 'QUEUED',
              stage: 'APPLIED',
              scrubbedText: blind.scrubbedText,
              authenticityFlagsJson: authPre as unknown as Record<string, unknown>,
            },
            params.tenantId,
          );

          await this.cvEvalQueue.add('cv-eval-local', {
            tenantId: params.tenantId,
            applicationId: created.applicationId,
            jobId: job.jobId,
            requiredSkills: job.requiredSkills,
            cvText: blind.scrubbedText,
            jobDescriptionText: job.jobDescription ?? job.jobTitle,
            inferredYearsExperience: profile.inferredYearsExperience,
            educationTier:
              profile.inferredEducationTier !== 'UNKNOWN'
                ? profile.inferredEducationTier
                : undefined,
            rubricWeights: buildFullQueueRubricPayload(normalizedRubric),
            mode: 'BATCH_UPLOAD',
          });

          results.push({
            fileName: safeFileName,
            ok: true,
            applicationId: created.applicationId,
            evalStatus: 'QUEUED',
            rankTier: null,
            compositeScore: null,
          });
          continue;
        }

        const bundle = await this.runGlassBoxEvaluation({
          tenantId: params.tenantId,
          actorUserId: params.actorUserId,
          job,
          parsedCv,
        });

        const candidatePiiEnc = this.fieldEncryptionService.encrypt(
          JSON.stringify({
            name: bundle.resolvedCandidateName,
            email: bundle.resolvedCandidateEmail,
            phone: bundle.resolvedCandidatePhone,
            fileName: safeFileName,
          }),
          FieldEncryptionService.formatAad(
            params.tenantId,
            CANDIDATE_APPLICATIONS_TABLE,
            CANDIDATE_PII_ENC_COLUMN,
          ),
        );

        const saved = await this.recruitmentRepo.saveCandidateAndParsedCv(
          {
            tenantId: params.tenantId,
            jobId: job.jobId,
            candidatePiiEnc,
            sourceChannel: params.sourceChannel ?? 'BATCH_UPLOAD',
            cvObjectKey,
            detScore: bundle.evaluation.scores.detScore,
            bm25Score: bundle.evaluation.scores.bm25Score,
            semanticScore: bundle.evaluation.scores.semanticScore,
            compositeScore: bundle.evaluation.scores.compositeScore,
            rankTier: bundle.evaluation.rankTier,
            knockoutPassed: bundle.evaluation.knockoutPassed,
            stage: 'SCREENING',
            evalStatus: 'SCORED',
            parsedCvJson: bundle.parsedCvJson,
            scrubbedText: bundle.blindScreen.scrubbedText,
            evidenceSpansJson: bundle.evidenceSpans,
            authenticityFlagsJson:
              bundle.authenticityReport as unknown as Record<string, unknown>,
            criteriaVerdictsJson: bundle.criteriaMatrix.verdicts,
          },
          params.tenantId,
        );

        await this.recruitmentRepo.upsertCvVectorPgvector(
          saved.applicationId,
          bundle.evaluation.cvEmbedding,
          params.tenantId,
        );

        await this.recruitmentRepo.saveEvaluationTrace(
          {
            snapshotId: bundle.snapshotId,
            tenantId: params.tenantId,
            targetRecordId: saved.applicationId,
            factsSummary: {
              jobId: job.jobId,
              matchedSkillsCount: bundle.evaluation.skillMatch.matchCount,
              requiredSkillsCount: job.requiredSkills.length,
              knockoutPassed: bundle.evaluation.knockoutPassed,
              usedOcr: parsedCv.usedOcr,
              embeddingEngine: bundle.embeddingEngine,
              trustScore: bundle.authenticityReport.trustScore,
              marginalCostUsd: 0,
            },
            filterVerdict: bundle.evaluation.knockoutPassed
              ? 'PASS'
              : 'KNOCKOUT_REJECT',
            rankPosition: null,
            explainJson: {
              tier: bundle.evaluation.rankTier,
              knockoutPassed: bundle.evaluation.knockoutPassed,
              scores: bundle.evaluation.scores,
              explainLines: bundle.evaluation.explainLines,
              missingKnockoutSkills: bundle.evaluation.missingKnockoutSkills,
              frozenHash: bundle.frozenHash,
              pipelineTraceId: bundle.pipelineTraceId,
              stageTimingsMs: bundle.stageTimingsMs,
            },
          },
          params.tenantId,
        );

        await this.recruitmentRepo.appendCandidateStageEvent?.(params.tenantId, {
          applicationId: saved.applicationId,
          jobId: job.jobId,
          fromStage: null,
          toStage: 'SCREENING',
          reasonCode: 'BATCH_CV_EVALUATED',
          reasonNote: `Scored Tier ${bundle.evaluation.rankTier} (${bundle.evaluation.scores.compositeScore})`,
          actorUserId: params.actorUserId,
        });

        await this.notifyTierAIfEligible({
          tenantId: params.tenantId,
          job,
          candidate: saved,
          evaluation: bundle.evaluation,
          actorUserId: params.actorUserId,
        });

        results.push({
          fileName: safeFileName,
          ok: true,
          applicationId: saved.applicationId,
          evalStatus: 'SCORED',
          rankTier: bundle.evaluation.rankTier,
          compositeScore: bundle.evaluation.scores.compositeScore,
        });
      } catch (err) {
        results.push({
          fileName: safeFileName,
          ok: false,
          error: err instanceof Error ? err.message : 'Batch CV upload failed.',
        });
      }
    }

    const succeeded = results.filter((r) => r.ok).length;
    await this.recruitmentRepo.appendWormAuditLog(
      {
        tenantId: params.tenantId,
        actorUserId: params.actorUserId,
        snapshotId: job.snapshotId,
        action: 'RECRUITMENT_BATCH_CV_UPLOADED',
        entityType: 'JobRequisition',
        entityId: job.jobId,
        summaryEn: `Batch CV upload: ${succeeded}/${results.length} succeeded (async=${asyncMode})`,
        beforeAfterJson: {
          after: {
            jobId: job.jobId,
            totalFiles: results.length,
            succeeded,
            failed: results.length - succeeded,
            asyncMode,
          },
        },
      },
      params.tenantId,
    );

    return {
      jobId: job.jobId,
      totalFiles: results.length,
      succeeded,
      failed: results.length - succeeded,
      asyncMode,
      results,
    };
  }

  async getCandidateDossier(
    tenantId: string,
    applicationId: string,
    options: { blindMode: boolean; hasPiiUnmask: boolean },
  ) {
    const row = await this.recruitmentRepo.findCandidateById(
      applicationId,
      tenantId,
    );
    if (!row) {
      throw new NotFoundException(
        `Candidate application ${applicationId} not found.`,
      );
    }
    const job = await this.recruitmentRepo.findJobWithRubric(row.jobId, tenantId);
    if (!job) {
      throw new NotFoundException(`Job requisition ${row.jobId} not found.`);
    }

    const identity = this.resolveMaskedIdentity(
      row.candidatePiiEnc,
      row.applicationId,
      tenantId,
      options,
    );
    const stageEvents =
      (await this.recruitmentRepo.listCandidateStageEvents?.(
        tenantId,
        applicationId,
      )) ?? [];

    const parsedCv = row.parsedCvJson ?? {};
    const evidenceSpans = Array.isArray(row.evidenceSpansJson)
      ? (row.evidenceSpansJson as EvidenceSpan[])
      : [];
    const piiRedactionBoxes = Array.isArray(parsedCv.piiRedactionBoxes)
      ? (parsedCv.piiRedactionBoxes as PiiRedactionBox[])
      : [];
    const authenticityReport = row.authenticityFlagsJson ?? null;

    let criteriaVerdicts: CriterionVerdict[] = Array.isArray(
      row.criteriaVerdictsJson,
    )
      ? (row.criteriaVerdictsJson as CriterionVerdict[])
      : [];
    if (criteriaVerdicts.length === 0) {
      const evaluated = this.criteriaInterviewIntel.evaluateCriteriaMatrix({
        cvText: row.scrubbedText ?? '',
        jobTitle: job.jobTitle,
        jobDescriptionText: job.jobDescription ?? job.jobTitle,
        requiredSkills: job.requiredSkills,
        knockoutSkills: job.rubricWeights?.knockoutSkills ?? [],
        preferredEducationTier: job.rubricWeights?.preferredEducationTier ?? 'BACHELOR',
        minYearsExperience: job.rubricWeights?.minYearsExperience ?? null,
      });
      criteriaVerdicts = evaluated.verdicts;
    }

    const meetsCount = criteriaVerdicts.filter((v) => v.verdict === 'MEETS').length;
    const doesNotMeetCount = criteriaVerdicts.filter(
      (v) => v.verdict === 'DOES_NOT_MEET',
    ).length;
    const undecidedCount = criteriaVerdicts.filter(
      (v) => v.verdict === 'UNDECIDED',
    ).length;
    const knockoutVerdicts = criteriaVerdicts.filter(
      (v) => v.importance === 'KNOCKOUT',
    );
    const knockoutPassedCount = knockoutVerdicts.filter(
      (v) => v.verdict === 'MEETS',
    ).length;
    const knockoutFailedCount = knockoutVerdicts.filter(
      (v) => v.verdict === 'DOES_NOT_MEET',
    ).length;
    const overriddenCount = criteriaVerdicts.filter((v) => Boolean(v.override)).length;
    const totalCriteria = criteriaVerdicts.length;
    const criteriaMetRatio =
      totalCriteria > 0 ? Number((meetsCount / totalCriteria).toFixed(4)) : 1;
    const criteriaSummary = {
      totalCriteria,
      meetsCount,
      doesNotMeetCount,
      undecidedCount,
      knockoutTotal: knockoutVerdicts.length,
      knockoutPassedCount,
      knockoutFailedCount,
      overriddenCount,
      criteriaMetRatio,
      criteriaMetPct: Number((criteriaMetRatio * 100).toFixed(1)),
    };

    const storedDigest =
      parsedCv.executiveDigest &&
      typeof parsedCv.executiveDigest === 'object' &&
      !Array.isArray(parsedCv.executiveDigest)
        ? (parsedCv.executiveDigest as ExecutiveCandidateDigest)
        : this.criteriaInterviewIntel.buildExecutiveDigest({
            jobTitle: job.jobTitle,
            compositeScore: row.compositeScore ?? 0,
            detScore: row.detScore ?? 0,
            bm25Score: row.bm25Score ?? 0,
            semanticScore: row.semanticScore ?? 0,
            knockoutPassed: row.knockoutPassed,
            matchedSkills: Array.isArray(parsedCv.matchedSkills)
              ? (parsedCv.matchedSkills as string[])
              : [],
            missingSkills: Array.isArray(parsedCv.missingSkills)
              ? (parsedCv.missingSkills as string[])
              : [],
            verdicts: criteriaVerdicts,
          });

    return {
      applicationId: row.applicationId,
      jobId: row.jobId,
      jobTitle: job.jobTitle,
      anonymizedCode: identity.anonymizedCode,
      blindMode: identity.effectiveBlindMode,
      candidate: identity.candidate,
      sourceChannel: row.sourceChannel,
      stage: row.stage,
      evalStatus: row.evalStatus ?? 'SCORED',
      knockoutPassed: row.knockoutPassed,
      rankTier: row.rankTier,
      scores: {
        detScore: row.detScore,
        bm25Score: row.bm25Score,
        semanticScore: row.semanticScore,
        compositeScore: row.compositeScore,
      },
      parsedCv,
      evidenceSpans,
      piiRedactionBoxes,
      authenticityReport,
      criteriaMatrix: {
        verdicts: criteriaVerdicts,
        summary: criteriaSummary,
      },
      executiveDigest: storedDigest,
      stageEvents,
      offerMetadata: row.offerMetadataJson ?? null,
      offerLetterSha256: row.offerLetterSha256 ?? null,
      convertedEmployeeId: row.convertedEmployeeId,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  async getCandidateTraces(tenantId: string, applicationId: string) {
    const candidate = await this.recruitmentRepo.findCandidateById(
      applicationId,
      tenantId,
    );
    if (!candidate) {
      throw new NotFoundException(
        `Candidate application ${applicationId} not found.`,
      );
    }
    const job = await this.recruitmentRepo.findJobWithRubric(
      candidate.jobId,
      tenantId,
    );
    const traces =
      (await this.recruitmentRepo.findRuleExecutionTracesForApplication?.(
        tenantId,
        applicationId,
      )) ?? [];

    let snapshotFrozenHash: string | null = null;
    if (this.knowledgePrep) {
      const snap = await this.knowledgePrep
        .findActiveSnapshot(tenantId, 'RECRUITMENT')
        .catch(() => null);
      snapshotFrozenHash = snap?.frozenHash ?? null;
    }

    return {
      applicationId,
      jobId: candidate.jobId,
      snapshotId: traces[0]?.snapshotId ?? job?.snapshotId ?? null,
      frozenHash:
        (typeof traces[0]?.explainJson?.frozenHash === 'string'
          ? (traces[0].explainJson.frozenHash as string)
          : null) ?? snapshotFrozenHash,
      traces,
    };
  }

  async getCandidateCvPreview(
    tenantId: string,
    applicationId: string,
    options: { blindMode: boolean; hasPiiUnmask: boolean },
  ) {
    const candidate = await this.recruitmentRepo.findCandidateById(
      applicationId,
      tenantId,
    );
    if (!candidate) {
      throw new NotFoundException(
        `Candidate application ${applicationId} not found.`,
      );
    }

    const identity = this.resolveMaskedIdentity(
      candidate.candidatePiiEnc,
      candidate.applicationId,
      tenantId,
      options,
    );
    const parsedCv = candidate.parsedCvJson ?? {};
    const sections =
      parsedCv.sections && typeof parsedCv.sections === 'object'
        ? (parsedCv.sections as Record<string, string>)
        : {};
    const evidenceSpans = Array.isArray(candidate.evidenceSpansJson)
      ? (candidate.evidenceSpansJson as EvidenceSpan[])
      : [];
    const piiRedactionBoxes = Array.isArray(parsedCv.piiRedactionBoxes)
      ? (parsedCv.piiRedactionBoxes as PiiRedactionBox[])
      : [];

    let presignedDownloadUrl: string | null = null;
    if (!identity.effectiveBlindMode) {
      try {
        const rawUrl = await this.r2StorageService.getPresignedDownloadUrl(
          candidate.cvObjectKey,
          PRESIGNED_CV_TTL_SECONDS,
          { tenantId },
        );
        presignedDownloadUrl = rawUrl.startsWith('local-r2://')
          ? `/api/v1/recruitment/candidates/${candidate.applicationId}/cv/download?blindMode=false`
          : rawUrl;
      } catch (err) {
        this.logger.warn(
          `Presigned CV URL skipped for ${applicationId}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    return {
      applicationId: candidate.applicationId,
      anonymizedCode: identity.anonymizedCode,
      blindMode: identity.effectiveBlindMode,
      redactionMode: identity.effectiveBlindMode
        ? 'TEXT_ONLY_BLIND'
        : 'UNMASKED_WITH_OVERLAY',
      fileName: identity.effectiveBlindMode
        ? `${identity.anonymizedCode}.txt`
        : (identity.candidate?.fileName ?? `${identity.anonymizedCode}.pdf`),
      mimeType:
        typeof parsedCv.mimeType === 'string' ? parsedCv.mimeType : 'application/pdf',
      pageCount: typeof parsedCv.pageCount === 'number' ? parsedCv.pageCount : 1,
      scrubbedText: candidate.scrubbedText ?? '',
      sections,
      evidenceSpans,
      piiRedactionBoxes,
      presignedDownloadUrl,
      expiresInSeconds: presignedDownloadUrl ? PRESIGNED_CV_TTL_SECONDS : null,
    };
  }

  async overrideCandidateCriterion(params: {
    tenantId: string;
    applicationId: string;
    criterionKey: string;
    actorUserId: string;
    verdict: CriterionVerdictStatus;
    reason: string;
  }): Promise<CriteriaEvaluationMatrixResult> {
    const candidate = await this.recruitmentRepo.findCandidateById(
      params.applicationId,
      params.tenantId,
    );
    if (!candidate) {
      throw new NotFoundException(
        `Candidate application ${params.applicationId} not found.`,
      );
    }
    const job = await this.recruitmentRepo.findJobWithRubric(
      candidate.jobId,
      params.tenantId,
    );
    if (!job) {
      throw new NotFoundException(`Job requisition ${candidate.jobId} not found.`);
    }

    let existingVerdicts: CriterionVerdict[] = Array.isArray(
      candidate.criteriaVerdictsJson,
    )
      ? (candidate.criteriaVerdictsJson as CriterionVerdict[])
      : [];
    if (existingVerdicts.length === 0) {
      existingVerdicts = this.criteriaInterviewIntel.evaluateCriteriaMatrix({
        cvText: candidate.scrubbedText ?? '',
        jobTitle: job.jobTitle,
        requiredSkills: job.requiredSkills,
        knockoutSkills: job.rubricWeights?.knockoutSkills ?? [],
        preferredEducationTier: job.rubricWeights?.preferredEducationTier ?? 'BACHELOR',
        minYearsExperience: job.rubricWeights?.minYearsExperience ?? null,
      }).verdicts;
    }

    const updatedMatrix = this.criteriaInterviewIntel.applyCriterionOverride(
      existingVerdicts,
      params.criterionKey,
      {
        verdict: params.verdict,
        reason: params.reason,
        actorUserId: params.actorUserId,
        overriddenAt: new Date().toISOString(),
      },
    );

    await this.recruitmentRepo.updateCandidateCriteriaVerdicts?.(
      params.tenantId,
      params.applicationId,
      updatedMatrix.verdicts,
    );

    await this.recruitmentRepo.appendWormAuditLog(
      {
        tenantId: params.tenantId,
        actorUserId: params.actorUserId,
        snapshotId: job.snapshotId,
        action: 'RECRUITMENT_CRITERION_OVERRIDDEN',
        entityType: 'CandidateApplication',
        entityId: params.applicationId,
        summaryEn: `Recruiter overrode criterion "${params.criterionKey}" to ${params.verdict}`,
        beforeAfterJson: {
          after: {
            applicationId: params.applicationId,
            criterionKey: params.criterionKey,
            verdict: params.verdict,
            reason: params.reason,
          },
        },
      },
      params.tenantId,
    );

    return updatedMatrix;
  }

  async getCandidateInterviewGuide(
    tenantId: string,
    applicationId: string,
    slotOptions?: { branchId?: string; startDate?: string; daysAhead?: number },
  ): Promise<{
    applicationId: string;
    jobId: string;
    anonymizedCode: string;
    guide: TailoredInterviewGuideResult;
    suggestedSlots: SuggestedInterviewSlotsResult | null;
  }> {
    const candidate = await this.recruitmentRepo.findCandidateById(
      applicationId,
      tenantId,
    );
    if (!candidate) {
      throw new NotFoundException(
        `Candidate application ${applicationId} not found.`,
      );
    }
    const job = await this.recruitmentRepo.findJobWithRubric(
      candidate.jobId,
      tenantId,
    );
    if (!job) {
      throw new NotFoundException(`Job requisition ${candidate.jobId} not found.`);
    }

    const parsedCv = candidate.parsedCvJson ?? {};
    const verdicts: CriterionVerdict[] = Array.isArray(
      candidate.criteriaVerdictsJson,
    )
      ? (candidate.criteriaVerdictsJson as CriterionVerdict[])
      : this.criteriaInterviewIntel.evaluateCriteriaMatrix({
          cvText: candidate.scrubbedText ?? '',
          jobTitle: job.jobTitle,
          requiredSkills: job.requiredSkills,
          knockoutSkills: job.rubricWeights?.knockoutSkills ?? [],
        }).verdicts;

    const rawFlags =
      candidate.authenticityFlagsJson &&
      Array.isArray(candidate.authenticityFlagsJson.flags)
        ? (candidate.authenticityFlagsJson.flags as Array<Record<string, unknown>>)
        : [];

    const guide = this.criteriaInterviewIntel.generateTailoredInterviewGuide({
      jobTitle: job.jobTitle,
      jobDescriptionText: job.jobDescription ?? job.jobTitle,
      requiredSkills: job.requiredSkills,
      verdicts,
      adjacentInferences: Array.isArray(parsedCv.adjacentInferences)
        ? (parsedCv.adjacentInferences as Array<{
            requiredSkill: string;
            matchedEvidenceSkill: string;
            matchedVia?: string;
            relationType?: string;
            creditWeight?: number;
          }>)
        : [],
      authenticityFlags: rawFlags.map((f) => ({
        code: String(f.code ?? 'FLAG'),
        severity: typeof f.severity === 'string' ? f.severity : undefined,
        message: typeof f.detailEn === 'string' ? f.detailEn : undefined,
        evidence:
          typeof f.evidenceSnippet === 'string' ? f.evidenceSnippet : undefined,
      })),
    });

    let suggestedSlots: SuggestedInterviewSlotsResult | null = null;
    if (this.ecosystemService) {
      try {
        suggestedSlots = await this.ecosystemService.suggestHolidaySafeInterviewSlots(
          tenantId,
          {
            branchId: slotOptions?.branchId ?? null,
            startDate: slotOptions?.startDate,
            daysAhead: slotOptions?.daysAhead ?? 10,
          },
        );
      } catch (err) {
        this.logger.warn(
          `Holiday-safe interview slot suggestion fallback: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    return {
      applicationId: candidate.applicationId,
      jobId: job.jobId,
      anonymizedCode: `ANON-${candidate.applicationId.slice(0, 8).toUpperCase()}`,
      guide,
      suggestedSlots,
    };
  }

  async listCandidateScorecards(
    tenantId: string,
    applicationId: string,
    viewerUserId: string,
    canOverrideBlindCalibration = false,
  ): Promise<AggregatedScorecardsResult> {
    const candidate = await this.recruitmentRepo.findCandidateById(
      applicationId,
      tenantId,
    );
    if (!candidate) {
      throw new NotFoundException(
        `Candidate application ${applicationId} not found.`,
      );
    }
    const rows =
      (await this.recruitmentRepo.listInterviewScorecards?.(
        tenantId,
        applicationId,
      )) ?? [];

    return this.criteriaInterviewIntel.aggregateInterviewScorecards(
      rows,
      viewerUserId,
      canOverrideBlindCalibration,
    );
  }

  async upsertCandidateScorecard(
    tenantId: string,
    applicationId: string,
    interviewerUserId: string,
    input: Omit<UpsertInterviewScorecardInput, 'applicationId' | 'jobId' | 'interviewerUserId'> & {
      submit?: boolean;
    },
    canOverrideBlindCalibration = false,
  ): Promise<AggregatedScorecardsResult> {
    const candidate = await this.recruitmentRepo.findCandidateById(
      applicationId,
      tenantId,
    );
    if (!candidate) {
      throw new NotFoundException(
        `Candidate application ${applicationId} not found.`,
      );
    }
    if (typeof this.recruitmentRepo.upsertInterviewScorecard !== 'function') {
      throw new BadRequestException('Interview scorecard repository unavailable.');
    }

    const saved = await this.recruitmentRepo.upsertInterviewScorecard(tenantId, {
      applicationId,
      jobId: candidate.jobId,
      interviewerUserId,
      criteriaRatingsJson: input.criteriaRatingsJson,
      overallRating: input.overallRating,
      recommendation: input.recommendation,
      strengthsNote: input.strengthsNote ?? null,
      concernsNote: input.concernsNote ?? null,
      blindModeUsed: input.blindModeUsed ?? true,
      submittedAt:
        input.submit === false ? (input.submittedAt ?? null) : (input.submittedAt ?? new Date()),
    });

    await this.recruitmentRepo.appendWormAuditLog(
      {
        tenantId,
        actorUserId: interviewerUserId,
        action: 'RECRUITMENT_SCORECARD_UPSERTED',
        entityType: 'InterviewScorecard',
        entityId: saved.scorecardId,
        summaryEn: `Interviewer submitted scorecard (${saved.recommendation}, rating=${saved.overallRating})`,
        beforeAfterJson: {
          after: {
            scorecardId: saved.scorecardId,
            applicationId,
            recommendation: saved.recommendation,
            overallRating: saved.overallRating,
            submittedAt: saved.submittedAt,
          },
        },
      },
      tenantId,
    );

    return this.listCandidateScorecards(
      tenantId,
      applicationId,
      interviewerUserId,
      canOverrideBlindCalibration,
    );
  }

  async compareJobCandidates(
    tenantId: string,
    jobId: string,
    applicationIds: string[],
    options: { blindMode: boolean; hasPiiUnmask: boolean },
  ) {
    const uniqueIds = Array.from(new Set(applicationIds));
    if (uniqueIds.length < 2 || uniqueIds.length > 4) {
      throw new BadRequestException(
        'Compare matrix requires between 2 and 4 distinct candidate application IDs.',
      );
    }
    const job = await this.recruitmentRepo.findJobWithRubric(jobId, tenantId);
    if (!job) {
      throw new NotFoundException(`Job requisition ${jobId} not found.`);
    }

    const rows =
      typeof this.recruitmentRepo.listCandidatesByIds === 'function'
        ? await this.recruitmentRepo.listCandidatesByIds(tenantId, uniqueIds)
        : (await this.recruitmentRepo.listCandidatesByJob(jobId, tenantId)).filter(
            (c) => uniqueIds.includes(c.applicationId),
          );

    const jobRows = rows.filter((r) => r.jobId === jobId);
    if (jobRows.length < 2) {
      throw new NotFoundException(
        'At least 2 requested candidates must exist in the specified job requisition.',
      );
    }

    const candidates = jobRows.map((row) => {
      const identity = this.resolveMaskedIdentity(
        row.candidatePiiEnc,
        row.applicationId,
        tenantId,
        options,
      );
      const parsedCv = row.parsedCvJson ?? {};
      const matchedSkills = Array.isArray(parsedCv.matchedSkills)
        ? (parsedCv.matchedSkills as string[])
        : [];
      const verdicts: CriterionVerdict[] = Array.isArray(row.criteriaVerdictsJson)
        ? (row.criteriaVerdictsJson as CriterionVerdict[])
        : [];
      const trustScore =
        typeof row.authenticityFlagsJson?.trustScore === 'number'
          ? (row.authenticityFlagsJson.trustScore as number)
          : null;
      const riskLevel =
        typeof row.authenticityFlagsJson?.riskLevel === 'string'
          ? (row.authenticityFlagsJson.riskLevel as string)
          : 'CLEAN';

      return {
        applicationId: row.applicationId,
        anonymizedCode: identity.anonymizedCode,
        blindMode: identity.effectiveBlindMode,
        candidate: identity.candidate,
        stage: row.stage,
        rankTier: row.rankTier,
        knockoutPassed: row.knockoutPassed,
        detScore: row.detScore,
        bm25Score: row.bm25Score,
        semanticScore: row.semanticScore,
        compositeScore: row.compositeScore,
        trustScore,
        authenticityRiskLevel: riskLevel,
        inferredYearsExperience:
          typeof parsedCv.inferredYearsExperience === 'number'
            ? (parsedCv.inferredYearsExperience as number)
            : null,
        inferredEducationTier:
          typeof parsedCv.inferredEducationTier === 'string'
            ? (parsedCv.inferredEducationTier as string)
            : null,
        matchedSkills,
        verdicts,
      };
    });

    const criterionKeys = Array.from(
      new Set(candidates.flatMap((c) => c.verdicts.map((v) => v.criterionKey))),
    );
    const sharedCriteriaMatrix = criterionKeys.map((key) => {
      const sample = candidates
        .flatMap((c) => c.verdicts)
        .find((v) => v.criterionKey === key);
      return {
        criterionKey: key,
        labelEn: sample?.labelEn ?? key,
        labelKm: sample?.labelKm ?? key,
        importance: sample?.importance ?? 'MUST_HAVE',
        byCandidate: candidates.map((c) => {
          const hit = c.verdicts.find((v) => v.criterionKey === key);
          return {
            applicationId: c.applicationId,
            verdict: hit?.verdict ?? 'UNDECIDED',
            matchSource: hit?.matchSource ?? 'NONE',
          };
        }),
      };
    });

    return {
      jobId: job.jobId,
      jobTitle: job.jobTitle,
      requiredSkills: job.requiredSkills,
      candidates,
      sharedCriteriaMatrix,
    };
  }

  async simulateJobRubric(
    tenantId: string,
    jobId: string,
    proposedRubric: SimulatableRubricInput,
  ): Promise<RubricSimulationResult> {
    const job = await this.recruitmentRepo.findJobWithRubric(jobId, tenantId);
    if (!job) {
      throw new NotFoundException(`Job requisition ${jobId} not found.`);
    }

    const rows = await this.recruitmentRepo.listCandidatesByJob(jobId, tenantId);
    const simulatable: SimulatableCandidate[] = rows.map((row) => {
      const parsed = row.parsedCvJson ?? {};
      const matchedSkills = Array.isArray(parsed.matchedSkills)
        ? (parsed.matchedSkills as string[])
        : undefined;
      const inferredYears =
        typeof parsed.inferredYearsExperience === 'number'
          ? (parsed.inferredYearsExperience as number)
          : null;
      return {
        applicationId: row.applicationId,
        anonymizedCode: `ANON-${row.applicationId.slice(0, 8).toUpperCase()}`,
        stage: row.stage,
        detScore: row.detScore ?? 0,
        bm25Score: row.bm25Score ?? 0,
        semanticScore: row.semanticScore ?? 0,
        compositeScore: row.compositeScore,
        rankTier: row.rankTier,
        knockoutPassed: row.knockoutPassed,
        ...(matchedSkills !== undefined ? { matchedSkills } : {}),
        inferredYearsExperience: inferredYears,
      };
    });

    return this.rubricSimulator.simulateRubricWhatIf(
      simulatable,
      proposedRubric,
      job.rubricWeights as SimulatableRubricInput,
    );
  }

  async rescoreJobCandidates(
    tenantId: string,
    jobId: string,
    actorUserId: string,
    options?: { asyncMode?: boolean },
  ) {
    const job = await this.recruitmentRepo.findJobWithRubric(jobId, tenantId);
    if (!job) {
      throw new NotFoundException(`Job requisition ${jobId} not found.`);
    }
    const rows = await this.recruitmentRepo.listCandidatesByJob(jobId, tenantId);
    const { ctx: ruleCtx, snapshotOverrides } =
      await this.resolveRecruitmentRuleContext(tenantId, job);
    const normalizedRubric = normalizeRubricConfig(
      job.rubricWeights,
      snapshotOverrides.defaultRubricWeights,
    );

    const useAsync = Boolean(options?.asyncMode && this.cvEvalQueue);
    let rescoredCount = 0;
    let queuedCount = 0;
    let failedCount = 0;

    for (const row of rows) {
      try {
        const cvText = row.scrubbedText ?? '';
        if (useAsync && this.cvEvalQueue) {
          const parsed = row.parsedCvJson ?? {};
          await this.cvEvalQueue.add('cv-eval-local', {
            tenantId,
            applicationId: row.applicationId,
            jobId: job.jobId,
            requiredSkills: job.requiredSkills,
            cvText,
            jobDescriptionText: job.jobDescription ?? job.jobTitle,
            inferredYearsExperience:
              typeof parsed.inferredYearsExperience === 'number'
                ? parsed.inferredYearsExperience
                : undefined,
            rubricWeights: buildFullQueueRubricPayload(normalizedRubric),
            mode: 'RESCORE_ONLY',
          });
          queuedCount += 1;
          continue;
        }

        const parsedDoc = this.parserOcrService.parseCv({
          fileName:
            typeof row.parsedCvJson?.fileName === 'string'
              ? (row.parsedCvJson.fileName as string)
              : 'stored-cv.txt',
          extractedText: cvText,
        });
        const bundle = await this.runGlassBoxEvaluation({
          tenantId,
          actorUserId,
          job,
          parsedCv: parsedDoc,
        });

        await this.recruitmentRepo.updateCandidateEvaluationSafe?.(
          tenantId,
          row.applicationId,
          {
            detScore: bundle.evaluation.scores.detScore,
            bm25Score: bundle.evaluation.scores.bm25Score,
            semanticScore: bundle.evaluation.scores.semanticScore,
            compositeScore: bundle.evaluation.scores.compositeScore,
            rankTier: bundle.evaluation.rankTier,
            knockoutPassed: bundle.evaluation.knockoutPassed,
            evalStatus: 'SCORED',
            parsedCvJson: {
              ...(row.parsedCvJson ?? {}),
              ...bundle.parsedCvJson,
            },
            evidenceSpansJson: bundle.evidenceSpans,
            authenticityFlagsJson:
              bundle.authenticityReport as unknown as Record<string, unknown>,
            criteriaVerdictsJson: bundle.criteriaMatrix.verdicts,
            cvEmbedding: bundle.evaluation.cvEmbedding,
            preserveStage: true,
            actorUserId,
          },
        );

        await this.recruitmentRepo.saveEvaluationTrace(
          {
            snapshotId: bundle.snapshotId,
            tenantId,
            targetRecordId: row.applicationId,
            factsSummary: {
              jobId: job.jobId,
              rescore: true,
              matchedSkillsCount: bundle.evaluation.skillMatch.matchCount,
              requiredSkillsCount: job.requiredSkills.length,
              knockoutPassed: bundle.evaluation.knockoutPassed,
              embeddingEngine: bundle.embeddingEngine,
              marginalCostUsd: 0,
            },
            filterVerdict: bundle.evaluation.knockoutPassed
              ? 'PASS'
              : 'KNOCKOUT_REJECT',
            rankPosition: null,
            explainJson: {
              tier: bundle.evaluation.rankTier,
              scores: bundle.evaluation.scores,
              explainLines: bundle.evaluation.explainLines,
              frozenHash: bundle.frozenHash,
            },
          },
          tenantId,
        );
        rescoredCount += 1;
      } catch {
        failedCount += 1;
      }
    }

    await this.recruitmentRepo.appendWormAuditLog(
      {
        tenantId,
        actorUserId,
        snapshotId: ruleCtx.snapshotId,
        action: 'RECRUITMENT_JOB_RESCORED',
        entityType: 'JobRequisition',
        entityId: job.jobId,
        summaryEn: `Rescored job ${job.jobTitle}: rescored=${rescoredCount}, queued=${queuedCount}, failed=${failedCount}`,
        beforeAfterJson: {
          after: {
            jobId: job.jobId,
            totalCandidates: rows.length,
            rescoredCount,
            queuedCount,
            failedCount,
            mode: useAsync ? 'ASYNC_QUEUE' : 'SYNC_SAFE',
          },
        },
      },
      tenantId,
    );

    return {
      jobId: job.jobId,
      snapshotId: ruleCtx.snapshotId,
      mode: useAsync ? 'ASYNC_QUEUE' : 'SYNC_SAFE',
      totalCandidates: rows.length,
      rescoredCount,
      queuedCount,
      failedCount,
    };
  }

  async rediscoverTalentForJob(
    tenantId: string,
    jobId: string,
    options: {
      topK?: number;
      minScore?: number;
      blindMode: boolean;
      hasPiiUnmask: boolean;
    },
  ) {
    const job = await this.recruitmentRepo.findJobWithRubric(jobId, tenantId);
    if (!job) {
      throw new NotFoundException(`Job requisition ${jobId} not found.`);
    }

    const topK = Math.max(1, Math.min(50, Math.trunc(options.topK ?? 10)));
    const queryText = [job.jobTitle, job.jobDescription ?? '', ...job.requiredSkills]
      .filter(Boolean)
      .join(' ');
    const queryEmbed = await this.embeddingService.embedQuery(queryText);

    const rawHits =
      typeof this.recruitmentRepo.queryCrossJobTalentRediscovery === 'function'
        ? await this.recruitmentRepo.queryCrossJobTalentRediscovery(
            tenantId,
            queryEmbed.vector,
            jobId,
            Math.min(100, topK * 2),
            options.minScore,
          )
        : [];

    if (rawHits.length === 0) {
      return {
        jobId,
        jobTitle: job.jobTitle,
        embeddingEngine: queryEmbed.engine,
        candidates: [],
      };
    }

    const details =
      typeof this.recruitmentRepo.listCandidatesByIds === 'function'
        ? await this.recruitmentRepo.listCandidatesByIds(
            tenantId,
            rawHits.map((h) => h.applicationId),
          )
        : [];
    const detailById = new Map(details.map((d) => [d.applicationId, d]));

    const expandedTerms = this.skillGraphService.expandBilingualQueryTerms(
      job.requiredSkills,
    );
    const lexicalRanked = rawHits
      .map((hit) => {
        const detail = detailById.get(hit.applicationId);
        const lexScore = detail?.scrubbedText
          ? this.hybridScoringService.computeBm25PlusScore(
              queryText,
              detail.scrubbedText,
              undefined,
              { expandedQueryTerms: expandedTerms },
            )
          : (hit.bm25Score ?? 0);
        return { id: hit.applicationId, score: lexScore };
      })
      .sort((a, b) => b.score - a.score);

    const denseRanked = rawHits.map((hit, idx) => ({
      id: hit.applicationId,
      score: hit.cosineSimilarity,
      rank: idx + 1,
    }));

    const fused = this.rubricSimulator.fuseReciprocalRank(
      denseRanked,
      lexicalRanked,
      { k: 60, limit: topK },
    );

    const hitById = new Map(rawHits.map((h) => [h.applicationId, h]));
    const candidates = fused.map((f) => {
      const hit = hitById.get(f.id)!;
      const detail = detailById.get(f.id);
      const identity = detail
        ? this.resolveMaskedIdentity(
            detail.candidatePiiEnc,
            hit.applicationId,
            tenantId,
            options,
          )
        : {
            anonymizedCode: `ANON-${hit.applicationId.slice(0, 8).toUpperCase()}`,
            effectiveBlindMode: true,
            candidate: null,
          };

      return {
        applicationId: hit.applicationId,
        originalJobId: hit.jobId,
        originalJobTitle: hit.originalJobTitle,
        anonymizedCode: identity.anonymizedCode,
        blindMode: identity.effectiveBlindMode,
        candidate: identity.candidate,
        sourceChannel: hit.sourceChannel,
        stage: hit.stage,
        rankTier: hit.rankTier,
        compositeScore: hit.compositeScore,
        cosineSimilarity: hit.cosineSimilarity,
        rrfScore: f.rrfScore,
        matchScore: f.normalizedScore,
        matchedSources: [...f.matchedSources],
        createdAt: hit.createdAt,
      };
    });

    return {
      jobId,
      jobTitle: job.jobTitle,
      embeddingEngine: queryEmbed.engine,
      candidates,
    };
  }

  async naturalLanguageSearch(
    tenantId: string,
    input: {
      query: string;
      jobId?: string;
      limit?: number;
      blindMode: boolean;
      hasPiiUnmask: boolean;
    },
  ): Promise<{
    parsedQuery: ParsedNaturalLanguageQuery;
    embeddingEngine: EmbeddingEngineKind;
    rerankerEngine: RerankerEngineKind;
    totalMatches: number;
    candidates: Array<Record<string, unknown>>;
  }> {
    const trimmed = input.query?.trim() ?? '';
    if (!trimmed) {
      throw new BadRequestException('Natural-language query must be non-empty.');
    }
    if (input.jobId) {
      const job = await this.recruitmentRepo.findJobWithRubric(
        input.jobId,
        tenantId,
      );
      if (!job) {
        throw new NotFoundException(`Job requisition ${input.jobId} not found.`);
      }
    }

    const limit = Math.max(1, Math.min(50, Math.trunc(input.limit ?? 15)));
    const parsedQuery =
      this.criteriaInterviewIntel.parseNaturalLanguageQuery(trimmed);
    const semanticText = parsedQuery.residualSemanticQuery || trimmed;
    const queryEmbed = await this.embeddingService.embedQuery(semanticText);

    const semanticHits = await this.recruitmentRepo.querySemanticTopK(
      input.jobId,
      queryEmbed.vector,
      50,
      tenantId,
    );

    const details =
      semanticHits.length > 0 &&
      typeof this.recruitmentRepo.listCandidatesByIds === 'function'
        ? await this.recruitmentRepo.listCandidatesByIds(
            tenantId,
            semanticHits.map((h) => h.applicationId),
          )
        : [];
    const detailById = new Map(details.map((d) => [d.applicationId, d]));

    const expandedTerms = this.skillGraphService.expandBilingualQueryTerms(
      parsedQuery.extractedSkillHints,
    );

    const filteredHits = semanticHits.filter((hit) => {
      if (parsedQuery.rankTier && hit.rankTier !== parsedQuery.rankTier) {
        return false;
      }
      if (
        parsedQuery.stage &&
        hit.stage.toUpperCase() !== parsedQuery.stage.toUpperCase()
      ) {
        return false;
      }
      const detail = detailById.get(hit.applicationId);
      const parsedCv = detail?.parsedCvJson ?? {};
      if (parsedQuery.minYears !== undefined) {
        const yrs =
          typeof parsedCv.inferredYearsExperience === 'number'
            ? (parsedCv.inferredYearsExperience as number)
            : null;
        if (yrs !== null && yrs < parsedQuery.minYears) {
          return false;
        }
      }
      if (parsedQuery.educationTier) {
        const edu =
          typeof parsedCv.inferredEducationTier === 'string'
            ? (parsedCv.inferredEducationTier as string)
            : null;
        if (edu && edu !== 'UNKNOWN' && edu !== parsedQuery.educationTier) {
          const rankMap: Record<string, number> = {
            HIGH_SCHOOL: 1,
            ASSOCIATE: 2,
            BACHELOR: 3,
            MASTER: 4,
            PHD: 5,
          };
          if ((rankMap[edu] ?? 0) < (rankMap[parsedQuery.educationTier] ?? 0)) {
            return false;
          }
        }
      }
      if (parsedQuery.languages.length > 0) {
        const langs = Array.isArray(parsedCv.inferredLanguages)
          ? (parsedCv.inferredLanguages as string[])
          : [];
        if (
          langs.length > 0 &&
          !parsedQuery.languages.every((l) => langs.includes(l))
        ) {
          return false;
        }
      }
      return true;
    });

    const lexicalRanked = filteredHits
      .map((hit) => {
        const detail = detailById.get(hit.applicationId);
        const lex = detail?.scrubbedText
          ? this.hybridScoringService.computeBm25PlusScore(
              trimmed,
              detail.scrubbedText,
              undefined,
              { expandedQueryTerms: expandedTerms },
            )
          : 0;
        return { id: hit.applicationId, score: lex };
      })
      .sort((a, b) => b.score - a.score);

    const denseRanked = filteredHits.map((h, i) => ({
      id: h.applicationId,
      score: h.cosineSimilarity,
      rank: i + 1,
    }));

    const fused = this.rubricSimulator.fuseReciprocalRank(
      denseRanked,
      lexicalRanked,
      { k: 60, limit: Math.min(20, Math.max(limit, 10)) },
    );

    const reranked = await this.embeddingService.rerankTopCandidates(
      trimmed,
      fused.map((f) => {
        const detail = detailById.get(f.id);
        return {
          id: f.id,
          text: detail?.scrubbedText ?? '',
          denseScore: f.denseScore ?? 0,
          lexicalScore: (f.lexicalScore ?? 0) / 100,
        };
      }),
    );

    const hitById = new Map(filteredHits.map((h) => [h.applicationId, h]));
    const fusedById = new Map(fused.map((f) => [f.id, f]));

    const candidates = reranked.results.slice(0, limit).map((r) => {
      const hit = hitById.get(r.id)!;
      const f = fusedById.get(r.id);
      const detail = detailById.get(r.id);
      const identity = detail
        ? this.resolveMaskedIdentity(
            detail.candidatePiiEnc,
            hit.applicationId,
            tenantId,
            input,
          )
        : {
            anonymizedCode: `ANON-${hit.applicationId.slice(0, 8).toUpperCase()}`,
            effectiveBlindMode: true,
            candidate: null,
          };
      return {
        applicationId: hit.applicationId,
        jobId: hit.jobId,
        anonymizedCode: identity.anonymizedCode,
        blindMode: identity.effectiveBlindMode,
        candidate: identity.candidate,
        sourceChannel: hit.sourceChannel,
        stage: hit.stage,
        rankTier: hit.rankTier,
        compositeScore: hit.compositeScore,
        cosineSimilarity: hit.cosineSimilarity,
        rrfScore: f?.rrfScore ?? 0,
        rerankScore: r.rerankScore,
        rankDelta: r.rankDelta,
      };
    });

    return {
      parsedQuery,
      embeddingEngine: queryEmbed.engine,
      rerankerEngine: reranked.engine,
      totalMatches: filteredHits.length,
      candidates,
    };
  }

  async simulateOfferCost(
    tenantId: string,
    input: SimulateCambodianOfferCostInput,
  ): Promise<CambodianOfferCostSimulation> {
    if (!this.ecosystemService) {
      throw new BadRequestException('RecruitmentEcosystemService unavailable.');
    }
    return this.ecosystemService.simulateCambodianOfferCost(tenantId, input);
  }

  async generateOfferLetterPdf(params: {
    tenantId: string;
    applicationId: string;
    actorUserId: string;
    contractType: 'UDC' | 'FDC';
    baseSalaryUsd: number | string;
    salaryCurrency?: string;
    startDate: string;
    validTo?: string | null;
    probationMonths?: number;
    candidateFullNameEn?: string;
    candidateFullNameKh?: string;
    branchId?: string;
    departmentName?: string;
    branchName?: string;
  }): Promise<StoredRecruitmentPdfResult> {
    if (!this.ecosystemService) {
      throw new BadRequestException('RecruitmentEcosystemService unavailable.');
    }
    const candidate = await this.recruitmentRepo.findCandidateById(
      params.applicationId,
      params.tenantId,
    );
    if (!candidate) {
      throw new NotFoundException(
        `Candidate application ${params.applicationId} not found.`,
      );
    }
    const job = await this.recruitmentRepo.findJobWithRubric(
      candidate.jobId,
      params.tenantId,
    );
    if (!job) {
      throw new NotFoundException(`Job requisition ${candidate.jobId} not found.`);
    }

    const pii = this.decryptCandidatePiiObject(
      candidate.candidatePiiEnc,
      params.tenantId,
    );
    const fullNameEn =
      params.candidateFullNameEn?.trim() ||
      pii.name?.trim() ||
      `Candidate ${candidate.applicationId.slice(0, 8).toUpperCase()}`;

    const compileInput: CompileOfferLetterPdfInput = {
      tenantId: params.tenantId,
      jobId: job.jobId,
      applicationId: candidate.applicationId,
      branchId: params.branchId ?? null,
      candidateFullNameEn: fullNameEn,
      candidateFullNameKh: params.candidateFullNameKh?.trim() ?? null,
      positionTitle: job.jobTitle,
      departmentName: params.departmentName ?? null,
      branchName: params.branchName ?? null,
      contractType: params.contractType,
      baseSalaryUsd: params.baseSalaryUsd,
      salaryCurrency: params.salaryCurrency ?? 'USD',
      startDate: params.startDate,
      validTo: params.validTo ?? null,
      probationMonths: params.probationMonths ?? 3,
    };

    const stored =
      await this.ecosystemService.compileAndStoreOfferLetterPdf(compileInput);

    await this.recruitmentRepo.updateCandidateOfferLetter?.(
      params.tenantId,
      candidate.applicationId,
      {
        offerLetterObjectKey: stored.objectKey,
        offerLetterSha256: stored.sha256,
        offerMetadataJson: {
          contractType: params.contractType,
          baseSalaryUsd: String(params.baseSalaryUsd),
          salaryCurrency: params.salaryCurrency ?? 'USD',
          startDate: params.startDate,
          validTo: params.validTo ?? null,
          probationMonths: params.probationMonths ?? 3,
          referenceNo: stored.referenceNo,
          verificationHash: stored.verificationHash,
          generatedAt: new Date().toISOString(),
        },
      },
    );

    await this.recruitmentRepo.appendWormAuditLog(
      {
        tenantId: params.tenantId,
        actorUserId: params.actorUserId,
        snapshotId: job.snapshotId,
        action: 'RECRUITMENT_OFFER_LETTER_GENERATED',
        entityType: 'CandidateApplication',
        entityId: candidate.applicationId,
        summaryEn: `Compiled bilingual Typst offer letter (${stored.referenceNo})`,
        beforeAfterJson: {
          after: {
            objectKey: stored.objectKey,
            sha256: stored.sha256,
            referenceNo: stored.referenceNo,
          },
        },
      },
      params.tenantId,
    );

    const safeResult: StoredRecruitmentPdfResult = stored.downloadUrl.startsWith(
      'local-r2://',
    )
      ? {
          ...stored,
          downloadUrl: `/api/v1/recruitment/candidates/${candidate.applicationId}/offer-letter/pdf/download`,
        }
      : stored;

    return safeResult;
  }

  async downloadCandidateCv(
    tenantId: string,
    applicationId: string,
    options: { blindMode: boolean; hasPiiUnmask: boolean },
  ): Promise<{ buffer: Buffer; fileName: string; mimeType: string }> {
    const candidate = await this.recruitmentRepo.findCandidateById(
      applicationId,
      tenantId,
    );
    if (!candidate) {
      throw new NotFoundException(
        `Candidate application ${applicationId} not found.`,
      );
    }

    const identity = this.resolveMaskedIdentity(
      candidate.candidatePiiEnc,
      candidate.applicationId,
      tenantId,
      options,
    );
    if (identity.effectiveBlindMode) {
      throw new ForbiddenException(
        'Unmasked CV download requires blindMode=false and recruitment:pii:unmask clearance.',
      );
    }

    let buffer: Buffer;
    try {
      buffer = await this.r2StorageService.getObject(
        candidate.cvObjectKey,
        tenantId,
      );
    } catch {
      throw new NotFoundException(
        `CV file for candidate application ${applicationId} is not available in storage.`,
      );
    }

    const parsedCv = candidate.parsedCvJson ?? {};
    const mimeType =
      typeof parsedCv.mimeType === 'string' && parsedCv.mimeType.trim()
        ? parsedCv.mimeType.trim()
        : 'application/pdf';
    const rawFileName =
      identity.candidate?.fileName ?? `${identity.anonymizedCode}.pdf`;
    const fileName =
      rawFileName
        // eslint-disable-next-line no-control-regex
        .replace(/["\\/\r\n\x00-\x1f\x7f]/g, '_')
        .trim()
        .slice(0, 180) || `${identity.anonymizedCode}.pdf`;

    return { buffer, fileName, mimeType };
  }

  async downloadOfferLetterPdf(
    tenantId: string,
    applicationId: string,
  ): Promise<{ buffer: Buffer; fileName: string; mimeType: string }> {
    const candidate = await this.recruitmentRepo.findCandidateById(
      applicationId,
      tenantId,
    );
    if (!candidate) {
      throw new NotFoundException(
        `Candidate application ${applicationId} not found.`,
      );
    }
    const objectKey = candidate.offerLetterObjectKey?.trim();
    if (!objectKey) {
      throw new NotFoundException(
        `Offer letter PDF has not been generated for candidate application ${applicationId}.`,
      );
    }

    let buffer: Buffer;
    try {
      buffer = await this.r2StorageService.getObject(objectKey, tenantId);
    } catch {
      throw new NotFoundException(
        `Offer letter PDF for candidate application ${applicationId} is not available in storage.`,
      );
    }

    const fileName = `nexhr-offer-letter-${candidate.applicationId.slice(0, 8)}.pdf`;
    return { buffer, fileName, mimeType: 'application/pdf' };
  }

  async requestBlindUnmaskLease(params: {
    tenantId: string;
    applicationId: string;
    requesterUserId: string;
    reason: string;
    ttlMinutes?: number;
  }): Promise<TimeBoxedBlindUnmaskResult> {
    if (!this.ecosystemService) {
      throw new BadRequestException('RecruitmentEcosystemService unavailable.');
    }
    const candidate = await this.recruitmentRepo.findCandidateById(
      params.applicationId,
      params.tenantId,
    );
    if (!candidate) {
      throw new NotFoundException(
        `Candidate application ${params.applicationId} not found.`,
      );
    }

    return this.ecosystemService.requestTimeBoxedBlindUnmask({
      tenantId: params.tenantId,
      requesterUserId: params.requesterUserId,
      reason: params.reason,
      ttlMinutes: params.ttlMinutes ?? 30,
      applicationId: candidate.applicationId,
      jobId: candidate.jobId,
    });
  }

  async getTelegramApplyLink(
    tenantId: string,
    jobId: string,
    botUsernameOverride?: string,
  ): Promise<TelegramApplyLinkResult> {
    if (!this.ecosystemService) {
      throw new BadRequestException('RecruitmentEcosystemService unavailable.');
    }
    const job = await this.recruitmentRepo.findJobWithRubric(jobId, tenantId);
    if (!job) {
      throw new NotFoundException(`Job requisition ${jobId} not found.`);
    }
    const botUsername =
      botUsernameOverride?.trim() ||
      process.env.TELEGRAM_PLATFORM_BOT_USERNAME?.trim() ||
      'nexhr_bot';
    const jobCode = job.jobId.replace(/-/g, '').slice(0, 16);
    return this.ecosystemService.buildTelegramApplyLink(botUsername, jobCode);
  }

  async listSkillGraph(
    tenantId: string,
    domainTag?: string,
  ): Promise<{
    curatedCount: number;
    curatedSkills: readonly CanonicalSkillNode[];
    customEdges: SkillGraphEdgeRecord[];
  }> {
    const curatedAll = this.skillGraphService.getCuratedSkills();
    const trimmedDomain = domainTag?.trim().toUpperCase();
    const curatedSkills = trimmedDomain
      ? curatedAll.filter((s) => s.domainTag === trimmedDomain)
      : curatedAll;
    const customEdges =
      (await this.recruitmentRepo.listSkillGraphEdges?.(
        tenantId,
        trimmedDomain,
      )) ?? [];
    return {
      curatedCount: curatedSkills.length,
      curatedSkills,
      customEdges,
    };
  }

  async upsertSkillGraphEdge(
    tenantId: string,
    actorUserId: string,
    input: UpsertSkillGraphEdgeInput,
  ): Promise<SkillGraphEdgeRecord> {
    if (typeof this.recruitmentRepo.upsertSkillGraphEdge !== 'function') {
      throw new BadRequestException('Skill graph repository unavailable.');
    }
    const edge = await this.recruitmentRepo.upsertSkillGraphEdge(tenantId, input);
    await this.recruitmentRepo.appendWormAuditLog(
      {
        tenantId,
        actorUserId,
        action: 'RECRUITMENT_SKILL_GRAPH_EDGE_UPSERTED',
        entityType: 'SkillGraphEdge',
        entityId: edge.edgeId,
        summaryEn: `Upserted skill edge ${edge.sourceSkill} -[${edge.relationType}]-> ${edge.targetSkill}`,
        beforeAfterJson: { after: edge as unknown as Record<string, unknown> },
      },
      tenantId,
    );
    return edge;
  }

  async deleteSkillGraphEdge(
    tenantId: string,
    actorUserId: string,
    edgeId: string,
  ): Promise<{ deleted: boolean; edgeId: string }> {
    if (typeof this.recruitmentRepo.deleteSkillGraphEdge !== 'function') {
      throw new BadRequestException('Skill graph repository unavailable.');
    }
    const deleted = await this.recruitmentRepo.deleteSkillGraphEdge(
      tenantId,
      edgeId,
    );
    if (!deleted) {
      throw new NotFoundException(`Skill graph edge ${edgeId} not found.`);
    }
    await this.recruitmentRepo.appendWormAuditLog(
      {
        tenantId,
        actorUserId,
        action: 'RECRUITMENT_SKILL_GRAPH_EDGE_DELETED',
        entityType: 'SkillGraphEdge',
        entityId: edgeId,
        summaryEn: `Deleted skill graph edge ${edgeId}`,
        beforeAfterJson: { before: { edgeId } },
      },
      tenantId,
    );
    return { deleted: true, edgeId };
  }

  @OnEvent(INTEGRATIONS_TELEGRAM_CV_RECEIVED_EVENT)
  async handleTelegramCvReceived(
    event: TelegramCvReceivedEvent & {
      tenantId?: string;
      downloadUrl?: string;
    },
  ): Promise<void> {
    try {
      const rawJobCode = event?.jobCode?.trim() ?? '';
      let tenantId = event?.tenantId?.trim() ?? '';
      let jobCode = rawJobCode;
      if (!tenantId && rawJobCode.includes(':')) {
        const [prefixTenant, restCode] = rawJobCode.split(':', 2);
        tenantId = prefixTenant?.trim() ?? '';
        jobCode = restCode?.trim() ?? '';
      }
      if (!tenantId || !jobCode) {
        this.logger.log(
          `Telegram CV event received without tenant-bound jobCode (fileId=${event?.telegramFileId ?? 'unknown'}); skipped non-fatally.`,
        );
        return;
      }

      const openJobs = await this.recruitmentRepo.listJobs(tenantId, {
        status: 'OPEN',
        limit: 200,
      });
      const normalizedCode = jobCode.toLowerCase().replace(/-/g, '');
      const matchedJob = openJobs.find(
        (j) =>
          j.jobId.toLowerCase() === jobCode.toLowerCase() ||
          j.jobId.toLowerCase().replace(/-/g, '').startsWith(normalizedCode),
      );
      if (!matchedJob) {
        this.logger.warn(
          `Telegram CV received for unmatched jobCode="${jobCode}" in tenant=${tenantId}.`,
        );
        return;
      }

      const downloadUrl =
        typeof event.downloadUrl === 'string' ? event.downloadUrl : null;
      let fileBuffer: Buffer | null = null;
      if (downloadUrl) {
        const parsedUrl = new URL(downloadUrl);
        if (
          parsedUrl.protocol === 'https:' &&
          parsedUrl.hostname === TELEGRAM_API_HOST
        ) {
          const resp = await fetch(parsedUrl.toString(), {
            redirect: 'error',
            signal: AbortSignal.timeout(15_000),
          });
          if (resp.ok) {
            const arr = new Uint8Array(await resp.arrayBuffer());
            if (arr.byteLength > 0 && arr.byteLength <= MAX_TELEGRAM_DOWNLOAD_BYTES) {
              fileBuffer = Buffer.from(arr);
            }
          }
        }
      }

      if (!fileBuffer) {
        this.logger.log(
          `Telegram CV event metadata logged for job=${matchedJob.jobId} fileId=${event.telegramFileId} (awaiting bot file download token).`,
        );
        return;
      }

      const fileName = sanitizeFileName(event.fileName || 'telegram-cv.pdf');
      const parsedCv = await this.parserOcrService.extractTextFromBuffer(
        fileBuffer,
        fileName,
        event.mimeType ?? undefined,
      );
      const safeExt = resolveSafeExtension(fileName);
      const cvObjectKey = `tenants/${tenantId}/recruitment/${matchedJob.jobId}/${randomUUID()}${safeExt}`;
      await this.r2StorageService.putObject(
        cvObjectKey,
        fileBuffer,
        parsedCv.mimeType === 'UNKNOWN'
          ? 'application/octet-stream'
          : parsedCv.mimeType,
      );

      const bundle = await this.runGlassBoxEvaluation({
        tenantId,
        actorUserId: '00000000-0000-0000-0000-000000000000',
        job: matchedJob,
        parsedCv,
        candidateName: event.senderDisplayName ?? undefined,
      });

      const candidatePiiEnc = this.fieldEncryptionService.encrypt(
        JSON.stringify({
          name: bundle.resolvedCandidateName ?? event.senderDisplayName ?? null,
          email: bundle.resolvedCandidateEmail,
          phone: bundle.resolvedCandidatePhone,
          fileName,
          telegramChatId: event.chatId,
        }),
        FieldEncryptionService.formatAad(
          tenantId,
          CANDIDATE_APPLICATIONS_TABLE,
          CANDIDATE_PII_ENC_COLUMN,
        ),
      );

      const saved = await this.recruitmentRepo.saveCandidateAndParsedCv(
        {
          tenantId,
          jobId: matchedJob.jobId,
          candidatePiiEnc,
          sourceChannel: 'TELEGRAM',
          cvObjectKey,
          detScore: bundle.evaluation.scores.detScore,
          bm25Score: bundle.evaluation.scores.bm25Score,
          semanticScore: bundle.evaluation.scores.semanticScore,
          compositeScore: bundle.evaluation.scores.compositeScore,
          rankTier: bundle.evaluation.rankTier,
          knockoutPassed: bundle.evaluation.knockoutPassed,
          stage: 'SCREENING',
          evalStatus: 'SCORED',
          parsedCvJson: bundle.parsedCvJson,
          scrubbedText: bundle.blindScreen.scrubbedText,
          evidenceSpansJson: bundle.evidenceSpans,
          authenticityFlagsJson:
            bundle.authenticityReport as unknown as Record<string, unknown>,
          criteriaVerdictsJson: bundle.criteriaMatrix.verdicts,
        },
        tenantId,
      );

      await this.recruitmentRepo.upsertCvVectorPgvector(
        saved.applicationId,
        bundle.evaluation.cvEmbedding,
        tenantId,
      );

      await this.notifyTierAIfEligible({
        tenantId,
        job: matchedJob,
        candidate: saved,
        evaluation: bundle.evaluation,
        actorUserId: '00000000-0000-0000-0000-000000000000',
      });
    } catch (err) {
      this.logger.warn(
        `Non-fatal error handling Telegram CV drop-in: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}

export type { SkillGraphRelationType, RubricWeightsRecord };
