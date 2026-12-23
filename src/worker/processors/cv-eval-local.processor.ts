export interface CvEvalLocalJobData {
  tenantId: string;
  applicationId: string;
  jobId: string;
  requiredSkills: string[];
  cvText: string;
  rubricWeights?: {
    skills?: number;
    experience?: number;
    education?: number;
  };
}

export interface CvEvalPersistencePort {
  saveScore(input: {
    tenantId: string;
    applicationId: string;
    score: number;
    matchedSkills: string[];
    missingSkills: string[];
    status: 'SCORED';
    engine: 'LOCAL_ZERO_COST';
  }): Promise<void>;
}

export interface CvEvalLocalResult {
  ok: true;
  queue: 'cv-eval-local';
  jobId: string | undefined;
  applicationId: string;
  score: number;
  matchedSkills: string[];
  missingSkills: string[];
  status: 'SCORED';
}

/**
 * Deterministic zero-cost local CV scoring (no paid external LLM API calls).
 */
export function scoreCvLocally(
  requiredSkills: string[],
  cvText: string,
): { score: number; matchedSkills: string[]; missingSkills: string[] } {
  const normalizedText = cvText.toLowerCase();
  const uniqueSkills = Array.from(
    new Set(requiredSkills.map((s) => s.trim()).filter((s) => s.length > 0)),
  );

  if (uniqueSkills.length === 0) {
    return { score: 0, matchedSkills: [], missingSkills: [] };
  }

  const matchedSkills: string[] = [];
  const missingSkills: string[] = [];

  for (const skill of uniqueSkills) {
    if (normalizedText.includes(skill.toLowerCase())) {
      matchedSkills.push(skill);
    } else {
      missingSkills.push(skill);
    }
  }

  const score = Math.round((matchedSkills.length / uniqueSkills.length) * 100);
  return { score, matchedSkills, missingSkills };
}

export async function processCvEvalLocalJob(
  job: { id?: string; data: CvEvalLocalJobData },
  port: CvEvalPersistencePort,
): Promise<CvEvalLocalResult> {
  const { tenantId, applicationId, requiredSkills, cvText } = job.data;
  const { score, matchedSkills, missingSkills } = scoreCvLocally(
    requiredSkills,
    cvText,
  );

  await port.saveScore({
    tenantId,
    applicationId,
    score,
    matchedSkills,
    missingSkills,
    status: 'SCORED',
    engine: 'LOCAL_ZERO_COST',
  });

  return {
    ok: true,
    queue: 'cv-eval-local',
    jobId: job.id,
    applicationId,
    score,
    matchedSkills,
    missingSkills,
    status: 'SCORED',
  };
}
