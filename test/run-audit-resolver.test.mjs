import test from 'node:test';
import assert from 'node:assert/strict';

import { JiraAdapterError, createJiraAdapter } from '../src/adapters/jira.js';
import { createRunAuditHandler } from '../src/resolvers/jira-issue-data.js';
import { validateAuditReport } from '../src/core/validate.js';

function fakeRoute(strings, ...values) {
  let out = '';
  for (let i = 0; i < strings.length; i += 1) {
    out += strings[i];
    if (i < values.length) out += encodeURIComponent(String(values[i]));
  }
  return out;
}

function makeJsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      return body;
    },
  };
}

test('runAudit resolver returns Jira-only AuditReport with missing GitHub evidence as MISSING', async () => {
  const jira = createJiraAdapter({
    routeFn: fakeRoute,
    async requestJira(path, options) {
      assert.equal(options.method, 'GET');
      if (path.startsWith('/rest/api/3/issue/MOBL-58?fields=')) {
        return makeJsonResponse(200, {
          key: 'MOBL-58',
          self: 'https://one-atlas-fvcb.atlassian.net/rest/api/3/issue/66400',
          fields: {
            summary: '[AgentAudit S2 Test] Verify remote-link, ADF, and comment retrieval',
            status: { name: 'To Do', statusCategory: { key: 'new' } },
            description: {
              type: 'doc',
              version: 1,
              content: [
                { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Acceptance Criteria' }] },
                {
                  type: 'bulletList',
                  content: [
                    { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'CI pipeline passes.' }] }] },
                    { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Initial Forge app scaffold is merged.' }] }] },
                  ],
                },
              ],
            },
          },
        });
      }
      if (path === '/rest/api/3/issue/MOBL-58/remotelink') {
        return makeJsonResponse(200, [
          {
            id: 10133,
            relationship: 'implements',
            object: {
              url: 'https://github.com/pranavvb26-lang/AiAudit/pull/1',
              title: 'chore: add initial Forge app scaffold',
            },
          },
        ]);
      }
      if (path.startsWith('/rest/api/3/issue/MOBL-58/comment')) {
        return makeJsonResponse(200, {
          comments: [
            {
              id: '84900',
              created: '2026-12-19T13:53:46.807Z',
              author: { displayName: 'Pranav Bhardwaj', accountId: 'secret-id' },
              body: {
                type: 'doc',
                version: 1,
                content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Merged the initial Forge scaffold PR #1.' }] }],
              },
            },
          ],
        });
      }
      return makeJsonResponse(404, {});
    },
  });

  const handler = createRunAuditHandler({ jira, provider: null });
  const result = await handler({ context: { extension: { issue: { key: 'MOBL-58' } } } });

  assert.equal(result.ok, true);
  assert.equal(result.error, null);
  assert.deepEqual(result.meta, { mode: 'jira-only', githubConfigured: false });
  assert.equal(result.report.overall, 'INCOMPLETE');
  assert.equal(result.report.issueKey, 'MOBL-58');
  assert.equal(result.report.requirements.length, 2);
  assert.equal(result.report.requirements[0].status, 'MISSING');
  assert.equal(result.report.requirements[1].status, 'MISSING');
  assert.equal(result.report.claimChecks.find((c) => c.id === 'C1').status, 'MISSING');
  assert.equal(result.report.claimChecks.find((c) => c.id === 'C2').status, 'NEEDS_REVIEW');
  assert.equal(result.report.claimChecks.find((c) => c.id === 'C3').status, 'MISSING');
  assert.equal(result.report.claimChecks.find((c) => c.id === 'C4').status, 'MISSING');
  assert.equal(result.report.claimChecks.find((c) => c.id === 'C5').status, 'MISSING');
  assert.equal(result.report.claimChecks.find((c) => c.id === 'C6').status, 'NEEDS_REVIEW');
  assert.deepEqual(result.report.sourceErrors, [
    {
      source: 'github',
      kind: 'unreachable',
      message: 'GitHub provider is not configured.',
      retryable: false,
    },
  ]);
  assert.equal(validateAuditReport(result.report).valid, true);
});

test('runAudit resolver preserves issue criteria when remote links fail with 403', async () => {
  const jira = {
    async getIssue(key) {
      return {
        key,
        url: `https://example.atlassian.net/browse/${key}`,
        summary: 'Summary',
        status: { name: 'To Do', category: 'todo' },
        description: {
          type: 'doc',
          version: 1,
          content: [
            { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Acceptance Criteria' }] },
            {
              type: 'bulletList',
              content: [
                { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'CI pipeline passes.' }] }] },
              ],
            },
          ],
        },
      };
    },
    async getRemoteLinks() {
      throw new JiraAdapterError({
        kind: 'forbidden',
        message: 'Insufficient permissions to read Jira remote links.',
        retryable: false,
        statusCode: 403,
      });
    },
    async getComments() {
      return [];
    },
  };

  const handler = createRunAuditHandler({ jira, provider: null });
  const result = await handler({ context: { extension: { issue: { key: 'PROJ-7' } } } });

  assert.equal(result.ok, true);
  assert.equal(result.report.overall, 'INCOMPLETE');
  assert.equal(result.report.requirements.length, 1);
  assert.equal(result.report.requirements[0].status, 'MISSING');
  assert.equal(result.report.sourceErrors.length, 1);
  assert.equal(result.report.sourceErrors[0].kind, 'forbidden');
  assert.equal(validateAuditReport(result.report).valid, true);
});

test('runAudit resolver rejects missing or malformed issue key without calling Jira', async () => {
  let called = false;
  const jira = {
    async getIssue() { called = true; },
    async getRemoteLinks() { called = true; },
    async getComments() { called = true; },
  };
  const handler = createRunAuditHandler({ jira, provider: null });
  const result = await handler({ context: { extension: { issue: { key: '../invalid' } } } });

  assert.equal(called, false);
  assert.equal(result.ok, false);
  assert.equal(result.report, null);
  assert.equal(result.error.code, 'INVALID_ISSUE_KEY');
});

test('runAudit resolver returns ok: false and JIRA_ISSUE_UNAVAILABLE when issue returns 404 (CONTRACT v1.1 §3.1)', async () => {
  const jira = {
    async getIssue() {
      throw new JiraAdapterError({
        kind: 'not_found',
        message: 'Jira issue PROJ-999 was not found.',
        retryable: false,
        statusCode: 404,
      });
    },
    async getRemoteLinks() { throw new Error('must not be called'); },
    async getComments() { throw new Error('must not be called'); },
  };
  let coreReturnedPartial = false;
  const handler = createRunAuditHandler({
    jira,
    provider: null,
    async runAuditFn(issueKey, deps) {
      const { runAudit } = await import('../src/core/audit.js');
      const partial = await runAudit(issueKey, deps);
      coreReturnedPartial =
        partial.overall === 'NO_CRITERIA' &&
        partial.issueUrl === null &&
        partial.sourceErrors[0]?.kind === 'not_found';
      return partial;
    },
  });
  const result = await handler({ context: { extension: { issue: { key: 'PROJ-999' } } } });

  assert.equal(coreReturnedPartial, true);
  assert.equal(result.ok, false);
  assert.equal(result.report, null);
  assert.deepEqual(result.error, {
    code: 'JIRA_ISSUE_UNAVAILABLE',
    message: 'Jira issue PROJ-999 was not found.',
  });
  assert.deepEqual(result.meta, { mode: 'jira-only', githubConfigured: false });
});

test('runAudit resolver returns ok: false and safe JIRA_ISSUE_UNAVAILABLE when issue returns 403 (CONTRACT v1.1 §3.1)', async () => {
  const jira = {
    async getIssue() {
      throw new JiraAdapterError({
        kind: 'forbidden',
        message: 'Insufficient permissions to read Jira issue PROJ-403.',
        retryable: false,
        statusCode: 403,
      });
    },
    async getRemoteLinks() { throw new Error('must not be called'); },
    async getComments() { throw new Error('must not be called'); },
  };
  const handler = createRunAuditHandler({ jira, provider: null });
  const result = await handler({ context: { extension: { issue: { key: 'PROJ-403' } } } });

  assert.equal(result.ok, false);
  assert.equal(result.report, null);
  assert.deepEqual(result.error, {
    code: 'JIRA_ISSUE_UNAVAILABLE',
    message: 'Insufficient permissions to read Jira issue PROJ-403.',
  });
});

test('Jira-only mode (provider: null) without PR link does NOT emit GitHub unreachable sourceError (CONTRACT v1.1 §8)', async () => {
  const jira = {
    async getIssue(key) {
      return {
        key,
        url: `https://example.atlassian.net/browse/${key}`,
        summary: 'No PR link yet',
        status: { name: 'To Do', category: 'todo' },
        description: {
          type: 'doc',
          version: 1,
          content: [
            { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Acceptance Criteria' }] },
            {
              type: 'bulletList',
              content: [
                { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'CI pipeline passes.' }] }] },
              ],
            },
          ],
        },
      };
    },
    async getRemoteLinks() { return []; },
    async getComments() { return []; },
  };
  const handler = createRunAuditHandler({ jira, provider: null });
  const result = await handler({ context: { extension: { issue: { key: 'PROJ-10' } } } });

  assert.equal(result.ok, true);
  assert.equal(result.report.claimChecks.find((c) => c.id === 'C1').status, 'MISSING');
  assert.deepEqual(result.report.sourceErrors, []);
  assert.equal(validateAuditReport(result.report).valid, true);
});
