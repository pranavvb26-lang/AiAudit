import test from 'node:test';
import assert from 'node:assert/strict';

import {
  InvalidIssueKeyError,
  JiraAdapterError,
  createJiraAdapter,
  isValidIssueKey,
  normalizeIssueKey,
} from '../src/adapters/jira.js';
import { createGetJiraIssueDataHandler } from '../src/resolvers/jira-issue-data.js';

function fakeRoute(strings, ...values) {
  let out = '';
  for (let i = 0; i < strings.length; i += 1) {
    out += strings[i];
    if (i < values.length) {
      out += encodeURIComponent(String(values[i]));
    }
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

function makeCallsRecorder(responder) {
  const calls = [];
  async function requestJira(path, options) {
    calls.push({ path, options });
    return responder(path, options, calls.length - 1);
  }
  return { calls, requestJira };
}

test('issue key validation accepts valid keys and normalizes case', () => {
  assert.equal(isValidIssueKey('TEST-123'), true);
  assert.equal(isValidIssueKey('PROJ_1-42'), true);
  assert.equal(isValidIssueKey(' proj-7 '), true);
  assert.equal(normalizeIssueKey('proj-7'), 'PROJ-7');
  assert.equal(normalizeIssueKey('  ab_2-99  '), 'AB_2-99');
});

test('issue key validation rejects missing or malformed keys', () => {
  const invalidKeys = [
    undefined,
    null,
    '',
    '   ',
    123,
    'PROJ',
    '123-45',
    'PROJ-0',
    'PROJ-12;DROP',
    '../rest/api/3/issue/1',
    'PROJ-1/comment',
    'PROJ-1?expand=names',
    `${'A'.repeat(63)}-1`,
  ];

  for (const key of invalidKeys) {
    assert.equal(isValidIssueKey(key), false, `expected invalid: ${String(key)}`);
    assert.throws(() => normalizeIssueKey(key), InvalidIssueKeyError);
  }
});

test('getIssue maps Jira v3 response to CONTRACT.md section 4.1 and requests minimal fields via GET', async () => {
  const adfDescription = {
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
            content: [
              {
                type: 'paragraph',
                content: [{ type: 'text', text: 'CI pipeline passes' }],
              },
            ],
          },
        ],
      },
    ],
  };

  const recorder = makeCallsRecorder(() =>
    makeJsonResponse(200, {
      key: 'PROJ-142',
      self: 'https://example.atlassian.net/rest/api/3/issue/10001',
      fields: {
        summary: 'Fix login errors',
        description: adfDescription,
        status: {
          name: 'Done',
          statusCategory: { key: 'done' },
        },
        secretInternalField: 'should-not-appear',
      },
    })
  );

  const jira = createJiraAdapter({ requestJira: recorder.requestJira, routeFn: fakeRoute });
  const issue = await jira.getIssue('proj-142');

  assert.deepEqual(issue, {
    key: 'PROJ-142',
    url: 'https://example.atlassian.net/browse/PROJ-142',
    summary: 'Fix login errors',
    description: adfDescription,
    status: {
      name: 'Done',
      category: 'done',
    },
  });

  assert.equal(recorder.calls.length, 1);
  assert.equal(recorder.calls[0].path, '/rest/api/3/issue/PROJ-142?fields=summary,description,status');
  assert.equal(recorder.calls[0].options.method, 'GET');
  assert.deepEqual(recorder.calls[0].options.headers, { Accept: 'application/json' });
});

test('getIssue normalizes Jira statusCategory keys (new -> todo, indeterminate, unknown)', async () => {
  const cases = [
    ['new', 'todo'],
    ['indeterminate', 'indeterminate'],
    ['done', 'done'],
    ['undefined', 'unknown'],
    [null, 'unknown'],
  ];

  for (const [jiraKey, expected] of cases) {
    const recorder = makeCallsRecorder(() =>
      makeJsonResponse(200, {
        key: 'TEST-1',
        self: 'https://example.atlassian.net/rest/api/3/issue/1',
        fields: {
          summary: 'Sample',
          description: null,
          status: {
            name: 'Some Status',
            statusCategory: jiraKey === null ? undefined : { key: jiraKey },
          },
        },
      })
    );
    const jira = createJiraAdapter({ requestJira: recorder.requestJira, routeFn: fakeRoute });
    const issue = await jira.getIssue('TEST-1');
    assert.equal(issue.status.category, expected);
    assert.equal(issue.description, null);
  }
});

test('getRemoteLinks maps remote links and issues GET request only', async () => {
  const recorder = makeCallsRecorder(() =>
    makeJsonResponse(200, [
      {
        id: 10001,
        relationship: 'implements',
        object: {
          url: 'https://github.com/acme/app/pull/3',
          title: 'Fix login errors',
        },
      },
      {
        id: '10002',
        object: {
          url: 'https://example.com/doc',
        },
      },
    ])
  );

  const jira = createJiraAdapter({ requestJira: recorder.requestJira, routeFn: fakeRoute });
  const links = await jira.getRemoteLinks('PROJ-142');

  assert.deepEqual(links, [
    {
      id: '10001',
      url: 'https://github.com/acme/app/pull/3',
      title: 'Fix login errors',
      relationship: 'implements',
    },
    {
      id: '10002',
      url: 'https://example.com/doc',
      title: null,
      relationship: null,
    },
  ]);

  assert.equal(recorder.calls.length, 1);
  assert.equal(recorder.calls[0].path, '/rest/api/3/issue/PROJ-142/remotelink');
  assert.equal(recorder.calls[0].options.method, 'GET');
});

test('getComments converts ADF comment body to plain text and omits accountId/email', async () => {
  const recorder = makeCallsRecorder(() =>
    makeJsonResponse(200, {
      comments: [
        {
          id: 'comment-1',
          created: '2026-12-19T05:00:00.000-0500',
          author: {
            displayName: 'Example User',
            accountId: '123456:should-not-leak',
            emailAddress: 'user@example.com',
          },
          body: {
            type: 'doc',
            version: 1,
            content: [
              {
                type: 'paragraph',
                content: [
                  { type: 'text', text: 'Merged the fix;' },
                  { type: 'text', text: ' tests are passing.' },
                ],
              },
            ],
          },
        },
      ],
    })
  );

  const jira = createJiraAdapter({ requestJira: recorder.requestJira, routeFn: fakeRoute });
  const comments = await jira.getComments('PROJ-142');

  assert.deepEqual(comments, [
    {
      id: 'comment-1',
      body: 'Merged the fix; tests are passing.',
      createdAt: '2026-12-19T10:00:00.000Z',
      author: 'Example User',
    },
  ]);

  assert.equal(recorder.calls.length, 1);
  assert.equal(
    recorder.calls[0].path,
    '/rest/api/3/issue/PROJ-142/comment?orderBy=created&maxResults=100'
  );
  assert.equal(recorder.calls[0].options.method, 'GET');
});

test('HTTP errors map to safe CONTRACT.md section 8 source errors without leaking secrets', async () => {
  const errorCases = [
    [404, 'not_found', false],
    [401, 'forbidden', false],
    [403, 'forbidden', false],
    [429, 'rate_limited', true],
    [500, 'upstream_error', true],
    [503, 'upstream_error', true],
    [400, 'upstream_error', false],
  ];

  for (const [status, expectedKind, expectedRetryable] of errorCases) {
    const recorder = makeCallsRecorder(() =>
      makeJsonResponse(status, {
        errorMessages: ['Bearer super-secret-token-value'],
        accountId: '123456:secret-account',
      })
    );

    const jira = createJiraAdapter({ requestJira: recorder.requestJira, routeFn: fakeRoute });

    await assert.rejects(
      () => jira.getIssue('TEST-123'),
      (err) => {
        assert.equal(err instanceof JiraAdapterError, true);
        const sourceError = err.toSourceError();
        assert.equal(sourceError.source, 'jira');
        assert.equal(sourceError.kind, expectedKind);
        assert.equal(sourceError.retryable, expectedRetryable);
        assert.equal(sourceError.message.includes('super-secret-token-value'), false);
        assert.equal(sourceError.message.includes('secret-account'), false);
        return true;
      }
    );
  }
});

test('network failure maps to unreachable retryable source error', async () => {
  const recorder = makeCallsRecorder(() => {
    throw new Error('Authorization: Bearer top-secret-value');
  });

  const jira = createJiraAdapter({ requestJira: recorder.requestJira, routeFn: fakeRoute });

  await assert.rejects(
    () => jira.getIssue('TEST-123'),
    (err) => {
      assert.equal(err instanceof JiraAdapterError, true);
      const sourceError = err.toSourceError();
      assert.deepEqual(sourceError, {
        source: 'jira',
        kind: 'unreachable',
        message: 'Unable to reach Jira API while reading issue TEST-123.',
        retryable: true,
      });
      return true;
    }
  );
});

test('resolver rejects missing or malformed issue key from Forge context without API calls', async () => {
  let called = false;
  const fakeJira = {
    async getIssue() {
      called = true;
    },
    async getRemoteLinks() {
      called = true;
    },
    async getComments() {
      called = true;
    },
  };

  const getJiraIssueData = createGetJiraIssueDataHandler({ jira: fakeJira });
  const result = await getJiraIssueData({ context: { extension: { issue: { key: 'bad key' } } } });

  assert.equal(called, false);
  assert.equal(result.ok, false);
  assert.equal(result.issue, null);
  assert.deepEqual(result.remoteLinks, []);
  assert.deepEqual(result.comments, []);
  assert.equal(result.error.code, 'INVALID_ISSUE_KEY');
  assert.deepEqual(result.sourceErrors, []);
});

test('resolver returns full retrieval result on success with no audit verdict', async () => {
  const fakeJira = {
    async getIssue(key) {
      return {
        key,
        url: `https://example.atlassian.net/browse/${key}`,
        summary: 'Summary',
        description: null,
        status: { name: 'To Do', category: 'todo' },
      };
    },
    async getRemoteLinks() {
      return [{ id: '1', url: 'https://github.com/acme/app/pull/1', title: 'PR', relationship: 'implements' }];
    },
    async getComments() {
      return [{ id: 'c1', body: 'Hello', createdAt: '2026-12-19T00:00:00.000Z', author: 'Dev' }];
    },
  };

  const getJiraIssueData = createGetJiraIssueDataHandler({ jira: fakeJira });
  const result = await getJiraIssueData({ context: { extension: { issue: { key: 'test-123' } } } });

  assert.equal(result.spike, 'S2-jira-issue-retrieval');
  assert.equal(result.ok, true);
  assert.equal(result.partial, false);
  assert.equal(result.issueKey, 'TEST-123');
  assert.equal(result.issue.key, 'TEST-123');
  assert.equal(result.remoteLinks.length, 1);
  assert.equal(result.comments.length, 1);
  assert.deepEqual(result.sourceErrors, []);
  assert.equal(result.error, null);
  assert.equal('overall' in result, false);
});

test('resolver returns partial result when remoteLinks fails with forbidden', async () => {
  const fakeJira = {
    async getIssue(key) {
      return {
        key,
        url: `https://example.atlassian.net/browse/${key}`,
        summary: 'Summary',
        description: null,
        status: { name: 'Done', category: 'done' },
      };
    },
    async getRemoteLinks() {
      throw new JiraAdapterError({
        kind: 'forbidden',
        message: 'Insufficient permissions to read Jira remote links for TEST-123.',
        retryable: false,
        statusCode: 403,
      });
    },
    async getComments() {
      return [];
    },
  };

  const getJiraIssueData = createGetJiraIssueDataHandler({ jira: fakeJira });
  const result = await getJiraIssueData({ context: { extension: { issue: { key: 'TEST-123' } } } });

  assert.equal(result.ok, false);
  assert.equal(result.partial, true);
  assert.equal(result.issue.key, 'TEST-123');
  assert.deepEqual(result.remoteLinks, []);
  assert.deepEqual(result.comments, []);
  assert.equal(result.sourceErrors.length, 1);
  assert.deepEqual(result.sourceErrors[0], {
    source: 'jira',
    kind: 'forbidden',
    message: 'Insufficient permissions to read Jira remote links for TEST-123.',
    retryable: false,
  });
});

test('resolver returns structured error with null issue when getIssue fails', async () => {
  const fakeJira = {
    async getIssue() {
      throw new JiraAdapterError({
        kind: 'not_found',
        message: 'Jira issue TEST-999 was not found or is not accessible to the current user.',
        retryable: false,
        statusCode: 404,
      });
    },
    async getRemoteLinks() {
      throw new Error('should not be called');
    },
    async getComments() {
      throw new Error('should not be called');
    },
  };

  const getJiraIssueData = createGetJiraIssueDataHandler({ jira: fakeJira });
  const result = await getJiraIssueData({ context: { extension: { issue: { key: 'TEST-999' } } } });

  assert.equal(result.ok, false);
  assert.equal(result.partial, false);
  assert.equal(result.issueKey, 'TEST-999');
  assert.equal(result.issue, null);
  assert.deepEqual(result.remoteLinks, []);
  assert.deepEqual(result.comments, []);
  assert.deepEqual(result.sourceErrors, [
    {
      source: 'jira',
      kind: 'not_found',
      message: 'Jira issue TEST-999 was not found or is not accessible to the current user.',
      retryable: false,
    },
  ]);
});
