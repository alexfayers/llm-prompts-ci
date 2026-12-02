const BLOCKED = 'blocked';
const REASON_PREFIX = `${BLOCKED}:`;
const UNBLOCKED_CONTEXT = 'unblocked';

function isBlockedLabel(name) {
  return name === BLOCKED || (name.startsWith(REASON_PREFIX) && name.slice(REASON_PREFIX.length).trim() !== '');
}

function unblockedStatus(names, blockedState = 'pending') {
  const blocking = names.filter(isBlockedLabel);
  return {
    state: blocking.length > 0 ? blockedState : 'success',
    description: blocking.length > 0 ? `Blocked by labels: ${blocking.join(', ')}` : 'No blocked labels',
  };
}

async function setUnblocked({ github, repo, sha, names, blockedState }) {
  await github.rest.repos.createCommitStatus({ ...repo, sha, context: UNBLOCKED_CONTEXT, ...unblockedStatus(names, blockedState) });
}

async function syncUnblocked({ github, repo, number }) {
  const { data: pr } = await github.rest.pulls.get({ ...repo, pull_number: number });
  const status = unblockedStatus(pr.labels.map(({ name }) => name));
  const { data: { statuses } } = await github.rest.repos.getCombinedStatusForRef({ ...repo, ref: pr.head.sha });
  if (statuses.some(({ context, state, description }) => context === UNBLOCKED_CONTEXT && state === status.state && description === status.description)) {
    return;
  }
  await github.rest.repos.createCommitStatus({ ...repo, sha: pr.head.sha, context: UNBLOCKED_CONTEXT, ...status });
}

module.exports = { setUnblocked, syncUnblocked, isBlockedLabel, REASON_PREFIX, UNBLOCKED_CONTEXT };
