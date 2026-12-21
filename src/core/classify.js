/**
 * Pure deterministic criterion classifier for AgentAudit (CONTRACT.md §9).
 *
 * Maps a single acceptance criterion string to one of the four canonical
 * criterion types in strict precedence order:
 *   1. 'ci_pass'
 *   2. 'test_coverage'
 *   3. 'delivery'
 *   4. 'behavioural' (default fallback; canonical British spelling with "u")
 *
 * Zero external dependencies, zero Forge imports, zero network/FS access.
 * Classification never states or implies that a requirement is satisfied.
 */

export const CRITERION_TYPES = Object.freeze([
  'ci_pass',
  'test_coverage',
  'delivery',
  'behavioural',
]);

// Ambiguous everyday prose idioms where a keyword like "build", "passing",
// "green", or "release" refers to product behaviour rather than CI/delivery.
const AMBIGUOUS_CI_FALSE_POSITIVES = [
  /^\s*build\s+(?:a|an|the)\s+/i,
  /\bpassing\s+(?:invalid|valid|empty|null|bad|wrong|malformed|extra|missing)\b/i,
  /\bgreen\s+(?:badge|button|icon|banner|text|dot|border|check(?:mark)?|status\s+dot)\b/i,
];

const AMBIGUOUS_DELIVERY_FALSE_POSITIVES = [
  /\brelease\s+notes\b/i,
  /\bmerge\s+(?:duplicate|duplicates|contacts?|accounts?|profiles?|cells?)\b/i,
];

// Precedence-ordered rules matching CONTRACT.md §9.
// All patterns use word boundaries so e.g. "spec" never matches "specific".
const CLASSIFICATION_RULES = [
  {
    type: 'ci_pass',
    ignoreIf: AMBIGUOUS_CI_FALSE_POSITIVES,
    patterns: [
      /\bci\b/i,
      /\bpipeline\b/i,
      /\btests?\s+pass(?:es|ing)?\b/i,
      /\b(?:ci|pipeline|build|checks?|status\s+checks?|workflow|tests?)\s+(?:is|are|must\s+be|remain(?:s)?)\s+(?:passing|green)\b/i,
      /\b(?:passing|green)\s+(?:ci|pipeline|build|checks?|tests?|status)\b/i,
      /\bbuild\s+(?:must\s+)?(?:pass(?:es|ed|ing)?|succeed(?:s|ed|ing)?|is\s+green|green|without\s+errors?)\b/i,
      /\b(?:ci|pr|status)\s+build\b/i,
      /\bno\s+build\s+errors?\b/i,
      /\ball\s+checks\s+(?:pass(?:ed|ing)?|succeed(?:ed)?)\b/i,
    ],
  },
  {
    type: 'test_coverage',
    ignoreIf: [],
    patterns: [
      /\bcoverage\b/i,
      /\be2e\b/i,
      /\bend[\s-]to[\s-]end\s+tests?\b/i,
      /\bunit[\s-]+tests?\b/i,
      /\bunit\s+(?:coverage|specs?|suite)\b/i,
      /\bspecs?\b/i,
      /\b(?:integration|automated|regression|smoke)\s+tests?\b/i,
      /\btest\s+(?:coverage|suite|files?|cases?|plan|report)\b/i,
      /\b(?:add|write|include|create|update|maintain)(?:s|d|ing)?\s+(?:a\s+|an\s+|the\s+)?tests?\b/i,
      /\btests?\s+(?:are\s+|must\s+be\s+)?(?:added|written|included|updated|cover(?:s|ed|ing)?)\b/i,
      /\bcovered\s+by\s+tests?\b/i,
    ],
  },
  {
    type: 'delivery',
    ignoreIf: AMBIGUOUS_DELIVERY_FALSE_POSITIVES,
    patterns: [
      /\bmerged\b/i,
      /\bmerge\s+(?:the\s+|this\s+)?(?:pr|pull\s+request|branch|code|changes?|fix|feature)\b/i,
      /\bmerge\s+(?:to|into)\s+\w+/i,
      /\b(?:pr|pull\s+request|branch|code|changes?)\s+(?:is\s+|must\s+)?merge\b/i,
      /\bready\s+to\s+merge\b/i,
      /\bdeploy(?:ed|s|ing|ment)?\b/i,
      /\breleas(?:e|ed)\b/i,
      /\bship(?:ped)?\b/i,
    ],
  },
];

/**
 * Deterministically classifies a single acceptance criterion string into one
 * of the four canonical criterion types.
 *
 * Throws TypeError for non-string inputs (programmer error).
 * Returns 'behavioural' for empty/whitespace-only strings and as the fallback
 * when no technical or delivery rule safely matches.
 *
 * @param {string} text - Raw criterion text.
 * @returns {'ci_pass' | 'test_coverage' | 'delivery' | 'behavioural'} Canonical type.
 */
export function classifyCriterion(text) {
  if (typeof text !== 'string') {
    throw new TypeError('classifyCriterion requires a string.');
  }

  const trimmed = text.trim();
  if (trimmed.length === 0) {
    return 'behavioural';
  }

  for (const rule of CLASSIFICATION_RULES) {
    const isSuppressed = rule.ignoreIf.some((pattern) => pattern.test(trimmed));
    if (isSuppressed) {
      continue;
    }

    for (const pattern of rule.patterns) {
      if (pattern.test(trimmed)) {
        return rule.type;
      }
    }
  }

  return 'behavioural';
}
