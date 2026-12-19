import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createGitHubProvider } from '../src/adapters/github.js';

describe('createGitHubProvider — construction and parsePrUrl', () => {
  it('throws TypeError if request function is missing', () => {
    assert.throws(() => createGitHubProvider(), TypeError);
    assert.throws(() => createGitHubProvider({}), TypeError);
  });

  it('parses valid GitHub PR URLs and returns null for non-strings or non-github.com hosts', () => {
    const provider = createGitHubProvider({ request: async () => ({}) });

    assert.deepEqual(
      provider.parsePrUrl('https://github.com/acme/app/pull/3'),
      {
        owner: 'acme',
        repo: 'app',
        number: 3,
        url: 'https://github.com/acme/app/pull/3',
      }
    );

    assert.equal(provider.parsePrUrl(null), null);
    assert.equal(provider.parsePrUrl(123), null);
    assert.equal(provider.parsePrUrl('https://confluence.example.com/page/1'), null);
    assert.equal(provider.parsePrUrl('https://gitlab.com/acme/app/-/merge_requests/3'), null);
  });

  it('throws unsupported_url for malformed URLs or github.com non-PR URLs', () => {
    const provider = createGitHubProvider({ request: async () => ({}) });

    const badUrls = [
      '',
      'not-a-url',
      'http://github.com/acme/app/pull/3',
      'https://github.com/acme/app/issues/3',
      'https://github.com/acme/app/pull/0',
      'https://github.com/acme/app/pull/abc',
      'https://github.com/acme/app',
    ];

    for (const url of badUrls) {
      assert.throws(
        () => provider.parsePrUrl(url),
        (err) => err.kind === 'unsupported_url' && err.retryable === false
      );
    }
  });
});

describe('createGitHubProvider — getPr and getFiles', () => {
  it('maps PR states accurately including merged, draft, open, closed, and unknown', async () => {
    const responses = [
      {
        html_url: 'https://github.com/acme/app/pull/1',
        title: 'Merged PR',
        body: 'Body 1',
        state: 'closed',
        merged: true,
        draft: false,
        head: { sha: 'sha-1' },
      },
      {
        html_url: 'https://github.com/acme/app/pull/2',
        title: 'Draft PR',
        body: null,
        state: 'open',
        merged: false,
        draft: true,
        head: { sha: 'sha-2' },
      },
      {
        html_url: 'https://github.com/acme/app/pull/3',
        title: 'Open PR',
        body: 'Body 3',
        state: 'open',
        merged: false,
        draft: false,
        head: { sha: 'sha-3' },
      },
      {
        html_url: 'https://github.com/acme/app/pull/4',
        title: 'Closed PR',
        body: '',
        state: 'closed',
        merged: false,
        draft: false,
        head: { sha: 'sha-4' },
      },
      {
        html_url: 'https://github.com/acme/app/pull/5',
        title: 'Weird PR',
        body: '',
        state: 'locked',
        merged: false,
        draft: false,
        head: { sha: 'sha-5' },
      },
    ];

    let idx = 0;
    const provider = createGitHubProvider({
      request: async () => responses[idx++],
    });

    const p1 = await provider.getPr('acme', 'app', 1);
    assert.equal(p1.state, 'merged');
    assert.equal(p1.merged, true);
    assert.equal(p1.headSha, 'sha-1');

    const p2 = await provider.getPr('acme', 'app', 2);
    assert.equal(p2.state, 'draft');
    assert.equal(p2.body, '');

    assert.equal((await provider.getPr('acme', 'app', 3)).state, 'open');
    assert.equal((await provider.getPr('acme', 'app', 4)).state, 'closed');
    assert.equal((await provider.getPr('acme', 'app', 5)).state, 'unknown');
  });

  it('paginates getFiles across multiple pages and caps at 3000 files', async () => {
    const requestedPaths = [];
    const page1 = Array.from({ length: 100 }, (_, i) => ({
      filename: `src/file-${i}.js`,
      status: 'modified',
    }));
    const page2 = [{ filename: 'test/file.test.js', status: 'added' }];

    const provider = createGitHubProvider({
      request: async (method, path) => {
        requestedPaths.push(`${method} ${path}`);
        return path.endsWith('&page=1') ? page1 : page2;
      },
    });

    const files = await provider.getFiles('acme', 'app', 3);
    assert.equal(files.length, 101);
    assert.deepEqual(files[100], { path: 'test/file.test.js', status: 'added' });
    assert.equal(requestedPaths.length, 2);

    // Verify hard cap at 3000 files even if every page returns 100 entries.
    const fullPage = Array.from({ length: 100 }, (_, i) => ({
      filename: `src/bulk-${i}.js`,
      status: 'modified',
    }));
    const cappedProvider = createGitHubProvider({
      request: async () => fullPage,
    });
    const cappedFiles = await cappedProvider.getFiles('acme', 'app', 9);
    assert.equal(cappedFiles.length, 3000);
  });
});

describe('createGitHubProvider — getChecks normalization and pagination', () => {
  it('excludes old-headSha checks and normalizes success, failed, pending, skipped/neutral -> none', async () => {
    const provider = createGitHubProvider({
      request: async (_method, path) => {
        if (path.includes('sha-mixed')) {
          return {
            check_runs: [
              {
                name: 'old-pass',
                status: 'completed',
                conclusion: 'success',
                head_sha: 'old-sha',
                html_url: 'https://github.com/acme/app/runs/1',
              },
              {
                name: 'current-timeout',
                status: 'completed',
                conclusion: 'timed_out',
                head_sha: 'sha-mixed',
                html_url: 'https://github.com/acme/app/runs/2',
              },
            ],
          };
        }
        if (path.includes('sha-pending')) {
          return {
            check_runs: [
              {
                name: 'queued-job',
                status: 'queued',
                conclusion: null,
                head_sha: 'sha-pending',
                html_url: 'https://github.com/acme/app/runs/3',
              },
            ],
          };
        }
        if (path.includes('sha-skipped')) {
          return {
            check_runs: [
              {
                name: 'docs',
                status: 'completed',
                conclusion: 'skipped',
                head_sha: 'sha-skipped',
                html_url: 'https://github.com/acme/app/runs/4',
              },
              {
                name: 'lint',
                status: 'completed',
                conclusion: 'neutral',
                head_sha: 'sha-skipped',
                html_url: 'https://github.com/acme/app/runs/5',
              },
            ],
          };
        }
        return {
          check_runs: [
            {
              name: 'unit-tests',
              status: 'completed',
              conclusion: 'success',
              head_sha: 'sha-ok',
              html_url: 'https://github.com/acme/app/runs/6',
            },
          ],
        };
      },
    });

    const mixed = await provider.getChecks('acme', 'app', 'sha-mixed');
    assert.equal(mixed.conclusion, 'failed');
    assert.equal(mixed.status, 'completed');
    assert.equal(mixed.checks.length, 1);
    assert.equal(mixed.checks[0].name, 'current-timeout');

    const pending = await provider.getChecks('acme', 'app', 'sha-pending');
    assert.equal(pending.conclusion, 'pending');
    assert.equal(pending.status, 'in_progress');

    const noneRes = await provider.getChecks('acme', 'app', 'sha-skipped');
    assert.equal(noneRes.conclusion, 'none');
    assert.equal(noneRes.status, 'completed');

    const okRes = await provider.getChecks('acme', 'app', 'sha-ok');
    assert.equal(okRes.conclusion, 'success');
    assert.equal(okRes.status, 'completed');
  });

  it('returns inaccessible outcome when getChecks receives 403 forbidden', async () => {
    const provider = createGitHubProvider({
      request: async () => {
        const err = new Error('Forbidden token ghp_secret123');
        err.status = 403;
        throw err;
      },
    });

    const result = await provider.getChecks('acme', 'app', 'abc123');
    assert.deepEqual(result, {
      headSha: 'abc123',
      conclusion: 'inaccessible',
      status: 'completed',
      checks: [],
    });
  });
});

describe('createGitHubProvider — §4.3 error mapping and secret safety', () => {
  it('maps 404, 403, 429, 5xx, network/timeout, and other errors accurately without leaking tokens', async () => {
    const cases = [
      {
        raw: Object.assign(new Error('https://x-access-token:ghp_SECRET@github.com/api'), {
          status: 404,
        }),
        kind: 'not_found',
        retryable: false,
      },
      {
        raw: Object.assign(new Error('Bearer secret_jwt_token denied'), { status: 403 }),
        kind: 'forbidden',
        retryable: false,
      },
      {
        raw: Object.assign(new Error('Rate limit ghp_SECRET'), { status: 429 }),
        kind: 'rate_limited',
        retryable: true,
      },
      {
        raw: Object.assign(new Error('Bad Gateway body leak'), { status: 502 }),
        kind: 'upstream_error',
        retryable: true,
      },
      {
        raw: Object.assign(new Error('connect ETIMEDOUT'), { code: 'ETIMEDOUT' }),
        kind: 'unreachable',
        retryable: true,
      },
      {
        raw: Object.assign(new Error('Unprocessable entity'), { status: 422 }),
        kind: 'upstream_error',
        retryable: false,
      },
    ];

    for (const testCase of cases) {
      const provider = createGitHubProvider({
        request: async () => {
          throw testCase.raw;
        },
      });

      await assert.rejects(
        () => provider.getPr('acme', 'app', 1),
        (err) => {
          assert.equal(err.kind, testCase.kind);
          assert.equal(err.retryable, testCase.retryable);
          assert.equal(err.message.includes('ghp_'), false);
          assert.equal(err.message.includes('secret_jwt_token'), false);
          assert.equal(err.message.includes('SECRET'), false);
          return true;
        }
      );
    }
  });
});
