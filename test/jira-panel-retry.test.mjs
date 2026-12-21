import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  isAuditActionDisabled,
  isValidPanelIssueKey,
} from '../src/frontend/main-ui-kit/audit-button-state.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const panelPath = path.join(
  __dirname,
  '..',
  'src',
  'frontend',
  'main-ui-kit',
  'jira-issue-panel.jsx'
);

describe('isValidPanelIssueKey', () => {
  it('accepts valid Jira issue keys including surrounding whitespace', () => {
    assert.equal(isValidPanelIssueKey('KAN-4'), true);
    assert.equal(isValidPanelIssueKey('MOBL-59'), true);
    assert.equal(isValidPanelIssueKey('  mobl-59  '), true);
    assert.equal(isValidPanelIssueKey('PROJ_2-123'), true);
    assert.equal(isValidPanelIssueKey(`${'A'.repeat(62)}-1`), true);
  });

  it('rejects missing, null, undefined, empty, whitespace-only, and non-string values', () => {
    for (const value of [null, undefined, '', '   ', '\t\n', 123, {}, ['KAN-4']]) {
      assert.equal(isValidPanelIssueKey(value), false);
    }
  });

  it('rejects malformed keys, zero issue numbers, and keys over 64 characters', () => {
    const overlong = `${'A'.repeat(63)}-1`; // 65 chars
    for (const value of [
      'KAN',
      'KAN-',
      '-4',
      'KAN-0',
      'KAN-01',
      '1PROJ-1',
      'PROJ 1-2',
      '../KAN-4',
      'KAN-4?token=abc',
      'INVALID!!!',
      overlong,
    ]) {
      assert.equal(isValidPanelIssueKey(value), false, `expected invalid for ${value}`);
    }
  });
});

describe('isAuditActionDisabled', () => {
  it('disables when an audit is already loading', () => {
    assert.equal(
      isAuditActionDisabled({
        isContextLoading: false,
        issueKey: 'KAN-4',
        isLoading: true,
      }),
      true
    );
  });

  it('disables while product context is loading', () => {
    assert.equal(
      isAuditActionDisabled({
        isContextLoading: true,
        issueKey: 'KAN-4',
        isLoading: false,
      }),
      true
    );
  });

  it('disables when issueKey is missing, empty, whitespace-only, malformed, or overlong', () => {
    const invalidKeys = [
      null,
      undefined,
      '',
      '   ',
      'INVALID',
      'KAN-0',
      '../bad-key',
      `${'P'.repeat(63)}-1`,
    ];
    for (const issueKey of invalidKeys) {
      assert.equal(
        isAuditActionDisabled({
          isContextLoading: false,
          issueKey,
          isLoading: false,
        }),
        true,
        `expected disabled for ${String(issueKey)}`
      );
    }
  });

  it('enables when context is loaded, not loading, and issueKey is valid (including padded whitespace)', () => {
    for (const issueKey of ['KAN-4', 'MOBL-59', '  KAN-4  ']) {
      assert.equal(
        isAuditActionDisabled({
          isContextLoading: false,
          issueKey,
          isLoading: false,
        }),
        false
      );
    }
  });

  it('defaults to disabled when called with no arguments', () => {
    assert.equal(isAuditActionDisabled(), true);
  });
});

describe('jira-issue-panel.jsx button guard wiring', () => {
  it('uses the shared isAuditDisabled guard on handleRunAudit, Retry Audit, and Run Audit', () => {
    const source = fs.readFileSync(panelPath, 'utf8');

    assert.match(
      source,
      /import\s+\{\s*isAuditActionDisabled\s*\}\s+from\s+'\.\/audit-button-state\.js';/
    );
    assert.match(
      source,
      /const\s+isAuditDisabled\s*=\s*isAuditActionDisabled\(\{\s*isContextLoading,\s*issueKey,\s*isLoading,?\s*\}\);/
    );
    assert.match(
      source,
      /const\s+handleRunAudit\s*=\s*async\s*\(\)\s*=>\s*\{\s*if\s*\(isAuditDisabled\)\s*\{\s*return;\s*\}/
    );
    assert.match(
      source,
      /<Button[^>]*isDisabled=\{isAuditDisabled\}[^>]*>\s*Retry Audit\s*<\/Button>/
    );
    assert.match(
      source,
      /<Button[^>]*isDisabled=\{isAuditDisabled\}[^>]*>\s*Run Audit\s*<\/Button>/
    );
  });
});
