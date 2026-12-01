const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { rebase } = require('./rebase-prs.js');

const context = { repo: { owner: 'octo', repo: 'r' }, ref: 'refs/heads/main', payload: {} };

function pr(number, overrides = {}) {
  return {
    id: `id${number}`, number, headRefOid: `oid${number}`, baseRefName: 'main',
    createdAt: `2026-01-${String(number).padStart(2, '0')}`, state: 'OPEN',
    isDraft: false, autoMergeRequest: {}, mergeable: 'MERGEABLE',
    reviewDecision: 'APPROVED', author: { login: 'builder' }, labels: { nodes: [] },
    reviewThreads: { nodes: [], pageInfo: { hasNextPage: false } },
    ...overrides,
  };
}

function setup(nodes) {
  const calls = [];
  const github = {
    graphql: async (query, variables) => {
      if (query.includes('mutation')) {
        calls.push(['update', variables.id]);
        return {};
      }
      if (query.includes('pullRequest(number:')) {
        return { repository: { pullRequest: nodes.find((pr) => pr.number === variables.number) } };
      }
      return { repository: { pullRequests: { nodes, pageInfo: { hasNextPage: false } } } };
    },
    paginate: async (endpoint) => {
      if (endpoint === 'rules') return [
        { type: 'pull_request', parameters: { required_review_thread_resolution: true } },
        { type: 'required_status_checks', parameters: { required_status_checks: [{ context: 'test' }] } },
      ];
      if (endpoint === 'checks') return [{ name: 'test', status: 'completed', conclusion: 'success', started_at: '2026-01-01', app: { id: 1 } }];
      if (endpoint === 'statuses') return [{ context: 'codeowner-review', state: 'success' }];
      return [];
    },
    rest: {
      repos: {
        getBranchRules: 'rules', listCommitStatusesForRef: 'statuses',
        getCombinedStatusForRef: async () => ({ data: { statuses: [{ context: 'codeowner-review', state: 'success' }] } }),
        compareCommitsWithBasehead: async () => ({ data: { behind_by: 1 } }),
      },
      checks: { listForRef: 'checks' },
      issues: {
        listForRepo: 'active',
        createLabel: async () => {},
        addLabels: async ({ issue_number }) => {
          calls.push(['claim', issue_number]);
          nodes.find((pr) => pr.number === issue_number).labels = { nodes: [{ name: 'auto-rebase-active' }] };
        },
        removeLabel: async ({ issue_number }) => { calls.push(['release', issue_number]); },
      },
    },
  };
  const core = { info: () => {}, warning: () => {} };
  return { github, context, core, calls };
}

const active = { nodes: [{ name: 'auto-rebase-active' }] };
const unresolved = { nodes: [{ isResolved: false, isOutdated: true }], pageInfo: { hasNextPage: false } };

test('a pending incumbent holds its place ahead of ready PRs', async () => {
  for (const conclusion of ['success', null]) {
    const args = setup([pr(1), pr(2, { labels: active, reviewDecision: 'REVIEW_REQUIRED' })]);
    const paginate = args.github.paginate;
    args.github.paginate = async (endpoint, options) => endpoint === 'checks' && options.ref === 'oid2'
      ? [{ name: 'test', status: 'completed', conclusion }]
      : paginate(endpoint, options);
    args.github.rest.repos.getCombinedStatusForRef = async ({ ref }) => ({ data: { statuses: [{ context: 'codeowner-review', state: ref === 'oid2' ? 'pending' : 'success' }] } });
    args.github.rest.repos.compareCommitsWithBasehead = async () => ({ data: { behind_by: 0 } });
    await rebase(args);
    assert.deepEqual(args.calls, []);
  }
});

test('a PR awaiting required review is not newly selected and its retained slot gets no update', async () => {
  const initial = setup([pr(1, { reviewDecision: 'REVIEW_REQUIRED' }), pr(2, { reviewDecision: null })]);
  await rebase(initial);
  assert.deepEqual(initial.calls, [['claim', 2], ['update', 'id2']]);

  const incumbent = setup([pr(1, { labels: active, reviewDecision: 'REVIEW_REQUIRED' }), pr(2)]);
  await rebase(incumbent);
  assert.deepEqual(incumbent.calls, []);
});

test('required results block selection and release a definitely failed incumbent', async () => {
  for (const conclusion of [null, 'failure', 'cancelled', 'action_required', 'timed_out', 'startup_failure']) {
    const args = setup([pr(1)]);
    const original = args.github.paginate;
    args.github.paginate = async (endpoint, options) => endpoint === 'checks'
      ? [
        { id: 2, name: 'test', status: conclusion ? 'completed' : 'queued', conclusion, started_at: null, app: { id: 1 } },
        { id: 1, name: 'test', status: 'completed', conclusion: 'success', started_at: '2026-01-01', app: { id: 1 } },
      ]
      : original(endpoint, options);
    await rebase(args);
    assert.deepEqual(args.calls, [], String(conclusion));
  }
  for (const override of [{}, { isDraft: true }, { autoMergeRequest: null }, { labels: { nodes: [...active.nodes, { name: 'blocked:checks' }] } }, { reviewDecision: null, latestOpinionatedReviews: { nodes: [{ state: 'CHANGES_REQUESTED' }] } }, { reviewThreads: unresolved }]) {
    const args = setup([pr(1, { labels: active, ...override }), pr(2)]);
    const original = args.github.paginate;
    args.github.paginate = async (endpoint, options) => endpoint === 'checks' && options.ref === 'oid1' && !Object.keys(override).length
      ? [{ name: 'test', status: 'completed', conclusion: 'failure', started_at: '2026-01-01', app: { id: 1 } }]
      : original(endpoint, options);
    await rebase(args);
    assert.deepEqual(args.calls, [['release', 1], ['claim', 2], ['update', 'id2']]);
  }
});

test('required commit statuses and check runs use the latest matching app result', async () => {
  for (const state of ['success', 'pending', 'failure', 'error']) {
    const args = setup([pr(1)]);
    const original = args.github.paginate;
    args.github.paginate = async (endpoint, options) => {
      if (endpoint === 'rules') return [{ type: 'required_status_checks', parameters: { required_status_checks: [{ context: 'dependencies', integration_id: 7 }] } }];
      if (endpoint === 'checks') return [{ name: 'dependencies', status: 'completed', conclusion: 'success', app: { id: 8 } }];
      if (endpoint === 'statuses') return [
        { context: 'dependencies', state: 'success', creator: { type: 'Bot', login: 'other[bot]' }, id: 3 },
        { context: 'dependencies', state, creator: { type: 'Bot', login: 'ci[bot]' }, id: 2 },
        { context: 'dependencies', state: 'success', creator: { type: 'Bot', login: 'ci[bot]' }, id: 1 },
      ];
      return original(endpoint, options);
    };
    args.github.request = async (_, { app_slug }) => ({ data: { id: app_slug === 'ci' ? 7 : 8 } });
    await rebase(args);
    assert.deepEqual(args.calls, state === 'success' ? [['claim', 1], ['update', 'id1']] : [], state);
  }
});

test('paginated candidates retain one active PR and clean closed and duplicate claims', async () => {
  const nodes = [pr(1, { isDraft: true }), pr(2, { state: 'CLOSED', labels: active }), pr(3, { labels: active }), pr(4, { labels: active })];
  const args = setup(nodes);
  const query = args.github.graphql;
  args.github.graphql = async (text, variables) => text.includes('pullRequests(')
    ? { repository: { pullRequests: { nodes: variables.cursor ? nodes.slice(2) : [nodes[0]], pageInfo: { hasNextPage: !variables.cursor, endCursor: 'next' } } } }
    : query(text, variables);
  const paginate = args.github.paginate;
  args.github.paginate = async (endpoint, options) => endpoint === 'active' ? [{ number: 2, pull_request: {} }] : paginate(endpoint, options);
  await rebase(args);
  assert.deepEqual(args.calls, [['release', 2], ['release', 4], ['update', 'id3']]);
});

test('acquisition and revalidation protect branch updates and preserve the exact-head fallback', async () => {
  const acquisition = setup([pr(1), pr(2)]);
  acquisition.github.rest.issues.addLabels = async () => { throw new Error('claim failed'); };
  await assert.rejects(rebase(acquisition), /claim failed/);
  assert.deepEqual(acquisition.calls, []);

  const incomplete = setup([pr(1, { reviewThreads: { nodes: [], pageInfo: { hasNextPage: true } } })]);
  await assert.rejects(rebase(incomplete), /Incomplete PR metadata/);
  assert.deepEqual(incomplete.calls, []);

  const revalidation = setup([pr(1)]);
  const revalidationQuery = revalidation.github.graphql;
  revalidation.github.graphql = async (text, variables) => text.includes('pullRequest(number:')
    ? { repository: { pullRequest: pr(1, { labels: active, reviewThreads: { nodes: [], pageInfo: { hasNextPage: true } } }) } }
    : revalidationQuery(text, variables);
  await assert.rejects(rebase(revalidation), /Cannot revalidate active PR/);
  assert.deepEqual(revalidation.calls, [['claim', 1]]);

  for (const override of [{ headRefOid: 'changed' }, { baseRefName: 'release' }, { isDraft: true }, { autoMergeRequest: null }, { reviewDecision: 'CHANGES_REQUESTED' }, { mergeable: 'UNKNOWN' }, { reviewThreads: unresolved }]) {
    const args = setup([pr(1), pr(2)]);
    const query = args.github.graphql;
    args.github.graphql = async (text, variables) => text.includes('pullRequest(number:')
      ? { repository: { pullRequest: { ...pr(1, { labels: active }), ...override } } }
      : query(text, variables);
    await rebase(args);
    assert.deepEqual(args.calls, [['claim', 1]]);
  }

  const args = setup([pr(1), pr(2)]);
  const query = args.github.graphql;
  args.github.graphql = async (text, variables) => {
    if (!text.includes('mutation')) return query(text, variables);
    args.calls.push([text.includes('REBASE') ? 'rebase' : 'merge', variables.id, variables.head]);
    throw new Error('update failed');
  };
  await rebase(args);
  assert.deepEqual(args.calls, [['claim', 1], ['rebase', 'id1', 'oid1'], ['merge', 'id1', 'oid1']]);
});

test('the serialized selector replaces both update paths and receives recovery events', () => {
  const read = (file) => fs.readFileSync(path.join(__dirname, '../..', file), 'utf8');
  const action = fs.readFileSync(path.join(__dirname, 'action.yml'), 'utf8');
  assert.doesNotMatch(action, /rebase-prs.js/);
  assert.match(action, /if: github.event_name == 'pull_request_target'\n      uses: actions\/labeler/);
  const reusable = read('workflows/pr-automation.yml');
  assert.match(reusable, /needs: automate/);
  assert.match(reusable, /group: auto-rebase-\$\{\{ github.repository \}\}/);
  assert.match(reusable, /cancel-in-progress: false/);
  assert.doesNotMatch(reusable, /if: github.event_name != 'schedule'/);
  assert.match(reusable, /rebase-queue:\n    needs: automate\n    if: \$\{\{ always\(\) && !cancelled\(\) && !contains\(fromJSON\('\["pull_request_target", "pull_request_review", "issue_comment", "merge_group"\]'\), github.event_name\) && !startsWith\(github.event.workflow_run.head_branch, 'gh-readonly-queue\/'\) \}\}/);
  assert.match(reusable, /automate:\n    if: .*!startsWith\(github.event.workflow_run.head_branch, 'gh-readonly-queue\/'\)/);
  assert.match(reusable, /if: \$\{\{ always\(\) && github.event_name == 'pull_request_target' \}\}\n        env:\n          GH_TOKEN: \$\{\{ steps.ci-bot.outputs.token \}\}\n        run: gh api -X POST "repos\/\$\{\{ github.repository \}\}\/dispatches" -f event_type=rebase-queue/);
  assert.match(reusable, /automate:\n    if: github.event_name != 'repository_dispatch'/);
  assert.match(read('workflows/project-automation.yml'), /repository_dispatch:\n    types: \[rebase-queue\]/);
  assert.match(action, /- name: Refresh answered Copilot review waits\n      if: github.event_name == 'schedule'\n      continue-on-error: true\n      uses: actions\/github-script@v9/);
  assert.match(action, /const \{ recover \} = require\(`\$\{process.env.ACTION_PATH\}\/codeowner-review.js`\)\n          await recover\(\{ github, context, core \}\)/);
  assert.match(read('workflows/project-automation.yml'), /github.event_name == 'repository_dispatch' && 'rebase-dispatch' \|\| github.ref/);
  assert.match(read('workflows/project-automation.yml'), /auto_merge_disabled/);
  assert.match(read('workflows/project-automation.yml'), /schedule:/);
  assert.ok(JSON.parse(read('shared-files.json')).some(({ from }) => from === '.github/workflows/project-automation.yml'));
});

test('only the oldest currently ready PR is claimed and updated', async () => {
  const args = setup([pr(2), pr(1), pr(3, { isDraft: true, labels: { nodes: [{ name: 'auto-rebase' }] } })]);
  await rebase(args);
  assert.deepEqual(args.calls, [['claim', 1], ['update', 'id1']]);

  for (const required of [true, false]) {
    const args = setup([pr(1, { reviewThreads: unresolved }), pr(2)]);
    const paginate = args.github.paginate;
    args.github.paginate = async (endpoint, options) => endpoint === 'rules'
      ? [{ type: 'pull_request', parameters: { required_review_thread_resolution: required } }]
      : paginate(endpoint, options);
    await rebase(args);
    const selected = required ? 2 : 1;
    assert.deepEqual(args.calls, [['claim', selected], ['update', `id${selected}`]]);
  }
});

test('a base with a merge queue is left to the merge queue', async () => {
  const args = setup([pr(1, { labels: active }), pr(2)]);
  const paginate = args.github.paginate;
  args.github.paginate = async (endpoint, options) => endpoint === 'rules' ? [{ type: 'merge_queue', parameters: {} }] : paginate(endpoint, options);
  args.github.rest.repos.createCommitStatus = async () => { args.calls.push(['status']); };
  await rebase(args);
  assert.deepEqual(args.calls, []);
});

function upToDateSetup(nodes, filesByPr, behind) {
  const args = setup(nodes);
  const paginate = args.github.paginate;
  args.statuses = [];
  args.github.paginate = async (endpoint, options) => endpoint === 'files' ? filesByPr[options.pull_number].map((filename) => ({ filename })) : paginate(endpoint, options);
  args.github.rest.pulls = { listFiles: 'files' };
  args.github.rest.repos.compareCommitsWithBasehead = async () => ({ data: { behind_by: behind } });
  args.github.rest.repos.createCommitStatus = async ({ sha, context, state, description }) => { args.statuses.push([sha, context, state, description]); };
  return args;
}

const upToDatePaths = 'src/prompts/\ndocs/\n';

test('without up-to-date paths no status is set', async () => {
  const args = upToDateSetup([pr(1)], { 1: ['src/prompts/a.md'] }, 1);
  args.github.rest.pulls = undefined;
  await rebase(args);
  assert.deepEqual(args.calls, [['claim', 1], ['update', 'id1']]);
  assert.deepEqual(args.statuses, []);
});

test('without up-to-date paths a base that requires the status queues every PR', async () => {
  const args = upToDateSetup([pr(1), pr(2)], {}, 0);
  args.github.rest.pulls = undefined;
  const paginate = args.github.paginate;
  args.github.paginate = async (endpoint, options) => endpoint === 'rules'
    ? [{ type: 'required_status_checks', parameters: { required_status_checks: [{ context: 'up-to-date' }] } }]
    : paginate(endpoint, options);
  await rebase(args);
  assert.deepEqual(args.calls, [['claim', 1]]);
  assert.deepEqual(args.statuses.map(([sha, , state]) => [sha, state]), [['oid2', 'pending'], ['oid1', 'success']]);
});

test('up-to-date statuses use the status client, not the automation token', async () => {
  const args = upToDateSetup([pr(1)], { 1: ['README.md'] }, 1);
  const statuses = [];
  args.github.rest.repos.createCommitStatus = async () => { throw Object.assign(new Error('Resource not accessible by integration'), { status: 403 }); };
  const statusGithub = { rest: { repos: { createCommitStatus: async ({ sha, state }) => { statuses.push([sha, state]); } } } };
  await rebase({ ...args, upToDatePaths, statusGithub });
  assert.deepEqual(statuses, [['oid1', 'success']]);
});

test('a PR outside the paths is up to date and never queued', async () => {
  const args = upToDateSetup([pr(1)], { 1: ['README.md'] }, 1);
  await rebase({ ...args, upToDatePaths });
  assert.deepEqual(args.calls, []);
  assert.deepEqual(args.statuses, [['oid1', 'up-to-date', 'success', 'Up to date with the base branch']]);
});

test('the selected PR in the paths is pending while behind and success once current', async () => {
  for (const [behind, state, calls] of [[1, 'pending', [['claim', 1], ['update', 'id1']]], [0, 'success', [['claim', 1]]]]) {
    const args = upToDateSetup([pr(1)], { 1: ['src/prompts/a.md'] }, behind);
    await rebase({ ...args, upToDatePaths });
    assert.deepEqual(args.calls, calls);
    assert.deepEqual(args.statuses.map(([sha, , status]) => [sha, status]), [['oid1', state]]);
  }
});

test('a second PR in the paths waits and the up-to-date status is not a required result', async () => {
  const args = upToDateSetup([pr(1), pr(2), pr(3)], { 1: ['src/prompts/a.md'], 2: ['docs/b.md'], 3: ['README.md'] }, 0);
  const paginate = args.github.paginate;
  args.github.paginate = async (endpoint, options) => endpoint === 'rules'
    ? [{ type: 'required_status_checks', parameters: { required_status_checks: [{ context: 'test' }, { context: 'up-to-date' }] } }]
    : paginate(endpoint, options);
  await rebase({ ...args, upToDatePaths });
  assert.deepEqual(args.calls, [['claim', 1]]);
  assert.deepEqual(args.statuses.map(([sha, , status]) => [sha, status]), [['oid2', 'pending'], ['oid3', 'pending'], ['oid1', 'success']]);
});

test('the selected PR in the paths stays pending when the base moves before its success is set', async () => {
  const args = upToDateSetup([pr(1), pr(2)], { 1: ['src/prompts/a.md'], 2: ['README.md'] }, 0);
  args.github.rest.repos.compareCommitsWithBasehead = async () => ({ data: { behind_by: args.statuses.length ? 1 : 0 } });
  await rebase({ ...args, upToDatePaths });
  assert.deepEqual(args.statuses.map(([sha, , status]) => [sha, status]), [['oid2', 'pending'], ['oid1', 'pending']]);
  assert.deepEqual(args.calls, [['claim', 1], ['update', 'id1']]);
});

test('the hold ends when the selected PR in the paths stops qualifying', async () => {
  const args = upToDateSetup([pr(1, { labels: active }), pr(2)], { 1: ['src/prompts/a.md'], 2: ['README.md'] }, 0);
  const paginate = args.github.paginate;
  args.github.paginate = async (endpoint, options) => endpoint === 'checks' && options.ref === 'oid1'
    ? [{ name: 'test', status: 'in_progress', conclusion: null }]
    : paginate(endpoint, options);
  await rebase({ ...args, upToDatePaths });
  assert.deepEqual(args.calls, []);
  assert.deepEqual(args.statuses.map(([sha, , status]) => [sha, status]), [['oid1', 'pending'], ['oid2', 'success']]);
});

const upToDateStatus = (id, state, minutes, description) => ({ id, context: 'up-to-date', state, description, created_at: new Date(Date.now() - minutes * 60000).toISOString() });

function withUpToDateStatuses(args, statuses) {
  const paginate = args.github.paginate;
  args.statusReads = 0;
  args.github.paginate = async (endpoint, options) => endpoint === 'statuses' && options.ref === 'oid1' ? (args.statusReads++, statuses) : paginate(endpoint, options);
}

test('a selected PR in the paths that held success too long is released with a retry message', async () => {
  for (const [minutes, calls, statuses] of [
    [29, [], [['oid2', 'pending', 'Waiting for the rebase queue'], ['oid3', 'pending', 'Waiting for the rebase queue'], ['oid1', 'success', 'Up to date with the base branch']]],
    [31, [['release', 1], ['claim', 3]], [['oid1', 'pending', 'Held too long, push to retry'], ['oid2', 'pending', 'Waiting for the rebase queue'], ['oid3', 'success', 'Up to date with the base branch']]],
  ]) {
    const args = upToDateSetup([pr(1, { labels: active }), pr(2), pr(3)], { 1: ['src/prompts/a.md'], 2: ['README.md'], 3: ['docs/c.md'] }, 0);
    withUpToDateStatuses(args, [upToDateStatus(2, 'success', 0), upToDateStatus(1, 'success', minutes)]);
    await rebase({ ...args, upToDatePaths });
    assert.deepEqual(args.calls, calls, String(minutes));
    assert.deepEqual(args.statuses.map(([sha, , status, description]) => [sha, status, description]), statuses, String(minutes));
    assert.equal(args.statusReads, 1, String(minutes));
  }
});

test('the hold limit counts from the latest unbroken run of successes', async () => {
  const args = upToDateSetup([pr(1, { labels: active }), pr(2)], { 1: ['src/prompts/a.md'], 2: ['README.md'] }, 0);
  withUpToDateStatuses(args, [upToDateStatus(4, 'success', 0), upToDateStatus(3, 'success', 10), upToDateStatus(2, 'pending', 35), upToDateStatus(1, 'success', 40)]);
  await rebase({ ...args, upToDatePaths });
  assert.deepEqual(args.calls, []);
  assert.deepEqual(args.statuses.map(([sha, , status]) => [sha, status]), [['oid2', 'pending'], ['oid1', 'success']]);
});

test('a PR released for holding too long stays skipped on the same head', async () => {
  const args = upToDateSetup([pr(1), pr(2)], { 1: ['src/prompts/a.md'], 2: ['docs/b.md'] }, 0);
  withUpToDateStatuses(args, [upToDateStatus(2, 'pending', 20, 'Held too long, push to retry'), upToDateStatus(1, 'success', 60)]);
  await rebase({ ...args, upToDatePaths });
  assert.deepEqual(args.calls, [['claim', 2]]);
  assert.deepEqual(args.statuses.map(([sha, , status, description]) => [sha, status, description]), [['oid1', 'pending', 'Held too long, push to retry'], ['oid2', 'success', 'Up to date with the base branch']]);
});

test('a released PR is set pending before its label is removed', async () => {
  const args = upToDateSetup([pr(1, { labels: active, reviewDecision: 'CHANGES_REQUESTED' })], { 1: ['src/prompts/a.md'] }, 0);
  const removeLabel = args.github.rest.issues.removeLabel;
  args.github.rest.issues.removeLabel = async (options) => {
    assert.deepEqual(args.statuses[0].slice(0, 3), ['oid1', 'up-to-date', 'pending']);
    await removeLabel(options);
  };
  await rebase({ ...args, upToDatePaths });
  assert.deepEqual(args.calls, [['release', 1]]);
});

test('a PR that cannot be updated because main changed a workflow file is released and the next PR is selected', async () => {
  const args = upToDateSetup([pr(1), pr(2)], { 1: ['src/prompts/a.md'], 2: ['docs/b.md'] }, 1);
  const query = args.github.graphql;
  args.github.graphql = async (text, variables) => {
    if (!text.includes('mutation') || variables.id !== 'id1') return query(text, variables);
    throw new Error('refusing to allow a GitHub App to create or update workflow `.github/workflows/ci.yml` without `workflows` permission');
  };
  args.github.rest.repos.compareCommitsWithBasehead = async ({ basehead }) => ({ data: { behind_by: basehead.endsWith('oid1') ? 1 : 0 } });
  await rebase({ ...args, upToDatePaths });
  assert.deepEqual(args.calls, [['claim', 1], ['release', 1], ['claim', 2]]);
  assert.deepEqual(args.statuses.map(([sha, , status, description]) => [sha, status, description]), [['oid1', 'pending', 'Main changed a workflow file: rebase by hand'], ['oid2', 'success', 'Up to date with the base branch']]);
});

const WORKFLOW_ERROR = 'refusing to allow a GitHub App to create or update workflow `.github/workflows/ci.yml` without `workflows` permission';

function failUpdates(args, id, message) {
  const query = args.github.graphql;
  args.github.graphql = async (text, variables) => {
    if (text.includes('mutation') && variables.id === id) throw new Error(message);
    return query(text, variables);
  };
}

const workflowStatus = ['oid1', 'pending', 'Main changed a workflow file: rebase by hand'];

test('a later run skips a head whose latest status says main changed a workflow file', async () => {
  const args = upToDateSetup([pr(1), pr(2)], { 1: ['src/prompts/a.md'], 2: ['docs/b.md'] }, 0);
  withUpToDateStatuses(args, [upToDateStatus(1, 'pending', 5, 'Main changed a workflow file: rebase by hand')]);
  await rebase({ ...args, upToDatePaths });
  assert.deepEqual(args.calls, [['claim', 2]]);
  assert.deepEqual(args.statuses.map(([sha, , status, description]) => [sha, status, description]), [workflowStatus, ['oid2', 'success', 'Up to date with the base branch']]);
});

test('an update error that is not about workflow files keeps the PR selected', async () => {
  const args = upToDateSetup([pr(1), pr(2)], { 1: ['src/prompts/a.md'], 2: ['docs/b.md'] }, 1);
  failUpdates(args, 'id1', 'Resource not accessible by integration');
  await rebase({ ...args, upToDatePaths });
  assert.deepEqual(args.calls, [['claim', 1]]);
  assert.deepEqual(args.statuses.map(([sha, , status, description]) => [sha, status, description]), [['oid1', 'pending', 'Waiting for the rebase queue'], ['oid2', 'pending', 'Waiting for the rebase queue']]);
});

test('without up-to-date paths a PR that cannot be updated is released, marked and skipped on later runs', async () => {
  const args = upToDateSetup([pr(1), pr(2)], {}, 1);
  failUpdates(args, 'id1', WORKFLOW_ERROR);
  args.github.rest.repos.compareCommitsWithBasehead = async ({ basehead }) => ({ data: { behind_by: basehead.endsWith('oid1') ? 1 : 0 } });
  await rebase(args);
  assert.deepEqual(args.calls, [['claim', 1], ['release', 1], ['claim', 2]]);
  assert.deepEqual(args.statuses, [['oid1', 'up-to-date', 'pending', workflowStatus[2]]]);

  const later = upToDateSetup([pr(1), pr(2)], {}, 0);
  withUpToDateStatuses(later, [upToDateStatus(1, 'pending', 5, 'Main changed a workflow file: rebase by hand')]);
  await rebase(later);
  assert.deepEqual(later.calls, [['claim', 2]]);
  assert.deepEqual(later.statuses, []);
});

test('a selected PR that cannot be updated after the base moves is released with the workflow message', async () => {
  const args = upToDateSetup([pr(1), pr(2)], { 1: ['src/prompts/a.md'], 2: ['README.md'] }, 0);
  args.github.rest.repos.compareCommitsWithBasehead = async () => ({ data: { behind_by: args.statuses.length ? 1 : 0 } });
  failUpdates(args, 'id1', WORKFLOW_ERROR);
  await rebase({ ...args, upToDatePaths });
  assert.deepEqual(args.calls, [['claim', 1], ['release', 1]]);
  assert.deepEqual(args.statuses.at(-1), ['oid1', 'up-to-date', 'pending', workflowStatus[2]]);
});
