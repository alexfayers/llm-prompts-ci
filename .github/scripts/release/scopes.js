const SCOPED_ENTRY = /^\* \*\*([^*]+?):\*\* (.*)$/;
const PLAIN_ENTRY = /^\* (.*)$/;
const SCOPE_HEADING = /^#### (.+)$/;
const SECTION_HEADING = /^### (.+)$/;
const BREAKING = '⚠ BREAKING CHANGES';
const UNSCOPED = '';

function addEntry(groups, scope, line) {
  const scoped = line.match(SCOPED_ENTRY);
  const entryScope = scoped ? scoped[1] : scope;
  if (!groups.has(entryScope)) {
    groups.set(entryScope, []);
  }
  const entry = [scoped ? `* ${scoped[2]}` : line];
  groups.get(entryScope).push(entry);
  return entry;
}

function parseSection(lines) {
  const groups = new Map([[UNSCOPED, []]]);
  let scope = UNSCOPED;
  let entry = null;
  let used = 0;
  let kept = 0;
  for (const line of lines) {
    const heading = line.match(SCOPE_HEADING);
    if (heading) {
      scope = heading[1];
    } else if (PLAIN_ENTRY.test(line)) {
      entry = addEntry(groups, scope, line);
    } else if (/^\s+\S/.test(line) && entry) {
      entry.push(line);
    } else if (line.trim()) {
      break;
    }
    used += 1;
    if (line.trim()) {
      kept = used;
    }
  }
  return { groups, used: kept };
}

function renderSection(groups) {
  return [...groups]
    .filter(([, entries]) => entries.length)
    .flatMap(([scope, entries]) => [
      ...(scope === UNSCOPED ? [] : [`#### ${scope}`, '']),
      ...entries.flat(),
      '',
    ])
    .slice(0, -1);
}

function groupByScope(markdown) {
  const lines = markdown.split('\n');
  const out = [];
  for (let i = 0; i < lines.length; ) {
    const section = lines[i].match(SECTION_HEADING);
    out.push(lines[i]);
    i += 1;
    if (!section || section[1] === BREAKING) {
      continue;
    }
    const { groups, used } = parseSection(lines.slice(i));
    const body = renderSection(groups);
    out.push(...(body.length ? ['', ...body] : []));
    i += used;
  }
  return out.join('\n');
}

const VERSION_HEADING = /^## /m;

function groupNewestVersion(changelog) {
  const start = changelog.search(VERSION_HEADING);
  if (start === -1) {
    return changelog;
  }
  const next = changelog.slice(start + 1).search(VERSION_HEADING);
  const end = next === -1 ? changelog.length : start + 1 + next;
  return changelog.slice(0, start) + groupByScope(changelog.slice(start, end)) + changelog.slice(end);
}

module.exports = { groupByScope, groupNewestVersion };
