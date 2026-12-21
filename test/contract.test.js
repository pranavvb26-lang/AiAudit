import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runAudit } from '../src/core/run-audit.js';
import { validateAuditReport } from '../src/core/schema.js';
import {
  buildChecks,
  buildIssue,
  buildJira,
  buildPr,
  buildProvider,
  TEST_ISSUE_KEY,
  TEST_TIMESTAMP,
} from './helpers/fakes.js';

const now = () => TEST_TIMESTAMP;
const statusOf = (report, id) => report.claimChecks.find((c) => c.id === id)?.status;

function adfCriteria(items) {
  return {
    type: 'doc',
    content: [
      { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Acceptance Criteria' }] },
      {
        type: 'bulletList',
        content: items.map((text) => ({
          type: 'listItem',
          content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
        })),
      },
    ],
  };
}

const failedRun = {
  name: 'unit-tests',
  status: 'completed',
  conclusion: 'failed',
  headSha: 'abc123',
  url: 'https://github.com/acme/app/actions/runs/9',
};
const passedRun = { ...failedRun, conclusion: 'success' };

describe('CONTRACT §12 end-to-end scenarios', () => {
  it('2: all requirements verified produces VERIFIED', async () => {
    const report = await runAudit(TEST_ISSUE_KEY, {
      jira: buildJira({
        getIssue: async () => buildIssue({ description: adfCriteria(['CI pipeline passes', 'The PR is merged']) }),
      }),
      provider: buildProvider({
        getChecks: async () => buildChecks({ conclusion: 'success', checks: [passedRun] }),
      }),
      now,
    });
    assert.deepEqual(validateAuditReport(report), []);
    assert.equal(report.overall, 'VERIFIED');
    assert.equal(report.counts.verified, 2);
  });

  it('3: missing GitHub evidence gives INCOMPLETE with no CONTRADICTED', async () => {
    const report = await runAudit(TEST_ISSUE_KEY, {
      jira: buildJira(),
      provider: buildProvider({
        getPr: async () => {
          throw Object.assign(new Error('Pull request access denied.'), { kind: 'forbidden', retryable: false });
        },
      }),
      now,
    });
    assert.equal(report.overall, 'INCOMPLETE');
    assert.equal(report.requirements.some((r) => r.status === 'CONTRADICTED'), false);
    assert.equal(report.sourceErrors.some((e) => e.source === 'github'), true);
  });

  it('4: current-head CI failure gives CONTRADICTED and FAILED', async () => {
    const report = await runAudit(TEST_ISSUE_KEY, {
      jira: buildJira({
        getIssue: async () => buildIssue({ description: adfCriteria(['CI pipeline passes']) }),
      }),
      provider: buildProvider({
        getChecks: async () => buildChecks({ conclusion: 'failed', checks: [failedRun] }),
      }),
      now,
    });
    assert.equal(statusOf(report, 'C4'), 'CONTRADICTED');
    assert.equal(report.overall, 'FAILED');
  });

  it('5: old-SHA success cannot override a current-head failure', async () => {
    const report = await runAudit(TEST_ISSUE_KEY, {
      jira: buildJira({
        getIssue: async () => buildIssue({ description: adfCriteria(['CI pipeline passes']) }),
      }),
      provider: buildProvider({
        getChecks: async () =>
          buildChecks({ conclusion: 'success', checks: [failedRun, { ...passedRun, headSha: 'old-sha' }] }),
      }),
      now,
    });
    assert.equal(statusOf(report, 'C4'), 'CONTRADICTED');
    assert.equal(report.overall, 'FAILED');
  });

  it('5: old-SHA success cannot make a pending current head VERIFIED', async () => {
    const report = await runAudit(TEST_ISSUE_KEY, {
      jira: buildJira({
        getIssue: async () => buildIssue({ description: adfCriteria(['CI pipeline passes']) }),
      }),
      provider: buildProvider({
        getChecks: async () =>
          buildChecks({
            conclusion: 'pending',
            checks: [{ ...passedRun, status: 'in_progress', conclusion: 'pending' }, { ...passedRun, headSha: 'old-sha' }],
          }),
      }),
      now,
    });
    assert.equal(statusOf(report, 'C4'), 'MISSING');
    assert.notEqual(report.overall, 'VERIFIED');
  });

  it('7: forbidden GitHub checks are missing evidence, not a contradiction', async () => {
    const report = await runAudit(TEST_ISSUE_KEY, {
      jira: buildJira({
        getIssue: async () => buildIssue({ description: adfCriteria(['CI pipeline passes']) }),
      }),
      provider: buildProvider({
        getChecks: async () => {
          throw Object.assign(new Error('Forbidden.'), {
            kind: 'forbidden',
            retryable: false,
          });
        },
      }),
      now,
    });

    assert.deepEqual(validateAuditReport(report), []);
    assert.equal(
      report.sourceErrors.some(
        (error) => error.source === 'github' && error.kind === 'forbidden'
      ),
      true
    );
    assert.equal(statusOf(report, 'C4'), 'MISSING');
    assert.equal(
      report.requirements.find((requirement) => requirement.type === 'ci_pass')
        ?.status,
      'MISSING'
    );
    assert.equal(
      report.requirements.some((requirement) => requirement.status === 'CONTRADICTED'),
      false
    );
    assert.equal(
      report.claimChecks.some((claimCheck) => claimCheck.status === 'CONTRADICTED'),
      false
    );
  });

  it('10: Done with an unmerged PR gives the warning, not FAILED', async () => {
    const report = await runAudit(TEST_ISSUE_KEY, {
      jira: buildJira({
        getIssue: async () =>
          buildIssue({
            description: adfCriteria(['The PR is merged']),
            status: { name: 'Done', category: 'done' },
          }),
      }),
      provider: buildProvider({ getPr: async () => buildPr({ merged: false, state: 'open' }) }),
      now,
    });
    assert.equal(statusOf(report, 'C3'), 'MISSING');
    assert.equal(report.claimChecks.find((c) => c.id === 'C3').warning, 'JIRA_DONE_PR_NOT_MERGED');
    assert.notEqual(report.overall, 'FAILED');
  });
});