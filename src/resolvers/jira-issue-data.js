import {
  InvalidIssueKeyError,
  JiraAdapterError,
  createJiraAdapter,
  normalizeIssueKey,
} from '../adapters/jira.js';
import { createDefaultGitHubProvider } from '../adapters/github-transport.js';
import { runAudit as defaultRunAudit } from '../core/run-audit.js';

/**
 * Converts a caught error into a safe CONTRACT.md section 8 source error without
 * exposing internal stack traces, secrets, or user identifiers.
 */
function toSafeSourceError(error, label) {
  if (error instanceof JiraAdapterError) {
    return error.toSourceError();
  }
  return {
    source: 'jira',
    kind: 'upstream_error',
    message: `Unexpected error while reading Jira ${label}.`,
    retryable: false,
  };
}

/**
 * Builds the read-only S2 Jira issue retrieval resolver handler.
 *
 * Reads the current Jira issue key from Forge context (`req.context.extension.issue.key`)
 * as required by CONTRACT.md section 11. Never hardcodes an issue key, never fabricates
 * Jira data, and never calculates an audit verdict.
 *
 * Separated from `jira-issue-panel.js` so unit tests can run under native Node.js ESM
 * without hitting `@forge/resolver`'s bundler-oriented CommonJS default export.
 *
 * @param {object} [options]
 * @param {object} [options.jira] - Jira adapter instance (injectable for unit tests).
 */
export function createGetJiraIssueDataHandler({ jira = createJiraAdapter() } = {}) {
  return async function getJiraIssueData(req) {
    const rawIssueKey = req?.context?.extension?.issue?.key;
    let issueKey;

    try {
      issueKey = normalizeIssueKey(rawIssueKey);
    } catch (error) {
      if (error instanceof InvalidIssueKeyError) {
        return {
          spike: 'S2-jira-issue-retrieval',
          ok: false,
          partial: false,
          issueKey: null,
          issue: null,
          remoteLinks: [],
          comments: [],
          error: {
            code: error.code,
            message: error.message,
          },
          sourceErrors: [],
          notice: 'Jira retrieval only. No audit verdict was calculated.',
        };
      }
      throw error;
    }

    const sourceErrors = [];
    let issue = null;

    try {
      issue = await jira.getIssue(issueKey);
    } catch (error) {
      sourceErrors.push(toSafeSourceError(error, `issue ${issueKey}`));
      return {
        spike: 'S2-jira-issue-retrieval',
        ok: false,
        partial: false,
        issueKey,
        issue: null,
        remoteLinks: [],
        comments: [],
        error: null,
        sourceErrors,
        notice: 'Jira retrieval only. No audit verdict was calculated.',
      };
    }

    // Fetch remote links and comments independently so one optional failure yields a partial result.
    const [linksResult, commentsResult] = await Promise.allSettled([
      jira.getRemoteLinks(issueKey),
      jira.getComments(issueKey),
    ]);

    const remoteLinks =
      linksResult.status === 'fulfilled' ? linksResult.value : [];
    if (linksResult.status === 'rejected') {
      sourceErrors.push(toSafeSourceError(linksResult.reason, `remote links for ${issueKey}`));
    }

    const comments =
      commentsResult.status === 'fulfilled' ? commentsResult.value : [];
    if (commentsResult.status === 'rejected') {
      sourceErrors.push(toSafeSourceError(commentsResult.reason, `comments for ${issueKey}`));
    }

    return {
      spike: 'S2-jira-issue-retrieval',
      ok: sourceErrors.length === 0,
      partial: sourceErrors.length > 0,
      issueKey,
      issue,
      remoteLinks,
      comments,
      error: null,
      sourceErrors,
      notice: 'Jira retrieval only. No audit verdict was calculated.',
    };
  };
}

/**
 * Builds the `runAudit` resolver handler wired to the pure deterministic core engine.
 *
 * Reads the current Jira issue key from Forge context (`req.context.extension.issue.key`)
 * per CONTRACT.md section 11. In Day 1 Jira-only mode, `provider` defaults to `null`
 * so missing GitHub evidence produces `MISSING`, never `FAILED` or fabricated PR data.
 *
 * @param {object} [options]
 * @param {object} [options.jira] - Jira adapter instance (injectable for unit tests).
 * @param {object|null} [options.provider] - Optional GitHub provider adapter (explicit `null` forces Jira-only mode).
 * @param {Function} [options.runAuditFn] - Optional injected runAudit function for tests.
 */
export function createRunAuditHandler({
  jira = createJiraAdapter(),
  provider = createDefaultGitHubProvider(),
  runAuditFn = defaultRunAudit,
} = {}) {
  return async function runAuditResolver(req) {
    const rawIssueKey = req?.context?.extension?.issue?.key;
    let issueKey;

    try {
      issueKey = normalizeIssueKey(rawIssueKey);
    } catch (error) {
      if (error instanceof InvalidIssueKeyError) {
        return {
          ok: false,
          report: null,
          error: {
            code: error.code,
            message: error.message,
          },
          meta: {
            mode: provider ? 'full' : 'jira-only',
            githubConfigured: Boolean(provider),
          },
        };
      }
      throw error;
    }

    // Wrap jira.getIssue per CONTRACT v1.1 §3.1 so the resolver detects issue-retrieval
    // failures without altering the core's §8 partial-report behavior.
    let getIssueError = null;
    const trackedJira = {
      ...jira,
      async getIssue(key) {
        try {
          return await jira.getIssue(key);
        } catch (error) {
          getIssueError = toSafeSourceError(error, `issue ${key}`);
          throw error;
        }
      },
    };

    try {
      const report = await runAuditFn(issueKey, { jira: trackedJira, provider });
      if (getIssueError) {
        return {
          ok: false,
          report: null,
          error: {
            code: 'JIRA_ISSUE_UNAVAILABLE',
            message: getIssueError.message,
          },
          meta: {
            mode: provider ? 'full' : 'jira-only',
            githubConfigured: Boolean(provider),
          },
        };
      }
      return {
        ok: true,
        report,
        error: null,
        meta: {
          mode: provider ? 'full' : 'jira-only',
          githubConfigured: Boolean(provider),
        },
      };
    } catch {
      return {
        ok: false,
        report: null,
        error: {
          code: 'AUDIT_FAILED',
          message: 'An unexpected error occurred while running the audit.',
        },
        meta: {
          mode: provider ? 'full' : 'jira-only',
          githubConfigured: Boolean(provider),
        },
      };
    }
  };
}
