/**
 * Pure helper utilities for converting Jira Atlassian Document Format (ADF)
 * nodes into plain text and extracting Acceptance Criteria items.
 *
 * This module intentionally has zero external dependencies, no Forge API calls,
 * no network requests, and no filesystem access so it can be unit-tested
 * directly with Node.js and reused safely from any Forge resolver.
 */

// Maximum ADF nesting depth walked by adfToText and extractCriteria.
// Beyond this depth we stop descending safely without throwing.
const MAX_ADF_DEPTH = 50;

// Supported ADF node types per CONTRACT.md §5 and Day 1 specification.
// Any other node type is ignored cleanly without crashing.
const SUPPORTED_LIST_TYPES = new Set(['bulletList', 'orderedList', 'taskList']);

// D7 marker patterns:
// 1. A heading whose text matches /acceptance criteria/i.
// 2. A paragraph whose text starts with "AC:" (case-insensitive, leading whitespace allowed).
const HEADING_MARKER_PATTERN = /acceptance criteria/i;
const PARAGRAPH_AC_MARKER_PATTERN = /^\s*ac:/i;

/**
 * Checks whether a value is a non-null plain object (ADF nodes are objects).
 *
 * @param {unknown} value - Value to inspect.
 * @returns {boolean} True when value is a usable object.
 */
function isAdfNode(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Safely returns the child nodes array for an ADF node.
 * Returns an empty array if the node has no valid `content` array.
 *
 * @param {object} node - ADF node to inspect.
 * @returns {Array<object>} Child nodes (possibly empty).
 */
function getChildNodes(node) {
  if (!isAdfNode(node) || !Array.isArray(node.content)) {
    return [];
  }
  return node.content;
}

/**
 * Extracts inline text from a node's children (for example, inside a paragraph
 * or heading). Only handles `text` (ignoring marks) and `hardBreak` inline
 * nodes; any other inline node type is ignored. Respects `MAX_ADF_DEPTH`.
 *
 * @param {Array<object>} nodes - Inline ADF child nodes.
 * @param {number} [depth=0] - Current traversal depth.
 * @returns {string} Combined inline text.
 */
function extractInlineText(nodes, depth = 0) {
  if (depth > MAX_ADF_DEPTH || !Array.isArray(nodes)) {
    return '';
  }

  let result = '';

  for (const child of nodes) {
    if (!isAdfNode(child)) {
      continue;
    }

    if (child.type === 'text') {
      if (typeof child.text === 'string') {
        result += child.text;
      }
      continue;
    }

    if (child.type === 'hardBreak') {
      result += '\n';
    }
    // Any other inline node type is ignored per the Day 1 ADF node specification.
  }

  return result;
}

/**
 * Renders a bullet list, ordered list, or task list into indented plain text
 * lines. Supports nested lists inside list items and task items.
 *
 * @param {object} listNode - ADF list node (`bulletList`, `orderedList`, or `taskList`).
 * @param {number} depth - Current nesting depth (0 for top-level lists).
 * @returns {string} Formatted multi-line text for the list.
 */
function renderListToText(listNode, listLevel, adfDepth = 0) {
  if (adfDepth > MAX_ADF_DEPTH) {
    return '';
  }

  const items = getChildNodes(listNode);
  const lines = [];
  const indent = '  '.repeat(listLevel);

  // Ordered lists in ADF may optionally specify a starting number via attrs.order.
  const startOrder =
    isAdfNode(listNode.attrs) && Number.isInteger(listNode.attrs.order) && listNode.attrs.order > 0
      ? listNode.attrs.order
      : 1;

  let itemNumber = startOrder;

  for (const item of items) {
    if (!isAdfNode(item)) {
      continue;
    }

    if (item.type === 'listItem') {
      const marker = listNode.type === 'orderedList' ? `${itemNumber}. ` : '- ';
      if (listNode.type === 'orderedList') {
        itemNumber += 1;
      }

      const itemLines = renderListItemToLines(item, listLevel, adfDepth + 1);
      if (itemLines.length > 0) {
        // Attach the bullet/number marker to the first line of the item and
        // keep any subsequent lines aligned cleanly below it.
        lines.push(`${indent}${marker}${itemLines[0]}`);
        for (let i = 1; i < itemLines.length; i += 1) {
          lines.push(itemLines[i]);
        }
      }
      continue;
    }

    if (item.type === 'taskItem') {
      const isDone = isAdfNode(item.attrs) && item.attrs.state === 'DONE';
      const marker = isDone ? '[x] ' : '[ ] ';
      const text = extractInlineText(getChildNodes(item), adfDepth + 1).trim();
      if (text.length > 0) {
        lines.push(`${indent}${marker}${text}`);
      }
      continue;
    }

    // Handle a nested list appearing directly inside a list without a wrapper.
    if (isListNode(item)) {
      const nested = renderListToText(item, listLevel + 1, adfDepth + 1);
      if (nested.length > 0) {
        lines.push(nested);
      }
    }
    // Any other node inside a list is ignored.
  }

  return lines.join('\n');
}

/**
 * Renders the child blocks of a `listItem` into lines: the item's own text
 * blocks plus any nested lists rendered at `listLevel + 1`.
 *
 * @param {object} listItemNode - ADF `listItem` node.
 * @param {number} listLevel - Nesting depth of the parent list.
 * @param {number} [adfDepth=0] - Absolute ADF traversal depth.
 * @returns {Array<string>} Rendered lines belonging to this list item.
 */
function renderListItemToLines(listItemNode, listLevel, adfDepth = 0) {
  if (adfDepth > MAX_ADF_DEPTH) {
    return [];
  }

  const children = getChildNodes(listItemNode);
  const lines = [];
  const continuationIndent = '  '.repeat(listLevel + 1);

  for (const child of children) {
    if (!isAdfNode(child)) {
      continue;
    }

    if (isListNode(child)) {
      const nestedText = renderListToText(child, listLevel + 1, adfDepth + 1);
      if (nestedText.length > 0) {
        lines.push(nestedText);
      }
      continue;
    }

    const blockText = renderNodeToText(child, listLevel + 1, adfDepth + 1);
    if (blockText.length > 0) {
      if (lines.length === 0) {
        // First line will receive the parent item's bullet/number marker.
        lines.push(blockText);
      } else {
        // Extra paragraphs inside the same list item stay indented beneath it.
        lines.push(`${continuationIndent}${blockText}`);
      }
    }
  }

  return lines;
}

/**
 * Checks whether an ADF node is one of the supported list container types.
 *
 * @param {object} node - ADF node to check.
 * @returns {boolean} True for `bulletList`, `orderedList`, or `taskList`.
 */
function isListNode(node) {
  return isAdfNode(node) && SUPPORTED_LIST_TYPES.has(node.type);
}

/**
 * Renders a single ADF node into plain text. Handles `doc`, `paragraph`,
 * `heading`, `bulletList`, `orderedList`, `listItem`, `taskList`, `taskItem`,
 * `text`, and `hardBreak`; ignores any other node type safely.
 *
 * @param {object} node - ADF node to render.
 * @param {number} [listLevel=0] - Current list nesting level.
 * @param {number} [adfDepth=0] - Current absolute ADF traversal depth.
 * @returns {string} Plain text representation of the node.
 */
function renderNodeToText(node, listLevel = 0, adfDepth = 0) {
  if (adfDepth > MAX_ADF_DEPTH || !isAdfNode(node)) {
    return '';
  }

  switch (node.type) {
    case 'doc': {
      const blocks = [];
      for (const child of getChildNodes(node)) {
        const text = renderNodeToText(child, listLevel, adfDepth + 1);
        if (text.length > 0) {
          blocks.push(text);
        }
      }
      return blocks.join('\n\n');
    }

    case 'paragraph':
    case 'heading': {
      return extractInlineText(getChildNodes(node), adfDepth + 1).trim();
    }

    case 'bulletList':
    case 'orderedList':
    case 'taskList': {
      return renderListToText(node, listLevel, adfDepth);
    }

    case 'listItem': {
      return renderListItemToLines(node, listLevel, adfDepth).join('\n');
    }

    case 'taskItem': {
      const isDone = isAdfNode(node.attrs) && node.attrs.state === 'DONE';
      const marker = isDone ? '[x] ' : '[ ] ';
      const text = extractInlineText(getChildNodes(node), adfDepth + 1).trim();
      return text.length > 0 ? `${marker}${text}` : '';
    }

    case 'text': {
      return typeof node.text === 'string' ? node.text : '';
    }

    case 'hardBreak': {
      return '\n';
    }

    default: {
      // Unsupported node types are ignored without crashing.
      return '';
    }
  }
}

/**
 * Converts Atlassian Document Format (ADF) content into readable plain text.
 *
 * Safely handles null, undefined, empty, and malformed inputs as well as
 * unknown ADF node types. Paragraphs and top-level blocks are separated by
 * blank lines (`\n\n`).
 *
 * @param {object|null|undefined} adf - Root ADF document or node.
 * @returns {string} Readable plain text (empty string when nothing is extractable).
 */
export function adfToText(adf) {
  if (!isAdfNode(adf)) {
    return '';
  }

  return renderNodeToText(adf, 0).trim();
}

/**
 * Renders nested list items belonging to a parent criterion (Decision D5).
 * Each nested line is indented by two spaces per nesting level and prefixed
 * with "- ", regardless of whether the nested list is bullet, ordered, or task.
 *
 * @param {object} listNode - Nested ADF list node (`bulletList`, `orderedList`, or `taskList`).
 * @param {number} nestedLevel - Nesting level (>= 1) relative to parent criterion.
 * @param {number} adfDepth - Absolute ADF traversal depth for MAX_ADF_DEPTH guard.
 * @returns {Array<string>} Formatted nested lines.
 */
function renderNestedCriteriaLines(listNode, nestedLevel, adfDepth) {
  if (adfDepth > MAX_ADF_DEPTH || !isListNode(listNode)) {
    return [];
  }

  const lines = [];
  const prefix = `${'  '.repeat(nestedLevel)}- `;

  for (const item of getChildNodes(listNode)) {
    if (!isAdfNode(item)) {
      continue;
    }

    if (item.type === 'taskItem') {
      const text = extractInlineText(getChildNodes(item), adfDepth + 1).trim();
      if (text.length > 0) {
        lines.push(`${prefix}${text}`);
      }
      continue;
    }

    if (item.type === 'listItem') {
      const ownParts = [];
      const childLists = [];

      for (const child of getChildNodes(item)) {
        if (!isAdfNode(child)) {
          continue;
        }
        if (isListNode(child)) {
          childLists.push(child);
        } else if (child.type === 'paragraph' || child.type === 'heading') {
          const text = extractInlineText(getChildNodes(child), adfDepth + 2).trim();
          if (text.length > 0) {
            ownParts.push(text);
          }
        } else if (child.type === 'text') {
          const text = typeof child.text === 'string' ? child.text.trim() : '';
          if (text.length > 0) {
            ownParts.push(text);
          }
        }
      }

      const ownText = ownParts.join('\n').trim();
      if (ownText.length > 0) {
        lines.push(`${prefix}${ownText}`);
      }

      for (const childList of childLists) {
        lines.push(
          ...renderNestedCriteriaLines(childList, nestedLevel + 1, adfDepth + 2)
        );
      }
      continue;
    }

    if (isListNode(item)) {
      lines.push(...renderNestedCriteriaLines(item, nestedLevel + 1, adfDepth + 1));
    }
  }

  return lines;
}

/**
 * Formats a single top-level `listItem` into one criterion string, keeping any
 * nested list items attached beneath it using Decision D5 formatting.
 *
 * @param {object} listItemNode - Top-level ADF `listItem` node.
 * @param {number} adfDepth - Absolute ADF traversal depth.
 * @returns {string} Combined criterion text (or empty string if empty).
 */
function formatTopLevelListItem(listItemNode, adfDepth) {
  if (adfDepth > MAX_ADF_DEPTH || !isAdfNode(listItemNode)) {
    return '';
  }

  const ownParts = [];
  const nestedLines = [];

  for (const child of getChildNodes(listItemNode)) {
    if (!isAdfNode(child)) {
      continue;
    }

    if (isListNode(child)) {
      nestedLines.push(...renderNestedCriteriaLines(child, 1, adfDepth + 1));
    } else if (child.type === 'paragraph' || child.type === 'heading') {
      const text = extractInlineText(getChildNodes(child), adfDepth + 2).trim();
      if (text.length > 0) {
        ownParts.push(text);
      }
    } else if (child.type === 'text') {
      const text = typeof child.text === 'string' ? child.text.trim() : '';
      if (text.length > 0) {
        ownParts.push(text);
      }
    }
    // Other node types inside listItem are ignored.
  }

  const ownText = ownParts.join('\n').trim();
  if (ownText.length === 0 && nestedLines.length === 0) {
    return '';
  }

  if (ownText.length === 0) {
    return nestedLines.join('\n').trim();
  }

  if (nestedLines.length === 0) {
    return ownText;
  }

  return `${ownText}\n${nestedLines.join('\n')}`.trim();
}

/**
 * Adds a criterion string if non-empty and not an exact duplicate, preserving
 * first-occurrence order.
 *
 * @param {string} text - Candidate criterion text.
 * @param {Array<string>} criteria - Accumulator array.
 * @param {Set<string>} seen - Set of already-recorded criteria.
 */
function addCriterionIfUnique(text, criteria, seen) {
  if (typeof text !== 'string') {
    return;
  }
  const trimmed = text.trim();
  if (trimmed.length === 0 || seen.has(trimmed)) {
    return;
  }
  seen.add(trimmed);
  criteria.push(trimmed);
}

/**
 * Collects criterion strings from a top-level list node (`bulletList`,
 * `orderedList`, or `taskList`). Both `TODO` and `DONE` task items are
 * extracted without inferring completion from `attrs.state` (D6).
 *
 * @param {object} listNode - ADF list node to traverse.
 * @param {Array<string>} criteria - Accumulator array of extracted strings.
 * @param {Set<string>} seen - Deduplication set.
 * @param {number} adfDepth - Current ADF depth.
 */
function collectCriteriaFromList(listNode, criteria, seen, adfDepth) {
  if (adfDepth > MAX_ADF_DEPTH || !isListNode(listNode)) {
    return;
  }

  for (const item of getChildNodes(listNode)) {
    if (!isAdfNode(item)) {
      continue;
    }

    if (item.type === 'taskItem') {
      const text = extractInlineText(getChildNodes(item), adfDepth + 1).trim();
      addCriterionIfUnique(text, criteria, seen);
      continue;
    }

    if (item.type === 'listItem') {
      const text = formatTopLevelListItem(item, adfDepth + 1);
      addCriterionIfUnique(text, criteria, seen);
      continue;
    }

    if (isListNode(item)) {
      collectCriteriaFromList(item, criteria, seen, adfDepth + 1);
    }
  }
}

/**
 * Extracts acceptance criteria strings from a Jira ADF description.
 *
 * Rules (CONTRACT.md §5 and Decisions D5, D6, D7):
 * - Marker is a heading matching /acceptance criteria/i, or a paragraph whose
 *   text starts with "AC:" (case-insensitive, leading whitespace allowed).
 * - Criteria come only from bulletList, orderedList, and taskList nodes
 *   following the marker and before the next heading.
 * - The "AC:" paragraph itself is never a criterion; text on that line is ignored.
 * - Plain-text "[ ]" or "[x]" lines inside paragraphs are NOT criteria (D6).
 * - Both TODO and DONE taskItems count as criteria; state never implies completion.
 * - Nested list items belong to their parent criterion (D5).
 * - Walks nested content up to MAX_ADF_DEPTH (50) and stops cleanly beyond it.
 * - Trims each criterion, drops empty items, removes exact duplicates (keeping
 *   first occurrence), and preserves order and original wording.
 *
 * @param {object|null|undefined} descriptionAdf - Jira issue description in ADF format.
 * @returns {Array<string>} Extracted acceptance criterion strings.
 */
export function extractCriteria(descriptionAdf) {
  if (!isAdfNode(descriptionAdf)) {
    return [];
  }

  // Reject malformed non-doc objects whose explicit type is not 'doc'.
  if (descriptionAdf.type !== undefined && descriptionAdf.type !== 'doc') {
    return [];
  }

  const topLevelNodes = getChildNodes(descriptionAdf);
  if (topLevelNodes.length === 0) {
    return [];
  }

  const criteria = [];
  const seen = new Set();
  let inAcceptanceCriteriaSection = false;

  for (const node of topLevelNodes) {
    if (!isAdfNode(node)) {
      continue;
    }

    if (node.type === 'heading') {
      if (inAcceptanceCriteriaSection) {
        // Reached the next heading; stop collecting immediately (D7).
        break;
      }

      const headingText = extractInlineText(getChildNodes(node), 2);
      if (HEADING_MARKER_PATTERN.test(headingText)) {
        inAcceptanceCriteriaSection = true;
      }
      continue;
    }

    if (!inAcceptanceCriteriaSection) {
      if (node.type === 'paragraph') {
        const paragraphText = extractInlineText(getChildNodes(node), 2);
        if (PARAGRAPH_AC_MARKER_PATTERN.test(paragraphText)) {
          inAcceptanceCriteriaSection = true;
        }
      }
      continue;
    }

    if (isListNode(node)) {
      collectCriteriaFromList(node, criteria, seen, 1);
    }
    // Paragraphs (including plain-text "[ ] ..." lines) and unsupported nodes
    // inside the AC section are ignored per D6 and D7.
  }

  return criteria;
}
