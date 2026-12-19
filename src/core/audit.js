import { AUDIT_VERSION, DISCLAIMER, SOURCE_ERROR_KIND } from './constants.js';
import { extractCriteria } from './adf.js';
import {
  aggregateOverall,
  computeCounts,
  evaluateChecksForHead,
  evaluateClaimChecks,
  evaluateRequirements,
  parseGitHubPrUrlFallback,
  selectLatestCompletionComment,
  truncateCommentText,
} from './rules.js';

/**
 * Pure deterministic audit orchestrator implementing CONTRACT.md v1.1 section 3.
 *
 * Signature:
 *   runAudit(issueKey, { jira, provider = null, now = () => new Date().toISOString() }) -> Promise<AuditReport>
 *
 * Purity guarantees:
 * - No Forge imports.
 * - No direct network or filesystem I/O.
 * - No environment variable reads.
 * - Ordinary upstream/API errors are captured into `sourceErrors` rather than thrown.
 * - Invalid caller arguments throw TypeError (not disguised as source outages).
 */

function toSourceError(error, defaultSource, fallbackMessage) {
  if (error && typeof error.toSourceError === 'function') {
    const normalized = error.toSourceError();
    return {
      source: normalized.source === 'github' ? 'github' : 'jira',
      kind: SOURCE_ERROR_KIND.includes(normalized.kind) ? normalized.kind : 'upstream_error',
      message: typeof normalized.message === 'string' ? normalized.message : fallbackMessage,
      retryable: Boolean(normalized.retryable),
    };
  }
  if (error && typeof error === 'object') {
    const resolvedSource =
      error.source === 'jira' || error.source === 'github' ? error.source : defaultSource;
    const validKind = SOURCE_ERROR_KIND.includes(error.kind);
    return {
      source: resolvedSource,
      kind: validKind ? error.kind : 'upstream_error',
      message: typeof error.message === 'string' ? error.message : fallbackMessage,
      retryable: validKind ? Boolean(error.retryable) : false,
    };
  }
  return {
    source: defaultSource,
    kind: 'upstream_error',
    message: fallbackMessage,
    retryable: false,
  };
}

function buildRecommendations({
  overall,
  requirements,
  claimChecks,
  githubProviderConfigured,
  hasPrLink,
}) {
  const recommendations = [];

  if (overall === 'NO_CRITERIA') {
    recommendations.push(
      'Add an "Acceptance Criteria" heading (or "AC:") followed by a bullet, numbered, or task list in the Jira issue description.'
    );
  }
  if (!hasPrLink) {
    recommendations.push(
      'Link a GitHub pull request to this Jira issue as a remote link so delivery, CI, and changed-file evidence can be verified.'
    );
  }
  if (!githubProviderConfigured) {
    recommendations.push(
      'GitHub integration is not connected in this Jira-only run. Missing PR/CI evidence is reported as MISSING, not FAILED.'
    );
  }
  if (claimChecks.some((c) => c.warning === 'JIRA_DONE_PR_NOT_MERGED')) {
    recommendations.push(
      'Jira status is Done while a linked PR is not confirmed merged; confirm delivery status before closing.'
    );
  }
  if (requirements.some((r) => r.type === 'test_coverage' && r.status === 'NEEDS_REVIEW')) {
    recommendations.push(
      'Have a reviewer inspect whether the changed tests actually cover the acceptance criterion.'
    );
  }
  if (requirements.some((r) => r.type === 'behavioural' && r.status === 'NEEDS_REVIEW')) {
    recommendations.push(
      'Have a reviewer manually verify behavioral correctness against the acceptance criterion.'
    );
  }

  return recommendations;
}

/**
 * Executes a deterministic AgentAudit report for a Jira issue key.
 *
 * @param {string} issueKey
 * @param {object} adapters
 * @param {object} adapters.jira - Jira adapter implementing getIssue, getRemoteLinks, getComments.
 * @param {object|null} [adapters.provider] - Optional GitHub evidence provider (null in Jira-only mode).
 * @param {Function} [adapters.now] - Optional ISO timestamp generator for deterministic tests.
 * @returns {Promise<object>} AuditReport conforming to CONTRACT.md v1.0 section 6.2.
 */
export async function runAudit(
  issueKey,
  { jira, provider = null, now = () => new Date().toISOString() } = {}
) {
  if (typeof issueKey !== 'string' || issueKey.trim().length === 0) {
    throw new TypeError('runAudit requires a non-empty Jira issueKey string.');
  }
  if (
    !jira ||
    typeof jira.getIssue !== 'function' ||
    typeof jira.getRemoteLinks !== 'function' ||
    typeof jira.getComments !== 'function'
  ) {
    throw new TypeError('runAudit requires a valid Jira adapter.');
  }

  const normalizedIssueKey = issueKey.trim().toUpperCase();
  const generatedAt = now();
  const sourceErrors = [];
  const evidence = [];
  const githubProviderConfigured = Boolean(
    provider &&
      typeof provider.parsePrUrl === 'function' &&
      typeof provider.getPr === 'function' &&
      typeof provider.getFiles === 'function' &&
      typeof provider.getChecks === 'function'
  );

  // Step 1: Retrieve Jira issue first. On failure, return a structured partial report.
  let issue = null;
  try {
    issue = await jira.getIssue(normalizedIssueKey);
  } catch (error) {
    sourceErrors.push(
      toSourceError(error, 'jira', `Failed to retrieve Jira issue ${normalizedIssueKey}.`)
    );
    return {
      auditVersion: AUDIT_VERSION,
      issueKey: normalizedIssueKey,
      issueUrl: null,
      generatedAt,
      overall: 'NO_CRITERIA',
      counts: { verified: 0, missing: 0, contradicted: 0, needsReview: 0 },
      claimChecks: [],
      requirements: [],
      evidence: [],
      sourceErrors,
      recommendations: [
        'Verify that the Jira issue key exists and is accessible to the current user, then retry the audit.',
      ],
      disclaimer: DISCLAIMER,
    };
  }

  const resolvedIssueKey = typeof issue?.key === 'string' ? issue.key : normalizedIssueKey;
  const issueUrl = typeof issue?.url === 'string' ? issue.url : null;

  if (issue?.status) {
    evidence.push({
      id: 'ev-jira-status-1',
      kind: 'jira_status',
      source: 'jira',
      url: issueUrl,
      title: issue.status.name || 'Jira status',
      observedAt: generatedAt,
      details: {
        name: issue.status.name || null,
        category: issue.status.category || 'unknown',
      },
    });
  }

  // Step 2: Retrieve Jira remote links and comments independently so partial failures degrade safely.
  const [linksResult, commentsResult] = await Promise.allSettled([
    jira.getRemoteLinks(resolvedIssueKey),
    jira.getComments(resolvedIssueKey),
  ]);

  let remoteLinks = [];
  if (linksResult.status === 'fulfilled' && Array.isArray(linksResult.value)) {
    remoteLinks = linksResult.value;
  } else if (linksResult.status === 'rejected') {
    sourceErrors.push(
      toSourceError(
        linksResult.reason,
        'jira',
        `Failed to retrieve remote links for ${resolvedIssueKey}.`
      )
    );
  }

  let comments = [];
  if (commentsResult.status === 'fulfilled' && Array.isArray(commentsResult.value)) {
    comments = commentsResult.value;
  } else if (commentsResult.status === 'rejected') {
    sourceErrors.push(
      toSourceError(
        commentsResult.reason,
        'jira',
        `Failed to retrieve comments for ${resolvedIssueKey}.`
      )
    );
  }

  // Step 3: Parse supported GitHub PR URLs from Jira remote links.
  const linkedPrs = [];
  const jiraLinkEvidenceIds = [];

  remoteLinks.forEach((link, idx) => {
    if (!link || typeof link !== 'object' || typeof link.url !== 'string') {
      return;
    }

    let parsedPr = null;
    if (githubProviderConfigured) {
      try {
        parsedPr = provider.parsePrUrl(link.url);
      } catch (error) {
        const mapped = toSourceError(error, 'github', 'Unsupported remote link URL.');
        if (mapped.kind === 'unsupported_url') {
          return;
        }
        sourceErrors.push(mapped);
        return;
      }
    } else {
      parsedPr = parseGitHubPrUrlFallback(link.url);
    }

    if (!parsedPr) {
      return;
    }

    const evId = `ev-jira-link-${idx + 1}`;
    jiraLinkEvidenceIds.push(evId);
    evidence.push({
      id: evId,
      kind: 'jira_link',
      source: 'jira',
      url: parsedPr.url || link.url,
      title: link.title || null,
      observedAt: generatedAt,
      details: {
        remoteLinkId: link.id || null,
        relationship: link.relationship || null,
      },
    });
    linkedPrs.push(parsedPr);
  });

  // Step 4: Record latest completion-claim Jira comment (C6 informational evidence).
  const latestClaimComment = selectLatestCompletionComment(comments);
  let claimCommentEvidenceId = null;
  if (latestClaimComment) {
    claimCommentEvidenceId = 'ev-jira-comment-1';
    evidence.push({
      id: claimCommentEvidenceId,
      kind: 'jira_comment',
      source: 'jira',
      url: issueUrl,
      title: latestClaimComment.author || 'Jira comment',
      observedAt: latestClaimComment.createdAt || null,
      details: {
        commentId: latestClaimComment.id || null,
        text: truncateCommentText(latestClaimComment.body),
      },
    });
  }

  // Step 5: Retrieve GitHub PR, changed files, and current-head CI checks if provider is configured.
  const prRecords = [];
  if (githubProviderConfigured) {
    for (let i = 0; i < linkedPrs.length; i += 1) {
      const target = linkedPrs[i];
      let pr = null;
      try {
        pr = await provider.getPr(target.owner, target.repo, target.number);
      } catch (error) {
        sourceErrors.push(
          toSourceError(
            error,
            'github',
            `Failed to retrieve GitHub PR #${target.number} for ${target.owner}/${target.repo}.`
          )
        );
        continue;
      }

      const [filesResult, checksResult] = await Promise.allSettled([
        provider.getFiles(target.owner, target.repo, target.number),
        pr?.headSha
          ? provider.getChecks(target.owner, target.repo, pr.headSha)
          : Promise.resolve({ headSha: null, conclusion: 'none', status: 'completed', checks: [] }),
      ]);

      let changedPaths = [];
      if (filesResult.status === 'fulfilled' && Array.isArray(filesResult.value)) {
        changedPaths = filesResult.value
          .map((file) => (file && typeof file.path === 'string' ? file.path : null))
          .filter(Boolean);
      } else if (filesResult.status === 'rejected') {
        sourceErrors.push(
          toSourceError(
            filesResult.reason,
            'github',
            `Failed to retrieve changed files for PR #${target.number}.`
          )
        );
      }

      const prEvidenceId = `ev-pr-${i + 1}`;
      evidence.push({
        id: prEvidenceId,
        kind: 'pull_request',
        source: 'github',
        url: pr.url || target.url,
        title: pr.title || null,
        observedAt: generatedAt,
        details: {
          state: pr.state || 'unknown',
          merged: Boolean(pr.merged),
          headSha: pr.headSha || null,
          changedPaths,
        },
      });

      let ciEvaluation = { outcome: 'inaccessible', meaningfulChecks: [] };
      const ciEvidenceIds = [];

      if (checksResult.status === 'fulfilled') {
        ciEvaluation = evaluateChecksForHead(checksResult.value, pr.headSha || null);
        if (ciEvaluation.meaningfulChecks.length > 0) {
          ciEvaluation.meaningfulChecks.forEach((check, checkIndex) => {
            const ciId = `ev-ci-${i + 1}-${checkIndex + 1}`;
            ciEvidenceIds.push(ciId);
            evidence.push({
              id: ciId,
              kind: 'ci_run',
              source: 'github',
              url: check.url || null,
              title: check.name || 'CI check',
              observedAt: generatedAt,
              details: {
                headSha: check.headSha || pr.headSha || null,
                status: check.status || 'unknown',
                conclusion: check.conclusion || 'unknown',
              },
            });
          });
        } else if (pr.headSha && ciEvaluation.outcome !== 'none') {
          const ciId = `ev-ci-${i + 1}-summary`;
          ciEvidenceIds.push(ciId);
          evidence.push({
            id: ciId,
            kind: 'ci_run',
            source: 'github',
            url: pr.url || target.url,
            title: 'Current head checks',
            observedAt: generatedAt,
            details: {
              headSha: pr.headSha,
              status: checksResult.value?.status || 'unknown',
              conclusion: ciEvaluation.outcome,
            },
          });
        }
      } else if (checksResult.status === 'rejected') {
        sourceErrors.push(
          toSourceError(
            checksResult.reason,
            'github',
            `Failed to retrieve CI checks for PR #${target.number}.`
          )
        );
      }

      prRecords.push({
        pr,
        prEvidenceId,
        changedPaths,
        ciEvaluation,
        ciEvidenceIds,
      });
    }
  } else if (linkedPrs.length > 0) {
    // CONTRACT.md v1.1 §8: in Jira-only mode with a GitHub PR remote link, record
    // the unconfigured provider explicitly as a non-retryable unreachable source error.
    sourceErrors.push({
      source: 'github',
      kind: 'unreachable',
      message: 'GitHub provider is not configured.',
      retryable: false,
    });
  }

  // Step 6: Extract criteria, evaluate C1-C6 and requirements, aggregate overall status.
  const criteriaTexts = extractCriteria(issue?.description);

  const { claimChecks, signals } = evaluateClaimChecks({
    issueKey: resolvedIssueKey,
    issue,
    linkedPrUrls: linkedPrs.map((pr) => pr.url),
    jiraLinkEvidenceIds,
    prRecords,
    latestClaimComment,
    claimCommentEvidenceId,
    githubProviderConfigured,
  });

  const requirements = evaluateRequirements(criteriaTexts, signals);
  const counts = computeCounts(requirements);
  const overall = aggregateOverall(requirements, claimChecks);

  const recommendations = buildRecommendations({
    overall,
    requirements,
    claimChecks,
    githubProviderConfigured,
    hasPrLink: linkedPrs.length > 0,
  });

  return {
    auditVersion: AUDIT_VERSION,
    issueKey: resolvedIssueKey,
    issueUrl,
    generatedAt,
    overall,
    counts,
    claimChecks,
    requirements,
    evidence,
    sourceErrors,
    recommendations,
    disclaimer: DISCLAIMER,
  };
}
