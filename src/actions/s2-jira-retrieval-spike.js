import { createGetJiraIssueDataHandler } from '../resolvers/jira-issue-data.js';

/**
 * Temporary S2 live Jira retrieval spike handler for the `agentaudit-s2-jira-test` Rovo action.
 *
 * Purpose:
 * - Exercise the existing Person A S2 retrieval path (`createGetJiraIssueDataHandler` ->
 *   `createJiraAdapter` -> `api.asUser().requestJira(...)`) against real Jira Cloud data
 *   without modifying Person B-owned frontend files.
 * - Accept an explicit `issueKey` input only (never infer from implicit Rovo/Jira context).
 * - Return an honest, compact diagnostic result and emit one sanitized runtime log entry
 *   without user-generated content, tokens, headers, credentials, or account IDs.
 *
 * Scope guardrails:
 * - Strictly read-only (no Jira writes, no `asApp()`).
 * - Does NOT perform an audit or calculate any verdict/risk analysis.
 */

function detectDescriptionFormat(description) {
  if (description === null || description === undefined) {
    return 'none';
  }
  if (typeof description === 'object' && description.type === 'doc') {
    return 'adf';
  }
  return 'unknown';
}

function toCompactResponse(requestedIssueKey, result) {
  const issue = result.issue;
  const hasDescription = Boolean(issue && issue.description !== null && issue.description !== undefined);
  const descriptionFormat = detectDescriptionFormat(issue?.description);

  return {
    spike: 'S2-jira-issue-retrieval-live',
    temporary: true,
    notice:
      'Temporary S2 diagnostic retrieval spike only. No audit verdict or risk analysis was performed.',
    requestedIssueKey,
    returnedIssueKey: issue?.key ?? null,
    ok: result.ok,
    partial: result.partial,
    error: result.error,
    issue: issue
      ? {
          key: issue.key,
          url: issue.url,
          summary: issue.summary,
          status: issue.status,
          hasDescription,
          descriptionFormat,
        }
      : null,
    remoteLinks: {
      count: result.remoteLinks.length,
      items: result.remoteLinks.map((link) => ({
        id: link.id,
        title: link.title,
        url: link.url,
        relationship: link.relationship,
      })),
    },
    comments: {
      count: result.comments.length,
      items: result.comments.map((comment) => ({
        id: comment.id,
        createdAt: comment.createdAt,
        author: comment.author,
        hasBody: typeof comment.body === 'string' && comment.body.trim().length > 0,
      })),
    },
    sourceErrors: result.sourceErrors.map((err) => ({
      source: err.source,
      kind: err.kind,
      retryable: err.retryable,
      message: err.message,
    })),
    timestamp: new Date().toISOString(),
  };
}

/**
 * Factory for the temporary S2 Rovo action handler.
 *
 * Reuses `createGetJiraIssueDataHandler()` directly so no Jira REST or mapping logic is
 * duplicated. Forge binds the authenticated user context at runtime for `api.asUser()`.
 *
 * @param {object} [options]
 * @param {Function} [options.getJiraIssueData] - Injectable resolver handler for testing.
 */
export function createS2JiraRetrievalSpikeHandler({
  getJiraIssueData = createGetJiraIssueDataHandler(),
} = {}) {
  return async function s2JiraRetrievalSpike(payload) {
    // Only accept the explicit `issueKey` action input; never infer from payload.context.
    const requestedIssueKey =
      payload && typeof payload.issueKey === 'string' ? payload.issueKey : null;

    // Shape the request as expected by `createGetJiraIssueDataHandler`.
    // Runtime user identity for `api.asUser()` is supplied by Forge's invocation context.
    const result = await getJiraIssueData({
      context: {
        extension: {
          issue: {
            key: requestedIssueKey,
          },
        },
      },
    });

    const response = toCompactResponse(requestedIssueKey, result);

    // Emit one compact sanitized log entry containing booleans, counts, status category,
    // and source error kinds only (no descriptions, comment bodies, summaries, link titles/URLs,
    // author names, tokens, headers, credentials, or account IDs).
    console.log(
      '[agentaudit-s2-jira-spike]',
      JSON.stringify({
        ok: response.ok,
        partial: response.partial,
        requestedIssueKeyValid: !response.error,
        returnedIssuePresent: Boolean(response.issue),
        returnedIssueKey: response.returnedIssueKey,
        hasSummary: typeof response.issue?.summary === 'string' && response.issue.summary.length > 0,
        statusCategory: response.issue?.status?.category ?? null,
        hasDescription: Boolean(response.issue?.hasDescription),
        descriptionFormat: response.issue?.descriptionFormat ?? 'none',
        remoteLinkCount: response.remoteLinks.count,
        commentCount: response.comments.count,
        validationErrorCode: response.error?.code ?? null,
        sourceErrors: response.sourceErrors.map((err) => ({
          source: err.source,
          kind: err.kind,
          retryable: err.retryable,
        })),
      })
    );

    return response;
  };
}

export const handler = createS2JiraRetrievalSpikeHandler();
