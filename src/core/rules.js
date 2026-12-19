/**
 * Pure deterministic claim-check (C1–C6) and requirement evaluation engine
 * for AgentAudit (CONTRACT.md Version 1.0, §§7 and 9).
 *
 * Receives normalized `facts` and extracted `criteria` strings and returns:
 *   { requirements, claimChecks, evidence }
 *
 * Zero Forge imports, zero network calls, zero FS I/O, zero env reads.
 */

import { classifyCriterion } from './classify.js';
import { isIsoUtc } from './schema.js';

// Proposed readings implemented explicitly per Run B specification (named constants):
export const PROPOSED_READING_P1_ANY_COMMENT_DELIVERY_CLAIM = true;
export const PROPOSED_READING_P2_TEST_COVERAGE_NO_FILE_EXPLANATION =
  'CI passed but no test or spec file changed.';
export const PROPOSED_READING_P3_DELIVERY_UNREFERENCED_EXPLANATION =
  'The PR is merged but does not reference the issue key.';
export const PROPOSED_READING_P4_JIRA_DONE_PR_NOT_MERGED_WARNING =
  'JIRA_DONE_PR_NOT_MERGED';
export const PROPOSED_READING_P5_NEGATION_LOOKBACK_CHARS = 25;
export const PROPOSED_READING_P5_NEGATION_PATTERN =
  /(?:\bnot\s+yet\b|\bnot\b|\bnever\b|\bno\b|n't\b)/i;

const DELIVERY_CLAIM_PATTERN = /\b(merged|shipped|deployed|released)\b/i;
const TEST_CLAIM_PATTERN = /\btests?\b[^.\n]{0,20}\b(added|passing)\b/i;

const FAILED_CHECK_CONCLUSIONS = new Set([
  'failure',
  'failed',
  'timed_out',
  'cancelled',
]);

const COMMENT_TRUNCATION_LIMIT = 500;

/**
 * Escapes special regular-expression characters in a literal string.
 *
 * @param {string} value - Literal string to escape.
 * @returns {string} Regex-safe string.
 */
function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Truncates comment body text to a safe maximum length without throwing.
 *
 * @param {unknown} text - Comment text.
 * @param {number} maxLength - Maximum character count.
 * @returns {string} Truncated comment text.
 */
function truncateText(text, maxLength = COMMENT_TRUNCATION_LIMIT) {
  if (typeof text !== 'string') {
    return '';
  }
  if (text.length <= maxLength) {
    return text;
  }
  return text.slice(0, maxLength);
}

/**
 * Checks whether `text` contains at least one match of `pattern` that is NOT
 * negated in the preceding 25 characters (Proposed Reading P5).
 *
 * @param {unknown} text - Comment body text.
 * @param {RegExp} pattern - Non-global pattern to match.
 * @returns {boolean} True when an unnegated match exists.
 */
function hasUnnegatedMatch(text, pattern) {
  if (typeof text !== 'string' || text.length === 0) {
    return false;
  }

  const globalFlags = pattern.flags.includes('g')
    ? pattern.flags
    : `${pattern.flags}g`;
  const globalRegex = new RegExp(pattern.source, globalFlags);

  let match;
  while ((match = globalRegex.exec(text)) !== null) {
    const start = Math.max(
      0,
      match.index - PROPOSED_READING_P5_NEGATION_LOOKBACK_CHARS
    );
    const lookback = text.slice(start, match.index);
    if (!PROPOSED_READING_P5_NEGATION_PATTERN.test(lookback)) {
      return true;
    }
  }

  return false;
}

/**
 * Compares two Jira comments deterministically by parsed `createdAt`
 * ascending, then string `id` ascending.
 *
 * @param {object} a - First comment.
 * @param {object} b - Second comment.
 * @returns {number} Sort comparator value.
 */
function compareCommentsAsc(a, b) {
  const timeA = Date.parse(a?.createdAt ?? '');
  const timeB = Date.parse(b?.createdAt ?? '');
  const safeTimeA = Number.isFinite(timeA) ? timeA : 0;
  const safeTimeB = Number.isFinite(timeB) ? timeB : 0;

  if (safeTimeA !== safeTimeB) {
    return safeTimeA - safeTimeB;
  }

  const idA = String(a?.id ?? '');
  const idB = String(b?.id ?? '');
  if (idA < idB) {
    return -1;
  }
  if (idA > idB) {
    return 1;
  }
  return 0;
}

/**
 * Deduplicates an array of ID strings while preserving first-seen order.
 *
 * @param {Array<string>} ids - Candidate ID list.
 * @returns {Array<string>} Unique ID strings.
 */
function uniqueIds(ids) {
  return [...new Set(ids.filter((id) => typeof id === 'string' && id.length > 0))];
}

/**
 * Checks whether a changed file path matches the CONTRACT §7 test/spec
 * path convention (lowercase path contains "test", "spec", or "__tests__").
 *
 * @param {unknown} path - Changed repository file path.
 * @returns {boolean} True when path matches.
 */
function isTestOrSpecPath(path) {
  if (typeof path !== 'string' || path.length === 0) {
    return false;
  }
  const lower = path.toLowerCase();
  return (
    lower.includes('test') ||
    lower.includes('spec') ||
    lower.includes('__tests__')
  );
}

/**
 * Checks whether `issueKey` appears as a whole token (case-insensitive) in
 * `pr.title` or `pr.body` so e.g. PROJ-14 does not match PROJ-142.
 *
 * @param {string} issueKey - Jira issue key.
 * @param {object} pr - Normalized pull request object.
 * @returns {boolean} True when referenced as a whole token.
 */
function prReferencesIssueKey(issueKey, pr) {
  if (typeof issueKey !== 'string' || issueKey.trim().length === 0 || !pr) {
    return false;
  }
  const tokenPattern = new RegExp(
    `(?:^|[^A-Z0-9])${escapeRegExp(issueKey.trim())}(?=$|[^A-Z0-9])`,
    'i'
  );
  const title = typeof pr.title === 'string' ? pr.title : '';
  const body = typeof pr.body === 'string' ? pr.body : '';
  return tokenPattern.test(title) || tokenPattern.test(body);
}

/**
 * Evaluates current-head CI outcome from normalized checks data and matching
 * `ev-ci-N` evidence records.
 *
 * @param {object} params
 * @param {boolean} params.providerAvailable
 * @param {object|null} params.pr
 * @param {object|null} params.checks
 * @param {Array<string>} params.ciEvidenceIds
 * @returns {{ status: string, evidenceIds: Array<string>, explanation: string }}
 */
function evaluateCiCurrentHead({
  providerAvailable,
  pr,
  checks,
  ciEvidenceIds,
}) {
  if (!providerAvailable || pr === null) {
    return {
      status: 'MISSING',
      evidenceIds: [],
      explanation: providerAvailable
        ? 'Pull request unavailable; current-head CI checks cannot be evaluated.'
        : 'GitHub provider not configured; current-head CI checks unavailable.',
    };
  }

  if (checks === null || typeof checks !== 'object') {
    return {
      status: 'MISSING',
      evidenceIds: [],
      explanation: 'Checks unavailable.',
    };
  }

  if (checks.headSha !== pr.headSha) {
    return {
      status: 'MISSING',
      evidenceIds: [],
      explanation: 'Checks belong to a different commit and were ignored.',
    };
  }

  const allCheckRuns = Array.isArray(checks.checks) ? checks.checks : [];
  const headCheckRuns = allCheckRuns.filter(
    (item) => item && item.headSha === pr.headSha
  );

  // If checks array had entries, but none matched pr.headSha, ignore old-SHA data.
  if (allCheckRuns.length > 0 && headCheckRuns.length === 0) {
    return {
      status: 'MISSING',
      evidenceIds: [],
      explanation: 'Checks belong to a different commit and were ignored.',
    };
  }

  // Filter out skipped and neutral runs per CONTRACT.md §4.2.
  const meaningfulRuns = headCheckRuns.filter(
    (run) => run.conclusion !== 'skipped' && run.conclusion !== 'neutral'
  );

  let outcome;
  if (headCheckRuns.length > 0) {
    if (meaningfulRuns.length === 0) {
      outcome = 'none';
    } else if (
      meaningfulRuns.some((run) => FAILED_CHECK_CONCLUSIONS.has(run.conclusion))
    ) {
      outcome = 'failed';
    } else if (
      meaningfulRuns.some(
        (run) => run.status !== 'completed' || run.conclusion === 'pending' || !run.conclusion
      )
    ) {
      outcome = 'pending';
    } else if (meaningfulRuns.every((run) => run.conclusion === 'success')) {
      outcome = 'success';
    } else {
      outcome = 'inaccessible';
    }
  } else {
    // Fallback to normalized top-level conclusion when checks.checks is empty.
    const rawConclusion = checks.conclusion;
    if (rawConclusion === 'success') {
      outcome = 'success';
    } else if (FAILED_CHECK_CONCLUSIONS.has(rawConclusion)) {
      outcome = 'failed';
    } else if (rawConclusion === 'pending' || (checks.status && checks.status !== 'completed')) {
      outcome = 'pending';
    } else if (rawConclusion === 'inaccessible') {
      outcome = 'inaccessible';
    } else {
      outcome = 'none';
    }
  }

  if (outcome === 'success') {
    return {
      status: 'VERIFIED',
      evidenceIds: [...ciEvidenceIds],
      explanation: `CI checks succeeded on current PR head SHA ${pr.headSha}.`,
    };
  }

  if (outcome === 'failed') {
    return {
      status: 'CONTRADICTED',
      evidenceIds: [...ciEvidenceIds],
      explanation: `CI checks failed on current PR head SHA ${pr.headSha}.`,
    };
  }

  if (outcome === 'pending') {
    return {
      status: 'MISSING',
      evidenceIds: [...ciEvidenceIds],
      explanation: `CI checks are pending on current PR head SHA ${pr.headSha}.`,
    };
  }

  if (outcome === 'inaccessible') {
    return {
      status: 'MISSING',
      evidenceIds: [...ciEvidenceIds],
      explanation: `CI checks are inaccessible on current PR head SHA ${pr.headSha}.`,
    };
  }

  return {
    status: 'MISSING',
    evidenceIds: [...ciEvidenceIds],
    explanation: `No meaningful CI checks found (none) on current PR head SHA ${pr.headSha}.`,
  };
}

/**
 * Evaluates all evidence records, C1–C6 claim checks, and extracted acceptance
 * criteria deterministically from normalized `facts`.
 *
 * @param {object} params
 * @param {Array<string>} [params.criteria=[]] - Extracted acceptance criteria strings.
 * @param {object} params.facts - Normalized Jira and GitHub facts bundle.
 * @returns {{ requirements: Array<object>, claimChecks: Array<object>, evidence: Array<object> }}
 */
export function evaluate({ criteria = [], facts } = {}) {
  const criteriaList = Array.isArray(criteria) ? criteria : [];
  const safeFacts = facts && typeof facts === 'object' ? facts : {};

  const {
    issueKey = '',
    issueStatus = null,
    providerAvailable = false,
    prLink = null,
    otherLinks = [],
    pr = null,
    files = null,
    checks = null,
    comments = null,
  } = safeFacts;

  const evidence = [];

  // 1. Evidence (deterministic IDs and exact order):
  // 1a. ev-pr-1 (pull_request, github): only if pr is not null.
  const hasPrEvidence = pr !== null && typeof pr === 'object';
  if (hasPrEvidence) {
    evidence.push({
      id: 'ev-pr-1',
      kind: 'pull_request',
      source: 'github',
      url: typeof pr.url === 'string' && pr.url.length > 0 ? pr.url : null,
      title: typeof pr.title === 'string' && pr.title.length > 0 ? pr.title : null,
      observedAt: null,
      details: {
        state: pr.state ?? 'unknown',
        headSha: pr.headSha ?? null,
        changedPaths: Array.isArray(files) ? files.map((file) => file.path) : null,
      },
    });
  }

  // 1b. ev-status-1 (jira_status, jira): if issueStatus is not null.
  if (issueStatus !== null && typeof issueStatus === 'object') {
    evidence.push({
      id: 'ev-status-1',
      kind: 'jira_status',
      source: 'jira',
      url: null,
      title: typeof issueStatus.name === 'string' && issueStatus.name.length > 0
        ? issueStatus.name
        : null,
      observedAt: null,
      details: {
        name: issueStatus.name ?? null,
        category: issueStatus.category ?? 'unknown',
      },
    });
  }

  // 1c. ev-link-N (jira_link, jira): one per otherLinks item, input order.
  if (Array.isArray(otherLinks)) {
    otherLinks.forEach((link, idx) => {
      if (!link || typeof link !== 'object') {
        return;
      }
      evidence.push({
        id: `ev-link-${idx + 1}`,
        kind: 'jira_link',
        source: 'jira',
        url: typeof link.url === 'string' && link.url.length > 0 ? link.url : null,
        title: typeof link.title === 'string' && link.title.length > 0 ? link.title : null,
        observedAt: null,
        details: {
          url: link.url ?? null,
        },
      });
    });
  }

  // 1d. Identify relevant comments for C6 and delivery claims (P1, P5).
  let c6Comment = null;
  const deliveryClaimComments = [];

  if (Array.isArray(comments)) {
    const relevantComments = [];

    for (const comment of comments) {
      if (!comment || typeof comment !== 'object') {
        continue;
      }
      const bodyText = typeof comment.body === 'string' ? comment.body : '';
      const isDeliveryClaim = hasUnnegatedMatch(bodyText, DELIVERY_CLAIM_PATTERN);
      const isTestClaim = hasUnnegatedMatch(bodyText, TEST_CLAIM_PATTERN);

      if (PROPOSED_READING_P1_ANY_COMMENT_DELIVERY_CLAIM && isDeliveryClaim) {
        deliveryClaimComments.push(comment);
      }

      if (isDeliveryClaim || isTestClaim) {
        relevantComments.push(comment);
      }
    }

    relevantComments.sort(compareCommentsAsc);
    if (relevantComments.length > 0) {
      c6Comment = relevantComments[relevantComments.length - 1];
    }
  }

  // Dedupe cited comments by id, then order by createdAt ascending then id ascending.
  const citedCommentsById = new Map();
  for (const comment of deliveryClaimComments) {
    const key = String(comment.id ?? '');
    if (!citedCommentsById.has(key)) {
      citedCommentsById.set(key, comment);
    }
  }
  if (c6Comment !== null) {
    const c6Key = String(c6Comment.id ?? '');
    if (!citedCommentsById.has(c6Key)) {
      citedCommentsById.set(c6Key, c6Comment);
    }
  }

  const orderedCitedComments = [...citedCommentsById.values()].sort(compareCommentsAsc);
  const commentIdToEvidenceId = new Map();

  orderedCitedComments.forEach((comment, idx) => {
    const evId = `ev-jc-${idx + 1}`;
    commentIdToEvidenceId.set(String(comment.id ?? ''), evId);
    evidence.push({
      id: evId,
      kind: 'jira_comment',
      source: 'jira',
      url: null,
      title: typeof comment.author === 'string' && comment.author.length > 0
        ? comment.author
        : null,
      observedAt: isIsoUtc(comment.createdAt) ? comment.createdAt : null,
      details: {
        text: truncateText(comment.body, COMMENT_TRUNCATION_LIMIT),
        author: comment.author ?? null,
      },
    });
  });

  const c6EvidenceId =
    c6Comment !== null ? commentIdToEvidenceId.get(String(c6Comment.id ?? '')) : null;
  const deliveryClaimEvidenceIds = deliveryClaimComments
    .map((comment) => commentIdToEvidenceId.get(String(comment.id ?? '')))
    .filter(Boolean);

  // 1e. ev-ci-N (ci_run, github): each check whose headSha equals pr.headSha.
  const ciEvidenceIds = [];
  if (
    hasPrEvidence &&
    checks !== null &&
    typeof checks === 'object' &&
    checks.headSha === pr.headSha &&
    Array.isArray(checks.checks)
  ) {
    const matchingChecks = checks.checks.filter(
      (check) => check && check.headSha === pr.headSha
    );
    matchingChecks.forEach((check, idx) => {
      const evId = `ev-ci-${idx + 1}`;
      ciEvidenceIds.push(evId);
      evidence.push({
        id: evId,
        kind: 'ci_run',
        source: 'github',
        url: typeof check.url === 'string' && check.url.length > 0 ? check.url : null,
        title: typeof check.name === 'string' && check.name.length > 0 ? check.name : null,
        observedAt: null,
        details: {
          headSha: check.headSha,
          status: check.status ?? null,
          conclusion: check.conclusion ?? null,
        },
      });
    });
  }

  // 2. Claim checks C1–C6:
  // C1 pr_linked
  let c1;
  if (!providerAvailable) {
    c1 = {
      id: 'C1',
      name: 'pr_linked',
      status: 'MISSING',
      evidenceIds: [],
      explanation: 'GitHub provider not configured; PR link not validated.',
      warning: null,
    };
  } else if (!prLink) {
    c1 = {
      id: 'C1',
      name: 'pr_linked',
      status: 'MISSING',
      evidenceIds: [],
      explanation: 'No supported GitHub pull request link found.',
      warning: null,
    };
  } else {
    c1 = {
      id: 'C1',
      name: 'pr_linked',
      status: 'VERIFIED',
      evidenceIds: hasPrEvidence ? ['ev-pr-1'] : [],
      explanation: 'A supported GitHub pull request is linked to the Jira issue.',
      warning: null,
    };
  }

  // C2 issue_reference
  let c2;
  if (!providerAvailable) {
    c2 = {
      id: 'C2',
      name: 'issue_reference',
      status: 'NEEDS_REVIEW',
      evidenceIds: [],
      explanation: 'GitHub provider not configured; PR issue reference could not be checked.',
      warning: null,
    };
  } else if (!hasPrEvidence) {
    c2 = {
      id: 'C2',
      name: 'issue_reference',
      status: 'MISSING',
      evidenceIds: [],
      explanation: 'Pull request details unavailable; cannot check issue key reference.',
      warning: null,
    };
  } else if (prReferencesIssueKey(issueKey, pr)) {
    c2 = {
      id: 'C2',
      name: 'issue_reference',
      status: 'VERIFIED',
      evidenceIds: ['ev-pr-1'],
      explanation: `Pull request title or body references ${issueKey}.`,
      warning: null,
    };
  } else {
    c2 = {
      id: 'C2',
      name: 'issue_reference',
      status: 'NEEDS_REVIEW',
      evidenceIds: ['ev-pr-1'],
      explanation: `Pull request title and body do not reference ${issueKey} (branch name not supplied by getPr).`,
      warning: null,
    };
  }

  // C3 pr_merged
  let c3;
  if (!providerAvailable || !hasPrEvidence) {
    c3 = {
      id: 'C3',
      name: 'pr_merged',
      status: 'MISSING',
      evidenceIds: [],
      explanation: providerAvailable
        ? 'Pull request unavailable; merge state cannot be verified.'
        : 'GitHub provider not configured; PR merge state unavailable.',
      warning: null,
    };
  } else if (pr.merged === true) {
    c3 = {
      id: 'C3',
      name: 'pr_merged',
      status: 'VERIFIED',
      evidenceIds: ['ev-pr-1'],
      explanation: 'The linked pull request is merged.',
      warning: null,
    };
  } else {
    const warning =
      issueStatus && issueStatus.category === 'done'
        ? PROPOSED_READING_P4_JIRA_DONE_PR_NOT_MERGED_WARNING
        : null;
    c3 = {
      id: 'C3',
      name: 'pr_merged',
      status: 'MISSING',
      evidenceIds: ['ev-pr-1'],
      explanation: 'The linked pull request is not merged.',
      warning,
    };
  }

  // C4 ci_current_head
  const c4Outcome = evaluateCiCurrentHead({
    providerAvailable,
    pr,
    checks,
    ciEvidenceIds,
  });
  const c4 = {
    id: 'C4',
    name: 'ci_current_head',
    status: c4Outcome.status,
    evidenceIds: c4Outcome.evidenceIds,
    explanation: c4Outcome.explanation,
    warning: null,
  };

  // C5 test_file_changed
  let c5;
  if (!providerAvailable || !Array.isArray(files)) {
    c5 = {
      id: 'C5',
      name: 'test_file_changed',
      status: 'MISSING',
      evidenceIds: [],
      explanation: providerAvailable
        ? 'Changed files unavailable; cannot check for test or spec file changes.'
        : 'GitHub provider not configured; changed files unavailable.',
      warning: null,
    };
  } else {
    const hasChangedTestFile = files.some((file) => file && isTestOrSpecPath(file.path));
    if (hasChangedTestFile) {
      c5 = {
        id: 'C5',
        name: 'test_file_changed',
        status: 'VERIFIED',
        evidenceIds: hasPrEvidence ? ['ev-pr-1'] : [],
        explanation:
          'A changed path matches a test/spec convention; this is supporting evidence only and never proves test coverage.',
        warning: null,
      };
    } else {
      c5 = {
        id: 'C5',
        name: 'test_file_changed',
        status: 'MISSING',
        evidenceIds: hasPrEvidence ? ['ev-pr-1'] : [],
        explanation: 'No changed file matched a test, spec, or __tests__ path convention.',
        warning: null,
      };
    }
  }

  // C6 completion_claim
  let c6;
  if (comments === null) {
    c6 = {
      id: 'C6',
      name: 'completion_claim',
      status: 'MISSING',
      evidenceIds: [],
      explanation: 'Jira comments unavailable.',
      warning: null,
    };
  } else if (c6Comment === null || !c6EvidenceId) {
    c6 = {
      id: 'C6',
      name: 'completion_claim',
      status: 'MISSING',
      evidenceIds: [],
      explanation: 'No relevant completion claim found in Jira comments.',
      warning: null,
    };
  } else {
    c6 = {
      id: 'C6',
      name: 'completion_claim',
      status: 'NEEDS_REVIEW',
      evidenceIds: [c6EvidenceId],
      explanation:
        'Latest relevant completion claim in Jira comments was recorded; claims are informational only and do not verify completion.',
      warning: null,
    };
  }

  const claimChecks = [c1, c2, c3, c4, c5, c6];

  // 3. Delivery claim flag (Proposed Reading P1).
  const hasDeliveryClaim = deliveryClaimEvidenceIds.length > 0;

  // 4. Requirement evaluation (CONTRACT.md §9).
  const requirements = criteriaList.map((text, idx) => {
    const id = `req-${idx + 1}`;
    const type = classifyCriterion(text);

    if (type === 'ci_pass') {
      return {
        id,
        text,
        type,
        status: c4.status,
        method: 'deterministic',
        evidenceIds: [...c4.evidenceIds],
        explanation: c4.explanation,
      };
    }

    if (type === 'test_coverage') {
      if (!providerAvailable) {
        return {
          id,
          text,
          type,
          status: 'MISSING',
          method: 'deterministic',
          evidenceIds: [],
          explanation: 'GitHub provider not configured; CI and changed test files are unavailable.',
        };
      }
      if (c4.status === 'CONTRADICTED') {
        return {
          id,
          text,
          type,
          status: 'CONTRADICTED',
          method: 'deterministic',
          evidenceIds: [...c4.evidenceIds],
          explanation: c4.explanation,
        };
      }
      if (c4.status === 'MISSING') {
        return {
          id,
          text,
          type,
          status: 'MISSING',
          method: 'deterministic',
          evidenceIds: [...c4.evidenceIds],
          explanation: c4.explanation,
        };
      }
      if (c4.status === 'VERIFIED' && c5.status === 'VERIFIED') {
        return {
          id,
          text,
          type,
          status: 'NEEDS_REVIEW',
          method: 'deterministic',
          evidenceIds: uniqueIds([...(hasPrEvidence ? ['ev-pr-1'] : []), ...c4.evidenceIds]),
          explanation:
            'CI passed on the current head and a test or spec file changed; this is supporting evidence, not proof of coverage.',
        };
      }
      // C4 VERIFIED and C5 MISSING -> P2
      return {
        id,
        text,
        type,
        status: 'MISSING',
        method: 'deterministic',
        evidenceIds: uniqueIds([...(hasPrEvidence ? ['ev-pr-1'] : []), ...c4.evidenceIds]),
        explanation: PROPOSED_READING_P2_TEST_COVERAGE_NO_FILE_EXPLANATION,
      };
    }

    if (type === 'delivery') {
      if (!providerAvailable || !hasPrEvidence) {
        return {
          id,
          text,
          type,
          status: 'MISSING',
          method: 'deterministic',
          evidenceIds: [],
          explanation: providerAvailable
            ? 'No accessible pull request evidence found to verify delivery.'
            : 'GitHub provider not configured; delivery evidence unavailable.',
        };
      }

      if (pr.merged === true && c2.status === 'VERIFIED') {
        return {
          id,
          text,
          type,
          status: 'VERIFIED',
          method: 'deterministic',
          evidenceIds: ['ev-pr-1'],
          explanation: `The linked pull request is merged and references ${issueKey}.`,
        };
      }

      if (pr.merged === true && c2.status !== 'VERIFIED') {
        return {
          id,
          text,
          type,
          status: 'NEEDS_REVIEW',
          method: 'deterministic',
          evidenceIds: ['ev-pr-1'],
          explanation: PROPOSED_READING_P3_DELIVERY_UNREFERENCED_EXPLANATION,
        };
      }

      if (pr.merged !== true && hasDeliveryClaim) {
        return {
          id,
          text,
          type,
          status: 'CONTRADICTED',
          method: 'deterministic',
          evidenceIds: uniqueIds(['ev-pr-1', ...deliveryClaimEvidenceIds]),
          explanation:
            'Jira comment claims delivery (merged/shipped/deployed/released), but the linked pull request (ev-pr-1) is not merged.',
        };
      }

      return {
        id,
        text,
        type,
        status: 'MISSING',
        method: 'deterministic',
        evidenceIds: ['ev-pr-1'],
        explanation: 'The linked pull request is not merged and no completion claim contradicts it.',
      };
    }

    // type === 'behavioural'
    return {
      id,
      text,
      type: 'behavioural',
      status: 'NEEDS_REVIEW',
      method: 'deterministic',
      evidenceIds: uniqueIds([...(hasPrEvidence ? ['ev-pr-1'] : []), ...ciEvidenceIds]),
      explanation:
        'Behavioural correctness is not verified automatically; review the PR, changed paths and CI as supporting context.',
    };
  });

  // 5. Return without extra sorting.
  return {
    requirements,
    claimChecks,
    evidence,
  };
}
