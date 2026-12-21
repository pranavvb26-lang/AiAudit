import test from 'node:test';
import assert from 'node:assert/strict';

import { createJiraAdapter } from '../src/adapters/jira.js';
import { createRunAuditHandler } from '../src/resolvers/jira-issue-data.js';
import { runAudit as authoritativeRunAudit } from '../src/core/run-audit.js';
import { validateAuditReport } from '../src/core/schema.js';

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

const SAMPLE_ADF = {
  type: 'doc',
  version: 1,
  content: [
    {
      type: 'heading',
      attrs: { level: 2 },
      content: [{ type: 'text', text: 'Acceptance Criteria' }],
    },
    {
      type: 'bulletList',
      content: [
        {
          type: 'listItem',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: 'CI pipeline passes.' }] }],
        },
      ],
    },
  ],
};

test('issue-key flow: Forge context key reaches resolver -> Jira adapter -> runAudit with normalized data', async () => {
  const requestedPaths = [];
  const jira = createJiraAdapter({
    routeFn: fakeRoute,
    async requestJira(path, options) {
      assert.equal(options.method, 'GET');
      requestedPaths.push(path);
      if (path === '/rest/api/3/issue/MOBL-58?fields=summary,description,status') {
        return makeJsonResponse(200, {
          key: 'MOBL-58',
          self: 'https://one-atlas-fvcb.atlassian.net/rest/api/3/issue/66400',
          fields: {
            summary: 'Verify integration flow',
            description: SAMPLE_ADF,
            status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } },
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
      if (path === '/rest/api/3/issue/MOBL-58/comment?orderBy=created&maxResults=100') {
        return makeJsonResponse(200, {
          comments: [
            {
              id: '84900',
              created: '2026-12-19T13:53:46.807Z',
              author: { displayName: 'Pranav Bhardwaj', accountId: 'private-account-id' },
              body: {
                type: 'doc',
                version: 1,
                content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Merged PR #1.' }] }],
              },
            },
          ],
        });
      }
      return makeJsonResponse(404, {});
    },
  });

  const captured = {};
  const handler = createRunAuditHandler({
    jira,
    provider: null,
    async runAuditFn(receivedKey, deps) {
      captured.issueKey = receivedKey;
      captured.provider = deps.provider;
      // Verify the exact normalized data passed from adapter into runAudit.
      const spyJira = {
        async getIssue(key) {
          captured.getIssueKey = key;
          captured.issue = await deps.jira.getIssue(key);
          return captured.issue;
        },
        async getRemoteLinks(key) {
          captured.getRemoteLinksKey = key;
          captured.remoteLinks = await deps.jira.getRemoteLinks(key);
          return captured.remoteLinks;
        },
        async getComments(key) {
          captured.getCommentsKey = key;
          captured.comments = await deps.jira.getComments(key);
          return captured.comments;
        },
      };
      return authoritativeRunAudit(receivedKey, {
        jira: spyJira,
        provider: deps.provider,
        now: () => '2026-12-19T14:00:00.000Z',
      });
    },
  });

  const result = await handler({
    context: { extension: { issue: { key: '  mobl-58  ' } } },
  });

  assert.equal(captured.issueKey, 'MOBL-58');
  assert.equal(captured.getIssueKey, 'MOBL-58');
  assert.equal(captured.getRemoteLinksKey, 'MOBL-58');
  assert.equal(captured.getCommentsKey, 'MOBL-58');
  assert.equal(captured.provider, null);

  assert.deepEqual(requestedPaths, [
    '/rest/api/3/issue/MOBL-58?fields=summary,description,status',
    '/rest/api/3/issue/MOBL-58/remotelink',
    '/rest/api/3/issue/MOBL-58/comment?orderBy=created&maxResults=100',
  ]);

  assert.deepEqual(captured.issue, {
    key: 'MOBL-58',
    url: 'https://one-atlas-fvcb.atlassian.net/browse/MOBL-58',
    summary: 'Verify integration flow',
    description: SAMPLE_ADF,
    status: { name: 'In Progress', category: 'indeterminate' },
  });
  assert.deepEqual(captured.remoteLinks, [
    {
      id: '10133',
      url: 'https://github.com/pranavvb26-lang/AiAudit/pull/1',
      title: 'chore: add initial Forge app scaffold',
      relationship: 'implements',
    },
  ]);
  assert.deepEqual(captured.comments, [
    {
      id: '84900',
      body: 'Merged PR #1.',
      createdAt: '2026-12-19T13:53:46.807Z',
      author: 'Pranav Bhardwaj',
    },
  ]);

  assert.equal(result.ok, true);
  assert.equal(result.error, null);
  assert.equal(result.report.overall, 'INCOMPLETE');
  assert.equal(result.report.requirements[0].status, 'MISSING');
  assert.deepEqual(result.report.sourceErrors, [
    {
      source: 'github',
      kind: 'unreachable',
      message: 'GitHub provider is not configured.',
      retryable: false,
    },
  ]);
  assert.deepEqual(validateAuditReport(result.report), []);
});

test('issue-key flow: fatal Jira errors (401, 403, 404, 429, 500, network) return JIRA_ISSUE_UNAVAILABLE envelope', async () => {
  const cases = [
    { name: '401', responder: () => makeJsonResponse(401, { message: 'secret-token' }) },
    { name: '403', responder: () => makeJsonResponse(403, { message: 'secret-token' }) },
    { name: '404', responder: () => makeJsonResponse(404, { message: 'secret-token' }) },
    { name: '429', responder: () => makeJsonResponse(429, { message: 'secret-token' }) },
    { name: '500', responder: () => makeJsonResponse(500, { message: 'secret-token' }) },
    {
      name: 'network',
      responder: () => {
        throw new Error('Bearer secret-token');
      },
    },
  ];

  for (const tc of cases) {
    const jira = createJiraAdapter({
      routeFn: fakeRoute,
      requestJira: tc.responder,
    });
    const handler = createRunAuditHandler({ jira, provider: null });
    const result = await handler({
      context: { extension: { issue: { key: 'MOBL-58' } } },
    });

    assert.equal(result.ok, false, `expected ok:false for ${tc.name}`);
    assert.equal(result.report, null, `expected report:null for ${tc.name}`);
    assert.equal(result.error?.code, 'JIRA_ISSUE_UNAVAILABLE', `expected code for ${tc.name}`);
    assert.equal(typeof result.error?.message, 'string');
    assert.equal(result.error.message.includes('secret-token'), false, `leaked secret for ${tc.name}`);
  }
});

test('issue-key flow: resolver does NOT fall back to payload.issueKey or implicit Rovo context', async () => {
  let called = false;
  const jira = {
    async getIssue() { called = true; },
    async getRemoteLinks() { called = true; },
    async getComments() { called = true; },
  };
  const handler = createRunAuditHandler({ jira, provider: null });
  const result = await handler({
    payload: { issueKey: 'MOBL-58' },
    context: { jira: { issueKey: 'MOBL-58' } },
  });

  assert.equal(called, false);
  assert.equal(result.ok, false);
  assert.equal(result.report, null);
  assert.equal(result.error?.code, 'INVALID_ISSUE_KEY');
});
