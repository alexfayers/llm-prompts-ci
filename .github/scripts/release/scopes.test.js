const test = require('node:test');
const assert = require('node:assert/strict');
const { groupByScope } = require('./scopes.js');

const input = [
  '## [1.0.0](https://x/compare/v0.9.0...v1.0.0) (2026-01-01)',
  '',
  '### Features',
  '',
  '* **hooks:** add a ([#1](https://x/pull/1)) ([abc](https://x/commit/abc))',
  '* **hooks:** add b ([#2](https://x/pull/2))',
  '* plain ([#3](https://x/pull/3))',
  '* **ci:** add c ([#4](https://x/pull/4))',
  '',
  '### Bug Fixes',
  '',
  '* **ci:** fix d ([#5](https://x/pull/5))',
  '',
  '### ⚠ BREAKING CHANGES',
  '',
  '* **ci:** drop e',
  '',
  '<!-- thanks -->',
].join('\n');

const grouped = [
  '## [1.0.0](https://x/compare/v0.9.0...v1.0.0) (2026-01-01)',
  '',
  '### Features',
  '',
  '* plain ([#3](https://x/pull/3))',
  '',
  '#### hooks',
  '',
  '* add a ([#1](https://x/pull/1)) ([abc](https://x/commit/abc))',
  '* add b ([#2](https://x/pull/2))',
  '',
  '#### ci',
  '',
  '* add c ([#4](https://x/pull/4))',
  '',
  '### Bug Fixes',
  '',
  '#### ci',
  '',
  '* fix d ([#5](https://x/pull/5))',
  '',
  '### ⚠ BREAKING CHANGES',
  '',
  '* **ci:** drop e',
  '',
  '<!-- thanks -->',
].join('\n');

test('groups scoped entries under sub-headings, unscoped first', () => {
  assert.equal(groupByScope(input), grouped);
});

test('is idempotent', () => {
  assert.equal(groupByScope(grouped), grouped);
});

test('leaves text without sections unchanged', () => {
  assert.equal(groupByScope('notes\n'), 'notes\n');
});

test('keeps indented continuation lines with their entry', () => {
  const text = '### Features\n\n* **a:** one\n  more\n* **a:** two\n';
  assert.equal(groupByScope(text), '### Features\n\n#### a\n\n* one\n  more\n* two\n');
});
