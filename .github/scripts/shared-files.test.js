const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { sync } = require('./shared-files.js');

const ROOT = path.join(__dirname, '..', '..');

test('sync writes every shared file to its place in the caller repo', () => {
  const target = fs.mkdtempSync(path.join(os.tmpdir(), 'shared-files-'));
  const workflow = path.join(target, '.github', 'workflows', 'project-automation.yml');
  fs.mkdirSync(path.dirname(workflow), { recursive: true });
  fs.writeFileSync(workflow, 'jobs:\n  automate:\n    with:\n      own-input: kept\n');

  sync(target, 'cline-hooks', 'o');

  const read = (file) => fs.readFileSync(path.join(target, file), 'utf8');
  assert.strictEqual(read('.github/pr-body.json'), fs.readFileSync(path.join(ROOT, '.github', 'pr-body.json'), 'utf8'));
  assert.ok(fs.existsSync(path.join(target, 'src/cline_hooks/state/tool_paths.py')));
  assert.match(read('tests/test_path_migration.py'), /^from cline_hooks\.state import tool_paths$/m);
  assert.match(read('release-please-config.json'), /'cline-hooks'/);
  assert.match(read('.github/workflows/project-automation.yml'), /uses: o\/llm-prompts-ci\/\.github\/workflows\/pr-automation\.yml@main/);
  assert.match(read('.github/workflows/project-automation.yml'), /own-input: kept/);
});
