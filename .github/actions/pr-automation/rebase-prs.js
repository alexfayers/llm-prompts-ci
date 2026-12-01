const { isRenovate } = require('./label-pr.js');
const { isBlockedLabel } = require('../blocked/blocked.js');
const { hasReviewRequirements } = require('./sync-project-status.js');

const ACTIVE_LABEL = { name: 'auto-rebase-active', color: '0e8a16', description: 'The next PR selected for merging on its base branch' };
const UP_TO_DATE_CONTEXT = 'up-to-date';
const HOLD_LIMIT_MS = 30 * 60 * 1000;
const HELD_TOO_LONG = 'Held too long, push to retry';
const WORKFLOW_CHANGED = 'Main changed a workflow file: rebase by hand';
const SKIPPED_UNTIL_PUSH = [HELD_TOO_LONG, WORKFLOW_CHANGED];
const WORKFLOW_PERMISSION_ERROR = /refusing to allow a GitHub App to create or update workflow/i;
const statusLists = new WeakMap();
const PR_FIELDS = 'id number state createdAt baseRefName headRefOid isDraft mergeable reviewDecision latestOpinionatedReviews(first: 100) { nodes { state } pageInfo { hasNextPage } } autoMergeRequest { enabledAt } author { login } labels(first: 100) { nodes { name } pageInfo { hasNextPage } } reviewThreads(first: 100) { nodes { isResolved } pageInfo { hasNextPage } }';
const LIST_OPEN_PRS = `query($owner: String!, $repo: String!, $cursor: String) {
  repository(owner: $owner, name: $repo) {
    pullRequests(states: OPEN, first: 100, after: $cursor) {
      nodes { ${PR_FIELDS} }
      pageInfo { hasNextPage endCursor }
    }
  }
}`;
const GET_PR = `query($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) { pullRequest(number: $number) { ${PR_FIELDS} } }
}`;
const updateBranch = (method) => `mutation($id: ID!, $head: GitObjectID!) {
  updatePullRequestBranch(input: {pullRequestId: $id, expectedHeadOid: $head, updateMethod: ${method}}) { clientMutationId }
}`;
const REBASE_BRANCH = updateBranch('REBASE');
const MERGE_BRANCH = updateBranch('MERGE');
const hasLabel = (pr, name) => pr.labels.nodes.some((label) => label.name === name);
const excluded = (pr) => pr.state !== 'OPEN' || pr.isDraft || !pr.autoMergeRequest || isRenovate(pr.author?.login) || pr.labels.nodes.some(({ name }) => isBlockedLabel(name)) || pr.mergeable === 'CONFLICTING' || pr.reviewDecision === 'CHANGES_REQUESTED' || pr.latestOpinionatedReviews?.nodes.some(({ state }) => state === 'CHANGES_REQUESTED');
const awaitingReview = (pr) => pr.reviewDecision === 'REVIEW_REQUIRED';
const oldestFirst = (a, b) => a.createdAt.localeCompare(b.createdAt) || a.number - b.number;

async function rebaseBranch(github, core, pr) {
  const variables = { id: pr.id, head: pr.headRefOid };
  try {
    await github.graphql(REBASE_BRANCH, variables);
    return false;
  } catch (error) {
    core.info(`Rebase of #${pr.number} failed, updating by merge: ${error.message}`);
  }
  try {
    await github.graphql(MERGE_BRANCH, variables);
  } catch (error) {
    core.warning(`Failed to update #${pr.number}: ${error.message}`);
    return WORKFLOW_PERMISSION_ERROR.test(error.message);
  }
  return false;
}

async function behindBy(github, repo, base, pr) {
  const { data } = await github.rest.repos.compareCommitsWithBasehead({ ...repo, basehead: `${base}...${pr.headRefOid}` });
  return data.behind_by;
}

function commitStatuses(github, repo, pr) {
  if (!statusLists.has(pr)) statusLists.set(pr, github.paginate(github.rest.repos.listCommitStatusesForRef, { ...repo, ref: pr.headRefOid, per_page: 100 }));
  return statusLists.get(pr);
}

const branchRules = (github, repo, branch) => github.paginate(github.rest.repos.getBranchRules, { ...repo, branch, per_page: 100 });
const requiresUpToDate = async (github, repo, branch) => (await branchRules(github, repo, branch)).some(({ type, parameters }) => type === 'required_status_checks' && parameters.required_status_checks.some(({ context }) => context === UP_TO_DATE_CONTEXT));

async function requiredResults(github, repo, pr) {
  const rules = await branchRules(github, repo, pr.baseRefName);
  if (rules.some(({ type, parameters }) => type === 'pull_request' && parameters.required_review_thread_resolution) && pr.reviewThreads.nodes.some(({ isResolved }) => !isResolved)) return 'failure';
  const required = rules.filter(({ type }) => type === 'required_status_checks').flatMap(({ parameters }) => parameters.required_status_checks).filter(({ context }) => context !== UP_TO_DATE_CONTEXT);
  if (!required.length) return 'success';
  const [runs, statuses] = await Promise.all([
    github.paginate(github.rest.checks.listForRef, { ...repo, ref: pr.headRefOid, per_page: 100 }),
    commitStatuses(github, repo, pr),
  ]);
  const apps = new Map();
  const states = [];
  for (const { context, integration_id: app } of required) {
    const bound = app != null && app !== -1;
    const run = runs.filter((run) => run.name === context && (!bound || run.app?.id === app)).sort((a, b) => b.id - a.id || (b.started_at || '').localeCompare(a.started_at || ''))[0];
    let status;
    for (const candidate of statuses.filter((status) => status.context === context).sort((a, b) => b.id - a.id)) {
      if (bound) {
        const slug = candidate.creator?.type === 'Bot' && candidate.creator.login?.match(/^(.+)\[bot\]$/)?.[1];
        if (!slug) continue;
        if (!apps.has(slug)) {
          const { data } = await github.request('GET /apps/{app_slug}', { app_slug: slug });
          apps.set(slug, data.id);
        }
        if (apps.get(slug) !== app) continue;
      }
      status = candidate;
      break;
    }
    if (!run && !status) states.push('pending');
    if (run) {
      const passed = ['success', 'neutral', 'skipped'].includes(run.conclusion);
      const failed = ['failure', 'timed_out', 'cancelled', 'action_required', 'startup_failure', 'stale'].includes(run.conclusion);
      states.push(run.status !== 'completed' ? 'pending' : passed ? 'success' : failed ? 'failure' : 'pending');
    }
    if (status) states.push(['failure', 'error'].includes(status.state) ? 'failure' : status.state === 'success' ? 'success' : 'pending');
  }
  return states.includes('failure') ? 'failure' : states.every((state) => state === 'success') ? 'success' : 'pending';
}

async function skipReason(github, repo, pr) {
  const statuses = (await commitStatuses(github, repo, pr)).filter(({ context }) => context === UP_TO_DATE_CONTEXT).sort((a, b) => b.id - a.id);
  if (statuses[0]?.state !== 'success') return SKIPPED_UNTIL_PUSH.find((description) => description === statuses[0]?.description);
  const runEnd = statuses.findIndex(({ state }) => state !== 'success');
  if (Date.now() - Date.parse(statuses[(runEnd === -1 ? statuses.length : runEnd) - 1].created_at) > HOLD_LIMIT_MS) return HELD_TOO_LONG;
}

async function advance({ github, context, core }, base, ordered, tracked, markPending, stalled, unupdatable) {
  const incumbents = ordered.filter((pr) => hasLabel(pr, ACTIVE_LABEL.name));
  let selected;
  for (const pr of incumbents) {
    if (!excluded(pr) && tracked(pr) && await requiredResults(github, context.repo, pr) !== 'failure' && !await stalled(pr)) {
      selected = pr;
      break;
    }
  }
  for (const pr of incumbents.filter((pr) => pr !== selected)) {
    await markPending(pr);
    await github.rest.issues.removeLabel({ ...context.repo, issue_number: pr.number, name: ACTIVE_LABEL.name });
  }
  if (!selected) {
    for (const pr of ordered) {
      if (tracked(pr) && !excluded(pr) && !awaitingReview(pr) && pr.mergeable === 'MERGEABLE' && await hasReviewRequirements(github, context.repo, pr.headRefOid) && await requiredResults(github, context.repo, pr) === 'success' && !await stalled(pr)) {
        selected = pr;
        break;
      }
    }
    if (!selected) return;
    try {
      await github.rest.issues.createLabel({ ...context.repo, ...ACTIVE_LABEL });
    } catch (error) {
      if (error.status !== 422) throw error;
    }
    await github.rest.issues.addLabels({ ...context.repo, issue_number: selected.number, labels: [ACTIVE_LABEL.name] });
  }
  const { repository: current } = await github.graphql(GET_PR, { ...context.repo, number: selected.number });
  const pr = current.pullRequest;
  if (!pr || pr.labels.pageInfo?.hasNextPage || pr.latestOpinionatedReviews?.pageInfo?.hasNextPage || pr.reviewThreads?.pageInfo?.hasNextPage) throw new Error(`Cannot revalidate active PR #${selected.number}`);
  if (excluded(pr) || awaitingReview(pr) || !hasLabel(pr, ACTIVE_LABEL.name) || pr.mergeable !== 'MERGEABLE' || pr.baseRefName !== base || pr.headRefOid !== selected.headRefOid) return;
  if (await requiredResults(github, context.repo, pr) !== 'success' || !await hasReviewRequirements(github, context.repo, pr.headRefOid)) return;
  const behind = await behindBy(github, context.repo, base, pr);
  if (behind > 0 && await rebaseBranch(github, core, pr)) {
    unupdatable.add(pr.number);
    await markPending(selected);
    await github.rest.issues.removeLabel({ ...context.repo, issue_number: selected.number, name: ACTIVE_LABEL.name });
    selected.labels = { nodes: selected.labels.nodes.filter(({ name }) => name !== ACTIVE_LABEL.name) };
    return advance({ github, context, core }, base, ordered, tracked, markPending, stalled, unupdatable);
  }
  return behind === 0 ? pr : undefined;
}

function setUpToDate(github, repo, pr, upToDate, skipDescription) {
  return github.rest.repos.createCommitStatus({ ...repo, sha: pr.headRefOid, context: UP_TO_DATE_CONTEXT, state: upToDate ? 'success' : 'pending', description: upToDate ? 'Up to date with the base branch' : skipDescription || 'Waiting for the rebase queue' });
}

async function rebase({ github, context, core, upToDatePaths = '', statusGithub = github }) {
  const nodes = [];
  let cursor = null;
  do {
    const { repository: { pullRequests } } = await github.graphql(LIST_OPEN_PRS, { ...context.repo, cursor });
    if (pullRequests.nodes.some((pr) => pr.labels.pageInfo?.hasNextPage || pr.latestOpinionatedReviews?.pageInfo?.hasNextPage || pr.reviewThreads?.pageInfo?.hasNextPage) || (pullRequests.pageInfo.hasNextPage && !pullRequests.pageInfo.endCursor)) {
      throw new Error('Incomplete PR metadata; retaining the current rebase selection');
    }
    nodes.push(...pullRequests.nodes);
    cursor = pullRequests.pageInfo.hasNextPage ? pullRequests.pageInfo.endCursor : null;
  } while (cursor);
  const active = await github.paginate(github.rest.issues.listForRepo, { ...context.repo, state: 'all', labels: ACTIVE_LABEL.name, per_page: 100 });
  for (const issue of active.filter((issue) => issue.pull_request && !nodes.some((pr) => pr.number === issue.number))) {
    const { repository } = await github.graphql(GET_PR, { ...context.repo, number: issue.number });
    if (!repository.pullRequest) throw new Error(`Cannot inspect active PR #${issue.number}`);
    if (repository.pullRequest.state !== 'OPEN') {
      await github.rest.issues.removeLabel({ ...context.repo, issue_number: issue.number, name: ACTIVE_LABEL.name });
    }
  }
  const prefixes = upToDatePaths.split('\n').map((prefix) => prefix.trim()).filter(Boolean);
  const queued = new Map();
  for (const { number } of prefixes.length ? nodes : []) {
    const files = await github.paginate(github.rest.pulls.listFiles, { ...context.repo, pull_number: number, per_page: 100 });
    queued.set(number, files.some(({ filename, previous_filename: previous }) => prefixes.some((prefix) => filename.startsWith(prefix) || previous?.startsWith(prefix))));
  }
  const tracked = (pr) => !prefixes.length || queued.get(pr.number);
  const bases = Map.groupBy(nodes, (pr) => pr.baseRefName);
  for (const [base, prs] of bases) {
    if ((await branchRules(github, context.repo, base)).some(({ type }) => type === 'merge_queue')) {
      core.info(`${base} uses the merge queue, so the rebase queue skips it`);
      continue;
    }
    const ordered = prs.sort(oldestFirst);
    const unupdatable = new Set();
    const workflowChanged = async (pr) => unupdatable.has(pr.number) || await skipReason(github, context.repo, pr) === WORKFLOW_CHANGED ? WORKFLOW_CHANGED : undefined;
    if (!prefixes.length && !await requiresUpToDate(github, context.repo, base)) {
      const markUnupdatable = async (pr) => { if (unupdatable.has(pr.number)) await setUpToDate(statusGithub, context.repo, pr, false, WORKFLOW_CHANGED); };
      await advance({ github, context, core }, base, ordered, tracked, markUnupdatable, workflowChanged, unupdatable);
      continue;
    }
    const marked = new Set();
    const stalled = async (pr) => unupdatable.has(pr.number) ? WORKFLOW_CHANGED : skipReason(github, context.repo, pr);
    const markPending = async (pr) => {
      marked.add(pr.number);
      await setUpToDate(statusGithub, context.repo, pr, false, await stalled(pr));
    };
    const current = await advance({ github, context, core }, base, ordered, tracked, markPending, stalled, unupdatable);
    for (const pr of ordered.filter((pr) => pr.number !== current?.number && !marked.has(pr.number))) await setUpToDate(statusGithub, context.repo, pr, !current && !tracked(pr), tracked(pr) && await stalled(pr));
    if (!current) continue;
    const behind = await behindBy(github, context.repo, base, current);
    await setUpToDate(statusGithub, context.repo, current, behind === 0);
    if (behind > 0 && await rebaseBranch(github, core, current)) {
      await setUpToDate(statusGithub, context.repo, current, false, WORKFLOW_CHANGED);
      await github.rest.issues.removeLabel({ ...context.repo, issue_number: current.number, name: ACTIVE_LABEL.name });
    }
  }
}

module.exports = { rebase, ACTIVE_LABEL };
