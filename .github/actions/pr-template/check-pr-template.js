const fs = require('fs');
const path = require('path');
const { findStickyComment, upsertStickyComment } = require('../../scripts/sticky-comment.js');
const { parseTemplateSections, findBodyIssues, countWords, isLockfile, findYappyTier, yappyTiers } = require('../../scripts/pr-body.js');

const MARKER = '<!-- pr-template-check -->';
const YAPPY_MARKER = '<!-- pr-yappy-check -->';
const CANONICAL_REPO = 'llm-prompts-ci';
const CANONICAL_ROOT = path.join(__dirname, '..', '..', '..');
const SHARED_FILES = ['.github/PULL_REQUEST_TEMPLATE.md', '.github/pr-body.json', '.github/scripts/pr-body.js', '.github/AGENTS.shared.md'];
const TEST_FILE = /(^|\/)(tests?|__tests__)\/|(^|\/)test_[^/]*$|[._-]tests?\.[^/]+$/;

function countLines(files) {
  const kept = files.filter((f) => !isLockfile(f.filename));
  const kindOf = (file) => (TEST_FILE.test(file.filename) ? 'test' : 'code');
  const lines = (file, sign) => (file.patch || '').split('\n').filter((l) => l[0] === sign).map((l) => l.slice(1).trim());
  const removed = new Map();
  const counts = { code: { added: 0, deleted: 0 }, test: { added: 0, deleted: 0 } };
  for (const file of kept) {
    for (const text of lines(file, '-')) removed.set(text, [...(removed.get(text) || []), kindOf(file)]);
  }
  for (const file of kept) {
    if (file.patch === undefined) {
      counts[kindOf(file)].added += file.additions;
      counts[kindOf(file)].deleted += file.deletions;
    }
    for (const text of lines(file, '+')) {
      if (removed.get(text)?.length && /\w/.test(text)) removed.get(text).pop();
      else counts[kindOf(file)].added += 1;
    }
  }
  for (const kinds of removed.values()) {
    for (const kind of kinds) counts[kind].deleted += 1;
  }
  return counts;
}

async function checkYappy({ github, context, body }) {
  const pr = context.payload.pull_request;
  const files = await github.paginate(github.rest.pulls.listFiles, {
    owner: context.repo.owner,
    repo: context.repo.repo,
    pull_number: pr.number,
    per_page: 100,
  });
  const words = countWords(body || '');
  const counts = countLines(files);
  const total = counts.code.added + counts.code.deleted + counts.test.added + counts.test.deleted;
  const tier = findYappyTier(words, total);
  const issue = { owner: context.repo.owner, repo: context.repo.repo, issue_number: pr.number };

  for (const { name } of pr.labels || []) {
    if (name !== tier?.label && yappyTiers.some((t) => t.label === name)) {
      await github.rest.issues.removeLabel({ ...issue, name });
    }
  }

  const moreTests = counts.test.added > counts.code.added;
  const existing = await findStickyComment(github, context, YAPPY_MARKER);
  if (tier || moreTests) {
    const lines = [];
    if (tier) {
      await github.rest.issues.addLabels({ ...issue, labels: [tier.label] });
      lines.push(`This PR is ${tier.label}.\n`, `- What + Why: ${words} words (${tier.label} above ${tier.words})`);
    }
    const tierSuffix = tier ? `${tier.label} above ${tier.lines} total, ` : '';
    lines.push(`- Changed lines: ${total} (${tierSuffix}moved lines and lockfiles excluded)`);
    for (const [kind, { added, deleted }] of Object.entries(counts)) {
      const net = added - deleted;
      lines.push(`- ${kind[0].toUpperCase()}${kind.slice(1)} lines: +${added} new / -${deleted} old (net ${net > 0 ? '+' : ''}${net})`);
    }
    if (moreTests) lines.push('- More test lines than code is kinda CRAZY');
    await upsertStickyComment(github, context, YAPPY_MARKER, lines.join('\n'), existing);
  } else if (existing) {
    await upsertStickyComment(github, context, YAPPY_MARKER, 'This PR is no longer yappy.', existing);
  }
}

async function findDriftedFiles(github, context) {
  if (context.repo.repo === CANONICAL_REPO) {
    return [];
  }
  const { head, base } = context.payload.pull_request;
  const read = (file, ref) =>
    github.rest.repos
      .getContent({ ...context.repo, path: file, ref, mediaType: { format: 'raw' } })
      .then(({ data }) => data, (error) => {
        if (error.status === 404) return null;
        throw error;
      });
  const drifted = [];
  for (const file of SHARED_FILES) {
    const copy = await read(file, head.sha);
    if (copy === fs.readFileSync(path.join(CANONICAL_ROOT, file), 'utf8')) continue;
    if (copy !== null || (await read(file, base.sha)) !== null) {
      drifted.push(file);
    }
  }
  return drifted;
}

async function check({ github, context, core }) {
  const pr = context.payload.pull_request;
  const body = pr && ((await github.rest.pulls.get({ ...context.repo, pull_number: pr.number })).data.body ?? '');
  if (pr) {
    try {
      await checkYappy({ github, context, body });
    } catch (error) {
      core.warning(`Yappy check skipped: ${error.message}`);
    }
  }
  if (!pr || pr.user?.type === 'Bot') {
    return;
  }

  const templateSections = parseTemplateSections(fs.readFileSync(path.join(CANONICAL_ROOT, SHARED_FILES[0]), 'utf8'));
  const issues = [
    ...findBodyIssues(templateSections, body),
    ...(await findDriftedFiles(github, context)).map((file) => `"${file}" does not match the ${CANONICAL_REPO} copy`),
  ];

  const existing = await findStickyComment(github, context, MARKER);

  if (issues.length > 0) {
    core.setFailed(`PR template check failed:\n${issues.map((m) => `- ${m}`).join('\n')}`);
    await upsertStickyComment(
      github,
      context,
      MARKER,
      `The PR template check failed:\n\n${issues.map((m) => `- ${m}`).join('\n')}`,
      existing
    );
    return;
  }

  if (existing) {
    await upsertStickyComment(github, context, MARKER, 'PR template check passed.', existing);
  }
}

module.exports = { check, SHARED_FILES };
