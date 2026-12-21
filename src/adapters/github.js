/**
 * GitHub provider adapter for AgentAudit (CONTRACT.md Version 1.1, §§4.2 and 4.3).
 *
 * Receives an injected HTTP `request(method, path)` function and performs
 * normalization and error mapping only. Zero Forge imports, zero process.env
 * access, zero token storage, and zero requirement/verdict logic.
 */

import { SOURCE_ERROR_KIND } from '../core/schema.js';

const PER_PAGE = 100;
const MAX_FILES = 3000;
const MAX_CHECK_RUNS = 3000;

const GITHUB_PR_PATH_REGEX = /^\/([^/\s]+)\/([^/\s]+)\/pull\/([1-9]\d*)\/?$/;
const FAILED_CONCLUSIONS = new Set(['failure', 'timed_out', 'cancelled']);
const PENDING_STATUSES = new Set(['in_progress', 'queued', 'pending', 'waiting']);
const EXCLUDED_CONCLUSIONS = new Set(['skipped', 'neutral']);

const NETWORK_ERROR_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'ETIMEDOUT',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'UND_ERR_CONNECT_TIMEOUT',
]);

/**
 * Strips potentially sensitive fragments (URLs with embedded credentials,
 * bearer tokens, GitHub PATs) from safe error text.
 *
 * @param {unknown} rawMessage - Raw error message.
 * @returns {string} Sanitized message string.
 */
function sanitizeErrorMessage(rawMessage) {
  if (typeof rawMessage !== 'string' || rawMessage.trim().length === 0) {
    return 'GitHub API request failed.';
  }
  return rawMessage
    .replace(/https?:\/\/[^/\s@]+@[^\s]+/gi, '[redacted-url]')
    .replace(/\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]+\b/g, '[redacted-token]')
    .replace(/\b(?:Bearer|token)\s+[A-Za-z0-9._-]+/gi, '[redacted-auth]')
    .trim();
}

/**
 * Builds an Error conforming to CONTRACT.md §4.3 (`kind`, `retryable`, `message`).
 *
 * @param {string} kind - Permitted SOURCE_ERROR_KIND value.
 * @param {boolean} retryable - Whether the caller may retry.
 * @param {string} message - Safe message without secrets or response bodies.
 * @returns {Error} Contract-formatted adapter error.
 */
function createAdapterError(kind, retryable, message) {
  const err = new Error(message);
  err.kind = kind;
  err.retryable = retryable;
  return err;
}

/**
 * Maps an error thrown by the injected `request` function to CONTRACT.md §4.3:
 *   - 404 -> not_found, false
 *   - 403 -> forbidden, false
 *   - 429 -> rate_limited, true
 *   - 5xx -> upstream_error, true
 *   - Network / timeout -> unreachable, true
 *   - Other -> upstream_error, false
 *
 * @param {unknown} error - Thrown error from injected `request`.
 * @returns {Error} Mapped Error carrying `kind`, `retryable`, and safe `message`.
 */
function mapGitHubRequestError(error) {
  const status =
    error?.status ??
    error?.statusCode ??
    error?.response?.status ??
    null;

  if (status === 404) {
    return createAdapterError('not_found', false, 'GitHub resource not found (404).');
  }

  if (status === 403) {
    return createAdapterError('forbidden', false, 'GitHub API access forbidden (403).');
  }

  if (status === 429) {
    return createAdapterError(
      'rate_limited',
      true,
      'GitHub API rate limit exceeded (429).'
    );
  }

  if (typeof status === 'number' && status >= 500 && status <= 599) {
    return createAdapterError(
      'upstream_error',
      true,
      `GitHub API server error (${status}).`
    );
  }

  const code = error?.code ?? error?.cause?.code ?? null;
  const message = typeof error?.message === 'string' ? error.message : '';
  const NETWORK_MESSAGE_PATTERN =
    /(timeout|timed out|network|econn|enotfound|etimedout|fetch failed|socket)/i;
  const isNetworkOrTimeout =
    error?.name === 'AbortError' ||
    (typeof code === 'string' && NETWORK_ERROR_CODES.has(code)) ||
    NETWORK_MESSAGE_PATTERN.test(message);

  if (isNetworkOrTimeout) {
    return createAdapterError(
      'unreachable',
      true,
      'GitHub API unreachable due to network or timeout error.'
    );
  }
  if (
    error &&
    typeof error.kind === 'string' &&
    SOURCE_ERROR_KIND.includes(error.kind)
  ) {
    const retryable =
      typeof error.retryable === 'boolean'
        ? error.retryable
        : error.kind === 'rate_limited' || error.kind === 'unreachable';
    return createAdapterError(
      error.kind,
      retryable,
      sanitizeErrorMessage(error.message)
    );
  }

  return createAdapterError(
    'upstream_error',
    false,
    typeof status === 'number'
      ? `GitHub API request failed (${status}).`
      : 'GitHub API request failed.'
  );
}

/**
 * Normalizes a GitHub pull request object to CONTRACT.md §4.2 shape.
 *
 * @param {object} raw - GitHub REST pull request response.
 * @param {string} owner - Repository owner.
 * @param {string} repo - Repository name.
 * @param {number} number - Pull request number.
 * @returns {object} Normalized PR record.
 */
function normalizePr(raw, owner, repo, number) {
  let state = 'unknown';
  if (raw.merged === true) {
    state = 'merged';
  } else if (raw.draft === true && raw.state === 'open') {
    state = 'draft';
  } else if (raw.state === 'open') {
    state = 'open';
  } else if (raw.state === 'closed') {
    state = 'closed';
  }

  return {
    owner,
    repo,
    number,
    url:
      typeof raw.html_url === 'string' && raw.html_url.length > 0
        ? raw.html_url
        : `https://github.com/${owner}/${repo}/pull/${number}`,
    title: typeof raw.title === 'string' ? raw.title : '',
    body: typeof raw.body === 'string' ? raw.body : '',
    state,
    merged: Boolean(raw.merged),
    headSha:
      raw.head && typeof raw.head.sha === 'string' ? raw.head.sha : '',
  };
}

/**
 * Normalizes a single GitHub check run entry.
 *
 * @param {object} run - Raw GitHub check-run object.
 * @returns {{ name: string, status: 'completed'|'in_progress', conclusion: string, headSha: string, url: string|null }}
 */
function normalizeCheckRun(run) {
  const rawStatus = typeof run.status === 'string' ? run.status.toLowerCase() : '';
  const rawConclusion =
    typeof run.conclusion === 'string' ? run.conclusion.toLowerCase() : null;

  const isCompleted = rawStatus === 'completed';
  const status = isCompleted ? 'completed' : 'in_progress';

  let conclusion;
  if (!isCompleted || PENDING_STATUSES.has(rawStatus) || rawConclusion === 'pending' || rawConclusion === null) {
    conclusion = 'pending';
  } else if (rawConclusion === 'success') {
    conclusion = 'success';
  } else if (FAILED_CONCLUSIONS.has(rawConclusion)) {
    conclusion = 'failed';
  } else if (EXCLUDED_CONCLUSIONS.has(rawConclusion)) {
    conclusion = rawConclusion;
  } else {
    conclusion = 'none';
  }

  const url =
    typeof run.html_url === 'string' && run.html_url.length > 0
      ? run.html_url
      : typeof run.details_url === 'string' && run.details_url.length > 0
        ? run.details_url
        : null;

  return {
    name: typeof run.name === 'string' ? run.name : 'check-run',
    status,
    conclusion,
    headSha: run.head_sha,
    url,
  };
}

/**
 * Creates a GitHub provider adapter backed by an injected `request(method, path)`
 * HTTP function.
 *
 * @param {object} deps
 * @param {(method: string, path: string) => Promise<any>} deps.request
 * @returns {object} Provider implementing parsePrUrl, getPr, getFiles, getChecks.
 */
export function createGitHubProvider({ request } = {}) {
  if (typeof request !== 'function') {
    throw new TypeError('createGitHubProvider requires a request(method, path) function.');
  }

  async function safeRequest(method, path) {
    try {
      return await request(method, path);
    } catch (err) {
      throw mapGitHubRequestError(err);
    }
  }

  return {
    /**
     * Parses a GitHub PR URL (`https://github.com/{owner}/{repo}/pull/{number}`).
     * Returns `null` for non-strings or non-github.com hosts; throws
     * `unsupported_url` for malformed URLs or github.com non-PR URLs.
     *
     * @param {unknown} url - Candidate remote link URL.
     * @returns {{ owner: string, repo: string, number: number, url: string } | null}
     */
    parsePrUrl(url) {
      if (typeof url !== 'string') {
        return null;
      }

      const trimmed = url.trim();
      if (trimmed.length === 0) {
        throw createAdapterError(
          'unsupported_url',
          false,
          'Empty URL is not a supported GitHub pull request URL.'
        );
      }

      let parsed;
      try {
        parsed = new URL(trimmed);
      } catch {
        throw createAdapterError(
          'unsupported_url',
          false,
          'Malformed URL is not a supported GitHub pull request URL.'
        );
      }

      if (parsed.hostname.toLowerCase() !== 'github.com') {
        return null;
      }

      if (parsed.protocol !== 'https:') {
        throw createAdapterError(
          'unsupported_url',
          false,
          'GitHub pull request URL must use https.'
        );
      }

      const match = GITHUB_PR_PATH_REGEX.exec(parsed.pathname);
      if (!match) {
        throw createAdapterError(
          'unsupported_url',
          false,
          'GitHub URL is not a supported pull request URL.'
        );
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
    },

    /**
     * Fetches and normalizes pull request metadata.
     */
    async getPr(owner, repo, number) {
      const path = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${number}`;
      const raw = await safeRequest('GET', path);
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw createAdapterError(
          'upstream_error',
          false,
          'Unexpected GitHub pull request response.'
        );
      }
      return normalizePr(raw, owner, repo, number);
    },

    /**
     * Fetches and normalizes changed pull request files across paginated pages
     * (`per_page=100`, capped at 3000 files).
     */
    async getFiles(owner, repo, number) {
      const collected = [];
      let page = 1;

      while (collected.length < MAX_FILES) {
        const path = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${number}/files?per_page=${PER_PAGE}&page=${page}`;
        const pageItems = await safeRequest('GET', path);

        if (!Array.isArray(pageItems)) {
          throw createAdapterError(
            'upstream_error',
            false,
            'Unexpected GitHub pull request files response.'
          );
        }

        for (const item of pageItems) {
          if (collected.length >= MAX_FILES) {
            break;
          }
              if (!item || typeof item !== 'object') {
      throw createAdapterError(
        'upstream_error',
        false,
        'GitHub returned a malformed changed-file entry.'
      );
    }
    const filename = item.filename;
    if (typeof filename !== 'string' || filename.length === 0) {
      throw createAdapterError(
        'upstream_error',
        false,
        'GitHub returned a changed file without a valid filename.'
      );
    }
              collected.push({
            path: filename,
            status: typeof item.status === 'string' ? item.status : 'modified',
          });
        }

        if (pageItems.length < PER_PAGE) {
          break;
        }
        page += 1;
      }

      return collected;
    },
    /**
     * Fetches and normalizes check runs for `headSha` across paginated pages.
     * Filters strictly to `head_sha === headSha`. Returns an `inaccessible`
     * outcome if the GitHub check-runs request is forbidden (403).
     */
    async getChecks(owner, repo, headSha) {
      const rawRuns = [];
      let page = 1;

      while (rawRuns.length < MAX_CHECK_RUNS) {
        const path = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits/${encodeURIComponent(headSha)}/check-runs?per_page=${PER_PAGE}&page=${page}`;

        let response;
        try {
          response = await safeRequest('GET', path);
        } catch (err) {
          if (err && err.kind === 'forbidden') {
            return {
              headSha,
              conclusion: 'inaccessible',
              status: 'completed',
              checks: [],
            };
          }
          throw err;
        }

        if (
          !response ||
          typeof response !== 'object' ||
          !Array.isArray(response.check_runs)
        ) {
          throw createAdapterError(
            'upstream_error',
            false,
            'Unexpected GitHub check-runs response.'
          );
        }

        const pageRuns = response.check_runs;
        for (const run of pageRuns) {
          if (rawRuns.length >= MAX_CHECK_RUNS) {
            break;
          }
          rawRuns.push(run);
        }

        if (pageRuns.length < PER_PAGE) {
          break;
        }
        page += 1;
      }

      const matchingChecks = rawRuns
        .filter((run) => run && run.head_sha === headSha)
        .map(normalizeCheckRun);

      const meaningful = matchingChecks.filter(
        (check) => !EXCLUDED_CONCLUSIONS.has(check.conclusion)
      );

      let conclusion = 'none';
      if (meaningful.some((check) => check.conclusion === 'failed')) {
        conclusion = 'failed';
      } else if (meaningful.some((check) => check.conclusion === 'pending')) {
        conclusion = 'pending';
      } else if (meaningful.some((check) => check.conclusion === 'success')) {
        conclusion = 'success';
      }

      const status = conclusion === 'pending' ? 'in_progress' : 'completed';

      return {
        headSha,
        conclusion,
        status,
        checks: matchingChecks,
      };
    },
  };
}
