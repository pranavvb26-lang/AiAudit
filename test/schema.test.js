import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  AUDIT_VERSION,
  CRITERION_TYPE,
  DISCLAIMER,
  EVIDENCE_KIND,
  OVERALL,
  REQUIREMENT_STATUS,
  SOURCE,
  SOURCE_ERROR_KIND,
  isIsoUtc,
  validateAuditReport,
} from '../src/core/schema.js';
import { buildValidReport } from './helpers/facts.js';

describe('schema enums and isIsoUtc', () => {
  it('exports the exact CONTRACT.md §6.1 enums and constants', () => {
    assert.equal(AUDIT_VERSION, '1.0');
    assert.equal(
      DISCLAIMER,
      'This audit evaluates available evidence. It does not prove the absence of defects.'
    );
    assert.deepEqual(OVERALL, ['VERIFIED', 'INCOMPLETE', 'FAILED', 'NO_CRITERIA']);
    assert.deepEqual(REQUIREMENT_STATUS, [
      'VERIFIED',
      'MISSING',
      'CONTRADICTED',
      'NEEDS_REVIEW',
    ]);
    assert.deepEqual(CRITERION_TYPE, [
      'ci_pass',
      'test_coverage',
      'delivery',
      'behavioural',
    ]);
    assert.deepEqual(EVIDENCE_KIND, [
      'pull_request',
      'ci_run',
      'jira_status',
      'jira_link',
      'jira_comment',
    ]);
    assert.deepEqual(SOURCE, ['jira', 'github']);
    assert.deepEqual(SOURCE_ERROR_KIND, [
      'not_found',
      'forbidden',
      'rate_limited',
      'upstream_error',
      'unreachable',
      'unsupported_url',
    ]);
  });

  it('validates strict UTC ISO-8601 timestamps and rejects non-UTC or impossible dates', () => {
    assert.equal(isIsoUtc('2026-12-19T12:00:00.000Z'), true);
    assert.equal(isIsoUtc('2026-12-19T12:00:00Z'), true);
    assert.equal(isIsoUtc('2026-12-19T12:00:00+05:30'), false);
    assert.equal(isIsoUtc('2026-02-30T12:00:00.000Z'), false);
    assert.equal(isIsoUtc('not-a-date'), false);
  });
});

describe('validateAuditReport', () => {
  it('returns an empty error array for a valid CONTRACT.md v1.0 AuditReport', () => {
    const errors = validateAuditReport(buildValidReport());
    assert.deepEqual(errors, []);
  });

  it('fails if any required top-level key is missing', () => {
    const requiredKeys = Object.keys(buildValidReport());
    for (const key of requiredKeys) {
      const report = buildValidReport();
      delete report[key];
      const errors = validateAuditReport(report);
      assert.equal(errors.length > 0, true, `Expected missing key "${key}" to fail`);
    }
  });

  it('fails when obsolete or extra keys such as overallStatus are present', () => {
    const report = buildValidReport({ overallStatus: 'INCOMPLETE' });
    const errors = validateAuditReport(report);
    assert.equal(errors.some((e) => e.includes('overallStatus')), true);
  });

  it('fails on invalid enum values (including ERROR overall status)', () => {
    const invalidOverall = validateAuditReport(buildValidReport({ overall: 'ERROR' }));
    assert.equal(invalidOverall.length > 0, true);

    const invalidTypeReport = buildValidReport();
    invalidTypeReport.requirements[0].type = 'security';
    assert.equal(validateAuditReport(invalidTypeReport).length > 0, true);
  });

  it('fails when a required array field is not an array', () => {
    const report = buildValidReport({ claimChecks: null });
    assert.equal(validateAuditReport(report).length > 0, true);
  });

  it('fails on malformed sourceErrors', () => {
    const report = buildValidReport({
      sourceErrors: [
        { source: 'bitbucket', kind: 'timeout', message: '', retryable: 'yes' },
      ],
    });
    const errors = validateAuditReport(report);
    assert.equal(errors.length >= 4, true);
  });

  it('fails on non-UTC or invalid generatedAt timestamps', () => {
    assert.equal(
      validateAuditReport(buildValidReport({ generatedAt: '2026-12-19T12:00:00+05:30' })).length > 0,
      true
    );
    assert.equal(
      validateAuditReport(buildValidReport({ generatedAt: '2026-02-31T00:00:00.000Z' })).length > 0,
      true
    );
  });

  it('fails when an evidence record contains a computed status key', () => {
    const report = buildValidReport();
    report.evidence[0].status = 'VERIFIED';
    const errors = validateAuditReport(report);
    assert.equal(errors.some((e) => e.includes('status')), true);
  });

  it('fails on dangling evidenceIds and duplicate evidence IDs', () => {
    const dangling = buildValidReport();
    dangling.requirements[0].evidenceIds.push('ev-missing-99');
    assert.equal(
      validateAuditReport(dangling).some((e) => e.includes('ev-missing-99')),
      true
    );

    const dup = buildValidReport();
    dup.evidence.push({ ...dup.evidence[0] });
    assert.equal(
      validateAuditReport(dup).some((e) => e.includes('duplicated')),
      true
    );
  });

  it('fails when counts do not match requirements tallies', () => {
    const report = buildValidReport({
      counts: { verified: 2, missing: 0, contradicted: 0, needsReview: 0 },
    });
    const errors = validateAuditReport(report);
    assert.equal(errors.some((e) => e.includes('does not match requirements tally')), true);
  });
});
