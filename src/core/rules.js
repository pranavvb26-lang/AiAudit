import { MAX_COMMENT_EVIDENCE_LENGTH } from './constants.js';

/**
 * Pure deterministic classification, C1-C6 claim checks, requirement evaluation,
 * and report aggregation rules implementing CONTRACT.md v1.0 sections 7, 9, and 10.
 */

const GITHUB_PR_URL_PATTERN =
  /^https:\/\/github\.com\/([^/\s?#]+)\/([^/\s?#]+)\/pull\/([1-9][0-9]*)(?:[/?#].*)?$/i;

const CI_PASS_KEYWORDS = /\b(ci|build|pipeline|tests?\s+pass|passing|green)\b/i;
const TEST_COVERAGE_KEYWORDS = /\b(test|tests|spec|specs|coverage|unit|e2e)\b/i;
const DELIVERY_KEYWORDS = /\b(merge|merged|deploy|deployed|release|released|ship|shipped)\b/i;

const TEST_FILE_PATTERN = /(^|\/)(__tests__|[^/]*(test|spec)[^/]*)(\/|$)/i;

const COMPLETION_CLAIM_PATTERN =
  /\b(merged|shipped|deployed|released|tests?\s+(were\s+|are\s+)?(added|passing|green))\b/i;
const DELIVERY_CLAIM_PATTERN = /\b(merged|shipped|deployed|released)\b/i;

/**
 * Lightweight GitHub PR URL recognizer used when no external provider is injected
 * (e.g., Jira-only mode). Does not make network calls or infer PR state.
 */
export function parseGitHubPrUrlFallback(url) {
  if (typeof url !== 'string') {
    return null;
  }
  const match = GITHUB_PR_URL_PATTERN.exec(url.trim());
  if (!match) {
    return null;
  }
  const owner = match[1];
  const repo = match[2];
  const number = Number(match[3]);
  return {
    owner,
    repo,
    number,
    url: `https://github.com/${owner}/${repo}/pull/${number}`,
  };
}

/**
 * Classifies an acceptance criterion using CONTRACT.md section 9 precedence:
 *   1. ci_pass  2. test_coverage  3. delivery  4. behavioural
 */
export function classifyCriterion(text) {
  if (typeof text !== 'string') {
    return 'behavioural';
  }
  if (CI_PASS_KEYWORDS.test(text)) {
    return 'ci_pass';
  }
  if (TEST_COVERAGE_KEYWORDS.test(text)) {
    return 'test_coverage';
  }
  if (DELIVERY_KEYWORDS.test(text)) {
    return 'delivery';
  }
  return 'behavioural';
}

/**
 * Checks whether a string mentions the Jira issue key as a whole token (case-insensitive).
 */
export function textReferencesIssueKey(text, issueKey) {
  if (typeof text !== 'string' || typeof issueKey !== 'string' || issueKey.length === 0) {
    return false;
  }
  const escaped = issueKey.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![A-Za-z0-9])${escaped}(?![A-Za-z0-9])`, 'i').test(text);
}

/**
 * Returns true if a changed file path matches test/spec conventions (CONTRACT.md C5).
 */
export function isTestFilePath(filePath) {
  if (typeof filePath !== 'string') {
    return false;
  }
  return TEST_FILE_PATTERN.test(filePath);
}

/**
 * Deterministically selects the latest Jira comment containing completion language.
 * Sorts by `createdAt` ascending (missing timestamps oldest); breaks ties using
 * lexicographically greater comment `id` (CONTRACT.md section 7 C6).
 */
export function selectLatestCompletionComment(comments) {
  if (!Array.isArray(comments) || comments.length === 0) {
    return null;
  }

  const relevant = comments.filter(
    (comment) =>
      comment &&
      typeof comment === 'object' &&
      typeof comment.body === 'string' &&
      COMPLETION_CLAIM_PATTERN.test(comment.body)
  );

  if (relevant.length === 0) {
    return null;
  }

  relevant.sort((a, b) => {
    const timeA = a.createdAt ? Date.parse(a.createdAt) : Number.NaN;
    const timeB = b.createdAt ? Date.parse(b.createdAt) : Number.NaN;
    const validA = Number.isFinite(timeA);
    const validB = Number.isFinite(timeB);

    if (validA && validB && timeA !== timeB) {
      return timeB - timeA;
    }
    if (validA !== validB) {
      return validA ? -1 : 1;
    }

    const idA = a.id !== null && a.id !== undefined ? String(a.id) : '';
    const idB = b.id !== null && b.id !== undefined ? String(b.id) : '';
    if (idA === idB) {
      return 0;
    }
    return idB > idA ? 1 : -1;
  });

  return relevant[0];
}

export function truncateCommentText(text) {
  if (typeof text !== 'string') {
    return '';
  }
  if (text.length <= MAX_COMMENT_EVIDENCE_LENGTH) {
    return text;
  }
  return `${text.slice(0, MAX_COMMENT_EVIDENCE_LENGTH - 3)}...`;
}

/**
 * Evaluates normalized check outcomes strictly for the PR's current headSha.
 * Failed includes: failure, timed_out, cancelled.
 * Skipped and neutral do not count as meaningful success/failure evidence.
 *
 * @returns {{ outcome: 'success'|'failed'|'pending'|'none'|'inaccessible', meaningfulChecks: object[] }}
 */
export function evaluateChecksForHead(checksResult, headSha) {
  if (!checksResult || typeof checksResult !== 'object') {
    return { outcome: 'inaccessible', meaningfulChecks: [] };
  }

  if (checksResult.conclusion === 'inaccessible') {
    return { outcome: 'inaccessible', meaningfulChecks: [] };
  }

  const allChecks = Array.isArray(checksResult.checks) ? checksResult.checks : [];

  // Guard strictly against stale checks from previous SHAs.
  const currentHeadChecks = headSha
    ? allChecks.filter((check) => check && check.headSha === headSha)
    : [];

  if (allChecks.length === 0) {
    // Respect normalized adapter conclusion when no individual check rows were supplied.
    if (
      checksResult.headSha === headSha &&
      ['success', 'failed', 'pending', 'none', 'inaccessible'].includes(checksResult.conclusion)
    ) {
      return { outcome: checksResult.conclusion, meaningfulChecks: [] };
    }
    return { outcome: 'none', meaningfulChecks: [] };
  }

  const meaningful = currentHeadChecks.filter((check) => {
    const conclusion = typeof check.conclusion === 'string' ? check.conclusion.toLowerCase() : '';
    return conclusion !== 'skipped' && conclusion !== 'neutral';
  });

  if (meaningful.length === 0) {
    return { outcome: 'none', meaningfulChecks: [] };
  }

  const hasFailure = meaningful.some((check) => {
    const c = typeof check.conclusion === 'string' ? check.conclusion.toLowerCase() : '';
    return c === 'failure' || c === 'failed' || c === 'timed_out' || c === 'cancelled';
  });
  if (hasFailure) {
    return { outcome: 'failed', meaningfulChecks: meaningful };
  }

  const hasPending = meaningful.some((check) => {
    const status = typeof check.status === 'string' ? check.status.toLowerCase() : '';
    const conclusion = typeof check.conclusion === 'string' ? check.conclusion.toLowerCase() : '';
    return status !== 'completed' || conclusion === '' || conclusion === 'pending';
  });
  if (hasPending) {
    return { outcome: 'pending', meaningfulChecks: meaningful };
  }

  const allSuccess = meaningful.every((check) => {
    const c = typeof check.conclusion === 'string' ? check.conclusion.toLowerCase() : '';
    return c === 'success';
  });

  return {
    outcome: allSuccess ? 'success' : 'none',
    meaningfulChecks: meaningful,
  };
}

/**
 * Evaluates all six deterministic claim checks (C1-C6).
 */
export function evaluateClaimChecks({
  issueKey,
  issue,
  linkedPrUrls,
  jiraLinkEvidenceIds,
  prRecords,
  latestClaimComment,
  claimCommentEvidenceId,
  githubProviderConfigured,
}) {
  const hasPrLink = linkedPrUrls.length > 0;
  const issueIsDone = issue?.status?.category === 'done';
  const hasDeliveryClaim =
    Boolean(latestClaimComment) && DELIVERY_CLAIM_PATTERN.test(latestClaimComment.body);

  // Primary PR record selection: prefer merged PR, else first fetched PR.
  const mergedPr = prRecords.find((record) => record.pr?.merged === true || record.pr?.state === 'merged');
  const referencedPr = prRecords.find(
    (record) =>
      record.pr &&
      (textReferencesIssueKey(record.pr.title, issueKey) ||
        textReferencesIssueKey(record.pr.branch, issueKey) ||
        textReferencesIssueKey(record.pr.body, issueKey))
  );
  const primaryPrRecord = mergedPr || referencedPr || prRecords[0] || null;
  const allPrEvidenceIds = prRecords.map((record) => record.prEvidenceId).filter(Boolean);

  // C1: pr_linked (CONTRACT.md v1.1 §8: in Jira-only mode, C1 is MISSING.)
  let c1;
  if (!githubProviderConfigured) {
    c1 = {
      id: 'C1',
      name: 'pr_linked',
      status: 'MISSING',
      evidenceIds: hasPrLink ? jiraLinkEvidenceIds.slice() : [],
      explanation: hasPrLink
        ? 'GitHub provider is not configured; linked pull-request evidence could not be verified.'
        : 'No supported GitHub pull request remote link was found on the Jira issue.',
      warning: null,
    };
  } else if (hasPrLink) {
    c1 = {
      id: 'C1',
      name: 'pr_linked',
      status: 'VERIFIED',
      evidenceIds: jiraLinkEvidenceIds.slice(),
      explanation:
        linkedPrUrls.length === 1
          ? 'One supported GitHub pull request is linked to the Jira issue.'
          : `${linkedPrUrls.length} supported GitHub pull requests are linked to the Jira issue.`,
      warning: null,
    };
  } else {
    c1 = {
      id: 'C1',
      name: 'pr_linked',
      status: 'MISSING',
      evidenceIds: [],
      explanation: 'No supported GitHub pull request remote link was found on the Jira issue.',
      warning: null,
    };
  }

  // C2: issue_reference
  let c2;
  if (referencedPr) {
    c2 = {
      id: 'C2',
      name: 'issue_reference',
      status: 'VERIFIED',
      evidenceIds: [referencedPr.prEvidenceId].filter(Boolean),
      explanation: `A linked PR references Jira issue key ${issueKey}.`,
      warning: null,
    };
  } else if (!hasPrLink) {
    c2 = {
      id: 'C2',
      name: 'issue_reference',
      status: 'NEEDS_REVIEW',
      evidenceIds: [],
      explanation: `No linked PR is available to verify a reference to ${issueKey}.`,
      warning: null,
    };
  } else if (!githubProviderConfigured) {
    c2 = {
      id: 'C2',
      name: 'issue_reference',
      status: 'NEEDS_REVIEW',
      evidenceIds: jiraLinkEvidenceIds.slice(),
      explanation: `GitHub provider is not configured; PR title, branch, and body could not be inspected for ${issueKey}.`,
      warning: null,
    };
  } else {
    c2 = {
      id: 'C2',
      name: 'issue_reference',
      status: 'NEEDS_REVIEW',
      evidenceIds: allPrEvidenceIds,
      explanation: `No linked PR title, branch, or body explicitly referenced ${issueKey}.`,
      warning: null,
    };
  }

  // C3: pr_merged
  let c3;
  if (mergedPr) {
    c3 = {
      id: 'C3',
      name: 'pr_merged',
      status: 'VERIFIED',
      evidenceIds: [mergedPr.prEvidenceId].filter(Boolean),
      explanation: 'A linked pull request is merged.',
      warning: null,
    };
  } else if (primaryPrRecord?.pr) {
    c3 = {
      id: 'C3',
      name: 'pr_merged',
      status: 'MISSING',
      evidenceIds: [primaryPrRecord.prEvidenceId].filter(Boolean),
      explanation: `Linked pull request is not merged (state: ${primaryPrRecord.pr.state || 'unknown'}).`,
      warning: issueIsDone ? 'JIRA_DONE_PR_NOT_MERGED' : null,
    };
  } else {
    c3 = {
      id: 'C3',
      name: 'pr_merged',
      status: 'MISSING',
      evidenceIds: jiraLinkEvidenceIds.slice(),
      explanation: !githubProviderConfigured
        ? 'GitHub provider is not configured; PR merge state could not be verified.'
        : 'No accessible GitHub pull request metadata was available to verify merge state.',
      warning: issueIsDone && hasPrLink ? 'JIRA_DONE_PR_NOT_MERGED' : null,
    };
  }

  // C4: ci_current_head
  let c4;
  let ciOutcome = 'inaccessible';
  let ciEvidenceIds = [];

  if (primaryPrRecord?.ciEvaluation) {
    ciOutcome = primaryPrRecord.ciEvaluation.outcome;
    ciEvidenceIds = primaryPrRecord.ciEvidenceIds.slice();
  }

  if (ciOutcome === 'success') {
    c4 = {
      id: 'C4',
      name: 'ci_current_head',
      status: 'VERIFIED',
      evidenceIds: ciEvidenceIds,
      explanation: `Checks succeeded on the current PR head SHA ${primaryPrRecord.pr.headSha}.`,
      warning: null,
    };
  } else if (ciOutcome === 'failed') {
    c4 = {
      id: 'C4',
      name: 'ci_current_head',
      status: 'CONTRADICTED',
      evidenceIds: ciEvidenceIds,
      explanation: `One or more checks failed on the current PR head SHA ${primaryPrRecord.pr.headSha}.`,
      warning: null,
    };
  } else {
    let reason;
    if (!hasPrLink) {
      reason = 'No linked PR is available to evaluate current-head CI checks.';
    } else if (!githubProviderConfigured) {
      reason = 'GitHub provider is not configured; current-head CI checks were not retrieved.';
    } else if (ciOutcome === 'pending') {
      reason = 'Checks on the current PR head SHA are still pending.';
    } else if (ciOutcome === 'none') {
      reason = 'No meaningful checks were reported for the current PR head SHA.';
    } else {
      reason = 'Current-head CI checks are inaccessible or unavailable.';
    }
    c4 = {
      id: 'C4',
      name: 'ci_current_head',
      status: 'MISSING',
      evidenceIds: ciEvidenceIds,
      explanation: reason,
      warning: null,
    };
  }

  // C5: test_file_changed
  const changedTestPaths = prRecords.flatMap((record) =>
    (record.changedPaths || []).filter((p) => isTestFilePath(p))
  );
  const c5 =
    changedTestPaths.length > 0
      ? {
          id: 'C5',
          name: 'test_file_changed',
          status: 'VERIFIED',
          evidenceIds: allPrEvidenceIds,
          explanation: `Changed test/spec file path(s) detected (${changedTestPaths.slice(0, 3).join(', ')}); supporting evidence only.`,
          warning: null,
        }
      : {
          id: 'C5',
          name: 'test_file_changed',
          status: 'MISSING',
          evidenceIds: allPrEvidenceIds,
          explanation: !githubProviderConfigured
            ? 'GitHub provider is not configured; changed file paths were not retrieved.'
            : 'No changed test/spec file paths were detected in linked PR evidence.',
          warning: null,
        };

  // C6: completion_claim (informational only; never proves completion)
  const c6 = latestClaimComment
    ? {
        id: 'C6',
        name: 'completion_claim',
        status: 'NEEDS_REVIEW',
        evidenceIds: claimCommentEvidenceId ? [claimCommentEvidenceId] : [],
        explanation:
          'A Jira comment contains completion language; recorded as an informational claim only (never proves completion).',
        warning: null,
      }
    : {
        id: 'C6',
        name: 'completion_claim',
        status: 'MISSING',
        evidenceIds: [],
        explanation: 'No relevant completion claim was found in Jira comments.',
        warning: null,
      };

  return {
    claimChecks: [c1, c2, c3, c4, c5, c6],
    signals: {
      ciOutcome,
      ciEvidenceIds,
      hasChangedTestFile: changedTestPaths.length > 0,
      hasMergedPrWithRef: Boolean(
        mergedPr &&
          (textReferencesIssueKey(mergedPr.pr.title, issueKey) ||
            textReferencesIssueKey(mergedPr.pr.branch, issueKey) ||
            textReferencesIssueKey(mergedPr.pr.body, issueKey))
      ),
      hasAccessibleUnmergedPr: prRecords.some(
        (record) => record.pr && !(record.pr.merged === true || record.pr.state === 'merged')
      ),
      hasAccessibleMergedPr: Boolean(mergedPr),
      hasDeliveryClaim,
      claimCommentEvidenceId,
      primaryPrRecord,
      allPrEvidenceIds,
      githubProviderConfigured,
      jiraLinkEvidenceIds,
    },
  };
}

/**
 * Evaluates extracted acceptance criteria into Requirement records (CONTRACT.md section 9).
 */
export function evaluateRequirements(criteriaTexts, signals) {
  return criteriaTexts.map((text, index) => {
    const id = `req-${index + 1}`;
    const type = classifyCriterion(text);

    if (type === 'ci_pass') {
      if (signals.ciOutcome === 'success') {
        return {
          id,
          text,
          type,
          status: 'VERIFIED',
          method: 'deterministic',
          evidenceIds: signals.ciEvidenceIds.slice(),
          explanation: `CI succeeded on the current PR head SHA ${signals.primaryPrRecord?.pr?.headSha || ''}.`.trim(),
        };
      }
      if (signals.ciOutcome === 'failed') {
        return {
          id,
          text,
          type,
          status: 'CONTRADICTED',
          method: 'deterministic',
          evidenceIds: signals.ciEvidenceIds.slice(),
          explanation: `CI failed on the current PR head SHA ${signals.primaryPrRecord?.pr?.headSha || ''}.`.trim(),
        };
      }
      return {
        id,
        text,
        type,
        status: 'MISSING',
        method: 'deterministic',
        evidenceIds: signals.ciEvidenceIds.slice(),
        explanation: !signals.githubProviderConfigured
          ? 'GitHub CI evidence is missing because GitHub integration is not configured.'
          : 'Current-head CI checks are pending, absent, or inaccessible.',
      };
    }

    if (type === 'test_coverage') {
      if (signals.ciOutcome === 'failed') {
        return {
          id,
          text,
          type,
          status: 'CONTRADICTED',
          method: 'deterministic',
          evidenceIds: uniqueIds([...signals.allPrEvidenceIds, ...signals.ciEvidenceIds]),
          explanation: 'Current-head CI failed; test coverage requirement is contradicted.',
        };
      }
      if (signals.ciOutcome === 'success' && signals.hasChangedTestFile) {
        return {
          id,
          text,
          type,
          status: 'NEEDS_REVIEW',
          method: 'deterministic',
          evidenceIds: uniqueIds([...signals.allPrEvidenceIds, ...signals.ciEvidenceIds]),
          explanation:
            'CI passed on the current PR head and a test file changed; actual test coverage requires human review.',
        };
      }
      return {
        id,
        text,
        type,
        status: 'MISSING',
        method: 'deterministic',
        evidenceIds: uniqueIds([...signals.allPrEvidenceIds, ...signals.ciEvidenceIds]),
        explanation: !signals.githubProviderConfigured
          ? 'GitHub PR and CI evidence are missing because GitHub integration is not configured.'
          : 'Required CI success and/or changed test-file evidence is missing; coverage cannot be evaluated.',
      };
    }

    if (type === 'delivery') {
      if (signals.hasMergedPrWithRef) {
        return {
          id,
          text,
          type,
          status: 'VERIFIED',
          method: 'deterministic',
          evidenceIds: signals.allPrEvidenceIds.slice(),
          explanation: 'A linked pull request referencing this Jira issue is merged.',
        };
      }
      if (
        !signals.hasAccessibleMergedPr &&
        signals.hasAccessibleUnmergedPr &&
        signals.hasDeliveryClaim
      ) {
        return {
          id,
          text,
          type,
          status: 'CONTRADICTED',
          method: 'deterministic',
          evidenceIds: uniqueIds([
            ...signals.allPrEvidenceIds,
            ...(signals.claimCommentEvidenceId ? [signals.claimCommentEvidenceId] : []),
          ]),
          explanation:
            'A Jira comment claims delivery/merge, but the linked pull request is not merged.',
        };
      }
      return {
        id,
        text,
        type,
        status: 'MISSING',
        method: 'deterministic',
        evidenceIds: uniqueIds([
          ...signals.allPrEvidenceIds,
          ...signals.jiraLinkEvidenceIds,
        ]),
        explanation: !signals.githubProviderConfigured
          ? 'GitHub PR merge status is missing because GitHub integration is not configured.'
          : signals.hasAccessibleUnmergedPr
            ? 'The linked pull request is not merged; no contradictory delivery claim was found.'
            : 'No accessible merged pull request evidence was found.',
      };
    }

    // Default: behavioural — never auto-verified.
    return {
      id,
      text,
      type: 'behavioural',
      status: 'NEEDS_REVIEW',
      method: 'deterministic',
      evidenceIds: uniqueIds([
        ...signals.allPrEvidenceIds,
        ...signals.ciEvidenceIds,
        ...signals.jiraLinkEvidenceIds,
      ]),
      explanation: !signals.githubProviderConfigured
        ? 'Behavioral correctness requires human review. GitHub PR/CI context is not yet connected.'
        : 'Behavioral correctness cannot be auto-verified and requires human review.',
    };
  });
}

function uniqueIds(ids) {
  return [...new Set(ids.filter((id) => typeof id === 'string' && id.length > 0))];
}

/**
 * Computes requirement counts only (never claim checks) per CONTRACT.md section 10.
 */
export function computeCounts(requirements) {
  const counts = {
    verified: 0,
    missing: 0,
    contradicted: 0,
    needsReview: 0,
  };
  for (const req of requirements) {
    if (req.status === 'VERIFIED') counts.verified += 1;
    else if (req.status === 'MISSING') counts.missing += 1;
    else if (req.status === 'CONTRADICTED') counts.contradicted += 1;
    else if (req.status === 'NEEDS_REVIEW') counts.needsReview += 1;
  }
  return counts;
}

/**
 * Aggregates overall report verdict per CONTRACT.md section 10 precedence:
 *   1. NO_CRITERIA
 *   2. FAILED (any requirement or claim check CONTRADICTED)
 *   3. INCOMPLETE (any requirement MISSING or NEEDS_REVIEW)
 *   4. VERIFIED (every requirement VERIFIED)
 *   5. INCOMPLETE (fallback)
 */
export function aggregateOverall(requirements, claimChecks) {
  if (!Array.isArray(requirements) || requirements.length === 0) {
    return 'NO_CRITERIA';
  }
  const hasContradiction =
    requirements.some((req) => req.status === 'CONTRADICTED') ||
    claimChecks.some((check) => check.status === 'CONTRADICTED');
  if (hasContradiction) {
    return 'FAILED';
  }
  const hasIncomplete = requirements.some(
    (req) => req.status === 'MISSING' || req.status === 'NEEDS_REVIEW'
  );
  if (hasIncomplete) {
    return 'INCOMPLETE';
  }
  if (requirements.every((req) => req.status === 'VERIFIED')) {
    return 'VERIFIED';
  }
  return 'INCOMPLETE';
}
