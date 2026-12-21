/**
 * Pure deterministic overall aggregation and requirement counting for AgentAudit
 * (CONTRACT.md Version 1.0, §10).
 *
 * Zero Forge imports, zero network calls, zero FS I/O, zero env reads.
 */

/**
 * Computes requirement status counts and overall verdict following
 * CONTRACT.md §10 precedence:
 *   1. requirements empty -> NO_CRITERIA, all counts 0
 *   2. any requirement CONTRADICTED OR any claimCheck CONTRADICTED -> FAILED
 *   3. any requirement MISSING OR NEEDS_REVIEW -> INCOMPLETE
 *   4. all requirements VERIFIED -> VERIFIED
 *   5. otherwise -> INCOMPLETE
 *
 * Claim checks never contribute to `counts`. Missing or inaccessible evidence
 * is never converted to CONTRADICTED during aggregation.
 *
 * @param {object} params
 * @param {Array<{ status: string }>} [params.requirements=[]] - Evaluated requirements.
 * @param {Array<{ status: string }>} [params.claimChecks=[]] - Evaluated claim checks C1–C6.
 * @returns {{ overall: string, counts: { verified: number, missing: number, contradicted: number, needsReview: number } }}
 */
export function aggregate({ requirements = [], claimChecks = [] } = {}) {
  const reqList = Array.isArray(requirements) ? requirements : [];
  const checkList = Array.isArray(claimChecks) ? claimChecks : [];

  const counts = {
    verified: 0,
    missing: 0,
    contradicted: 0,
    needsReview: 0,
  };

  if (reqList.length === 0) {
    return {
      overall: 'NO_CRITERIA',
      counts,
    };
  }

  let hasMissingOrNeedsReview = false;
  let allVerified = true;

  for (const req of reqList) {
    const status = req && req.status;
    if (status === 'VERIFIED') {
      counts.verified += 1;
    } else if (status === 'MISSING') {
      counts.missing += 1;
      hasMissingOrNeedsReview = true;
      allVerified = false;
    } else if (status === 'CONTRADICTED') {
      counts.contradicted += 1;
      allVerified = false;
    } else if (status === 'NEEDS_REVIEW') {
      counts.needsReview += 1;
      hasMissingOrNeedsReview = true;
      allVerified = false;
    } else {
      allVerified = false;
    }
  }

  const hasClaimContradiction = checkList.some(
    (check) => check && check.status === 'CONTRADICTED'
  );

  if (counts.contradicted > 0 || hasClaimContradiction) {
    return {
      overall: 'FAILED',
      counts,
    };
  }

  if (hasMissingOrNeedsReview) {
    return {
      overall: 'INCOMPLETE',
      counts,
    };
  }

  if (allVerified) {
    return {
      overall: 'VERIFIED',
      counts,
    };
  }

  return {
    overall: 'INCOMPLETE',
    counts,
  };
}
