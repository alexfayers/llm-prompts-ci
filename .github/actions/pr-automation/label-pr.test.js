const test = require('node:test');
const assert = require('node:assert/strict');
const { hasBreakingChange, labelBlocked, labelAutoRebase } = require('./label-pr.js');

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
      repos: { createCommitStatus: async ({ sha, context: name, state }) => statuses.push([name, sha, state]) },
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

function rebaseFixture({ login = 'alice', status = 'success', labels = [], draft = false, autoMerge = true }) {
  const calls = [];
  const pr = { number: 7, user: { login }, draft, auto_merge: autoMerge && {}, head: { sha: 'abc' }, labels: labels.map((name) => ({ name })) };
  const rest = {
    pulls: { get: async () => ({ data: pr }) },
    repos: { getCombinedStatusForRef: async () => ({ data: { statuses: [{ context: 'codeowner-review', state: status }] } }) },
    issues: { createLabel: async () => calls.push('createLabel'), addLabels: async (args) => calls.push(args.labels) },
  };
  const outputs = {};
  const core = { setOutput: (name, value) => { outputs[name] = value; } };
  return { github: { rest }, core, outputs, context: { repo: { owner: 'o', repo: 'r' }, payload: { pull_request: { number: 7 } } }, calls };
}

test('approved ready auto-merge PR gets the auto-rebase label', async () => {
  const f = rebaseFixture({});
  await labelAutoRebase(f);
  assert.deepEqual(f.calls, ['createLabel', ['auto-rebase']]);
  assert.deepEqual(f.outputs, { labelled: 'true' });
});

test('PR missing any auto-rebase condition is left alone', async () => {
  for (const options of [{ status: 'pending' }, { labels: ['blocked'] }, { labels: ['blocked:conflicts'] }, { draft: true }, { autoMerge: false }, { labels: ['auto-rebase'] }]) {
    const f = rebaseFixture(options);
    await labelAutoRebase(f);
    assert.deepEqual(f.calls, [], JSON.stringify(options));
  }
});

test('Renovate PRs never get the auto-rebase label', async () => {
  for (const login of ['renovate[bot]', 'renovate']) {
    const f = rebaseFixture({ login });
    await labelAutoRebase(f);
    assert.deepEqual(f.calls, [], login);
  }
});

test('a review relay run labels the PR matching its head sha', async () => {
  const f = rebaseFixture({});
  f.github.paginate = async () => [{ number: 7, head: { sha: 'abc', ref: 'fix', repo: { full_name: 'fork/r' } } }];
  f.github.rest.pulls.list = {};
  f.context.payload = { workflow_run: { head_sha: 'abc', head_branch: 'fix', head_repository: { full_name: 'fork/r' } } };
  await labelAutoRebase(f);
  assert.deepEqual(f.calls, ['createLabel', ['auto-rebase']]);

  f.calls.length = 0;
  f.context.payload.workflow_run.head_sha = 'gone';
  await labelAutoRebase(f);
  assert.deepEqual(f.calls, []);
});
