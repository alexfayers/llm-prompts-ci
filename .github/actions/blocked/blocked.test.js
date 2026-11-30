const test = require('node:test');
const assert = require('node:assert/strict');
const { syncUnblocked } = require('./blocked.js');

async function run(...names) {
  const statuses = [];
  const github = { rest: {
    pulls: { get: async ({ pull_number }) => ({ data: { head: { sha: `sha${pull_number}` }, labels: names.map((name) => ({ name })) } }) },
    repos: { createCommitStatus: async ({ owner, repo, sha, context, state, description }) => statuses.push({ owner, repo, sha, context, state, description }) },
  } };
  await syncUnblocked({ github, repo: { owner: 'o', repo: 'r' }, number: 7 });
  return statuses;
}

test('a PR with blocked labels gets a pending unblocked status naming them', async () => {
  assert.deepEqual(await run('blocked', 'area', 'blocked:conflicts'), [{ owner: 'o', repo: 'r', sha: 'sha7', context: 'unblocked', state: 'pending', description: 'Blocked by labels: blocked, blocked:conflicts' }]);
});

for (const labels of [[], ['area'], ['blocked:'], ['blocked: '], ['blockedx', 'not-blocked', 'Blocked']]) {
  test(`labels [${labels}] give a success unblocked status`, async () => {
    assert.deepEqual((await run(...labels)).map(({ state, description }) => [state, description]), [['success', 'No blocked labels']]);
  });
}
