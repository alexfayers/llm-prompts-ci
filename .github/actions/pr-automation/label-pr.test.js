const test = require('node:test');
const assert = require('node:assert/strict');
const { hasBreakingChange, labelBlocked } = require('./label-pr.js');

test('bang before colon marks breaking regardless of body', () => {
  assert.equal(hasBreakingChange('feat!: drop old api', ''), true);
});

test('scoped bang before colon marks breaking', () => {
  assert.equal(hasBreakingChange('feat(scope)!: drop old api', ''), true);
});

test('BREAKING CHANGE footer marks breaking', () => {
  assert.equal(
    hasBreakingChange('feat: add widget', 'Some body.\n\nBREAKING CHANGE: removes old api'),
    true
  );
});

test('no bang and no footer is not breaking', () => {
  assert.equal(hasBreakingChange('feat: add widget', 'Just a normal change.'), false);
});

test('missing body does not throw', () => {
  assert.equal(hasBreakingChange('feat: add widget', undefined), false);
});

function blockedFixture({ reviewDecision = null, reviews = [], labels = [], events = [], state = 'OPEN', createLabelError = null, existingLabel = {}, updateLabelError = null }) {
  const calls = [];
  let created;
  const issues = {
    createLabel: async (args) => {
      calls.push(['createLabel', args.name]);
      created = args;
      if (createLabelError) throw createLabelError;
    },
    getLabel: async ({ name }) => ({ data: { name, color: created.color.toUpperCase(), description: created.description, ...existingLabel } }),
    updateLabel: async (args) => {
      calls.push(['updateLabel', args.name]);
      if (updateLabelError) throw updateLabelError;
    },
    addLabels: async (args) => calls.push(['addLabels', args.labels]),
    removeLabel: async () => assert.fail('removal must use the token client'),
    listEvents: 'events',
  };
  const removeClient = { rest: { issues: { removeLabel: async (args) => calls.push(['removeLabel', args.name]) } } };
  const github = {
    paginate: async () => events.map(([name, login]) => ({ event: 'labeled', label: { name }, actor: { login } })),
    graphql: async () => ({
      repository: {
        pullRequest: {
          id: 'PR_1',
          number: 7,
          state,
          isDraft: true,
          reviewDecision,
          latestOpinionatedReviews: { nodes: reviews.map(([state, authorCanPushToRepository]) => ({ state, authorCanPushToRepository })) },
          headRefOid: 'abc',
          labels: { nodes: labels.map((name) => ({ name })) },
        },
      },
    }),
    rest: {
      issues,
      pulls: { get: async ({ pull_number }) => ({ data: { head: { sha: `head${pull_number}` }, labels: labels.map((name) => ({ name })) } }) },
      repos: { getCombinedStatusForRef: async () => ({ data: { statuses: [] } }), createCommitStatus: async ({ sha, context: name, state }) => statuses.push([name, sha, state]) },
    },
  };
  const statuses = [];
  const context = { repo: { owner: 'o', repo: 'r' }, payload: { pull_request: { number: 7 } } };
  const core = { info() {}, warning: (message) => calls.push(['warning', message]) };
  return { github, removeClient, context, core, calls, statuses };
}

const changesLabelled = [['createLabel', 'blocked:changes-requested'], ['addLabels', ['blocked:changes-requested']]];

test('blocked PR gets the changes-requested label, creating it first', async () => {
  const { github, context, core, calls } = blockedFixture({ reviewDecision: 'CHANGES_REQUESTED' });
  await labelBlocked({ github, context, core });
  assert.deepEqual(calls, changesLabelled);
});

test('only a reviewer with push access requesting changes labels a PR without a review decision', async () => {
  for (const [canPush, expected] of [[true, changesLabelled], [false, []]]) {
    const { github, context, core, calls } = blockedFixture({ reviews: [['APPROVED', true], ['CHANGES_REQUESTED', canPush]] });
    await labelBlocked({ github, context, core });
    assert.deepEqual(calls, expected, String(canPush));
  }
});

test('an open PR gets its unblocked status from its live labels', async () => {
  const { github, context, core, statuses } = blockedFixture({ labels: ['blocked'] });
  await labelBlocked({ github, context, core });
  assert.deepEqual(statuses, [['unblocked', 'head7', 'pending']]);
});

test('already-labelled blocked PR is left alone', async () => {
  const { github, context, core, calls } = blockedFixture({ reviewDecision: 'CHANGES_REQUESTED', labels: ['blocked:changes-requested'] });
  await labelBlocked({ github, context, core });
  assert.deepEqual(calls, []);
});

test('unblocked PR without the label is left alone', async () => {
  const { github, context, core, calls } = blockedFixture({});
  await labelBlocked({ github, context, core });
  assert.deepEqual(calls, []);
});

test('a cleared PR loses only a changes-requested label automation added', async () => {
  const bot = 'github-actions[bot]';
  for (const [labels, events, expected] of [
    [['blocked:changes-requested'], [['blocked:changes-requested', bot]], [['removeLabel', 'blocked:changes-requested']]],
    [['blocked:changes-requested'], [['blocked:changes-requested', bot], ['blocked:changes-requested', 'someone']], []],
    [['blocked'], [['blocked', bot]], []],
  ]) {
    const f = blockedFixture({ labels, events });
    await labelBlocked(f);
    assert.deepEqual(f.calls, expected, JSON.stringify(events));
  }
});

test('closed PR is left alone', async () => {
  const { github, context, core, calls } = blockedFixture({ state: 'CLOSED', reviewDecision: 'CHANGES_REQUESTED' });
  await labelBlocked({ github, context, core });
  assert.deepEqual(calls, []);
});

test('existing blocked label does not stop labelling', async () => {
  const { github, context, core, calls } = blockedFixture({
    reviewDecision: 'CHANGES_REQUESTED',
    createLabelError: Object.assign(new Error('already exists'), { status: 422 }),
  });
  await labelBlocked({ github, context, core });
  assert.deepEqual(calls.slice(-2), [['createLabel', 'blocked:changes-requested'], ['addLabels', ['blocked:changes-requested']]]);
  assert.equal(calls.some(([kind]) => kind === 'warning'), false);
});

test('an existing label with another color or description is updated', async () => {
  for (const existingLabel of [{ color: '000000' }, { description: 'Old text' }]) {
    const { github, context, core, calls } = blockedFixture({
      reviewDecision: 'CHANGES_REQUESTED',
      createLabelError: Object.assign(new Error('already exists'), { status: 422 }),
      existingLabel,
    });
    await labelBlocked({ github, context, core });
    assert.deepEqual(calls.slice(-2), [['updateLabel', 'blocked:changes-requested'], ['addLabels', ['blocked:changes-requested']]]);
  }
});

test('a failed label update warns and still adds the label', async () => {
  const { github, context, core, calls } = blockedFixture({
    reviewDecision: 'CHANGES_REQUESTED',
    createLabelError: Object.assign(new Error('already exists'), { status: 422 }),
    existingLabel: { description: 'Old text' },
    updateLabelError: new Error('forbidden'),
  });
  await labelBlocked({ github, context, core });
  assert.equal(calls.some(([kind, message]) => kind === 'warning' && message.includes('Failed to update label')), true);
  assert.deepEqual(calls.at(-1), ['addLabels', ['blocked:changes-requested']]);
});
