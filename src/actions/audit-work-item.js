import { InvalidIssueKeyError, normalizeIssueKey } from '../adapters/jira.js';
import {
  AUDIT_VERSION,
  CRITERION_TYPE,
  EVIDENCE_KIND,
  OVERALL,
  REQUIREMENT_STATUS,
  SOURCE,
  SOURCE_ERROR_KIND,
  isIsoUtc,
} from '../core/schema.js';
import { createRunAuditHandler } from '../resolvers/jira-issue-data.js';

/**
 * Production Rovo action handler for `audit-work-item`.
 *
 * Reuses the existing authoritative `createRunAuditHandler()` -> `runAudit()` flow
 * without duplicating audit logic, Jira retrieval, or verdict calculation.
 *
 * Note on response shape:
 * - Returns a **compact, redacted projection** of `AuditReport` for Rovo Chat and
 *   MCP consumption — NOT a complete schema-valid `CONTRACT.md` §6.2 `AuditReport`,
 *   because raw comment bodies (`jira_comment.details.text`), comment author names
 *   (`jira_comment.title`), `pull_request.details.changedPaths`, and unrestricted
 *   provider `details` keys are intentionally excluded.
 *
 * Security and determinism guarantees:
 * - Reads only explicit `payload.issueKey` and validates/normalizes it via `normalizeIssueKey()`.
 * - Never infers an issue key from `payload.context` or chat history.
 * - Never reflects malformed `payload.issueKey` strings in responses or logs.
 * - Never passes arbitrary upstream error messages through: known `error.code` and
 *   `(source, kind)` pairs map to static safe messages; unknowns use generic fallbacks.
 * - Projects `counts` through a strict 4-key non-negative integer allowlist.
 * - Validates top-level and per-item report fields against `src/core/schema.js` enums/types.
 * - Fails closed to `null` for non-string, overlong, or credential-bearing evidence titles.
 * - Guarantees a structured `error` object (`AUDIT_FAILED`) on every failed response.
 * - Allows only credential-free `http:`/`https:` URLs in `issueUrl` and `evidence[].url`.
 * - Never recalculates or alters `overall`, `counts`, `requirements`, or `claimChecks`.
 * - Emits one sanitized summary log line containing metadata, counts, and error kinds only.
 */

const ACTION_KEY = 'audit-work-item';

const MAX_EVIDENCE_TITLE_LENGTH = 120;
const SAFE_ERROR_CODE_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/;
const SUSPICIOUS_TITLE_PATTERN =
  /(?:https?:\/\/[^/\s@]+@|[?&](?:access_token|token|api_key|key)=|\b(?:authorization|api[_-]?key|client[_-]?secret|cookie)\s*[:=]|\b(?:bearer|basic)\s+|\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]+\b|\bATATT[A-Za-z0-9_-]{8,}\b|[\r\n\0])/i;

const SAFE_ERROR_FALLBACK = 'An unexpected error occurred while running the audit action.';
const SAFE_SOURCE_ERROR_FALLBACK = 'Source request failed.';

const SAFE_ERROR_MESSAGES = Object.freeze({
  INVALID_ISSUE_KEY: 'A valid Jira issue key is required (for example, PROJ-142).',
  JIRA_ISSUE_UNAVAILABLE: 'Jira issue could not be retrieved or is not accessible.',
  AUDIT_FAILED: SAFE_ERROR_FALLBACK,
});

const SAFE_SOURCE_ERROR_MESSAGES = Object.freeze({
  jira: Object.freeze({
    not_found: 'Jira resource was not found or is inaccessible.',
    forbidden: 'Insufficient permissions to read Jira data.',
    rate_limited: 'Jira API rate limit exceeded.',
    upstream_error: 'Jira API request failed.',
    unreachable: 'Jira API is currently unreachable.',
    unsupported_url: 'Unsupported Jira URL.',
  }),
  github: Object.freeze({
    not_found: 'GitHub resource was not found or is inaccessible.',
    forbidden: 'GitHub API access forbidden.',
    rate_limited: 'GitHub API rate limit exceeded.',
    upstream_error: 'GitHub API request failed.',
    unreachable: 'GitHub provider is unavailable or not configured.',
    unsupported_url: 'Unsupported GitHub pull request URL.',
  }),
});

const SAFE_EVIDENCE_DETAIL_KEYS = Object.freeze({
  pull_request: ['state', 'headSha'],
  ci_run: ['headSha', 'status', 'conclusion'],
  jira_status: ['name', 'category'],
});

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function isNonNegativeInteger(value) {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function isStringArray(value) {
  return Array.isArray(value) && value.every((item) => isNonEmptyString(item));
}

function isScalar(value) {
  return (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  );
}

function sanitizeHttpUrl(value) {
  if (!isNonEmptyString(value)) {
    return null;
  }
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    if (parsed.username !== '' || parsed.password !== '') {
      return null;
    }
    return value;
  } catch {
    return null;
  }
}

function sanitizeEvidenceTitle(kind, rawTitle) {
  if (kind === 'jira_comment' || typeof rawTitle !== 'string') {
    return null;
  }
  const trimmed = rawTitle.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_EVIDENCE_TITLE_LENGTH) {
    return null;
  }
  if (SUSPICIOUS_TITLE_PATTERN.test(trimmed)) {
    return null;
  }
  return trimmed;
}

function getSafeErrorMessage(code) {
  return Object.prototype.hasOwnProperty.call(SAFE_ERROR_MESSAGES, code)
    ? SAFE_ERROR_MESSAGES[code]
    : SAFE_ERROR_FALLBACK;
}

function getSafeSourceErrorMessage(source, kind) {
  if (
    Object.prototype.hasOwnProperty.call(SAFE_SOURCE_ERROR_MESSAGES, source) &&
    Object.prototype.hasOwnProperty.call(SAFE_SOURCE_ERROR_MESSAGES[source], kind)
  ) {
    return SAFE_SOURCE_ERROR_MESSAGES[source][kind];
  }
  return SAFE_SOURCE_ERROR_FALLBACK;
}

function extractNormalizedIssueKey(payload) {
  if (!isPlainObject(payload)) {
    return null;
  }
  try {
    return normalizeIssueKey(payload.issueKey);
  } catch (error) {
    if (error instanceof InvalidIssueKeyError) {
      return null;
    }
    throw error;
  }
}

function projectSafeCounts(counts) {
  if (!isPlainObject(counts)) {
    return null;
  }
  if (
    !isNonNegativeInteger(counts.verified) ||
    !isNonNegativeInteger(counts.missing) ||
    !isNonNegativeInteger(counts.contradicted) ||
    !isNonNegativeInteger(counts.needsReview)
  ) {
    return null;
  }
  return {
    verified: counts.verified,
    missing: counts.missing,
    contradicted: counts.contradicted,
    needsReview: counts.needsReview,
  };
}

function projectSafeEvidenceDetails(kind, details) {
  const allowedKeys = Object.prototype.hasOwnProperty.call(SAFE_EVIDENCE_DETAIL_KEYS, kind)
    ? SAFE_EVIDENCE_DETAIL_KEYS[kind]
    : null;
  if (!allowedKeys || !isPlainObject(details)) {
    return null;
  }

  const projected = {};
  let hasEntry = false;
  for (const key of allowedKeys) {
    if (Object.prototype.hasOwnProperty.call(details, key) && isScalar(details[key])) {
      projected[key] = details[key];
      hasEntry = true;
    }
  }
  return hasEntry ? projected : null;
}

function projectSafeMeta(meta) {
  if (!isPlainObject(meta)) {
    return null;
  }
  return {
    mode: typeof meta.mode === 'string' ? meta.mode : null,
    githubConfigured: Boolean(meta.githubConfigured),
  };
}

function projectSafeError(error) {
  if (!isPlainObject(error)) {
    return null;
  }
  const rawCode = typeof error.code === 'string' ? error.code.trim() : '';
  const code = SAFE_ERROR_CODE_PATTERN.test(rawCode) ? rawCode : 'AUDIT_FAILED';
  return {
    code,
    message: getSafeErrorMessage(code),
  };
}

function isValidRequirementItem(req) {
  return (
    isPlainObject(req) &&
    isNonEmptyString(req.id) &&
    isNonEmptyString(req.text) &&
    CRITERION_TYPE.includes(req.type) &&
    REQUIREMENT_STATUS.includes(req.status) &&
    req.method === 'deterministic' &&
    isStringArray(req.evidenceIds) &&
    isNonEmptyString(req.explanation)
  );
}

function isValidClaimCheckItem(check) {
  return (
    isPlainObject(check) &&
    isNonEmptyString(check.id) &&
    isNonEmptyString(check.name) &&
    REQUIREMENT_STATUS.includes(check.status) &&
    isStringArray(check.evidenceIds) &&
    (check.warning === null || typeof check.warning === 'string') &&
    isNonEmptyString(check.explanation)
  );
}

function isValidEvidenceItem(ev) {
  return (
    isPlainObject(ev) &&
    isNonEmptyString(ev.id) &&
    EVIDENCE_KIND.includes(ev.kind) &&
    SOURCE.includes(ev.source) &&
    (ev.url === null || isNonEmptyString(ev.url)) &&
    (ev.observedAt === null || isIsoUtc(ev.observedAt)) &&
    isPlainObject(ev.details)
  );
}

function isValidSourceErrorItem(err) {
  return (
    isPlainObject(err) &&
    SOURCE.includes(err.source) &&
    SOURCE_ERROR_KIND.includes(err.kind) &&
    typeof err.retryable === 'boolean'
  );
}

function isValidReportEnvelope(report) {
  if (!isPlainObject(report)) {
    return false;
  }
  if (report.auditVersion !== AUDIT_VERSION) {
    return false;
  }
  if (!isNonEmptyString(report.issueKey)) {
    return false;
  }
  if (report.issueUrl !== null && !isNonEmptyString(report.issueUrl)) {
    return false;
  }
  if (!isIsoUtc(report.generatedAt)) {
    return false;
  }
  if (!OVERALL.includes(report.overall)) {
    return false;
  }
  if (projectSafeCounts(report.counts) === null) {
    return false;
  }
  if (!isNonEmptyString(report.disclaimer)) {
    return false;
  }
  if (!Array.isArray(report.requirements) || !report.requirements.every(isValidRequirementItem)) {
    return false;
  }
  if (!Array.isArray(report.claimChecks) || !report.claimChecks.every(isValidClaimCheckItem)) {
    return false;
  }
  if (!Array.isArray(report.evidence) || !report.evidence.every(isValidEvidenceItem)) {
    return false;
  }
  if (!Array.isArray(report.sourceErrors) || !report.sourceErrors.every(isValidSourceErrorItem)) {
    return false;
  }
  if (!Array.isArray(report.recommendations) || !report.recommendations.every((item) => typeof item === 'string')) {
    return false;
  }
  return true;
}

function projectCompactReport(report) {
  if (!isValidReportEnvelope(report)) {
    return null;
  }

  return {
    auditVersion: report.auditVersion,
    issueKey: report.issueKey,
    issueUrl: sanitizeHttpUrl(report.issueUrl),
    generatedAt: report.generatedAt,
    overall: report.overall,
    counts: projectSafeCounts(report.counts),
    requirements: report.requirements.map((req) => ({
      id: req.id,
      text: req.text,
      type: req.type,
      status: req.status,
      method: req.method,
      evidenceIds: [...req.evidenceIds],
      explanation: req.explanation,
    })),
    claimChecks: report.claimChecks.map((check) => ({
      id: check.id,
      name: check.name,
      status: check.status,
      warning: check.warning,
      evidenceIds: [...check.evidenceIds],
      explanation: check.explanation,
    })),
    evidence: report.evidence.map((ev) => {
      const entry = {
        id: ev.id,
        kind: ev.kind,
        source: ev.source,
        title: sanitizeEvidenceTitle(ev.kind, ev.title),
        url: sanitizeHttpUrl(ev.url),
        observedAt: ev.observedAt,
      };
      const safeDetails = projectSafeEvidenceDetails(ev.kind, ev.details);
      if (safeDetails !== null) {
        entry.details = safeDetails;
      }
      return entry;
    }),
    sourceErrors: report.sourceErrors.map((err) => ({
      source: err.source,
      kind: err.kind,
      message: getSafeSourceErrorMessage(err.source, err.kind),
      retryable: err.retryable,
    })),
    recommendations: [...report.recommendations],
    disclaimer: report.disclaimer,
  };
}

function makeFailureResponse(requestedIssueKey, code, meta = null) {
  return {
    action: ACTION_KEY,
    ok: false,
    requestedIssueKey,
    meta,
    error: {
      code,
      message: getSafeErrorMessage(code),
    },
    report: null,
  };
}

function toCompactResponse(requestedIssueKey, result) {
  const safeResult = isPlainObject(result) ? result : {};
  const meta = projectSafeMeta(safeResult.meta);
  const report = projectCompactReport(safeResult.report);

  if (safeResult.ok === true && report === null) {
    return makeFailureResponse(requestedIssueKey, 'AUDIT_FAILED', meta);
  }

  const ok = safeResult.ok === true && report !== null;
  let error = projectSafeError(safeResult.error);
  if (!ok && error === null) {
    error = {
      code: 'AUDIT_FAILED',
      message: SAFE_ERROR_FALLBACK,
    };
  }

  const isInvalidKeyError = error?.code === 'INVALID_ISSUE_KEY';

  return {
    action: ACTION_KEY,
    ok,
    requestedIssueKey: isInvalidKeyError ? null : requestedIssueKey,
    meta,
    error,
    report,
  };
}

function logSanitizedSummary(response) {
  const report = response.report;
  console.log(
    '[agentaudit-rovo-audit]',
    JSON.stringify({
      action: response.action,
      ok: response.ok,
      issueKey: report?.issueKey ?? null,
      mode: response.meta?.mode ?? null,
      githubConfigured: response.meta?.githubConfigured ?? null,
      overall: report?.overall ?? null,
      counts: report?.counts ?? null,
      requirementCount: report ? report.requirements.length : 0,
      claimCheckCount: report ? report.claimChecks.length : 0,
      evidenceCount: report ? report.evidence.length : 0,
      errorCode: response.error?.code ?? null,
      sourceErrors: report
        ? report.sourceErrors.map((err) => ({
            source: err.source,
            kind: err.kind,
            retryable: err.retryable,
          }))
        : [],
    })
  );
}

/**
 * Factory for the production `audit-work-item` Rovo action handler.
 *
 * Defaults to the real `createRunAuditHandler()` so production executes the single
 * authoritative `runAudit()` pipeline. Accepts `runAuditHandler` for unit tests.
 *
 * @param {object} [options]
 * @param {Function} [options.runAuditHandler] - Injectable handler from `createRunAuditHandler()`.
 * @returns {(payload: object) => Promise<object>}
 */
export function createAuditWorkItemHandler({
  runAuditHandler = createRunAuditHandler(),
} = {}) {
  return async function auditWorkItem(payload) {
    const requestedIssueKey = extractNormalizedIssueKey(payload);

    if (requestedIssueKey === null) {
      const response = makeFailureResponse(null, 'INVALID_ISSUE_KEY', null);
      logSanitizedSummary(response);
      return response;
    }

    let result;
    try {
      result = await runAuditHandler({
        context: {
          extension: {
            issue: {
              key: requestedIssueKey,
            },
          },
        },
      });
    } catch {
      const response = makeFailureResponse(requestedIssueKey, 'AUDIT_FAILED', null);
      logSanitizedSummary(response);
      return response;
    }

    const response = toCompactResponse(requestedIssueKey, result);
    logSanitizedSummary(response);
    return response;
  };
}

export const handler = createAuditWorkItemHandler();
