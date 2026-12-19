import test from 'node:test';
import assert from 'node:assert/strict';

import { adfToPlainText, extractCriteria } from '../src/core/adf.js';
import {
  classifyCriterion,
  evaluateChecksForHead,
  isTestFilePath,
  selectLatestCompletionComment,
} from '../src/core/rules.js';
import { runAudit } from '../src/core/audit.js';
import { validateAuditReport } from '../src/core/validate.js';

const FIXED_NOW = () => '2026-12-19T12:00:00.000Z';

function makeAdf(content) {
  return { type: 'doc', version: 1, content };
}

function heading(text, level = 2) {
  return { type: 'heading', attrs: { level }, content: [{ type: 'text', text }] };
}

function para(text) {
  return { type: 'paragraph', content: [{ type: 'text', text }] };
}

function bulletList(items) {
  return {
    type: 'bulletList',
    content: items.map((item) =>
      Array.isArray(item)
        ? { type: 'listItem', content: item }
        : { type: 'listItem', content: [para(item)] }
    ),
  };
}

function makeJira({
  key = 'PROJ-142',
  summary = 'Fix login errors',
  description = null,
  status = { name: 'In Progress', category: 'indeterminate' },
  remoteLinks = [],
  comments = [],
} = {}) {
  return {
    async getIssue() {
      return {
        key,
        url: `https://example.atlassian.net/browse/${key}`,
        summary,
        description,
        status,
      };
    },
    async getRemoteLinks() {
      return remoteLinks;
    },
    async getComments() {
      return comments;
    },
  };
}

function makeProvider({ pr, files = [], checks = null } = {}) {
  return {
    parsePrUrl(url) {
      const m = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)/i.exec(url);
      if (!m) {
        const err = new Error('Unsupported URL');
        err.source = 'github';
        err.kind = 'unsupported_url';
        err.retryable = false;
        throw err;
      }
      return {
        owner: m[1],
        repo: m[2],
        number: Number(m[3]),
        url: `https://github.com/${m[1]}/${m[2]}/pull/${m[3]}`,
      };
    },
    async getPr() {
      return pr;
    },
    async getFiles() {
      return files;
    },
    async getChecks(_owner, _repo, headSha) {
      if (checks) return checks;
      return { headSha, conclusion: 'none', status: 'completed', checks: [] };
    },
  };
}

test('extractCriteria supports Acceptance Criteria heading, AC: alias, nested lists, and stops at next heading', () => {
  const doc = makeAdf([
    para('Background prose ignored'),
    heading('Acceptance Criteria'),
    bulletList([
      [para('CI pipeline passes'), bulletList(['All checks green'])],
    ]),
    {
      type: 'taskList',
      content: [
        { type: 'taskItem', content: [{ type: 'text', text: 'Unit tests cover login' }] },
      ],
    },
    para('Standalone prose paragraph ignored'),
    heading('Out of scope'),
    bulletList(['Must not be extracted']),
  ]);

  const criteria = extractCriteria(doc);
  assert.deepEqual(criteria, [
    'CI pipeline passes\n  - All checks green',
    'Unit tests cover login',
  ]);

  const aliasDoc = makeAdf([
    heading('AC:', 3),
    {
      type: 'orderedList',
      content: [
        { type: 'listItem', content: [para('Changes are merged to main')] },
      ],
    },
  ]);
  assert.deepEqual(extractCriteria(aliasDoc), ['Changes are merged to main']);
  assert.equal(adfToPlainText(para('Hello')), 'Hello');
});

test('classifyCriterion obeys precedence: ci_pass > test_coverage > delivery > behavioural', () => {
  assert.equal(classifyCriterion('CI tests pass in pipeline'), 'ci_pass');
  assert.equal(classifyCriterion('Unit tests cover valid login'), 'test_coverage');
  assert.equal(classifyCriterion('PR is merged and deployed'), 'delivery');
  assert.equal(classifyCriterion('Login screen shows clear error message'), 'behavioural');
});

test('isTestFilePath matches test, spec, and __tests__ case-insensitively', () => {
  assert.equal(isTestFilePath('test/auth.test.js'), true);
  assert.equal(isTestFilePath('src/__tests__/login.js'), true);
  assert.equal(isTestFilePath('src/auth.SPEC.ts'), true);
  assert.equal(isTestFilePath('src/auth.js'), false);
});

test('selectLatestCompletionComment sorts by createdAt and breaks ties by lexicographically greater ID', () => {
  const picked = selectLatestCompletionComment([
    { id: 'comment-1', body: 'Unrelated note', createdAt: '2026-12-19T12:00:00.000Z' },
    { id: 'comment-2', body: 'Shipped the fix.', createdAt: '2026-12-19T10:00:00.000Z' },
    { id: 'comment-9', body: 'Merged to main.', createdAt: '2026-12-19T10:00:00.000Z' },
  ]);
  assert.equal(picked?.id, 'comment-9');
});

test('no supported acceptance criteria produces NO_CRITERIA and zero counts', async () => {
  const report = await runAudit('PROJ-1', {
    jira: makeJira({ key: 'PROJ-1', description: makeAdf([para('Just a paragraph')]) }),
    now: FIXED_NOW,
  });

  assert.equal(report.overall, 'NO_CRITERIA');
  assert.deepEqual(report.counts, { verified: 0, missing: 0, contradicted: 0, needsReview: 0 });
  assert.deepEqual(report.requirements, []);
  assert.equal(validateAuditReport(report).valid, true);
});

test('all requirements verified yields VERIFIED', async () => {
  const report = await runAudit('PROJ-142', {
    jira: makeJira({
      description: makeAdf([
        heading('Acceptance Criteria'),
        bulletList(['CI pipeline passes', 'Changes are merged to main']),
      ]),
      status: { name: 'Done', category: 'done' },
      remoteLinks: [
        { id: '1', url: 'https://github.com/acme/app/pull/3', title: 'Fix', relationship: 'implements' },
      ],
    }),
    provider: makeProvider({
      pr: {
        owner: 'acme',
        repo: 'app',
        number: 3,
        url: 'https://github.com/acme/app/pull/3',
        title: 'PROJ-142: fix login errors',
        body: 'Resolves PROJ-142',
        state: 'merged',
        merged: true,
        headSha: 'abc123',
      },
      files: [{ path: 'src/auth.js', status: 'modified' }],
      checks: {
        headSha: 'abc123',
        status: 'completed',
        conclusion: 'success',
        checks: [
          { name: 'unit-tests', status: 'completed', conclusion: 'success', headSha: 'abc123', url: 'https://github.com/acme/app/actions/runs/1' },
        ],
      },
    }),
    now: FIXED_NOW,
  });

  assert.equal(report.overall, 'VERIFIED');
  assert.deepEqual(report.counts, { verified: 2, missing: 0, contradicted: 0, needsReview: 0 });
  assert.equal(validateAuditReport(report).valid, true);
});

test('missing GitHub evidence (Jira-only mode) produces MISSING and INCOMPLETE, never FAILED', async () => {
  const report = await runAudit('PROJ-142', {
    jira: makeJira({
      description: makeAdf([
        heading('Acceptance Criteria'),
        bulletList([
          'CI pipeline passes',
          'Unit tests cover valid login',
          'Changes are merged',
          'Login shows invalid password message',
        ]),
      ]),
      remoteLinks: [
        { id: '10133', url: 'https://github.com/pranavvb26-lang/AiAudit/pull/1', title: 'PR #1', relationship: 'implements' },
      ],
    }),
    provider: null,
    now: FIXED_NOW,
  });

  assert.equal(report.overall, 'INCOMPLETE');
  assert.equal(report.requirements[0].status, 'MISSING');
  assert.equal(report.requirements[1].status, 'MISSING');
  assert.equal(report.requirements[2].status, 'MISSING');
  assert.equal(report.requirements[3].status, 'NEEDS_REVIEW');
  assert.equal(report.claimChecks.find((c) => c.id === 'C1').status, 'MISSING');
  assert.equal(report.claimChecks.find((c) => c.id === 'C2').status, 'NEEDS_REVIEW');
  assert.equal(report.claimChecks.find((c) => c.id === 'C3').status, 'MISSING');
  assert.equal(report.claimChecks.find((c) => c.id === 'C4').status, 'MISSING');
  assert.equal(report.claimChecks.find((c) => c.id === 'C5').status, 'MISSING');
  assert.deepEqual(report.sourceErrors, [
    {
      source: 'github',
      kind: 'unreachable',
      message: 'GitHub provider is not configured.',
      retryable: false,
    },
  ]);
  assert.deepEqual(report.counts, { verified: 0, missing: 3, contradicted: 0, needsReview: 1 });
  assert.equal(validateAuditReport(report).valid, true);
});

test('old-SHA CI success must not override current-head failure', async () => {
  const evalResult = evaluateChecksForHead(
    {
      headSha: 'new-sha',
      checks: [
        { name: 'old-pass', status: 'completed', conclusion: 'success', headSha: 'old-sha' },
        { name: 'new-fail', status: 'completed', conclusion: 'failure', headSha: 'new-sha' },
      ],
    },
    'new-sha'
  );
  assert.equal(evalResult.outcome, 'failed');

  const skippedOnly = evaluateChecksForHead(
    {
      headSha: 'new-sha',
      checks: [
        { name: 'docs-skip', status: 'completed', conclusion: 'skipped', headSha: 'new-sha' },
        { name: 'lint-neutral', status: 'completed', conclusion: 'neutral', headSha: 'new-sha' },
      ],
    },
    'new-sha'
  );
  assert.equal(skippedOnly.outcome, 'none');

  const report = await runAudit('PROJ-142', {
    jira: makeJira({
      description: makeAdf([heading('Acceptance Criteria'), bulletList(['CI pipeline passes'])]),
      remoteLinks: [{ id: '1', url: 'https://github.com/acme/app/pull/3', title: 'PR', relationship: 'implements' }],
    }),
    provider: makeProvider({
      pr: {
        owner: 'acme', repo: 'app', number: 3, url: 'https://github.com/acme/app/pull/3',
        title: 'PROJ-142: fix', body: '', state: 'open', merged: false, headSha: 'new-sha',
      },
      checks: {
        headSha: 'new-sha',
        checks: [
          { name: 'old-pass', status: 'completed', conclusion: 'success', headSha: 'old-sha' },
          { name: 'new-fail', status: 'completed', conclusion: 'timed_out', headSha: 'new-sha' },
        ],
      },
    }),
    now: FIXED_NOW,
  });

  assert.equal(report.overall, 'FAILED');
  assert.equal(report.claimChecks.find((c) => c.id === 'C4').status, 'CONTRADICTED');
  assert.equal(report.requirements[0].status, 'CONTRADICTED');
  assert.equal(validateAuditReport(report).valid, true);
});

test('test_coverage never becomes VERIFIED from file presence + CI alone', async () => {
  const report = await runAudit('PROJ-142', {
    jira: makeJira({
      description: makeAdf([
        heading('Acceptance Criteria'),
        bulletList(['Unit tests cover valid and invalid login']),
      ]),
      remoteLinks: [{ id: '1', url: 'https://github.com/acme/app/pull/3', title: 'PR', relationship: 'implements' }],
    }),
    provider: makeProvider({
      pr: {
        owner: 'acme', repo: 'app', number: 3, url: 'https://github.com/acme/app/pull/3',
        title: 'PROJ-142: fix', body: '', state: 'merged', merged: true, headSha: 'abc123',
      },
      files: [{ path: 'test/login.test.js', status: 'added' }],
      checks: {
        headSha: 'abc123',
        checks: [{ name: 'tests', status: 'completed', conclusion: 'success', headSha: 'abc123' }],
      },
    }),
    now: FIXED_NOW,
  });

  assert.equal(report.claimChecks.find((c) => c.id === 'C5').status, 'VERIFIED');
  assert.equal(report.requirements[0].status, 'NEEDS_REVIEW');
  assert.equal(report.overall, 'INCOMPLETE');
  assert.equal(validateAuditReport(report).valid, true);
});

test('C3 Jira Done + unmerged PR emits warning without contradiction when no completion claim exists', async () => {
  const report = await runAudit('PROJ-142', {
    jira: makeJira({
      description: makeAdf([heading('Acceptance Criteria'), bulletList(['Changes are merged'])]),
      status: { name: 'Done', category: 'done' },
      remoteLinks: [{ id: '1', url: 'https://github.com/acme/app/pull/3', title: 'PR', relationship: 'implements' }],
    }),
    provider: makeProvider({
      pr: {
        owner: 'acme', repo: 'app', number: 3, url: 'https://github.com/acme/app/pull/3',
        title: 'PROJ-142: fix', body: '', state: 'open', merged: false, headSha: 'abc123',
      },
    }),
    now: FIXED_NOW,
  });

  const c3 = report.claimChecks.find((c) => c.id === 'C3');
  assert.equal(c3.status, 'MISSING');
  assert.equal(c3.warning, 'JIRA_DONE_PR_NOT_MERGED');
  assert.equal(report.requirements[0].status, 'MISSING');
  assert.equal(report.overall, 'INCOMPLETE');
  assert.equal(validateAuditReport(report).valid, true);
});

test('explicit merged/shipped claim + unmerged PR triggers delivery contradiction', async () => {
  const report = await runAudit('PROJ-142', {
    jira: makeJira({
      description: makeAdf([heading('Acceptance Criteria'), bulletList(['Changes are merged'])]),
      status: { name: 'Done', category: 'done' },
      remoteLinks: [{ id: '1', url: 'https://github.com/acme/app/pull/3', title: 'PR', relationship: 'implements' }],
      comments: [{ id: 'c1', body: 'Merged and shipped to production.', createdAt: '2026-12-19T10:00:00.000Z', author: 'Dev' }],
    }),
    provider: makeProvider({
      pr: {
        owner: 'acme', repo: 'app', number: 3, url: 'https://github.com/acme/app/pull/3',
        title: 'PROJ-142: fix', body: '', state: 'open', merged: false, headSha: 'abc123',
      },
    }),
    now: FIXED_NOW,
  });

  assert.equal(report.requirements[0].status, 'CONTRADICTED');
  assert.equal(report.overall, 'FAILED');
  assert.equal(report.claimChecks.find((c) => c.id === 'C6').status, 'NEEDS_REVIEW');
  assert.equal(validateAuditReport(report).valid, true);
});

test('API errors map to sourceErrors and never produce contradictions', async () => {
  const report = await runAudit('PROJ-142', {
    jira: makeJira({
      description: makeAdf([heading('Acceptance Criteria'), bulletList(['CI pipeline passes'])]),
      remoteLinks: [{ id: '1', url: 'https://github.com/acme/app/pull/3', title: 'PR', relationship: 'implements' }],
    }),
    provider: {
      parsePrUrl: makeProvider({}).parsePrUrl,
      async getPr() {
        const err = new Error('GitHub rate limit exceeded.');
        err.source = 'github';
        err.kind = 'rate_limited';
        err.retryable = true;
        throw err;
      },
      async getFiles() {
        return [];
      },
      async getChecks() {
        return { headSha: null, conclusion: 'inaccessible', checks: [] };
      },
    },
    now: FIXED_NOW,
  });

  assert.equal(report.overall, 'INCOMPLETE');
  assert.equal(report.requirements[0].status, 'MISSING');
  assert.deepEqual(report.sourceErrors, [
    {
      source: 'github',
      kind: 'rate_limited',
      message: 'GitHub rate limit exceeded.',
      retryable: true,
    },
  ]);
  assert.equal(validateAuditReport(report).valid, true);
});

test('report counts include requirements only and validateAuditReport catches bad schema', () => {
  const bad = { auditVersion: '1.0', overall: 'UNKNOWN' };
  const result = validateAuditReport(bad);
  assert.equal(result.valid, false);
  assert.ok(result.errors.length > 0);
});

test('v1.1 §4.3: thrown adapter error without source property maps using defaultSource and falls back for invalid kind', async () => {
  const report = await runAudit('PROJ-142', {
    jira: makeJira({
      description: makeAdf([heading('Acceptance Criteria'), bulletList(['CI pipeline passes'])]),
      remoteLinks: [{ id: '1', url: 'https://github.com/acme/app/pull/3', title: 'PR', relationship: 'implements' }],
    }),
    provider: {
      parsePrUrl: makeProvider({}).parsePrUrl,
      async getPr() {
        const err = new Error('Temporary GitHub outage.');
        err.kind = 'not_a_real_kind';
        err.retryable = true;
        throw err;
      },
      async getFiles() {
        return [];
      },
      async getChecks() {
        return { headSha: null, conclusion: 'inaccessible', checks: [] };
      },
    },
    now: FIXED_NOW,
  });

  assert.deepEqual(report.sourceErrors, [
    {
      source: 'github',
      kind: 'upstream_error',
      message: 'Temporary GitHub outage.',
      retryable: false,
    },
  ]);
  assert.equal(validateAuditReport(report).valid, true);
});
