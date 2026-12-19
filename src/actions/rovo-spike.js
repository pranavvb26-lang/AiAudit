/**
 * Temporary S1 diagnostic spike handler for the `agentaudit-rovo-spike` Rovo action.
 *
 * Purpose:
 * - Confirm the end-to-end Rovo agent -> Forge action -> Forge function roundtrip.
 * - Inspect the supplied `issueKey` input and check whether Jira issue context is
 *   forwarded inside `payload.context`.
 * - Log sanitized payload and context details to Forge logs without leaking account IDs,
 *   tokens, or secrets.
 *
 * Scope guardrails:
 * - Does NOT call Jira or GitHub APIs.
 * - Does NOT calculate or return any audit verdict.
 */

const SENSITIVE_KEY_PATTERN =
  /account|token|secret|authorization|auth|password|cookie|credential|apikey|api_key|bearer|principal|license/i;

/**
 * Recursively copies an object/array while replacing values of sensitive keys
 * (account IDs, tokens, secrets, etc.) with '[REDACTED]'.
 *
 * Depth-limited to avoid runaway recursion or circular references in runtime objects.
 */
function sanitizeForLog(value, depth = 0, seen = new WeakSet()) {
  if (value === null || value === undefined) {
    return value;
  }
  if (typeof value !== 'object') {
    return value;
  }
  if (seen.has(value)) {
    return '[CIRCULAR]';
  }
  if (depth >= 4) {
    return '[MAX_DEPTH]';
  }

  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) => sanitizeForLog(item, depth + 1, seen));
  }

  const sanitized = {};
  for (const [key, entryValue] of Object.entries(value)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      sanitized[key] = '[REDACTED]';
    } else {
      sanitized[key] = sanitizeForLog(entryValue, depth + 1, seen);
    }
  }
  return sanitized;
}

/**
 * Picks only safe, diagnostic keys from an object and sanitizes any nested values.
 */
function pickSafeContextFields(source, allowedKeys) {
  if (!source || typeof source !== 'object') {
    return {};
  }

  const picked = {};
  for (const key of allowedKeys) {
    if (Object.prototype.hasOwnProperty.call(source, key)) {
      picked[key] = sanitizeForLog(source[key]);
    }
  }
  return picked;
}

/**
 * Forge Rovo action entry point referenced by `actions/rovo-spike.handler` in manifest.yml.
 *
 * @param {object} payload - Action inputs plus platform-injected `payload.context`.
 * @param {object} context - Forge function execution metadata.
 * @returns {Promise<object>} Small structured diagnostic confirmation object.
 */
export async function handler(payload, context) {
  const safePayloadObject = payload && typeof payload === 'object' ? payload : {};
  const payloadContext =
    safePayloadObject.context && typeof safePayloadObject.context === 'object'
      ? safePayloadObject.context
      : null;

  // Separate user-supplied inputs from platform-injected `payload.context` for clearer logs.
  const payloadWithoutContext = { ...safePayloadObject };
  delete payloadWithoutContext.context;

  const rawIssueKey = safePayloadObject.issueKey;
  const receivedIssueKey =
    typeof rawIssueKey === 'string' && rawIssueKey.trim().length > 0
      ? rawIssueKey.trim()
      : null;

  // Inspect Jira issue context inside `payload.context` (e.g., payload.context.jira).
  const jiraContext =
    payloadContext && payloadContext.jira && typeof payloadContext.jira === 'object'
      ? payloadContext.jira
      : null;

  const jiraIssueContext = {
    issueKey: typeof jiraContext?.issueKey === 'string' ? jiraContext.issueKey : null,
    issueId:
      typeof jiraContext?.issueId === 'string' || typeof jiraContext?.issueId === 'number'
        ? String(jiraContext.issueId)
        : null,
    projectKey: typeof jiraContext?.projectKey === 'string' ? jiraContext.projectKey : null,
  };

  const jiraContextPresent = Boolean(
    jiraContext &&
      (jiraIssueContext.issueKey || jiraIssueContext.issueId || jiraIssueContext.projectKey)
  );

  const payloadContextKeys = payloadContext ? Object.keys(payloadContext) : [];
  const runtimeContextKeys =
    context && typeof context === 'object' ? Object.keys(context) : [];

  // Log payload without sensitive values or account IDs.
  console.log(
    '[agentaudit-rovo-spike] received payload (sanitized):',
    JSON.stringify(sanitizeForLog(payloadWithoutContext))
  );

  // Log relevant payload.context and runtime context fields separately, omitting account IDs/secrets.
  console.log(
    '[agentaudit-rovo-spike] relevant context fields (sanitized):',
    JSON.stringify({
      payloadContextPresent: Boolean(payloadContext),
      payloadContextKeys: payloadContextKeys.filter((k) => !SENSITIVE_KEY_PATTERN.test(k)),
      payloadContextFields: pickSafeContextFields(payloadContext, [
        'cloudId',
        'moduleKey',
        'product',
        'jira',
        'confluence',
        'extension',
      ]),
      runtimeContextKeys: runtimeContextKeys.filter((k) => !SENSITIVE_KEY_PATTERN.test(k)),
      runtimeContextFields: pickSafeContextFields(context, [
        'cloudId',
        'workspaceId',
        'installContext',
        'moduleKey',
        'functionKey',
        'environmentType',
        'environmentId',
        'extension',
      ]),
    })
  );

  const matchesContextIssueKey =
    receivedIssueKey && jiraIssueContext.issueKey
      ? receivedIssueKey.toUpperCase() === jiraIssueContext.issueKey.toUpperCase()
      : null;

  return {
    spike: 'S1-rovo-action-roundtrip',
    temporary: true,
    notice:
      'Temporary diagnostic spike only. No Jira data was fetched and no audit verdict was calculated.',
    receivedIssueKey,
    issueKeyProvided: Boolean(receivedIssueKey),
    payloadContextPresent: Boolean(payloadContext),
    payloadContextKeys: payloadContextKeys.filter((k) => !SENSITIVE_KEY_PATTERN.test(k)),
    jiraContextPresent,
    jiraIssueContext,
    matchesContextIssueKey,
    timestamp: new Date().toISOString(),
  };
}
