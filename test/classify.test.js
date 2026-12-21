import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CRITERION_TYPES, classifyCriterion } from '../src/core/classify.js';

describe('CRITERION_TYPES', () => {
  it('exports the exact canonical criterion types array in precedence order', () => {
    assert.deepEqual(CRITERION_TYPES, [
      'ci_pass',
      'test_coverage',
      'delivery',
      'behavioural',
    ]);
  });
});

describe('classifyCriterion', () => {
  it('classifies ci_pass criteria from CI/build/pipeline/checks keywords', () => {
    assert.equal(classifyCriterion('CI passes on the PR head.'), 'ci_pass');
    assert.equal(classifyCriterion('Pipeline is green before review.'), 'ci_pass');
    assert.equal(classifyCriterion('All tests pass without errors.'), 'ci_pass');
    assert.equal(classifyCriterion('Build succeeds with zero warnings.'), 'ci_pass');
    assert.equal(classifyCriterion('Status checks are passing.'), 'ci_pass');
  });

  it('classifies test_coverage criteria from test/spec/coverage/unit/e2e keywords', () => {
    assert.equal(classifyCriterion('Unit tests cover valid and invalid login.'), 'test_coverage');
    assert.equal(classifyCriterion('Add e2e test for checkout flow.'), 'test_coverage');
    assert.equal(classifyCriterion('Maintain at least 80% code coverage.'), 'test_coverage');
    assert.equal(classifyCriterion('Add a spec for token expiration.'), 'test_coverage');
  });

  it('classifies delivery criteria from merge/merged/deploy/release/ship keywords', () => {
    assert.equal(classifyCriterion('Pull request is merged to main.'), 'delivery');
    assert.equal(classifyCriterion('Merge PR into release branch.'), 'delivery');
    assert.equal(classifyCriterion('Changes are deployed to staging.'), 'delivery');
    assert.equal(classifyCriterion('Release v1.2 to production.'), 'delivery');
    assert.equal(classifyCriterion('Ship behind feature flag.'), 'delivery');
  });

  it('uses precedence ci_pass > test_coverage > delivery for mixed criteria', () => {
    assert.equal(
      classifyCriterion('CI pipeline passes, unit tests cover auth, and PR is merged.'),
      'ci_pass'
    );
    assert.equal(
      classifyCriterion('Unit tests are added and changes are deployed to staging.'),
      'test_coverage'
    );
  });

  it('does not match "spec" inside "specific" and handles ambiguous prose conservatively', () => {
    assert.equal(classifyCriterion('Follow the specific API error format.'), 'behavioural');
    assert.equal(classifyCriterion('Build a responsive settings form.'), 'behavioural');
    assert.equal(classifyCriterion('Passing invalid credentials returns HTTP 401.'), 'behavioural');
    assert.equal(classifyCriterion('Show a green confirmation banner after save.'), 'behavioural');
    assert.equal(classifyCriterion('Display release notes inside the help modal.'), 'behavioural');
    assert.equal(classifyCriterion('Merge duplicate contacts from the settings page.'), 'behavioural');
    assert.equal(classifyCriterion('Users can test their webhook URL in settings.'), 'behavioural');
    assert.equal(classifyCriterion('Display unit price next to each line item.'), 'behavioural');
  });

  it('falls back to behavioural for functional criteria and empty strings', () => {
    assert.equal(classifyCriterion('Users receive a password reset email.'), 'behavioural');
    assert.equal(classifyCriterion(''), 'behavioural');
    assert.equal(classifyCriterion('   '), 'behavioural');
  });

  it('throws TypeError for non-string inputs', () => {
    assert.throws(() => classifyCriterion(null), TypeError);
    assert.throws(() => classifyCriterion(undefined), TypeError);
    assert.throws(() => classifyCriterion(123), TypeError);
    assert.throws(() => classifyCriterion({}), TypeError);
    assert.throws(() => classifyCriterion(['CI passes']), TypeError);
  });

  it('returns only a canonical type string without implying satisfaction', () => {
    const result = classifyCriterion('CI pipeline passes.');
    assert.equal(typeof result, 'string');
    assert.equal(CRITERION_TYPES.includes(result), true);
  });
});
