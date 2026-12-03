const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { parseArgs } = require('node:util');

const SETTINGS = [
  'allow_auto_merge',
  'allow_squash_merge',
  'allow_merge_commit',
  'allow_rebase_merge',
  'delete_branch_on_merge',
  'allow_update_branch',
  'squash_merge_commit_title',
  'squash_merge_commit_message',
  'web_commit_signoff_required',
  'has_issues',
  'has_wiki',
  'has_projects',
  'has_discussions',
  'default_branch',
];
const RULESET = ['target', 'enforcement', 'conditions', 'rules'];
const FILE = path.join(__dirname, '..', 'repo-settings.json');
const REGISTRY = path.join(__dirname, '..', 'repos.json');

const pick = (object, keys) => Object.fromEntries(keys.map((key) => [key, object[key]]));

// Sorts object keys and array items, since GitHub treats every array in a ruleset as a set.
function normalise(value) {
  if (Array.isArray(value)) {
    return value.map(normalise).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, normalise(value[key])]));
  }
  return value;
}

function diff(want, got, where = []) {
  const isObject = (value) => value && typeof value === 'object' && !Array.isArray(value);
  if (isObject(want) && isObject(got)) {
    return [...new Set([...Object.keys(want), ...Object.keys(got)])].sort().flatMap((key) => diff(want[key], got[key], [...where, key]));
  }
  return JSON.stringify(want) === JSON.stringify(got) ? [] : [{ path: where.join('.'), want, got }];
}

const repoNames = (registry) => [...registry.repos.map(({ repo }) => repo), registry.ci];

async function snapshot(registry, api) {
  const repos = {};
  for (const repo of repoNames(registry)) {
    const route = `repos/${registry.owner}/${repo}`;
    const rulesets = {};
    for (const { id, name } of await api(`${route}/rulesets?includes_parents=false&per_page=100`)) {
      if (name in rulesets) throw new Error(`${repo} has more than one ruleset named ${name}`);
      rulesets[name] = pick(await api(`${route}/rulesets/${id}`), RULESET);
    }
    const settings = await api(route);
    const missing = SETTINGS.filter((key) => !(key in settings));
    if (missing.length) throw new Error(`${repo} settings lack ${missing.join(', ')}`);
    repos[repo] = { settings: pick(settings, SETTINGS), rulesets };
  }
  return normalise(repos);
}

const gh = async (route) => JSON.parse(execFileSync('gh', ['api', route], { encoding: 'utf8' }));

const show = (value) => (value === undefined ? 'missing' : JSON.stringify(value));

async function run(argv, api = gh, file = FILE) {
  const { values } = parseArgs({ args: argv, options: { check: { type: 'boolean' }, write: { type: 'boolean' } } });
  if (!values.check === !values.write) throw new Error('usage: repo-settings.js --check | --write');
  const live = await snapshot(JSON.parse(fs.readFileSync(REGISTRY, 'utf8')), api);
  if (values.write) fs.writeFileSync(file, `${JSON.stringify(live, null, 2)}\n`);
  if (values.check) {
    const problems = diff(normalise(JSON.parse(fs.readFileSync(file, 'utf8'))), live);
    if (problems.length) {
      throw new Error(problems.map(({ path: where, want, got }) => `${where}: want ${show(want)}, got ${show(got)}`).join('\n'));
    }
  }
}

if (require.main === module) {
  run(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}

module.exports = { SETTINGS, diff, normalise, run, snapshot };
