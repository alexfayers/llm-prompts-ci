const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { copilotSetupSteps, ignoreDeps } = require('./copilot-setup-steps.js');

const template = fs.readFileSync(path.join(__dirname, '..', '..', 'templates', 'copilot-setup-steps.yml'), 'utf8');
const registry = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'repos.json'), 'utf8'));
const { repos } = registry;

test('checks out every listed repo except the target into .deps without credentials', () => {
  const pinned = template.replace(/actions\/checkout@\S+/, 'actions/checkout@v99');
  const workflow = copilotSetupSteps(pinned, registry, 'cline-hooks');
  assert.ok(workflow.startsWith(pinned));
  assert.equal(
    workflow.slice(pinned.length),
    repos
      .filter(({ repo }) => repo !== 'cline-hooks')
      .map(
        ({ repo, package: pkg }) => `      - uses: actions/checkout@v99
        with:
          repository: \${{ github.repository_owner }}/${repo}
          path: .deps/${pkg}
          persist-credentials: false
`,
      )
      .join(''),
  );
});

test('reads only the contents of the repo', () => {
  assert.match(template, /^permissions:\n {2}contents: read$/m);
  assert.match(template, /^ {2}copilot-setup-steps:$/m);
});

test('checks out exactly the other repos for every repo in repos.json', () => {
  for (const { repo: target } of repos) {
    const checkouts = [...copilotSetupSteps(template, registry, target).matchAll(/^ {10}repository: \$\{\{ github\.repository_owner \}\}\/(\S+)$/gm)];
    assert.deepEqual(
      checkouts.map(([, repo]) => repo),
      repos.map(({ repo }) => repo).filter((repo) => repo !== target),
    );
  }
});

test('keeps a comment after the checkout version', () => {
  const commented = template.replace(/(actions\/checkout@\S+)/, '$1 # v7.0.0');
  assert.match(copilotSetupSteps(commented, registry, 'cline-hooks'), /^ {6}- uses: actions\/checkout@\S+ # v7\.0\.0\n {8}with:$/m);
});

test('fails clearly when the template has no checkout step', () => {
  assert.throws(() => copilotSetupSteps('jobs: {}\n', repos, 'cline-hooks'), /no actions\/checkout step/);
});

test('adds .deps/ to .gitignore on its own line once', () => {
  assert.equal(ignoreDeps(''), '.deps/\n');
  assert.equal(ignoreDeps('dist/'), 'dist/\n.deps/\n');
  assert.equal(ignoreDeps('dist/\n'), 'dist/\n.deps/\n');
  assert.equal(ignoreDeps('.deps/\ndist/\n'), '.deps/\ndist/\n');
});
