/**
 * Pure Atlassian Document Format (ADF) conversion and acceptance-criteria extraction.
 * Implements CONTRACT.md v1.0 section 5.
 *
 * Supported MVP format:
 * - A heading containing "Acceptance Criteria" (case-insensitive) or "AC:" alias.
 * - bulletList, orderedList, or taskList items following that heading until the next heading.
 * - Nested list items remain associated with their parent criterion.
 * - Tables, prose-only paragraphs, attachments, and custom fields are intentionally ignored.
 */

const MAX_ADF_DEPTH = 30;
const CRITERIA_HEADING_PATTERN = /(acceptance\s+criteria|\bac\s*:)/i;
const LIST_NODE_TYPES = new Set(['bulletList', 'orderedList', 'taskList']);
const LIST_ITEM_TYPES = new Set(['listItem', 'taskItem']);

/**
 * Converts an inline/block ADF node to plain text while preserving line structure.
 *
 * @param {object|string|null|undefined} node
 * @param {number} [depth=0]
 * @returns {string}
 */
export function adfToPlainText(node, depth = 0) {
  if (node === null || node === undefined) {
    return '';
  }
  if (typeof node === 'string') {
    return node;
  }
  if (typeof node !== 'object' || depth > MAX_ADF_DEPTH) {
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

  if (LIST_NODE_TYPES.has(node.type)) {
    return node.content
      .map((child) => extractListItemText(child, depth + 1))
      .filter((text) => text.length > 0)
      .join('\n');
  }

  const parts = node.content.map((child) => adfToPlainText(child, depth + 1));

  if (
    node.type === 'doc' ||
    node.type === 'blockquote' ||
    node.type === 'expand' ||
    node.type === 'nestedExpand'
  ) {
    return parts.filter((part) => part.trim().length > 0).join('\n');
  }

  return parts.join('');
}

/**
 * Extracts a single list item's text while keeping nested list items attached
 * underneath their parent criterion.
 */
function extractListItemText(itemNode, depth) {
  if (!itemNode || typeof itemNode !== 'object' || depth > MAX_ADF_DEPTH) {
    return '';
  }
  if (!Array.isArray(itemNode.content)) {
    return '';
  }

  // Handle taskItem nodes whose inline text can sit directly in `content`.
  if (itemNode.type === 'taskItem') {
    return itemNode.content
      .map((child) => adfToPlainText(child, depth + 1))
      .join('')
      .trim();
  }

  const lines = [];
  for (const child of itemNode.content) {
    if (!child || typeof child !== 'object') {
      continue;
    }
    if (LIST_NODE_TYPES.has(child.type)) {
      const nested = extractNestedListLines(child, depth + 1);
      for (const nestedLine of nested) {
        lines.push(`  - ${nestedLine}`);
      }
    } else {
      const text = adfToPlainText(child, depth + 1).trim();
      if (text.length > 0) {
        lines.push(text);
      }
    }
  }
  return lines.join('\n').trim();
}

function extractNestedListLines(listNode, depth) {
  if (!listNode || !Array.isArray(listNode.content) || depth > MAX_ADF_DEPTH) {
    return [];
  }
  const lines = [];
  for (const item of listNode.content) {
    const text = extractListItemText(item, depth + 1);
    if (text.length > 0) {
      lines.push(text);
    }
  }
  return lines;
}

/**
 * Extracts acceptance criteria items from a Jira ADF description document.
 *
 * @param {object|null|undefined} descriptionAdf
 * @returns {string[]} Array of original criterion strings (empty when none match).
 */
export function extractCriteria(descriptionAdf) {
  if (
    !descriptionAdf ||
    typeof descriptionAdf !== 'object' ||
    !Array.isArray(descriptionAdf.content)
  ) {
    return [];
  }

  const criteria = [];
  let inCriteriaSection = false;

  for (const block of descriptionAdf.content) {
    if (!block || typeof block !== 'object') {
      continue;
    }

    if (block.type === 'heading') {
      const headingText = adfToPlainText(block).trim();
      if (CRITERIA_HEADING_PATTERN.test(headingText)) {
        inCriteriaSection = true;
      } else if (inCriteriaSection) {
        // Stop collecting once the next heading begins.
        inCriteriaSection = false;
      }
      continue;
    }

    if (!inCriteriaSection) {
      continue;
    }

    // Only list blocks following the Acceptance Criteria heading are supported in MVP.
    if (LIST_NODE_TYPES.has(block.type) && Array.isArray(block.content)) {
      for (const item of block.content) {
        if (!item || typeof item !== 'object' || !LIST_ITEM_TYPES.has(item.type)) {
          continue;
        }
        const text = extractListItemText(item, 1);
        if (text.length > 0) {
          criteria.push(text);
        }
      }
    }
  }

  return criteria;
}
