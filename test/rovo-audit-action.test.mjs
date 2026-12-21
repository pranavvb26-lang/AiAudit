import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { createAuditWorkItemHandler } from '../src/actions/audit-work-item.js';
import { createRunAuditHandler } from '../src/resolvers/jira-issue-data.js';
import {
  TEST_ISSUE_KEY,
  TEST_TIMESTAMP,
  buildIssue,
  buildJira,
  buildRemoteLink,
} from './helpers/fakes.js';

const fixedNow = () => TEST_TIMESTAMP;

async function captureConsoleLogs(fn) {
  const originalLog = console.log;
  const entries = [];
  console.log = (...args) => {
    entries.push(args.map((arg) => (typeof arg === 'string' ? arg : JSON.stringify(arg))).join(' '));
  };
  try {
    const result = await fn();
    return { result, logs: entries.join('\n') };
  } finally {
    console.log = originalLog;
  }
}

function makeValidReport(overrides = {}) {
  return {
    auditVersion: '1.0',
    issueKey: 'MOBL-58',
    issueUrl: 'https://one-atlas-fvcb.atlassian.net/browse/MOBL-58',
    generatedAt: fixedNow(),
    overall: 'INCOMPLETE',
    counts: { verified: 0, missing: 1, contradicted: 0, needsReview: 0 },
    requirements: [
      {
        id: 'req-1',
        text: 'CI pipeline passes',
        type: 'ci_pass',
        status: 'MISSING',
        method: 'deterministic',
        evidenceIds: [],
        explanation: 'Checks unavailable.',
      },
    ],
    claimChecks: [],
    evidence: [],
    sourceErrors: [],
    recommendations: [],
    disclaimer: 'This audit evaluates available evidence.',
    ...overrides,
  };
}

function makeValidEvidence(overrides = {}) {
  return {
    id: 'ev-1',
    kind: 'pull_request',
    source: 'github',
    title: 'PR #1',
    url: 'https://github.com/acme/app/pull/1',
    observedAt: null,
    details: { state: 'merged', headSha: 'abc123' },
    ...overrides,
  };
}

function makeValidClaimCheck(overrides = {}) {
  return {
    id: 'C1',
    name: 'pr_linked',
    status: 'MISSING',
    evidenceIds: [],
    explanation: 'No supported PR linked.',
    warning: null,
    ...overrides,
  };
}

function makeJiraWithCommentAndPr() {
  return buildJira({
    async getIssue() {
      return buildIssue({
        key: 'MOBL-58',
        url: 'https://one-atlas-fvcb.atlassian.net/browse/MOBL-58',
        summary: 'Sensitive summary text',
      });
    },
    async getRemoteLinks() {
      return [
        buildRemoteLink({
          id: '10133',
          url: 'https://github.com/pranavvb26-lang/AiAudit/pull/1',
          title: 'chore: add initial Forge app scaffold',
        }),
      ];
    },
    async getComments() {
      return [
        {
          id: '84900',
          body: 'PRIVATE_COMMENT_BODY_MARKER Merged PR #1.',
          createdAt: '2026-12-19T13:53:46.807Z',
          author: 'PRIVATE_AUTHOR_DISPLAY_NAME',
        },
      ];
    },
  });
}

describe('createAuditWorkItemHandler', () => {
  it('passes normalized explicit issueKey through expected context shape and preserves verdicts and method', async () => {
    let receivedReq = null;
    const sharedHandler = createRunAuditHandler({
      jira: makeJiraWithCommentAndPr(),
      provider: null,
    });
    const spyHandler = async (req) => {
      receivedReq = req;
      return sharedHandler(req);
    };

    const action = createAuditWorkItemHandler({ runAuditHandler: spyHandler });
    const { result, logs } = await captureConsoleLogs(() =>
      action({ issueKey: '  mobl-58  ' })
    );

    assert.deepEqual(receivedReq, {
      context: { extension: { issue: { key: 'MOBL-58' } } },
    });
    assert.equal(result.action, 'audit-work-item');
    assert.equal(result.ok, true);
    assert.equal(result.error, null);
    assert.equal(result.requestedIssueKey, 'MOBL-58');
    assert.deepEqual(result.meta, { mode: 'jira-only', githubConfigured: false });
    assert.equal(result.report.issueKey, 'MOBL-58');
    assert.equal(result.report.overall, 'INCOMPLETE');
    assert.deepEqual(result.report.counts, {
      verified: 0,
      missing: 1,
      contradicted: 0,
      needsReview: 1,
    });
    assert.equal(result.report.requirements.every((r) => r.method === 'deterministic'), true);
    assert.equal(result.report.claimChecks.find((c) => c.id === 'C1').status, 'MISSING');
    assert.equal(result.report.claimChecks.find((c) => c.id === 'C6').status, 'NEEDS_REVIEW');
    assert.deepEqual(result.report.sourceErrors, [
      {
        source: 'github',
        kind: 'unreachable',
        message: 'GitHub provider is unavailable or not configured.',
        retryable: false,
      },
    ]);

    assert.equal(Object.hasOwn(result, 'overall'), false);
    assert.equal(Object.hasOwn(result, 'counts'), false);
    assert.equal(Object.hasOwn(result, 'requirements'), false);
    const serializedResponse = JSON.stringify(result);
    assert.equal(serializedResponse.includes('PRIVATE_COMMENT_BODY_MARKER'), false);
    assert.equal(serializedResponse.includes('PRIVATE_AUTHOR_DISPLAY_NAME'), false);

    assert.equal(logs.includes('[agentaudit-rovo-audit]'), true);
    assert.equal(logs.includes('PRIVATE_COMMENT_BODY_MARKER'), false);
    assert.equal(logs.includes('PRIVATE_AUTHOR_DISPLAY_NAME'), false);
    assert.equal(logs.includes('Sensitive summary text'), false);
  });

  it('rejects missing, empty, whitespace, and non-string issue keys without calling the shared handler', async () => {
    let calls = 0;
    const action = createAuditWorkItemHandler({
      runAuditHandler: async () => {
        calls += 1;
        return {};
      },
    });

    for (const payload of [
      undefined,
      null,
      {},
      { issueKey: '' },
      { issueKey: '   ' },
      { issueKey: 123 },
      { issueKey: ['MOBL-58'] },
    ]) {
      const { result } = await captureConsoleLogs(() => action(payload));
      assert.equal(result.ok, false);
      assert.equal(result.report, null);
      assert.equal(result.requestedIssueKey, null);
      assert.equal(result.error.code, 'INVALID_ISSUE_KEY');
    }
    assert.equal(calls, 0);
  });

  it('rejects malformed issue keys without calling Jira or reflecting malicious input in response or logs', async () => {
    let calls = 0;
    const action = createAuditWorkItemHandler({
      runAuditHandler: async () => {
        calls += 1;
        return {};
      },
    });

    const malicious = '../invalid-key?token=SECRET_VALUE';
    const { result, logs } = await captureConsoleLogs(() =>
      action({ issueKey: malicious })
    );

    assert.equal(calls, 0);
    assert.equal(result.ok, false);
    assert.equal(result.report, null);
    assert.equal(result.requestedIssueKey, null);
    assert.equal(result.error.code, 'INVALID_ISSUE_KEY');

    const serializedResponse = JSON.stringify(result);
    assert.equal(serializedResponse.includes(malicious), false);
    assert.equal(serializedResponse.includes('SECRET_VALUE'), false);
    assert.equal(serializedResponse.includes('../invalid-key'), false);
    assert.equal(logs.includes(malicious), false);
    assert.equal(logs.includes('SECRET_VALUE'), false);
    assert.equal(logs.includes('../invalid-key'), false);
  });

  it('never infers an issue key from payload.context or other fields', async () => {
    let calls = 0;
    const action = createAuditWorkItemHandler({
      runAuditHandler: async () => {
        calls += 1;
        return {};
      },
    });

    const { result } = await captureConsoleLogs(() =>
      action({
        context: {
          jira: { issueKey: 'MOBL-58', projectKey: 'MOBL' },
          extension: { issue: { key: 'MOBL-58' } },
        },
        key: 'MOBL-58',
      })
    );

    assert.equal(calls, 0);
    assert.equal(result.ok, false);
    assert.equal(result.report, null);
    assert.equal(result.requestedIssueKey, null);
    assert.equal(result.error.code, 'INVALID_ISSUE_KEY');
  });

  it('returns ok: false and AUDIT_FAILED for empty responses, ok:false without error, invalid metadata, and malformed items', async () => {
    const validReq = makeValidReport().requirements[0];
    const cases = [
      undefined,
      null,
      'bad',
      {},
      { ok: false, report: null, error: null },
      { ok: true, error: null, meta: { mode: 'jira-only', githubConfigured: false }, report: null },
      { ok: true, error: null, report: [] },
      // Invalid top-level metadata
      { ok: true, error: null, report: makeValidReport({ auditVersion: '2.0' }) },
      { ok: true, error: null, report: makeValidReport({ generatedAt: '2026-12-19T12:00:00+05:30' }) },
      { ok: true, error: null, report: makeValidReport({ disclaimer: '' }) },
      { ok: true, error: null, report: makeValidReport({ overall: 'NOT_AN_OVERALL' }) },
      // Invalid counts
      { ok: true, error: null, report: makeValidReport({ counts: { verified: -1, missing: 0, contradicted: 0, needsReview: 0 } }) },
      { ok: true, error: null, report: makeValidReport({ counts: { verified: 1.5, missing: 0, contradicted: 0, needsReview: 0 } }) },
      { ok: true, error: null, report: makeValidReport({ counts: { verified: '1', missing: 0, contradicted: 0, needsReview: 0 } }) },
      { ok: true, error: null, report: makeValidReport({ counts: { verified: 0, missing: 0, contradicted: 0 } }) },
      // Invalid requirements
      { ok: true, error: null, report: makeValidReport({ requirements: [null] }) },
      { ok: true, error: null, report: makeValidReport({ requirements: [{ ...validReq, id: '' }] }) },
      { ok: true, error: null, report: makeValidReport({ requirements: [{ ...validReq, type: 'unknown_type' }] }) },
      { ok: true, error: null, report: makeValidReport({ requirements: [{ ...validReq, status: 'PASSED' }] }) },
      { ok: true, error: null, report: makeValidReport({ requirements: [{ ...validReq, method: 'llm' }] }) },
      { ok: true, error: null, report: makeValidReport({ requirements: [{ ...validReq, evidenceIds: [123] }] }) },
      { ok: true, error: null, report: makeValidReport({ requirements: [{ ...validReq, explanation: null }] }) },
      // Invalid claimChecks
      { ok: true, error: null, report: makeValidReport({ claimChecks: ['bad'] }) },
      { ok: true, error: null, report: makeValidReport({ claimChecks: [makeValidClaimCheck({ status: 'OK' })] }) },
      { ok: true, error: null, report: makeValidReport({ claimChecks: [makeValidClaimCheck({ warning: 99 })] }) },
      { ok: true, error: null, report: makeValidReport({ claimChecks: [makeValidClaimCheck({ evidenceIds: [''] })] }) },
      { ok: true, error: null, report: makeValidReport({ claimChecks: [makeValidClaimCheck({ explanation: '' })] }) },
      // Invalid evidence
      { ok: true, error: null, report: makeValidReport({ evidence: [123] }) },
      { ok: true, error: null, report: makeValidReport({ evidence: [makeValidEvidence({ kind: 'bad_kind' })] }) },
      { ok: true, error: null, report: makeValidReport({ evidence: [makeValidEvidence({ source: 'gitlab' })] }) },
      { ok: true, error: null, report: makeValidReport({ evidence: [makeValidEvidence({ observedAt: 'not-a-timestamp' })] }) },
      { ok: true, error: null, report: makeValidReport({ evidence: [makeValidEvidence({ details: 'not-an-object' })] }) },
      // Invalid sourceErrors
      { ok: true, error: null, report: makeValidReport({ sourceErrors: [[]] }) },
      { ok: true, error: null, report: makeValidReport({ sourceErrors: [{ source: 'unknown_src', kind: 'forbidden', message: 'SECRET', retryable: false }] }) },
      { ok: true, error: null, report: makeValidReport({ sourceErrors: [{ source: 'github', kind: 'unknown_kind', message: 'SECRET', retryable: false }] }) },
      { ok: true, error: null, report: makeValidReport({ sourceErrors: [{ source: 'github', kind: 'forbidden', message: 'SECRET', retryable: 'false' }] }) },
      // Invalid recommendations
      { ok: true, error: null, report: makeValidReport({ recommendations: [42] }) },
    ];

    for (const upstream of cases) {
      const action = createAuditWorkItemHandler({
        runAuditHandler: async () => upstream,
      });
      const { result, logs } = await captureConsoleLogs(() => action({ issueKey: 'MOBL-58' }));
      assert.equal(result.ok, false);
      assert.equal(result.report, null);
      assert.equal(result.error.code, 'AUDIT_FAILED');
      assert.equal(
        result.error.message,
        'An unexpected error occurred while running the audit action.'
      );
      assert.equal(JSON.stringify(result).includes('SECRET'), false);
      assert.equal(logs.includes('SECRET'), false);
    }
  });

  it('hardens evidence titles while preserving ordinary safe labels', async () => {
    const longTitle = 'A'.repeat(121);
    const action = createAuditWorkItemHandler({
      runAuditHandler: async () => ({
        ok: true,
        error: null,
        meta: { mode: 'full', githubConfigured: true },
        report: makeValidReport({
          evidence: [
            makeValidEvidence({ id: 'ev-ok-pr', kind: 'pull_request', title: 'PR #1' }),
            makeValidEvidence({ id: 'ev-ok-ci', kind: 'ci_run', title: 'unit-tests' }),
            makeValidEvidence({ id: 'ev-ok-status', kind: 'jira_status', source: 'jira', title: 'To Do', url: null, details: { name: 'To Do', category: 'todo' } }),
            makeValidEvidence({ id: 'ev-obj', title: { secret: 'OBJ_SECRET' } }),
            makeValidEvidence({ id: 'ev-arr', title: ['ARR_SECRET'] }),
            makeValidEvidence({ id: 'ev-num', title: 12345 }),
            makeValidEvidence({ id: 'ev-long', title: longTitle }),
            makeValidEvidence({ id: 'ev-bearer', title: 'Authorization: Bearer SECRET_TOK' }),
            makeValidEvidence({ id: 'ev-basic', title: 'Basic dXNlcjpwYXNz' }),
            makeValidEvidence({ id: 'ev-ghp', title: 'Fix ghp_FAKE123456' }),
            makeValidEvidence({ id: 'ev-atatt', title: 'ATATT3xFfGF0_ATLASSIAN_SECRET' }),
            makeValidEvidence({ id: 'ev-url-cred', title: 'https://user:pass@github.com/org/repo' }),
            makeValidEvidence({ id: 'ev-query', title: 'https://api.github.com/r?access_token=QRY_SECRET' }),
            makeValidEvidence({ id: 'ev-comment', kind: 'jira_comment', source: 'jira', title: 'Author Name', url: null, details: { text: 'body' } }),
          ],
        }),
      }),
    });

    const { result } = await captureConsoleLogs(() => action({ issueKey: 'MOBL-58' }));
    assert.equal(result.ok, true);
    const byId = Object.fromEntries(result.report.evidence.map((e) => [e.id, e]));
    assert.equal(byId['ev-ok-pr'].title, 'PR #1');
    assert.equal(byId['ev-ok-ci'].title, 'unit-tests');
    assert.equal(byId['ev-ok-status'].title, 'To Do');
    for (const badId of [
      'ev-obj',
      'ev-arr',
      'ev-num',
      'ev-long',
      'ev-bearer',
      'ev-basic',
      'ev-ghp',
      'ev-atatt',
      'ev-url-cred',
      'ev-query',
      'ev-comment',
    ]) {
      assert.equal(byId[badId].title, null, `expected null title for ${badId}`);
    }

    const serialized = JSON.stringify(result);
    for (const leaked of [
      'OBJ_SECRET',
      'ARR_SECRET',
      longTitle,
      'SECRET_TOK',
      'dXNlcjpwYXNz',
      'ghp_FAKE123456',
      'ATATT3xFfGF0_ATLASSIAN_SECRET',
      'user:pass',
      'QRY_SECRET',
      'Author Name',
    ]) {
      assert.equal(serialized.includes(leaked), false, `leaked ${leaked}`);
    }
  });

  it('strips extra properties from counts so they never appear in response or logs', async () => {
    const action = createAuditWorkItemHandler({
      runAuditHandler: async () => ({
        ok: true,
        error: null,
        meta: { mode: 'jira-only', githubConfigured: false },
        report: makeValidReport({
          counts: {
            verified: 0,
            missing: 1,
            contradicted: 0,
            needsReview: 0,
            secretExtraKey: 'LEAKED_COUNT_VALUE',
          },
        }),
      }),
    });

    const { result, logs } = await captureConsoleLogs(() => action({ issueKey: 'MOBL-58' }));
    assert.equal(result.ok, true);
    assert.deepEqual(result.report.counts, {
      verified: 0,
      missing: 1,
      contradicted: 0,
      needsReview: 0,
    });
    assert.equal(JSON.stringify(result).includes('secretExtraKey'), false);
    assert.equal(JSON.stringify(result).includes('LEAKED_COUNT_VALUE'), false);
    assert.equal(logs.includes('secretExtraKey'), false);
    assert.equal(logs.includes('LEAKED_COUNT_VALUE'), false);
  });

  it('maps known and unknown error codes and valid source/kind pairs to safe static messages', async () => {
    const action = createAuditWorkItemHandler({
      runAuditHandler: async () => ({
        ok: true,
        error: {
          code: 'CUSTOM_UNKNOWN_CODE',
          message:
            'Authorization: Basic dXNlcjpwYXNz Bearer "quoted_secret" https://api.github.com/r?access_token=QUERY_SECRET x-api-key: API_KEY_SECRET cookie: session=COOKIE_SECRET ATATT3xFfGF0_ATLASSIAN_SECRET 712020:1317108b-dc98-4b58-b63a-2e5e840528f7',
        },
        meta: { mode: 'full', githubConfigured: true },
        report: makeValidReport({
          sourceErrors: [
            {
              source: 'github',
              kind: 'forbidden',
              message: 'Authorization: Basic dXNlcjpwYXNz Bearer "gh_quoted"',
              retryable: false,
            },
            {
              source: 'jira',
              kind: 'rate_limited',
              message: 'cookie: session=JIRA_COOKIE_SECRET x-api-key: JIRA_KEY',
              retryable: true,
            },
          ],
        }),
      }),
    });

    const { result, logs } = await captureConsoleLogs(() => action({ issueKey: 'MOBL-58' }));
    assert.deepEqual(result.error, {
      code: 'CUSTOM_UNKNOWN_CODE',
      message: 'An unexpected error occurred while running the audit action.',
    });
    assert.deepEqual(result.report.sourceErrors, [
      {
        source: 'github',
        kind: 'forbidden',
        message: 'GitHub API access forbidden.',
        retryable: false,
      },
      {
        source: 'jira',
        kind: 'rate_limited',
        message: 'Jira API rate limit exceeded.',
        retryable: true,
      },
    ]);

    const combined = `${JSON.stringify(result)}\n${logs}`;
    for (const secret of [
      'dXNlcjpwYXNz',
      'quoted_secret',
      'QUERY_SECRET',
      'API_KEY_SECRET',
      'COOKIE_SECRET',
      'ATATT3xFfGF0_ATLASSIAN_SECRET',
      '712020:1317108b-dc98-4b58-b63a-2e5e840528f7',
      'gh_quoted',
      'JIRA_COOKIE_SECRET',
      'JIRA_KEY',
    ]) {
      assert.equal(combined.includes(secret), false, `leaked ${secret}`);
    }
  });

  it('validates issueUrl and evidence[].url, rejecting credential-bearing and non-HTTP URLs', async () => {
    const action = createAuditWorkItemHandler({
      runAuditHandler: async () => ({
        ok: true,
        error: null,
        meta: { mode: 'full', githubConfigured: true },
        report: makeValidReport({
          issueUrl: 'https://user:pass@one-atlas-fvcb.atlassian.net/browse/MOBL-58',
          evidence: [
            makeValidEvidence({ id: 'ev-pr-1', url: 'https://github.com/acme/app/pull/1' }),
            makeValidEvidence({ id: 'ev-link-1', kind: 'jira_link', source: 'jira', url: 'https://token@github.com/acme/app/pull/2', details: {} }),
            makeValidEvidence({ id: 'ev-link-2', kind: 'jira_link', source: 'jira', url: 'javascript:alert(1)', details: {} }),
            makeValidEvidence({ id: 'ev-link-3', kind: 'jira_link', source: 'jira', url: 'file:///etc/passwd', details: {} }),
            makeValidEvidence({ id: 'ev-link-4', kind: 'jira_link', source: 'jira', url: 'not-a-valid-url', details: {} }),
          ],
        }),
      }),
    });

    const { result } = await captureConsoleLogs(() => action({ issueKey: 'MOBL-58' }));
    assert.equal(result.report.issueUrl, null);
    const byId = Object.fromEntries(result.report.evidence.map((e) => [e.id, e]));
    assert.equal(byId['ev-pr-1'].url, 'https://github.com/acme/app/pull/1');
    assert.equal(byId['ev-link-1'].url, null);
    assert.equal(byId['ev-link-2'].url, null);
    assert.equal(byId['ev-link-3'].url, null);
    assert.equal(byId['ev-link-4'].url, null);
    assert.equal(JSON.stringify(result).includes('user:pass'), false);
    assert.equal(JSON.stringify(result).includes('token@'), false);
  });

  it('preserves valid Jira-only partial report when remote links fail', async () => {
    const sharedHandler = createRunAuditHandler({
      jira: buildJira({
        async getRemoteLinks() {
          throw Object.assign(new Error('Forbidden.'), {
            kind: 'forbidden',
            retryable: false,
          });
        },
      }),
      provider: null,
    });
    const action = createAuditWorkItemHandler({ runAuditHandler: sharedHandler });

    const { result, logs } = await captureConsoleLogs(() =>
      action({ issueKey: TEST_ISSUE_KEY })
    );

    assert.equal(result.ok, true);
    assert.equal(result.report.overall, 'INCOMPLETE');
    assert.equal(result.report.requirements.length, 2);
    assert.equal(result.report.sourceErrors.length, 1);
    assert.deepEqual(result.report.sourceErrors[0], {
      source: 'jira',
      kind: 'forbidden',
      message: 'Insufficient permissions to read Jira data.',
      retryable: false,
    });
    assert.equal(logs.includes('Forbidden.'), false);
  });

  it('preserves JIRA_ISSUE_UNAVAILABLE error envelope with safe static message', async () => {
    const sharedHandler = createRunAuditHandler({
      jira: buildJira({
        async getIssue() {
          const err = new Error('Sensitive backend error secret-token');
          err.kind = 'not_found';
          err.retryable = false;
          throw err;
        },
      }),
      provider: null,
    });
    const action = createAuditWorkItemHandler({ runAuditHandler: sharedHandler });

    const { result, logs } = await captureConsoleLogs(() =>
      action({ issueKey: 'MOBL-99999' })
    );

    assert.equal(result.ok, false);
    assert.equal(result.report, null);
    assert.deepEqual(result.error, {
      code: 'JIRA_ISSUE_UNAVAILABLE',
      message: 'Jira issue could not be retrieved or is not accessible.',
    });
    assert.deepEqual(result.meta, { mode: 'jira-only', githubConfigured: false });
    assert.equal(JSON.stringify(result).includes('secret-token'), false);
    assert.equal(logs.includes('secret-token'), false);
    assert.equal(logs.includes('JIRA_ISSUE_UNAVAILABLE'), true);
  });

  it('handles unexpected thrown errors with AUDIT_FAILED without leaking secrets or stack traces', async () => {
    const action = createAuditWorkItemHandler({
      runAuditHandler: async () => {
        throw new Error('Bearer SUPER_SECRET_TOKEN accountId:712020:abc');
      },
    });

    const { result, logs } = await captureConsoleLogs(() =>
      action({ issueKey: 'MOBL-58' })
    );

    assert.equal(result.ok, false);
    assert.equal(result.report, null);
    assert.deepEqual(result.error, {
      code: 'AUDIT_FAILED',
      message: 'An unexpected error occurred while running the audit action.',
    });
    const combined = `${JSON.stringify(result)}\n${logs}`;
    assert.equal(combined.includes('SUPER_SECRET_TOKEN'), false);
    assert.equal(combined.includes('Bearer'), false);
    assert.equal(combined.includes('712020:abc'), false);
  });

  it('allowlists safe scalar evidence metadata and redacts comment details and author names', async () => {
    const action = createAuditWorkItemHandler({
      runAuditHandler: async () => ({
        ok: true,
        error: null,
        meta: { mode: 'full', githubConfigured: true },
        report: makeValidReport({
          counts: { verified: 1, missing: 0, contradicted: 0, needsReview: 0 },
          requirements: [
            {
              id: 'req-1',
              text: 'CI pipeline passes',
              type: 'ci_pass',
              status: 'VERIFIED',
              method: 'deterministic',
              evidenceIds: ['ev-ci-1'],
              explanation: 'Passed on head.',
            },
          ],
          evidence: [
            {
              id: 'ev-pr-1',
              kind: 'pull_request',
              source: 'github',
              title: 'PR #1',
              url: 'https://github.com/acme/app/pull/1',
              observedAt: null,
              details: {
                state: 'merged',
                headSha: 'abc123',
                changedPaths: ['src/huge-file-list.js'],
                extraUnsafe: { token: 'LEAK_ME' },
              },
            },
            {
              id: 'ev-ci-1',
              kind: 'ci_run',
              source: 'github',
              title: 'unit-tests',
              url: 'https://github.com/acme/app/actions/runs/1',
              observedAt: null,
              details: {
                headSha: 'abc123',
                status: 'completed',
                conclusion: 'success',
                rawLog: 'DO_NOT_EXPOSE',
              },
            },
            {
              id: 'ev-status-1',
              kind: 'jira_status',
              source: 'jira',
              title: 'To Do',
              url: null,
              observedAt: null,
              details: {
                name: 'To Do',
                category: 'todo',
                nested: { secret: 'NOPE' },
              },
            },
            {
              id: 'ev-link-1',
              kind: 'jira_link',
              source: 'jira',
              title: 'Design doc',
              url: 'https://example.com/design',
              observedAt: null,
              details: { url: 'https://example.com/design', extra: 'SKIP' },
            },
            {
              id: 'ev-jc-1',
              kind: 'jira_comment',
              source: 'jira',
              title: 'Should Be Redacted',
              url: null,
              observedAt: fixedNow(),
              details: { text: 'Raw comment body', author: 'accountId:secret-acct' },
            },
          ],
        }),
      }),
    });

    const first = await captureConsoleLogs(() => action({ issueKey: 'MOBL-58' }));
    const second = await captureConsoleLogs(() => action({ issueKey: 'MOBL-58' }));

    assert.equal(JSON.stringify(first.result), JSON.stringify(second.result));
    assert.equal(first.result.report.requirements[0].method, 'deterministic');

    const byId = Object.fromEntries(first.result.report.evidence.map((e) => [e.id, e]));
    assert.deepEqual(byId['ev-pr-1'].details, { state: 'merged', headSha: 'abc123' });
    assert.deepEqual(byId['ev-ci-1'].details, {
      headSha: 'abc123',
      status: 'completed',
      conclusion: 'success',
    });
    assert.deepEqual(byId['ev-status-1'].details, { name: 'To Do', category: 'todo' });
    assert.equal(Object.hasOwn(byId['ev-link-1'], 'details'), false);
    assert.equal(byId['ev-jc-1'].title, null);
    assert.equal(Object.hasOwn(byId['ev-jc-1'], 'details'), false);

    const serialized = JSON.stringify(first.result);
    for (const leaked of [
      'src/huge-file-list.js',
      'LEAK_ME',
      'DO_NOT_EXPOSE',
      'NOPE',
      'SKIP',
      'Should Be Redacted',
      'Raw comment body',
      'secret-acct',
    ]) {
      assert.equal(serialized.includes(leaked), false, `response leaked ${leaked}`);
    }
  });
});
