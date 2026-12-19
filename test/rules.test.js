import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { evaluate } from '../src/core/rules.js';
import { buildChecks, buildFacts, buildPr } from './helpers/facts.js';

function getClaim(result, id) {
  return result.claimChecks.find((c) => c.id === id);
}

describe('rules.evaluate — evidence construction', () => {
  it('builds ev-pr-1, ev-status-1, ev-link-N, ev-jc-N, and ev-ci-N with observed facts only and no computed fields', () => {
    const facts = buildFacts({
      otherLinks: [
        { id: '10', url: 'https://example.com/spec', title: 'Design Spec' },
        { id: '11', url: 'https://example.com/runbook', title: null },
      ],
      comments: [
        {
          id: 'c-1',
          body: 'Shipped the hotfix. ' + 'x'.repeat(550),
          createdAt: '2026-12-19T10:00:00.000Z',
          author: 'Alice',
        },
      ],
    });

    const result = evaluate({ criteria: ['CI pipeline passes'], facts });

    assert.deepEqual(
      result.evidence.map((e) => e.id),
      ['ev-pr-1', 'ev-status-1', 'ev-link-1', 'ev-link-2', 'ev-jc-1', 'ev-ci-1']
    );

    for (const ev of result.evidence) {
      assert.equal('status' in ev, false);
      assert.equal('verdict' in ev, false);
      assert.equal('explanation' in ev, false);
    }

    const jc = result.evidence.find((e) => e.id === 'ev-jc-1');
    assert.equal(jc.details.text.length, 500);
    assert.equal(jc.observedAt, '2026-12-19T10:00:00.000Z');
  });

  it('sets changedPaths to null on ev-pr-1 when files is null', () => {
    const facts = buildFacts({ files: null });
    const result = evaluate({ criteria: [], facts });
    const prEv = result.evidence.find((e) => e.id === 'ev-pr-1');
    assert.equal(prEv.details.changedPaths, null);
  });
});

describe('rules.evaluate — C1 through C6 claim checks', () => {
  it('C1 pr_linked covers no provider, no prLink, and valid prLink', () => {
    assert.equal(
      getClaim(evaluate({ criteria: [], facts: buildFacts({ providerAvailable: false, pr: null }) }), 'C1').status,
      'MISSING'
    );
    assert.equal(
      getClaim(evaluate({ criteria: [], facts: buildFacts({ prLink: null, pr: null }) }), 'C1').status,
      'MISSING'
    );
    assert.equal(
      getClaim(evaluate({ criteria: [], facts: buildFacts() }), 'C1').status,
      'VERIFIED'
    );
  });

  it('C2 issue_reference matches whole tokens case-insensitively and avoids PROJ-14 matching PROJ-142', () => {
    const noProvider = evaluate({
      criteria: [],
      facts: buildFacts({ providerAvailable: false, pr: null }),
    });
    assert.equal(getClaim(noProvider, 'C2').status, 'NEEDS_REVIEW');

    const prNull = evaluate({
      criteria: [],
      facts: buildFacts({ pr: null }),
    });
    assert.equal(getClaim(prNull, 'C2').status, 'MISSING');

    const substringMismatch = evaluate({
      criteria: [],
      facts: buildFacts({
        issueKey: 'PROJ-14',
        pr: buildPr({ title: 'PROJ-142: unrelated work', body: 'Also touches PROJ-140' }),
      }),
    });
    assert.equal(getClaim(substringMismatch, 'C2').status, 'NEEDS_REVIEW');

    const caseInsensitiveMatch = evaluate({
      criteria: [],
      facts: buildFacts({
        issueKey: 'PROJ-14',
        pr: buildPr({ title: 'Fix login', body: 'Resolves proj-14 cleanly.' }),
      }),
    });
    assert.equal(getClaim(caseInsensitiveMatch, 'C2').status, 'VERIFIED');
  });

  it('C3 pr_merged and P4 warning JIRA_DONE_PR_NOT_MERGED', () => {
    const merged = evaluate({ criteria: [], facts: buildFacts() });
    assert.equal(getClaim(merged, 'C3').status, 'VERIFIED');
    assert.equal(getClaim(merged, 'C3').warning, null);

    const doneUnmerged = evaluate({
      criteria: [],
      facts: buildFacts({
        issueStatus: { name: 'Done', category: 'done' },
        pr: buildPr({ state: 'open', merged: false }),
      }),
    });
    assert.equal(getClaim(doneUnmerged, 'C3').status, 'MISSING');
    assert.equal(getClaim(doneUnmerged, 'C3').warning, 'JIRA_DONE_PR_NOT_MERGED');

    const inProgressUnmerged = evaluate({
      criteria: [],
      facts: buildFacts({
        issueStatus: { name: 'In Progress', category: 'indeterminate' },
        pr: buildPr({ state: 'open', merged: false }),
      }),
    });
    assert.equal(getClaim(inProgressUnmerged, 'C3').status, 'MISSING');
    assert.equal(getClaim(inProgressUnmerged, 'C3').warning, null);

    // P4: Done issue with no PR (pr: null) gets NO warning.
    const doneNoPr = evaluate({
      criteria: [],
      facts: buildFacts({
        issueStatus: { name: 'Done', category: 'done' },
        prLink: null,
        pr: null,
        checks: null,
        files: null,
      }),
    });
    assert.equal(getClaim(doneNoPr, 'C3').status, 'MISSING');
    assert.equal(getClaim(doneNoPr, 'C3').warning, null);
  });

  it('C4 ci_current_head handles unavailable checks, mismatched headSha, old-SHA check ignored, failed, pending, none, inaccessible, success', () => {
    const checksNull = evaluate({ criteria: [], facts: buildFacts({ checks: null }) });
    assert.equal(getClaim(checksNull, 'C4').status, 'MISSING');
    assert.equal(getClaim(checksNull, 'C4').explanation, 'Checks unavailable.');

    const shaMismatch = evaluate({
      criteria: [],
      facts: buildFacts({
        pr: buildPr({ headSha: 'new-sha' }),
        checks: buildChecks({ headSha: 'old-sha' }),
      }),
    });
    assert.equal(getClaim(shaMismatch, 'C4').status, 'MISSING');
    assert.equal(
      getClaim(shaMismatch, 'C4').explanation,
      'Checks belong to a different commit and were ignored.'
    );

    // Old-SHA success inside checks array must NOT override current-head failure.
    const mixedShaChecks = evaluate({
      criteria: [],
      facts: buildFacts({
        pr: buildPr({ headSha: 'new-sha' }),
        checks: {
          headSha: 'new-sha',
          conclusion: 'success',
          status: 'completed',
          checks: [
            {
              name: 'old-ci',
              status: 'completed',
              conclusion: 'success',
              headSha: 'old-sha',
              url: 'https://github.com/acme/app/actions/runs/1',
            },
            {
              name: 'current-ci',
              status: 'completed',
              conclusion: 'failure',
              headSha: 'new-sha',
              url: 'https://github.com/acme/app/actions/runs/2',
            },
          ],
        },
      }),
    });
    assert.equal(getClaim(mixedShaChecks, 'C4').status, 'CONTRADICTED');
    assert.deepEqual(
      mixedShaChecks.evidence.filter((e) => e.kind === 'ci_run').map((e) => e.title),
      ['current-ci']
    );

    // Pending
    const pending = evaluate({
      criteria: [],
      facts: buildFacts({
        checks: buildChecks({
          conclusion: 'pending',
          status: 'in_progress',
          checks: [
            {
              name: 'unit-tests',
              status: 'in_progress',
              conclusion: 'pending',
              headSha: 'abc123',
              url: 'https://github.com/acme/app/actions/runs/124',
            },
          ],
        }),
      }),
    });
    assert.equal(getClaim(pending, 'C4').status, 'MISSING');
    assert.match(getClaim(pending, 'C4').explanation, /pending/i);

    // None (all skipped/neutral)
    const noneChecks = evaluate({
      criteria: [],
      facts: buildFacts({
        checks: buildChecks({
          conclusion: 'none',
          checks: [
            {
              name: 'docs-only',
              status: 'completed',
              conclusion: 'skipped',
              headSha: 'abc123',
              url: 'https://github.com/acme/app/actions/runs/125',
            },
          ],
        }),
      }),
    });
    assert.equal(getClaim(noneChecks, 'C4').status, 'MISSING');
    assert.match(getClaim(noneChecks, 'C4').explanation, /none/i);

    // Inaccessible
    const inaccessible = evaluate({
      criteria: [],
      facts: buildFacts({
        checks: {
          headSha: 'abc123',
          conclusion: 'inaccessible',
          status: 'completed',
          checks: [],
        },
      }),
    });
    assert.equal(getClaim(inaccessible, 'C4').status, 'MISSING');
    assert.match(getClaim(inaccessible, 'C4').explanation, /inaccessible/i);
  });

  it('C5 test_file_changed detects test/spec/__tests__ and ignores non-test paths', () => {
    const matched = evaluate({ criteria: [], facts: buildFacts() });
    assert.equal(getClaim(matched, 'C5').status, 'VERIFIED');
    assert.deepEqual(getClaim(matched, 'C5').evidenceIds, ['ev-pr-1']);

    const noTests = evaluate({
      criteria: [],
      facts: buildFacts({
        files: [{ path: 'src/auth.js', status: 'modified' }],
      }),
    });
    assert.equal(getClaim(noTests, 'C5').status, 'MISSING');
  });

  it('C6 completion_claim handles unavailable comments, deterministic timestamp tie-breaker, and P5 negation guard', () => {
    const unavailable = evaluate({ criteria: [], facts: buildFacts({ comments: null }) });
    assert.equal(getClaim(unavailable, 'C6').status, 'MISSING');
    assert.equal(getClaim(unavailable, 'C6').explanation, 'Jira comments unavailable.');

    // P5 negation guard ignores "not", "never", "no", "n't", "not yet".
    const negatedOnly = evaluate({
      criteria: [],
      facts: buildFacts({
        comments: [
          { id: '1', body: 'PR was not merged yet.', createdAt: '2026-12-19T09:00:00.000Z', author: 'A' },
          { id: '2', body: "We haven't deployed this.", createdAt: '2026-12-19T09:05:00.000Z', author: 'B' },
          { id: '3', body: 'Never shipped to prod.', createdAt: '2026-12-19T09:10:00.000Z', author: 'C' },
          { id: '4', body: 'No tests added so far.', createdAt: '2026-12-19T09:15:00.000Z', author: 'D' },
          { id: '5', body: 'Not yet released.', createdAt: '2026-12-19T09:20:00.000Z', author: 'E' },
        ],
      }),
    });
    assert.equal(getClaim(negatedOnly, 'C6').status, 'MISSING');

    // Timestamp tie chooses lexicographically greater id ('c-20' > 'c-05').
    const tie = evaluate({
      criteria: [],
      facts: buildFacts({
        comments: [
          { id: 'c-20', body: 'Merged to main.', createdAt: '2026-12-19T10:00:00.000Z', author: 'Alice' },
          { id: 'c-05', body: 'Shipped the fix.', createdAt: '2026-12-19T10:00:00.000Z', author: 'Bob' },
        ],
      }),
    });
    const c6 = getClaim(tie, 'C6');
    assert.equal(c6.status, 'NEEDS_REVIEW');
    assert.equal(c6.warning, null);
    const chosenEv = tie.evidence.find((e) => e.id === c6.evidenceIds[0]);
    assert.equal(chosenEv.details.text, 'Merged to main.');
  });
});

describe('rules.evaluate — requirements and Proposed Readings P1–P5', () => {
  it('evaluates ci_pass, test_coverage, delivery, and behavioural requirements accurately', () => {
    const result = evaluate({
      criteria: [
        'CI pipeline passes',
        'Unit tests cover invalid login',
        'PR is merged to main',
        'Invalid login shows clear error',
      ],
      facts: buildFacts(),
    });

    assert.equal(result.requirements[0].status, 'VERIFIED');
    assert.equal(result.requirements[1].status, 'NEEDS_REVIEW');
    assert.equal(result.requirements[2].status, 'VERIFIED');
    assert.equal(result.requirements[3].status, 'NEEDS_REVIEW');
    assert.equal(
      result.requirements[3].explanation,
      'Behavioural correctness is not verified automatically; review the PR, changed paths and CI as supporting context.'
    );
  });

  it('D1: with no provider, ci_pass/test_coverage/delivery are MISSING and behavioural is NEEDS_REVIEW', () => {
    const result = evaluate({
      criteria: [
        'CI pipeline passes',
        'Unit tests cover login',
        'PR is merged to main',
        'User sees welcome banner',
      ],
      facts: buildFacts({
        providerAvailable: false,
        prLink: null,
        pr: null,
        files: null,
        checks: null,
      }),
    });

    assert.deepEqual(
      result.requirements.map((r) => r.status),
      ['MISSING', 'MISSING', 'MISSING', 'NEEDS_REVIEW']
    );
  });

  it('P2: test_coverage is MISSING with exact explanation when CI passed but no test/spec file changed', () => {
    const result = evaluate({
      criteria: ['Unit tests cover login'],
      facts: buildFacts({
        files: [{ path: 'src/auth.js', status: 'modified' }],
      }),
    });

    assert.equal(result.requirements[0].status, 'MISSING');
    assert.equal(
      result.requirements[0].explanation,
      'CI passed but no test or spec file changed.'
    );
  });

  it('P3: delivery is NEEDS_REVIEW when PR is merged but C2 is not VERIFIED', () => {
    const result = evaluate({
      criteria: ['PR is merged to main'],
      facts: buildFacts({
        pr: buildPr({ title: 'Fix login bug', body: 'No ticket key here' }),
      }),
    });

    assert.equal(result.requirements[0].status, 'NEEDS_REVIEW');
    assert.equal(
      result.requirements[0].explanation,
      'The PR is merged but does not reference the issue key.'
    );
  });

  it('P1: an earlier delivery claim comment (even when latest comment is a test claim) contradicts an unmerged PR', () => {
    const result = evaluate({
      criteria: ['PR is merged to main'],
      facts: buildFacts({
        pr: buildPr({ state: 'open', merged: false }),
        comments: [
          {
            id: 'c-1',
            body: 'Deployed to production earlier today.',
            createdAt: '2026-12-19T09:00:00.000Z',
            author: 'Alice',
          },
          {
            id: 'c-2',
            body: 'Unit tests added for login.',
            createdAt: '2026-12-19T11:00:00.000Z',
            author: 'Bob',
          },
        ],
      }),
    });

    // C6 cites latest relevant comment (c-2), while P1 still catches c-1 for delivery contradiction.
    const c6 = getClaim(result, 'C6');
    const c6Ev = result.evidence.find((e) => e.id === c6.evidenceIds[0]);
    assert.equal(c6Ev.details.text, 'Unit tests added for login.');

    assert.equal(result.requirements[0].status, 'CONTRADICTED');
    assert.deepEqual(result.requirements[0].evidenceIds, ['ev-pr-1', 'ev-jc-1']);
  });
});
