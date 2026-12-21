import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { adfToText, extractCriteria } from '../src/core/criteria.js';

// Load shared ADF fixtures using a URL relative to this test file so the
// suite works regardless of the caller's current working directory.
const fixturesUrl = new URL('./fixtures/acceptance-criteria.json', import.meta.url);
const fixtures = JSON.parse(readFileSync(fixturesUrl, 'utf8'));

describe('adfToText', () => {
  it('converts normal ADF paragraphs and preserves hard breaks cleanly', () => {
    const result = adfToText(fixtures.normalParagraphs);
    assert.equal(result, 'Users need a reliable login flow.\n\nFirst line\nSecond line');
  });

  it('renders nested ordered and bullet lists with indentation', () => {
    const result = adfToText(fixtures.nestedLists);
    assert.equal(
      result,
      [
        'ACCEPTANCE CRITERIA',
        '',
        '1. Export produces a report.',
        '  - Includes timestamp header.',
        '  - Omits empty rows.',
        '2. Download starts immediately.',
      ].join('\n')
    );
  });

  it('handles empty, null, undefined, and non-object ADF input safely', () => {
    assert.equal(adfToText(null), '');
    assert.equal(adfToText(undefined), '');
    assert.equal(adfToText(''), '');
    assert.equal(adfToText({}), '');
    assert.equal(adfToText({ type: 'doc', content: [] }), '');
  });

  it('does not crash on unknown ADF node types', () => {
    const result = adfToText(fixtures.unknownNodes);
    assert.equal(result, 'Acceptance Criteria\n\n- Handle safely.');
  });

  it('renders checkbox task items with their completion state', () => {
    const result = adfToText(fixtures.caseInsensitiveAndCheckbox);
    assert.equal(
      result,
      [
        'acceptance criteria',
        '',
        '[ ] Reset password link expires after 1 hour.',
        '[x] Confirmation email is sent.',
        '',
        '[ ] Audit log records the reset attempt.\nThis plain note is not a criterion.',
      ].join('\n')
    );
  });
});

describe('extractCriteria', () => {
  it('finds the Acceptance Criteria heading, collects multiple criteria, ignores empty items, and stops at the next heading', () => {
    const result = extractCriteria(fixtures.standardAcceptanceCriteria);
    assert.deepEqual(result, [
      'The user can log in successfully.',
      'Invalid credentials display an error.',
    ]);
  });

  it('matches the Acceptance Criteria heading case-insensitively and excludes plain-text paragraph checkboxes per D6', () => {
    const result = extractCriteria(fixtures.caseInsensitiveAndCheckbox);
    assert.deepEqual(result, [
      'Reset password link expires after 1 hour.',
      'Confirmation email is sent.',
    ]);
  });

  it('extracts both TODO and DONE taskItem nodes without inferring completion', () => {
    const adf = {
      version: 1,
      type: 'doc',
      content: [
        {
          type: 'heading',
          attrs: { level: 2 },
          content: [{ type: 'text', text: 'Acceptance Criteria' }],
        },
        {
          type: 'taskList',
          content: [
            {
              type: 'taskItem',
              attrs: { state: 'TODO' },
              content: [{ type: 'text', text: 'Pending task criterion' }],
            },
            {
              type: 'taskItem',
              attrs: { state: 'DONE' },
              content: [{ type: 'text', text: 'Done task criterion' }],
            },
          ],
        },
      ],
    };

    assert.deepEqual(extractCriteria(adf), [
      'Pending task criterion',
      'Done task criterion',
    ]);
  });

  it('keeps nested list items associated with their parent criterion per D5', () => {
    const result = extractCriteria(fixtures.nestedLists);
    assert.deepEqual(result, [
      'Export produces a report.\n  - Includes timestamp header.\n  - Omits empty rows.',
      'Download starts immediately.',
    ]);
  });

  it('supports multi-level nested lists indented by two spaces per level', () => {
    const adf = {
      version: 1,
      type: 'doc',
      content: [
        {
          type: 'heading',
          attrs: { level: 2 },
          content: [{ type: 'text', text: 'Acceptance Criteria' }],
        },
        {
          type: 'bulletList',
          content: [
            {
              type: 'listItem',
              content: [
                {
                  type: 'paragraph',
                  content: [{ type: 'text', text: 'Parent criterion' }],
                },
                {
                  type: 'orderedList',
                  content: [
                    {
                      type: 'listItem',
                      content: [
                        {
                          type: 'paragraph',
                          content: [{ type: 'text', text: 'Child item' }],
                        },
                        {
                          type: 'bulletList',
                          content: [
                            {
                              type: 'listItem',
                              content: [
                                {
                                  type: 'paragraph',
                                  content: [{ type: 'text', text: 'Grandchild item' }],
                                },
                              ],
                            },
                          ],
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };

    assert.deepEqual(extractCriteria(adf), [
      'Parent criterion\n  - Child item\n    - Grandchild item',
    ]);
  });

  it('supports the "AC:" paragraph marker (case-insensitive, leading whitespace) and ignores text on the marker line per D7', () => {
    const adf = {
      version: 1,
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'text', text: '  ac: Ignore inline summary on marker line' }],
        },
        {
          type: 'bulletList',
          content: [
            {
              type: 'listItem',
              content: [
                {
                  type: 'paragraph',
                  content: [{ type: 'text', text: 'First AC item' }],
                },
              ],
            },
            {
              type: 'listItem',
              content: [
                {
                  type: 'paragraph',
                  content: [{ type: 'text', text: 'Second AC item' }],
                },
              ],
            },
          ],
        },
        {
          type: 'heading',
          attrs: { level: 3 },
          content: [{ type: 'text', text: 'Technical Notes' }],
        },
        {
          type: 'bulletList',
          content: [
            {
              type: 'listItem',
              content: [
                {
                  type: 'paragraph',
                  content: [{ type: 'text', text: 'Ignored note after heading' }],
                },
              ],
            },
          ],
        },
      ],
    };

    assert.deepEqual(extractCriteria(adf), ['First AC item', 'Second AC item']);
  });

  it('removes exact duplicate criteria while preserving first occurrence order', () => {
    const adf = {
      version: 1,
      type: 'doc',
      content: [
        {
          type: 'heading',
          attrs: { level: 2 },
          content: [{ type: 'text', text: '2. Acceptance Criteria (MVP)' }],
        },
        {
          type: 'bulletList',
          content: [
            {
              type: 'listItem',
              content: [
                {
                  type: 'paragraph',
                  content: [{ type: 'text', text: '  Criterion Alpha  ' }],
                },
              ],
            },
            {
              type: 'listItem',
              content: [
                {
                  type: 'paragraph',
                  content: [{ type: 'text', text: 'Criterion Beta' }],
                },
              ],
            },
            {
              type: 'listItem',
              content: [
                {
                  type: 'paragraph',
                  content: [{ type: 'text', text: 'Criterion Alpha' }],
                },
              ],
            },
          ],
        },
      ],
    };

    assert.deepEqual(extractCriteria(adf), ['Criterion Alpha', 'Criterion Beta']);
  });

  it('stops descending cleanly beyond depth limit 50 without throwing', () => {
    let inner = {
      type: 'listItem',
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'text', text: 'Too deep item' }],
        },
      ],
    };

    for (let i = 0; i < 60; i += 1) {
      inner = {
        type: 'listItem',
        content: [
          {
            type: 'bulletList',
            content: [inner],
          },
        ],
      };
    }

    const deepAdf = {
      version: 1,
      type: 'doc',
      content: [
        {
          type: 'heading',
          attrs: { level: 2 },
          content: [{ type: 'text', text: 'Acceptance Criteria' }],
        },
        {
          type: 'bulletList',
          content: [inner],
        },
      ],
    };

    assert.doesNotThrow(() => extractCriteria(deepAdf));
    assert.deepEqual(extractCriteria(deepAdf), []);
  });

  it('returns an empty array when no Acceptance Criteria section exists', () => {
    const result = extractCriteria(fixtures.missingAcceptanceCriteria);
    assert.deepEqual(result, []);
  });

  it('returns an empty array for empty, null, undefined, and malformed ADF input', () => {
    assert.deepEqual(extractCriteria(null), []);
    assert.deepEqual(extractCriteria(undefined), []);
    assert.deepEqual(extractCriteria(''), []);
    assert.deepEqual(extractCriteria(123), []);
    assert.deepEqual(extractCriteria([]), []);
    assert.deepEqual(extractCriteria({}), []);
    assert.deepEqual(extractCriteria({ type: 'doc', content: [] }), []);
    assert.deepEqual(extractCriteria({ type: 'doc', content: 'not-an-array' }), []);
    assert.deepEqual(extractCriteria({ type: 'paragraph', content: [] }), []);
  });

  it('does not crash on unknown ADF node types inside the document or section', () => {
    const result = extractCriteria(fixtures.unknownNodes);
    assert.deepEqual(result, ['Handle safely.']);
  });

  it('joins multiple text nodes within headings and acceptance criteria accurately', () => {
    const result = extractCriteria(fixtures.multipleTextNodes);
    assert.deepEqual(result, ['Returns HTTP 401 for expired tokens.']);
  });
});
