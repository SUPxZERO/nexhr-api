import { Injectable } from '@nestjs/common';

export type SkillGraphRelationType =
  | 'SYNONYM_OF'
  | 'IMPLIES'
  | 'PARENT_OF'
  | 'ADJACENT_TO';

export type SkillDomainTag =
  | 'WORKSHOP_MANUFACTURING'
  | 'ENGINEERING_IT'
  | 'HR_PAYROLL_LABOR_LAW'
  | 'FINANCE_ACCOUNTING'
  | 'OPERATIONS_SAFETY_QC'
  | 'SALES_ADMIN'
  | 'CUSTOM';

export type SkillEvidenceSectionKey =
  | 'SUMMARY'
  | 'EXPERIENCE'
  | 'EDUCATION'
  | 'SKILLS'
  | 'LANGUAGES'
  | 'CONTACT'
  | 'OTHER'
  | 'FULL_TEXT';

export const RELATION_DEFAULT_WEIGHTS: Readonly<
  Record<SkillGraphRelationType, number>
> = Object.freeze({
  SYNONYM_OF: 1.0,
  IMPLIES: 0.75,
  PARENT_OF: 0.65,
  ADJACENT_TO: 0.55,
});

export interface CanonicalSkillNode {
  canonical: string;
  escoCode: string;
  domainTag: SkillDomainTag;
  labelEn: string;
  labelKm: string;
  aliasesEn: readonly string[];
  aliasesKm: readonly string[];
}

/**
 * Runtime edge input compatible with Prisma `SkillGraphEdge` rows and
 * `KnowledgeRuleSnapshot` overrides (zero Prisma import — Layer-3 pure).
 */
export interface SkillGraphEdgeInput {
  sourceSkill: string;
  targetSkill: string;
  relationType: SkillGraphRelationType | string;
  transferWeight?: number | string | { toNumber(): number } | null;
  aliasesKm?: readonly string[] | null;
  aliasesEn?: readonly string[] | null;
  domainTag?: string | null;
}

export interface NormalizedSkillGraphEdge {
  sourceSkill: string;
  targetSkill: string;
  relationType: SkillGraphRelationType;
  transferWeight: number;
  domainTag: string;
}

export interface DirectSkillMatch {
  requiredSkill: string;
  canonicalSkill: string;
  matchedTerm: string;
  creditWeight: 1;
  section: SkillEvidenceSectionKey;
}

export interface AliasSkillMatch {
  requiredSkill: string;
  canonicalSkill: string;
  matchedAlias: string;
  relationType: 'SYNONYM_OF';
  creditWeight: number;
  section: SkillEvidenceSectionKey;
}

export interface AdjacentSkillInference {
  requiredSkill: string;
  matchedVia: string;
  matchedEvidenceSkill: string;
  relationType: SkillGraphRelationType;
  creditWeight: number;
  section: SkillEvidenceSectionKey;
}

export interface SkillGraphMatchResult {
  directMatches: DirectSkillMatch[];
  aliasMatches: AliasSkillMatch[];
  adjacentInferences: AdjacentSkillInference[];
  missingSkills: string[];
  missingKnockoutSkills: string[];
  knockoutPassed: boolean;
  weightedCoverageRatio: number;
  directAndAliasCoverageRatio: number;
  expandedQueryTerms: string[];
  detectedCanonicalSkills: string[];
  /**
   * Ready-to-pass adapter array for `HybridScoringTaxonomyService`'s
   * `adjacentSkillMatches` option.
   */
  scoringAdjacentMatches: Array<{
    skill: string;
    creditWeight: number;
    matchedVia: string;
    section: SkillEvidenceSectionKey;
  }>;
}

const MAX_TEXT_LENGTH = 200_000;
const MAX_REQUIRED_SKILLS = 200;
const MAX_CUSTOM_EDGES = 1_000;
const MAX_SKILL_LENGTH = 128;
const MAX_NEGATION_SCOPE_CHARS = 180;

const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const KHMER_CHAR_PATTERN = /[\u1780-\u17ff]/;
const ASCII_WORD_CHAR_PATTERN = /[a-z0-9_]/i;

/**
 * Matches EN + KM negation cues while excluding numbering idioms (`No. 443`, `Prakas No 443`),
 * `not only`, and positive operational zero-defect / zero-incident achievements.
 */
const NEGATION_CUE_PATTERN =
  /(?:\b(?:no\s+(?:prior\s+|direct\s+|hands[- ]on\s+|practical\s+|formal\s+|work\s+)?(?:experience|exposure|background|knowledge|skills?|proficiency|training)\s+(?:in|with|of|on|using)\b|no(?!\.|\s*\d|\s+(?:safety\s+)?(?:incidents?|accidents?|defects?|downtime|errors?|delays?|issues?|problems?)\b)\b|without(?!\s+(?:incidents?|accidents?|defects?|downtime|errors?|delays?|issues?|problems?)\b)\b|lack(?:s|ing)?(?:\s+of)?\b|never\s+(?:used|worked\s+with|handled|managed|done|had)\b|does\s+not\s+have\b|do\s+not\s+have\b|doesn['’]t\s+have\b|don['’]t\s+have\b|did\s+not\s+(?:use|handle|manage|work\s+with)\b|haven['’]t\s+(?:used|worked\s+with)\b|not\s+(?!only\b)(?:experienced|proficient|skilled|familiar|trained|certified)\s+(?:in|with)\b|zero\s+(?:experience|exposure|knowledge)\s+(?:in|with|of)\b)|ដោយគ្មាន|មិនមាន|គ្មាន|ពុំមាន|មិនធ្លាប់(?:ប្រើ|ធ្វើ|គ្រប់គ្រង|មាន)?|មិនចេះ|ខ្វះ(?:ខាត)?)/giu;

const NEGATION_SCOPE_BOUNDARY_PATTERN =
  /(?:\.(?=\s|$)(?!\s+(?:ឬ|និង|or\b|and\b))|[;!?\r\n។៕])|\b(?:but|however|yet|although|though|whereas|while|except|instead)\b|,\s*(?:experienced|proficient|skilled|strong|familiar|certified|focused|specializing|worked|built|managed|led|using)\b|ប៉ុន្តែ|ទោះបី|ក្រៅពី|\sតែ(?!ង)|(?:\s|^)មាន(?:ជំនាញ|បទពិសោធន៍)/iu;

export function partitionNegatedClauses(raw: string): {
  positiveText: string;
  negatedText: string;
} {
  const normalized = normalizeBilingualSkillText(raw);
  if (!normalized) {
    return { positiveText: '', negatedText: '' };
  }

  NEGATION_CUE_PATTERN.lastIndex = 0;
  let positiveText = '';
  let negatedText = '';
  let cursor = 0;

  while (cursor < normalized.length) {
    NEGATION_CUE_PATTERN.lastIndex = cursor;
    const cueMatch = NEGATION_CUE_PATTERN.exec(normalized);
    if (!cueMatch) {
      positiveText += normalized.slice(cursor);
      break;
    }

    const cueStart = cueMatch.index;
    const cueEnd = cueStart + cueMatch[0].length;
    positiveText += normalized.slice(cursor, cueStart);

    const windowEnd = Math.min(
      normalized.length,
      cueEnd + MAX_NEGATION_SCOPE_CHARS,
    );
    const tail = normalized.slice(cueEnd, windowEnd);
    const boundaryMatch = NEGATION_SCOPE_BOUNDARY_PATTERN.exec(tail);

    const scopeEnd = boundaryMatch ? cueEnd + boundaryMatch.index : windowEnd;
    positiveText += ' ';
    negatedText += ` ${normalized.slice(cueEnd, scopeEnd)}`;
    cursor = Math.max(cueEnd, scopeEnd);
  }

  return { positiveText, negatedText };
}

/**
 * Strips EN + KM negated skill clauses in O(N) linear time before skill matching so
 * negative statements (`"No NSSF..."`, `"without Workshop Supervision"`, `"No NestJS..."`,
 * `"lack of X"`, `"no experience in X"`, `"មិនមាន X"`, `"គ្មាន X"`, `"ពុំមាន X"`) never
 * falsely credit a skill or satisfy a mandatory knockout gate, while preserving positive
 * mentions in other sentences, contrast clauses, and sections.
 */
export function stripNegatedClauses(raw: string): string {
  return partitionNegatedClauses(raw).positiveText;
}

const SECTION_SCAN_PRIORITY: readonly Exclude<
  SkillEvidenceSectionKey,
  'FULL_TEXT'
>[] = [
  'EXPERIENCE',
  'SKILLS',
  'SUMMARY',
  'EDUCATION',
  'LANGUAGES',
  'CONTACT',
  'OTHER',
];

function normalizeBilingualSkillText(raw: string): string {
  const safe = typeof raw === 'string' ? raw : '';
  const bounded =
    safe.length > MAX_TEXT_LENGTH ? safe.slice(0, MAX_TEXT_LENGTH) : safe;
  return bounded.normalize('NFC').replace(/[\u200B-\u200D\uFEFF]/g, '');
}

export function normalizeSkillKey(raw: string): string {
  return normalizeBilingualSkillText(raw)
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .slice(0, MAX_SKILL_LENGTH);
}

function isPureAscii(value: string): boolean {
  if (value.length === 0) return false;
  for (let i = 0; i < value.length; i += 1) {
    if (value.charCodeAt(i) > 0x7f) return false;
  }
  return true;
}

function coerceWeight(
  raw: number | string | { toNumber(): number } | null | undefined,
  fallback: number,
): number {
  let num = Number.NaN;
  if (typeof raw === 'number') {
    num = raw;
  } else if (typeof raw === 'string' && raw.trim().length > 0) {
    num = Number(raw);
  } else if (
    raw &&
    typeof raw === 'object' &&
    typeof raw.toNumber === 'function'
  ) {
    num = raw.toNumber();
  }
  if (!Number.isFinite(num)) {
    return fallback;
  }
  return Math.max(0, Math.min(1, Number(num.toFixed(4))));
}

function coerceRelationType(raw: string): SkillGraphRelationType {
  const upper = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
  if (
    upper === 'SYNONYM_OF' ||
    upper === 'IMPLIES' ||
    upper === 'PARENT_OF' ||
    upper === 'ADJACENT_TO'
  ) {
    return upper;
  }
  return 'ADJACENT_TO';
}

function hasValidBoundary(
  haystack: string,
  term: string,
  startIdx: number,
): boolean {
  if (KHMER_CHAR_PATTERN.test(term) || !isPureAscii(term)) {
    return true;
  }
  const endIdx = startIdx + term.length - 1;
  if (
    startIdx > 0 &&
    ASCII_WORD_CHAR_PATTERN.test(term[0]) &&
    ASCII_WORD_CHAR_PATTERN.test(haystack[startIdx - 1])
  ) {
    return false;
  }
  if (
    endIdx + 1 < haystack.length &&
    ASCII_WORD_CHAR_PATTERN.test(term[term.length - 1]) &&
    ASCII_WORD_CHAR_PATTERN.test(haystack[endIdx + 1])
  ) {
    return false;
  }
  return true;
}

function findTermInText(haystack: string, rawTerm: string): boolean {
  const term = normalizeSkillKey(rawTerm);
  if (!term || !haystack) {
    return false;
  }
  let pos = haystack.indexOf(term);
  while (pos !== -1) {
    if (hasValidBoundary(haystack, term, pos)) {
      return true;
    }
    pos = haystack.indexOf(term, pos + 1);
  }
  return false;
}

type CompactSkillSeed = readonly [
  canonical: string,
  escoCode: string,
  domainTag: SkillDomainTag,
  labelEn: string,
  labelKm: string,
  aliasesEn: readonly string[],
  aliasesKm: readonly string[],
];

const CURATED_SKILL_SEEDS: readonly CompactSkillSeed[] = [
  // =========================================================================
  // 1. WORKSHOP / MANUFACTURING / TECHNICAL TRADES (30 skills)
  // =========================================================================
  [
    'workshop supervision',
    'ESCO-S4.8.1-WS',
    'WORKSHOP_MANUFACTURING',
    'Workshop Supervision',
    'គ្រប់គ្រងរោងជាង',
    ['workshop supervisor', 'shop floor management', 'workshop manager', 'foreman'],
    ['គ្រប់គ្រងរោងជាង', 'ប្រធានរោងជាង', 'មេជាង'],
  ],
  [
    'cnc',
    'ESCO-S6.2.1-CNC',
    'WORKSHOP_MANUFACTURING',
    'CNC Machining',
    'ម៉ាស៊ីន CNC',
    ['cnc machining', 'machining', 'cnc operator', 'cnc programming', 'g-code'],
    ['ម៉ាស៊ីន cnc', 'ក្រឡឹង cnc', 'ប្រតិបត្តិការម៉ាស៊ីន cnc'],
  ],
  [
    'welding',
    'ESCO-S6.3.1-WLD',
    'WORKSHOP_MANUFACTURING',
    'Welding & Fabrication',
    'ផ្សារដែក',
    ['welding and fabrication', 'metal fabrication', 'arc welding', 'welder'],
    ['ផ្សារដែក', 'ជាងផ្សារ', 'ជាងផ្សារដែក'],
  ],
  [
    'tig welding',
    'ESCO-S6.3.1-TIG',
    'WORKSHOP_MANUFACTURING',
    'TIG Welding',
    'ផ្សារដែក TIG',
    ['gtaw', 'argon welding', 'stainless welding'],
    ['ផ្សារអាកុង', 'ផ្សារ tig'],
  ],
  [
    'mig welding',
    'ESCO-S6.3.1-MIG',
    'WORKSHOP_MANUFACTURING',
    'MIG Welding',
    'ផ្សារដែក MIG',
    ['gmaw', 'co2 welding', 'mag welding'],
    ['ផ្សារ mig', 'ផ្សារ co2'],
  ],
  [
    'electrical maintenance',
    'ESCO-S6.5.1-ELM',
    'WORKSHOP_MANUFACTURING',
    'Electrical Maintenance',
    'ថែទាំអគ្គិសនី',
    ['electrician', 'industrial electrical', 'wiring maintenance', 'three-phase electrical'],
    ['ជាងភ្លើង', 'ថែទាំអគ្គិសនី', 'ជាងអគ្គិសនី'],
  ],
  [
    'mechanical maintenance',
    'ESCO-S6.5.2-MCM',
    'WORKSHOP_MANUFACTURING',
    'Mechanical Maintenance',
    'ថែទាំមេកានិច',
    ['industrial mechanic', 'machinery maintenance', 'millwright', 'mechanical repair'],
    ['ថែទាំមេកានិច', 'ជាងម៉ាស៊ីន', 'ជួសជុលមេកានិច'],
  ],
  [
    'preventive maintenance',
    'ESCO-S6.5.0-PM',
    'WORKSHOP_MANUFACTURING',
    'Preventive Maintenance',
    'ការថែទាំបង្ការ',
    ['pm schedule', 'planned maintenance', 'tpm', 'cmms'],
    ['ការថែទាំបង្ការ', 'ថែទាំតាមកាលវិភាគ'],
  ],
  [
    'predictive maintenance',
    'ESCO-S6.5.0-PDM',
    'WORKSHOP_MANUFACTURING',
    'Predictive Maintenance',
    'ការថែទាំព្យាករណ៍',
    ['condition monitoring', 'vibration analysis', 'thermography'],
    ['ការថែទាំព្យាករណ៍', 'តាមដានស្ថានភាពម៉ាស៊ីន'],
  ],
  [
    'hydraulics and pneumatics',
    'ESCO-S6.5.3-HYD',
    'WORKSHOP_MANUFACTURING',
    'Hydraulics & Pneumatics',
    'ប្រព័ន្ធអ៊ីដ្រូលីក',
    ['hydraulic systems', 'pneumatic systems', 'hydraulics', 'pneumatics'],
    ['ប្រព័ន្ធអ៊ីដ្រូលីក', 'ប្រព័ន្ធខ្យល់សម្ពាធ'],
  ],
  [
    'plc programming',
    'ESCO-S5.3.2-PLC',
    'WORKSHOP_MANUFACTURING',
    'PLC Programming',
    'កម្មវិធី PLC',
    ['plc', 'scada', 'ladder logic', 'siemens s7', 'industrial automation'],
    ['កម្មវិធី plc', 'ស្វ័យប្រវត្តិកម្មឧស្សាហកម្ម'],
  ],
  [
    'autocad',
    'ESCO-S5.1.1-CAD',
    'WORKSHOP_MANUFACTURING',
    'AutoCAD / CAD Drafting',
    'គូរប្លង់ AutoCAD',
    ['cad', '2d drafting', 'technical drawing', 'cad design'],
    ['គូរប្លង់ autocad', 'គូរប្លង់បច្ចេកទេស'],
  ],
  [
    'solidworks',
    'ESCO-S5.1.1-SW',
    'WORKSHOP_MANUFACTURING',
    'SolidWorks 3D CAD',
    'គូរប្លង់ 3D SolidWorks',
    ['3d cad', 'mechanical cad', 'fusion 360', 'inventor'],
    ['គូរប្លង់ 3d', 'រចនា solidworks'],
  ],
  [
    'sheet metal fabrication',
    'ESCO-S6.3.2-SMF',
    'WORKSHOP_MANUFACTURING',
    'Sheet Metal Fabrication',
    'កែច្នៃបន្ទះដែក',
    ['metal bending', 'laser cutting', 'press brake', 'sheet metal'],
    ['កែច្នៃបន្ទះដែក', 'កាត់និងពត់ដែក'],
  ],
  [
    'lathe and milling',
    'ESCO-S6.2.1-LTH',
    'WORKSHOP_MANUFACTURING',
    'Lathe & Milling Operations',
    'ម៉ាស៊ីនក្រឡឹង',
    ['lathe operator', 'milling machine', 'turning', 'conventional machining'],
    ['ម៉ាស៊ីនក្រឡឹង', 'ជាងក្រឡឹង'],
  ],
  [
    'forklift operation',
    'ESCO-S8.1.2-FLT',
    'WORKSHOP_MANUFACTURING',
    'Forklift Operation',
    'បើកបររថយន្តលើកទំនិញ',
    ['forklift driver', 'reach truck', 'material handling equipment', 'mhe'],
    ['បើកបររថយន្តលើកទំនិញ', 'បើកឡានស្ទូចលើកអីវ៉ាន់'],
  ],
  [
    'heavy truck driving',
    'ESCO-S8.1.1-TRK',
    'WORKSHOP_MANUFACTURING',
    'Heavy Truck Driving',
    'បើកបររថយន្តដឹកទំនិញ',
    ['commercial driving', 'delivery truck driver', 'class c license', 'freight driving'],
    ['បើកបររថយន្តដឹកទំនិញ', 'អ្នកបើកបរឡានធំ'],
  ],
  [
    'blueprint reading',
    'ESCO-S2.1.4-BPR',
    'WORKSHOP_MANUFACTURING',
    'Blueprint & Schematic Reading',
    'អានប្លង់បច្ចេកទេស',
    ['engineering drawings', 'schematic reading', 'technical blueprints'],
    ['អានប្លង់បច្ចេកទេស', 'អានគំនូរបច្ចេកទេស'],
  ],
  [
    'machine calibration',
    'ESCO-S6.2.3-CAL',
    'WORKSHOP_MANUFACTURING',
    'Machine Calibration & Metrology',
    'ក្រិតម៉ាស៊ីននិងឧបករណ៍វាស់',
    ['calibration', 'metrology', 'micrometer', 'vernier caliper', 'precision measurement'],
    ['ក្រិតម៉ាស៊ីន', 'វាស់ស្ទង់ភាពជាក់លាក់'],
  ],
  [
    'production planning',
    'ESCO-S4.3.1-PP',
    'WORKSHOP_MANUFACTURING',
    'Production Planning',
    'ផែនការផលិតកម្ម',
    ['production scheduling', 'capacity planning', 'manufacturing planning', 'mps'],
    ['ផែនការផលិតកម្ម', 'រៀបចំកាលវិភាគផលិតកម្ម'],
  ],
  [
    'lean manufacturing',
    'ESCO-S4.3.2-LN',
    'WORKSHOP_MANUFACTURING',
    'Lean Manufacturing',
    'ផលិតកម្មបែប Lean',
    ['lean production', 'value stream mapping', 'waste reduction', 'kanban'],
    ['ផលិតកម្ម lean', 'កាត់បន្ថយកាកសំណល់ផលិតកម្ម'],
  ],
  [
    'kaizen 5s',
    'ESCO-S4.3.2-5S',
    'WORKSHOP_MANUFACTURING',
    'Kaizen / 5S Workplace',
    'ប្រព័ន្ធ 5S និង Kaizen',
    ['5s', 'kaizen', 'continuous improvement', 'workplace organization'],
    ['ប្រព័ន្ធ 5s', 'កែលម្អជាបន្តបន្ទាប់'],
  ],
  [
    'carpentry and joinery',
    'ESCO-S6.1.2-CRP',
    'WORKSHOP_MANUFACTURING',
    'Carpentry & Woodworking',
    'ជាងឈើ',
    ['carpenter', 'woodworking', 'furniture making', 'joinery'],
    ['ជាងឈើ', 'កែច្នៃឈើ'],
  ],
  [
    'industrial painting and coating',
    'ESCO-S6.3.4-PNT',
    'WORKSHOP_MANUFACTURING',
    'Industrial Painting & Coating',
    'បាញ់ថ្នាំឧស្សាហកម្ម',
    ['powder coating', 'spray painting', 'surface treatment'],
    ['បាញ់ថ្នាំ', 'លាបពណ៌ឧស្សាហកម្ម'],
  ],
  [
    'boiler and compressor operation',
    'ESCO-S6.4.1-BLR',
    'WORKSHOP_MANUFACTURING',
    'Boiler & Compressor Operation',
    'ប្រតិបត្តិការឡចំហាយ',
    ['steam boiler', 'air compressor', 'utility plant operator'],
    ['ឡចំហាយ', 'ម៉ាស៊ីនបូមខ្យល់'],
  ],
  [
    'hvac and refrigeration',
    'ESCO-S6.5.4-HVC',
    'WORKSHOP_MANUFACTURING',
    'HVAC & Refrigeration',
    'ម៉ាស៊ីនត្រជាក់',
    ['hvac', 'air conditioning repair', 'chiller maintenance', 'refrigeration technician'],
    ['ម៉ាស៊ីនត្រជាក់', 'ជាងម៉ាស៊ីនត្រជាក់'],
  ],
  [
    'assembly line supervision',
    'ESCO-S4.8.1-ASM',
    'WORKSHOP_MANUFACTURING',
    'Assembly Line Supervision',
    'គ្រប់គ្រងខ្សែសង្វាក់ផលិតកម្ម',
    ['line leader', 'production supervisor', 'assembly line management'],
    ['គ្រប់គ្រងខ្សែសង្វាក់ផលិតកម្ម', 'ប្រធានខ្សែសង្វាក់'],
  ],
  [
    'tool and die making',
    'ESCO-S6.2.2-TDM',
    'WORKSHOP_MANUFACTURING',
    'Tool & Die Making',
    'ផលិតពុម្ពនិងឧបករណ៍',
    ['mold making', 'jig and fixture', 'die maker'],
    ['ផលិតពុម្ព', 'ធ្វើពុម្ពដែក'],
  ],
  [
    'equipment troubleshooting',
    'ESCO-S6.5.0-TRB',
    'WORKSHOP_MANUFACTURING',
    'Equipment Troubleshooting',
    'ជួសជុលគ្រឿងចក្រ',
    ['fault diagnosis', 'machinery repair', 'breakdown maintenance'],
    ['ជួសជុលគ្រឿងចក្រ', 'រកមូលហេតុខូចម៉ាស៊ីន'],
  ],
  [
    'energy management',
    'ESCO-S4.5.1-ENG',
    'WORKSHOP_MANUFACTURING',
    'Industrial Energy Management',
    'គ្រប់គ្រងថាមពល',
    ['power optimization', 'solar pv', 'generator maintenance'],
    ['គ្រប់គ្រងថាមពល', 'ម៉ាស៊ីនភ្លើង'],
  ],

  // =========================================================================
  // 2. ENGINEERING / IT / SOFTWARE (37 skills)
  // =========================================================================
  [
    'typescript',
    'ESCO-S5.5.1-TS',
    'ENGINEERING_IT',
    'TypeScript',
    'ភាសាកូដ TypeScript',
    ['ts', 'typed javascript'],
    ['ភាសាកូដ typescript'],
  ],
  [
    'javascript',
    'ESCO-S5.5.1-JS',
    'ENGINEERING_IT',
    'JavaScript',
    'ភាសាកូដ JavaScript',
    ['js', 'ecmascript', 'es6', 'es2022'],
    ['ភាសាកូដ javascript'],
  ],
  [
    'node.js',
    'ESCO-S5.5.2-NODE',
    'ENGINEERING_IT',
    'Node.js',
    'ប្រព័ន្ធ Node.js',
    ['nodejs', 'node js', 'node runtime'],
    ['ប្រព័ន្ធ node.js'],
  ],
  [
    'nestjs',
    'ESCO-S5.5.2-NEST',
    'ENGINEERING_IT',
    'NestJS',
    'ក្របខ័ណ្ឌ NestJS',
    ['nest.js', 'nest framework'],
    ['ក្របខ័ណ្ឌ nestjs'],
  ],
  [
    'express.js',
    'ESCO-S5.5.2-EXP',
    'ENGINEERING_IT',
    'Express.js',
    'ក្របខ័ណ្ឌ Express.js',
    ['expressjs', 'express framework', 'fastify'],
    ['ក្របខ័ណ្ឌ express'],
  ],
  [
    'react',
    'ESCO-S5.5.3-RCT',
    'ENGINEERING_IT',
    'React',
    'បណ្ណាល័យ React',
    ['reactjs', 'react.js', 'react 19', 'react hooks'],
    ['បណ្ណាល័យ react'],
  ],
  [
    'next.js',
    'ESCO-S5.5.3-NXT',
    'ENGINEERING_IT',
    'Next.js',
    'ក្របខ័ណ្ឌ Next.js',
    ['nextjs', 'app router', 'next.js 15', 'ssr react'],
    ['ក្របខ័ណ្ឌ next.js'],
  ],
  [
    'vue.js',
    'ESCO-S5.5.3-VUE',
    'ENGINEERING_IT',
    'Vue.js',
    'ក្របខ័ណ្ឌ Vue.js',
    ['vuejs', 'nuxt', 'nuxt.js'],
    ['ក្របខ័ណ្ឌ vue'],
  ],
  [
    'angular',
    'ESCO-S5.5.3-ANG',
    'ENGINEERING_IT',
    'Angular',
    'ក្របខ័ណ្ឌ Angular',
    ['angularjs', 'rxjs angular'],
    ['ក្របខ័ណ្ឌ angular'],
  ],
  [
    'tailwind css',
    'ESCO-S5.5.3-TWD',
    'ENGINEERING_IT',
    'Tailwind CSS',
    'រចនា Tailwind CSS',
    ['tailwindcss', 'shadcn', 'design systems'],
    ['រចនា tailwind'],
  ],
  [
    'html and css',
    'ESCO-S5.5.3-HTM',
    'ENGINEERING_IT',
    'HTML5 & CSS3',
    'ភាសា HTML និង CSS',
    ['html5', 'css3', 'responsive web design', 'scss'],
    ['រចនាគេហទំព័រ html css'],
  ],
  [
    'postgresql',
    'ESCO-S5.4.1-PG',
    'ENGINEERING_IT',
    'PostgreSQL',
    'មូលដ្ឋានទិន្នន័យ PostgreSQL',
    ['postgres', 'pgvector', 'postgis', 'psql'],
    ['មូលដ្ឋានទិន្នន័យ postgresql'],
  ],
  [
    'mysql',
    'ESCO-S5.4.1-MYS',
    'ENGINEERING_IT',
    'MySQL / MariaDB',
    'មូលដ្ឋានទិន្នន័យ MySQL',
    ['mariadb', 'mysql server'],
    ['មូលដ្ឋានទិន្នន័យ mysql'],
  ],
  [
    'mongodb',
    'ESCO-S5.4.2-MNG',
    'ENGINEERING_IT',
    'MongoDB / NoSQL',
    'មូលដ្ឋានទិន្នន័យ MongoDB',
    ['nosql', 'mongoose', 'document database'],
    ['មូលដ្ឋានទិន្នន័យ nosql'],
  ],
  [
    'redis',
    'ESCO-S5.4.3-RDS',
    'ENGINEERING_IT',
    'Redis & Queueing',
    'ប្រព័ន្ធ Redis',
    ['bullmq', 'ioredis', 'in-memory cache', 'message queue'],
    ['ប្រព័ន្ធ cache redis'],
  ],
  [
    'prisma',
    'ESCO-S5.4.4-PRS',
    'ENGINEERING_IT',
    'Prisma ORM',
    'ឧបករណ៍ Prisma ORM',
    ['prisma orm', 'typeorm', 'drizzle orm'],
    ['ឧបករណ៍ prisma'],
  ],
  [
    'sql',
    'ESCO-S5.4.0-SQL',
    'ENGINEERING_IT',
    'SQL & Relational Databases',
    'ភាសា SQL',
    ['relational database', 'database design', 'query optimization', 'rdbms'],
    ['រចនាទិន្នន័យ sql', 'មូលដ្ឋានទិន្នន័យ'],
  ],
  [
    'rest api',
    'ESCO-S5.5.4-RST',
    'ENGINEERING_IT',
    'REST API & OpenAPI',
    'រចនា REST API',
    ['restful api', 'openapi', 'swagger', 'api design', 'http apis'],
    ['រចនា api', 'សេវាកម្ម api'],
  ],
  [
    'graphql',
    'ESCO-S5.5.4-GQL',
    'ENGINEERING_IT',
    'GraphQL',
    'ប្រព័ន្ធ GraphQL',
    ['apollo graphql', 'graphql schema'],
    ['ប្រព័ន្ធ graphql'],
  ],
  [
    'docker',
    'ESCO-S5.6.1-DCK',
    'ENGINEERING_IT',
    'Docker & Containers',
    'ប្រព័ន្ធ Docker',
    ['docker compose', 'containerization', 'dockerfile'],
    ['ប្រព័ន្ធ container docker'],
  ],
  [
    'kubernetes',
    'ESCO-S5.6.1-K8S',
    'ENGINEERING_IT',
    'Kubernetes',
    'ប្រព័ន្ធ Kubernetes',
    ['k8s', 'helm', 'container orchestration'],
    ['ប្រព័ន្ធ kubernetes'],
  ],
  [
    'linux administration',
    'ESCO-S5.6.2-LNX',
    'ENGINEERING_IT',
    'Linux Administration',
    'គ្រប់គ្រងប្រព័ន្ធ Linux',
    ['ubuntu server', 'debian', 'bash scripting', 'shell scripting', 'systemd'],
    ['គ្រប់គ្រងប្រព័ន្ធ linux', 'ម៉ាស៊ីនមេ linux'],
  ],
  [
    'ci/cd',
    'ESCO-S5.6.3-CIC',
    'ENGINEERING_IT',
    'CI/CD Automation',
    'ប្រព័ន្ធ CI/CD',
    ['github actions', 'gitlab ci', 'jenkins', 'devops pipeline'],
    ['ស្វ័យប្រវត្តិកម្ម ci/cd'],
  ],
  [
    'git',
    'ESCO-S5.5.0-GIT',
    'ENGINEERING_IT',
    'Git Version Control',
    'គ្រប់គ្រងកូដ Git',
    ['github', 'gitlab', 'version control'],
    ['គ្រប់គ្រងកូដ git'],
  ],
  [
    'python',
    'ESCO-S5.5.1-PY',
    'ENGINEERING_IT',
    'Python',
    'ភាសាកូដ Python',
    ['python3', 'fastapi', 'django', 'pandas'],
    ['ភាសាកូដ python'],
  ],
  [
    'java',
    'ESCO-S5.5.1-JAV',
    'ENGINEERING_IT',
    'Java / Spring Boot',
    'ភាសាកូដ Java',
    ['spring boot', 'jvm', 'kotlin'],
    ['ភាសាកូដ java'],
  ],
  [
    'c# .net',
    'ESCO-S5.5.1-NET',
    'ENGINEERING_IT',
    'C# / .NET',
    'ភាសាកូដ C# .NET',
    ['csharp', 'dotnet', 'asp.net core'],
    ['ភាសាកូដ c#'],
  ],
  [
    'golang',
    'ESCO-S5.5.1-GO',
    'ENGINEERING_IT',
    'Go (Golang)',
    'ភាសាកូដ Go',
    ['go programming', 'gin framework'],
    ['ភាសាកូដ golang'],
  ],
  [
    'php laravel',
    'ESCO-S5.5.1-PHP',
    'ENGINEERING_IT',
    'PHP / Laravel',
    'ភាសាកូដ PHP Laravel',
    ['php', 'laravel', 'symfony'],
    ['ភាសាកូដ php'],
  ],
  [
    'playwright',
    'ESCO-S5.7.1-PLW',
    'ENGINEERING_IT',
    'Playwright E2E Testing',
    'តេស្តស្វ័យប្រវត្តិ Playwright',
    ['e2e testing', 'cypress', 'selenium', 'automated ui testing'],
    ['តេស្តស្វ័យប្រវត្តិ'],
  ],
  [
    'unit testing',
    'ESCO-S5.7.1-TST',
    'ENGINEERING_IT',
    'Unit & Integration Testing',
    'ការធ្វើតេស្តកម្មវិធី',
    ['vitest', 'jest', 'tdd', 'automated testing', 'software qa'],
    ['ការធ្វើតេស្តកម្មវិធី', 'តេស្តកូដ'],
  ],
  [
    'cybersecurity',
    'ESCO-S5.8.1-SEC',
    'ENGINEERING_IT',
    'Cybersecurity & OWASP',
    'សុវត្ថិភាពព័ត៌មាន',
    ['owasp', 'application security', 'infosec', 'penetration testing', 'oauth2', 'jwt'],
    ['សុវត្ថិភាពព័ត៌មាន', 'សន្តិសុខសាយប័រ'],
  ],
  [
    'row-level security',
    'ESCO-S5.8.2-RLS',
    'ENGINEERING_IT',
    'Row-Level Security & Multi-Tenancy',
    'សុវត្ថិភាពទិន្នន័យពហុអតិថិជន',
    ['rls', 'multi-tenant', 'tenant isolation', 'rbac'],
    ['សុវត្ថិភាពទិន្នន័យ rls'],
  ],
  [
    'cloud infrastructure',
    'ESCO-S5.6.4-CLD',
    'ENGINEERING_IT',
    'Cloud Infrastructure',
    'ហេដ្ឋារចនាសម្ព័ន្ធ Cloud',
    ['aws', 'gcp', 'azure', 'cloudflare r2', 'railway', 'vercel', 'terraform'],
    ['ហេដ្ឋារចនាសម្ព័ន្ធ cloud', 'ប្រព័ន្ធពពក'],
  ],
  [
    'machine learning and nlp',
    'ESCO-S5.9.1-ML',
    'ENGINEERING_IT',
    'Machine Learning / NLP / ONNX',
    'បញ្ញាសិប្បនិម្មិតនិង NLP',
    ['onnx', 'nlp', 'embeddings', 'pytorch', 'scikit-learn', 'information retrieval'],
    ['បញ្ញាសិប្បនិម្មិត', 'ដំណើរការភាសាធម្មជាតិ'],
  ],
  [
    'network administration',
    'ESCO-S5.6.5-NET',
    'ENGINEERING_IT',
    'Network Administration',
    'គ្រប់គ្រងបណ្តាញ',
    ['mikrotik', 'cisco', 'ccna', 'lan/wan', 'vpn', 'firewall'],
    ['គ្រប់គ្រងបណ្តាញ', 'ជាងបណ្តាញអ៊ីនធឺណិត'],
  ],
  [
    'it support',
    'ESCO-S5.6.6-SUP',
    'ENGINEERING_IT',
    'IT Helpdesk & Technical Support',
    'ជំនួយការព័ត៌មានវិទ្យា',
    ['helpdesk', 'desktop support', 'hardware troubleshooting', 'system support'],
    ['ជំនួយការព័ត៌មានវិទ្យា', 'ជួសជុលកុំព្យូទ័រ'],
  ],

  // =========================================================================
  // 3. HR / PAYROLL / CAMBODIAN LABOR LAW (26 skills)
  // =========================================================================
  [
    'cambodia labor law',
    'ESCO-S4.2.1-CLL',
    'HR_PAYROLL_LABOR_LAW',
    'Cambodia Labor Law',
    'ច្បាប់ការងារកម្ពុជា',
    ['cambodian labour law', 'cambodian labor law', 'labor law compliance', 'employment law'],
    ['ច្បាប់ការងារកម្ពុជា', 'ច្បាប់ការងារ'],
  ],
  [
    'nssf',
    'ESCO-S4.2.2-NSSF',
    'HR_PAYROLL_LABOR_LAW',
    'NSSF Compliance',
    'បេឡាជាតិសន្តិសុខសង្គម (ប.ស.ស)',
    ['national social security fund', 'nssf filing', 'nssf registration', 'social security'],
    ['ប.ស.ស', 'បេឡាជាតិសន្តិសុខសង្គម', 'ប.ស.ស.'],
  ],
  [
    'gdt tax on salary',
    'ESCO-S4.1.2-TOS',
    'HR_PAYROLL_LABOR_LAW',
    'GDT Tax on Salary (ToS)',
    'ពន្ធលើប្រាក់បៀវត្ស (អគ្គនាយកដ្ឋានពន្ធដារ)',
    ['tax on salary', 'tos', 'gdt e-filing', 'fringe benefit tax', 'fbt', 'salary tax'],
    ['ពន្ធលើប្រាក់បៀវត្ស', 'អគ្គនាយកដ្ឋានពន្ធដារ', 'ពន្ធប្រាក់ខែ'],
  ],
  [
    'prakas 443',
    'ESCO-S4.2.1-P443',
    'HR_PAYROLL_LABOR_LAW',
    'Prakas 443 Seniority Indemnity',
    'ប្រកាស ៤៤៣ (ប្រាក់បំណាច់អតីតភាព)',
    ['seniority indemnity', 'prakas no 443', 'back-pay seniority', 'udc seniority'],
    ['ប្រកាស ៤៤៣', 'ប្រាក់បំណាច់អតីតភាពការងារ', 'អតីតភាពការងារ'],
  ],
  [
    'payroll',
    'ESCO-S4.1.1-PAY',
    'HR_PAYROLL_LABOR_LAW',
    'Payroll Processing',
    'គណនាប្រាក់បៀវត្ស',
    ['payroll processing', 'payroll administration', 'salary calculation', 'payslip'],
    ['គណនាប្រាក់បៀវត្ស', 'បើកប្រាក់ខែ', 'គ្រប់គ្រងប្រាក់បៀវត្ស'],
  ],
  [
    'hris',
    'ESCO-S4.2.3-HRIS',
    'HR_PAYROLL_LABOR_LAW',
    'HRIS / HRMS Systems',
    'ប្រព័ន្ធគ្រប់គ្រងធនធានមនុស្ស',
    ['hrms', 'human resource information system', 'workday', 'bamboohr', 'sap successfactors'],
    ['ប្រព័ន្ធគ្រប់គ្រងធនធានមនុស្ស', 'ប្រព័ន្ធ hr'],
  ],
  [
    'recruitment',
    'ESCO-S4.2.4-REC',
    'HR_PAYROLL_LABOR_LAW',
    'Recruitment & Talent Acquisition',
    'ជ្រើសរើសបុគ្គលិក',
    ['talent acquisition', 'sourcing', 'cv screening', 'interviewing', 'ats'],
    ['ជ្រើសរើសបុគ្គលិក', 'សម្ភាសន៍បុគ្គលិក'],
  ],
  [
    'onboarding and offboarding',
    'ESCO-S4.2.4-ONB',
    'HR_PAYROLL_LABOR_LAW',
    'Onboarding & Offboarding',
    'តម្រង់ទិសបុគ្គលិកថ្មី',
    ['employee onboarding', 'induction', 'exit interview', 'offboarding'],
    ['តម្រង់ទិសបុគ្គលិកថ្មី', 'ការចូលនិងចេញការងារ'],
  ],
  [
    'employee relations',
    'ESCO-S4.2.5-ER',
    'HR_PAYROLL_LABOR_LAW',
    'Employee Relations',
    'ទំនាក់ទំនងបុគ្គលិក',
    ['staff engagement', 'workplace mediation', 'conflict resolution'],
    ['ទំនាក់ទំនងបុគ្គលិក', 'ដោះស្រាយវិវាទការងារ'],
  ],
  [
    'performance management',
    'ESCO-S4.2.6-PM',
    'HR_PAYROLL_LABOR_LAW',
    'Performance Management',
    'វាយតម្លៃសមិទ្ធផលការងារ',
    ['kpi appraisal', 'okr', 'annual review', 'performance evaluation'],
    ['វាយតម្លៃសមិទ្ធផលការងារ', 'វាយតម្លៃបុគ្គលិក'],
  ],
  [
    'compensation and benefits',
    'ESCO-S4.1.3-CNB',
    'HR_PAYROLL_LABOR_LAW',
    'Compensation & Benefits (C&B)',
    'ប្រាក់បៀវត្សនិងអត្ថប្រយោជន៍',
    ['c&b', 'total rewards', 'salary grading', 'benefits administration'],
    ['ប្រាក់បៀវត្សនិងអត្ថប្រយោជន៍', 'គោលនយោបាយប្រាក់ខែ'],
  ],
  [
    'training and development',
    'ESCO-S4.2.7-LND',
    'HR_PAYROLL_LABOR_LAW',
    'Training & Development (L&D)',
    'បណ្តុះបណ្តាលនិងអភិវឌ្ឍន៍',
    ['l&d', 'learning and development', 'capacity building', 'training needs analysis'],
    ['បណ្តុះបណ្តាលនិងអភិវឌ្ឍន៍', 'បណ្តុះបណ្តាលបុគ្គលិក'],
  ],
  [
    'attendance and biometric timekeeping',
    'ESCO-S4.2.8-ATT',
    'HR_PAYROLL_LABOR_LAW',
    'Attendance & Biometric Timekeeping',
    'គ្រប់គ្រងវត្តមាន',
    ['timekeeping', 'zkteco', 'biometric attendance', 'overtime tracking', 'timesheet'],
    ['គ្រប់គ្រងវត្តមាន', 'ម៉ាស៊ីនស្កេនមេដៃ', 'តាមដានម៉ោងការងារ'],
  ],
  [
    'shift scheduling',
    'ESCO-S4.2.8-SHF',
    'HR_PAYROLL_LABOR_LAW',
    'Shift Scheduling & Rostering',
    'រៀបចំវេនការងារ',
    ['roster', 'rostering', 'shift planning', 'workforce scheduling'],
    ['រៀបចំវេនការងារ', 'តារាងវេនការងារ'],
  ],
  [
    'mlvt compliance',
    'ESCO-S4.2.1-MLVT',
    'HR_PAYROLL_LABOR_LAW',
    'MLVT & Labor Inspection Compliance',
    'អនុលោមភាពក្រសួងការងារ',
    ['mlvt', 'ministry of labor', 'labor inspection', 'lacms', 'enterprise registration'],
    ['ក្រសួងការងារ', 'អធិការកិច្ចការងារ', 'ប្រព័ន្ធ lacms'],
  ],
  [
    'employment contracts',
    'ESCO-S4.2.1-CTR',
    'HR_PAYROLL_LABOR_LAW',
    'Employment Contracts (UDC / FDC)',
    'កិច្ចសន្យាការងារ',
    ['udc', 'fdc', 'fixed duration contract', 'undetermined duration contract', 'probation'],
    ['កិច្ចសន្យាការងារ', 'កិច្ចសន្យាមានថិរវេលាកំណត់'],
  ],
  [
    'hr policy drafting',
    'ESCO-S4.2.9-POL',
    'HR_PAYROLL_LABOR_LAW',
    'HR Policy & Internal Regulations',
    'គោលនយោបាយធនធានមនុស្ស',
    ['internal regulations', 'employee handbook', 'hr compliance policy'],
    ['គោលនយោបាយធនធានមនុស្ស', 'បទបញ្ជាផ្ទៃក្នុង'],
  ],
  [
    'disciplinary handling',
    'ESCO-S4.2.5-DSC',
    'HR_PAYROLL_LABOR_LAW',
    'Disciplinary & Grievance Handling',
    'វិន័យការងារ',
    ['grievance management', 'warning letters', 'termination compliance'],
    ['វិន័យការងារ', 'ដោះស្រាយបណ្តឹងបុគ្គលិក'],
  ],
  [
    'workforce planning',
    'ESCO-S4.2.4-WFP',
    'HR_PAYROLL_LABOR_LAW',
    'Workforce & Headcount Planning',
    'ផែនការកម្លាំងពលកម្ម',
    ['headcount planning', 'manpower planning', 'succession planning'],
    ['ផែនការកម្លាំងពលកម្ម', 'រៀបចំចំនួនបុគ្គលិក'],
  ],
  [
    'leave administration',
    'ESCO-S4.2.8-LVE',
    'HR_PAYROLL_LABOR_LAW',
    'Leave Administration',
    'គ្រប់គ្រងច្បាប់ឈប់សម្រាក',
    ['annual leave', 'maternity leave', 'sick leave tracking'],
    ['គ្រប់គ្រងច្បាប់ឈប់សម្រាក', 'ច្បាប់សម្រាកប្រចាំឆ្នាំ'],
  ],
  [
    'foreign work permit',
    'ESCO-S4.2.1-FWP',
    'HR_PAYROLL_LABOR_LAW',
    'Foreign Work Permit & Quota (FWCMS)',
    'ប័ណ្ណការងារជនបរទេស',
    ['fwcms', 'expat visa', 'foreign quota', 'work book'],
    ['ប័ណ្ណការងារជនបរទេស', 'កូតាបុគ្គលិកបរទេស'],
  ],
  [
    'hr analytics',
    'ESCO-S4.2.3-HRA',
    'HR_PAYROLL_LABOR_LAW',
    'HR Analytics & Reporting',
    'វិភាគទិន្នន័យធនធានមនុស្ស',
    ['people analytics', 'turnover analysis', 'hr dashboards'],
    ['វិភាគទិន្នន័យធនធានមនុស្ស', 'របាយការណ៍ធនធានមនុស្ស'],
  ],
  [
    'final pay and severance',
    'ESCO-S4.1.1-FNP',
    'HR_PAYROLL_LABOR_LAW',
    'Final Pay & Severance Calculation',
    'គណនាប្រាក់បំណាច់បញ្ចប់កិច្ចសន្យា',
    ['severance calculation', 'final settlement', 'notice pay', '5% fdc severance'],
    ['គណនាប្រាក់បំណាច់បញ្ចប់កិច្ចសន្យា', 'ទូទាត់បញ្ចប់ការងារ'],
  ],
  [
    'occupational injury reporting',
    'ESCO-S4.2.2-OIR',
    'HR_PAYROLL_LABOR_LAW',
    'Occupational Injury & NSSF Claims',
    'របាយការណ៍គ្រោះថ្នាក់ការងារ',
    ['work injury claim', 'nssf occupational risk', 'incident reporting'],
    ['របាយការណ៍គ្រោះថ្នាក់ការងារ', 'ហានិភ័យការងារ'],
  ],
  [
    'union and shop steward relations',
    'ESCO-S4.2.5-UNN',
    'HR_PAYROLL_LABOR_LAW',
    'Union & Shop Steward Relations',
    'ទំនាក់ទំនងសហជីព',
    ['shop steward', 'collective bargaining', 'labor union'],
    ['សហជីព', 'ប្រតិភូបុគ្គលិក'],
  ],
  [
    'executive recruiting',
    'ESCO-S4.2.4-EXR',
    'HR_PAYROLL_LABOR_LAW',
    'Executive & Technical Recruiting',
    'ជ្រើសរើសថ្នាក់ដឹកនាំ',
    ['headhunting', 'technical recruiting', 'linkedin recruiter'],
    ['ជ្រើសរើសថ្នាក់ដឹកនាំ'],
  ],

  // =========================================================================
  // 4. FINANCE / ACCOUNTING (22 skills)
  // =========================================================================
  [
    'general accounting',
    'ESCO-S4.1.0-ACC',
    'FINANCE_ACCOUNTING',
    'General Accounting & Bookkeeping',
    'គណនេយ្យទូទៅ',
    ['accounting', 'bookkeeping', 'general ledger', 'journal entries', 'trial balance'],
    ['គណនេយ្យទូទៅ', 'គណនេយ្យ', 'កត់ត្រាបញ្ជីគណនេយ្យ'],
  ],
  [
    'financial reporting',
    'ESCO-S4.1.4-FRP',
    'FINANCE_ACCOUNTING',
    'Financial Reporting',
    'របាយការណ៍ហិរញ្ញវត្ថុ',
    ['financial statements', 'p&l', 'balance sheet', 'income statement', 'month-end close'],
    ['របាយការណ៍ហិរញ្ញវត្ថុ', 'បិទបញ្ជីប្រចាំខែ'],
  ],
  [
    'cifrs ifrs',
    'ESCO-S4.1.4-IFR',
    'FINANCE_ACCOUNTING',
    'CIFRS / IFRS Accounting Standards',
    'ស្តង់ដារគណនេយ្យ CIFRS',
    ['cifrs', 'ifrs', 'cifrs for smes', 'accounting standards', 'acca', 'cpa'],
    ['ស្តង់ដារគណនេយ្យ cifrs', 'ស្តង់ដារគណនេយ្យអន្តរជាតិ'],
  ],
  [
    'quickbooks',
    'ESCO-S4.1.5-QBK',
    'FINANCE_ACCOUNTING',
    'QuickBooks',
    'កម្មវិធី QuickBooks',
    ['quickbooks online', 'quickbooks desktop', 'qbo'],
    ['កម្មវិធី quickbooks'],
  ],
  [
    'xero',
    'ESCO-S4.1.5-XRO',
    'FINANCE_ACCOUNTING',
    'Xero Accounting',
    'កម្មវិធី Xero',
    ['xero cloud accounting'],
    ['កម្មវិធី xero'],
  ],
  [
    'erp accounting',
    'ESCO-S4.1.5-ERP',
    'FINANCE_ACCOUNTING',
    'ERP Accounting (SAP / Odoo)',
    'ប្រព័ន្ធគណនេយ្យ ERP',
    ['sap fico', 'odoo accounting', 'oracle netsuite', 'sage 50', 'peachtree'],
    ['ប្រព័ន្ធគណនេយ្យ erp', 'កម្មវិធី sap', 'កម្មវិធី odoo'],
  ],
  [
    'accounts payable',
    'ESCO-S4.1.6-AP',
    'FINANCE_ACCOUNTING',
    'Accounts Payable (AP)',
    'គណនីត្រូវសង',
    ['ap', 'vendor invoicing', 'supplier payments', 'payment vouchers'],
    ['គណនីត្រូវសង', 'ការទូទាត់វិក្កយបត្រ'],
  ],
  [
    'accounts receivable',
    'ESCO-S4.1.6-AR',
    'FINANCE_ACCOUNTING',
    'Accounts Receivable (AR)',
    'គណនីត្រូវទទួល',
    ['ar', 'billing', 'customer invoicing', 'collections', 'aging report'],
    ['គណនីត្រូវទទួល', 'ចេញវិក្កយបត្រ'],
  ],
  [
    'bank reconciliation',
    'ESCO-S4.1.6-BNK',
    'FINANCE_ACCOUNTING',
    'Bank Reconciliation',
    'ផ្ទៀងផ្ទាត់ធនាគារ',
    ['bank rec', 'cash reconciliation', 'aba bank reconciliation'],
    ['ផ្ទៀងផ្ទាត់ធនាគារ', 'ផ្ទៀងផ្ទាត់សាច់ប្រាក់'],
  ],
  [
    'vat and monthly tax filing',
    'ESCO-S4.1.2-VAT',
    'FINANCE_ACCOUNTING',
    'VAT & Monthly GDT Tax Filing',
    'ប្រកាសពន្ធប្រចាំខែ',
    ['vat', 'withholding tax', 'wht', 'monthly tax declaration', 'prepayment of tax on income'],
    ['ប្រកាសពន្ធប្រចាំខែ', 'ពន្ធលើតម្លៃបន្ថែម', 'ពន្ធកាត់ទុក'],
  ],
  [
    'annual tax on income',
    'ESCO-S4.1.2-TOI',
    'FINANCE_ACCOUNTING',
    'Annual Tax on Income (ToI)',
    'ពន្ធលើប្រាក់ចំណូលប្រចាំឆ្នាំ',
    ['toi', 'corporate income tax', 'annual tax filing', 'tax audit'],
    ['ពន្ធលើប្រាក់ចំណូលប្រចាំឆ្នាំ', 'ប្រកាសពន្ធប្រចាំឆ្នាំ'],
  ],
  [
    'budgeting and forecasting',
    'ESCO-S4.1.7-BDG',
    'FINANCE_ACCOUNTING',
    'Budgeting & Forecasting',
    'រៀបចំថវិកា',
    ['fp&a', 'variance analysis', 'financial planning', 'budget control'],
    ['រៀបចំថវិកា', 'ព្យាករណ៍ហិរញ្ញវត្ថុ'],
  ],
  [
    'cost accounting',
    'ESCO-S4.1.7-CST',
    'FINANCE_ACCOUNTING',
    'Cost Accounting',
    'គណនេយ្យថ្លៃដើម',
    ['manufacturing costing', 'cogs', 'inventory valuation', 'bom costing'],
    ['គណនេយ្យថ្លៃដើម', 'គណនាថ្លៃដើមផលិតផល'],
  ],
  [
    'internal audit',
    'ESCO-S4.1.8-AUD',
    'FINANCE_ACCOUNTING',
    'Internal Audit & Controls',
    'សវនកម្មផ្ទៃក្នុង',
    ['auditing', 'internal controls', 'sox', 'risk assessment'],
    ['សវនកម្មផ្ទៃក្នុង', 'ត្រួតពិនិត្យផ្ទៃក្នុង'],
  ],
  [
    'cash flow management',
    'ESCO-S4.1.7-CSH',
    'FINANCE_ACCOUNTING',
    'Cash Flow & Treasury Management',
    'គ្រប់គ្រងលំហូរសាច់ប្រាក់',
    ['treasury', 'working capital', 'liquidity planning'],
    ['គ្រប់គ្រងលំហូរសាច់ប្រាក់'],
  ],
  [
    'petty cash administration',
    'ESCO-S4.1.6-PTY',
    'FINANCE_ACCOUNTING',
    'Petty Cash Administration',
    'គ្រប់គ្រងសាច់ប្រាក់បន្ទាប់បន្សំ',
    ['petty cash', 'cashiering', 'expense reimbursement'],
    ['គ្រប់គ្រងសាច់ប្រាក់បន្ទាប់បន្សំ', 'បេឡាធិការ'],
  ],
  [
    'fixed asset management',
    'ESCO-S4.1.6-FXA',
    'FINANCE_ACCOUNTING',
    'Fixed Asset & Depreciation Tracking',
    'គ្រប់គ្រងទ្រព្យសកម្មរយៈពេលវែង',
    ['fixed assets', 'depreciation schedule', 'asset register'],
    ['គ្រប់គ្រងទ្រព្យសកម្មរយៈពេលវែង', 'រំលស់ទ្រព្យសកម្ម'],
  ],
  [
    'multi-currency accounting',
    'ESCO-S4.1.4-FX',
    'FINANCE_ACCOUNTING',
    'Multi-Currency Accounting (KHR/USD)',
    'គណនេយ្យពហុរូបិយប័ណ្ណ',
    ['khr usd', 'nbc exchange rate', 'foreign exchange accounting'],
    ['គណនេយ្យពហុរូបិយប័ណ្ណ', 'អត្រាប្តូរប្រាក់'],
  ],
  [
    'financial analysis',
    'ESCO-S4.1.7-FAN',
    'FINANCE_ACCOUNTING',
    'Financial Analysis & Modeling',
    'វិភាគហិរញ្ញវត្ថុ',
    ['financial modeling', 'ratio analysis', 'roi analysis'],
    ['វិភាគហិរញ្ញវត្ថុ'],
  ],
  [
    'excel',
    'ESCO-S5.2.1-XLS',
    'FINANCE_ACCOUNTING',
    'Microsoft Excel',
    'តារាង Excel',
    ['microsoft excel', 'xlsx', 'pivot tables', 'vlookup', 'xlookup', 'excel macros', 'vba'],
    ['តារាង excel', 'កម្មវិធី excel'],
  ],
  [
    'power bi',
    'ESCO-S5.2.2-PBI',
    'FINANCE_ACCOUNTING',
    'Power BI & Data Visualization',
    'វិភាគទិន្នន័យ Power BI',
    ['dax', 'tableau', 'looker studio', 'bi dashboards', 'data analytics'],
    ['វិភាគទិន្នន័យ power bi', 'របាយការណ៍វិភាគទិន្នន័យ'],
  ],
  [
    'credit control',
    'ESCO-S4.1.6-CRD',
    'FINANCE_ACCOUNTING',
    'Credit Control & Risk',
    'គ្រប់គ្រងឥណទាន',
    ['credit analysis', 'debt collection', 'customer credit limits'],
    ['គ្រប់គ្រងឥណទាន'],
  ],

  // =========================================================================
  // 5. OPERATIONS / SAFETY / QUALITY CONTROL (22 skills)
  // =========================================================================
  [
    'safety compliance',
    'ESCO-S4.6.1-OHS',
    'OPERATIONS_SAFETY_QC',
    'Safety Compliance & OHS/HSE',
    'សុវត្ថិភាពការងារ',
    ['ppe', 'ohs', 'hse', 'ehs', 'occupational health and safety', 'workplace safety'],
    ['សុវត្ថិភាពការងារ', 'សុវត្ថិភាពនិងសុខភាពការងារ'],
  ],
  [
    'quality control',
    'ESCO-S4.4.1-QC',
    'OPERATIONS_SAFETY_QC',
    'Quality Control (QC)',
    'ត្រួតពិនិត្យគុណភាព',
    ['qa/qc', 'qc inspection', 'defect inspection', 'incoming quality control', 'iqc'],
    ['ត្រួតពិនិត្យគុណភាព', 'ពិនិត្យគុណភាពផលិតផល'],
  ],
  [
    'quality assurance',
    'ESCO-S4.4.1-QA',
    'OPERATIONS_SAFETY_QC',
    'Quality Assurance (QA)',
    'ធានាគុណភាព',
    ['qms', 'quality management system', 'capa', 'quality audit'],
    ['ធានាគុណភាព', 'ប្រព័ន្ធគ្រប់គ្រងគុណភាព'],
  ],
  [
    'iso 9001',
    'ESCO-S4.4.2-9001',
    'OPERATIONS_SAFETY_QC',
    'ISO 9001 Quality Management',
    'ស្តង់ដារ ISO 9001',
    ['iso 9001:2015', 'iso internal auditor'],
    ['ស្តង់ដារ iso 9001'],
  ],
  [
    'iso 45001',
    'ESCO-S4.6.2-45001',
    'OPERATIONS_SAFETY_QC',
    'ISO 45001 Occupational Safety',
    'ស្តង់ដារសុវត្ថិភាព ISO 45001',
    ['ohsas 18001', 'safety management system'],
    ['ស្តង់ដារ iso 45001'],
  ],
  [
    'gmp',
    'ESCO-S4.4.3-GMP',
    'OPERATIONS_SAFETY_QC',
    'Good Manufacturing Practice (GMP)',
    'ការអនុវត្តផលិតកម្មល្អ GMP',
    ['good manufacturing practice', 'ghp'],
    ['ស្តង់ដារ gmp', 'ការអនុវត្តផលិតកម្មល្អ'],
  ],
  [
    'haccp',
    'ESCO-S4.4.3-HCP',
    'OPERATIONS_SAFETY_QC',
    'HACCP & Food/Product Safety',
    'ប្រព័ន្ធសុវត្ថិភាព HACCP',
    ['iso 22000', 'food safety management'],
    ['ស្តង់ដារ haccp', 'សុវត្ថិភាពចំណីអាហារ'],
  ],
  [
    'inventory',
    'ESCO-S4.7.1-INV',
    'OPERATIONS_SAFETY_QC',
    'Inventory & Stock Control',
    'គ្រប់គ្រងស្តុក',
    ['stock control', 'inventory management', 'cycle counting', 'fifo', 'stock reconciliation'],
    ['គ្រប់គ្រងស្តុក', 'ត្រួតពិនិត្យស្តុក'],
  ],
  [
    'warehouse management',
    'ESCO-S4.7.1-WMS',
    'OPERATIONS_SAFETY_QC',
    'Warehouse Management (WMS)',
    'គ្រប់គ្រងឃ្លាំង',
    ['wms', 'warehouse operations', 'receiving and dispatch', 'storekeeper'],
    ['គ្រប់គ្រងឃ្លាំង', 'អ្នកកាន់ឃ្លាំង'],
  ],
  [
    'supply chain management',
    'ESCO-S4.7.0-SCM',
    'OPERATIONS_SAFETY_QC',
    'Supply Chain Management',
    'គ្រប់គ្រងខ្សែសង្វាក់ផ្គត់ផ្គង់',
    ['scm', 'demand planning', 'supply planning'],
    ['គ្រប់គ្រងខ្សែសង្វាក់ផ្គត់ផ្គង់'],
  ],
  [
    'procurement',
    'ESCO-S4.7.2-PRC',
    'OPERATIONS_SAFETY_QC',
    'Procurement & Vendor Management',
    'លទ្ធកម្មនិងទិញទំនិញ',
    ['purchasing', 'vendor management', 'sourcing suppliers', 'rfq', 'purchase orders'],
    ['លទ្ធកម្ម', 'ទិញទំនិញ', 'គ្រប់គ្រងអ្នកផ្គត់ផ្គង់'],
  ],
  [
    'logistics and fleet',
    'ESCO-S4.7.3-LOG',
    'OPERATIONS_SAFETY_QC',
    'Logistics & Fleet Coordination',
    'ដឹកជញ្ជូននិងភស្តុភារ',
    ['logistics', 'fleet management', 'route planning', 'delivery dispatch'],
    ['ដឹកជញ្ជូន', 'ភស្តុភារ', 'គ្រប់គ្រងការដឹកជញ្ជូន'],
  ],
  [
    'root cause analysis',
    'ESCO-S4.4.4-RCA',
    'OPERATIONS_SAFETY_QC',
    'Root Cause Analysis (RCA)',
    'វិភាគមូលហេតុដើម',
    ['rca', '5 whys', 'fishbone diagram', 'fmea'],
    ['វិភាគមូលហេតុដើម'],
  ],
  [
    'six sigma',
    'ESCO-S4.4.4-6SG',
    'OPERATIONS_SAFETY_QC',
    'Six Sigma / Statistical Process Control',
    'វិធីសាស្ត្រ Six Sigma',
    ['dmaic', 'green belt', 'black belt', 'spc'],
    ['វិធីសាស្ត្រ six sigma'],
  ],
  [
    'fire safety',
    'ESCO-S4.6.3-FIR',
    'OPERATIONS_SAFETY_QC',
    'Fire Safety & Emergency Response',
    'សុវត្ថិភាពអគ្គិភ័យ',
    ['emergency response', 'fire drill', 'evacuation warden'],
    ['សុវត្ថិភាពអគ្គិភ័យ', 'បង្ការអគ្គិភ័យ'],
  ],
  [
    'first aid',
    'ESCO-S4.6.3-FAD',
    'OPERATIONS_SAFETY_QC',
    'First Aid & CPR',
    'សង្គ្រោះបឋម',
    ['cpr', 'workplace first aid'],
    ['សង្គ្រោះបឋម'],
  ],
  [
    'standard operating procedures',
    'ESCO-S4.3.3-SOP',
    'OPERATIONS_SAFETY_QC',
    'Standard Operating Procedures (SOP)',
    'នីតិវិធីប្រតិបត្តិការស្តង់ដារ',
    ['sop', 'work instructions', 'process documentation'],
    ['នីតិវិធីប្រតិបត្តិការស្តង់ដារ', 'សៀវភៅណែនាំការងារ'],
  ],
  [
    'material requirements planning',
    'ESCO-S4.7.1-MRP',
    'OPERATIONS_SAFETY_QC',
    'Material Requirements Planning (MRP)',
    'ផែនការសម្ភារៈផលិតកម្ម',
    ['mrp', 'bill of materials', 'bom management'],
    ['ផែនការសម្ភារៈ'],
  ],
  [
    'customs and import export',
    'ESCO-S4.7.4-CST',
    'OPERATIONS_SAFETY_QC',
    'Customs Clearance & Import/Export',
    'គយនិងនាំចេញនាំចូល',
    ['import export', 'customs clearance', 'incoterms', 'shipping documentation', 'gdce'],
    ['គយនិងដឹកជញ្ជូន', 'នាំចេញនាំចូល'],
  ],
  [
    'facility management',
    'ESCO-S4.5.2-FAC',
    'OPERATIONS_SAFETY_QC',
    'Facility & Site Management',
    'គ្រប់គ្រងអគារនិងបរិក្ខារ',
    ['building maintenance', 'site operations', 'utilities management'],
    ['គ្រប់គ្រងអគារនិងបរិក្ខារ'],
  ],
  [
    'environmental compliance',
    'ESCO-S4.6.4-ENV',
    'OPERATIONS_SAFETY_QC',
    'Waste & Environmental Compliance',
    'គ្រប់គ្រងកាកសំណល់និងបរិស្ថាន',
    ['waste management', 'iso 14001', 'environmental safety'],
    ['គ្រប់គ្រងកាកសំណល់', 'ការពារបរិស្ថាន'],
  ],
  [
    'operational reporting',
    'ESCO-S4.3.4-OPR',
    'OPERATIONS_SAFETY_QC',
    'KPI & Operational Reporting',
    'របាយការណ៍ប្រតិបត្តិការ',
    ['kpi tracking', 'oee', 'daily production report', 'operations dashboard'],
    ['របាយការណ៍ប្រតិបត្តិការ', 'តាមដាន kpi'],
  ],

  // =========================================================================
  // 6. SALES / ADMIN / COMMUNICATION & LANGUAGES (22 skills)
  // =========================================================================
  [
    'b2b sales',
    'ESCO-S3.1.1-B2B',
    'SALES_ADMIN',
    'B2B & Enterprise Sales',
    'ការលក់ B2B',
    ['sales', 'field sales', 'sales pipeline', 'territory sales', 'wholesale'],
    ['ការលក់', 'លក់ដុំ b2b', 'ផ្នែកលក់'],
  ],
  [
    'key account management',
    'ESCO-S3.1.2-KAM',
    'SALES_ADMIN',
    'Key Account Management',
    'គ្រប់គ្រងអតិថិជនសំខាន់',
    ['account management', 'client retention', 'kam'],
    ['គ្រប់គ្រងអតិថិជនសំខាន់', 'ថែរក្សាអតិថិជន'],
  ],
  [
    'customer service',
    'ESCO-S3.2.1-CSV',
    'SALES_ADMIN',
    'Customer Service & Support',
    'សេវាអតិថិជន',
    ['client support', 'call center', 'complaint handling', 'after-sales service'],
    ['សេវាអតិថិជន', 'បម្រើអតិថិជន'],
  ],
  [
    'crm systems',
    'ESCO-S3.1.3-CRM',
    'SALES_ADMIN',
    'CRM Systems',
    'ប្រព័ន្ធគ្រប់គ្រងអតិថិជន CRM',
    ['crm', 'salesforce', 'hubspot', 'odoo crm', 'zoho crm'],
    ['ប្រព័ន្ធ crm'],
  ],
  [
    'digital marketing',
    'ESCO-S3.3.1-DMK',
    'SALES_ADMIN',
    'Digital Marketing',
    'ទីផ្សារឌីជីថល',
    ['facebook ads', 'meta ads', 'google ads', 'seo', 'performance marketing'],
    ['ទីផ្សារឌីជីថល', 'ផ្សព្វផ្សាយតាមអ៊ីនធឺណិត'],
  ],
  [
    'social media management',
    'ESCO-S3.3.2-SMM',
    'SALES_ADMIN',
    'Social Media & Content Management',
    'គ្រប់គ្រងបណ្តាញសង្គម',
    ['social media', 'content creation', 'tiktok marketing', 'telegram channel'],
    ['គ្រប់គ្រងបណ្តាញសង្គម', 'បង្កើតមាតិកា'],
  ],
  [
    'office administration',
    'ESCO-S4.0.1-ADM',
    'SALES_ADMIN',
    'Office Administration',
    'រដ្ឋបាលការិយាល័យ',
    ['admin', 'administrative support', 'office management', 'general affairs'],
    ['រដ្ឋបាលការិយាល័យ', 'រដ្ឋបាល'],
  ],
  [
    'document control',
    'ESCO-S4.0.2-DOC',
    'SALES_ADMIN',
    'Document Control & Archiving',
    'គ្រប់គ្រងឯកសារ',
    ['filing', 'records management', 'documentation'],
    ['គ្រប់គ្រងឯកសារ', 'រៀបចំឯកសារ'],
  ],
  [
    'executive assistant',
    'ESCO-S4.0.3-EA',
    'SALES_ADMIN',
    'Executive Assistant & Coordination',
    'ជំនួយការប្រតិបត្តិ',
    ['personal assistant', 'secretary', 'calendar management', 'meeting minutes'],
    ['ជំនួយការប្រតិបត្តិ', 'លេខាធិការ'],
  ],
  [
    'reception and front desk',
    'ESCO-S4.0.4-RCP',
    'SALES_ADMIN',
    'Reception & Front Desk',
    'ទទួលភ្ញៀវ',
    ['receptionist', 'front desk', 'visitor management'],
    ['ទទួលភ្ញៀវ', 'បុគ្គលិកទទួលភ្ញៀវ'],
  ],
  [
    'event coordination',
    'ESCO-S4.0.5-EVT',
    'SALES_ADMIN',
    'Event & Meeting Coordination',
    'រៀបចំកម្មវិធី',
    ['event planning', 'event management', 'conference logistics'],
    ['រៀបចំកម្មវិធី'],
  ],
  [
    'contract administration',
    'ESCO-S4.0.6-CNT',
    'SALES_ADMIN',
    'Contract Administration',
    'គ្រប់គ្រងកិច្ចសន្យា',
    ['commercial contracts', 'sla management', 'vendor contracts'],
    ['គ្រប់គ្រងកិច្ចសន្យា'],
  ],
  [
    'negotiation',
    'ESCO-S1.2.1-NEG',
    'SALES_ADMIN',
    'Negotiation Skills',
    'ជំនាញចរចា',
    ['price negotiation', 'deal closing', 'supplier negotiation'],
    ['ជំនាញចរចា', 'ការចរចា'],
  ],
  [
    'business development',
    'ESCO-S3.1.4-BD',
    'SALES_ADMIN',
    'Business Development',
    'អភិវឌ្ឍន៍ធុរកិច្ច',
    ['market expansion', 'partnerships', 'lead generation'],
    ['អភិវឌ្ឍន៍ធុរកិច្ច'],
  ],
  [
    'retail operations',
    'ESCO-S3.4.1-RTL',
    'SALES_ADMIN',
    'Retail & Merchandising Operations',
    'គ្រប់គ្រងហាងលក់រាយ',
    ['merchandising', 'pos systems', 'store supervision', 'showroom sales'],
    ['គ្រប់គ្រងហាងលក់រាយ', 'លក់រាយ'],
  ],
  [
    'microsoft office',
    'ESCO-S5.2.0-MSO',
    'SALES_ADMIN',
    'Microsoft Office Suite',
    'កម្មវិធីការិយាល័យ MS Office',
    ['ms office', 'microsoft word', 'powerpoint', 'google workspace'],
    ['កម្មវិធីការិយាល័យ', 'ms office'],
  ],
  [
    'khmer unicode',
    'ESCO-S5.2.3-KMU',
    'SALES_ADMIN',
    'Khmer Unicode Typing',
    'យូនីកូដខ្មែរ',
    ['khmer typing', 'limon to unicode', 'khmer document formatting'],
    ['យូនីកូដខ្មែរ', 'វាយអក្សរខ្មែរ'],
  ],
  [
    'khmer',
    'ESCO-L1.1-KM',
    'SALES_ADMIN',
    'Khmer Language Fluency',
    'ភាសាខ្មែរ',
    ['khmer language', 'cambodian language', 'native khmer'],
    ['ភាសាខ្មែរ'],
  ],
  [
    'english',
    'ESCO-L1.1-EN',
    'SALES_ADMIN',
    'English Language Fluency',
    'ភាសាអង់គ្លេស',
    ['english language', 'business english', 'bilingual english'],
    ['ភាសាអង់គ្លេស'],
  ],
  [
    'chinese mandarin',
    'ESCO-L1.1-ZH',
    'SALES_ADMIN',
    'Chinese (Mandarin) Fluency',
    'ភាសាចិន',
    ['mandarin', 'chinese language', 'hsk'],
    ['ភាសាចិន'],
  ],
  [
    'project management',
    'ESCO-S4.9.1-PMO',
    'SALES_ADMIN',
    'Project Management',
    'គ្រប់គ្រងគម្រោង',
    ['agile', 'scrum', 'pmp', 'jira', 'project coordination'],
    ['គ្រប់គ្រងគម្រោង'],
  ],
  [
    'team leadership',
    'ESCO-S1.1.1-LDR',
    'SALES_ADMIN',
    'Team Leadership & Supervision',
    'ភាពជាអ្នកដឹកនាំ',
    ['people management', 'supervisory skills', 'coaching', 'team lead'],
    ['ភាពជាអ្នកដឹកនាំ', 'ដឹកនាំក្រុមការងារ'],
  ],
];

export const CURATED_CANONICAL_SKILLS: readonly CanonicalSkillNode[] =
  Object.freeze(
    CURATED_SKILL_SEEDS.map(
      ([
        canonical,
        escoCode,
        domainTag,
        labelEn,
        labelKm,
        aliasesEn,
        aliasesKm,
      ]) =>
        Object.freeze({
          canonical,
          escoCode,
          domainTag,
          labelEn,
          labelKm,
          aliasesEn: Object.freeze([...aliasesEn]),
          aliasesKm: Object.freeze([...aliasesKm]),
        }),
    ),
  );

type CompactEdgeSeed = readonly [
  sourceSkill: string,
  targetSkill: string,
  relationType: SkillGraphRelationType,
  transferWeight?: number,
];

/**
 * Curated 1-hop ESCO v1.2 + Cambodian Enterprise skill adjacency graph.
 * Semantics:
 * - `SYNONYM_OF` (1.00): bidirectional exact equivalence.
 * - `IMPLIES` (0.75): possessing `sourceSkill` strongly implies `targetSkill`.
 * - `PARENT_OF` (0.65): broader `sourceSkill` transfers partial capability to `targetSkill`.
 * - `ADJACENT_TO` (0.55): symmetric peer-skill adjacency (transferable with short ramp-up).
 */
const CURATED_EDGE_SEEDS: readonly CompactEdgeSeed[] = [
  // Workshop / Manufacturing
  ['tig welding', 'welding', 'IMPLIES', 0.75],
  ['mig welding', 'welding', 'IMPLIES', 0.75],
  ['tig welding', 'mig welding', 'ADJACENT_TO', 0.55],
  ['cnc', 'lathe and milling', 'ADJACENT_TO', 0.55],
  ['cnc', 'blueprint reading', 'IMPLIES', 0.75],
  ['cnc', 'machine calibration', 'ADJACENT_TO', 0.55],
  ['solidworks', 'autocad', 'ADJACENT_TO', 0.55],
  ['solidworks', 'blueprint reading', 'IMPLIES', 0.75],
  ['autocad', 'blueprint reading', 'IMPLIES', 0.75],
  ['predictive maintenance', 'preventive maintenance', 'IMPLIES', 0.75],
  ['preventive maintenance', 'mechanical maintenance', 'ADJACENT_TO', 0.55],
  ['mechanical maintenance', 'equipment troubleshooting', 'IMPLIES', 0.75],
  ['electrical maintenance', 'equipment troubleshooting', 'IMPLIES', 0.75],
  ['plc programming', 'electrical maintenance', 'IMPLIES', 0.75],
  ['hydraulics and pneumatics', 'mechanical maintenance', 'IMPLIES', 0.75],
  ['workshop supervision', 'assembly line supervision', 'ADJACENT_TO', 0.55],
  ['workshop supervision', 'safety compliance', 'IMPLIES', 0.75],
  ['workshop supervision', 'team leadership', 'IMPLIES', 0.75],
  ['workshop supervision', 'shift scheduling', 'ADJACENT_TO', 0.55],
  ['lean manufacturing', 'kaizen 5s', 'PARENT_OF', 0.65],
  ['kaizen 5s', 'lean manufacturing', 'IMPLIES', 0.75],
  ['production planning', 'material requirements planning', 'PARENT_OF', 0.65],
  ['production planning', 'inventory', 'ADJACENT_TO', 0.55],
  ['sheet metal fabrication', 'welding', 'ADJACENT_TO', 0.55],
  ['tool and die making', 'cnc', 'ADJACENT_TO', 0.55],
  ['forklift operation', 'warehouse management', 'ADJACENT_TO', 0.55],

  // Engineering / IT
  ['nestjs', 'typescript', 'IMPLIES', 0.75],
  ['nestjs', 'node.js', 'IMPLIES', 0.75],
  ['nestjs', 'rest api', 'IMPLIES', 0.75],
  ['nestjs', 'express.js', 'ADJACENT_TO', 0.55],
  ['express.js', 'node.js', 'IMPLIES', 0.75],
  ['typescript', 'javascript', 'IMPLIES', 0.75],
  ['next.js', 'react', 'IMPLIES', 0.75],
  ['next.js', 'typescript', 'ADJACENT_TO', 0.55],
  ['react', 'javascript', 'IMPLIES', 0.75],
  ['react', 'vue.js', 'ADJACENT_TO', 0.55],
  ['react', 'angular', 'ADJACENT_TO', 0.55],
  ['tailwind css', 'html and css', 'IMPLIES', 0.75],
  ['postgresql', 'sql', 'IMPLIES', 0.75],
  ['mysql', 'sql', 'IMPLIES', 0.75],
  ['postgresql', 'mysql', 'ADJACENT_TO', 0.55],
  ['prisma', 'sql', 'IMPLIES', 0.75],
  ['prisma', 'postgresql', 'ADJACENT_TO', 0.55],
  ['row-level security', 'postgresql', 'IMPLIES', 0.75],
  ['row-level security', 'cybersecurity', 'IMPLIES', 0.75],
  ['graphql', 'rest api', 'ADJACENT_TO', 0.55],
  ['kubernetes', 'docker', 'IMPLIES', 0.75],
  ['kubernetes', 'cloud infrastructure', 'IMPLIES', 0.75],
  ['docker', 'linux administration', 'ADJACENT_TO', 0.55],
  ['ci/cd', 'docker', 'ADJACENT_TO', 0.55],
  ['ci/cd', 'git', 'IMPLIES', 0.75],
  ['playwright', 'unit testing', 'IMPLIES', 0.75],
  ['network administration', 'linux administration', 'ADJACENT_TO', 0.55],
  ['network administration', 'it support', 'IMPLIES', 0.75],

  // HR / Payroll / Cambodian Labor Law
  ['prakas 443', 'cambodia labor law', 'IMPLIES', 0.75],
  ['prakas 443', 'final pay and severance', 'ADJACENT_TO', 0.55],
  ['nssf', 'cambodia labor law', 'IMPLIES', 0.75],
  ['nssf', 'payroll', 'ADJACENT_TO', 0.55],
  ['gdt tax on salary', 'payroll', 'IMPLIES', 0.75],
  ['gdt tax on salary', 'vat and monthly tax filing', 'ADJACENT_TO', 0.55],
  ['payroll', 'gdt tax on salary', 'PARENT_OF', 0.65],
  ['payroll', 'nssf', 'PARENT_OF', 0.65],
  ['payroll', 'compensation and benefits', 'ADJACENT_TO', 0.55],
  ['payroll', 'excel', 'IMPLIES', 0.75],
  ['mlvt compliance', 'cambodia labor law', 'IMPLIES', 0.75],
  ['employment contracts', 'cambodia labor law', 'IMPLIES', 0.75],
  ['foreign work permit', 'mlvt compliance', 'IMPLIES', 0.75],
  ['hr policy drafting', 'cambodia labor law', 'ADJACENT_TO', 0.55],
  ['disciplinary handling', 'employee relations', 'IMPLIES', 0.75],
  ['executive recruiting', 'recruitment', 'IMPLIES', 0.75],
  ['recruitment', 'onboarding and offboarding', 'ADJACENT_TO', 0.55],
  ['attendance and biometric timekeeping', 'shift scheduling', 'ADJACENT_TO', 0.55],
  ['attendance and biometric timekeeping', 'payroll', 'ADJACENT_TO', 0.55],
  ['occupational injury reporting', 'nssf', 'IMPLIES', 0.75],
  ['occupational injury reporting', 'safety compliance', 'ADJACENT_TO', 0.55],
  ['hr analytics', 'hris', 'ADJACENT_TO', 0.55],
  ['hr analytics', 'excel', 'IMPLIES', 0.75],

  // Finance / Accounting
  ['cifrs ifrs', 'financial reporting', 'IMPLIES', 0.75],
  ['cifrs ifrs', 'general accounting', 'IMPLIES', 0.75],
  ['financial reporting', 'general accounting', 'IMPLIES', 0.75],
  ['general accounting', 'accounts payable', 'PARENT_OF', 0.65],
  ['general accounting', 'accounts receivable', 'PARENT_OF', 0.65],
  ['general accounting', 'bank reconciliation', 'PARENT_OF', 0.65],
  ['quickbooks', 'xero', 'ADJACENT_TO', 0.55],
  ['quickbooks', 'erp accounting', 'ADJACENT_TO', 0.55],
  ['quickbooks', 'general accounting', 'IMPLIES', 0.75],
  ['xero', 'general accounting', 'IMPLIES', 0.75],
  ['erp accounting', 'general accounting', 'IMPLIES', 0.75],
  ['annual tax on income', 'vat and monthly tax filing', 'IMPLIES', 0.75],
  ['cost accounting', 'general accounting', 'IMPLIES', 0.75],
  ['budgeting and forecasting', 'financial analysis', 'IMPLIES', 0.75],
  ['power bi', 'excel', 'IMPLIES', 0.75],
  ['power bi', 'financial analysis', 'ADJACENT_TO', 0.55],
  ['internal audit', 'general accounting', 'IMPLIES', 0.75],
  ['multi-currency accounting', 'general accounting', 'IMPLIES', 0.75],

  // Operations / Safety / QC
  ['quality assurance', 'quality control', 'PARENT_OF', 0.65],
  ['iso 9001', 'quality assurance', 'IMPLIES', 0.75],
  ['iso 9001', 'quality control', 'IMPLIES', 0.75],
  ['iso 45001', 'safety compliance', 'IMPLIES', 0.75],
  ['gmp', 'quality control', 'IMPLIES', 0.75],
  ['haccp', 'gmp', 'ADJACENT_TO', 0.55],
  ['six sigma', 'root cause analysis', 'IMPLIES', 0.75],
  ['six sigma', 'lean manufacturing', 'ADJACENT_TO', 0.55],
  ['warehouse management', 'inventory', 'IMPLIES', 0.75],
  ['supply chain management', 'procurement', 'PARENT_OF', 0.65],
  ['supply chain management', 'inventory', 'PARENT_OF', 0.65],
  ['supply chain management', 'logistics and fleet', 'PARENT_OF', 0.65],
  ['customs and import export', 'logistics and fleet', 'ADJACENT_TO', 0.55],
  ['fire safety', 'safety compliance', 'IMPLIES', 0.75],
  ['first aid', 'safety compliance', 'ADJACENT_TO', 0.55],

  // Sales / Admin
  ['key account management', 'b2b sales', 'IMPLIES', 0.75],
  ['business development', 'b2b sales', 'ADJACENT_TO', 0.55],
  ['b2b sales', 'negotiation', 'IMPLIES', 0.75],
  ['b2b sales', 'crm systems', 'ADJACENT_TO', 0.55],
  ['social media management', 'digital marketing', 'ADJACENT_TO', 0.55],
  ['executive assistant', 'office administration', 'IMPLIES', 0.75],
  ['office administration', 'document control', 'PARENT_OF', 0.65],
  ['office administration', 'microsoft office', 'IMPLIES', 0.75],
  ['excel', 'microsoft office', 'IMPLIES', 0.75],
  ['khmer unicode', 'khmer', 'IMPLIES', 0.75],
  ['project management', 'team leadership', 'ADJACENT_TO', 0.55],
];

@Injectable()
export class BilingualSkillGraphService {
  private readonly canonicalMap = new Map<string, CanonicalSkillNode>();
  private readonly aliasToCanonical = new Map<string, string>();
  private readonly canonicalToTerms = new Map<string, Set<string>>();
  private readonly baseEdges: NormalizedSkillGraphEdge[] = [];

  constructor() {
    for (const node of CURATED_CANONICAL_SKILLS) {
      const canonical = normalizeSkillKey(node.canonical);
      this.canonicalMap.set(canonical, node);

      const terms = new Set<string>([canonical]);
      const addAlias = (raw: string) => {
        const norm = normalizeSkillKey(raw);
        if (!norm || DANGEROUS_KEYS.has(norm)) return;
        terms.add(norm);
        if (!this.aliasToCanonical.has(norm)) {
          this.aliasToCanonical.set(norm, canonical);
        }
      };

      addAlias(node.labelEn);
      addAlias(node.labelKm);
      for (const en of node.aliasesEn) addAlias(en);
      for (const km of node.aliasesKm) addAlias(km);

      this.aliasToCanonical.set(canonical, canonical);
      this.canonicalToTerms.set(canonical, terms);
    }

    for (const [src, tgt, rel, weight] of CURATED_EDGE_SEEDS) {
      const sourceSkill = this.resolveCanonicalSkill(src);
      const targetSkill = this.resolveCanonicalSkill(tgt);
      const transferWeight = coerceWeight(weight, RELATION_DEFAULT_WEIGHTS[rel]);
      this.baseEdges.push({
        sourceSkill,
        targetSkill,
        relationType: rel,
        transferWeight,
        domainTag:
          this.canonicalMap.get(sourceSkill)?.domainTag ?? 'CUSTOM',
      });
    }
  }

  getCuratedSkillCount(): number {
    return this.canonicalMap.size;
  }

  getCuratedSkills(): readonly CanonicalSkillNode[] {
    return CURATED_CANONICAL_SKILLS;
  }

  resolveCanonicalSkill(
    rawSkill: string,
    extraAliasMap?: Map<string, string>,
  ): string {
    const norm = normalizeSkillKey(rawSkill);
    if (!norm || DANGEROUS_KEYS.has(norm)) {
      return '';
    }
    return (
      extraAliasMap?.get(norm) ??
      this.aliasToCanonical.get(norm) ??
      norm
    );
  }

  /**
   * Matches CV text and structured sections against required and knockout skills
   * using direct hits, bilingual EN↔KM alias equivalence, and 1-hop ESCO + tenant
   * skill-graph adjacency inference.
   *
   * Compliance rule: Knockout skills require a direct match, alias match, or
   * `SYNONYM_OF` edge (`weight >= 0.95`) to pass — weak adjacent inferences never
   * silently bypass a mandatory knockout gate.
   */
  matchSkillsWithGraph(
    cvText: string,
    sections: Partial<Record<SkillEvidenceSectionKey, string>> | undefined,
    requiredSkills: readonly string[],
    knockoutSkills: readonly string[] = [],
    customEdges: readonly SkillGraphEdgeInput[] = [],
  ): SkillGraphMatchResult {
    const extraAliasMap = new Map<string, string>();
    const extraCanonicalTerms = new Map<string, Set<string>>();
    const mergedEdges = this.buildMergedEdgeMap(
      customEdges,
      extraAliasMap,
      extraCanonicalTerms,
    );

    const { positiveSections: normalizedSections, negatedCombined } =
      this.normalizeSectionTexts(cvText, sections);

    // 1. Detect all canonical skills present in the CV (from curated graph + custom edges + required/knockout)
    const detectedEvidence = new Map<
      string,
      { matchedTerm: string; section: SkillEvidenceSectionKey; isDirectCanonical: boolean }
    >();

    const allCandidateCanonicals = new Set<string>(this.canonicalToTerms.keys());
    for (const key of extraCanonicalTerms.keys()) {
      allCandidateCanonicals.add(key);
    }

    const boundedRequired = requiredSkills
      .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
      .slice(0, MAX_REQUIRED_SKILLS);
    const boundedKnockouts = knockoutSkills
      .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
      .slice(0, MAX_REQUIRED_SKILLS);

    for (const raw of [...boundedRequired, ...boundedKnockouts]) {
      const canonical = this.resolveCanonicalSkill(raw, extraAliasMap);
      if (canonical) {
        allCandidateCanonicals.add(canonical);
      }
    }

    for (const canonical of allCandidateCanonicals) {
      const terms = new Set<string>([canonical]);
      const baseTerms = this.canonicalToTerms.get(canonical);
      if (baseTerms) {
        for (const t of baseTerms) terms.add(t);
      }
      const extraTerms = extraCanonicalTerms.get(canonical);
      if (extraTerms) {
        for (const t of extraTerms) terms.add(t);
      }

      // Check canonical label first so direct match takes precedence over alias
      const canonicalHit = this.findTermAcrossSections(
        canonical,
        normalizedSections,
      );
      if (canonicalHit) {
        detectedEvidence.set(canonical, {
          matchedTerm: canonical,
          section: canonicalHit,
          isDirectCanonical: true,
        });
        continue;
      }

      for (const term of terms) {
        if (term === canonical) continue;
        const hitSection = this.findTermAcrossSections(term, normalizedSections);
        if (hitSection) {
          detectedEvidence.set(canonical, {
            matchedTerm: term,
            section: hitSection,
            isDirectCanonical: false,
          });
          break;
        }
      }
    }

    // Build reverse lookup: targetSkill -> incoming edges (evidenceSource -> targetRequired)
    const incomingByTarget = new Map<string, NormalizedSkillGraphEdge[]>();
    for (const edge of mergedEdges) {
      const list = incomingByTarget.get(edge.targetSkill) ?? [];
      list.push(edge);
      incomingByTarget.set(edge.targetSkill, list);
    }

    const directMatches: DirectSkillMatch[] = [];
    const aliasMatches: AliasSkillMatch[] = [];
    const adjacentInferences: AdjacentSkillInference[] = [];
    const missingSkills: string[] = [];

    const seenRequiredCanonicals = new Set<string>();
    const evaluatedRequired: Array<{ raw: string; canonical: string }> = [];

    for (const raw of boundedRequired) {
      const normRaw = normalizeSkillKey(raw);
      const canonical = this.resolveCanonicalSkill(raw, extraAliasMap);
      if (!normRaw || !canonical || seenRequiredCanonicals.has(canonical)) {
        continue;
      }
      seenRequiredCanonicals.add(canonical);
      evaluatedRequired.push({ raw: raw.trim(), canonical });
    }

    let totalCredit = 0;
    let directAndAliasCount = 0;

    for (const { raw, canonical } of evaluatedRequired) {
      const normRaw = normalizeSkillKey(raw);

      // Direct check on exact requested surface form first
      const exactRawHit = this.findTermAcrossSections(
        normRaw,
        normalizedSections,
      );
      if (exactRawHit) {
        directMatches.push({
          requiredSkill: raw,
          canonicalSkill: canonical,
          matchedTerm: normRaw,
          creditWeight: 1,
          section: exactRawHit,
        });
        totalCredit += 1;
        directAndAliasCount += 1;
        continue;
      }

      // Exact canonical / bilingual alias match (e.g. required "NSSF" matched via "ប.ស.ស")
      const canonicalEvidence = detectedEvidence.get(canonical);
      if (canonicalEvidence) {
        aliasMatches.push({
          requiredSkill: raw,
          canonicalSkill: canonical,
          matchedAlias: canonicalEvidence.matchedTerm,
          relationType: 'SYNONYM_OF',
          creditWeight: 1,
          section: canonicalEvidence.section,
        });
        totalCredit += 1;
        directAndAliasCount += 1;
        continue;
      }

      // If candidate explicitly disclaimed this required skill (and has no positive mention),
      // do not override their explicit negation with 1-hop graph adjacency inference.
      if (
        negatedCombined &&
        this.isSkillMentionedInText(
          normRaw,
          canonical,
          negatedCombined,
          extraCanonicalTerms,
        )
      ) {
        missingSkills.push(raw);
        continue;
      }

      // 1-hop graph edge match (SYNONYM_OF / IMPLIES / PARENT_OF / ADJACENT_TO)
      const incoming = incomingByTarget.get(canonical) ?? [];
      let bestEdge: {
        edge: NormalizedSkillGraphEdge;
        evidence: { matchedTerm: string; section: SkillEvidenceSectionKey };
      } | null = null;

      for (const edge of incoming) {
        const evidence = detectedEvidence.get(edge.sourceSkill);
        if (!evidence) continue;
        if (
          !bestEdge ||
          edge.transferWeight > bestEdge.edge.transferWeight
        ) {
          bestEdge = { edge, evidence };
        }
      }

      if (bestEdge) {
        if (bestEdge.edge.relationType === 'SYNONYM_OF') {
          aliasMatches.push({
            requiredSkill: raw,
            canonicalSkill: canonical,
            matchedAlias: bestEdge.evidence.matchedTerm,
            relationType: 'SYNONYM_OF',
            creditWeight: bestEdge.edge.transferWeight,
            section: bestEdge.evidence.section,
          });
          totalCredit += bestEdge.edge.transferWeight;
          directAndAliasCount += 1;
        } else {
          adjacentInferences.push({
            requiredSkill: raw,
            matchedVia: bestEdge.edge.sourceSkill,
            matchedEvidenceSkill: bestEdge.evidence.matchedTerm,
            relationType: bestEdge.edge.relationType,
            creditWeight: bestEdge.edge.transferWeight,
            section: bestEdge.evidence.section,
          });
          totalCredit += bestEdge.edge.transferWeight;
        }
      } else {
        missingSkills.push(raw);
      }
    }

    // Evaluate knockout skills strictly (direct, bilingual alias, or SYNONYM_OF >= 0.95 only)
    const missingKnockoutSkills: string[] = [];
    const seenKnockouts = new Set<string>();
    for (const rawKnockout of boundedKnockouts) {
      const normRaw = normalizeSkillKey(rawKnockout);
      const canonical = this.resolveCanonicalSkill(rawKnockout, extraAliasMap);
      if (!normRaw || !canonical || seenKnockouts.has(canonical)) {
        continue;
      }
      seenKnockouts.add(canonical);

      const directHit = this.findTermAcrossSections(normRaw, normalizedSections);
      if (directHit || detectedEvidence.has(canonical)) {
        continue;
      }

      const synonymSatisfied = (incomingByTarget.get(canonical) ?? []).some(
        (edge) =>
          edge.relationType === 'SYNONYM_OF' &&
          edge.transferWeight >= 0.95 &&
          detectedEvidence.has(edge.sourceSkill),
      );
      if (!synonymSatisfied) {
        missingKnockoutSkills.push(rawKnockout.trim());
      }
    }

    const expandedQueryTerms = this.buildExpandedQueryTerms(
      [...boundedRequired, ...boundedKnockouts],
      extraAliasMap,
      extraCanonicalTerms,
      incomingByTarget,
    );

    const denominator = evaluatedRequired.length;
    const weightedCoverageRatio =
      denominator > 0
        ? Number(Math.min(1, totalCredit / denominator).toFixed(4))
        : 1;
    const directAndAliasCoverageRatio =
      denominator > 0
        ? Number(Math.min(1, directAndAliasCount / denominator).toFixed(4))
        : 1;

    return {
      directMatches,
      aliasMatches,
      adjacentInferences,
      missingSkills,
      missingKnockoutSkills,
      knockoutPassed: missingKnockoutSkills.length === 0,
      weightedCoverageRatio,
      directAndAliasCoverageRatio,
      expandedQueryTerms,
      detectedCanonicalSkills: Array.from(detectedEvidence.keys()).sort(),
      scoringAdjacentMatches: adjacentInferences.map((inf) => ({
        skill: inf.requiredSkill,
        creditWeight: inf.creditWeight,
        matchedVia: inf.matchedVia,
        section: inf.section,
      })),
    };
  }

  /**
   * Expands a list of English or Khmer job skills into deduplicated bilingual
   * EN + KM query terms (canonical names, Khmer/English aliases, and 1-hop related
   * skills) for BM25+ lexical recall enhancement.
   */
  expandBilingualQueryTerms(
    skills: readonly string[],
    customEdges: readonly SkillGraphEdgeInput[] = [],
  ): string[] {
    const extraAliasMap = new Map<string, string>();
    const extraCanonicalTerms = new Map<string, Set<string>>();
    const mergedEdges = this.buildMergedEdgeMap(
      customEdges,
      extraAliasMap,
      extraCanonicalTerms,
    );
    const incomingByTarget = new Map<string, NormalizedSkillGraphEdge[]>();
    for (const edge of mergedEdges) {
      const list = incomingByTarget.get(edge.targetSkill) ?? [];
      list.push(edge);
      incomingByTarget.set(edge.targetSkill, list);
    }
    return this.buildExpandedQueryTerms(
      skills,
      extraAliasMap,
      extraCanonicalTerms,
      incomingByTarget,
    );
  }

  private buildExpandedQueryTerms(
    skills: readonly string[],
    extraAliasMap: Map<string, string>,
    extraCanonicalTerms: Map<string, Set<string>>,
    incomingByTarget: Map<string, NormalizedSkillGraphEdge[]>,
  ): string[] {
    const expanded = new Set<string>();
    const bounded = skills
      .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
      .slice(0, MAX_REQUIRED_SKILLS);

    for (const raw of bounded) {
      const normRaw = normalizeSkillKey(raw);
      if (normRaw) expanded.add(normRaw);

      const canonical = this.resolveCanonicalSkill(raw, extraAliasMap);
      if (!canonical) continue;
      expanded.add(canonical);

      const baseTerms = this.canonicalToTerms.get(canonical);
      if (baseTerms) {
        for (const t of baseTerms) expanded.add(t);
      }
      const extraTerms = extraCanonicalTerms.get(canonical);
      if (extraTerms) {
        for (const t of extraTerms) expanded.add(t);
      }

      // Include high-confidence 1-hop source skills so BM25+ rewards strong adjacent evidence
      const incoming = incomingByTarget.get(canonical) ?? [];
      for (const edge of incoming) {
        if (edge.transferWeight >= 0.65) {
          expanded.add(edge.sourceSkill);
          const sourceNode = this.canonicalMap.get(edge.sourceSkill);
          if (sourceNode) {
            const kmLabel = normalizeSkillKey(sourceNode.labelKm);
            if (kmLabel) expanded.add(kmLabel);
          }
        }
      }
    }

    return Array.from(expanded).sort();
  }

  private buildMergedEdgeMap(
    customEdges: readonly SkillGraphEdgeInput[],
    extraAliasMap: Map<string, string>,
    extraCanonicalTerms: Map<string, Set<string>>,
  ): NormalizedSkillGraphEdge[] {
    const edgeByKey = new Map<string, NormalizedSkillGraphEdge>();

    const registerEdge = (edge: NormalizedSkillGraphEdge) => {
      if (
        !edge.sourceSkill ||
        !edge.targetSkill ||
        edge.sourceSkill === edge.targetSkill
      ) {
        return;
      }
      const forwardKey = `${edge.sourceSkill}|${edge.targetSkill}|${edge.relationType}`;
      edgeByKey.set(forwardKey, edge);

      // SYNONYM_OF and ADJACENT_TO are symmetric relations
      if (
        edge.relationType === 'SYNONYM_OF' ||
        edge.relationType === 'ADJACENT_TO'
      ) {
        const reverseKey = `${edge.targetSkill}|${edge.sourceSkill}|${edge.relationType}`;
        if (!edgeByKey.has(reverseKey)) {
          edgeByKey.set(reverseKey, {
            ...edge,
            sourceSkill: edge.targetSkill,
            targetSkill: edge.sourceSkill,
          });
        }
      }
    };

    for (const edge of this.baseEdges) {
      registerEdge(edge);
    }

    const boundedCustom = Array.isArray(customEdges)
      ? customEdges.slice(0, MAX_CUSTOM_EDGES)
      : [];

    for (const rawEdge of boundedCustom) {
      if (!rawEdge || typeof rawEdge !== 'object') continue;
      const relationType = coerceRelationType(rawEdge.relationType);
      const sourceSkill = this.resolveCanonicalSkill(
        rawEdge.sourceSkill,
        extraAliasMap,
      );
      const targetSkill = this.resolveCanonicalSkill(
        rawEdge.targetSkill,
        extraAliasMap,
      );
      if (!sourceSkill || !targetSkill) continue;

      const transferWeight = coerceWeight(
        rawEdge.transferWeight,
        RELATION_DEFAULT_WEIGHTS[relationType],
      );

      // Register custom EN/KM aliases on sourceSkill so tenant-defined Khmer terminology resolves automatically
      const registerAliases = (
        owner: string,
        aliases: readonly string[] | null | undefined,
      ) => {
        if (!Array.isArray(aliases)) return;
        let termSet = extraCanonicalTerms.get(owner);
        if (!termSet) {
          termSet = new Set<string>([owner]);
          extraCanonicalTerms.set(owner, termSet);
        }
        for (const a of aliases.slice(0, 30)) {
          if (typeof a !== 'string') continue;
          const norm = normalizeSkillKey(a);
          if (!norm || DANGEROUS_KEYS.has(norm)) continue;
          termSet.add(norm);
          extraAliasMap.set(norm, owner);
        }
      };

      registerAliases(sourceSkill, rawEdge.aliasesEn);
      registerAliases(sourceSkill, rawEdge.aliasesKm);

      const forwardKey = `${sourceSkill}|${targetSkill}|${relationType}`;
      edgeByKey.set(forwardKey, {
        sourceSkill,
        targetSkill,
        relationType,
        transferWeight,
        domainTag: rawEdge.domainTag?.trim() || 'CUSTOM',
      });

      if (relationType === 'SYNONYM_OF' || relationType === 'ADJACENT_TO') {
        const reverseKey = `${targetSkill}|${sourceSkill}|${relationType}`;
        edgeByKey.set(reverseKey, {
          sourceSkill: targetSkill,
          targetSkill: sourceSkill,
          relationType,
          transferWeight,
          domainTag: rawEdge.domainTag?.trim() || 'CUSTOM',
        });
      }
    }

    return Array.from(edgeByKey.values());
  }

  private isSkillMentionedInText(
    normRaw: string,
    canonical: string,
    haystack: string,
    extraCanonicalTerms: Map<string, Set<string>>,
  ): boolean {
    if (findTermInText(haystack, normRaw) || findTermInText(haystack, canonical)) {
      return true;
    }
    const baseTerms = this.canonicalToTerms.get(canonical);
    if (baseTerms) {
      for (const term of baseTerms) {
        if (findTermInText(haystack, term)) return true;
      }
    }
    const extraTerms = extraCanonicalTerms.get(canonical);
    if (extraTerms) {
      for (const term of extraTerms) {
        if (findTermInText(haystack, term)) return true;
      }
    }
    return false;
  }

  private normalizeSectionTexts(
    cvText: string,
    sections?: Partial<Record<SkillEvidenceSectionKey, string>>,
  ): {
    positiveSections: Record<SkillEvidenceSectionKey, string>;
    negatedCombined: string;
  } {
    const fullPart = partitionNegatedClauses(cvText);
    const negatedChunks: string[] = [];
    if (fullPart.negatedText.trim()) {
      negatedChunks.push(fullPart.negatedText.toLowerCase());
    }

    const positiveSections: Record<SkillEvidenceSectionKey, string> = {
      SUMMARY: '',
      EXPERIENCE: '',
      EDUCATION: '',
      SKILLS: '',
      LANGUAGES: '',
      CONTACT: '',
      OTHER: '',
      FULL_TEXT: fullPart.positiveText.toLowerCase(),
    };

    if (sections && typeof sections === 'object') {
      for (const key of SECTION_SCAN_PRIORITY) {
        const val = sections[key];
        if (typeof val === 'string' && val.trim().length > 0) {
          const part = partitionNegatedClauses(val);
          positiveSections[key] = part.positiveText.toLowerCase();
          if (part.negatedText.trim()) {
            negatedChunks.push(part.negatedText.toLowerCase());
          }
        }
      }
    }
    return {
      positiveSections,
      negatedCombined: negatedChunks.join(' '),
    };
  }

  private findTermAcrossSections(
    term: string,
    normalizedSections: Record<SkillEvidenceSectionKey, string>,
  ): SkillEvidenceSectionKey | null {
    for (const key of SECTION_SCAN_PRIORITY) {
      if (normalizedSections[key] && findTermInText(normalizedSections[key], term)) {
        return key;
      }
    }
    if (
      normalizedSections.FULL_TEXT &&
      findTermInText(normalizedSections.FULL_TEXT, term)
    ) {
      return 'FULL_TEXT';
    }
    return null;
  }
}
