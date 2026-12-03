const test = require('node:test');
const assert = require('node:assert/strict');
const { isContributeBranch, enable } = require('./auto-merge.js');

test('contribute batch branch matches', () => {
  assert.equal(isContributeBranch('octo/contribute/foo'), true);
});

test('non-contribute branch is rejected', () => {
  assert.equal(isContributeBranch('octo/feature'), false);
});

test('branch without a login prefix is rejected', () => {
  assert.equal(isContributeBranch('contribute/foo'), false);
});

test('main is rejected', () => {
  assert.equal(isContributeBranch('main'), false);
});

test('nested prefix before contribute is rejected', () => {
  assert.equal(isContributeBranch('a/b/contribute/c'), false);
});

for (const [name, draft, calls] of [['a ready contribute PR gets auto-merge', false, 1], ['a draft contribute PR does not', true, 0]]) {
  test(name, async () => {
    const queries = [];
    const github = { graphql: async (...args) => queries.push(args) };
    await enable({ github, context: { payload: { pull_request: { draft, head: { ref: 'octo/contribute/foo' }, node_id: 'PR_1' } } }, core: {} });
    assert.equal(queries.length, calls);
  });
}
