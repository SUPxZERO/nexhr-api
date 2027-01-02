import { describe, expect, it } from 'vitest';
import {
  BilingualSkillGraphService,
  CURATED_CANONICAL_SKILLS,
  RELATION_DEFAULT_WEIGHTS,
  stripNegatedClauses,
  type SkillGraphEdgeInput,
} from './bilingual-skill-graph.service';

describe('BilingualSkillGraphService', () => {
  const service = new BilingualSkillGraphService();

  describe('Curated ESCO v1.2 + Cambodian Enterprise taxonomy integrity', () => {
    it('provides 150+ canonical skills across all 6 enterprise domains with EN & KM labels', () => {
      expect(service.getCuratedSkillCount()).toBeGreaterThanOrEqual(150);
      expect(CURATED_CANONICAL_SKILLS.length).toBeGreaterThanOrEqual(150);

      const domains = new Set(CURATED_CANONICAL_SKILLS.map((s) => s.domainTag));
      expect(domains.has('WORKSHOP_MANUFACTURING')).toBe(true);
      expect(domains.has('ENGINEERING_IT')).toBe(true);
      expect(domains.has('HR_PAYROLL_LABOR_LAW')).toBe(true);
      expect(domains.has('FINANCE_ACCOUNTING')).toBe(true);
      expect(domains.has('OPERATIONS_SAFETY_QC')).toBe(true);
      expect(domains.has('SALES_ADMIN')).toBe(true);

      for (const skill of CURATED_CANONICAL_SKILLS) {
        expect(skill.labelEn.trim().length).toBeGreaterThan(0);
        expect(skill.labelKm.trim().length).toBeGreaterThan(0);
        expect(skill.escoCode.startsWith('ESCO-')).toBe(true);
      }
    });
  });

  describe('EN↔KM exact bilingual equivalence & ZWSP/NFC normalization', () => {
    it('matches Khmer CV evidence (ប.ស.ស, គណនាប្រាក់បៀវត្ស, ច្បាប់ការងារកម្ពុជា) against English JD requirements at 1.0 credit', () => {
      const khmerCv =
        'បទពិសោធន៍ការងារ៖ គ្រប់គ្រងការគណនា\u200Bប្រាក់បៀវត្សប្រចាំខែ បង់ប្រាក់ ប.ស.ស និងអនុវត្តច្បាប់ការងារកម្ពុជា';
      const result = service.matchSkillsWithGraph(
        khmerCv,
        { EXPERIENCE: khmerCv },
        ['NSSF', 'Payroll', 'Cambodia Labor Law'],
        ['NSSF'],
      );

      expect(result.knockoutPassed).toBe(true);
      expect(result.missingKnockoutSkills).toEqual([]);
      expect(result.missingSkills).toEqual([]);
      expect(result.aliasMatches).toHaveLength(3);
      expect(result.weightedCoverageRatio).toBe(1);
      expect(result.directAndAliasCoverageRatio).toBe(1);

      const nssfAlias = result.aliasMatches.find(
        (m) => m.canonicalSkill === 'nssf',
      );
      expect(nssfAlias?.matchedAlias).toBe('ប.ស.ស');
      expect(nssfAlias?.creditWeight).toBe(1);
      expect(nssfAlias?.section).toBe('EXPERIENCE');

      const payrollAlias = result.aliasMatches.find(
        (m) => m.canonicalSkill === 'payroll',
      );
      expect(payrollAlias?.matchedAlias).toBe('គណនាប្រាក់បៀវត្ស');
    });

    it('matches English CV evidence (NSSF, Payroll Processing, Workshop Supervisor) against Khmer JD requirements', () => {
      const englishCv =
        'Experience: Senior Workshop Supervisor handling monthly Payroll Processing and National Social Security Fund filings.';
      const result = service.matchSkillsWithGraph(
        englishCv,
        { EXPERIENCE: englishCv },
        ['ប.ស.ស', 'គណនាប្រាក់បៀវត្ស', 'គ្រប់គ្រងរោងជាង'],
        ['ប.ស.ស'],
      );

      expect(result.knockoutPassed).toBe(true);
      expect(result.missingSkills).toEqual([]);
      expect(result.weightedCoverageRatio).toBe(1);
      expect(result.aliasMatches.map((m) => m.canonicalSkill).sort()).toEqual([
        'nssf',
        'payroll',
        'workshop supervision',
      ]);
    });
  });

  describe('1-hop ESCO skill graph adjacency credit & provenance', () => {
    it('awards IMPLIES (0.75), PARENT_OF (0.65), and symmetric ADJACENT_TO (0.55) credit with section provenance', () => {
      // CV proves NestJS (IMPLIES TypeScript 0.75), Express.js (ADJACENT_TO NestJS 0.55),
      // General Accounting (PARENT_OF Bank Reconciliation 0.65), TIG Welding (ADJACENT_TO MIG Welding 0.55)
      const result = service.matchSkillsWithGraph(
        'Built APIs with NestJS and handled General Accounting plus TIG Welding.',
        {
          EXPERIENCE: 'Engineered backend services using NestJS and handled General Accounting.',
          SKILLS: 'TIG Welding, Git',
        },
        ['TypeScript', 'Bank Reconciliation', 'MIG Welding', 'Kubernetes'],
      );

      expect(result.missingSkills).toEqual(['Kubernetes']);
      expect(result.adjacentInferences).toHaveLength(3);

      const tsInf = result.adjacentInferences.find(
        (i) => i.requiredSkill === 'TypeScript',
      );
      expect(tsInf).toEqual({
        requiredSkill: 'TypeScript',
        matchedVia: 'nestjs',
        matchedEvidenceSkill: 'nestjs',
        relationType: 'IMPLIES',
        creditWeight: RELATION_DEFAULT_WEIGHTS.IMPLIES,
        section: 'EXPERIENCE',
      });

      const bankInf = result.adjacentInferences.find(
        (i) => i.requiredSkill === 'Bank Reconciliation',
      );
      expect(bankInf?.relationType).toBe('PARENT_OF');
      expect(bankInf?.creditWeight).toBe(RELATION_DEFAULT_WEIGHTS.PARENT_OF);
      expect(bankInf?.section).toBe('EXPERIENCE');

      const migInf = result.adjacentInferences.find(
        (i) => i.requiredSkill === 'MIG Welding',
      );
      expect(migInf?.relationType).toBe('ADJACENT_TO');
      expect(migInf?.creditWeight).toBe(RELATION_DEFAULT_WEIGHTS.ADJACENT_TO);
      expect(migInf?.section).toBe('SKILLS');

      // Weighted coverage = (0.75 + 0.65 + 0.55 + 0) / 4 = 0.4875
      expect(result.weightedCoverageRatio).toBeCloseTo(0.4875, 4);
      expect(result.directAndAliasCoverageRatio).toBe(0);
      expect(result.scoringAdjacentMatches).toHaveLength(3);
    });

    it('awards Khmer-to-English IMPLIES credit (ប្រកាស ៤៤៣ -> Cambodia Labor Law)', () => {
      const result = service.matchSkillsWithGraph(
        'មានបទពិសោធន៍គណនាប្រាក់បំណាច់អតីតភាពការងារតាម ប្រកាស ៤៤៣',
        { EXPERIENCE: 'គណនាប្រាក់បំណាច់អតីតភាពការងារតាម ប្រកាស ៤៤៣' },
        ['Cambodia Labor Law'],
      );

      expect(result.adjacentInferences).toHaveLength(1);
      expect(result.adjacentInferences[0].matchedVia).toBe('prakas 443');
      expect(result.adjacentInferences[0].relationType).toBe('IMPLIES');
      expect(result.adjacentInferences[0].creditWeight).toBe(0.75);
    });

    it('never allows weak ADJACENT_TO evidence to silently bypass a mandatory knockout gate', () => {
      const result = service.matchSkillsWithGraph(
        'Built Node REST APIs with Express.js',
        { EXPERIENCE: 'Express.js backend developer' },
        ['NestJS'],
        ['NestJS'],
      );

      expect(result.adjacentInferences).toHaveLength(1);
      expect(result.adjacentInferences[0].matchedVia).toBe('express.js');
      expect(result.adjacentInferences[0].creditWeight).toBe(0.55);
      expect(result.knockoutPassed).toBe(false);
      expect(result.missingKnockoutSkills).toEqual(['NestJS']);
    });
  });

  describe('ASCII word-boundary safety & section attribution priority', () => {
    it('prevents short ASCII aliases (ts, rls, ppe, ap, ar, tos) from false-matching inside unrelated English words', () => {
      const noisyCv =
        'Delivered great results across web urls, stopped paper waste, organized photos and charts.';
      const result = service.matchSkillsWithGraph(
        noisyCv,
        { EXPERIENCE: noisyCv },
        [
          'TypeScript',
          'Row-Level Security',
          'Safety Compliance',
          'Accounts Payable',
          'Accounts Receivable',
          'GDT Tax on Salary',
        ],
      );

      expect(result.directMatches).toEqual([]);
      expect(result.aliasMatches).toEqual([]);
      expect(result.adjacentInferences).toEqual([]);
      expect(result.weightedCoverageRatio).toBe(0);
    });

    it('prioritizes EXPERIENCE over SKILLS and OTHER for evidence attribution', () => {
      const result = service.matchSkillsWithGraph(
        'Python developer',
        {
          OTHER: 'Python hobbyist',
          SKILLS: 'Python',
          EXPERIENCE: '5 years building Python pipelines',
        },
        ['Python'],
      );
      expect(result.directMatches[0].section).toBe('EXPERIENCE');
    });
  });

  describe('Tenant custom SkillGraphEdge merging & BM25+ bilingual expansion', () => {
    it('merges Prisma-shaped custom SkillGraphEdge[] at runtime with Decimal weights and custom Khmer aliases', () => {
      const customEdges: SkillGraphEdgeInput[] = [
        {
          sourceSkill: 'JL Smart CNC Controller',
          targetSkill: 'CNC',
          relationType: 'IMPLIES',
          transferWeight: { toNumber: () => 0.85 },
          aliasesKm: ['ប្រព័ន្ធម៉ាស៊ីនកាត់ JL'],
          aliasesEn: ['jl-cnc-v2'],
          domainTag: 'JL_WORKSHOP',
        },
        {
          sourceSkill: '__proto__',
          targetSkill: 'constructor',
          relationType: 'SYNONYM_OF',
          transferWeight: 5.0,
        },
      ];

      const result = service.matchSkillsWithGraph(
        'បទពិសោធន៍ប្រើប្រាស់ ប្រព័ន្ធម៉ាស៊ីនកាត់ JL នៅរោងជាង',
        { EXPERIENCE: 'ប្រើប្រាស់ ប្រព័ន្ធម៉ាស៊ីនកាត់ JL ប្រចាំថ្ងៃ' },
        ['CNC'],
        [],
        customEdges,
      );

      expect(result.adjacentInferences).toHaveLength(1);
      expect(result.adjacentInferences[0].matchedVia).toBe(
        'jl smart cnc controller',
      );
      expect(result.adjacentInferences[0].matchedEvidenceSkill).toBe(
        'ប្រព័ន្ធម៉ាស៊ីនកាត់ jl',
      );
      expect(result.adjacentInferences[0].creditWeight).toBe(0.85);
      expect(result.weightedCoverageRatio).toBe(0.85);
    });

    it('expands English required skills into bilingual EN+KM query terms for BM25+ recall', () => {
      const expanded = service.expandBilingualQueryTerms([
        'NSSF',
        'Payroll',
        'Workshop Supervision',
      ]);

      expect(expanded).toContain('nssf');
      expect(expanded).toContain('ប.ស.ស');
      expect(expanded).toContain('បេឡាជាតិសន្តិសុខសង្គម');
      expect(expanded).toContain('គណនាប្រាក់បៀវត្ស');
      expect(expanded).toContain('គ្រប់គ្រងរោងជាង');
      expect(expanded).toContain('ប្រធានរោងជាង');
    });
  });

  describe('EN + KM negation-scope stripping (Knockout & Skill Integrity)', () => {
    it('blocks false skill & knockout credit on EN negated phrases (JL-SEED-V1 CV-HR-08, CV-WKS-08, CV-ENG-08)', () => {
      const hr08 = service.matchSkillsWithGraph(
        '2022-2026: Managed HRIS onboarding, Excel attendance sheets, and Cambodia Labor Law contracts. No NSSF or GDT Tax on Salary filing experience.',
        {
          EXPERIENCE:
            '2022-2026: Managed HRIS onboarding, Excel attendance sheets, and Cambodia Labor Law contracts. No NSSF or GDT Tax on Salary filing experience.',
          SKILLS: 'Cambodia Labor Law, Excel, Payroll, HRIS',
        },
        ['Cambodia Labor Law', 'NSSF', 'GDT Tax on Salary', 'Payroll', 'HRIS'],
        ['NSSF', 'GDT Tax on Salary'],
      );
      expect(hr08.knockoutPassed).toBe(false);
      expect(hr08.missingKnockoutSkills).toEqual(['NSSF', 'GDT Tax on Salary']);
      expect(hr08.missingSkills).toEqual(['NSSF', 'GDT Tax on Salary']);
      expect(hr08.adjacentInferences).toEqual([]);
      expect(hr08.directMatches.map((m) => m.canonicalSkill).sort()).toEqual([
        'cambodia labor law',
        'hris',
        'payroll',
      ]);

      const wks08 = service.matchSkillsWithGraph(
        '2021-2026: Preventive Maintenance, CNC repair, Quality Control, and Safety Compliance. Individual contributor without Workshop Supervision or Shift Scheduling.',
        {
          EXPERIENCE:
            '2021-2026: Preventive Maintenance, CNC repair, Quality Control, and Safety Compliance. Individual contributor without Workshop Supervision or Shift Scheduling.',
          SKILLS: 'Safety Compliance, Preventive Maintenance, Quality Control, CNC',
        },
        [
          'Workshop Supervision',
          'Shift Scheduling',
          'CNC',
          'Safety Compliance',
        ],
        ['Workshop Supervision', 'Shift Scheduling'],
      );
      expect(wks08.knockoutPassed).toBe(false);
      expect(wks08.missingKnockoutSkills).toEqual([
        'Workshop Supervision',
        'Shift Scheduling',
      ]);
      expect(wks08.directMatches.map((m) => m.canonicalSkill).sort()).toEqual([
        'cnc',
        'safety compliance',
      ]);

      const eng08 = service.matchSkillsWithGraph(
        '2022-2026: Built Next.js frontends in TypeScript with Playwright tests and Docker CI. No NestJS or PostgreSQL backend experience.',
        {
          EXPERIENCE:
            '2022-2026: Built Next.js frontends in TypeScript with Playwright tests and Docker CI. No NestJS or PostgreSQL backend experience.',
          SKILLS: 'TypeScript, Next.js, Docker, Playwright',
        },
        ['NestJS', 'PostgreSQL', 'TypeScript', 'Next.js'],
        ['NestJS', 'PostgreSQL'],
      );
      expect(eng08.knockoutPassed).toBe(false);
      expect(eng08.missingKnockoutSkills).toEqual(['NestJS', 'PostgreSQL']);
      expect(eng08.directMatches.map((m) => m.canonicalSkill).sort()).toEqual([
        'next.js',
        'typescript',
      ]);
    });

    it('strips additional EN negation cues (lack of / no experience in / dotted Node.js & Next.js) while preserving contrast clauses and positive mentions elsewhere', () => {
      const result = service.matchSkillsWithGraph(
        'Lack of Kubernetes deployment exposure and no experience in Node.js or Next.js, but strong Docker and Payroll delivery. Later gained NSSF filing ownership.',
        {
          EXPERIENCE:
            'Lack of Kubernetes deployment exposure and no experience in Node.js or Next.js, but strong Docker and Payroll delivery. Later gained NSSF filing ownership.',
        },
        ['Kubernetes', 'Node.js', 'Next.js', 'Docker', 'Payroll', 'NSSF'],
        ['Kubernetes', 'Next.js'],
      );

      expect(result.knockoutPassed).toBe(false);
      expect(result.missingKnockoutSkills).toEqual(['Kubernetes', 'Next.js']);
      expect(result.missingSkills).toEqual(['Kubernetes', 'Node.js', 'Next.js']);
      expect(result.directMatches.map((m) => m.canonicalSkill).sort()).toEqual([
        'docker',
        'nssf',
        'payroll',
      ]);
    });

    it('strips Khmer negation clauses (មិនមាន, គ្មាន, ពុំមាន) while preserving positive Khmer mentions in subsequent sentences or contrast clauses', () => {
      const khmerNegatedCv =
        'មិនមានបទពិសោធន៍ ប.ស.ស ឬពន្ធលើប្រាក់បៀវត្ស។ មានជំនាញគណនាប្រាក់បៀវត្ស និងច្បាប់ការងារកម្ពុជា។ គ្មានជំនាញ NestJS ប៉ុន្តែមានបទពិសោធន៍ TypeScript។ ពុំមានបទពិសោធន៍គ្រប់គ្រងរោងជាង តែមានជំនាញម៉ាស៊ីន CNC។';
      const result = service.matchSkillsWithGraph(
        khmerNegatedCv,
        { EXPERIENCE: khmerNegatedCv },
        [
          'NSSF',
          'GDT Tax on Salary',
          'NestJS',
          'Workshop Supervision',
          'Payroll',
          'Cambodia Labor Law',
          'TypeScript',
          'CNC',
        ],
        ['NSSF', 'NestJS', 'Workshop Supervision'],
      );

      expect(result.knockoutPassed).toBe(false);
      expect(result.missingKnockoutSkills).toEqual([
        'NSSF',
        'NestJS',
        'Workshop Supervision',
      ]);

      const positiveMatches = [
        ...result.directMatches.map((m) => m.canonicalSkill),
        ...result.aliasMatches.map((m) => m.canonicalSkill),
      ].sort();
      expect(positiveMatches).toEqual([
        'cambodia labor law',
        'cnc',
        'payroll',
        'typescript',
      ]);
    });

    it('preserves positive numbering & safety idioms (Prakas No. 443, zero safety incidents, not only TypeScript)', () => {
      const text =
        'Administered Prakas No. 443 seniority indemnity, maintained no safety incidents in 5 years with Safety Compliance, and built not only TypeScript but also NestJS APIs.';
      const cleaned = stripNegatedClauses(text);
      expect(cleaned).toContain('Prakas No. 443');
      expect(cleaned).toContain('Safety Compliance');
      expect(cleaned).toContain('TypeScript');
      expect(cleaned).toContain('NestJS');

      const result = service.matchSkillsWithGraph(
        text,
        { EXPERIENCE: text },
        ['Prakas 443', 'Safety Compliance', 'TypeScript', 'NestJS'],
        ['Prakas 443', 'Safety Compliance'],
      );
      expect(result.knockoutPassed).toBe(true);
      expect(result.missingSkills).toEqual([]);
      expect(result.directAndAliasCoverageRatio).toBe(1);
    });
  });
});
