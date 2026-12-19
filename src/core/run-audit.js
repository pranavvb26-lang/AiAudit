import { aggregate } from './aggregate.js';
import { extractCriteria } from './criteria.js';
import { evaluate } from './rules.js';
import {
  AUDIT_VERSION,
  DISCLAIMER,
  SOURCE_ERROR_KIND,
  validateAuditReport,
} from './schema.js';

const NO_CRITERIA_RECOMMENDATION =
  "Add an 'Acceptance criteria' heading or list to the issue description. Supported formats: a heading or 'AC:' paragraph followed by a bullet, numbered or checkbox list.";
const C2_RECOMMENDATION =
  'Include the Jira issue key in the pull request title or body.';
const NO_PROVIDER_RECOMMENDATION =
  'GitHub evidence is not connected, so CI and PR requirements cannot be checked.';
const MULTIPLE_PRS_RECOMMENDATION =
  'More than one PR is linked; only the first was audited.';
const SOURCE_ERROR_RECOMMENDATION =
  'Some evidence could not be retrieved; see sourceErrors. Unavailable evidence is not a failure.';
const NEEDS_REVIEW_RECOMMENDATION =
  'Have a reviewer check the items marked Needs review.';
const JIRA_ISSUE_UNAVAILABLE_RECOMMENDATION =
  'Retry the audit. Jira issue data could not be retrieved.';
const JIRA_ONLY_GITHUB_ERROR = {
  source: 'github',
  kind: 'unreachable',
  message: 'GitHub provider is not configured.',
  retryable: false,
};

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isGitHubPullRequestUrl(value) {
  try {
    const url = new URL(value);
    return (
      url.hostname === 'github.com' &&
      /^\/[^/]+\/[^/]+\/pull\/\d+\/?$/.test(url.pathname)
    );
  } catch {
    return false;
  }
}

function toSourceError(source, error) {
  const hasValidKind = SOURCE_ERROR_KIND.includes(error?.kind);
  const kind = hasValidKind ? error.kind : 'upstream_error';
  return {
    source,
    kind,
    message:
      typeof error?.message === 'string' && error.message.trim().length > 0
        ? error.message
        : 'The source request failed.',
    retryable:
      hasValidKind && typeof error?.retryable === 'boolean'
        ? error.retryable
        : false,
  };
}

function makeReport({
  issueKey,
  issueUrl = null,
  generatedAt,
  overall,
  counts,
  claimChecks = [],
  requirements = [],
  evidence = [],
  sourceErrors = [],
  recommendations = [],
}) {
  return {
    auditVersion: AUDIT_VERSION,
    issueKey,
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

function assertAdapterMethods(adapter, name, methods) {
  if (!isPlainObject(adapter)) {
    throw new TypeError(`${name} must be an object.`);
  }
  for (const method of methods) {
    if (typeof adapter[method] !== 'function') {
      throw new TypeError(`${name}.${method} must be a function.`);
    }
  }
}

function validateReport(report) {
  const errors = validateAuditReport(report);
  if (errors.length > 0) {
    throw new Error(`runAudit produced an invalid report: ${errors.join('; ')}`);
  }
  return report;
}

function addRecommendation(recommendations, seen, text) {
  if (!seen.has(text)) {
    seen.add(text);
    recommendations.push(text);
  }
}

export async function runAudit(
  issueKey,
  { jira, provider = null, now = () => new Date().toISOString() } = {}
) {
  if (typeof issueKey !== 'string' || issueKey.trim().length === 0) {
    throw new TypeError('runAudit requires a non-empty Jira issue key.');
  }
  assertAdapterMethods(jira, 'jira', [
    'getIssue',
    'getRemoteLinks',
    'getComments',
  ]);
  if (provider !== null) {
    assertAdapterMethods(provider, 'provider', [
      'parsePrUrl',
      'getPr',
      'getFiles',
      'getChecks',
    ]);
  }
  if (typeof now !== 'function') {
    throw new TypeError('runAudit option "now" must be a function.');
  }

  const generatedAt = now();
  let issue;
  try {
    issue = await jira.getIssue(issueKey);
  } catch (error) {
    const report = makeReport({
      issueKey,
      issueUrl: null,
      generatedAt,
      overall: 'NO_CRITERIA',
      counts: { verified: 0, missing: 0, contradicted: 0, needsReview: 0 },
      sourceErrors: [toSourceError('jira', error)],
      recommendations: [JIRA_ISSUE_UNAVAILABLE_RECOMMENDATION],
    });
    return validateReport(report);
  }

  if (!isPlainObject(issue)) {
    throw new TypeError('jira.getIssue must return a plain object.');
  }

  const [remoteLinksResult, commentsResult] = await Promise.allSettled([
    Promise.resolve().then(() => jira.getRemoteLinks(issueKey)),
    Promise.resolve().then(() => jira.getComments(issueKey)),
  ]);

  const sourceErrors = [];
  let remoteLinks = [];
  if (remoteLinksResult.status === 'fulfilled') {
    if (Array.isArray(remoteLinksResult.value)) {
      remoteLinks = remoteLinksResult.value;
    } else {
      sourceErrors.push(
        toSourceError(
          'jira',
          new Error('jira.getRemoteLinks must return an array.')
        )
      );
    }
  } else {
    sourceErrors.push(toSourceError('jira', remoteLinksResult.reason));
  }

  let comments = null;
  if (commentsResult.status === 'fulfilled') {
    if (Array.isArray(commentsResult.value)) {
      comments = commentsResult.value;
    } else {
      sourceErrors.push(
        toSourceError(
          'jira',
          new Error('jira.getComments must return an array.')
        )
      );
    }
  } else {
    sourceErrors.push(toSourceError('jira', commentsResult.reason));
  }

  let prLink = null;
  let pullRequestCount = 0;
  const otherLinks = [];

  if (provider === null) {
    pullRequestCount = remoteLinks.filter(
      (link) =>
        isPlainObject(link) &&
        typeof link.url === 'string' &&
        isGitHubPullRequestUrl(link.url)
    ).length;
    if (pullRequestCount > 0) {
      sourceErrors.push({ ...JIRA_ONLY_GITHUB_ERROR });
    }
    otherLinks.push(...remoteLinks);
  } else {
    for (const link of remoteLinks) {
      if (!isPlainObject(link) || typeof link.url !== 'string') {
        otherLinks.push(link);
        continue;
      }

      let url;
      try {
        url = new URL(link.url);
      } catch {
        otherLinks.push(link);
        continue;
      }
      if (url.hostname !== 'github.com') {
        otherLinks.push(link);
        continue;
      }

      let parsed;
      try {
        parsed = await provider.parsePrUrl(link.url);
      } catch (error) {
        sourceErrors.push(toSourceError('github', error));
        if (error?.kind !== 'unsupported_url') {
          otherLinks.push(link);
        }
        continue;
      }
      if (parsed === null || parsed === undefined) {
        otherLinks.push(link);
        continue;
      }
      if (
        !isPlainObject(parsed) ||
        typeof parsed.owner !== 'string' ||
        typeof parsed.repo !== 'string' ||
        !Number.isInteger(parsed.number)
      ) {
        throw new TypeError(
          'provider.parsePrUrl must return a normalized PR link or null.'
        );
      }

      pullRequestCount += 1;
      if (prLink === null) {
        prLink = parsed;
      } else {
        otherLinks.push(link);
      }
    }
  }

  let pr = null;
  let files = null;
  let checks = null;
  if (provider !== null && prLink !== null) {
    const [prResult, filesResult] = await Promise.allSettled([
      Promise.resolve().then(() =>
        provider.getPr(prLink.owner, prLink.repo, prLink.number)
      ),
      Promise.resolve().then(() =>
        provider.getFiles(prLink.owner, prLink.repo, prLink.number)
      ),
    ]);

    if (prResult.status === 'fulfilled') {
      if (!isPlainObject(prResult.value)) {
        throw new TypeError(
          'provider.getPr must return a normalized pull request object.'
        );
      }
      pr = prResult.value;
    } else {
      sourceErrors.push(toSourceError('github', prResult.reason));
    }

    if (filesResult.status === 'fulfilled') {
      if (Array.isArray(filesResult.value)) {
        files = filesResult.value;
      } else {
        sourceErrors.push(
          toSourceError(
            'github',
            new Error('provider.getFiles must return an array.')
          )
        );
      }
    } else {
      sourceErrors.push(toSourceError('github', filesResult.reason));
    }

    if (pr !== null && typeof pr.headSha === 'string' && pr.headSha.length > 0) {
      try {
        checks = await provider.getChecks(
          prLink.owner,
          prLink.repo,
          pr.headSha
        );
      } catch (error) {
        sourceErrors.push(toSourceError('github', error));
      }
      if (checks !== null && !isPlainObject(checks)) {
        sourceErrors.push(
          toSourceError(
            'github',
            new Error(
              'provider.getChecks must return a normalized checks object.'
            )
          )
        );
        checks = null;
      }
    }
  }

  const criteria = extractCriteria(issue.description);
  const evaluated = evaluate({
    criteria,
    facts: {
      issueKey,
      issueStatus: issue.status ?? null,
      providerAvailable: provider !== null,
      prLink,
      otherLinks,
      pr,
      files,
      checks,
      comments,
    },
  });
  const aggregated = aggregate({
    requirements: evaluated.requirements,
    claimChecks: evaluated.claimChecks,
  });

  const recommendations = [];
  const seenRecommendations = new Set();
  if (criteria.length === 0) {
    addRecommendation(
      recommendations,
      seenRecommendations,
      NO_CRITERIA_RECOMMENDATION
    );
  }
  if (
    evaluated.claimChecks.some(
      (claimCheck) => claimCheck.id === 'C2' && claimCheck.status === 'NEEDS_REVIEW'
    )
  ) {
    addRecommendation(recommendations, seenRecommendations, C2_RECOMMENDATION);
  }
  if (
    provider === null &&
    evaluated.requirements.some((requirement) => requirement.status === 'MISSING')
  ) {
    addRecommendation(
      recommendations,
      seenRecommendations,
      NO_PROVIDER_RECOMMENDATION
    );
  }
  if (pullRequestCount > 1) {
    addRecommendation(
      recommendations,
      seenRecommendations,
      MULTIPLE_PRS_RECOMMENDATION
    );
  }
  if (sourceErrors.length > 0) {
    addRecommendation(
      recommendations,
      seenRecommendations,
      SOURCE_ERROR_RECOMMENDATION
    );
  }
  if (
    evaluated.requirements.some(
      (requirement) => requirement.status === 'NEEDS_REVIEW'
    )
  ) {
    addRecommendation(
      recommendations,
      seenRecommendations,
      NEEDS_REVIEW_RECOMMENDATION
    );
  }

  const report = makeReport({
    issueKey,
    issueUrl: typeof issue.url === 'string' ? issue.url : null,
    generatedAt,
    ...aggregated,
    ...evaluated,
    sourceErrors,
    recommendations,
  });
  return validateReport(report);
}
