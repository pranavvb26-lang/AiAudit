/**
 * Centralized contract enums, timestamp validation, and AuditReport schema
 * validation for AgentAudit (CONTRACT.md Version 1.0, §6 and §8).
 *
 * Pure JavaScript module: zero Forge imports, zero network calls, zero FS I/O,
 * zero environment-variable access.
 */

export const AUDIT_VERSION = '1.0';

export const DISCLAIMER =
  'This audit evaluates available evidence. It does not prove the absence of defects.';

export const OVERALL = Object.freeze([
  'VERIFIED',
  'INCOMPLETE',
  'FAILED',
  'NO_CRITERIA',
]);

export const REQUIREMENT_STATUS = Object.freeze([
  'VERIFIED',
  'MISSING',
  'CONTRADICTED',
  'NEEDS_REVIEW',
]);

export const CRITERION_TYPE = Object.freeze([
  'ci_pass',
  'test_coverage',
  'delivery',
  'behavioural',
]);

export const EVIDENCE_KIND = Object.freeze([
  'pull_request',
  'ci_run',
  'jira_status',
  'jira_link',
  'jira_comment',
]);

export const SOURCE = Object.freeze(['jira', 'github']);

export const SOURCE_ERROR_KIND = Object.freeze([
  'not_found',
  'forbidden',
  'rate_limited',
  'upstream_error',
  'unreachable',
  'unsupported_url',
]);

const TOP_LEVEL_KEYS = [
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

const COUNTS_KEYS = ['verified', 'missing', 'contradicted', 'needsReview'];
const REQUIREMENT_KEYS = [
  'id',
  'text',
  'type',
  'status',
  'method',
  'evidenceIds',
  'explanation',
];
const CLAIM_CHECK_KEYS = [
  'id',
  'name',
  'status',
  'evidenceIds',
  'explanation',
  'warning',
];
const EVIDENCE_KEYS = [
  'id',
  'kind',
  'source',
  'url',
  'title',
  'observedAt',
  'details',
];
const SOURCE_ERROR_KEYS = ['source', 'kind', 'message', 'retryable'];

const FORBIDDEN_EVIDENCE_KEYS = ['status', 'verdict', 'explanation'];

const ISO_UTC_REGEX =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?Z$/;

/**
 * Checks whether a value is a non-null, non-array plain object.
 *
 * @param {unknown} value - Value to inspect.
 * @returns {boolean} True when value is a plain object.
 */
function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Checks whether a value is a non-empty string after trimming.
 *
 * @param {unknown} value - Candidate string.
 * @returns {boolean} True when value is a non-empty string.
 */
function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

/**
 * Verifies that `obj` has the exact set of expected own keys (no missing and
 * no unexpected extra keys), recording descriptive validation errors.
 *
 * @param {object} obj - Plain object to inspect.
 * @param {Array<string>} expectedKeys - Required exact keys.
 * @param {string} label - Path prefix for error messages.
 * @param {Array<string>} errors - Error accumulator.
 */
function validateExactKeys(obj, expectedKeys, label, errors) {
  const actualKeys = Object.keys(obj);
  for (const key of expectedKeys) {
    if (!Object.prototype.hasOwnProperty.call(obj, key)) {
      errors.push(`${label} is missing required key "${key}".`);
    }
  }
  for (const key of actualKeys) {
    if (!expectedKeys.includes(key)) {
      errors.push(`${label} has unexpected key "${key}".`);
    }
  }
}

/**
 * Validates that a value is a strict ISO-8601 UTC timestamp
 * (`YYYY-MM-DDTHH:MM:SS(.sss)Z`) representing a real calendar date and time.
 *
 * @param {unknown} value - Candidate timestamp value.
 * @returns {boolean} True if valid ISO-8601 UTC timestamp.
 */
export function isIsoUtc(value) {
  if (typeof value !== 'string') {
    return false;
  }

  const match = ISO_UTC_REGEX.exec(value);
  if (!match) {
    return false;
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);

  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return false;
  }

  // Reject rolled-over dates like Feb 30 or month 13.
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() + 1 === month &&
    parsed.getUTCDate() === day &&
    parsed.getUTCHours() === hour &&
    parsed.getUTCMinutes() === minute &&
    parsed.getUTCSeconds() === second
  );
}

/**
 * Validates an AuditReport object against CONTRACT.md §6 and §8.
 * Returns an array of human-readable error strings (empty array = valid).
 *
 * @param {unknown} report - Candidate AuditReport.
 * @returns {Array<string>} List of schema violations (empty if valid).
 */
export function validateAuditReport(report) {
  const errors = [];

  if (!isRecord(report)) {
    errors.push('Report must be a non-null plain object.');
    return errors;
  }

  validateExactKeys(report, TOP_LEVEL_KEYS, 'report', errors);

  if (report.auditVersion !== AUDIT_VERSION) {
    errors.push(`report.auditVersion must be "${AUDIT_VERSION}".`);
  }

  if (!isNonEmptyString(report.issueKey)) {
    errors.push('report.issueKey must be a non-empty string.');
  }

  if (report.issueUrl !== null && !isNonEmptyString(report.issueUrl)) {
    errors.push('report.issueUrl must be a non-empty string or null.');
  }

  if (!isIsoUtc(report.generatedAt)) {
    errors.push('report.generatedAt must be a valid ISO-8601 UTC timestamp ending in "Z".');
  }

  if (!OVERALL.includes(report.overall)) {
    errors.push(`report.overall must be one of: ${OVERALL.join(', ')}.`);
  }

  if (!isNonEmptyString(report.disclaimer)) {
    errors.push('report.disclaimer must be a non-empty string.');
  }

  // Validate required arrays.
  const requiredArrays = [
    'claimChecks',
    'requirements',
    'evidence',
    'sourceErrors',
    'recommendations',
  ];
  for (const arrayKey of requiredArrays) {
    if (!Array.isArray(report[arrayKey])) {
      errors.push(`report.${arrayKey} must be an array.`);
    }
  }

  // Validate evidence first so evidence IDs can be checked for uniqueness and
  // referenced safely by requirements and claimChecks.
  const evidenceIds = new Set();
  if (Array.isArray(report.evidence)) {
    report.evidence.forEach((ev, idx) => {
      const label = `report.evidence[${idx}]`;
      if (!isRecord(ev)) {
        errors.push(`${label} must be an object.`);
        return;
      }

      for (const forbiddenKey of FORBIDDEN_EVIDENCE_KEYS) {
        if (Object.prototype.hasOwnProperty.call(ev, forbiddenKey)) {
          errors.push(`${label} must not contain computed field "${forbiddenKey}".`);
        }
      }

      validateExactKeys(ev, EVIDENCE_KEYS, label, errors);

      if (!isNonEmptyString(ev.id)) {
        errors.push(`${label}.id must be a non-empty string.`);
      } else if (evidenceIds.has(ev.id)) {
        errors.push(`${label}.id "${ev.id}" is duplicated.`);
      } else {
        evidenceIds.add(ev.id);
      }

      if (!EVIDENCE_KIND.includes(ev.kind)) {
        errors.push(`${label}.kind must be one of: ${EVIDENCE_KIND.join(', ')}.`);
      }

      if (!SOURCE.includes(ev.source)) {
        errors.push(`${label}.source must be one of: ${SOURCE.join(', ')}.`);
      }

      if (ev.url !== null && !isNonEmptyString(ev.url)) {
        errors.push(`${label}.url must be a non-empty string or null.`);
      }

      if (ev.title !== null && !isNonEmptyString(ev.title)) {
        errors.push(`${label}.title must be a non-empty string or null.`);
      }

      if (ev.observedAt !== null && !isIsoUtc(ev.observedAt)) {
        errors.push(`${label}.observedAt must be a valid ISO-8601 UTC timestamp or null.`);
      }

      if (!isRecord(ev.details)) {
        errors.push(`${label}.details must be a plain object.`);
      } else {
        for (const forbiddenDetailKey of ['verdict', 'explanation']) {
          if (Object.prototype.hasOwnProperty.call(ev.details, forbiddenDetailKey)) {
            errors.push(`${label}.details must not contain "${forbiddenDetailKey}".`);
          }
        }
      }
    });
  }

  // Validate requirements and compute actual tallies to compare against counts.
  const requirementIds = new Set();
  const actualTally = {
    verified: 0,
    missing: 0,
    contradicted: 0,
    needsReview: 0,
  };

  if (Array.isArray(report.requirements)) {
    report.requirements.forEach((req, idx) => {
      const label = `report.requirements[${idx}]`;
      if (!isRecord(req)) {
        errors.push(`${label} must be an object.`);
        return;
      }

      validateExactKeys(req, REQUIREMENT_KEYS, label, errors);

      if (!isNonEmptyString(req.id)) {
        errors.push(`${label}.id must be a non-empty string.`);
      } else if (requirementIds.has(req.id)) {
        errors.push(`${label}.id "${req.id}" is duplicated.`);
      } else {
        requirementIds.add(req.id);
      }

      if (!isNonEmptyString(req.text)) {
        errors.push(`${label}.text must be a non-empty string.`);
      }

      if (!CRITERION_TYPE.includes(req.type)) {
        errors.push(`${label}.type must be one of: ${CRITERION_TYPE.join(', ')}.`);
      }

      if (!REQUIREMENT_STATUS.includes(req.status)) {
        errors.push(`${label}.status must be one of: ${REQUIREMENT_STATUS.join(', ')}.`);
      } else if (req.status === 'VERIFIED') {
        actualTally.verified += 1;
      } else if (req.status === 'MISSING') {
        actualTally.missing += 1;
      } else if (req.status === 'CONTRADICTED') {
        actualTally.contradicted += 1;
      } else if (req.status === 'NEEDS_REVIEW') {
        actualTally.needsReview += 1;
      }

      if (req.method !== 'deterministic') {
        errors.push(`${label}.method must be "deterministic".`);
      }

      if (!Array.isArray(req.evidenceIds)) {
        errors.push(`${label}.evidenceIds must be an array.`);
      } else {
        req.evidenceIds.forEach((evId, evIdx) => {
          if (!isNonEmptyString(evId)) {
            errors.push(`${label}.evidenceIds[${evIdx}] must be a non-empty string.`);
          } else if (!evidenceIds.has(evId)) {
            errors.push(`${label}.evidenceIds[${evIdx}] references unknown evidence "${evId}".`);
          }
        });
      }

      if (!isNonEmptyString(req.explanation)) {
        errors.push(`${label}.explanation must be a non-empty string.`);
      }
    });
  }

  // Validate counts object and check that it matches requirements tallies.
  if (!isRecord(report.counts)) {
    errors.push('report.counts must be a plain object.');
  } else {
    validateExactKeys(report.counts, COUNTS_KEYS, 'report.counts', errors);
    let countsAreValidIntegers = true;
    for (const key of COUNTS_KEYS) {
      if (!Number.isInteger(report.counts[key]) || report.counts[key] < 0) {
        errors.push(`report.counts.${key} must be a non-negative integer.`);
        countsAreValidIntegers = false;
      }
    }

    if (countsAreValidIntegers && Array.isArray(report.requirements)) {
      for (const key of COUNTS_KEYS) {
        if (report.counts[key] !== actualTally[key]) {
          errors.push(
            `report.counts.${key} (${report.counts[key]}) does not match requirements tally (${actualTally[key]}).`
          );
        }
      }
    }
  }

  // Validate claimChecks.
  const claimIds = new Set();
  if (Array.isArray(report.claimChecks)) {
    report.claimChecks.forEach((check, idx) => {
      const label = `report.claimChecks[${idx}]`;
      if (!isRecord(check)) {
        errors.push(`${label} must be an object.`);
        return;
      }

      validateExactKeys(check, CLAIM_CHECK_KEYS, label, errors);

      if (!isNonEmptyString(check.id)) {
        errors.push(`${label}.id must be a non-empty string.`);
      } else if (claimIds.has(check.id)) {
        errors.push(`${label}.id "${check.id}" is duplicated.`);
      } else {
        claimIds.add(check.id);
      }

      if (!isNonEmptyString(check.name)) {
        errors.push(`${label}.name must be a non-empty string.`);
      }

      if (!REQUIREMENT_STATUS.includes(check.status)) {
        errors.push(`${label}.status must be one of: ${REQUIREMENT_STATUS.join(', ')}.`);
      }

      if (!Array.isArray(check.evidenceIds)) {
        errors.push(`${label}.evidenceIds must be an array.`);
      } else {
        check.evidenceIds.forEach((evId, evIdx) => {
          if (!isNonEmptyString(evId)) {
            errors.push(`${label}.evidenceIds[${evIdx}] must be a non-empty string.`);
          } else if (!evidenceIds.has(evId)) {
            errors.push(`${label}.evidenceIds[${evIdx}] references unknown evidence "${evId}".`);
          }
        });
      }

      if (!isNonEmptyString(check.explanation)) {
        errors.push(`${label}.explanation must be a non-empty string.`);
      }

      if (check.warning !== null && typeof check.warning !== 'string') {
        errors.push(`${label}.warning must be a string or null.`);
      }
    });
  }

  // Validate sourceErrors.
  if (Array.isArray(report.sourceErrors)) {
    report.sourceErrors.forEach((err, idx) => {
      const label = `report.sourceErrors[${idx}]`;
      if (!isRecord(err)) {
        errors.push(`${label} must be an object.`);
        return;
      }

      validateExactKeys(err, SOURCE_ERROR_KEYS, label, errors);

      if (!SOURCE.includes(err.source)) {
        errors.push(`${label}.source must be one of: ${SOURCE.join(', ')}.`);
      }

      if (!SOURCE_ERROR_KIND.includes(err.kind)) {
        errors.push(`${label}.kind must be one of: ${SOURCE_ERROR_KIND.join(', ')}.`);
      }

      if (!isNonEmptyString(err.message)) {
        errors.push(`${label}.message must be a non-empty string.`);
      }

      if (typeof err.retryable !== 'boolean') {
        errors.push(`${label}.retryable must be a boolean.`);
      }
    });
  }

  // Validate recommendations.
  if (Array.isArray(report.recommendations)) {
    report.recommendations.forEach((rec, idx) => {
      if (typeof rec !== 'string') {
        errors.push(`report.recommendations[${idx}] must be a string.`);
      }
    });
  }

  return errors;
}
