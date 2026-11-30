const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const path = require('node:path');

const TEMPLATE = '## What\n\n<!-- What. -->\n\n## Why\n\n## Dependencies\n\n## Issues\n';

const runCli = (input) => JSON.parse(execFileSync('node', [path.join(__dirname, 'pr-body.js')], { input: JSON.stringify(input) }));

test('the CLI names the unfilled required sections and a leftover comment', () => {
  assert.deepEqual(runCli({ template: TEMPLATE, body: '## What\n\n<!-- x -->\n' }), {
    unfilled: ['What', 'Why'],
    leftoverComment: true,
  });
});

test('the CLI passes a filled body', () => {
  assert.deepEqual(runCli({ template: TEMPLATE, body: '## What\n\nA.\n\n## Why\n\nB.\n' }), {
    unfilled: [],
    leftoverComment: false,
  });
});
