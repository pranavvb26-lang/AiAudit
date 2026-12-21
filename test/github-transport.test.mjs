import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { createGitHubProvider } from '../src/adapters/github.js';
import {
  createDefaultGitHubProvider,
  createGitHubRequest,
} from '../src/adapters/github-transport.js';
import { createRunAuditHandler } from '../src/resolvers/jira-issue-data.js';
import {
  TEST_ISSUE_KEY,
  buildIssue,
  buildJira,
  buildRemoteLink,
} from './helpers/fakes.js';

function makeResponse(status, body, { jsonError = null } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      if (jsonError) {
        throw jsonError;
      }
      return body;
    },
  };
}

describe('createGitHubRequest', () => {
  it('sends GET to https://api.github.com with required headers and Authorization when token is configured', async () => {
    const calls = [];
    const request = createGitHubRequest({
      token: '  ghp_TEST_TOKEN_VALUE_12345  ',
      async fetchFn(url, init) {
        calls.push({ url, init });
        return makeResponse(200, { id: 3 });
      },
    });

    const data = await request('GET', '/repos/acme/app/pulls/3');
    assert.deepEqual(data, { id: 3 });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://api.github.com/repos/acme/app/pulls/3');
    assert.equal(calls[0].init.method, 'GET');
    assert.deepEqual(calls[0].init.headers, {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'AgentAudit-Forge/1.0',
      Authorization: 'Bearer ghp_TEST_TOKEN_VALUE_12345',
    });
  });

  it('omits Authorization header when token is missing or blank', async () => {
    for (const token of [undefined, null, '', '   ']) {
      let capturedHeaders = null;
      const request = createGitHubRequest({
        token,
        async fetchFn(_url, init) {
          capturedHeaders = init.headers;
          return makeResponse(200, []);
        },
      });

      await request('GET', '/repos/acme/app/pulls/3/files?per_page=100&page=1');
      assert.equal(Object.hasOwn(capturedHeaders, 'Authorization'), false);
      assert.equal(capturedHeaders.Accept, 'application/vnd.github+json');
      assert.equal(capturedHeaders['X-GitHub-Api-Version'], '2022-11-28');
      assert.equal(capturedHeaders['User-Agent'], 'AgentAudit-Forge/1.0');
    }
  });

  it('rejects non-GET methods before calling fetch', async () => {
    let called = false;
    const request = createGitHubRequest({
      token: 'ghp_SECRET_TOKEN',
      async fetchFn() {
        called = true;
        return makeResponse(200, {});
      },
    });

    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'post', '', null]) {
      await assert.rejects(
        () => request(method, '/repos/acme/app/pulls/3'),
        (error) => error.kind === 'upstream_error' && error.retryable === false
      );
    }
    assert.equal(called, false);
  });

  it('rejects absolute URLs, traversal attempts, fragments, unexpected query params, and malformed paths before fetch', async () => {
    let called = false;
    const request = createGitHubRequest({
      token: 'ghp_SECRET_TOKEN',
      async fetchFn() {
        called = true;
        return makeResponse(200, {});
      },
    });

    const badPaths = [
      '',
      null,
      'https://api.github.com/repos/acme/app/pulls/3',
      'https://evil.example/repos/acme/app/pulls/3',
      '//evil.example/repos/acme/app/pulls/3',
      '/user',
      '/repos/acme/app/pulls/3#fragment',
      '/repos/acme/app/pulls/3?extra=1',
      '/repos/acme/app/pulls/3/files?per_page=100&token=LEAK',
      '/repos/acme/app/pulls/3/files?per_page=0&page=1',
      '/repos/acme/app/pulls/0',
      '/repos/acme/../evil/pulls/3',
      '/repos/acme/%2e%2e/evil/pulls/3',
      '/repos/acme/app\\evil/pulls/3',
      '/repos/acme/app/pulls/3\nX-Injected: 1',
      '/repos/acme/app/commits/abc%2Fdef/check-runs?per_page=100&page=1',
    ];

    for (const badPath of badPaths) {
      await assert.rejects(
        () => request('GET', badPath),
        (error) =>
          error.kind === 'upstream_error' &&
          error.retryable === false &&
          !/ghp_SECRET_TOKEN|LEAK/i.test(error.message)
      );
    }
    assert.equal(called, false);
  });

  it('throws sanitized errors carrying status for HTTP 401, 403, 404, 429, and 500', async () => {
    const token = 'ghp_SUPER_SECRET_TOKEN_XYZ';
    for (const status of [401, 403, 404, 429, 500]) {
      const request = createGitHubRequest({
        token,
        async fetchFn() {
          return {
            ok: false,
            status,
            async text() {
              return `RAW_BODY_SECRET Authorization: Bearer ${token}`;
            },
            async json() {
              return { message: `RAW_JSON_SECRET ${token}` };
            },
          };
        },
      });

      await assert.rejects(
        () => request('GET', '/repos/acme/app/pulls/3'),
        (error) =>
          error.status === status &&
          error.message === `GitHub API request failed (${status}).` &&
          !error.message.includes(token) &&
          !error.message.includes('RAW_BODY_SECRET') &&
          !error.message.includes('RAW_JSON_SECRET')
      );
    }
  });

  it('handles invalid JSON responses safely without leaking body content', async () => {
    const token = 'ghp_JSON_SECRET_TOKEN';
    const request = createGitHubRequest({
      token,
      async fetchFn() {
        return makeResponse(200, null, {
          jsonError: new SyntaxError(`Unexpected token < in JSON RAW_BODY_FRAGMENT ${token}`),
        });
      },
    });

    await assert.rejects(
      () => request('GET', '/repos/acme/app/pulls/3'),
      (error) =>
        error.kind === 'upstream_error' &&
        error.retryable === false &&
        error.message === 'GitHub API returned invalid JSON.' &&
        !error.message.includes(token) &&
        !error.message.includes('RAW_BODY_FRAGMENT')
    );
  });

  it('maps network failures to unreachable without leaking credentials', async () => {
    const token = 'ghp_NET_SECRET_TOKEN';
    const request = createGitHubRequest({
      token,
      async fetchFn() {
        throw new Error(`connect ECONNRESET Authorization: Bearer ${token}`);
      },
    });

    await assert.rejects(
      () => request('GET', '/repos/acme/app/pulls/3'),
      (error) =>
        error.kind === 'unreachable' &&
        error.retryable === true &&
        !error.message.includes(token) &&
        !error.message.includes('Bearer')
    );
  });
});

describe('createDefaultGitHubProvider', () => {
  it('returns null when GITHUB_TOKEN is missing, empty, or whitespace-only', () => {
    for (const env of [{}, { GITHUB_TOKEN: '' }, { GITHUB_TOKEN: '   \t  ' }, { GITHUB_TOKEN: 123 }]) {
      const provider = createDefaultGitHubProvider({
        env,
        async fetchFn() {
          throw new Error('must not be called');
        },
      });
      assert.equal(provider, null);
    }
  });

  it('returns a functioning provider when GITHUB_TOKEN is configured', async () => {
    const calls = [];
    const provider = createDefaultGitHubProvider({
      env: { GITHUB_TOKEN: 'ghp_CONFIGURED_TOKEN' },
      async fetchFn(url, init) {
        calls.push({ url, init });
        return makeResponse(200, {
          html_url: 'https://github.com/acme/app/pull/7',
          title: 'PROJ-142: Add feature',
          body: 'Implements PROJ-142',
          state: 'closed',
          merged: true,
          head: { sha: 'head123' },
        });
      },
    });

    assert.equal(typeof provider.parsePrUrl, 'function');
    assert.equal(typeof provider.getPr, 'function');
    assert.equal(typeof provider.getFiles, 'function');
    assert.equal(typeof provider.getChecks, 'function');

    const pr = await provider.getPr('acme', 'app', 7);
    assert.equal(pr.merged, true);
    assert.equal(pr.headSha, 'head123');
    assert.equal(calls[0].init.headers.Authorization, 'Bearer ghp_CONFIGURED_TOKEN');
  });
});

describe('shared runAudit handler integration with GitHub transport', () => {
  it('respects explicit provider: null even when process.env.GITHUB_TOKEN is set', async () => {
    const previous = process.env.GITHUB_TOKEN;
    process.env.GITHUB_TOKEN = 'ghp_ENV_SHOULD_BE_IGNORED';
    try {
      const handler = createRunAuditHandler({
        jira: buildJira({
          async getRemoteLinks() {
            return [buildRemoteLink({ url: 'https://github.com/acme/app/pull/3' })];
          },
        }),
        provider: null,
      });

      const result = await handler({
        context: { extension: { issue: { key: TEST_ISSUE_KEY } } },
      });
      assert.equal(result.ok, true);
      assert.deepEqual(result.meta, { mode: 'jira-only', githubConfigured: false });
      assert.deepEqual(result.report.sourceErrors, [
        {
          source: 'github',
          kind: 'unreachable',
          message: 'GitHub provider is not configured.',
          retryable: false,
        },
      ]);
    } finally {
      if (previous === undefined) {
        delete process.env.GITHUB_TOKEN;
      } else {
        process.env.GITHUB_TOKEN = previous;
      }
    }
  });

  it('surfaces GitHub checks HTTP 403 as forbidden non-retryable missing evidence (never CONTRADICTED)', async () => {
    const token = 'ghp_CHECK_403_SECRET';
    const provider = createGitHubProvider({
      request: createGitHubRequest({
        token,
        async fetchFn(url) {
          if (url.endsWith('/pulls/3')) {
            return makeResponse(200, {
              html_url: 'https://github.com/acme/app/pull/3',
              title: `${TEST_ISSUE_KEY}: update`,
              body: '',
              state: 'closed',
              merged: true,
              head: { sha: 'abc123' },
            });
          }
          if (url.includes('/files?')) {
            return makeResponse(200, [{ filename: 'test/app.test.js', status: 'modified' }]);
          }
          if (url.includes('/check-runs?')) {
            return makeResponse(403, { message: `secret ${token}` });
          }
          return makeResponse(404, {});
        },
      }),
    });

    const handler = createRunAuditHandler({
      jira: buildJira({
        async getIssue() {
          return buildIssue({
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
          });
        },
        async getRemoteLinks() {
          return [buildRemoteLink({ url: 'https://github.com/acme/app/pull/3' })];
        },
      }),
      provider,
    });

    const result = await handler({
      context: { extension: { issue: { key: TEST_ISSUE_KEY } } },
    });

    assert.equal(result.ok, true);
    assert.deepEqual(result.meta, { mode: 'full', githubConfigured: true });
    assert.deepEqual(result.report.sourceErrors, [
      {
        source: 'github',
        kind: 'forbidden',
        message: 'GitHub API access forbidden (403).',
        retryable: false,
      },
    ]);
    assert.equal(result.report.claimChecks.find((c) => c.id === 'C4').status, 'MISSING');
    assert.equal(result.report.requirements[0].status, 'MISSING');
    assert.equal(result.report.overall, 'INCOMPLETE');
    assert.equal(JSON.stringify(result).includes(token), false);
  });

  it('surfaces malformed changed-file entries as upstream_error non-retryable and C5 MISSING', async () => {
    for (const badFilesPayload of [[null], ['bad'], [{ status: 'modified' }]]) {
      const provider = createGitHubProvider({
        request: createGitHubRequest({
          token: 'ghp_FILES_TOKEN',
          async fetchFn(url) {
            if (url.endsWith('/pulls/3')) {
              return makeResponse(200, {
                html_url: 'https://github.com/acme/app/pull/3',
                title: `${TEST_ISSUE_KEY}: update`,
                body: '',
                state: 'closed',
                merged: true,
                head: { sha: 'abc123' },
              });
            }
            if (url.includes('/files?')) {
              return makeResponse(200, badFilesPayload);
            }
            if (url.includes('/check-runs?')) {
              return makeResponse(200, {
                check_runs: [
                  {
                    name: 'test',
                    status: 'completed',
                    conclusion: 'success',
                    head_sha: 'abc123',
                    html_url: 'https://github.com/acme/app/actions/runs/1',
                  },
                ],
              });
            }
            return makeResponse(404, {});
          },
        }),
      });

      const handler = createRunAuditHandler({
        jira: buildJira({
          async getRemoteLinks() {
            return [buildRemoteLink({ url: 'https://github.com/acme/app/pull/3' })];
          },
        }),
        provider,
      });

      const result = await handler({
        context: { extension: { issue: { key: TEST_ISSUE_KEY } } },
      });

      assert.equal(result.ok, true);
      assert.equal(result.report.claimChecks.find((c) => c.id === 'C5').status, 'MISSING');
      assert.equal(result.report.sourceErrors.length, 1);
      assert.equal(result.report.sourceErrors[0].source, 'github');
      assert.equal(result.report.sourceErrors[0].kind, 'upstream_error');
      assert.equal(result.report.sourceErrors[0].retryable, false);
      assert.equal(result.report.requirements.some((r) => r.status === 'CONTRADICTED'), false);
    }
  });
});
