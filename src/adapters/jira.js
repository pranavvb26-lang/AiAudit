import api, { route } from '@forge/api';

/**
 * Jira REST adapter for AgentAudit (Person A).
 *
 * Implements the read-only adapter interface defined in CONTRACT.md section 4.1:
 *   - getIssue(issueKey)
 *   - getRemoteLinks(issueKey)
 *   - getComments(issueKey)
 *
 * Design guarantees:
 * - Strictly read-only: only HTTP GET requests are issued.
 * - Uses Forge `api.asUser().requestJira(...)` by default so Jira enforces the
 *   authenticated user's permissions.
 * - Requests only the Jira issue fields required by the core contract
 *   (`summary`, `description`, `status`).
 * - Preserves `issue.description` as the raw ADF document (or `null`) so Person B's
 *   pure core can parse acceptance criteria.
 * - Converts `comment.body` ADF to plain text because CONTRACT.md specifies comment
 *   bodies as strings.
 * - Normalizes upstream failures to the CONTRACT.md section 8 source-error shape
 *   without leaking tokens, headers, raw response bodies, or account IDs.
 */

const ISSUE_KEY_PATTERN = /^[A-Za-z][A-Za-z0-9_]*-[1-9][0-9]*$/;
const MAX_ISSUE_KEY_LENGTH = 64;
const MAX_COMMENTS_PAGE_SIZE = 100;
const MAX_ADF_DEPTH = 20;

const VALID_SOURCE_ERROR_KINDS = new Set([
  'not_found',
  'forbidden',
  'rate_limited',
  'upstream_error',
  'unreachable',
  'unsupported_url',
]);

/**
 * Validation error thrown when a caller supplies a missing or malformed Jira issue key.
 * Deliberately distinct from JiraAdapterError so programmer/input errors are never
 * disguised as upstream Jira outages (CONTRACT.md section 3).
 */
export class InvalidIssueKeyError extends TypeError {
  constructor(message = 'A valid Jira issue key is required (for example, PROJ-142).') {
    super(message);
    this.name = 'InvalidIssueKeyError';
    this.code = 'INVALID_ISSUE_KEY';
  }
}

/**
 * Normalized upstream failure carrying CONTRACT.md section 8 source-error fields.
 */
export class JiraAdapterError extends Error {
  constructor({ kind, message, retryable, statusCode = null }) {
    super(message);
    this.name = 'JiraAdapterError';
    this.source = 'jira';
    this.kind = VALID_SOURCE_ERROR_KINDS.has(kind) ? kind : 'upstream_error';
    this.retryable = Boolean(retryable);
    this.statusCode = statusCode;
  }

  toSourceError() {
    return {
      source: this.source,
      kind: this.kind,
      message: this.message,
      retryable: this.retryable,
    };
  }
}

/**
 * Returns true if the input matches a safe Jira issue key format.
 */
export function isValidIssueKey(value) {
  if (typeof value !== 'string') {
    return false;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= MAX_ISSUE_KEY_LENGTH && ISSUE_KEY_PATTERN.test(trimmed);
}

/**
 * Validates and normalizes a Jira issue key to uppercase (e.g. "proj-142" -> "PROJ-142").
 * Throws InvalidIssueKeyError on missing or malformed values.
 */
export function normalizeIssueKey(value) {
  if (!isValidIssueKey(value)) {
    throw new InvalidIssueKeyError();
  }
  return value.trim().toUpperCase();
}

/**
 * Normalizes Jira Cloud statusCategory keys into CONTRACT.md section 4.1 categories:
 * "todo" | "indeterminate" | "done" | "unknown".
 */
function normalizeStatusCategory(rawCategoryKey) {
  if (typeof rawCategoryKey !== 'string') {
    return 'unknown';
  }
  const normalized = rawCategoryKey.trim().toLowerCase();
  if (normalized === 'new' || normalized === 'todo' || normalized === 'to do') {
    return 'todo';
  }
  if (
    normalized === 'indeterminate' ||
    normalized === 'in progress' ||
    normalized === 'in_progress'
  ) {
    return 'indeterminate';
  }
  if (normalized === 'done') {
    return 'done';
  }
  return 'unknown';
}

/**
 * Normalizes a Jira timestamp string (e.g. "2026-12-19T08:53:46.807-0500") to a
 * strict UTC ISO-8601 string ending in "Z" as expected by CONTRACT.md v1.1 and
 * the core engine's `isIsoUtc()` check. Returns null if missing or invalid.
 */
function normalizeIsoUtc(value) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    return null;
  }
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) {
    return null;
  }
  return new Date(parsed).toISOString();
}

/**
 * Builds the human-facing Jira browse URL from the REST response `self` URL origin.
 * Returns null if `self` is missing or invalid rather than inventing a host.
 */
function buildIssueUrl(selfUrl, issueKey) {
  if (typeof selfUrl !== 'string' || selfUrl.length === 0) {
    return null;
  }
  try {
    const parsed = new URL(selfUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    return `${parsed.origin}/browse/${issueKey}`;
  } catch {
    return null;
  }
}

/**
 * Minimal ADF-to-plain-text converter used solely for normalizing Jira v3 comment bodies
 * into the string shape defined by CONTRACT.md section 4.1.
 * (Acceptance-criteria ADF parsing for issue descriptions belongs to Person B's core.)
 */
function extractCommentPlainText(body) {
  if (body === null || body === undefined) {
    return '';
  }
  if (typeof body === 'string') {
    return body;
  }
  if (typeof body !== 'object') {
    return '';
  }

  function walk(node, depth) {
    if (!node || typeof node !== 'object' || depth > MAX_ADF_DEPTH) {
      return '';
    }
    if (node.type === 'text' && typeof node.text === 'string') {
      return node.text;
    }
    if (node.type === 'hardBreak') {
      return '\n';
    }
    if (node.type === 'mention' && typeof node.attrs?.text === 'string') {
      return node.attrs.text;
    }
    if (node.type === 'emoji' && typeof node.attrs?.text === 'string') {
      return node.attrs.text;
    }
    if (node.type === 'inlineCard' && typeof node.attrs?.url === 'string') {
      return node.attrs.url;
    }
    if (!Array.isArray(node.content)) {
      return '';
    }

    const parts = node.content.map((child) => walk(child, depth + 1));
    if (
      node.type === 'doc' ||
      node.type === 'bulletList' ||
      node.type === 'orderedList' ||
      node.type === 'taskList'
    ) {
      return parts.filter((part) => part.length > 0).join('\n');
    }
    return parts.join('');
  }

  return walk(body, 0).trim();
}

/**
 * Maps an HTTP error status code to a safe JiraAdapterError without exposing response
 * bodies, headers, tokens, or account identifiers.
 */
function createHttpError(status, resourceLabel) {
  if (status === 404) {
    return new JiraAdapterError({
      kind: 'not_found',
      message: `Jira ${resourceLabel} was not found or is not accessible to the current user.`,
      retryable: false,
      statusCode: status,
    });
  }
  if (status === 401 || status === 403) {
    return new JiraAdapterError({
      kind: 'forbidden',
      message: `Insufficient permissions to read Jira ${resourceLabel}.`,
      retryable: false,
      statusCode: status,
    });
  }
  if (status === 429) {
    return new JiraAdapterError({
      kind: 'rate_limited',
      message: `Jira API rate limit exceeded while reading ${resourceLabel}.`,
      retryable: true,
      statusCode: status,
    });
  }
  if (status >= 500 && status <= 599) {
    return new JiraAdapterError({
      kind: 'upstream_error',
      message: `Jira API returned a server error (HTTP ${status}) while reading ${resourceLabel}.`,
      retryable: true,
      statusCode: status,
    });
  }
  return new JiraAdapterError({
    kind: 'upstream_error',
    message: `Jira API request failed (HTTP ${status}) while reading ${resourceLabel}.`,
    retryable: false,
    statusCode: status,
  });
}

/**
 * Default Forge `asUser().requestJira(...)` caller.
 */
function defaultRequestJira(path, options) {
  return api.asUser().requestJira(path, options);
}

/**
 * Creates a read-only Jira adapter conforming to CONTRACT.md section 4.1.
 *
 * @param {object} [options]
 * @param {Function} [options.requestJira] - Optional injected requestJira function for testing.
 * @param {Function} [options.routeFn] - Optional injected Forge `route` tag for testing.
 */
export function createJiraAdapter({
  requestJira = defaultRequestJira,
  routeFn = route,
} = {}) {
  async function getJson(path, resourceLabel) {
    let response;
    try {
      response = await requestJira(path, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
        },
      });
    } catch {
      throw new JiraAdapterError({
        kind: 'unreachable',
        message: `Unable to reach Jira API while reading ${resourceLabel}.`,
        retryable: true,
      });
    }

    if (!response || typeof response.ok !== 'boolean') {
      throw new JiraAdapterError({
        kind: 'upstream_error',
        message: `Jira API returned an invalid response while reading ${resourceLabel}.`,
        retryable: false,
      });
    }

    if (!response.ok) {
      throw createHttpError(response.status, resourceLabel);
    }

    try {
      return await response.json();
    } catch {
      throw new JiraAdapterError({
        kind: 'upstream_error',
        message: `Jira API returned malformed JSON while reading ${resourceLabel}.`,
        retryable: false,
        statusCode: response.status,
      });
    }
  }

  return {
    /**
     * Fetches core issue metadata and preserves the raw ADF description for the core engine.
     * Endpoint: GET /rest/api/3/issue/{issueKey}?fields=summary,description,status
     */
    async getIssue(issueKey) {
      const normalizedKey = normalizeIssueKey(issueKey);
      const data = await getJson(
        routeFn`/rest/api/3/issue/${normalizedKey}?fields=summary,description,status`,
        `issue ${normalizedKey}`
      );

      if (!data || typeof data !== 'object' || typeof data.key !== 'string') {
        throw new JiraAdapterError({
          kind: 'upstream_error',
          message: `Jira API returned unexpected issue data for ${normalizedKey}.`,
          retryable: false,
        });
      }

      const fields = data.fields && typeof data.fields === 'object' ? data.fields : {};
      const status = fields.status && typeof fields.status === 'object' ? fields.status : {};
      const statusCategory =
        status.statusCategory && typeof status.statusCategory === 'object'
          ? status.statusCategory
          : {};

      const description =
        fields.description && typeof fields.description === 'object' ? fields.description : null;

      return {
        key: data.key,
        url: buildIssueUrl(data.self, data.key),
        summary: typeof fields.summary === 'string' ? fields.summary : null,
        description,
        status: {
          name: typeof status.name === 'string' ? status.name : null,
          category: normalizeStatusCategory(statusCategory.key),
        },
      };
    },

    /**
     * Fetches remote issue links (such as linked GitHub pull requests).
     * Endpoint: GET /rest/api/3/issue/{issueKey}/remotelink
     */
    async getRemoteLinks(issueKey) {
      const normalizedKey = normalizeIssueKey(issueKey);
      const data = await getJson(
        routeFn`/rest/api/3/issue/${normalizedKey}/remotelink`,
        `remote links for ${normalizedKey}`
      );

      if (!Array.isArray(data)) {
        throw new JiraAdapterError({
          kind: 'upstream_error',
          message: `Jira API returned unexpected remote links data for ${normalizedKey}.`,
          retryable: false,
        });
      }

      return data
        .filter((link) => link && typeof link === 'object')
        .map((link) => {
          const obj = link.object && typeof link.object === 'object' ? link.object : {};
          return {
            id: link.id !== null && link.id !== undefined ? String(link.id) : null,
            url: typeof obj.url === 'string' ? obj.url : null,
            title: typeof obj.title === 'string' ? obj.title : null,
            relationship: typeof link.relationship === 'string' ? link.relationship : null,
          };
        });
    },

    /**
     * Fetches up to 100 comments ordered by creation timestamp (MVP single-page cap).
     * Uses author displayName only (no accountId or emailAddress).
     * Endpoint: GET /rest/api/3/issue/{issueKey}/comment?orderBy=created&maxResults=100
     */
    async getComments(issueKey) {
      const normalizedKey = normalizeIssueKey(issueKey);
      const data = await getJson(
        routeFn`/rest/api/3/issue/${normalizedKey}/comment?orderBy=created&maxResults=${MAX_COMMENTS_PAGE_SIZE}`,
        `comments for ${normalizedKey}`
      );

      const comments = data && typeof data === 'object' && Array.isArray(data.comments)
        ? data.comments
        : null;

      if (!comments) {
        throw new JiraAdapterError({
          kind: 'upstream_error',
          message: `Jira API returned unexpected comments data for ${normalizedKey}.`,
          retryable: false,
        });
      }

      return comments
        .filter((comment) => comment && typeof comment === 'object')
        .map((comment) => {
          const author =
            comment.author && typeof comment.author === 'object' ? comment.author : {};
          return {
            id: comment.id !== null && comment.id !== undefined ? String(comment.id) : null,
            body: extractCommentPlainText(comment.body),
            createdAt: normalizeIsoUtc(comment.created),
            author: typeof author.displayName === 'string' ? author.displayName : null,
          };
        });
    },
  };
}
