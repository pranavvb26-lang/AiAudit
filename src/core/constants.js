/**
 * Shared constants and enums frozen by CONTRACT.md v1.0.
 * Pure module: no Forge imports, no I/O, no environment variables.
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

export const MAX_COMMENT_EVIDENCE_LENGTH = 500;
