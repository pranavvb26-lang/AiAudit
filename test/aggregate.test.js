import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { aggregate } from '../src/core/aggregate.js';

describe('aggregate', () => {
  it('returns NO_CRITERIA and zero counts when requirements are empty, even if claimChecks exist', () => {
    const result = aggregate({
      requirements: [],
      claimChecks: [{ id: 'C4', status: 'CONTRADICTED' }],
    });

    assert.deepEqual(result, {
      overall: 'NO_CRITERIA',
      counts: { verified: 0, missing: 0, contradicted: 0, needsReview: 0 },
    });
  });

  it('returns FAILED when any requirement is CONTRADICTED', () => {
    const result = aggregate({
      requirements: [
        { id: 'req-1', status: 'VERIFIED' },
        { id: 'req-2', status: 'CONTRADICTED' },
        { id: 'req-3', status: 'MISSING' },
      ],
      claimChecks: [],
    });

    assert.deepEqual(result, {
      overall: 'FAILED',
      counts: { verified: 1, missing: 1, contradicted: 1, needsReview: 0 },
    });
  });

  it('returns FAILED when all requirements are VERIFIED but a claim check is CONTRADICTED, counting requirements only', () => {
    const result = aggregate({
      requirements: [
        { id: 'req-1', status: 'VERIFIED' },
        { id: 'req-2', status: 'VERIFIED' },
      ],
      claimChecks: [
        { id: 'C1', status: 'VERIFIED' },
        { id: 'C4', status: 'CONTRADICTED' },
        { id: 'C6', status: 'MISSING' },
      ],
    });

    assert.deepEqual(result, {
      overall: 'FAILED',
      counts: { verified: 2, missing: 0, contradicted: 0, needsReview: 0 },
    });
  });

  it('returns INCOMPLETE when requirements have MISSING or NEEDS_REVIEW without contradictions', () => {
    const missingOnly = aggregate({
      requirements: [
        { id: 'req-1', status: 'VERIFIED' },
        { id: 'req-2', status: 'MISSING' },
      ],
      claimChecks: [{ id: 'C1', status: 'MISSING' }],
    });
    assert.deepEqual(missingOnly, {
      overall: 'INCOMPLETE',
      counts: { verified: 1, missing: 1, contradicted: 0, needsReview: 0 },
    });

    const needsReviewOnly = aggregate({
      requirements: [{ id: 'req-1', status: 'NEEDS_REVIEW' }],
      claimChecks: [],
    });
    assert.deepEqual(needsReviewOnly, {
      overall: 'INCOMPLETE',
      counts: { verified: 0, missing: 0, contradicted: 0, needsReview: 1 },
    });
  });

  it('returns VERIFIED only when all requirements are VERIFIED and no claim check is CONTRADICTED', () => {
    const result = aggregate({
      requirements: [
        { id: 'req-1', status: 'VERIFIED' },
        { id: 'req-2', status: 'VERIFIED' },
      ],
      claimChecks: [
        { id: 'C1', status: 'VERIFIED' },
        { id: 'C6', status: 'MISSING' },
      ],
    });

    assert.deepEqual(result, {
      overall: 'VERIFIED',
      counts: { verified: 2, missing: 0, contradicted: 0, needsReview: 0 },
    });
  });
});
