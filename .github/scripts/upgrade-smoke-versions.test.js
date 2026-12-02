const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const script = path.join(__dirname, 'upgrade-smoke-versions.sh');

function run({ installed, before, now, registry: text }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'upgrade-smoke-versions-'));
  const registry = path.join(dir, 'repos.json');
  fs.writeFileSync(registry, text ?? JSON.stringify({ repos: Object.keys(installed).map((name) => ({ package: name, repo: `${name}-repo` })) }));
  const python = path.join(dir, 'python');
  fs.writeFileSync(python, `#!/bin/sh\njq -r --arg tool "$3" '.[$tool]' <<'EOF'\n${JSON.stringify(installed)}\nEOF\n`);
  fs.writeFileSync(path.join(dir, 'gh'), `#!/bin/sh\njq -er --arg repo "$4" '.[$repo]' <<'EOF'\n${JSON.stringify(now)}\nEOF\n`);
  fs.chmodSync(python, 0o755);
  fs.chmodSync(path.join(dir, 'gh'), 0o755);
  const env = { ...process.env, GITHUB_ACTIONS: '', PATH: `${dir}:${process.env.PATH}`, OWNER: 'owner', LATEST: JSON.stringify(before) };
  return spawnSync('sh', [script, registry, python], { env, encoding: 'utf8' });
}

test('passes when each tool is at the latest release found before the install', () => {
  const { status, stdout } = run({ installed: { tool: '1.0.0' }, before: { tool: 'v1.0.0' }, now: { 'owner/tool-repo': 'v1.0.0' } });
  assert.strictEqual(status, 0);
  assert.match(stdout, /tool: installed 1\.0\.0, latest release v1\.0\.0/);
});

test('passes when a tool got a release published during the install', () => {
  const { status, stdout } = run({ installed: { tool: '1.1.0' }, before: { tool: 'v1.0.0' }, now: { 'owner/tool-repo': 'v1.1.0' } });
  assert.strictEqual(status, 0);
  assert.match(stdout, /tool: installed 1\.1\.0, latest release v1\.1\.0/);
});

test('fails when a tool is not at its latest release', () => {
  const { status, stderr } = run({ installed: { tool: '0.9.0' }, before: { tool: 'v1.0.0' }, now: { 'owner/tool-repo': 'v1.0.0' } });
  assert.notStrictEqual(status, 0);
  assert.match(stderr, /upgrade-smoke: tool is installed at 0\.9\.0, not its latest release v1\.0\.0/);
});

test('fails when the registry cannot be read', () => {
  const { status, stderr } = run({ installed: {}, before: {}, now: {}, registry: 'not json' });
  assert.notStrictEqual(status, 0);
  assert.match(stderr, /parse error/);
});

test('fails with the repo name when the latest release lookup fails', () => {
  const { status, stderr } = run({ installed: { tool: '1.1.0' }, before: { tool: 'v1.0.0' }, now: {} });
  assert.notStrictEqual(status, 0);
  assert.match(stderr, /upgrade-smoke: could not read the latest release of owner\/tool-repo for tool, installed at 1\.1\.0/);
});
