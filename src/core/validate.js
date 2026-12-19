import {
  CRITERION_TYPE,
  EVIDENCE_KIND,
  OVERALL,
  REQUIREMENT_STATUS,
  SOURCE,
  SOURCE_ERROR_KIND,
} from './constants.js';

/**
 * Pure AuditReport schema validator matching CONTRACT.md v1.0 section 6.
 * Returns `{ valid: boolean, errors: string[] }` without throwing.
 */
export function validateAuditReport(report) {
  const errors = [];

  if (!report || typeof report !== 'object') {
    return { valid: false, errors: ['Report must be a non-null object.'] };
  }

  const requiredTopLevel = [
    'auditVersion',
    'issueKey',
    'issueUrl',
    'generatedAt',
    'overall',
    'counts',
    'claimChecks',
    'requirements',
    'evidence',
    'sourceErrors',
    'recommendations',
    'disclaimer',
  ];

  for (const field of requiredTopLevel) {
    if (!Object.prototype.hasOwnProperty.call(report, field)) {
      errors.push(`Missing required top-level field: ${field}`);
    }
  }

  if (typeof report.auditVersion !== 'string') errors.push('auditVersion must be a string.');
  if (typeof report.issueKey !== 'string' || report.issueKey.length === 0) {
    errors.push('issueKey must be a non-empty string.');
  }
  if (report.issueUrl !== null && typeof report.issueUrl !== 'string') {
    errors.push('issueUrl must be a string or null.');
  }
  if (typeof report.generatedAt !== 'string' || Number.isNaN(Date.parse(report.generatedAt))) {
    errors.push('generatedAt must be a valid ISO-8601 timestamp string.');
  }
  if (!OVERALL.includes(report.overall)) {
    errors.push(`Invalid overall status: ${String(report.overall)}`);
  }
  if (typeof report.disclaimer !== 'string' || report.disclaimer.length === 0) {
    errors.push('disclaimer must be a non-empty string.');
  }

  for (const arrayField of [
    'claimChecks',
    'requirements',
    'evidence',
    'sourceErrors',
    'recommendations',
  ]) {
    if (!Array.isArray(report[arrayField])) {
      errors.push(`${arrayField} must be an array.`);
    }
  }

  const evidenceIds = new Set();
  if (Array.isArray(report.evidence)) {
    report.evidence.forEach((item, index) => {
      if (!item || typeof item !== 'object') {
        errors.push(`evidence[${index}] must be an object.`);
        return;
      }
      if (typeof item.id !== 'string' || item.id.length === 0) {
        errors.push(`evidence[${index}].id must be a non-empty string.`);
      } else {
        evidenceIds.add(item.id);
      }
      if (!EVIDENCE_KIND.includes(item.kind)) {
        errors.push(`evidence[${index}].kind is invalid: ${String(item.kind)}`);
      }
      if (!SOURCE.includes(item.source)) {
        errors.push(`evidence[${index}].source is invalid: ${String(item.source)}`);
      }
    });
  }

  if (Array.isArray(report.claimChecks)) {
    report.claimChecks.forEach((check, index) => {
      if (!check || typeof check !== 'object') {
        errors.push(`claimChecks[${index}] must be an object.`);
        return;
      }
      if (!REQUIREMENT_STATUS.includes(check.status)) {
        errors.push(`claimChecks[${index}].status is invalid: ${String(check.status)}`);
      }
      if (check.warning !== null && typeof check.warning !== 'string') {
        errors.push(`claimChecks[${index}].warning must be a string or null.`);
      }
      if (!Array.isArray(check.evidenceIds)) {
        errors.push(`claimChecks[${index}].evidenceIds must be an array.`);
      } else {
        for (const evId of check.evidenceIds) {
          if (!evidenceIds.has(evId)) {
            errors.push(`claimChecks[${index}] references unknown evidenceId: ${evId}`);
          }
        }
      }
    });
  }

  if (Array.isArray(report.requirements)) {
    const expectedCounts = { verified: 0, missing: 0, contradicted: 0, needsReview: 0 };
    report.requirements.forEach((req, index) => {
      if (!req || typeof req !== 'object') {
        errors.push(`requirements[${index}] must be an object.`);
        return;
      }
      if (!CRITERION_TYPE.includes(req.type)) {
        errors.push(`requirements[${index}].type is invalid: ${String(req.type)}`);
      }
      if (!REQUIREMENT_STATUS.includes(req.status)) {
        errors.push(`requirements[${index}].status is invalid: ${String(req.status)}`);
      } else if (req.status === 'VERIFIED') expectedCounts.verified += 1;
      else if (req.status === 'MISSING') expectedCounts.missing += 1;
      else if (req.status === 'CONTRADICTED') expectedCounts.contradicted += 1;
      else if (req.status === 'NEEDS_REVIEW') expectedCounts.needsReview += 1;

      if (req.method !== 'deterministic') {
        errors.push(`requirements[${index}].method must be "deterministic".`);
      }
      if (!Array.isArray(req.evidenceIds)) {
        errors.push(`requirements[${index}].evidenceIds must be an array.`);
      } else {
        for (const evId of req.evidenceIds) {
          if (!evidenceIds.has(evId)) {
            errors.push(`requirements[${index}] references unknown evidenceId: ${evId}`);
          }
        }
      }
    });

    if (report.counts && typeof report.counts === 'object') {
      for (const key of ['verified', 'missing', 'contradicted', 'needsReview']) {
        if (report.counts[key] !== expectedCounts[key]) {
          errors.push(
            `counts.${key} (${report.counts[key]}) does not match requirements (${expectedCounts[key]}).`
          );
        }
      }
    } else {
      errors.push('counts must be an object.');
    }
  }

  if (Array.isArray(report.sourceErrors)) {
    report.sourceErrors.forEach((err, index) => {
      if (!err || typeof err !== 'object') {
        errors.push(`sourceErrors[${index}] must be an object.`);
        return;
      }
      if (!SOURCE.includes(err.source)) {
        errors.push(`sourceErrors[${index}].source is invalid: ${String(err.source)}`);
      }
      if (!SOURCE_ERROR_KIND.includes(err.kind)) {
        errors.push(`sourceErrors[${index}].kind is invalid: ${String(err.kind)}`);
      }
      if (typeof err.message !== 'string') {
        errors.push(`sourceErrors[${index}].message must be a string.`);
      }
      if (typeof err.retryable !== 'boolean') {
        errors.push(`sourceErrors[${index}].retryable must be a boolean.`);
      }
    });
  }

  return { valid: errors.length === 0, errors };
}
