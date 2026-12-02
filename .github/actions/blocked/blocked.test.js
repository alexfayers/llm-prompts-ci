const test = require('node:test');
const assert = require('node:assert/strict');
const { syncUnblocked } = require('./blocked.js');

async function run(names, current = []) {
  const statuses = [];
  const github = { rest: {
    pulls: { get: async ({ pull_number }) => ({ data: { head: { sha: `sha${pull_number}` }, labels: names.map((name) => ({ name })) } }) },
    repos: {
      getCombinedStatusForRef: async ({ ref }) => ({ data: { statuses: ref === 'sha7' ? current : [] } }),
      createCommitStatus: async ({ owner, repo, sha, context, state, description }) => statuses.push({ owner, repo, sha, context, state, description }),
    },
  } };
  await syncUnblocked({ github, repo: { owner: 'o', repo: 'r' }, number: 7 });
  return statuses;
}

test('a PR with blocked labels gets a pending unblocked status naming them', async () => {
  assert.deepEqual(await run(['blocked', 'area', 'blocked:conflicts']), [{ owner: 'o', repo: 'r', sha: 'sha7', context: 'unblocked', state: 'pending', description: 'Blocked by labels: blocked, blocked:conflicts' }]);
});

for (const labels of [[], ['area'], ['blocked:'], ['blocked: '], ['blockedx', 'not-blocked', 'Blocked']]) {
  test(`labels [${labels}] give a success unblocked status`, async () => {
    assert.deepEqual((await run(labels)).map(({ state, description }) => [state, description]), [['success', 'No blocked labels']]);
  });
}

test('an unchanged unblocked status is not written again', async () => {
  assert.deepEqual(await run(['area'], [{ context: 'unblocked', state: 'success', description: 'No blocked labels' }]), []);
});

for (const [name, current] of [['state', { state: 'pending' }], ['description', { description: 'Blocked by labels: blocked' }], ['context', { context: 'other' }]]) {
  test(`an unblocked status with a different ${name} is written again`, async () => {
    assert.equal((await run(['area'], [{ context: 'unblocked', state: 'success', description: 'No blocked labels', ...current }])).length, 1);
  });
}
