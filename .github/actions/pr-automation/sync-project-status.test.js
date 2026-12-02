const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PROJECT_ID, findPullRequest, isBlocked, isReleasePr, resolveStatus, setStatus, sync } = require('./sync-project-status.js');

const openPr = { state: 'OPEN', isDraft: false, reviewDecision: null };
const reviewedAs = (...states) => ({ latestOpinionatedReviews: { nodes: states.map((state) => ({ state })) } });

test('open draft PR maps to In Progress and open ready PR to Review', () => {
  assert.equal(resolveStatus({ ...openPr, isDraft: true }), 'In Progress');
  assert.equal(resolveStatus(openPr), 'In review');
});

test('approved PR maps to Approved unless changes are also requested', () => {
  assert.equal(resolveStatus({ ...openPr, ...reviewedAs('APPROVED') }, true), 'Approved');
  assert.equal(resolveStatus({ ...openPr, ...reviewedAs('APPROVED', 'CHANGES_REQUESTED') }, true), 'In review');
});

test('PR maps to Approved once codeowner-review passes, with or without an approving review', () => {
  assert.equal(resolveStatus({ ...openPr, ...reviewedAs('APPROVED') }, false), 'In review');
  assert.equal(resolveStatus({ ...openPr, ...reviewedAs('APPROVED') }, true), 'Approved');
  assert.equal(resolveStatus(openPr, true), 'Approved');
  assert.equal(resolveStatus({ ...openPr, ...reviewedAs('CHANGES_REQUESTED') }, true), 'In review');
});

test('blocked PRs keep their draft, review or approved status', () => {
  for (const blocker of [{ reviewDecision: 'CHANGES_REQUESTED' }]) {
    assert.equal(resolveStatus({ ...openPr, ...blocker }), 'In review');
    assert.equal(resolveStatus({ ...openPr, ...blocker, isDraft: true }), 'In Progress');
  }
  assert.equal(resolveStatus({ ...openPr, ...reviewedAs('APPROVED'), isDraft: true }, true), 'In Progress');
});

test('an open ready PR in the merge queue maps to In Queue', () => {
  const queued = { ...openPr, mergeQueueEntry: { id: 'MQE_1' } };
  assert.equal(resolveStatus(queued, true), 'In Queue');
  assert.equal(resolveStatus({ ...queued, isDraft: true }, true), 'In Progress');
  assert.equal(resolveStatus({ ...queued, state: 'MERGED' }, true), 'Done');
});

test('closed or merged PR maps to Done even with requested changes', () => {
  const reviewDecision = 'CHANGES_REQUESTED';
  assert.equal(resolveStatus({ ...openPr, state: 'CLOSED', reviewDecision }), 'Done');
  assert.equal(resolveStatus({ ...openPr, state: 'MERGED', reviewDecision }), 'Done');
});

test('status resolution never references the Triage option', () => {
  const source = fs.readFileSync(path.join(__dirname, 'sync-project-status.js'), 'utf8');
  assert.doesNotMatch(source, /triage/i);
});

test('PR is blocked by requested changes only', () => {
  assert.equal(isBlocked({ ...openPr, reviewDecision: 'CHANGES_REQUESTED' }), true);
  assert.equal(isBlocked({ ...openPr, reviewDecision: 'APPROVED' }), false);
});

const run = { head_sha: 'abc', head_branch: 'fix', head_repository: { full_name: 'fork/r' } };
const listed = (number, { sha = 'abc', ref = 'fix', repo = 'fork/r' } = {}) => ({ number, head: { sha, ref, repo: repo && { full_name: repo } } });
const lookup = (open) => findPullRequest({ paginate: async () => open, rest: { pulls: { list() {} } } }, { payload: { workflow_run: run }, repo: { owner: 'o', repo: 'r' } });

test('a workflow run maps to the open PR with its head sha, branch and repo', async () => {
  const open = [listed(1, { sha: 'other' }), listed(2, { ref: 'other' }), listed(3, { repo: 'other/r' }), listed(4, { repo: null }), listed(5)];
  assert.equal((await lookup(open)).number, 5);
});

test('a workflow run with no matching PR or more than one finds none', async () => {
  assert.equal(await lookup([listed(1, { sha: 'other' })]), undefined);
  assert.equal(await lookup([listed(1), listed(2)]), undefined);
});

test('a PR comment event loads the PR with pulls.get', async () => {
  const github = { rest: { pulls: { get: async ({ pull_number }) => ({ data: { number: pull_number, labels: ['fresh'] } }) } } };
  const repo = { owner: 'o', repo: 'r' };
  assert.deepEqual(await findPullRequest(github, { payload: { issue: { number: 8 } }, repo }), { number: 8, labels: ['fresh'] });
});

test('a PR review event uses the payload PR', async () => {
  const pull_request = { number: 9, labels: ['fresh'] };
  assert.equal(await findPullRequest({}, { payload: { pull_request, review: { state: 'approved' } }, repo: { owner: 'o', repo: 'r' } }), pull_request);
});

test('the codeowner review gate runs on pull_request_review events', () => {
  const action = fs.readFileSync(path.join(__dirname, 'action.yml'), 'utf8');
  assert.match(action, /- name: Codeowner review gate\n      if: \|[^]*?github.event_name == 'pull_request_review' \|\|[^]*?continue-on-error/);
});

test('an empty automation token skips only its steps, then fails the job', () => {
  const steps = fs.readFileSync(path.join(__dirname, 'action.yml'), 'utf8').split('\n    - name: ').slice(1);
  const tokenSteps = steps.filter((step) => step.includes('github-token: ${{ inputs.automation-token }}'));
  const fallbackSteps = steps.filter((step) => /AUTOMATION_TOKEN: \$\{\{ (inputs\.dependencies-token \|\| )?inputs\.automation-token \}\}/.test(step));
  assert.equal(tokenSteps.length, 5);
  assert.equal(fallbackSteps.length, 4);
  for (const step of tokenSteps) assert.match(step.split('\n      uses: ')[0], /inputs.automation-token != ''/, step);
  for (const step of fallbackSteps) assert.match(step, /removeClient: process.env.AUTOMATION_TOKEN \? getOctokit\(process.env.AUTOMATION_TOKEN\) : github|getOctokit, token: process.env.AUTOMATION_TOKEN \}/, step);
  assert.ok(steps.findIndex((step) => step.startsWith('Codeowner review gate')) < steps.length - 1);
  assert.match(steps.at(-1), /^Fail on an empty automation token\n      if: \$\{\{ !cancelled\(\) && inputs.automation-token == '' \}\}\n      shell: bash\n      run: \|\n        echo "::error::[^\n]*\n        exit 1\n$/);
});

test('the project status sync runs on PR comment events', () => {
  const action = fs.readFileSync(path.join(__dirname, 'action.yml'), 'utf8');
  assert.match(action, /- name: Sync project status\n      if: \|[^]*?github.event_name == 'issue_comment' && github.event.issue.pull_request[^]*?uses:/);
});

const actionStep = (name) => fs.readFileSync(path.join(__dirname, 'action.yml'), 'utf8').split('\n    - name: ').find((step) => step.startsWith(`${name}\n`)).split('\n      uses: ')[0];

test('the project status sync runs on every PR event and the workflow runs the codeowner gate handles', () => {
  const step = actionStep('Sync project status');
  assert.match(step, /\n        github.event_name == 'pull_request_target' \|\|\n/);
  assert.equal(step.match(/workflow_run.name\)/g).length, 1);
  assert.ok(step.includes(actionStep('Codeowner review gate').match(/\(github.event_name == 'workflow_run' && contains\(fromJSON\('[^']*'\), github.event.workflow_run.name\)\)/)[0]));
});

test('blocked labelling runs on every open PR event and cannot skip the later steps', () => {
  const step = actionStep('Label blocked PR');
  assert.match(step, /\(github.event_name == 'pull_request_target' && github.event.action != 'closed'\) \|\|\n/);
  assert.match(step, /\n      continue-on-error: true$/);
});

const options = { node: { options: [{ id: 'opt-progress', name: 'In Progress' }, { id: 'opt-review', name: 'In review' }] } };
const trackedGithub = () => {
  const queries = [];
  const updates = [];
  const github = {
    graphql: async (query, variables) => {
      queries.push(query);
      if (/updateProjectV2ItemFieldValue/.test(query)) updates.push(variables.optionId);
      return /ProjectV2SingleSelectField/.test(query) ? options : { addProjectV2ItemById: { item: { id: 'new-item' } } };
    },
  };
  return { github, queries, updates };
};
const inProject = (name) => ({ id: 'PR_1', projectItems: { nodes: [{ id: 'item', project: { id: 'other' } }, { id: 'item', project: { id: PROJECT_ID }, fieldValueByName: { name } }] } });

test('status already set on the project item makes no GraphQL call', async () => {
  const { github, queries } = trackedGithub();
  await setStatus(github, inProject('In review'), 'In review');
  assert.equal(queries.length, 0);
});

test('a different status on an existing project item is updated by its option ID without adding it again', async () => {
  const { github, queries, updates } = trackedGithub();
  await setStatus(github, inProject('In Progress'), 'In review');
  await setStatus(github, inProject('In review'), 'In Progress');
  assert.equal(queries.filter((query) => /ProjectV2SingleSelectField/.test(query)).length, 1);
  assert.equal(queries.some((query) => /addProjectV2ItemById/.test(query)), false);
  assert.deepEqual(updates, ['opt-review', 'opt-progress']);
});

test('a PR missing from the project is added then given its status', async () => {
  const { github, queries } = trackedGithub();
  await setStatus(github, { id: 'PR_1', projectItems: { nodes: [{ id: 'x', project: { id: 'other' } }] } }, 'In review');
  assert.equal(queries.length, 3);
  assert.match(queries[1], /addProjectV2ItemById/);
  assert.match(queries[2], /updateProjectV2ItemFieldValue/);
});

test('a status with no project option fails before changing the project', async () => {
  const { github, queries } = trackedGithub();
  await assert.rejects(setStatus(github, inProject('In review'), 'In Queue'), /no "In Queue" option/);
  assert.equal(queries.length, 1);
});

test('release-please PRs are recognised by their branch', () => {
  assert.equal(isReleasePr({ payload: { pull_request: { head: { ref: 'release-please--branches--main' } } } }), true);
  assert.equal(isReleasePr({ payload: { workflow_run: { head_branch: 'release-please--branches--main' } } }), true);
  assert.equal(isReleasePr({ payload: { pull_request: { head: { ref: 'alexfayers/fix' } } } }), false);
});

test('a scheduled run sets each open PR status from its state and skips release PRs and correct ones', async () => {
  const item = (name) => ({ projectItems: { nodes: [{ id: 'item', project: { id: PROJECT_ID }, fieldValueByName: { name } }] } });
  const nodes = [
    { id: 'P1', ...openPr, headRefName: 'fix', headRefOid: 's1', ...item('In Progress') },
    { id: 'P2', ...openPr, headRefName: 'ok', headRefOid: 's2', ...item('In review') },
    { id: 'P3', ...openPr, headRefName: 'release-please--branches--main', headRefOid: 's3', ...item('In Progress') },
  ];
  const updates = [];
  const github = {
    graphql: async (query, variables) => {
      if (/updateProjectV2ItemFieldValue/.test(query)) {
        updates.push(variables.optionId);
        return {};
      }
      if (/ProjectV2SingleSelectField/.test(query)) return options;
      return { repository: { pullRequests: { nodes, pageInfo: { hasNextPage: false } } } };
    },
    rest: { repos: { getCombinedStatusForRef: async () => ({ data: { statuses: [] } }) } },
  };
  await sync({ github, context: { eventName: 'schedule', repo: { owner: 'o', repo: 'r' }, payload: {} }, core: { info() {} } });
  assert.deepEqual(updates, ['opt-review']);
});

test('the dependency check writes unblocked after the other writers, and the template status comes before the conflict labels', () => {
  const names = fs.readFileSync(path.join(__dirname, 'action.yml'), 'utf8').split('\n    - name: ').slice(1).map((step) => step.split('\n')[0]);
  const at = (name) => names.indexOf(name);
  assert.ok(at('Check dependencies') > Math.max(at('Label blocked PR'), at('Label conflicting PR')));
  assert.ok(at('Check the PR template') >= 0 && at('Check the PR template') < at('Label conflicting PR'));
  for (const name of ['Check dependencies', 'Check the PR template']) assert.match(actionStep(name), /!cancelled\(\)/, name);
  assert.match(actionStep('Check dependencies'), /github.event_name == 'repository_dispatch' && github.event.action == 'dependencies-recheck'/);
});
