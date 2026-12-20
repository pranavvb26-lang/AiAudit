/**
 * Small adapter fakes for runAudit tests. Overrides make upstream failures and
 * specific normalized responses easy to model without external services.
 */

export const TEST_ISSUE_KEY = 'PROJ-142';
export const TEST_TIMESTAMP = '2026-12-19T12:00:00.000Z';

export function buildIssue(overrides = {}) {
  return {
    key: TEST_ISSUE_KEY,
    url: 'https://example.atlassian.net/browse/PROJ-142',
    summary: 'Fix login errors',
    description: {
      type: 'doc',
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
            {
              type: 'listItem',
              content: [
                {
                  type: 'paragraph',
                  content: [{ type: 'text', text: 'Invalid login shows an error' }],
                },
              ],
            },
          ],
        },
      ],
    },
    status: { name: 'In Progress', category: 'indeterminate' },
    ...overrides,
  };
}

export function buildRemoteLink(overrides = {}) {
  return {
    id: '10001',
    url: 'https://github.com/acme/app/pull/3',
    title: 'Fix login errors',
    relationship: 'implements',
    ...overrides,
  };
}

export function buildPr(overrides = {}) {
  return {
    owner: 'acme',
    repo: 'app',
    number: 3,
    url: 'https://github.com/acme/app/pull/3',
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

export function buildJira(overrides = {}) {
  return {
    getIssue: async () => buildIssue(),
    getRemoteLinks: async () => [buildRemoteLink()],
    getComments: async () => [],
    ...overrides,
  };
}

export function buildProvider(overrides = {}) {
  return {
    parsePrUrl(url) {
      if (url !== 'https://github.com/acme/app/pull/3') {
        const error = new Error('Unsupported pull request URL.');
        error.kind = 'unsupported_url';
        error.retryable = false;
        throw error;
      }
      return {
        owner: 'acme',
        repo: 'app',
        number: 3,
        url,
      };
    },
    async getPr() {
      return buildPr();
    },
    async getFiles() {
      return [
        { path: 'src/auth.js', status: 'modified' },
        { path: 'test/auth.test.js', status: 'added' },
      ];
    },
    async getChecks() {
      return buildChecks();
    },
    ...overrides,
  };
}
