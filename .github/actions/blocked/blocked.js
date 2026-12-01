const BLOCKED = 'blocked';
const REASON_PREFIX = `${BLOCKED}:`;
const UNBLOCKED_CONTEXT = 'unblocked';

function isBlockedLabel(name) {
  return name === BLOCKED || (name.startsWith(REASON_PREFIX) && name.slice(REASON_PREFIX.length).trim() !== '');
}

async function setUnblocked({ github, repo, sha, names, blockedState = 'pending' }) {
  const blocking = names.filter(isBlockedLabel);
  await github.rest.repos.createCommitStatus({
    ...repo,
    sha,
    context: UNBLOCKED_CONTEXT,
    state: blocking.length > 0 ? blockedState : 'success',
    description: blocking.length > 0 ? `Blocked by labels: ${blocking.join(', ')}` : 'No blocked labels',
  });
}

async function syncUnblocked({ github, repo, number }) {
  const { data: pr } = await github.rest.pulls.get({ ...repo, pull_number: number });
  await setUnblocked({ github, repo, sha: pr.head.sha, names: pr.labels.map(({ name }) => name) });
}

module.exports = { setUnblocked, syncUnblocked, isBlockedLabel, REASON_PREFIX, UNBLOCKED_CONTEXT };
