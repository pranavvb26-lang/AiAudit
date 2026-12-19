/**
 * Test builders for Run B (rules, aggregate, schema) so each unit test can
 * override only the specific field under test.
 */

import { DISCLAIMER } from '../../src/core/schema.js';

export const DEFAULT_TIMESTAMP = '2026-12-19T12:00:00.000Z';

export function buildPrLink(overrides = {}) {
  return {
    id: '10001',
    url: 'https://github.com/acme/app/pull/3',
    owner: 'acme',
    repo: 'app',
    number: 3,
    ...overrides,
  };
}

export function buildPr(overrides = {}) {
  return {
    url: 'https://github.com/acme/app/pull/3',
    owner: 'acme',
    repo: 'app',
    number: 3,
    title: 'PROJ-142: fix login errors',
    body: 'Resolves PROJ-142',
    state: 'merged',
    merged: true,
    headSha: 'abc123',
    ...overrides,
  };
}

export function buildChecks(overrides = {}) {
  return {
    headSha: 'abc123',
    conclusion: 'success',
    status: 'completed',
    checks: [
      {
        name: 'unit-tests',
        status: 'completed',
        conclusion: 'success',
        headSha: 'abc123',
        url: 'https://github.com/acme/app/actions/runs/123',
      },
    ],
    ...overrides,
  };
}

export function buildFacts(overrides = {}) {
  return {
    issueKey: 'PROJ-142',
    issueStatus: { name: 'Done', category: 'done' },
    providerAvailable: true,
    prLink: buildPrLink(),
    otherLinks: [],
    pr: buildPr(),
    files: [
      { path: 'src/auth.js', status: 'modified' },
      { path: 'test/auth.test.js', status: 'added' },
    ],
    checks: buildChecks(),
    comments: [],
    ...overrides,
  };
}

export function buildValidReport(overrides = {}) {
  return {
    auditVersion: '1.0',
    issueKey: 'PROJ-142',
    issueUrl: 'https://example.atlassian.net/browse/PROJ-142',
    generatedAt: DEFAULT_TIMESTAMP,
    overall: 'INCOMPLETE',
    counts: {
      verified: 1,
      missing: 0,
      contradicted: 0,
      needsReview: 1,
    },
    claimChecks: [
      {
        id: 'C1',
        name: 'pr_linked',
        status: 'VERIFIED',
        evidenceIds: ['ev-pr-1'],
        explanation: 'A supported GitHub pull request is linked to the Jira issue.',
        warning: null,
      },
    ],
    requirements: [
      {
        id: 'req-1',
        text: 'CI pipeline passes',
        type: 'ci_pass',
        status: 'VERIFIED',
        method: 'deterministic',
        evidenceIds: ['ev-ci-1'],
        explanation: 'CI checks succeeded on current PR head SHA abc123.',
      },
      {
        id: 'req-2',
        text: 'Invalid login shows error',
        type: 'behavioural',
        status: 'NEEDS_REVIEW',
        method: 'deterministic',
        evidenceIds: ['ev-pr-1', 'ev-ci-1'],
        explanation: 'Behavioural correctness requires human review.',
      },
    ],
    evidence: [
      {
        id: 'ev-pr-1',
        kind: 'pull_request',
        source: 'github',
        url: 'https://github.com/acme/app/pull/3',
        title: 'PROJ-142: fix login errors',
        observedAt: null,
        details: {
          state: 'merged',
          headSha: 'abc123',
          changedPaths: ['src/auth.js', 'test/auth.test.js'],
        },
      },
      {
        id: 'ev-ci-1',
        kind: 'ci_run',
        source: 'github',
        url: 'https://github.com/acme/app/actions/runs/123',
        title: 'unit-tests',
        observedAt: null,
        details: {
          headSha: 'abc123',
          status: 'completed',
          conclusion: 'success',
        },
      },
    ],
    sourceErrors: [],
    recommendations: ['Review behavioural requirements manually.'],
    disclaimer: DISCLAIMER,
    ...overrides,
  };
}
