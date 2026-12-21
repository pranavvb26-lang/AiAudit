/**
 * Pure UI guard helpers for Jira issue-panel audit actions (`Run Audit` and `Retry Audit`).
 *
 * Mirrors the backend Jira issue-key validation in `src/adapters/jira.js` without
 * importing `@forge/api`, React, or any runtime side effects so both the UI Kit
 * frontend bundle and native Node.js tests can share the same logic.
 */

const ISSUE_KEY_PATTERN = /^[A-Za-z][A-Za-z0-9_]*-[1-9][0-9]*$/;
const MAX_ISSUE_KEY_LENGTH = 64;

/**
 * Returns true if `rawIssueKey` trims to a valid Jira issue key matching
 * `^[A-Za-z][A-Za-z0-9_]*-[1-9][0-9]*$` and at most 64 characters.
 *
 * @param {unknown} rawIssueKey
 * @returns {boolean}
 */
export function isValidPanelIssueKey(rawIssueKey) {
  if (typeof rawIssueKey !== 'string') {
    return false;
  }
  const trimmed = rawIssueKey.trim();
  return (
    trimmed.length > 0 &&
    trimmed.length <= MAX_ISSUE_KEY_LENGTH &&
    ISSUE_KEY_PATTERN.test(trimmed)
  );
}

/**
 * Returns true when `Run Audit` / `Retry Audit` must be disabled:
 * - Forge product context is still loading,
 * - an audit request is already loading, or
 * - the issue key is missing or invalid.
 *
 * @param {object} [state]
 * @param {boolean} [state.isContextLoading]
 * @param {unknown} [state.issueKey]
 * @param {boolean} [state.isLoading]
 * @returns {boolean}
 */
export function isAuditActionDisabled({
  isContextLoading = false,
  issueKey = null,
  isLoading = false,
} = {}) {
  return Boolean(isContextLoading) || Boolean(isLoading) || !isValidPanelIssueKey(issueKey);
}
