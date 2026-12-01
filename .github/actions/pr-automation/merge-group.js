const { setUnblocked, isBlockedLabel, UNBLOCKED_CONTEXT } = require('../blocked/blocked.js');

const PR_ONLY_CHECKS = ['pr-template-check', 'check-dependencies', 'codeowner-review'];
const UP_TO_DATE_CONTEXT = 'up-to-date';
const QUEUE_REF = /^refs\/heads\/gh-readonly-queue\/.+\/pr-(\d+)-[0-9a-f]+$/;
const GET_QUEUE_STATE = 'query($owner: String!, $repo: String!, $number: Int!) { repository(owner: $owner, name: $repo) { pullRequest(number: $number) { id isInMergeQueue } } }';

const isPrOnly = (context) => PR_ONLY_CHECKS.some((name) => context === name || context.endsWith(` / ${name}`));

function checkRunState({ status, conclusion }) {
  if (status !== 'completed') return 'pending';
  return ['success', 'neutral', 'skipped'].includes(conclusion) ? 'success' : 'failure';
}

async function prHeadState(github, repo, sha, context) {
  const statuses = await github.paginate(github.rest.repos.listCommitStatusesForRef, { ...repo, ref: sha, per_page: 100 });
  const status = statuses.sort((a, b) => b.id - a.id).find((status) => status.context === context);
  if (status) return status.state === 'error' ? 'failure' : status.state;
  const runs = await github.paginate(github.rest.checks.listForRef, { ...repo, ref: sha, check_name: context, per_page: 100 });
  const latest = runs.sort((a, b) => b.id - a.id)[0];
  return latest ? checkRunState(latest) : 'failure';
}

async function passMergeGroup({ github, context, core }) {
  const { head_ref: headRef, head_sha: sha } = context.payload.merge_group;
  const number = Number(QUEUE_REF.exec(headRef)?.[1]);
  if (!number) {
    await github.rest.repos.createCommitStatus({ ...context.repo, sha, context: UNBLOCKED_CONTEXT, state: 'failure', description: `No PR number in ${headRef}` });
    return;
  }
  const { data: pr } = await github.rest.pulls.get({ ...context.repo, pull_number: number });
  const rules = await github.paginate(github.rest.repos.getBranchRules, { ...context.repo, branch: pr.base.ref, per_page: 100 });
  const required = rules.filter(({ type }) => type === 'required_status_checks').flatMap(({ parameters }) => parameters.required_status_checks.map(({ context }) => context));
  const states = [];
  for (const name of new Set(required.filter(isPrOnly))) states.push([name, await prHeadState(github, context.repo, pr.head.sha, name)]);
  if (required.includes(UP_TO_DATE_CONTEXT)) states.push([UP_TO_DATE_CONTEXT, 'success']);
  for (const [name, state] of states) {
    await github.rest.repos.createCommitStatus({ ...context.repo, sha, context: name, state, description: `Copied from PR #${number}` });
  }
  await setUnblocked({ github, repo: context.repo, sha, names: pr.labels.map(({ name }) => name), blockedState: 'failure' });
  core.info(`Copied the PR-only checks of PR #${number} to merge group ${sha}`);
}

async function dequeue(github, core, { owner, repo, issue_number: number }, label) {
  const { repository: { pullRequest: pr } } = await github.graphql(GET_QUEUE_STATE, { owner, repo, number });
  if (!pr?.isInMergeQueue) return;
  await github.graphql('mutation($id: ID!) { dequeuePullRequest(input: { id: $id }) { clientMutationId } }', { id: pr.id });
  core.info(`Removed PR #${number} from the merge queue: it has the ${label} label`);
}

async function dequeueBlocked({ github, context, core }) {
  const { label, pull_request: pr } = context.payload;
  if (isBlockedLabel(label.name)) await dequeue(github, core, { ...context.repo, issue_number: pr.number }, label.name);
}

module.exports = { passMergeGroup, dequeueBlocked, dequeue };
