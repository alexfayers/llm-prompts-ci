const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { SHARED_FILES } = require('../actions/pr-template/check-pr-template.js');

const ciWorkflow = fs.readFileSync(path.join(__dirname, '..', 'workflows', 'ci.yml'), 'utf8');

test('ci.yml gives each pull request one group and each other run its own group', () => {
  assert.match(
    ciWorkflow,
    /^concurrency:\n {2}group: ci-\$\{\{ github\.event\.pull_request\.number \|\| github\.run_id \}\}\n {2}cancel-in-progress: true$/m,
  );
});

const read = (...parts) => fs.readFileSync(path.join(__dirname, '..', '..', ...parts), 'utf8');

test('sync-shared-files.yml copies every tool path module to each repo folder', () => {
  const sync = read('.github', 'workflows', 'sync-shared-files.yml');
  const modules = fs.readdirSync(path.join(__dirname, '..', '..', 'templates', 'paths')).filter((name) => name.endsWith('.py'));
  assert.deepStrictEqual(modules.sort(), ['path_migration.py', 'tool_paths.py']);
  assert.match(sync, /- templates\/paths\/\*\.py/);
  assert.match(sync, /cp templates\/paths\/\*\.py "target\/\$PATHS_DIR\/"/);
  for (const dir of ['src/llm_prompts', 'src/cline_hooks/state', 'src/mcp_memory']) {
    assert.ok(sync.includes(`paths-dir: ${dir}\n`), dir);
  }
});

test('sync-shared-files.yml copies every file the PR template check compares', () => {
  const sync = read('.github', 'workflows', 'sync-shared-files.yml');
  for (const file of SHARED_FILES) {
    assert.ok(sync.includes(`      - ${file}\n`), file);
  }
  assert.ok(sync.includes(`cp --parents ${SHARED_FILES.join(' ')} target/\n`));
});

test('paths-parity.yml compares the modules the sync copies', () => {
  assert.match(read('.github', 'workflows', 'paths-parity.yml'), /for name in tool_paths\.py path_migration\.py; do/);
});
