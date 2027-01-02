import { Injectable } from '@nestjs/common';

export type AtsStage =
  | 'APPLIED'
  | 'SCREENING'
  | 'SCREENED'
  | 'SHORTLISTED'
  | 'INTERVIEW'
  | 'OFFER'
  | 'HIRED'
  | 'REJECTED'
  | 'WITHDRAWN';

export interface StageTransitionResult {
  allowed: boolean;
  fromStage: AtsStage;
  toStage: AtsStage;
  reason: string;
}

export interface BlindScreenResult {
  scrubbedText: string;
  redactedCounts: {
    emails: number;
    phones: number;
    nationalIds: number;
    names: number;
    honorifics: number;
    ageHints: number;
    genders: number;
    addresses: number;
    photos: number;
    socialHandles?: number;
  };
  policyTag: 'BR-22';
}

export interface CandidatePiiFields {
  name?: string | null;
  email?: string | null;
  phone?: string | null;
  photo?: string | null;
  gender?: string | null;
  nationalId?: string | null;
  address?: string | null;
  fileName?: string | null;
  candidate_id?: string | null;
  anonymized_code?: string | null;
  raw?: string | null;
}

export interface BlindSafeCandidateView {
  name?: string | null;
  email?: string | null;
  phone?: string | null;
  fileName?: string | null;
  candidate_id?: string | null;
  anonymized_code?: string | null;
  raw?: string | null;
}

export interface BlindScreeningMaskResult {
  effectiveBlindMode: boolean;
  candidate: BlindSafeCandidateView | null;
  exportIdentity: {
    candidateName: string;
    email: string;
    phone: string;
  };
}

export interface CandidateConversionHandoff {
  applicationId: string;
  jobId: string;
  departmentId: string;
  proposedStartDate: string;
  targetModule: 'CORE_HR';
  action: 'RCT-03_CONVERT_CANDIDATE';
}

export interface ChannelApplicationEntry {
  sourceChannel: string;
  stage: AtsStage;
}

export interface ChannelAnalyticsSummary {
  channel: string;
  totalApplications: number;
  interviewedCount: number;
  hiredCount: number;
  rejectedCount: number;
  conversionRatePct: number;
}

const VALID_STAGE_TRANSITIONS: Record<AtsStage, readonly AtsStage[]> = {
  APPLIED: ['SCREENING', 'SCREENED', 'SHORTLISTED', 'REJECTED', 'WITHDRAWN'],
  SCREENING: ['SCREENED', 'SHORTLISTED', 'INTERVIEW', 'REJECTED', 'WITHDRAWN'],
  SCREENED: ['SHORTLISTED', 'INTERVIEW', 'REJECTED', 'WITHDRAWN'],
  SHORTLISTED: ['INTERVIEW', 'OFFER', 'REJECTED', 'WITHDRAWN'],
  INTERVIEW: ['OFFER', 'REJECTED', 'WITHDRAWN'],
  OFFER: ['HIRED', 'REJECTED', 'WITHDRAWN'],
  HIRED: [],
  REJECTED: [],
  WITHDRAWN: [],
};

const EMAIL_PATTERN = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;

/**
 * Hardened phone matcher:
 * - Cambodian international `+855` (ASCII or Khmer digits `០-៩`, optional `(0)` trunk)
 * - Cambodian local `0[1-9]\d` (9–10 digits, formatted or contiguous) & Khmer `០[១-៩][០-៩]`
 * - Structured international phones starting with `+CC` and separator formatting
 * - Explicitly labeled `Tel:/Phone:/Mobile:/HP:` formatted numbers
 * Avoids false-matching 8–10 digit ISO dates, years, or serial/certificate IDs.
 */
const PHONE_PATTERN =
  /(?:(?<![\w/-])\+855(?:[\s.-]?\(0\))?(?:[\s.-]?\d){7,9}(?!\d)|(?<![\w/-])\+៨៥៥(?:[\s.-]?\(០\))?(?:[\s.-]?[០-៩]){7,9}(?![០-៩])|(?<![\w/-])\+[1-9]\d{0,2}[\s.-]\(?\d{1,4}\)?[\s.-]\d{2,4}[\s.-]\d{3,4}(?!\d)|(?<![\w/-])(?:\(0[1-9]\d\)|0[1-9]\d)(?:[\s.-]\d{3}[\s.-]\d{3,4}|[\s.-]\d{6,7}|\d{6,7})(?!\d)|(?<![\w/-])០[១-៩][០-៩](?:[\s.-][០-៩]{3}[\s.-][០-៩]{3,4}|[\s.-][០-៩]{6,7}|[០-៩]{6,7})(?![០-៩])|(?<=\b(?:tel|phone|mobile|cell|hp)\s*[:#-]\s*)\(?\d{2,4}\)?[\s.-]\d{3,4}[\s.-]\d{3,4}(?!\d))/gi;

const NATIONAL_ID_PATTERN =
  /\b(?:NATIONAL\s+ID|NID|PASSPORT|ID(?:\s+NO\.?)?)\s*[:#-]?\s*[A-Z0-9-]{6,18}\b|អត្តសញ្ញាណប័ណ្ណ\s*[:៖-]?\s*[A-Z0-9-]{6,18}/gi;

const HONORIFIC_PATTERN = /(?:\b(?:Mr|Mrs|Ms|Miss|Dr|Prof)\.?|(?:លោកស្រី|លោក|កញ្ញា))/gi;

const AGE_HINT_PATTERN =
  /\b(?:age|dob|date of birth|born)\s*[:#-]?\s*(?:\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4}|[\d/\-.]{2,12})\b|ថ្ងៃខែឆ្នាំកំណើត\s*[:៖-]?\s*[^\n\r,]{2,30}/gi;

const GENDER_PATTERN =
  /\b(?:gender|sex)\s*[:#-]?\s*(?:male|female|non-binary|other|m|f)\b|ភេទ\s*[:៖-]?\s*(?:ប្រុស|ស្រី)/gi;

/**
 * Matches both explicitly labeled EN/KM addresses AND unlabeled Cambodian administrative
 * addresses (Sangkat / Khan / Phum / Khum / Street+# + Phnom Penh / provincial hubs).
 */
const ADDRESS_PATTERN =
  /(?:\b(?:(?:home|residential)\s+)?(?:address|addr)\s*[:#-]\s*[^\n\r]{4,140}|អាសយដ្ឋាន\s*[:៖-]\s*[^\n\r]{4,140}|(?:#\s*\d+[A-Za-z]?(?:\s*,?\s*(?:St\.?|Street)\s*\d+[A-Za-z]?)?[\s,]+)?\b(?:Sangkat|Khan|Phum|Khum|Srok)\s+[A-Za-z0-9'. -]{2,60}(?:,\s*(?:Sangkat|Khan|Phum|Khum|Srok|Phnom Penh|Siem Reap|Battambang|Sihanoukville|Kandal|Takhmau|Kampong Cham|Kampot|Takeo|Cambodia)[A-Za-z0-9'. -]{0,40})*|\b(?:#\s*\d+[A-Za-z]?,?\s*)?(?:St\.?|Street)\s+\d+[A-Za-z]?(?:,\s*[^\n\r,]{2,40}){0,2},\s*(?:Phnom Penh|Siem Reap|Battambang|Sihanoukville|Kandal|Takhmau)\b|(?:ផ្ទះលេខ|ផ្លូវលេខ|ភូមិ|ឃុំ|សង្កាត់|ខណ្ឌ)\s*[\u1780-\u17FF0-9០-៩A-Za-z./-]{2,40}(?:[\s,]+(?:ផ្ទះលេខ|ផ្លូវលេខ|ភូមិ|ឃុំ|សង្កាត់|ខណ្ឌ|ស្រុក|ខេត្ត|រាជធានីភ្នំពេញ|ភ្នំពេញ|សៀមរាប|បាត់ដំបង|កណ្តាល|ព្រះសីហនុ)[\u1780-\u17FF0-9០-៩A-Za-z./-]{0,40})*)/gi;

const PHOTO_PATTERN =
  /(?:data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=]+|\b(?:photo|avatar|headshot|portrait|picture|profile[_ -]?photo|avatar[_ -]?url)\s*[:#=-]?\s*(?:https?:\/\/\S+|[^\s,\n]+\.(?:png|jpe?g|webp|gif))\b)/gi;

/**
 * Matches LinkedIn profile URLs, GitHub profile URLs, Telegram links (`t.me/...`),
 * and standalone `@handle` handles (excluding scoped packages like `@nestjs/common`).
 */
const SOCIAL_HANDLE_PATTERN =
  /(?:(?:https?:\/\/)?(?:www\.)?(?:linkedin\.com\/in\/[A-Za-z0-9._%-]+\/?|github\.com\/[A-Za-z0-9._-]+\/?|(?:t\.me|telegram\.me)\/[A-Za-z0-9_]+\/?)|\b(?:telegram|tg|linkedin|github)\s*[:#-]\s*@?[A-Za-z][A-Za-z0-9._-]{2,40}\b(?!\/)|(?<![A-Za-z0-9._%+-])@[A-Za-z][A-Za-z0-9_]{3,31}\b(?!\/))/gi;

const LABELED_NAME_PATTERN =
  /((?:^|\n)\s*(?:(?:full\s+)?name|applicant(?:\s+name)?)\s*[:#-]\s*)([^\n\r,;]{2,60})|((?:^|\n)\s*ឈ្មោះ(?:ពេញ)?\s*[:៖-]\s*)([^\n\r,;]{2,60})/gi;

const HEADER_NON_NAME_KEYWORDS =
  /\b(?:curriculum\s+vitae|resume|cv|summary|profile|objective|experience|education|skills|languages|contact|references|officer|manager|engineer|developer|supervisor|specialist|assistant|accountant|coordinator|director|analyst|intern|consultant|payroll|human\s+resources|hr|software|workshop|sales|marketing|admin|administrator|operations|finance|senior|junior|lead|head|staff|technician|clerk)\b|ប្រវត្តិរូប|សង្ខេប|បទពិសោធន៍|ការអប់រំ|ជំនាញ|ភាសា|ទំនាក់ទំនង|មន្ត្រី|ប្រធាន|វិស្វករ|បុគ្គលិក/i;

const KHMER_SCRIPT_RE = /[\u1780-\u17FF]/;

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function detectHeuristicHeaderName(text: string): string | null {
  const lines = text
    .normalize('NFC')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 4);

  for (const line of lines) {
    if (
      line.length < 3 ||
      line.length > 60 ||
      /[0-9០-៩@/:|\\,]/.test(line) ||
      line.includes('[REDACTED_') ||
      HEADER_NON_NAME_KEYWORDS.test(line)
    ) {
      continue;
    }

    const words = line.split(/\s+/).filter(Boolean);
    if (words.length >= 2 && words.length <= 4) {
      const allLatinNames = words.every(
        (w) => /^[A-Z][a-z'-]{1,24}$/.test(w) || /^[A-Z]{2,20}$/.test(w),
      );
      if (allLatinNames) {
        return line;
      }
    }

    if (
      KHMER_SCRIPT_RE.test(line) &&
      words.length >= 1 &&
      words.length <= 4 &&
      line.length >= 4 &&
      line.length <= 35 &&
      words.every((w) => /^[\u1780-\u17FF]+$/.test(w))
    ) {
      return line;
    }
  }

  return null;
}

@Injectable()
export class JobPipelineBlindScreeningService {
  validateStageTransition(fromStage: AtsStage, toStage: AtsStage): StageTransitionResult {
    const allowedTargets = Object.prototype.hasOwnProperty.call(
      VALID_STAGE_TRANSITIONS,
      fromStage,
    )
      ? VALID_STAGE_TRANSITIONS[fromStage]
      : [];
    const allowed = allowedTargets.includes(toStage);
    return {
      allowed,
      fromStage,
      toStage,
      reason: allowed
        ? `Transition ${fromStage} -> ${toStage} permitted by ATS workflow (RCT-02).`
        : `Transition ${fromStage} -> ${toStage} is not allowed from ${fromStage}.`,
    };
  }

  scrubCandidatePii(rawText: string, candidateName?: string): BlindScreenResult {
    let scrubbed = rawText;

    const photoMatches = scrubbed.match(PHOTO_PATTERN) ?? [];
    scrubbed = scrubbed.replace(PHOTO_PATTERN, '[REDACTED_PHOTO]');

    const emailMatches = scrubbed.match(EMAIL_PATTERN) ?? [];
    scrubbed = scrubbed.replace(EMAIL_PATTERN, '[REDACTED_EMAIL]');

    const socialMatches = scrubbed.match(SOCIAL_HANDLE_PATTERN) ?? [];
    scrubbed = scrubbed.replace(SOCIAL_HANDLE_PATTERN, '[REDACTED_SOCIAL]');

    const nidMatches = scrubbed.match(NATIONAL_ID_PATTERN) ?? [];
    scrubbed = scrubbed.replace(NATIONAL_ID_PATTERN, '[REDACTED_ID]');

    const phoneMatches = scrubbed.match(PHONE_PATTERN) ?? [];
    scrubbed = scrubbed.replace(PHONE_PATTERN, '[REDACTED_PHONE]');

    const honorificMatches = scrubbed.match(HONORIFIC_PATTERN) ?? [];
    scrubbed = scrubbed.replace(HONORIFIC_PATTERN, '[REDACTED_TITLE]');

    const ageMatches = scrubbed.match(AGE_HINT_PATTERN) ?? [];
    scrubbed = scrubbed.replace(AGE_HINT_PATTERN, '[REDACTED_AGE]');

    const genderMatches = scrubbed.match(GENDER_PATTERN) ?? [];
    scrubbed = scrubbed.replace(GENDER_PATTERN, '[REDACTED_GENDER]');

    const addressMatches = scrubbed.match(ADDRESS_PATTERN) ?? [];
    scrubbed = scrubbed.replace(ADDRESS_PATTERN, '[REDACTED_ADDRESS]');

    let nameCount = 0;

    // 1. Redact explicitly labeled Name:/ឈ្មោះ៖ lines
    const detectedNameTokens = new Set<string>();
    scrubbed = scrubbed.replace(
      LABELED_NAME_PATTERN,
      (fullMatch, enPrefix, enName, kmPrefix, kmName) => {
        const prefix = (enPrefix ?? kmPrefix ?? '') as string;
        const val = ((enName ?? kmName ?? '') as string).trim();
        if (!val || val.includes('[REDACTED_')) {
          return fullMatch;
        }
        nameCount += 1;
        for (const tok of val.split(/\s+/).filter((t) => t.length > 1)) {
          detectedNameTokens.add(tok);
        }
        return `${prefix}[REDACTED_NAME]`;
      },
    );

    // 2. Redact caller-supplied candidateName tokens
    if (candidateName && candidateName.trim().length > 1) {
      const tokens = candidateName
        .trim()
        .split(/\s+/)
        .filter((t) => t.length > 1);
      for (const token of tokens) {
        detectedNameTokens.add(token);
      }
    } else {
      // 3. Heuristic top-header name detection when candidateName wasn't manually provided
      const heuristicName = detectHeuristicHeaderName(scrubbed);
      if (heuristicName) {
        const fullLineRe = new RegExp(
          `(^|\\n)\\s*${escapeRegExp(heuristicName)}\\s*(?=\\n|$)`,
          'g',
        );
        const lineHits = scrubbed.match(fullLineRe) ?? [];
        if (lineHits.length > 0) {
          nameCount += lineHits.length;
          scrubbed = scrubbed.replace(fullLineRe, '$1[REDACTED_NAME]');
        }
        for (const tok of heuristicName
          .split(/\s+/)
          .filter((t) => (KHMER_SCRIPT_RE.test(t) ? t.length >= 2 : t.length >= 3))) {
          detectedNameTokens.add(tok);
        }
      }
    }

    for (const token of detectedNameTokens) {
      const isAsciiWord = /^[a-zA-Z0-9_]+$/.test(token);
      const re = isAsciiWord
        ? new RegExp(`\\b${escapeRegExp(token)}\\b`, 'gi')
        : new RegExp(escapeRegExp(token), 'gi');
      const hits = scrubbed.match(re) ?? [];
      nameCount += hits.length;
      scrubbed = scrubbed.replace(re, '[REDACTED_NAME]');
    }

    return {
      scrubbedText: scrubbed,
      redactedCounts: {
        emails: emailMatches.length,
        phones: phoneMatches.length,
        nationalIds: nidMatches.length,
        names: nameCount,
        honorifics: honorificMatches.length,
        ageHints: ageMatches.length,
        genders: genderMatches.length,
        addresses: addressMatches.length,
        photos: photoMatches.length,
        ...(socialMatches.length > 0 ? { socialHandles: socialMatches.length } : {}),
      },
      policyTag: 'BR-22',
    };
  }

  /**
   * Enforces BR-22 / ADM-15 blind-screening PII stripping on structured candidate records.
   * Strips name, email, phone, photo, gender, nationalId, address, and raw PII whenever
   * `blindMode !== false` OR actor lacks explicit `hasPiiUnmask === true`.
   */
  applyBlindScreeningMask(
    rawPii: CandidatePiiFields | null,
    anonymizedCode: string,
    options: { blindMode: boolean; hasPiiUnmask: boolean },
  ): BlindScreeningMaskResult {
    const effectiveBlindMode =
      options.blindMode !== false || options.hasPiiUnmask !== true;

    if (effectiveBlindMode) {
      return {
        effectiveBlindMode: true,
        candidate: null,
        exportIdentity: {
          candidateName: anonymizedCode,
          email: anonymizedCode,
          phone: anonymizedCode,
        },
      };
    }

    const projected: BlindSafeCandidateView | null = rawPii
      ? {
          ...(rawPii.name !== undefined ? { name: rawPii.name } : {}),
          ...(rawPii.email !== undefined ? { email: rawPii.email } : {}),
          ...(rawPii.phone !== undefined ? { phone: rawPii.phone } : {}),
          ...(rawPii.fileName !== undefined ? { fileName: rawPii.fileName } : {}),
          ...(rawPii.candidate_id !== undefined
            ? { candidate_id: rawPii.candidate_id }
            : {}),
          ...(rawPii.anonymized_code !== undefined
            ? { anonymized_code: rawPii.anonymized_code }
            : {}),
          ...(rawPii.raw !== undefined ? { raw: rawPii.raw } : {}),
        }
      : null;

    return {
      effectiveBlindMode: false,
      candidate: projected,
      exportIdentity: {
        candidateName: projected?.name?.trim() || anonymizedCode,
        email: projected?.email?.trim() || '',
        phone: projected?.phone?.trim() || '',
      },
    };
  }

  buildConversionHandoff(
    applicationId: string,
    jobId: string,
    departmentId: string,
    proposedStartDate: string,
  ): CandidateConversionHandoff {
    return {
      applicationId,
      jobId,
      departmentId,
      proposedStartDate,
      targetModule: 'CORE_HR',
      action: 'RCT-03_CONVERT_CANDIDATE',
    };
  }

  summarizeChannelAnalytics(entries: ChannelApplicationEntry[]): ChannelAnalyticsSummary[] {
    const byChannel = new Map<
      string,
      { total: number; interviewed: number; hired: number; rejected: number }
    >();

    for (const entry of entries) {
      const key = entry.sourceChannel || 'DIRECT';
      const bucket = byChannel.get(key) ?? {
        total: 0,
        interviewed: 0,
        hired: 0,
        rejected: 0,
      };
      bucket.total += 1;
      if (entry.stage === 'INTERVIEW' || entry.stage === 'OFFER' || entry.stage === 'HIRED') {
        bucket.interviewed += 1;
      }
      if (entry.stage === 'HIRED') {
        bucket.hired += 1;
      }
      if (entry.stage === 'REJECTED') {
        bucket.rejected += 1;
      }
      byChannel.set(key, bucket);
    }

    return Array.from(byChannel.entries())
      .map(([channel, stats]) => ({
        channel,
        totalApplications: stats.total,
        interviewedCount: stats.interviewed,
        hiredCount: stats.hired,
        rejectedCount: stats.rejected,
        conversionRatePct:
          stats.total === 0 ? 0 : Number(((stats.hired / stats.total) * 100).toFixed(2)),
      }))
      .sort((a, b) => b.totalApplications - a.totalApplications);
  }
}
