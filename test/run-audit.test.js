import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runAudit } from '../src/core/run-audit.js';
import { validateAuditReport } from '../src/core/schema.js';
import {
  TEST_ISSUE_KEY,
  TEST_TIMESTAMP,
  buildIssue,
  buildRemoteLink,
  buildPr,
  buildChecks,
  buildJira,
  buildProvider,
} from './helpers/fakes.js';

const fixedNow = () => TEST_TIMESTAMP;

describe('runAudit', () => {
  it('builds a schema-valid report and calls provider methods in order', async () => {
    const calls = [];
    const report = await runAudit(TEST_ISSUE_KEY, {
      jira: buildJira(),
      provider: buildProvider({
        async getPr(owner, repo, number) {
          calls.push(['getPr', owner, repo, number]);
          return buildPr();
        },
        async getFiles(owner, repo, number) {
          calls.push(['getFiles', owner, repo, number]);
          return [{ path: 'test/auth.test.js', status: 'added' }];
        },
        async getChecks(owner, repo, headSha) {
          calls.push(['getChecks', owner, repo, headSha]);
          return buildChecks();
        },
      }),
      now: fixedNow,
    });

    assert.deepEqual(validateAuditReport(report), []);
    assert.deepEqual(calls, [
      ['getPr', 'acme', 'app', 3],
      ['getFiles', 'acme', 'app', 3],
      ['getChecks', 'acme', 'app', 'abc123'],
    ]);
  });

  it('returns exact Jira-only statuses, source error, and recommendations', async () => {
    const report = await runAudit(TEST_ISSUE_KEY, {
      jira: buildJira(),
      now: fixedNow,
    });

    assert.deepEqual(
      report.requirements.map(({ status }) => status),
      ['MISSING', 'NEEDS_REVIEW']
    );
    assert.deepEqual(report.sourceErrors, [
      {
        source: 'github',
        kind: 'unreachable',
        message: 'GitHub provider is not configured.',
        retryable: false,
      },
    ]);
    assert.deepEqual(report.recommendations, [
      'Include the Jira issue key in the pull request title or body.',
      'GitHub evidence is not connected, so CI and PR requirements cannot be checked.',
      'Some evidence could not be retrieved; see sourceErrors. Unavailable evidence is not a failure.',
      'Have a reviewer check the items marked Needs review.',
    ]);
  });

  it('adds no GitHub source error when there is no GitHub PR link', async () => {
    const report = await runAudit(TEST_ISSUE_KEY, {
      jira: buildJira({
        async getRemoteLinks() {
          return [
            buildRemoteLink({
              url: 'https://example.com/design',
              title: 'Design',
            }),
          ];
        },
      }),
      now: fixedNow,
    });

    assert.deepEqual(report.sourceErrors, []);
  });

  it('returns the Jira issue partial report when getIssue rejects', async () => {
    let remoteLinksCalled = false;
    let commentsCalled = false;
    const report = await runAudit(TEST_ISSUE_KEY, {
      jira: buildJira({
        async getIssue() {
          throw Object.assign(new Error('Issue service is unavailable.'), {
            kind: 'unreachable',
            retryable: true,
          });
        },
        async getRemoteLinks() {
          remoteLinksCalled = true;
          return [];
        },
        async getComments() {
          commentsCalled = true;
          return [];
        },
      }),
      now: fixedNow,
    });

    assert.equal(report.overall, 'NO_CRITERIA');
    assert.equal(report.issueUrl, null);
    assert.deepEqual(report.recommendations, [
      'Retry the audit. Jira issue data could not be retrieved.',
    ]);
    assert.deepEqual(report.sourceErrors, [
      {
        source: 'jira',
        kind: 'unreachable',
        message: 'Issue service is unavailable.',
        retryable: true,
      },
    ]);
    assert.deepEqual(report.claimChecks, []);
    assert.deepEqual(report.requirements, []);
    assert.deepEqual(report.evidence, []);
    assert.equal(remoteLinksCalled, false);
    assert.equal(commentsCalled, false);
  });

  it('maps an invalid getIssue error kind to upstream_error', async () => {
    const report = await runAudit(TEST_ISSUE_KEY, {
      jira: buildJira({
        async getIssue() {
          throw Object.assign(new Error('Issue service is unavailable.'), {
            kind: 'timeout',
            retryable: true,
          });
        },
      }),
      now: fixedNow,
    });

    assert.deepEqual(report.sourceErrors, [
      {
        source: 'jira',
        kind: 'upstream_error',
        message: 'Issue service is unavailable.',
        retryable: false,
      },
    ]);
  });

  it('maps non-array links and comments to Jira source errors', async () => {
    const report = await runAudit(TEST_ISSUE_KEY, {
      jira: buildJira({
        async getRemoteLinks() {
          return {};
        },
        async getComments() {
          return {};
        },
      }),
      now: fixedNow,
    });

    assert.deepEqual(
      report.sourceErrors.map(({ source, kind, message, retryable }) => ({
        source,
        kind,
        message,
        retryable,
      })),
      [
        {
          source: 'jira',
          kind: 'upstream_error',
          message: 'jira.getRemoteLinks must return an array.',
          retryable: false,
        },
        {
          source: 'jira',
          kind: 'upstream_error',
          message: 'jira.getComments must return an array.',
          retryable: false,
        },
      ]
    );
    assert.equal(report.claimChecks.find(({ id }) => id === 'C6').status, 'MISSING');
  });

  it('continues with a missing C6 claim when getComments rejects', async () => {
    const report = await runAudit(TEST_ISSUE_KEY, {
      jira: buildJira({
        async getComments() {
          throw new Error('Comment service failed.');
        },
      }),
      now: fixedNow,
    });

    assert.equal(report.claimChecks.find(({ id }) => id === 'C6').status, 'MISSING');
    assert.deepEqual(report.sourceErrors, [
      {
        source: 'jira',
        kind: 'upstream_error',
        message: 'Comment service failed.',
        retryable: false,
      },
      {
        source: 'github',
        kind: 'unreachable',
        message: 'GitHub provider is not configured.',
        retryable: false,
      },
    ]);
  });

  it('continues with empty links when getRemoteLinks rejects', async () => {
    const report = await runAudit(TEST_ISSUE_KEY, {
      jira: buildJira({
        async getRemoteLinks() {
          throw Object.assign(new Error('Links are forbidden.'), {
            kind: 'forbidden',
            retryable: false,
          });
        },
      }),
      now: fixedNow,
    });

    assert.deepEqual(report.sourceErrors, [
      {
        source: 'jira',
        kind: 'forbidden',
        message: 'Links are forbidden.',
        retryable: false,
      },
    ]);
  });

  it('keeps non-GitHub links without calling parsePrUrl', async () => {
    const url = 'https://example.com/design';
    let parseCalls = 0;
    const report = await runAudit(TEST_ISSUE_KEY, {
      jira: buildJira({
        async getRemoteLinks() {
          return [buildRemoteLink({ url, title: 'Confluence design' })];
        },
      }),
      provider: buildProvider({
        parsePrUrl() {
          parseCalls += 1;
          return null;
        },
      }),
      now: fixedNow,
    });

    assert.equal(parseCalls, 0);
    assert.equal(
      report.evidence.some(
        ({ kind, url: evidenceUrl }) => kind === 'jira_link' && evidenceUrl === url
      ),
      true
    );
    assert.deepEqual(report.sourceErrors, []);
  });

  it('records unsupported GitHub URLs without Jira link evidence', async () => {
    const url = 'https://github.com/acme/app/issues/9';
    const report = await runAudit(TEST_ISSUE_KEY, {
      jira: buildJira({
        async getRemoteLinks() {
          return [buildRemoteLink({ url })];
        },
      }),
      provider: buildProvider(),
      now: fixedNow,
    });

    assert.equal(
      report.sourceErrors.some(
        ({ source, kind }) => source === 'github' && kind === 'unsupported_url'
      ),
      true
    );
    assert.equal(
      report.evidence.some(
        ({ kind, url: evidenceUrl }) => kind === 'jira_link' && evidenceUrl === url
      ),
      false
    );
    assert.equal(report.claimChecks.find(({ id }) => id === 'C1').status, 'MISSING');
  });

  it('audits the first of multiple supported PR links', async () => {
    const calls = [];
    const report = await runAudit(TEST_ISSUE_KEY, {
      jira: buildJira({
        async getRemoteLinks() {
          return [
            buildRemoteLink({ id: '1' }),
            buildRemoteLink({ id: '2' }),
          ];
        },
      }),
      provider: buildProvider({
        async getPr(owner, repo, number) {
          calls.push([owner, repo, number]);
          return buildPr();
        },
      }),
      now: fixedNow,
    });

    assert.deepEqual(calls, [['acme', 'app', 3]]);
    assert.equal(
      report.recommendations.includes(
        'More than one PR is linked; only the first was audited.'
      ),
      true
    );
  });

  it('preserves files when getPr rejects and does not request checks', async () => {
    let checksCalled = false;
    const report = await runAudit(TEST_ISSUE_KEY, {
      jira: buildJira(),
      provider: buildProvider({
        async getPr() {
          throw Object.assign(new Error('Pull request access denied.'), {
            kind: 'forbidden',
            retryable: false,
          });
        },
        async getChecks() {
          checksCalled = true;
          return buildChecks();
        },
      }),
      now: fixedNow,
    });

    assert.equal(report.claimChecks.find(({ id }) => id === 'C1').status, 'VERIFIED');
    assert.equal(report.claimChecks.find(({ id }) => id === 'C4').status, 'MISSING');
    assert.equal(report.claimChecks.find(({ id }) => id === 'C5').status, 'VERIFIED');
    assert.deepEqual(report.sourceErrors, [
      {
        source: 'github',
        kind: 'forbidden',
        message: 'Pull request access denied.',
        retryable: false,
      },
    ]);
    assert.equal(checksCalled, false);
  });

  it('records getChecks failures without producing contradictions', async () => {
    const report = await runAudit(TEST_ISSUE_KEY, {
      jira: buildJira(),
      provider: buildProvider({
        async getChecks() {
          throw Object.assign(new Error('Checks are rate limited.'), {
            kind: 'rate_limited',
            retryable: true,
          });
        },
      }),
      now: fixedNow,
    });

    assert.deepEqual(report.sourceErrors, [
      {
        source: 'github',
        kind: 'rate_limited',
        message: 'Checks are rate limited.',
        retryable: true,
      },
    ]);
    assert.equal(
      report.requirements.some(({ status }) => status === 'CONTRADICTED'),
      false
    );
    assert.equal(
      report.claimChecks.some(({ status }) => status === 'CONTRADICTED'),
      false
    );
  });

  it('throws TypeError for an empty issue key', async () => {
    await assert.rejects(
      () => runAudit('   ', { jira: buildJira(), now: fixedNow }),
      TypeError
    );
  });

  it('throws TypeError when Jira is missing a required method', async () => {
    const jira = {
      getIssue: async () => buildIssue(),
      getRemoteLinks: async () => [],
    };
    await assert.rejects(
      () => runAudit(TEST_ISSUE_KEY, { jira, now: fixedNow }),
      TypeError
    );
  });

  it('throws TypeError when the provider is missing a required method', async () => {
    const provider = {
      getPr: async () => buildPr(),
      getFiles: async () => [],
      getChecks: async () => buildChecks(),
    };
    await assert.rejects(
      () =>
        runAudit(TEST_ISSUE_KEY, {
          jira: buildJira(),
          provider,
          now: fixedNow,
        }),
      TypeError
    );
  });

  it('throws TypeError when now is not a function', async () => {
    await assert.rejects(
      () => runAudit(TEST_ISSUE_KEY, { jira: buildJira(), now: 'not a function' }),
      TypeError
    );
  });

  it('produces identical report JSON for identical inputs and clock values', async () => {
    const first = await runAudit(TEST_ISSUE_KEY, {
      jira: buildJira(),
      provider: buildProvider(),
      now: fixedNow,
    });
    const second = await runAudit(TEST_ISSUE_KEY, {
      jira: buildJira(),
      provider: buildProvider(),
      now: fixedNow,
    });

    assert.equal(JSON.stringify(first), JSON.stringify(second));
  });

  it('omits unsupported top-level report keys', async () => {
    const report = await runAudit(TEST_ISSUE_KEY, {
      jira: buildJira(),
      provider: buildProvider(),
      now: fixedNow,
    });

    assert.equal(Object.hasOwn(report, 'overallStatus'), false);
    assert.equal(Object.hasOwn(report, 'summary'), false);
    assert.equal(Object.hasOwn(report, 'criteria'), false);
  });

  it('returns the exact no-criteria recommendation', async () => {
    const report = await runAudit(TEST_ISSUE_KEY, {
      jira: buildJira({
        async getIssue() {
          return buildIssue({ description: null });
        },
      }),
      provider: buildProvider(),
      now: fixedNow,
    });

    assert.equal(report.overall, 'NO_CRITERIA');
    assert.deepEqual(report.recommendations, [
      "Add an 'Acceptance criteria' heading or list to the issue description. Supported formats: a heading or 'AC:' paragraph followed by a bullet, numbered or checkbox list.",
    ]);
  });
});
