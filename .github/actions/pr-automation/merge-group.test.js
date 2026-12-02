const test = require('node:test');
const assert = require('node:assert/strict');
const { passMergeGroup, dequeueBlocked } = require('./merge-group.js');
const { syncLabel, CHANGES_REQUESTED_LABEL } = require('./label-pr.js');

const REQUIRED = ['test', 'ci / pr-template-check', 'check-dependencies / check-dependencies', 'codeowner-review', 'up-to-date', 'unblocked'];

async function run(headRef, { labels = [], headStatuses = [], headRuns = [], getPr } = {}) {
  const statuses = [];
  const github = {
    paginate: async (endpoint, options) => endpoint === 'statuses' ? (options.ref === 'head' ? headStatuses : []) : endpoint === 'rules'
      ? [{ type: 'required_status_checks', parameters: { required_status_checks: REQUIRED.map((context) => ({ context })) } }]
      : headRuns.filter(({ name }) => options.ref === 'head' && name === options.check_name),
    rest: {
      pulls: { get: getPr ?? (async () => ({ data: { base: { ref: 'release/1.x' }, head: { sha: 'head' }, labels: labels.map((name) => ({ name })) } })) },
      checks: { listForRef: 'runs' },
      repos: {
        getBranchRules: 'rules',
        listCommitStatusesForRef: 'statuses',
        createCommitStatus: async ({ sha, context, state }) => statuses.push([sha, context, state]),
      },
    },
  };
  const context = { repo: { owner: 'o', repo: 'r' }, payload: { merge_group: { head_ref: headRef, head_sha: 'group' } } };
  await passMergeGroup({ github, context, core: { info: () => {} } });
  return Object.fromEntries(statuses.map(([sha, name, state]) => [`${sha} ${name}`, state]));
}

const QUEUE_REF = 'refs/heads/gh-readonly-queue/release/1.x/pr-7-abc123';

test('a merge group copies the PR head state of each required PR-only check', async () => {
  const passing = {
    headStatuses: [{ context: 'codeowner-review', state: 'success' }],
    headRuns: [{ id: 1, name: 'ci / pr-template-check', status: 'completed', conclusion: 'success' }, { id: 2, name: 'check-dependencies / check-dependencies', status: 'completed', conclusion: 'success' }],
  };
  const copied = { 'group ci / pr-template-check': 'success', 'group check-dependencies / check-dependencies': 'success', 'group codeowner-review': 'success', 'group up-to-date': 'success' };
  assert.deepEqual(await run(QUEUE_REF, passing), { ...copied, 'group unblocked': 'success' });
  assert.deepEqual(await run(QUEUE_REF, { ...passing, labels: ['blocked:checks'] }), { ...copied, 'group unblocked': 'failure' });
  assert.deepEqual(await run(QUEUE_REF, {
    headStatuses: [{ context: 'codeowner-review', state: 'pending' }],
    headRuns: [{ id: 1, name: 'ci / pr-template-check', status: 'completed', conclusion: 'success' }, { id: 3, name: 'ci / pr-template-check', status: 'completed', conclusion: 'failure' }],
  }), { 'group ci / pr-template-check': 'failure', 'group check-dependencies / check-dependencies': 'failure', 'group codeowner-review': 'pending', 'group up-to-date': 'success', 'group unblocked': 'success' });
});

test('a merge group whose PR cannot be read gets no passing status', async () => {
  for (const ref of ['refs/heads/feature', 'refs/heads/gh-readonly-queue/main/pr-7-abc123/x', 'refs/heads/x/gh-readonly-queue/main/pr-7-abc123']) {
    assert.deepEqual(await run(ref), { 'group unblocked': 'failure' });
  }
  await assert.rejects(run(QUEUE_REF, { getPr: async () => { throw new Error('boom'); } }), /boom/);
});

function queueClient(isInMergeQueue, calls) {
  return { graphql: async (query, variables) => {
    calls.push(query.includes('dequeuePullRequest') ? ['dequeue', variables.id] : ['read', variables.number]);
    return { repository: { pullRequest: { id: 'PR_1', isInMergeQueue } } };
  } };
}

test('a blocked label removes a queued PR from the merge queue', async () => {
  for (const [label, isInMergeQueue, dequeued] of [['blocked:checks', true, true], ['blocked:checks', false, false], ['area', true, false]]) {
    const calls = [];
    const context = { repo: { owner: 'o', repo: 'r' }, payload: { label: { name: label }, pull_request: { number: 1 } } };
    await dequeueBlocked({ github: queueClient(isInMergeQueue, calls), context, core: { info: () => {} } });
    assert.equal(calls.some(([call]) => call === 'dequeue'), dequeued);
  }
});

test('a blocked label that automation adds removes the queued PR with the automation client', async () => {
  const calls = [];
  const github = { rest: { issues: { createLabel: async () => {}, addLabels: async () => calls.push(['label']) } } };
  await syncLabel({ github, removeClient: queueClient(true, calls), core: { info: () => {}, warning: () => {} }, target: { owner: 'o', repo: 'r', issue_number: 1 }, names: [], label: CHANGES_REQUESTED_LABEL, active: true });
  assert.deepEqual(calls, [['label'], ['read', 1], ['dequeue', 'PR_1']]);
});
