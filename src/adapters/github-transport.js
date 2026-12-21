import { fetch as defaultForgeFetch } from '@forge/api';
import { createGitHubProvider } from './github.js';

const GITHUB_API_ORIGIN = 'https://api.github.com';
const GITHUB_API_VERSION = '2022-11-28';
const USER_AGENT = 'AgentAudit-Forge/1.0';

const ALLOWED_PATH_PATTERNS = [
  { regex: /^\/repos\/[^/]+\/[^/]+\/pulls\/[1-9]\d*$/, allowsPagination: false },
  { regex: /^\/repos\/[^/]+\/[^/]+\/pulls\/[1-9]\d*\/files$/, allowsPagination: true },
  { regex: /^\/repos\/[^/]+\/[^/]+\/commits\/[^/]+\/check-runs$/, allowsPagination: true },
];

const ALLOWED_QUERY_KEYS = new Set(['per_page', 'page']);
const POSITIVE_INT_PATTERN = /^[1-9]\d*$/;
const CONTROL_OR_WHITESPACE_PATTERN = /[\s\0]/;

function createTransportError(kind, retryable, message, status = null) {
  const err = new Error(message);
  err.kind = kind;
  err.retryable = retryable;
  if (typeof status === 'number') {
    err.status = status;
  }
  return err;
}

function normalizeToken(token) {
  if (typeof token !== 'string') {
    return null;
  }
  const trimmed = token.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Validates that `rawPath` is a strictly relative GitHub REST path generated
 * by `src/adapters/github.js`, rejecting absolute URLs, traversal, fragments,
 * backslashes, control characters, and unexpected query parameters.
 *
 * @param {unknown} rawPath - Candidate API path.
 * @returns {string} Canonical URL string against `https://api.github.com`.
 */
function buildValidatedGitHubUrl(rawPath) {
  if (typeof rawPath !== 'string' || rawPath.length === 0) {
    throw createTransportError(
      'upstream_error',
      false,
      'GitHub request path must be a non-empty relative path.'
    );
  }

  if (
    !rawPath.startsWith('/repos/') ||
    rawPath.includes('\\') ||
    rawPath.includes('#') ||
    CONTROL_OR_WHITESPACE_PATTERN.test(rawPath)
  ) {
    throw createTransportError(
      'upstream_error',
      false,
      'Invalid GitHub API request path.'
    );
  }

  let parsed;
  try {
    parsed = new URL(rawPath, GITHUB_API_ORIGIN);
  } catch {
    throw createTransportError(
      'upstream_error',
      false,
      'Malformed GitHub API request path.'
    );
  }

  if (parsed.origin !== GITHUB_API_ORIGIN || parsed.hash !== '') {
    throw createTransportError(
      'upstream_error',
      false,
      'Invalid GitHub API request origin or fragment.'
    );
  }

  const rawPathname = parsed.pathname;
  const rawSegments = rawPathname.slice(1).split('/');
  for (const segment of rawSegments) {
    if (segment.length === 0 || segment === '.' || segment === '..') {
      throw createTransportError(
        'upstream_error',
        false,
        'Invalid GitHub API path segment.'
      );
    }
    let decoded;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      throw createTransportError(
        'upstream_error',
        false,
        'Malformed encoding in GitHub API path segment.'
      );
    }
    if (
      decoded === '.' ||
      decoded === '..' ||
      decoded.includes('/') ||
      decoded.includes('\\')
    ) {
      throw createTransportError(
        'upstream_error',
        false,
        'Invalid GitHub API path segment.'
      );
    }
  }

  const matchedRule = ALLOWED_PATH_PATTERNS.find((rule) => rule.regex.test(rawPathname));
  if (!matchedRule) {
    throw createTransportError(
      'upstream_error',
      false,
      'Unsupported GitHub API endpoint path.'
    );
  }

  if (!matchedRule.allowsPagination) {
    if (parsed.search !== '') {
      throw createTransportError(
        'upstream_error',
        false,
        'Unexpected query parameters for GitHub API endpoint.'
      );
    }
  } else {
    for (const [key, value] of parsed.searchParams.entries()) {
      if (!ALLOWED_QUERY_KEYS.has(key) || !POSITIVE_INT_PATTERN.test(value)) {
        throw createTransportError(
          'upstream_error',
          false,
          'Invalid query parameter for GitHub API endpoint.'
        );
      }
    }
  }

  return parsed.toString();
}

/**
 * Builds a read-only GitHub REST API `request(method, path)` function backed
 * by Forge's `@forge/api` `fetch` by default.
 *
 * @param {object} [options]
 * @param {Function} [options.fetchFn] - Injectable fetch implementation for tests.
 * @param {string|null} [options.token] - Optional GitHub API bearer token.
 * @returns {(method: string, path: string) => Promise<any>}
 */
export function createGitHubRequest({
  fetchFn = defaultForgeFetch,
  token = null,
} = {}) {
  if (typeof fetchFn !== 'function') {
    throw new TypeError('createGitHubRequest requires a fetch function.');
  }

  const normalizedToken = normalizeToken(token);

  return async function githubRequest(method, path) {
    if (typeof method !== 'string' || method.toUpperCase() !== 'GET') {
      throw createTransportError(
        'upstream_error',
        false,
        'Only HTTP GET requests are permitted for GitHub integration.'
      );
    }

    const url = buildValidatedGitHubUrl(path);
    const headers = {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': GITHUB_API_VERSION,
      'User-Agent': USER_AGENT,
    };
    if (normalizedToken !== null) {
      headers.Authorization = `Bearer ${normalizedToken}`;
    }

    let response;
    try {
      response = await fetchFn(url, {
        method: 'GET',
        headers,
      });
    } catch {
      throw createTransportError(
        'unreachable',
        true,
        'GitHub API request failed due to a network or timeout error.'
      );
    }

    if (!response || typeof response.status !== 'number') {
      throw createTransportError(
        'upstream_error',
        false,
        'GitHub API returned an invalid response.'
      );
    }

    if (!response.ok) {
      const err = new Error(`GitHub API request failed (${response.status}).`);
      err.status = response.status;
      throw err;
    }

    try {
      return await response.json();
    } catch {
      throw createTransportError(
        'upstream_error',
        false,
        'GitHub API returned invalid JSON.'
      );
    }
  };
}

/**
 * Constructs the default GitHub provider when `env.GITHUB_TOKEN` is configured.
 * Returns `null` when missing or whitespace-only so callers fall back cleanly
 * to Jira-only mode per CONTRACT.md v1.1 §8.
 *
 * @param {object} [options]
 * @param {Record<string, string|undefined>} [options.env] - Environment source (defaults to `process.env`).
 * @param {Function} [options.fetchFn] - Injectable fetch implementation for tests.
 * @returns {object|null} Normalized GitHub provider or `null`.
 */
export function createDefaultGitHubProvider({
  env = process.env,
  fetchFn = defaultForgeFetch,
} = {}) {
  const rawToken = env && typeof env === 'object' ? env.GITHUB_TOKEN : undefined;
  const token = normalizeToken(rawToken);
  if (token === null) {
    return null;
  }
  return createGitHubProvider({
    request: createGitHubRequest({ fetchFn, token }),
  });
}
