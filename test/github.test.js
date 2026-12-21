import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createGitHubProvider } from '../src/adapters/github.js';

function fakeRequest(handler) {
  return async (method, path) => handler(method, path);
}

function createProvider(handler) {
  return createGitHubProvider({ request: fakeRequest(handler) });
}

function checkRun(overrides = {}) {
  return {
    name: 'unit-tests',
    status: 'completed',
    conclusion: 'success',
    head_sha: 'abc123',
    html_url: 'https://github.com/acme/app/actions/runs/123',
    ...overrides,
  };
}

describe('createGitHubProvider.parsePrUrl', () => {
  it('parses supported pull request URLs and normalizes trailing slash', () => {
    const provider = createProvider(async () => ({}));
    assert.deepEqual(
      provider.parsePrUrl('https://github.com/acme/app/pull/3/'),
      {
        owner: 'acme',
        repo: 'app',
        number: 3,
        url: 'https://github.com/acme/app/pull/3',
      }
    );
  });

  it('returns null for non-GitHub URLs and non-string values', () => {
    const provider = createProvider(async () => ({}));
    assert.equal(provider.parsePrUrl(null), null);
    assert.equal(provider.parsePrUrl('https://example.com/x'), null);
  });

  it('throws unsupported_url for GitHub non-PR paths and invalid PR numbers', () => {
    const provider = createProvider(async () => ({}));
    for (const url of [
      'https://github.com/acme/app/issues/9',
      'https://github.com/acme/app/pull/0',
      'https://github.com/acme/app/pull/abc',
    ]) {
      assert.throws(
        () => provider.parsePrUrl(url),
        (error) => error.kind === 'unsupported_url' && error.retryable === false
      );
    }
  });
});

describe('createGitHubProvider.getPr', () => {
  it('maps merged, draft, open, closed and unknown states and returns normalized details', async () => {
    const cases = [
      [{ state: 'closed', merged: true, merged_at: '2026-12-19T10:00:00Z' }, 'merged', true],
     [{ state: 'open', draft: true, merged: false, merged_at: null }, 'draft', false],
      [{ state: 'open', merged: false, merged_at: null }, 'open', false],
[{ state: 'closed', merged: false, merged_at: null }, 'closed', false],
[{ state: 'unexpected', merged: false, merged_at: null }, 'unknown', false],
    ];

    for (const [fields, expectedState, expectedMerged] of cases) {
      const provider = createProvider(async () => ({
        html_url: 'https://github.com/acme/app/pull/3',
        title: 'Update feature',
        body: null,
        head: { sha: 'abc123' },
        ...fields,
      }));
      const result = await provider.getPr('acme', 'app', 3);
      assert.equal(result.url, 'https://github.com/acme/app/pull/3');
      assert.equal(result.title, 'Update feature');
      assert.equal(result.state, expectedState);
      assert.equal(result.merged, expectedMerged);
      assert.equal(result.headSha, 'abc123');
      assert.equal(result.body, '');
    }
  });

  it('requests the pull request endpoint', async () => {
    const calls = [];
    const provider = createProvider(async (method, path) => {
      calls.push({ method, path });
      return {
        state: 'open',
        merged_at: null,
        head: { sha: 'abc123' },
      };
    });

    await provider.getPr('acme', 'app', 3);
    assert.deepEqual(calls, [
      { method: 'GET', path: '/repos/acme/app/pulls/3' },
    ]);
  });
});

describe('createGitHubProvider.getFiles', () => {
  it('follows pages and returns normalized files in input order', async () => {
    const calls = [];
    const provider = createProvider(async (method, path) => {
      calls.push({ method, path });
      if (path.endsWith('page=1')) {
        return Array.from({ length: 100 }, (_, index) => ({
          filename: `src/file-${index}.js`,
          status: 'modified',
        }));
      }
      return [
        { filename: 'test/one.test.js', status: 'added' },
        { filename: 'test/two.test.js', status: 'added' },
        { filename: 'README.md', status: 'modified' },
      ];
    });

    const files = await provider.getFiles('acme', 'app', 3);
    assert.equal(files.length, 103);
    assert.deepEqual(
      calls.map(({ path }) => path),
      [
        '/repos/acme/app/pulls/3/files?per_page=100&page=1',
        '/repos/acme/app/pulls/3/files?per_page=100&page=2',
      ]
    );
    assert.deepEqual(files[0], { path: 'src/file-0.js', status: 'modified' });
    assert.deepEqual(files[99], { path: 'src/file-99.js', status: 'modified' });
    assert.deepEqual(files[100], { path: 'test/one.test.js', status: 'added' });
    assert.deepEqual(files[102], { path: 'README.md', status: 'modified' });
  });

  it('throws upstream_error when a changed-file entry has no filename', async () => {
    const provider = createProvider(async () => [{ status: 'modified' }]);
    await assert.rejects(
      () => provider.getFiles('acme', 'app', 3),
      (error) => error.kind === 'upstream_error' && error.retryable === false
    );
  });

  it('throws upstream_error when a changed-file entry is null or non-object', async () => {
    for (const payload of [[null], ['bad']]) {
      const provider = createProvider(async () => payload);
      await assert.rejects(
        () => provider.getFiles('acme', 'app', 3),
        (error) => error.kind === 'upstream_error' && error.retryable === false
      );
    }
  });
});

describe('createGitHubProvider.getChecks', () => {
  it('normalizes success, failure and pending outcomes', async () => {
    const provider = createProvider(async () => ({
      check_runs: [
        checkRun({ name: 'passing', conclusion: 'success' }),
        checkRun({ name: 'failing', conclusion: 'failure' }),
        checkRun({
          name: 'pending',
          status: 'in_progress',
          conclusion: null,
        }),
      ],
    }));

    const result = await provider.getChecks('acme', 'app', 'abc123');
    assert.equal(result.conclusion, 'failed');
    assert.deepEqual(result.checks, [
      {
        name: 'passing',
        status: 'completed',
        conclusion: 'success',
        headSha: 'abc123',
        url: 'https://github.com/acme/app/actions/runs/123',
      },
      {
        name: 'failing',
        status: 'completed',
        conclusion: 'failed',
        headSha: 'abc123',
        url: 'https://github.com/acme/app/actions/runs/123',
      },
      {
        name: 'pending',
        status: 'in_progress',
        conclusion: 'pending',
        headSha: 'abc123',
        url: 'https://github.com/acme/app/actions/runs/123',
      },
    ]);
  });

  it('excludes skipped and neutral runs from the overall verdict', async () => {
    const provider = createProvider(async () => ({
      check_runs: [
        checkRun({ name: 'success', conclusion: 'success' }),
        checkRun({ name: 'skipped', conclusion: 'skipped' }),
        checkRun({ name: 'neutral', conclusion: 'neutral' }),
      ],
    }));

    const result = await provider.getChecks('acme', 'app', 'abc123');
    assert.equal(result.conclusion, 'success');
    assert.deepEqual(
      result.checks.map(({ name, conclusion }) => ({ name, conclusion })),
      [
        { name: 'success', conclusion: 'success' },
        { name: 'skipped', conclusion: 'skipped' },
        { name: 'neutral', conclusion: 'neutral' },
      ]
    );
  });

  it('returns none when no meaningful runs match the head SHA', async () => {
    const provider = createProvider(async () => ({
      check_runs: [checkRun({ head_sha: 'different-sha' })],
    }));
    const result = await provider.getChecks('acme', 'app', 'abc123');

    assert.equal(result.conclusion, 'none');
    assert.equal(result.status, 'completed');
    assert.deepEqual(result.checks, []);
  });

  it('returns none when all matching runs are skipped or neutral', async () => {
    const provider = createProvider(async () => ({
      check_runs: [
        checkRun({ conclusion: 'skipped' }),
        checkRun({ conclusion: 'neutral' }),
      ],
    }));
    const result = await provider.getChecks('acme', 'app', 'abc123');

    assert.equal(result.conclusion, 'none');
  });

  it('paginates checks and normalizes each matching run shape', async () => {
    const calls = [];
    const provider = createProvider(async (method, path) => {
      calls.push({ method, path });
      if (path.endsWith('page=1')) {
        return {
          check_runs: [
            ...Array.from({ length: 99 }, (_, index) =>
              checkRun({ name: `first-page-match-${index}` })
            ),
            checkRun({ name: 'first-page-other-sha', head_sha: 'old-sha' }),
          ],
        };
      }
      return {
        check_runs: [
          checkRun({
            name: 'second-page-match',
            conclusion: 'failure',
            html_url: 'https://github.com/acme/app/actions/runs/124',
          }),
          checkRun({
            name: 'second-page-other-sha',
            head_sha: 'newer-old-sha',
          }),
        ],
      };
    });

    const result = await provider.getChecks('acme', 'app', 'abc123');
    assert.deepEqual(
      calls.map(({ path }) => path),
      [
        '/repos/acme/app/commits/abc123/check-runs?per_page=100&page=1',
        '/repos/acme/app/commits/abc123/check-runs?per_page=100&page=2',
      ]
    );
    assert.equal(result.conclusion, 'failed');
    assert.equal(result.status, 'completed');
    assert.equal(result.checks.length, 100);
    assert.equal(
      result.checks.some(({ name }) => name === 'first-page-other-sha'),
      false
    );
    assert.equal(
      result.checks.some(({ name }) => name === 'second-page-other-sha'),
      false
    );
    assert.deepEqual(result.checks.at(-1), {
      name: 'second-page-match',
      status: 'completed',
      conclusion: 'failed',
      headSha: 'abc123',
      url: 'https://github.com/acme/app/actions/runs/124',
    });
  });

  it('propagates HTTP 403 as forbidden without retry and sanitizes message', async () => {
    const provider = createProvider(async () => {
      throw Object.assign(
        new Error('Authorization: Bearer secret_jwt_token forbidden'),
        { status: 403 }
      );
    });

    await assert.rejects(
      () => provider.getChecks('acme', 'app', 'abc123'),
      (error) =>
        error.kind === 'forbidden' &&
        error.retryable === false &&
        !/secret_jwt_token|Bearer|Authorization/i.test(error.message)
    );
  });
});

describe('createGitHubProvider error mapping', () => {
  it('maps HTTP statuses to contract error kinds and retryability', async () => {
    const cases = [
      [404, 'not_found', false],
      [403, 'forbidden', false],
      [429, 'rate_limited', true],
      [500, 'upstream_error', true],
      [418, 'upstream_error', false],
    ];

    for (const [status, kind, retryable] of cases) {
      const provider = createProvider(async () => {
        throw Object.assign(new Error('Sensitive response body.'), { status });
      });
      await assert.rejects(
        () => provider.getPr('acme', 'app', 3),
        (error) => error.kind === kind && error.retryable === retryable
      );
    }
  });

  it('maps network failures to unreachable and preserves valid adapter errors', async () => {
    const networkProvider = createProvider(async () => {
      throw new Error('Socket closed.');
    });
    await assert.rejects(
      () => networkProvider.getPr('acme', 'app', 3),
      (error) => error.kind === 'unreachable' && error.retryable === true
    );

    const validAdapterError = Object.assign(new Error('Safe adapter message.'), {
      kind: 'forbidden',
      retryable: false,
    });
    const provider = createProvider(async () => {
      throw validAdapterError;
    });
    await assert.rejects(
      () => provider.getPr('acme', 'app', 3),
            (error) => error.kind === 'forbidden' && error.retryable === false
    );
  });

  it('does not expose bearer tokens or response details in mapped errors', async () => {
    const serverErrorProvider = createProvider(async () => {
      throw Object.assign(new Error('Request failed: Bearer abc'), {
        status: 500,
      });
    });
    const mapped = await serverErrorProvider
      .getPr('acme', 'app', 3)
      .catch((error) => error);

    assert.equal(mapped.kind, 'upstream_error');
    assert.equal(mapped.retryable, true);
    assert.doesNotMatch(mapped.message, /abc/);
    assert.doesNotMatch(mapped.message, /Bearer/);

    const forbiddenProvider = createProvider(async () => {
      throw Object.assign(new Error('Bearer secret_jwt_token denied'), {
        status: 403,
      });
    });
    const forbidden = await forbiddenProvider
      .getPr('acme', 'app', 3)
      .catch((error) => error);

    assert.equal(forbidden.kind, 'forbidden');
    assert.equal(forbidden.retryable, false);
    assert.doesNotMatch(forbidden.message, /secret_jwt_token/);
    assert.doesNotMatch(forbidden.message, /Bearer/);
  });

  it('maps a 401 response to upstream_error without retry', async () => {
    const provider = createProvider(async () => {
      throw Object.assign(new Error('Unauthorized.'), { status: 401 });
    });
    await assert.rejects(
      () => provider.getPr('acme', 'app', 3),
      (error) => error.kind === 'upstream_error' && error.retryable === false
    );
  });

  it('maps a 403 response to forbidden without retry', async () => {
    const provider = createProvider(async () => {
      throw Object.assign(new Error('Forbidden.'), { status: 403 });
    });
    await assert.rejects(
      () => provider.getPr('acme', 'app', 3),
      (error) => error.kind === 'forbidden' && error.retryable === false
    );
  });
});