import { describe, expect, it, vi } from 'vitest';
import {
  CV_SECTION_POOLING_WEIGHTS,
  LOCAL_EMBEDDING_DIMENSIONS,
  LOCAL_ONNX_DEFAULT_MODEL_ID,
  LOCAL_ONNX_RERANKER_MODEL_ID,
  LocalOnnxEmbeddingService,
  MAX_RERANK_CANDIDATES,
  chunkTextForEmbedding,
  computeCosineSimilarity,
  computeDeterministicMultilingualEmbedding384,
  formatE5PrefixedText,
  l2NormalizeVector,
  type RerankCandidateInput,
} from './local-onnx-embedding.service';

function l2Norm(vec: readonly number[]): number {
  let sum = 0;
  for (const v of vec) sum += v * v;
  return Math.sqrt(sum);
}

describe('LocalOnnxEmbeddingService', () => {
  describe('E5 input formatting & L2 normalization primitives', () => {
    it('prepends E5 query:/passage: prefixes, normalizes Khmer NFC, strips ZWSP, and avoids double-prefixing', () => {
      const q = formatE5PrefixedText('  គណនា\u200Bប្រាក់បៀវត្ស  NSSF  ', 'query');
      expect(q.isEmpty).toBe(false);
      expect(q.text).toBe('query: គណនាប្រាក់បៀវត្ស NSSF');

      const alreadyPrefixed = formatE5PrefixedText(
        'passage: Senior Payroll Officer in Phnom Penh',
        'passage',
      );
      expect(alreadyPrefixed.text).toBe(
        'passage: Senior Payroll Officer in Phnom Penh',
      );

      const empty = formatE5PrefixedText('   \u200B\uFEFF  ', 'query');
      expect(empty.isEmpty).toBe(true);
      expect(empty.text).toBe('');
    });

    it('enforces exact 384d L2 unit norm and safe zero-vector handling', () => {
      const raw = new Array<number>(LOCAL_EMBEDDING_DIMENSIONS).fill(3);
      const { vector, normalized } = l2NormalizeVector(raw);
      expect(vector).toHaveLength(LOCAL_EMBEDDING_DIMENSIONS);
      expect(normalized).toBe(true);
      expect(l2Norm(vector)).toBeCloseTo(1, 4);

      const zero = l2NormalizeVector([0, 0, 0]);
      expect(zero.normalized).toBe(false);
      expect(zero.vector).toHaveLength(LOCAL_EMBEDDING_DIMENSIONS);
      expect(l2Norm(zero.vector)).toBe(0);
    });
  });

  describe('Deterministic bilingual 384d fallback mode', () => {
    it('produces deterministic, L2 unit-normalized 384d vectors for English and Khmer text', async () => {
      const service = new LocalOnnxEmbeddingService({ disableOnnx: true });
      const status = service.getRuntimeStatus();
      expect(status.embeddingEngine).toBe('DETERMINISTIC_FALLBACK_384');
      expect(status.allowRemoteModels).toBe(false);
      expect(status.marginalCostUsd).toBe(0);
      expect(status.dimensions).toBe(384);
      expect(status.ompNumThreads).toBeGreaterThanOrEqual(1);

      const khmerCv =
        'បទពិសោធន៍ការងារ ៥ឆ្នាំ ក្នុងការគណនាប្រាក់បៀវត្ស បេឡាជាតិសន្តិសុខសង្គម ប.ស.ស និងច្បាប់ការងារកម្ពុជា';
      const first = await service.embedPassage(khmerCv);
      const second = await service.embedPassage(khmerCv);

      expect(first.engine).toBe('DETERMINISTIC_FALLBACK_384');
      expect(first.dimensions).toBe(384);
      expect(first.normalized).toBe(true);
      expect(first.vector).toEqual(second.vector);
      expect(l2Norm(first.vector)).toBeCloseTo(1, 4);

      const enQuery = await service.embedQuery(
        'Workshop Supervisor with CNC machining and preventive maintenance',
      );
      expect(enQuery.dimensions).toBe(384);
      expect(l2Norm(enQuery.vector)).toBeCloseTo(1, 4);
    });

    it('ranks semantically overlapping Khmer text higher than unrelated Khmer domains via Intl.Segmenter + trigrams', () => {
      const payrollA = computeDeterministicMultilingualEmbedding384(
        'គណនាប្រាក់បៀវត្ស ប្រកាសពន្ធលើប្រាក់បៀវត្ស និងបង់ ប.ស.ស ប្រចាំខែ',
      );
      const payrollB = computeDeterministicMultilingualEmbedding384(
        'បុគ្គលិកគណនាប្រាក់បៀវត្ស និងគ្រប់គ្រងបេឡាជាតិសន្តិសុខសង្គម ប.ស.ស',
      );
      const welding = computeDeterministicMultilingualEmbedding384(
        'ជាងផ្សារដែក ម៉ាស៊ីនក្រឡឹង និងជួសជុលគ្រឿងចក្រក្នុងរោងជាង',
      );

      const simPayroll = computeCosineSimilarity(
        payrollA.vector,
        payrollB.vector,
      );
      const simUnrelated = computeCosineSimilarity(
        payrollA.vector,
        welding.vector,
      );
      expect(simPayroll).toBeGreaterThan(simUnrelated);
      expect(simPayroll).toBeGreaterThan(0.25);
    });

    it('returns zero vector cleanly for empty inputs', async () => {
      const service = new LocalOnnxEmbeddingService({ disableOnnx: true });
      const res = await service.embedQuery('   ');
      expect(res.normalized).toBe(false);
      expect(res.vector).toHaveLength(384);
      expect(l2Norm(res.vector)).toBe(0);
    });
  });

  describe('Section-chunk pooling (`embedCvSections`)', () => {
    it('pools EXPERIENCE/SKILLS/SUMMARY/EDUCATION using default 0.45/0.30/0.15/0.10 weights and preserves L2 unit norm', async () => {
      const service = new LocalOnnxEmbeddingService({ disableOnnx: true });
      const longExperience = Array.from(
        { length: 24 },
        (_, i) =>
          `Year ${i + 1}: Supervised 40 workshop technicians at JL Enterprise managing CNC machining, preventive maintenance, ការថែទាំបង្ការ, and ISO 9001 safety compliance.`,
      ).join(' ');

      expect(chunkTextForEmbedding(longExperience).length).toBeGreaterThan(1);

      const pooled = await service.embedCvSections({
        SUMMARY: 'Bilingual Cambodian Workshop Supervisor with 8 years experience.',
        EXPERIENCE: longExperience,
        SKILLS: 'CNC Machining, Safety Compliance, គ្រប់គ្រងរោងជាង, 5S Kaizen',
        EDUCATION: 'Bachelor of Mechanical Engineering, ITC Phnom Penh',
      });

      expect(pooled.dimensions).toBe(384);
      expect(pooled.normalized).toBe(true);
      expect(pooled.usedWholeDocumentFallback).toBe(false);
      expect(pooled.pooledSections).toEqual([
        'EXPERIENCE',
        'SKILLS',
        'SUMMARY',
        'EDUCATION',
      ]);
      expect(l2Norm(pooled.vector)).toBeCloseTo(1, 4);

      const expMeta = pooled.sectionBreakdown.find(
        (s) => s.section === 'EXPERIENCE',
      );
      expect(expMeta?.weight).toBe(CV_SECTION_POOLING_WEIGHTS.EXPERIENCE);
      expect(expMeta?.effectiveWeight).toBeCloseTo(0.45, 3);
      expect(expMeta?.chunkCount).toBeGreaterThan(1);

      // Verify weight renormalization when only EXPERIENCE + SKILLS exist
      const partial = await service.embedCvSections({
        EXPERIENCE: 'Managed monthly payroll and NSSF filing for 200 staff.',
        SKILLS: 'Payroll, NSSF, Cambodia Labor Law',
      });
      const partialExp = partial.sectionBreakdown.find(
        (s) => s.section === 'EXPERIENCE',
      );
      const partialSkills = partial.sectionBreakdown.find(
        (s) => s.section === 'SKILLS',
      );
      const partialSummary = partial.sectionBreakdown.find(
        (s) => s.section === 'SUMMARY',
      );
      expect(partialExp?.effectiveWeight).toBeCloseTo(0.45 / 0.75, 3);
      expect(partialSkills?.effectiveWeight).toBeCloseTo(0.3 / 0.75, 3);
      expect(partialSummary?.included).toBe(false);
      expect(l2Norm(partial.vector)).toBeCloseTo(1, 4);
    });

    it('falls back to whole-document chunking when structured sections are empty', async () => {
      const service = new LocalOnnxEmbeddingService({ disableOnnx: true });
      const res = await service.embedCvSections(
        {},
        'Unstructured Khmer CV: បុគ្គលិកគណនេយ្យទូទៅ QuickBooks និងប្រកាសពន្ធប្រចាំខែ',
      );
      expect(res.usedWholeDocumentFallback).toBe(true);
      expect(res.pooledSections).toEqual([]);
      expect(res.normalized).toBe(true);
      expect(l2Norm(res.vector)).toBeCloseTo(1, 4);
    });
  });

  describe('Offline ONNX pipeline execution & graceful fallback', () => {
    it('passes E5 prefixes + mean pooling to injected ONNX pipeline and tags ONNX_E5_SMALL_INT8', async () => {
      const receivedInputs: string[] = [];
      const mockDispose = vi.fn().mockResolvedValue(undefined);
      const mockPipeline = Object.assign(
        vi.fn(async (inputs: string | string[]) => {
          const list = Array.isArray(inputs) ? inputs : [inputs];
          receivedInputs.push(...list);
          const vectors = list.map((text) => {
            const arr = new Array<number>(384).fill(0);
            arr[0] = text.startsWith('query: ') ? 2 : 1;
            arr[1] = 1;
            return arr;
          });
          return { tolist: () => vectors };
        }),
        { dispose: mockDispose },
      );

      const service = new LocalOnnxEmbeddingService({
        modelDir: '/app/models/multilingual-e5-small',
        ompNumThreads: 1,
        pipelineFactory: async () => mockPipeline,
      });

      expect(service.getRuntimeStatus().embeddingEngine).toBe(
        'ONNX_E5_SMALL_INT8',
      );

      const qRes = await service.embedQuery('Cambodia Labor Law NSSF');
      const pRes = await service.embedPassage('ច្បាប់ការងារកម្ពុជា ប.ស.ស');

      expect(receivedInputs).toEqual([
        'query: Cambodia Labor Law NSSF',
        'passage: ច្បាប់ការងារកម្ពុជា ប.ស.ស',
      ]);
      expect(qRes.engine).toBe('ONNX_E5_SMALL_INT8');
      expect(qRes.modelId).toBe(LOCAL_ONNX_DEFAULT_MODEL_ID);
      expect(l2Norm(qRes.vector)).toBeCloseTo(1, 4);
      expect(l2Norm(pRes.vector)).toBeCloseTo(1, 4);
      expect(service.cosineSimilarity(qRes.vector, pRes.vector)).toBeGreaterThan(
        0.9,
      );

      await service.onModuleDestroy();
      expect(mockDispose).toHaveBeenCalledTimes(1);
    });

    it('gracefully degrades to DETERMINISTIC_FALLBACK_384 when ONNX initialization or inference fails', async () => {
      const service = new LocalOnnxEmbeddingService({
        modelDir: '/app/models/multilingual-e5-small',
        pipelineFactory: async () => {
          throw new Error('simulated corrupt ONNX graph');
        },
      });

      const res = await service.embedQuery('Senior NestJS Engineer');
      expect(res.engine).toBe('DETERMINISTIC_FALLBACK_384');
      expect(res.normalized).toBe(true);
      expect(l2Norm(res.vector)).toBeCloseTo(1, 4);
      expect(service.getRuntimeStatus().embeddingEngine).toBe(
        'DETERMINISTIC_FALLBACK_384',
      );
    });
  });

  describe('Local reranker (`rerankTopCandidates`)', () => {
    it('caps evaluation at 20 candidates and promotes experience-grounded matches in hybrid fallback mode', async () => {
      const service = new LocalOnnxEmbeddingService({ disableOnnx: true });
      const candidates: RerankCandidateInput[] = Array.from(
        { length: 25 },
        (_, i) => ({
          id: `cand-${i + 1}`,
          text:
            i === 4
              ? 'Led monthly payroll processing, NSSF filing ប.ស.ស, and GDT Tax on Salary compliance for 300 employees.'
              : `General warehouse helper number ${i + 1}`,
          sections:
            i === 4
              ? {
                  EXPERIENCE:
                    'Senior Payroll Officer: monthly payroll processing, NSSF ប.ស.ស, GDT Tax on Salary',
                  SKILLS: 'Payroll, NSSF, Cambodia Labor Law',
                }
              : { OTHER: 'General logistics helper' },
          denseScore: i === 4 ? 0.88 : 0.4,
          lexicalScore: i === 4 ? 0.92 : 0.15,
          skillCoverage: i === 4 ? 1.0 : 0.1,
        }),
      );

      const batch = await service.rerankTopCandidates(
        'Payroll officer with NSSF ប.ស.ស and Tax on Salary',
        candidates,
        { requiredSkills: ['payroll', 'nssf'] },
      );

      expect(batch.engine).toBe('HYBRID_FEATURE_RERANKER');
      expect(batch.maxCandidatesCap).toBe(MAX_RERANK_CANDIDATES);
      expect(batch.candidatesEvaluated).toBe(20);
      expect(batch.results).toHaveLength(20);
      expect(batch.results[0].id).toBe('cand-5');
      expect(batch.results[0].originalRank).toBe(5);
      expect(batch.results[0].newRank).toBe(1);
      expect(batch.results[0].rankDelta).toBe(4);
    });

    it('uses offline ONNX cross-encoder logits when available and applies sigmoid ordering', async () => {
      const service = new LocalOnnxEmbeddingService({
        disableOnnx: false,
        rerankerModelDir: '/app/models/jina-reranker-v2-base-multilingual',
        rerankerFactory: async () => ({
          scorePairs: async (_q, docs) =>
            docs.map((d) => (d.includes('NestJS') ? 3.5 : -2.0)),
        }),
      });

      const batch = await service.rerankTopCandidates(
        'Backend TypeScript NestJS PostgreSQL',
        [
          {
            id: 'cand-low',
            text: 'Front desk receptionist in Siem Reap',
          },
          {
            id: 'cand-high',
            text: 'Backend engineer specializing in NestJS, TypeScript, and PostgreSQL RLS',
            sections: {
              EXPERIENCE: 'Built NestJS TypeScript PostgreSQL microservices',
            },
          },
        ],
      );

      expect(batch.engine).toBe('ONNX_CROSS_ENCODER');
      expect(batch.modelId).toBe(LOCAL_ONNX_RERANKER_MODEL_ID);
      expect(batch.results[0].id).toBe('cand-high');
      expect(batch.results[0].rankDelta).toBe(1);
      expect(batch.results[0].signals.crossEncoderLogit).toBeCloseTo(3.5, 3);
      expect(batch.results[0].rerankScore).toBeGreaterThan(0.8);
      expect(batch.results[1].rerankScore).toBeLessThan(0.3);
    });
  });
});
