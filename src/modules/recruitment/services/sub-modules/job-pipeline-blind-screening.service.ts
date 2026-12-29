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
    genders?: number;
    addresses?: number;
    photos?: number;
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
const PHONE_PATTERN = /(?:\+855|\+?\d{1,3})?[\s.-]?\(?\d{2,3}\)?[\s.-]?\d{3}[\s.-]?\d{3,4}/g;
const NATIONAL_ID_PATTERN =
  /\b(?:NATIONAL\s+ID|NID|PASSPORT|ID(?:\s+NO\.?)?)\s*[:#-]?\s*[A-Z0-9-]{6,18}\b|អត្តសញ្ញាណប័ណ្ណ\s*[:៖-]?\s*[A-Z0-9-]{6,18}/gi;
const HONORIFIC_PATTERN = /(?:\b(?:Mr|Mrs|Ms|Miss|Dr|Prof)\.?|(?:លោកស្រី|លោក|កញ្ញា))/gi;
const AGE_HINT_PATTERN =
  /\b(?:age|dob|date of birth|born)\s*[:#-]?\s*(?:\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4}|[\d/\-.]{2,12})\b|ថ្ងៃខែឆ្នាំកំណើត\s*[:៖-]?\s*[^\n\r,]{2,30}/gi;
const GENDER_PATTERN =
  /\b(?:gender|sex)\s*[:#-]?\s*(?:male|female|non-binary|other|m|f)\b|ភេទ\s*[:៖-]?\s*(?:ប្រុស|ស្រី)/gi;
const ADDRESS_PATTERN =
  /\b(?:(?:home|residential)\s+)?(?:address|addr)\s*[:#-]?\s*[^\n\r]{4,120}|អាសយដ្ឋាន\s*[:៖-]?\s*[^\n\r]{4,120}/gi;
const PHOTO_PATTERN =
  /(?:data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=]+|\b(?:photo|avatar|headshot|portrait|picture|profile[_ -]?photo|avatar[_ -]?url)\s*[:#=-]?\s*(?:https?:\/\/\S+|[^\s,\n]+\.(?:png|jpe?g|webp|gif))\b)/gi;

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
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
    if (candidateName && candidateName.trim().length > 1) {
      const tokens = candidateName
        .trim()
        .split(/\s+/)
        .filter((t) => t.length > 1);
      for (const token of tokens) {
        const isAsciiWord = /^[a-zA-Z0-9_]+$/.test(token);
        const re = isAsciiWord
          ? new RegExp(`\\b${escapeRegExp(token)}\\b`, 'gi')
          : new RegExp(escapeRegExp(token), 'gi');
        const hits = scrubbed.match(re) ?? [];
        nameCount += hits.length;
        scrubbed = scrubbed.replace(re, '[REDACTED_NAME]');
      }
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
        ...(genderMatches.length > 0 ? { genders: genderMatches.length } : {}),
        ...(addressMatches.length > 0 ? { addresses: addressMatches.length } : {}),
        ...(photoMatches.length > 0 ? { photos: photoMatches.length } : {}),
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
