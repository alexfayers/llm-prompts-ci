const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { parseArgs } = require('node:util');

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const BEFORE = '(?<![\\w.-])';
const AFTER = '(?![\\w-]|\\.(?!git\\b)\\w)';

function pairs(registry) {
  return { ci: `${registry.owner}/${registry.ci}`, ...Object.fromEntries(registry.repos.map(({ repo, package: pkg }) => [pkg, `${registry.owner}/${repo}`])) };
}

function fixText(text, from, to) {
  const target = pairs(to);
  const map = new Map(Object.entries(pairs(from)).filter(([key]) => target[key]).map(([key, old]) => [old, target[key]]));
  const pattern = [...map.keys()].sort((a, b) => b.length - a.length).map(escapeRegExp).join('|');
  return text.replace(new RegExp(`${BEFORE}(?:${pattern})${AFTER}`, 'g'), (old) => map.get(old));
}

const NAME = '[\\w-]+(?:\\.(?!git\\b)[\\w-]+)*';
const PREFIX = '(?:github\\.com[/:]|githubusercontent\\.com/|github>|uses: |repository: |-R |--repo |repos/)';
const REF = new RegExp(`(?:${PREFIX}|${BEFORE}(?=[\\w-]+/${NAME}#\\d))([\\w-]+)/(${NAME})`, 'g');

const names = (registry) => [registry.ci, ...registry.repos.flatMap(({ repo, package: pkg }) => [repo, pkg])];

function checkText(text, registry, from) {
  const current = new Set(Object.values(pairs(registry)));
  const currentNames = new Set([registry.ci, ...registry.repos.map(({ repo }) => repo)]);
  const owners = new Set([registry.owner, from?.owner]);
  const all = new Set([...names(registry), ...(from ? names(from) : [])]);
  const distinct = new Set([...all].filter((name) => !currentNames.has(name)));
  return text.split('\n').flatMap((line, index) =>
    [...line.matchAll(REF)]
      .filter(([, owner, name]) => all.has(name) && !current.has(`${owner}/${name}`) && (owners.has(owner) || distinct.has(name)))
      .map(([, owner, name]) => ({ line: index + 1, pair: `${owner}/${name}` })));
}

const USES = new RegExp(`uses: ([\\w-]+/${NAME})(/[^@\\s]*)?@(\\S+)`, 'g');

const gh = async (route) => JSON.parse(execFileSync('gh', ['api', route], { encoding: 'utf8' }));

async function verify(dir, registry, from, uncached) {
  const cache = new Map();
  const api = (route) => cache.get(route) ?? cache.set(route, uncached(route)).get(route);
  const target = pairs(registry);
  const current = new Set(Object.values(target));
  const uses = trackedFiles(dir).flatMap(({ name, text }) =>
    text.split('\n').flatMap((line, index) =>
      [...line.matchAll(USES)]
        .filter(([, pair]) => current.has(pair))
        .map(([ref, pair, route = '', version]) => ({
          where: `${name}:${index + 1}: ${ref.slice('uses: '.length)}`,
          route: route ? `repos/${pair}/contents${route}?ref=${version}` : `repos/${pair}/commits/${version}`,
        }))));
  const problems = [];
  for (const { where, route } of uses) {
    await api(route).catch((error) => problems.push(`${where} does not resolve: ${error.message}`));
  }
  for (const [key, old] of Object.entries(from ? pairs(from) : {})) {
    if (!target[key]) continue;
    const name = await api(`repos/${old}`).then(({ full_name: fullName }) => fullName, (error) => error.message);
    if (name !== target[key]) problems.push(`${old} resolves to ${name}, not ${target[key]}`);
  }
  return problems;
}

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

function trackedFiles(dir) {
  return execFileSync('git', ['-C', dir, 'ls-files', '-z'], { encoding: 'utf8' })
    .split('\0')
    .filter((name) => name && path.basename(name) !== 'CHANGELOG.md')
    .map((name) => ({ name, file: path.join(dir, name) }))
    .filter(({ file }) => fs.existsSync(file) && fs.lstatSync(file).isFile())
    .map((entry) => ({ ...entry, text: fs.readFileSync(entry.file, 'utf8') }))
    .filter(({ text }) => !text.includes('\0'));
}

function fixAll(dir, from, to) {
  for (const { file, text } of trackedFiles(dir)) {
    const fixed = fixText(text, from, to);
    if (fixed !== text) fs.writeFileSync(file, fixed);
  }
}

function checkAll(dir, registry, fromPath, env) {
  const ci = pairs(registry).ci;
  if (env.WORKFLOW_REPOSITORY && env.WORKFLOW_REPOSITORY !== ci) {
    throw new Error(`repos.json names ${ci}, but this workflow runs as ${env.WORKFLOW_REPOSITORY}`);
  }
  const from = fromPath && readJson(fromPath);
  return trackedFiles(dir).flatMap(({ name, text }) => checkText(text, registry, from).map(({ line, pair }) => `${name}:${line}: ${pair}`));
}

async function run(argv, env = process.env, api = gh) {
  const { values, positionals: [dir] } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { fix: { type: 'boolean' }, check: { type: 'string' }, verify: { type: 'string' }, from: { type: 'string' }, to: { type: 'string' } },
  });
  if (values.fix) fixAll(dir, readJson(values.from), readJson(values.to));
  if (values.check) {
    const problems = checkAll(dir, readJson(values.check), values.from, env);
    if (problems.length) throw new Error(problems.join('\n'));
  }
  if (values.verify) {
    const problems = await verify(dir, readJson(values.verify), values.from && readJson(values.from), api);
    if (problems.length) throw new Error(problems.join('\n'));
  }
}

if (require.main === module) {
  run(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}

module.exports = { fixText, run };
