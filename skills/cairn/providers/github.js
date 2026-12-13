#!/usr/bin/env node
// GitHub provider adapter. It implements contract.md over `git` and `gh`,
// using the user's existing `gh` login.

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { KINDS, SETUP_FILE, BASE, git, currentBranch, gitMessage, sleep, run, fail, gitRemote, readDraft, readBody, flags, cli, matchItems } = require('./lib.js');

const PROVIDER = 'github';
const HOST = 'github.com';

// Parse a git remote URL into { host, owner, name }, or null if it is not an
// owner/name remote. Handles scp-style (git@host:o/r.git) and URL forms
// (https://, ssh://, git://), with or without .git and trailing slashes.
function parseRemote(url) {
  if (typeof url !== 'string') return null;
  const value = url.trim();
  let host;
  let repoPath;

  const scp = /^(?:[^@/\s]+@)?([^:/\s]+):(?!\/)(.+)$/.exec(value);
  if (scp && !/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
    host = scp[1];
    repoPath = scp[2];
  } else {
    let parsed;
    try {
      parsed = new URL(value);
    } catch {
      return null;
    }
    if (!['https:', 'http:', 'ssh:', 'git:'].includes(parsed.protocol)) return null;
    host = parsed.hostname;
    repoPath = parsed.pathname;
  }

  const parts = repoPath.replace(/^\/+|\/+$/g, '').replace(/\.git$/, '').split('/');
  if (parts.length !== 2 || parts.some((p) => !p)) return null;
  return { host: host.toLowerCase(), owner: parts[0], name: parts[1] };
}

function target({ exec = run, cwd } = {}) {
  const remote = gitRemote({ exec, cwd });
  if (!remote.ok) return remote;

  const parsed = parseRemote(remote.url);
  if (!parsed || parsed.host !== HOST) {
    return fail(
      'NOT_THIS_PROVIDER',
      `The ${remote.remote} remote (${remote.url}) is not a ${HOST} repository.`,
      `Use a ${HOST} remote, for example: git remote set-url ${remote.remote} git@github.com:OWNER/REPO.git`,
    );
  }
  return {
    ok: true,
    provider: PROVIDER,
    target: `${parsed.owner}/${parsed.name}`,
    owner: parsed.owner,
    name: parsed.name,
    remote: remote.remote,
  };
}

const LOGIN_FIX = 'Run gh auth login in your host shell, then ask again.';

// Is gh logged in to github.com? `gh auth status --json` exits 0 either way,
// so read the active account's state. Only login and state are read.
// Tokens, token sources, and scopes are never copied into the result.
function auth({ exec = run } = {}) {
  const r = exec('gh', ['auth', 'status', '--json', 'hosts', '--hostname', HOST]);
  if (r.missing) {
    return fail('CLI_MISSING', 'The GitHub CLI (gh) is not installed.', 'Install it from https://cli.github.com, then run gh auth login.');
  }
  let data;
  try {
    data = JSON.parse(r.stdout);
  } catch {
    return fail('CLI_MISSING', 'This version of the GitHub CLI cannot report login status as JSON.', 'Update gh from https://cli.github.com.');
  }
  const accounts = (data && data.hosts && data.hosts[HOST]) || [];
  const active = accounts.find((a) => a.active);
  if (!active) {
    return fail('NOT_LOGGED_IN', `gh is not logged in to ${HOST}.`, LOGIN_FIX);
  }
  if (active.state !== 'success') {
    return fail('NOT_LOGGED_IN', `The gh login for ${active.login} on ${HOST} is not working (${active.state}).`, LOGIN_FIX);
  }
  return { ok: true, provider: PROVIDER, login: active.login };
}

// GitHub repository roles, lowest first.
const LEVELS = ['READ', 'TRIAGE', 'WRITE', 'MAINTAIN', 'ADMIN'];

// The lowest role each contract action needs, and whether it needs issues
// turned on. Add a row only when a feature needs it, and test every row.
const ACTIONS = {
  comment: { level: 'READ', doing: 'commenting' },
  'create-item': { level: 'READ', issues: true, doing: 'creating issues' },
  label: { level: 'TRIAGE', issues: true, doing: 'labeling issues' },
  'link-child': { level: 'TRIAGE', issues: true, doing: 'linking sub-issues' },
  'close-item': { level: 'TRIAGE', issues: true, doing: 'closing issues' },
  'record-release': { level: 'WRITE', doing: 'recording a release' },
  push: { level: 'WRITE', doing: 'pushing a branch' },
  'propose-change': { level: 'WRITE', doing: 'opening a pull request' },
  merge: { level: 'WRITE', doing: 'merging a pull request' },
  release: { level: 'WRITE', doing: 'publishing a release' },
};

function rank(level) {
  return LEVELS.indexOf(level);
}

// What may the user do on the repository? With `action`, check that one
// action before Cairn attempts it, and name the gap in plain language.
function access({ exec = run, cwd, repo, action } = {}) {
  if (action !== undefined && !ACTIONS[action]) {
    return fail('UNKNOWN_ACTION', `The GitHub provider does not know the action "${action}".`, `Use one of: ${Object.keys(ACTIONS).join(', ')}.`);
  }
  if (!repo) {
    const t = target({ exec, cwd });
    if (!t.ok) return t;
    repo = t.target;
  }

  const r = exec('gh', ['repo', 'view', repo, '--json', 'nameWithOwner,viewerPermission,hasIssuesEnabled'], { cwd });
  if (r.missing) {
    return fail('CLI_MISSING', 'The GitHub CLI (gh) is not installed.', 'Install it from https://cli.github.com, then run gh auth login.');
  }
  if (!r.ok) {
    if (/gh auth login/.test(r.stderr)) return fail('NOT_LOGGED_IN', `gh is not logged in to ${HOST}.`, LOGIN_FIX);
    return fail(
      'TARGET_UNAVAILABLE',
      `${repo} was not found, or your gh account cannot see it.`,
      `Check the remote URL, or ask an owner of ${repo} for access.`,
    );
  }

  const data = JSON.parse(r.stdout);
  const permission = LEVELS.includes(data.viewerPermission) ? data.viewerPermission : 'NONE';
  const issues = data.hasIssuesEnabled === true;
  const can = (a) => rank(permission) >= rank(ACTIONS[a].level) && (!ACTIONS[a].issues || issues);
  const allowed = Object.keys(ACTIONS).filter(can);

  if (action !== undefined && !can(action)) {
    const need = ACTIONS[action];
    if (need.issues && !issues) {
      return fail('FEATURE_DISABLED', `Issues are turned off for ${data.nameWithOwner}, so ${need.doing} is not possible.`, `A repository admin can turn on Issues in ${data.nameWithOwner}'s Settings → General → Features.`);
    }
    return fail(
      'MISSING_PERMISSION',
      `You have ${permission} access to ${data.nameWithOwner}; ${need.doing} needs ${need.level}.`,
      `Ask a repository admin for ${need.level} access to ${data.nameWithOwner}.`,
    );
  }

  return { ok: true, provider: PROVIDER, target: data.nameWithOwner, permission, issues, allowed };
}

// Everything the setup check needs, in one call. A failed step leaves the
// steps after it with that same failure, instead of extra calls that fail
// the same way.
function check({ exec = run, cwd } = {}) {
  const t = target({ exec, cwd });
  const a = auth({ exec });
  let acc;
  if (!t.ok) acc = t;
  else if (!a.ok) acc = a;
  else acc = access({ exec, cwd, repo: t.target });

  const first = [t, a, acc].find((r) => !r.ok);
  const head = first
    ? { ok: false, code: first.code, message: first.message, fix: first.fix }
    : { ok: true, provider: PROVIDER };
  return { ...head, target: t, auth: a, access: acc };
}

// Kind labels: the backup on typed items, and the only marker where no type
// exists. Colors apply only when Cairn creates the label. An existing label is
// never changed.
const KIND_LABELS = {
  bug: { color: 'D73A4A', description: 'Something is not working' },
  epic: { color: '3E4B9E', description: 'Why the work exists and what success looks like' },
  feature: { color: '0E8A16', description: 'A capability a persona gains' },
  task: { color: 'C5DEF5', description: 'An engineering step that delivers a feature' },
};

function providerError(what, r) {
  const detail = (r.stderr || r.stdout || '').trim().split('\n')[0] || 'no details';
  return fail('PROVIDER_ERROR', `GitHub rejected ${what}: ${detail}`, 'Check the message above, then try again.');
}

// Run `gh api` and parse its JSON. `body` is sent as the JSON request body.
function api({ exec, cwd }, args, body) {
  const full = ['api', ...args];
  if (body !== undefined) full.push('--input', '-');
  const r = exec('gh', full, { cwd, input: body === undefined ? undefined : JSON.stringify(body) });
  if (r.missing) return { ok: false, result: fail('CLI_MISSING', 'The GitHub CLI (gh) is not installed.', 'Install it from https://cli.github.com, then run gh auth login.') };
  if (!r.ok) {
    if (/gh auth login/.test(r.stderr)) return { ok: false, result: fail('NOT_LOGGED_IN', `gh is not logged in to ${HOST}.`, LOGIN_FIX) };
    return { ok: false, r };
  }
  return { ok: true, data: r.stdout.trim() ? JSON.parse(r.stdout) : null };
}

// GET every page of a list endpoint. `extra` adds flags, such as a header.
function apiList(ctx, url, extra = []) {
  const res = api(ctx, ['--paginate', '--slurp', ...extra, url]);
  if (res.ok) res.data = res.data.flat();
  return res;
}

// The repository's enabled issue type names. Empty when the repository has
// none, or when the GitHub host doesn't support issue types.
function issueTypes(ctx, repo) {
  const [owner, name] = repo.split('/');
  const query = 'query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { issueTypes(first: 50) { nodes { name isEnabled } } } }';
  const res = api(ctx, ['graphql', '-f', `query=${query}`, '-f', `owner=${owner}`, '-f', `name=${name}`]);
  const nodes = res.ok && res.data && res.data.data && res.data.data.repository && res.data.data.repository.issueTypes
    ? res.data.data.repository.issueTypes.nodes
    : [];
  return nodes.filter((n) => n.isEnabled).map((n) => n.name);
}

// How a kind is recorded on GitHub: the native issue type with the same name
// if the repository has one, with the kind label as a backup. Without a type,
// the label alone.
function kindSpec(kind, types) {
  const type = types.find((t) => t.toLowerCase() === kind);
  return type ? { via: 'type', type, label: kind } : { via: 'label', label: kind };
}

// Create the label, or confirm it exists. Uses no --force, which would
// overwrite an existing label's color and description.
function ensureLabel({ exec, repo, kind }) {
  const { color, description } = KIND_LABELS[kind];
  const r = exec('gh', ['label', 'create', kind, '--repo', repo, '--color', color, '--description', description]);
  if (r.ok || /already exists/.test(r.stderr)) return { ok: true };
  return providerError(`creating the "${kind}" label`, r);
}

function toItem(issue) {
  return { id: String(issue.number), url: issue.html_url, title: issue.title };
}

// Open issues of one kind, oldest first. In a repository with types this
// matches the type OR the legacy label, so older label-only issues are found.
// Uses the issue listing, not search, because GitHub's search index lags
// behind new issues.
function openOfKind(ctx, repo, spec) {
  const queries = [`labels=${encodeURIComponent(spec.label)}`];
  if (spec.via === 'type') queries.unshift(`type=${encodeURIComponent(spec.type)}`);
  const byNumber = new Map();
  for (const q of queries) {
    const res = apiList(ctx, `repos/${repo}/issues?state=open&per_page=100&${q}`);
    if (!res.ok) return res;
    for (const issue of res.data) {
      if (!issue.pull_request) byNumber.set(issue.number, issue);
    }
  }
  return { ok: true, data: [...byNumber.values()].sort((a, b) => a.number - b.number) };
}

function failed(res, what) {
  return res.result || providerError(what, res.r);
}

// Open items of one kind, oldest first.
function listItems({ exec = run, cwd, kind } = {}) {
  const t = target({ exec, cwd });
  if (!t.ok) return t;
  const ctx = { exec, cwd };
  const spec = kindSpec(kind, issueTypes(ctx, t.target));
  const res = openOfKind(ctx, t.target, spec);
  if (!res.ok) return failed(res, `listing ${kind} issues`);
  return { ok: true, provider: PROVIDER, kind, via: spec.via, items: res.data.map(toItem) };
}

function isKind(issue, spec) {
  return (spec.via === 'type' && issue.type && issue.type.name === spec.type)
    || issue.labels.some((l) => (typeof l === 'string' ? l : l.name) === spec.label);
}

const sameTitle = (a, b) => a.trim() === b.trim();

// Find the existing item to update. With a parent, look among the parent's
// open children of this kind. Then look for an orphan of this kind with
// the same title and no parent, such as one left by a run that stopped
// before linking.
function findExisting(ctx, repo, spec, title, parent) {
  if (parent) {
    const kids = apiList(ctx, `repos/${repo}/issues/${parent}/sub_issues?per_page=100`);
    if (!kids.ok) return kids;
    const child = kids.data.find((i) => i.state === 'open' && isKind(i, spec) && sameTitle(i.title, title));
    if (child) return { ok: true, issue: child, linked: true };
  }
  const open = openOfKind(ctx, repo, spec);
  if (!open.ok) return open;
  for (const issue of open.data.filter((i) => sameTitle(i.title, title))) {
    if (!parent) return { ok: true, issue, linked: false };
    const p = api(ctx, [`repos/${repo}/issues/${issue.number}/parent`]);
    if (!p.ok && p.r && /404|Not Found/.test(p.r.stderr)) return { ok: true, issue, linked: false };
  }
  return { ok: true, issue: null, linked: false };
}

// Link a child under a parent. GitHub's sub_issue_id is the child's
// database id, not its issue number. An existing link counts as success.
function linkChild(ctx, repo, parent, child) {
  const res = api(ctx, ['-X', 'POST', `repos/${repo}/issues/${parent}/sub_issues`, '-F', `sub_issue_id=${child.id}`]);
  if (res.ok || (res.r && /duplicate sub-issues/.test(res.r.stderr))) return { ok: true };
  return failed(res, `linking #${child.number} under #${parent}`);
}

// Create a work item, or update the open one of the same kind and title.
// With `parent`, the item is a child of that item: duplicates are matched
// among its children, and a new item is linked under it. With `id`, update
// that open item, title included, which is how an item is renamed.
function saveItem({ exec = run, cwd, kind, file, parent, id } = {}) {
  const draft = readDraft(file);
  if (!draft.ok) return draft;

  const t = target({ exec, cwd });
  if (!t.ok) return t;
  const repo = t.target;
  const ctx = { exec, cwd };

  for (const action of parent ? ['create-item', 'label', 'link-child'] : ['create-item', 'label']) {
    const a = access({ exec, cwd, repo, action });
    if (!a.ok) return a;
  }

  if (parent) {
    const p = api(ctx, [`repos/${repo}/issues/${parent}`]);
    if (!p.ok) {
      if (p.result) return p.result;
      return fail('TARGET_UNAVAILABLE', `Parent #${parent} was not found in ${repo}.`, 'Check the parent item number.');
    }
  }

  // The type is the kind where one exists. The label is always set too,
  // as a backup that any tool or filter can read.
  const spec = kindSpec(kind, issueTypes(ctx, repo));
  const label = ensureLabel({ exec, repo, kind });
  if (!label.ok) return label;

  let found;
  if (id) {
    const got = api(ctx, [`repos/${repo}/issues/${id}`]);
    if (!got.ok && !(got.r && /404|Not Found/.test(got.r.stderr))) return failed(got, `reading #${id}`);
    const issue = got.ok ? got.data : null;
    if (!issue || issue.pull_request || issue.state !== 'open' || !isKind(issue, spec)) {
      return fail('TARGET_UNAVAILABLE', `#${id} is not an open ${kind} in ${repo}.`, `Check the number, or save without --id to create the ${kind}.`);
    }
    found = { ok: true, issue, linked: false };
  } else {
    found = findExisting(ctx, repo, spec, draft.title, parent);
    if (!found.ok) return failed(found, `listing ${kind} issues`);
  }
  const existing = found.issue;

  const res = existing
    ? api(ctx, ['-X', 'PATCH', `repos/${repo}/issues/${existing.number}`], id ? { title: draft.title, body: draft.body } : { body: draft.body })
    : api(ctx, ['-X', 'POST', `repos/${repo}/issues`], {
      title: draft.title,
      body: draft.body,
      labels: [spec.label],
      ...(spec.via === 'type' ? { type: spec.type } : {}),
    });
  if (!res.ok) return failed(res, existing ? `updating #${existing.number}` : `creating the ${kind}`);

  // An existing item missing the backup label gets it added. POST adds to
  // the label set, whereas PATCH with labels would replace it.
  if (existing && !existing.labels.some((l) => (typeof l === 'string' ? l : l.name) === spec.label)) {
    const add = api(ctx, ['-X', 'POST', `repos/${repo}/issues/${existing.number}/labels`], { labels: [spec.label] });
    if (!add.ok) return failed(add, `labeling #${existing.number}`);
  }

  const result = { ok: true, provider: PROVIDER, kind, via: spec.via, created: !existing, item: toItem(res.data) };
  if (parent) {
    const link = found.linked ? { ok: true } : linkChild(ctx, repo, parent, res.data);
    if (!link.ok) return link;
    result.parent = String(parent);
    result.linked = !found.linked;
  }
  return result;
}

// The contract kind of an issue: its type if that names a kind, otherwise
// a legacy kind label, otherwise null.
function kindOf(issue) {
  const type = issue.type && issue.type.name.toLowerCase();
  if (KINDS.includes(type)) return type;
  const label = issue.labels.map((l) => (typeof l === 'string' ? l : l.name)).find((l) => KINDS.includes(l));
  return label || null;
}

// The pull requests that close an issue, merged or not: the contract's
// "changes". Only GraphQL exposes this link.
function closingChanges(ctx, repo, id) {
  const [owner, name] = repo.split('/');
  const query = 'query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { issue(number: $number) { closedByPullRequestsReferences(first: 50, includeClosedPrs: true) { nodes { number url state } } } } }';
  const res = api(ctx, ['graphql', '-f', `query=${query}`, '-f', `owner=${owner}`, '-f', `name=${name}`, '-F', `number=${id}`]);
  if (!res.ok) return res;
  const nodes = res.data.data.repository.issue.closedByPullRequestsReferences.nodes;
  return { ok: true, data: nodes.map((n) => ({ id: String(n.number), url: n.url, state: n.state.toLowerCase() })) };
}

// One item, with its comments, children, parent, and closing changes, for
// reading before planning or summarizing.
function getItem({ exec = run, cwd, id } = {}) {
  const t = target({ exec, cwd });
  if (!t.ok) return t;
  const repo = t.target;
  const ctx = { exec, cwd };

  const issue = api(ctx, ['-H', FULL, `repos/${repo}/issues/${id}`]);
  if (!issue.ok) {
    if (issue.result) return issue.result;
    return fail('TARGET_UNAVAILABLE', `#${id} was not found in ${repo}, or your gh account cannot see it.`, 'Check the item number.');
  }
  const comments = apiList(ctx, `repos/${repo}/issues/${id}/comments?per_page=100`, ['-H', FULL]);
  if (!comments.ok) return failed(comments, `reading comments on #${id}`);
  const children = apiList(ctx, `repos/${repo}/issues/${id}/sub_issues?per_page=100`);
  if (!children.ok) return failed(children, `reading sub-issues of #${id}`);
  const parent = api(ctx, [`repos/${repo}/issues/${id}/parent`]);
  if (!parent.ok && !(parent.r && /404/.test(parent.r.stderr))) return failed(parent, `reading the parent of #${id}`);
  const changes = closingChanges(ctx, repo, id);
  if (!changes.ok) return failed(changes, `reading the pull requests that close #${id}`);

  const i = issue.data;
  return {
    ok: true,
    provider: PROVIDER,
    item: { ...toItem(i), kind: kindOf(i), state: i.state, body: i.body || '', images: imagesOf(i.body_html), parent: parent.ok ? String(parent.data.number) : null },
    comments: comments.data.map((c) => ({ id: String(c.id), author: c.user && c.user.login, body: c.body, url: c.html_url, at: c.created_at, cairn: isCairn(c.body), images: imagesOf(c.body_html) })),
    children: children.data.map((c) => ({ id: String(c.number), title: c.title, kind: kindOf(c), state: c.state })),
    changes: changes.data,
  };
}

// The fields find-item reports for each match.
function toMatch(issue) {
  return { id: String(issue.number), title: issue.title, kind: kindOf(issue), state: issue.state, url: issue.html_url };
}

// Turn what the user said into an item in this repository: a number
// ("42" or "#42"), an issue URL, or a plain description matched against
// open issue titles. Reads the open issue listing rather than search,
// because GitHub's search index lags behind new issues.
function findItem({ exec = run, cwd, query } = {}) {
  const t = target({ exec, cwd });
  if (!t.ok) return t;
  const repo = t.target;
  const ctx = { exec, cwd };
  const text = query.trim();
  const done = (matches, exact) => ({ ok: true, provider: PROVIDER, query: text, matches, exact });

  let id = (/^#?(\d+)$/.exec(text) || [])[1];
  if (!id && /^https?:\/\//i.test(text)) {
    let url;
    try {
      url = new URL(text);
    } catch {
      url = null;
    }
    const parts = url ? url.pathname.replace(/^\/+|\/+$/g, '').split('/') : [];
    const there = url && url.hostname.toLowerCase() === HOST && parts.length >= 2 ? `${parts[0]}/${parts[1]}` : null;
    if (!there || there.toLowerCase() !== repo.toLowerCase()) {
      return fail(
        'NOT_THIS_PROVIDER',
        `${text} is not in ${repo}, the repository this clone works on.`,
        `Give an item in ${repo}, or run Cairn from a clone of the repository that link points to.`,
      );
    }
    if (parts.length !== 4 || parts[2] !== 'issues' || !/^\d+$/.test(parts[3])) {
      return fail('TARGET_UNAVAILABLE', `${text} is not a link to an issue in ${repo}.`, `Link to an issue, such as https://${HOST}/${repo}/issues/42.`);
    }
    id = parts[3];
  }

  if (id) {
    const issue = api(ctx, [`repos/${repo}/issues/${id}`]);
    if (!issue.ok) {
      if (issue.result) return issue.result;
      return fail('TARGET_UNAVAILABLE', `#${id} was not found in ${repo}, or your gh account cannot see it.`, 'Check the item number.');
    }
    if (issue.data.pull_request) {
      return fail(
        'TARGET_UNAVAILABLE',
        `#${id} is a pull request, not a work item.`,
        'Name the issue it delivers, or ask to address the feedback on the pull request.',
      );
    }
    return done([toMatch(issue.data)], true);
  }

  const open = apiList(ctx, `repos/${repo}/issues?state=open&per_page=100`);
  if (!open.ok) return failed(open, 'listing open issues');
  const { matches, exact } = matchItems(text, open.data.filter((i) => !i.pull_request).map(toMatch));
  return done(matches, exact);
}

function findItemArgs(args) {
  const f = flags(args, ['query']);
  if (!f || !f.query || !f.query.trim()) return null;
  return findItem({ query: f.query });
}

function getItemArgs(args) {
  const f = flags(args, ['id']);
  if (!f || !/^\d+$/.test(f.id || '')) return null;
  return getItem({ id: f.id });
}

// Put the listed children first, in that order. Unlisted children keep
// their relative order after them. Moves only children that are out of
// place, using GitHub's native reprioritize endpoint with database ids.
function orderChildren({ exec = run, cwd, parent, ids } = {}) {
  const t = target({ exec, cwd });
  if (!t.ok) return t;
  const repo = t.target;
  const ctx = { exec, cwd };

  const a = access({ exec, cwd, repo, action: 'link-child' });
  if (!a.ok) return a;

  const kids = apiList(ctx, `repos/${repo}/issues/${parent}/sub_issues?per_page=100`);
  if (!kids.ok) {
    if (kids.result) return kids.result;
    return fail('TARGET_UNAVAILABLE', `#${parent} was not found in ${repo}.`, 'Check the parent item number.');
  }
  const byNumber = new Map(kids.data.map((k) => [String(k.number), k]));
  const missing = ids.filter((id) => !byNumber.has(id));
  if (missing.length) {
    return fail('TARGET_UNAVAILABLE', `Not children of #${parent}: ${missing.map((m) => `#${m}`).join(', ')}.`, `Link them under #${parent} first, or leave them out of the order.`);
  }

  const current = kids.data.map((k) => String(k.number));
  const desired = [...ids, ...current.filter((n) => !ids.includes(n))];
  const order = [...current];
  let moved = 0;
  for (let i = 0; i < desired.length; i += 1) {
    if (order[i] === desired[i]) continue;
    const child = byNumber.get(desired[i]);
    const anchor = i === 0 ? { before_id: byNumber.get(order[0]).id } : { after_id: byNumber.get(desired[i - 1]).id };
    const res = api(ctx, ['-X', 'PATCH', `repos/${repo}/issues/${parent}/sub_issues/priority`], { sub_issue_id: child.id, ...anchor });
    if (!res.ok) return failed(res, `moving #${desired[i]} under #${parent}`);
    order.splice(order.indexOf(desired[i]), 1);
    order.splice(i, 0, desired[i]);
    moved += 1;
  }
  return { ok: true, provider: PROVIDER, parent: String(parent), order: desired, moved };
}

function orderChildrenArgs(args) {
  const f = flags(args, ['parent', 'ids']);
  if (!f || !/^\d+$/.test(f.parent || '') || !/^\d+(,\d+)*$/.test(f.ids || '')) return null;
  const ids = f.ids.split(',');
  if (new Set(ids).size !== ids.length) return null;
  return orderChildren({ parent: f.parent, ids });
}

// Every Cairn comment ends with a hidden marker, so people and tools can tell
// it is Cairn's. A keyed marker makes a comment updatable: posting with the
// same key edits that comment instead of adding another.
function marker(key) {
  return key ? `<!-- cairn key=${key} -->` : '<!-- cairn -->';
}

// The line a new version of a keyed comment adds, linking the one before.
const replacesLine = (url) => `_Replaces an [earlier version](${url})._`;
const REPLACES_LINE = /^_Replaces an \[earlier version\]\(\S+\)\._$/;

// The draft a Cairn comment was posted from: its body without the marker
// and the replaces line that Cairn adds.
function draftOf(body) {
  const keep = (body || '').split('\n').filter((l) => !MARKER_LINE.test(l.trim()) && !REPLACES_LINE.test(l.trim()));
  return keep.join('\n').trim();
}

// Comment on an item. Cairn never edits a posted comment, so people and
// agents who replied to it keep their context. With a key, a re-run with
// new text posts a new version that links to the latest one; identical
// text posts nothing.
function comment({ exec = run, cwd, id, file, key } = {}) {
  const body = readBody(file);
  if (!body.ok) return body;

  const t = target({ exec, cwd });
  if (!t.ok) return t;
  const repo = t.target;
  const ctx = { exec, cwd };

  const a = access({ exec, cwd, repo, action: 'comment' });
  if (!a.ok) return a;

  const issue = api(ctx, [`repos/${repo}/issues/${id}`]);
  if (!issue.ok) {
    if (issue.result) return issue.result;
    return fail('TARGET_UNAVAILABLE', `#${id} was not found in ${repo}.`, 'Check the item number.');
  }

  const mark = marker(key);

  let latest = null;
  if (key) {
    const list = apiList(ctx, `repos/${repo}/issues/${id}/comments?per_page=100`);
    if (!list.ok) return failed(list, `reading comments on #${id}`);
    latest = list.data.filter((c) => (c.body || '').split('\n').some((line) => line.trim() === mark)).pop() || null;
  }

  const toComment = (c) => ({ id: String(c.id), url: c.html_url });
  if (latest && draftOf(latest.body) === body.text.trim()) {
    return { ok: true, provider: PROVIDER, comment: toComment(latest), created: false, changed: false, replaces: null };
  }
  const text = latest ? `${body.text}\n\n${replacesLine(latest.html_url)}\n\n${mark}` : `${body.text}\n\n${mark}`;
  const res = api(ctx, ['-X', 'POST', `repos/${repo}/issues/${id}/comments`], { body: text });
  if (!res.ok) return failed(res, `commenting on #${id}`);
  return { ok: true, provider: PROVIDER, comment: toComment(res.data), created: true, changed: true, replaces: latest ? toComment(latest) : null };
}

function commentArgs(args) {
  const f = flags(args, ['on', 'file', 'key']);
  if (!f || !/^\d+$/.test(f.on || '') || !f.file) return null;
  if (f.key !== undefined && !/^[a-z0-9][a-z0-9._-]*$/i.test(f.key)) return null;
  return comment({ id: f.on, file: f.file, key: f.key });
}

// --- Changes: a branch, its pushed commits, and the pull request for it ---

const NOT_ON_CHANGE_FIX = 'Start a change first: run start-change --for <item>.';

// Fail unless the clone is on a change branch. Cairn never commits to,
// pushes, or proposes the base branch itself.
function changeBranch(ctx, doing) {
  const branch = currentBranch(ctx);
  if (!branch) return fail('NOT_ON_CHANGE', `The clone is not on a branch, so there is nothing to ${doing}.`, NOT_ON_CHANGE_FIX);
  if (branch === BASE) return fail('NOT_ON_CHANGE', `The clone is on ${BASE}. Cairn does not ${doing} ${BASE}.`, NOT_ON_CHANGE_FIX);
  return { ok: true, branch };
}

function gitFailed(what, r, fix = 'Check the message above, then try again.') {
  return fail('PROVIDER_ERROR', `git could not ${what}: ${gitMessage(r)}`, fix);
}

// The commit a branch points to on the remote, or null when it is not there.
function remoteHead(ctx, remote, branch) {
  const r = git(ctx, ['ls-remote', '--heads', remote, `refs/heads/${branch}`]);
  if (!r.ok) return { ok: false, r };
  return { ok: true, sha: r.stdout.trim().split(/\s+/)[0] || null };
}

// The branch name for an item: its kind and number, then a short name for
// the work, such as `feature-109/epic-comment-only`. The item reference is
// always the part before the `/`, so a tool can read it back.
function branchName(kind, id, name) {
  return `${kind || 'item'}-${id}/${name}`;
}

// Start the work on an item, or go back to it: one branch per item, made
// from the latest base branch. The branch is linked to the item, which
// makes GitHub close the item when the pull request merges. With `partial`,
// the change delivers only part of the item, so the branch is plain. A new
// branch needs `name`. Branches with the old names, `<id>-<title>` and
// `<id>-<name>`, are still found. A dirty working tree is refused, never
// stashed.
function startChange({ exec = run, cwd, id, name, partial = false, kind } = {}) {
  const t = target({ exec, cwd });
  if (!t.ok) return t;
  const repo = t.target;
  const ctx = { exec, cwd };

  const a = access({ exec, cwd, repo, action: 'push' });
  if (!a.ok) return a;
  if (TRACKER_KEY.test(id)) return startKeyedChange(ctx, t, { key: id, name, kind });

  const issue = api(ctx, [`repos/${repo}/issues/${id}`]);
  if (!issue.ok) {
    if (issue.result) return issue.result;
    return fail('TARGET_UNAVAILABLE', `#${id} was not found in ${repo}, or your gh account cannot see it.`, 'Check the item number.');
  }
  if (issue.data.pull_request) {
    return fail('TARGET_UNAVAILABLE', `#${id} is a pull request, not a work item.`, 'Name the issue the change is for.');
  }

  // The branch this item already has, if any.
  let branch = null;
  const named = name ? branchName(kindOf(issue.data), id, name) : null;
  if (partial) {
    if (!name) return nameNeeded(id);
    branch = named;
    // A partial branch made before the current naming.
    const legacy = `${id}-${name}`;
    const has = (b) => git(ctx, ['rev-parse', '--verify', '--quiet', `refs/heads/${b}`]).ok || git(ctx, ['ls-remote', '--exit-code', '--heads', t.remote, `refs/heads/${b}`]).ok;
    if (!has(branch) && has(legacy)) branch = legacy;
  } else {
    const listed = exec('gh', ['issue', 'develop', '--list', String(id), '--repo', repo], { cwd });
    if (!listed.ok) return providerError(`listing the branches linked to #${id}`, listed);
    branch = listed.stdout.split('\n').map((l) => l.split('\t')[0].trim()).filter(Boolean)[0] || null;
  }
  const done = (created) => ({ ok: true, provider: PROVIDER, branch, created, linked: !partial });

  const current = currentBranch(ctx);
  if (branch && current === branch) return done(false);

  if (dirty(ctx)) {
    return fail(
      'DIRTY_TREE',
      `The working tree has changes that are not committed, and the clone is on ${current || 'no branch'}, not on the branch for #${id}.`,
      'Commit, stash, or discard those changes yourself, then ask again. Cairn does not stash or discard them for you.',
    );
  }

  const fetched = git(ctx, ['fetch', t.remote, BASE]);
  if (!fetched.ok) return gitFailed(`fetch ${BASE} from ${t.remote}`, fetched);

  if (branch) {
    let r;
    if (git(ctx, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]).ok) {
      r = git(ctx, ['checkout', branch]);
    } else if (git(ctx, ['fetch', t.remote, branch]).ok) {
      r = git(ctx, ['checkout', '-b', branch, '--track', `${t.remote}/${branch}`]);
    } else if (partial) {
      r = git(ctx, ['checkout', '-b', branch, '--no-track', `${t.remote}/${BASE}`]);
      if (!r.ok) return gitFailed(`create the branch ${branch}`, r);
      return done(true);
    } else {
      return fail('PROVIDER_ERROR', `#${id} is linked to the branch ${branch}, but that branch is not in this clone or on ${t.remote}.`, `Remove ${branch} under Development on #${id}, then ask again.`);
    }
    if (!r.ok) return gitFailed(`switch to the branch ${branch}`, r);
    return done(false);
  }

  if (!named) return nameNeeded(id);
  const made = exec('gh', ['issue', 'develop', String(id), '--repo', repo, '--base', BASE, '--name', named, '--checkout'], { cwd });
  if (!made.ok) return providerError(`creating a branch for #${id}`, made);
  branch = currentBranch(ctx);
  return done(true);
}

// Does the clone have changes that are not committed? Cairn's own .cairn
// file does not count, so a developer who has not added it to .gitignore
// yet can still start a change.
function dirty(ctx) {
  return git(ctx, ['status', '--porcelain']).stdout.split('\n').some((l) => l.trim() && l !== `?? ${SETUP_FILE}`);
}

// A work item key from another tracker, such as the Jira key KAN-12.
// GitHub issues are numbers.
const TRACKER_KEY = /^[A-Z][A-Z0-9_]+-\d+$/;

// The branch for a tracker key: the first local or remote branch whose
// name has `-<key>/`, such as feature-KAN-12/jira-setup, or null.
function keyedBranch(ctx, remote, key) {
  const named = (b) => b === key || b.startsWith(`${key}/`) || b.includes(`-${key}/`);
  const local = git(ctx, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']).stdout.split('\n').find(named);
  if (local) return { branch: local, local: true };
  const r = git(ctx, ['ls-remote', '--heads', remote]);
  const there = r.stdout.split('\n').map((l) => l.split('refs/heads/')[1]).filter(Boolean).find(named);
  return { branch: there || null, local: false };
}

// Start or resume the change for an item in another tracker. GitHub can
// link a branch only to its own issues, so the branch is plain, and its
// name carries the key: `<kind>-<key>/<name>`.
function startKeyedChange(ctx, t, { key, name, kind }) {
  const found = keyedBranch(ctx, t.remote, key);
  let branch = found.branch;
  const done = (created) => ({ ok: true, provider: PROVIDER, branch, created, linked: false });
  const current = currentBranch(ctx);
  if (branch && current === branch) return done(false);
  if (!branch && !name) return nameNeeded(key);
  if (dirty(ctx)) {
    return fail(
      'DIRTY_TREE',
      `The working tree has changes that are not committed, and the clone is on ${current || 'no branch'}, not on the branch for ${key}.`,
      'Commit, stash, or discard those changes yourself, then ask again. Cairn does not stash or discard them for you.',
    );
  }
  const fetched = git(ctx, ['fetch', t.remote, BASE]);
  if (!fetched.ok) return gitFailed(`fetch ${BASE} from ${t.remote}`, fetched);
  let r;
  if (branch && found.local) {
    r = git(ctx, ['checkout', branch]);
  } else if (branch) {
    const got = git(ctx, ['fetch', t.remote, branch]);
    if (!got.ok) return gitFailed(`fetch ${branch} from ${t.remote}`, got);
    r = git(ctx, ['checkout', '-b', branch, '--track', `${t.remote}/${branch}`]);
  } else {
    branch = branchName(kind, key, name);
    r = git(ctx, ['checkout', '-b', branch, '--no-track', `${t.remote}/${BASE}`]);
    if (!r.ok) return gitFailed(`create the branch ${branch}`, r);
    return done(true);
  }
  if (!r.ok) return gitFailed(`switch to the branch ${branch}`, r);
  return done(false);
}

function nameNeeded(id) {
  return fail('NAME_NEEDED', `${TRACKER_KEY.test(id) ? id : `#${id}`} has no branch yet, and a new branch needs a short name.`, 'Run start-change again with --name <short-name>: a few lowercase words joined by hyphens.');
}

// Push the current change branch. Never the base branch, and never with
// force: a push the remote rejects is reported, not retried.
function pushChange({ exec = run, cwd } = {}) {
  const t = target({ exec, cwd });
  if (!t.ok) return t;
  const ctx = { exec, cwd };

  const a = access({ exec, cwd, repo: t.target, action: 'push' });
  if (!a.ok) return a;

  const on = changeBranch(ctx, 'push');
  if (!on.ok) return on;
  const { branch } = on;

  const remote = remoteHead(ctx, t.remote, branch);
  if (!remote.ok) return gitFailed(`read ${branch} on ${t.remote}`, remote.r);
  const head = git(ctx, ['rev-parse', 'HEAD']).stdout.trim();
  if (remote.sha && remote.sha === head) return { ok: true, provider: PROVIDER, branch, url: branchUrl(t.target, branch), pushed: false };

  const pushed = git(ctx, ['push', '-u', t.remote, 'HEAD']);
  if (!pushed.ok) {
    const rejected = /rejected|fetch first|non-fast-forward/.test(pushed.stderr);
    return gitFailed(
      `push ${branch}`,
      pushed,
      rejected
        ? `${t.remote} has commits on ${branch} that this clone does not. Pull them into the branch first, then push again. Cairn never force-pushes.`
        : undefined,
    );
  }
  return { ok: true, provider: PROVIDER, branch, url: branchUrl(t.target, branch), pushed: true };
}

const branchUrl = (repo, branch) => `https://${HOST}/${repo}/tree/${branch}`;

// The lines that end a pull request description and say what it delivers.
// The command writes them, so the links are the same every time.
// For an item in another tracker, GitHub reads no closing words, so the
// lines name the keys, as in `Part of KAN-10.` and `Closes KAN-12, KAN-14.`,
// and Cairn reads them back itself.
const KEYS = '[A-Z][A-Z0-9_]+-\\d+(?:, [A-Z][A-Z0-9_]+-\\d+)*';
const LINK_LINE = new RegExp(`^(?:Closes #\\d+|Part of #\\d+\\.?|Closes ${KEYS}\\.|Part of [A-Z][A-Z0-9_]+-\\d+\\.)$`);
const KEY_CLOSES = new RegExp(`^Closes (${KEYS})\\.$`);

function withLinks(body, id, partial, closes) {
  const lines = body.replace(/\s+$/, '').split('\n');
  while (lines.length && (lines[lines.length - 1].trim() === '' || LINK_LINE.test(lines[lines.length - 1].trim()))) lines.pop();
  const keyed = TRACKER_KEY.test(id);
  const closing = keyed ? (closes.length ? `Closes ${closes.join(', ')}.` : '') : closes.map((n) => `Closes #${n}`).join('\n');
  const links = partial ? [keyed ? `Part of ${id}.` : `Part of #${id}.`, closing].filter(Boolean).join('\n\n') : closing;
  return `${lines.join('\n')}\n\n${links}\n`;
}

// The tracker keys a description's closing lines name.
function keysClosed(body) {
  return String(body || '').split('\n').map((l) => KEY_CLOSES.exec(l.trim())).filter(Boolean).flatMap((m) => m[1].split(', '));
}

// What a pull request closes on merge: GitHub's own closing references,
// then the tracker keys in its closing lines.
function closesOfPull(pr) {
  return [...(pr.closingIssuesReferences || []).map((i) => String(i.number)), ...keysClosed(pr.body)];
}

// How long to wait between reads of a pull request's closing links, which
// GitHub works out a moment after the description is saved.
const LINK_WAIT_MS = Number(process.env.CAIRN_LINK_WAIT_MS || 2000);

// Put the current branch up for review: open its pull request, or update
// the one already open. By default the change closes the item and its open
// children. With `partial`, it is part of the item and closes only `closes`.
// Afterwards, check that GitHub will close exactly those items on merge.
function saveChange({ exec = run, cwd, id, file, partial = false, closes = [] } = {}) {
  const draft = readDraft(file);
  if (!draft.ok) return draft;

  const t = target({ exec, cwd });
  if (!t.ok) return t;
  const repo = t.target;
  const ctx = { exec, cwd };

  const a = access({ exec, cwd, repo, action: 'propose-change' });
  if (!a.ok) return a;

  const on = changeBranch(ctx, 'open a change for');
  if (!on.ok) return on;
  const { branch } = on;

  const remote = remoteHead(ctx, t.remote, branch);
  if (!remote.ok) return gitFailed(`read ${branch} on ${t.remote}`, remote.r);
  if (!remote.sha) {
    return fail('NOT_PUSHED', `The branch ${branch} is not on ${t.remote} yet, so there is nothing to review.`, 'Push it first: run push-change.');
  }

  // An item in another tracker: the title starts with its key, so the
  // tracker and reviewers can find the change. GitHub closes none of its
  // issues for it, so there is nothing to check.
  if (TRACKER_KEY.test(id)) {
    const title = draft.title.startsWith(`${id}: `) ? draft.title : `${id}: ${draft.title}`;
    const wanted = closes.length || partial ? closes.map(String) : [String(id)];
    const opened = openChange(ctx, repo, branch, title, withLinks(draft.body, id, partial, wanted));
    if (!opened.ok) return opened;
    const view = exec('gh', ['pr', 'view', opened.change.id, '--repo', repo, '--json', 'body'], { cwd });
    if (!view.ok) return providerError(`reading what pull request #${opened.change.id} closes`, view);
    const got = keysClosed(JSON.parse(view.stdout).body);
    if (got.length !== wanted.length || !wanted.every((k) => got.includes(k))) {
      return { ...fail('CLOSES_MISMATCH', `Pull request #${opened.change.id} names ${got.join(', ') || 'nothing'} to close, not ${wanted.join(', ') || 'nothing'}.`, 'Save the change again. If the lines are still wrong, edit the closing lines at the end of the description on GitHub.'), change: opened.change, closes: got };
    }
    return { ok: true, provider: PROVIDER, change: opened.change, created: opened.created, closes: wanted };
  }

  const issue = api(ctx, [`repos/${repo}/issues/${id}`]);
  if (!issue.ok) {
    if (issue.result) return issue.result;
    return fail('TARGET_UNAVAILABLE', `#${id} was not found in ${repo}, or your gh account cannot see it.`, 'Check the item number.');
  }

  let wanted = closes.map(String);
  if (!partial) {
    const kids = apiList(ctx, `repos/${repo}/issues/${id}/sub_issues?per_page=100`);
    if (!kids.ok) return failed(kids, `reading sub-issues of #${id}`);
    wanted = [String(id), ...kids.data.filter((k) => k.state === 'open').map((k) => String(k.number))];
  }
  const body = withLinks(draft.body, id, partial, wanted);

  const opened = openChange(ctx, repo, branch, draft.title, body);
  if (!opened.ok) return opened;
  const { change } = opened;
  const existing = !opened.created;

  // What will merging close? Read it back, because a closing word in the
  // description or a linked branch can add an item nobody asked for.
  let got = [];
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (attempt) sleep(LINK_WAIT_MS);
    const view = exec('gh', ['pr', 'view', change.id, '--repo', repo, '--json', 'closingIssuesReferences'], { cwd });
    if (!view.ok) return providerError(`reading what pull request #${change.id} closes`, view);
    got = JSON.parse(view.stdout).closingIssuesReferences.map((i) => String(i.number));
    if (got.length === wanted.length && wanted.every((n) => got.includes(n))) {
      return { ok: true, provider: PROVIDER, change, created: !existing, closes: wanted };
    }
  }
  const refs = (ids) => ids.map((n) => `#${n}`).join(', ');
  const extra = got.filter((n) => !wanted.includes(n));
  const missing = wanted.filter((n) => !got.includes(n));
  const result = extra.length
    ? fail(
      'CLOSES_MISMATCH',
      `Merging pull request #${change.id} would also close ${refs(extra)}, which this change does not deliver.`,
      `Reword any "closes", "fixes", or "resolves" before ${refs(extra)} in the description and save again. If the description has none, remove ${refs(extra)} under Development on the pull request's page.`,
    )
    : fail(
      'CLOSES_MISMATCH',
      `Merging pull request #${change.id} would not close ${refs(missing)}.`,
      `Check that ${refs(missing)} is an open issue in ${repo}, then save again.`,
    );
  return { ...result, change, closes: got };
}

// Open the pull request for a branch, or update the open one.
function openChange({ exec, cwd }, repo, branch, title, body) {
  const list = exec('gh', ['pr', 'list', '--repo', repo, '--head', branch, '--state', 'open', '--json', 'number,url'], { cwd });
  if (!list.ok) return providerError(`listing pull requests for ${branch}`, list);
  const existing = JSON.parse(list.stdout)[0] || null;
  if (existing) {
    const r = exec('gh', ['pr', 'edit', String(existing.number), '--repo', repo, '--title', title, '--body-file', '-'], { cwd, input: body });
    if (!r.ok) return providerError(`updating pull request #${existing.number}`, r);
    return { ok: true, change: { id: String(existing.number), url: existing.url }, created: false };
  }
  const r = exec('gh', ['pr', 'create', '--repo', repo, '--base', BASE, '--head', branch, '--title', title, '--body-file', '-'], { cwd, input: body });
  if (!r.ok) return providerError(`opening a pull request for ${branch}`, r);
  const url = r.stdout.trim().split('\n').pop().trim();
  const number = (/\/pull\/(\d+)/.exec(url) || [])[1];
  if (!number) return fail('PROVIDER_ERROR', `GitHub opened a pull request for ${branch}, but did not report its number.`, 'Find it with gh pr list, then save again.');
  return { ok: true, change: { id: number, url }, created: true };
}

// The pull requests for an item in another tracker: those whose title
// starts with its key, or whose branch names it, newest first.
// shortcut: reads the 200 newest pull requests, page with gh api when a repository needs more.
function findChanges({ exec = run, cwd, ref } = {}) {
  const t = target({ exec, cwd });
  if (!t.ok) return t;
  const r = exec('gh', ['pr', 'list', '--repo', t.target, '--state', 'all', '--limit', '200', '--json', 'number,url,state,title,headRefName'], { cwd });
  if (r.missing) return fail('CLI_MISSING', 'The GitHub CLI (gh) is not installed.', 'Install it from https://cli.github.com, then run gh auth login.');
  if (!r.ok) return providerError(`listing pull requests for ${ref}`, r);
  const branch = (b) => b === ref || b.startsWith(`${ref}/`) || b.includes(`-${ref}/`);
  const changes = JSON.parse(r.stdout)
    .filter((p) => p.title.startsWith(`${ref}:`) || branch(p.headRefName || ''))
    .map((p) => ({ id: String(p.number), url: p.url, state: p.state.toLowerCase() }));
  return { ok: true, provider: PROVIDER, changes };
}

// Is this comment Cairn's? It is when a line is the plain or keyed marker.
const MARKER_LINE = /^<!-- cairn(?: key=\S+)? -->$/;
function isCairn(body) {
  return (body || '').split('\n').some((line) => MARKER_LINE.test(line.trim()));
}

// One check in the contract's words: passed, failed, or pending. GitHub
// reports check runs (status and conclusion) and commit statuses (state).
const PASSED = ['SUCCESS', 'NEUTRAL', 'SKIPPED'];
function checkRun(c) {
  let state;
  if (c.status !== undefined) state = c.status !== 'COMPLETED' ? 'pending' : PASSED.includes(c.conclusion) ? 'passed' : 'failed';
  else state = c.state === 'SUCCESS' ? 'passed' : ['PENDING', 'EXPECTED'].includes(c.state) ? 'pending' : 'failed';
  return { name: c.name || c.context, state };
}

// All checks, with one overall state: failed if any failed, pending if any
// is still running, passed when all passed, none when there are no checks.
function checksOf(rollup) {
  const runs = (rollup || []).map(checkRun);
  const has = (s) => runs.some((r) => r.state === s);
  const state = !runs.length ? 'none' : has('failed') ? 'failed' : has('pending') ? 'pending' : 'passed';
  return { state, runs };
}

const lower = (v) => (v ? String(v).toLowerCase() : null);

// Turn a failed `gh` call into a contract result.
function ghFailed(r, what, notFound) {
  if (r.missing) return fail('CLI_MISSING', 'The GitHub CLI (gh) is not installed.', 'Install it from https://cli.github.com, then run gh auth login.');
  if (/gh auth login/.test(r.stderr)) return fail('NOT_LOGGED_IN', `gh is not logged in to ${HOST}.`, LOGIN_FIX);
  if (notFound && /Could not resolve to a PullRequest/.test(r.stderr)) return notFound;
  return providerError(what, r);
}

const REVIEW_QUERY = 'query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { pullRequest(number: $number) { pending: reviews(states: PENDING, first: 1) { totalCount } reviews(states: [COMMENTED, APPROVED, CHANGES_REQUESTED, DISMISSED], first: 100) { nodes { databaseId author { login } state body bodyHTML url submittedAt } } comments(first: 100) { nodes { databaseId author { login } body bodyHTML url createdAt } } reviewThreads(first: 100) { nodes { id isResolved isOutdated path line comments(first: 100) { nodes { databaseId author { login } body bodyHTML url createdAt } } } } } } }';

// One comment in the contract's shape, from GraphQL. `body` is the
// Markdown, which keeps Cairn's hidden marker; `bodyHTML` is GitHub's
// rendering, which has the downloadable image URLs.
function graphComment(c) {
  return {
    id: String(c.databaseId),
    author: c.author && c.author.login,
    body: c.body,
    url: c.url,
    at: c.createdAt || c.submittedAt || null,
    cairn: isCairn(c.body),
    images: imagesOf(c.bodyHTML),
  };
}

// Everything review and readiness depend on, read once: the change, its
// checks, its review state, whether it can merge, how far it is behind the
// base branch, and its review threads. Values are GitHub's own; GitHub's
// merge rules are not reimplemented here.
function getChange({ exec = run, cwd, id } = {}) {
  const t = target({ exec, cwd });
  if (!t.ok) return t;
  const repo = t.target;
  const ctx = { exec, cwd };
  const notFound = fail('TARGET_UNAVAILABLE', `Pull request #${id} was not found in ${repo}, or your gh account cannot see it.`, 'Check the change number.');

  const fields = 'number,url,state,createdAt,headRefName,body,closingIssuesReferences,statusCheckRollup,reviewDecision,mergeable,mergeStateStatus';
  const view = exec('gh', ['pr', 'view', String(id), '--repo', repo, '--json', fields], { cwd });
  if (!view.ok) return ghFailed(view, `reading pull request #${id}`, notFound);
  const pr = JSON.parse(view.stdout);

  // Review threads and a pending review exist only in GraphQL. A pending
  // review is visible only to its author, so any pending review found is
  // the current user's.
  const [owner, name] = repo.split('/');
  const res = api(ctx, ['graphql', '-f', `query=${REVIEW_QUERY}`, '-f', `owner=${owner}`, '-f', `name=${name}`, '-F', `number=${id}`]);
  if (!res.ok) return failed(res, `reading the review threads of pull request #${id}`);
  const p = res.data.data.repository.pullRequest;

  // How many base-branch commits the branch lacks. Only an open change has
  // a branch to compare.
  let behind = null;
  if (pr.state === 'OPEN') {
    const cmp = api(ctx, [`repos/${repo}/compare/${BASE}...${encodeURIComponent(pr.headRefName)}`]);
    if (!cmp.ok) return failed(cmp, `comparing ${pr.headRefName} with ${BASE}`);
    behind = cmp.data.behind_by;
  }

  return {
    ok: true,
    provider: PROVIDER,
    change: {
      id: String(pr.number),
      url: pr.url,
      state: lower(pr.state),
      branch: pr.headRefName,
      opened: pr.createdAt,
      closes: closesOfPull(pr),
    },
    checks: checksOf(pr.statusCheckRollup),
    review: { decision: lower(pr.reviewDecision), pending: p.pending.totalCount > 0 },
    mergeable: lower(pr.mergeable),
    mergeState: lower(pr.mergeStateStatus),
    behind,
    // A review's own summary, when it has one. Its line comments are in
    // `threads`.
    reviews: p.reviews.nodes.filter((r) => (r.body || '').trim()).map((r) => ({ ...graphComment(r), state: lower(r.state) })),
    // The pull request's conversation, outside any review.
    comments: p.comments.nodes.map(graphComment),
    threads: p.reviewThreads.nodes.map((th) => ({
      id: th.id,
      resolved: th.isResolved,
      outdated: th.isOutdated,
      path: th.path,
      line: th.line,
      comments: th.comments.nodes.map(graphComment),
    })),
  };
}

// The merge method to use: a merge commit when the repository allows it,
// because it keeps the change's commits and their task references. Then
// squash, then rebase.
const METHODS = [['mergeCommitAllowed', '--merge', 'merge'], ['squashMergeAllowed', '--squash', 'squash'], ['rebaseMergeAllowed', '--rebase', 'rebase']];

// What GitHub says when a rule blocks the merge, as opposed to a broken
// request: required checks, required reviews, and branch policies.
const PROTECTION = /base branch policy|protected branch|required status check|approving review|review(?:s)? (?:is|are) required|changes requested|merging is blocked/i;

// Merge a change, only with the developer's explicit approval. `approved`
// is a checkpoint, not a lock: its value is that every merge names the
// approval, and nothing merges without it. Never bypasses checks, reviews,
// or branch protections, and keeps the branch. Merging twice is safe.
function mergeChange({ exec = run, cwd, id, approved = false } = {}) {
  if (!approved) {
    return fail('NOT_APPROVED', `Pull request #${id} was not merged, because the merge was not approved.`, 'Ask the developer to approve the merge, then run merge-change again with --approved.');
  }
  const t = target({ exec, cwd });
  if (!t.ok) return t;
  const repo = t.target;

  const a = access({ exec, cwd, repo, action: 'merge' });
  if (!a.ok) return a;

  const notFound = fail('TARGET_UNAVAILABLE', `Pull request #${id} was not found in ${repo}, or your gh account cannot see it.`, 'Check the change number.');
  const read = () => exec('gh', ['pr', 'view', String(id), '--repo', repo, '--json', 'number,url,state,mergeCommit'], { cwd });
  const before = read();
  if (!before.ok) return ghFailed(before, `reading pull request #${id}`, notFound);
  const pr = JSON.parse(before.stdout);
  const change = { id: String(pr.number), url: pr.url };
  const commit = (p) => (p.mergeCommit && p.mergeCommit.oid) || null;
  if (pr.state === 'MERGED') return { ok: true, provider: PROVIDER, change, merged: false, commit: commit(pr) };
  if (pr.state !== 'OPEN') return fail('TARGET_UNAVAILABLE', `Pull request #${id} is closed without being merged.`, 'Reopen it on GitHub first, if it should still merge.');

  const settings = exec('gh', ['repo', 'view', repo, '--json', METHODS.map((m) => m[0]).join(',')], { cwd });
  if (!settings.ok) return ghFailed(settings, `reading the merge settings of ${repo}`);
  const allowed = JSON.parse(settings.stdout);
  const method = METHODS.find((m) => allowed[m[0]]);
  if (!method) return fail('PROVIDER_ERROR', `${repo} allows no merge method.`, 'A repository admin can allow one in Settings → General → Pull Requests.');

  const merged = exec('gh', ['pr', 'merge', String(id), '--repo', repo, method[1]], { cwd });
  if (!merged.ok) {
    const why = `${merged.stderr}\n${merged.stdout}`.trim().split('\n').filter(Boolean)[0] || 'no details';
    if (PROTECTION.test(merged.stderr)) {
      return fail('PROTECTED', `GitHub did not merge pull request #${id}: ${why}`, 'Meet the rule GitHub names, such as a passing check or an approving review, then ask again. Cairn never bypasses it.');
    }
    return ghFailed(merged, `merging pull request #${id}`);
  }

  const after = read();
  const done = after.ok ? JSON.parse(after.stdout) : {};
  return { ok: true, provider: PROVIDER, change, merged: true, method: method[2], commit: commit(done) };
}

function mergeChangeArgs(args) {
  const approved = args.includes('--approved');
  const f = flags(args.filter((a) => a !== '--approved'), ['id']);
  if (!f || !/^\d+$/.test(f.id || '')) return null;
  return mergeChange({ id: f.id, approved });
}

// --- Releases: a version tag on main, and the release that describes it ---

const SEMVER_TAG = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

// The highest SemVer tag among `names`, or null. Other tags are ignored.
function latestTag(names) {
  const parts = (n) => SEMVER_TAG.exec(n).slice(1).map(Number);
  return names.filter((n) => SEMVER_TAG.test(n)).reduce((best, n) => {
    if (!best) return n;
    const [a, b] = [parts(n), parts(best)];
    const diff = a.map((x, i) => x - b[i]).find((d) => d !== 0) || 0;
    return diff > 0 ? n : best;
  }, null);
}

// The tags on the remote, each with the commit it points to. An annotated
// tag is listed twice, the second time peeled (`^{}`) to its commit.
function remoteTags(ctx, remote) {
  const r = git(ctx, ['ls-remote', '--tags', remote]);
  if (!r.ok) return { ok: false, r };
  const tags = new Map();
  for (const line of r.stdout.split('\n').filter(Boolean)) {
    const [sha, ref] = line.split(/\s+/);
    const name = ref.replace(/^refs\/tags\//, '');
    if (name.endsWith('^{}')) tags.set(name.slice(0, -3), sha);
    else if (!tags.has(name)) tags.set(name, sha);
  }
  return { ok: true, tags };
}

// The latest version tag here and on the provider, whether they agree, and
// where `main` stands here and on the provider. Reads only: a difference is
// reported, never fixed by fetching or pushing.
function releaseBase(ctx, t) {
  const localList = git(ctx, ['tag', '--list']);
  if (!localList.ok) return { ok: false, result: gitFailed('list the tags in this clone', localList) };
  const remote = remoteTags(ctx, t.remote);
  if (!remote.ok) return { ok: false, result: gitFailed(`list the tags on ${t.remote}`, remote.r) };

  const localName = latestTag(localList.stdout.split('\n').map((s) => s.trim()).filter(Boolean));
  const remoteName = latestTag([...remote.tags.keys()]);
  const localCommit = localName ? git(ctx, ['rev-parse', `${localName}^{commit}`]).stdout.trim() : null;
  const remoteCommit = remoteName ? remote.tags.get(remoteName) : null;
  const tags = {
    local: localName ? { tag: localName, commit: localCommit } : null,
    remote: remoteName ? { tag: remoteName, commit: remoteCommit } : null,
    match: localName === remoteName && localCommit === remoteCommit,
  };

  const local = git(ctx, ['rev-parse', '--verify', '--quiet', `refs/heads/${BASE}`]);
  const head = remoteHead(ctx, t.remote, BASE);
  if (!head.ok) return { ok: false, result: gitFailed(`read ${BASE} on ${t.remote}`, head.r) };
  return {
    ok: true,
    tags,
    remoteTags: remote.tags,
    main: { local: local.ok ? local.stdout.trim() : null, remote: head.sha, match: local.ok && local.stdout.trim() === head.sha },
  };
}

// The checks on one commit, in the contract's words.
function commitChecks(ctx, repo, sha) {
  const res = apiList(ctx, `repos/${repo}/commits/${sha}/check-runs?per_page=100`);
  if (!res.ok) return res;
  const runs = res.data.flatMap((page) => page.check_runs || []);
  return { ok: true, data: checksOf(runs.map((c) => ({ name: c.name, status: String(c.status).toUpperCase(), conclusion: c.conclusion ? String(c.conclusion).toUpperCase() : null }))) };
}

const notFoundHttp = (res) => res.r && /\(HTTP 404\)|Not Found/.test(`${res.r.stderr}${res.r.stdout}`);

// What a release would contain, and whether main is ready to tag: the
// latest version tag (compared here and on GitHub), the pull requests
// merged into main since it, the issues they closed, and main's checks.
function listChanges({ exec = run, cwd, since } = {}) {
  const t = target({ exec, cwd });
  if (!t.ok) return t;
  const repo = t.target;
  const ctx = { exec, cwd };

  const base = releaseBase(ctx, t);
  if (!base.ok) return base.result;

  let checks = { state: 'none', runs: [] };
  if (base.main.remote) {
    const c = commitChecks(ctx, repo, base.main.remote);
    if (!c.ok) return failed(c, `reading the checks on ${BASE}`);
    checks = c.data;
  }

  // The tag the release starts from: the one asked for, or the latest on
  // GitHub. Another person's machine may have tags this clone lacks.
  const tag = since || (base.tags.remote && base.tags.remote.tag);
  let from = null;
  if (tag) {
    const commit = base.remoteTags.get(tag);
    if (!commit) {
      return fail('TARGET_UNAVAILABLE', `The tag ${tag} is not on ${t.remote}.`, `Name a tag that is on ${repo}, or push ${tag} first.`);
    }
    const c = api(ctx, [`repos/${repo}/commits/${commit}`]);
    if (!c.ok) return failed(c, `reading the commit tagged ${tag}`);
    const rel = api(ctx, [`repos/${repo}/releases/tags/${encodeURIComponent(tag)}`]);
    if (!rel.ok && !notFoundHttp(rel)) return failed(rel, `reading the release for ${tag}`);
    from = { tag, commit, at: c.data.commit.committer.date, release: rel.ok ? rel.data.html_url : null };
  }

  const args = ['pr', 'list', '--repo', repo, '--state', 'merged', '--base', BASE, '--limit', '1000', '--json', 'number,url,title,labels,mergedAt,body,closingIssuesReferences'];
  if (from) args.push('--search', `merged:>${from.at}`);
  const listed = exec('gh', args, { cwd });
  if (!listed.ok) return ghFailed(listed, `listing the pull requests merged into ${BASE}`);
  const changes = JSON.parse(listed.stdout)
    .filter((p) => !from || p.mergedAt > from.at)
    .sort((a, b) => (a.mergedAt < b.mergedAt ? -1 : a.mergedAt > b.mergedAt ? 1 : a.number - b.number))
    .map((p) => ({
      id: String(p.number),
      url: p.url,
      title: p.title,
      labels: (p.labels || []).map((l) => l.name),
      merged: p.mergedAt,
      closes: closesOfPull(p),
    }));

  // The issues those changes closed, with their parents, so the notes can
  // group them by feature and epic.
  // Only GitHub's own issues: items in another tracker are the tracker's to read.
  const ids = [...new Set(changes.flatMap((c) => c.closes))].filter((id) => /^\d+$/.test(id)).sort((a, b) => a - b);
  const items = [];
  for (const id of ids) {
    const issue = api(ctx, [`repos/${repo}/issues/${id}`]);
    if (!issue.ok) return failed(issue, `reading #${id}`);
    const parent = api(ctx, [`repos/${repo}/issues/${id}/parent`]);
    if (!parent.ok && !notFoundHttp(parent)) return failed(parent, `reading the parent of #${id}`);
    const i = issue.data;
    items.push({ ...toItem(i), kind: kindOf(i), state: i.state, parent: parent.ok ? String(parent.data.number) : null });
  }

  const drafts = draftReleases(ctx, repo);
  if (!drafts.ok) return drafts.result;

  return { ok: true, provider: PROVIDER, since: from, tags: base.tags, main: { ...base.main, checks }, changes, items, drafts: drafts.drafts };
}

// The draft releases on the repository, oldest first. A draft has no tag
// until it is published, so it is not in the tag list. GitHub shows drafts
// only to people with push access, so for others the list is empty.
function draftReleases(ctx, repo) {
  const res = apiList(ctx, `repos/${repo}/releases?per_page=100`);
  if (!res.ok) return { ok: false, result: failed(res, 'listing the releases') };
  const drafts = res.data
    .filter((r) => r.draft)
    .map((r) => ({ tag: r.tag_name, url: r.html_url, target: r.target_commitish, created: r.created_at }))
    .sort((a, b) => (a.created < b.created ? -1 : a.created > b.created ? 1 : 0));
  return { ok: true, drafts };
}

// Where a draft came from, so the developer can tell one left over from a
// test from a real one.
function draftOrigin(made) {
  const target = /^[0-9a-f]{40}$/.test(made.target || '') ? made.target.slice(0, 7) : made.target;
  return `It was created ${made.created || 'at an unknown time'}, for the commit ${target || 'that is not known'}.`;
}

// The release for a tag, published or draft, or null when there is none.
// `gh release view` finds drafts too, which the REST tag lookup does not.
function releaseFor(ctx, repo, tag) {
  const r = ctx.exec('gh', ['release', 'view', tag, '--repo', repo, '--json', 'tagName,url,isDraft,createdAt,targetCommitish'], { cwd: ctx.cwd });
  if (r.ok) {
    const rel = JSON.parse(r.stdout);
    return { ok: true, release: { tag: rel.tagName, url: rel.url, draft: rel.isDraft }, made: { created: rel.createdAt, target: rel.targetCommitish } };
  }
  if (/release not found/i.test(`${r.stderr}${r.stdout}`)) return { ok: true, release: null };
  return { ok: false, result: ghFailed(r, `reading the release for ${tag}`) };
}

// Tag `main` and publish its release, only with the developer's approval,
// and only on GitHub's `main` head when this clone's `main` matches it and
// its checks passed. A tag that already exists is refused, never moved,
// reused, or deleted. Publishing a tag that already has its release again
// does nothing, so a re-run is safe. With `draft`, GitHub makes no tag
// until the draft is published, which is how the flow is tried safely.
function publishRelease({ exec = run, cwd, tag, commit, file, approved = false, draft = false } = {}) {
  if (!approved) {
    return fail('NOT_APPROVED', `${tag} was not released, because the release was not approved.`, 'Show the developer the version and notes, and run publish-release again with --approved after they say yes.');
  }
  const notes = readBody(file);
  if (!notes.ok) return notes;
  const t = target({ exec, cwd });
  if (!t.ok) return t;
  const repo = t.target;
  const ctx = { exec, cwd };

  const a = access({ exec, cwd, repo, action: 'release' });
  if (!a.ok) return a;

  const existing = releaseFor(ctx, repo, tag);
  if (!existing.ok) return existing.result;
  if (existing.release) {
    if (existing.release.draft !== draft) {
      if (existing.release.draft) {
        return fail('TAG_EXISTS', `${tag} already has a draft release: ${existing.release.url}. ${draftOrigin(existing.made)}`, 'Ask the developer about the draft. If it is left over from a test, they delete it on GitHub. Then run list-changes again.');
      }
      return fail('TAG_EXISTS', `${tag} already has a published release: ${existing.release.url}`, 'Choose the next version instead.');
    }
    return { ok: true, provider: PROVIDER, release: existing.release, created: false };
  }

  const base = releaseBase(ctx, t);
  if (!base.ok) return base.result;
  const local = git(ctx, ['rev-parse', '--verify', '--quiet', `refs/tags/${tag}`]);
  if (local.ok || base.remoteTags.has(tag)) {
    return fail('TAG_EXISTS', `The tag ${tag} already exists ${local.ok ? 'in this clone' : `on ${t.remote}`}. Cairn never moves or reuses a tag.`, 'Choose the next version, or delete the tag yourself if it was made by mistake.');
  }
  if (!base.main.remote || commit !== base.main.remote) {
    return fail('MAIN_MISMATCH', `${commit} is not the latest commit on ${BASE} on ${t.remote}${base.main.remote ? ` (${base.main.remote})` : ''}.`, `Run list-changes again, and release the ${BASE} commit it reports.`);
  }
  if (!base.main.match) {
    return fail('MAIN_MISMATCH', `This clone's ${BASE} (${base.main.local || 'missing'}) does not match ${BASE} on ${t.remote} (${base.main.remote}).`, `Update the clone's ${BASE} with git pull while on ${BASE}, check the result, then ask again.`);
  }
  const checks = commitChecks(ctx, repo, commit);
  if (!checks.ok) return failed(checks, `reading the checks on ${commit}`);
  if (!['passed', 'none'].includes(checks.data.state)) {
    const names = checks.data.runs.filter((r) => r.state !== 'passed').map((r) => `${r.name} (${r.state})`).join(', ');
    return fail('CHECKS_FAILING', `The checks on ${BASE} have not all passed: ${names}.`, `Fix ${BASE}, or wait for its checks to finish, then ask again.`);
  }

  const args = ['release', 'create', tag, '--repo', repo, '--target', commit, '--title', tag, '--notes-file', '-'];
  if (draft) args.push('--draft');
  const made = exec('gh', args, { cwd, input: `${notes.text}\n` });
  if (!made.ok) return ghFailed(made, `creating the release ${tag}`);
  const after = releaseFor(ctx, repo, tag);
  if (!after.ok) return after.result;
  return { ok: true, provider: PROVIDER, release: after.release, created: true, checks: checks.data };
}

function publishReleaseArgs(args) {
  const bare = ['--approved', '--draft'];
  const f = flags(args.filter((x) => !bare.includes(x)), ['tag', 'target', 'file']);
  if (!f || !SEMVER_TAG.test(f.tag || '') || !/^[0-9a-f]{40}$/.test(f.target || '') || !f.file) return null;
  return publishRelease({ tag: f.tag, commit: f.target, file: f.file, approved: args.includes('--approved'), draft: args.includes('--draft') });
}

function listChangesArgs(args) {
  const f = flags(args, ['merged-since']);
  if (!f || (f['merged-since'] !== undefined && !f['merged-since'].trim())) return null;
  return listChanges({ since: f['merged-since'] });
}

const THREAD_QUERY ='query($id: ID!) { node(id: $id) { ... on PullRequestReviewThread { id isResolved pullRequest { number repository { nameWithOwner } } comments(last: 1) { nodes { databaseId url body } } } } }';
const REPLY_MUTATION = 'mutation($id: ID!, $body: String!) { addPullRequestReviewThreadReply(input: { pullRequestReviewThreadId: $id, body: $body }) { comment { databaseId url } } }';

// Reply inside one review thread, so the answer stays next to the feedback.
// The reply ends with Cairn's marker, which is how a later run knows the
// thread is answered. It never resolves the thread or dismisses a review:
// that stays with the reviewer. Sending the same reply twice posts it once.
function reply({ exec = run, cwd, thread, file } = {}) {
  const body = readBody(file);
  if (!body.ok) return body;

  const t = target({ exec, cwd });
  if (!t.ok) return t;
  const repo = t.target;
  const ctx = { exec, cwd };

  const a = access({ exec, cwd, repo, action: 'comment' });
  if (!a.ok) return a;

  // Read the thread first: it must be a review thread in this repository.
  const notFound = fail('TARGET_UNAVAILABLE', `Review thread ${thread} was not found in ${repo}.`, 'Use a thread id from get-change.');
  const found = api(ctx, ['graphql', '-f', `query=${THREAD_QUERY}`, '-f', `id=${thread}`]);
  if (!found.ok) {
    if (found.result) return found.result;
    if (/Could not resolve to a node/.test(found.r.stderr)) return notFound;
    return failed(found, `reading review thread ${thread}`);
  }
  const th = found.data.data.node;
  if (!th || !th.pullRequest || th.pullRequest.repository.nameWithOwner.toLowerCase() !== repo.toLowerCase()) return notFound;

  const text = `${body.text}\n\n${marker()}`;
  const toComment = (c) => ({ id: String(c.databaseId), url: c.url });
  const last = th.comments.nodes[0];
  if (last && last.body === text) {
    return { ok: true, provider: PROVIDER, comment: toComment(last), change: String(th.pullRequest.number), created: false };
  }

  const res = api(ctx, ['graphql', '-f', `query=${REPLY_MUTATION}`, '-f', `id=${thread}`, '-f', `body=${text}`]);
  if (!res.ok) return failed(res, `replying in review thread ${thread}`);
  const c = res.data.data.addPullRequestReviewThreadReply.comment;
  return { ok: true, provider: PROVIDER, comment: toComment(c), change: String(th.pullRequest.number), created: true };
}

function replyArgs(args) {
  const f = flags(args, ['on', 'file']);
  if (!f || !/^[A-Za-z0-9_=-]+$/.test(f.on || '') || !f.file) return null;
  return reply({ thread: f.on, file: f.file });
}

// --- Images attached to items and comments ---

// The media type that adds `body_html` to REST results. GitHub's rendering
// carries a signed, short-lived URL for each attached image, which
// downloads with no token, even in a private repository. The Markdown's
// `user-attachments` URL would need the user's token.
const FULL = 'Accept: application/vnd.github.full+json';

const ENTITIES = { amp: '&', quot: '"', '#39': "'", lt: '<', gt: '>' };
const unescape = (s) => s.replace(/&(amp|quot|#39|lt|gt);/g, (_, e) => ENTITIES[e]);

// The images in a rendered body, in order and without repeats: `url` to
// download and `alt` text.
function imagesOf(html) {
  const seen = new Set();
  const images = [];
  for (const [tag] of String(html || '').matchAll(/<img\b[^>]*>/gi)) {
    const attr = (name) => {
      const m = new RegExp(`\\s${name}="([^"]*)"`, 'i').exec(tag);
      return m ? unescape(m[1]) : '';
    };
    const url = attr('src');
    if (!/^https?:\/\//i.test(url) || seen.has(url)) continue;
    seen.add(url);
    images.push({ url, alt: attr('alt') });
  }
  return images;
}

// Where `get-image` may download from: GitHub's image hosts only. Tests set
// CAIRN_IMAGE_HOSTS to a local server instead.
function imageHostAllowed(u) {
  const test = (process.env.CAIRN_IMAGE_HOSTS || '').split(',').filter(Boolean);
  if (test.length) return test.includes(u.hostname) && /^https?:$/.test(u.protocol);
  if (u.protocol !== 'https:') return false;
  return u.hostname.endsWith('.githubusercontent.com') || (u.hostname === 'github.com' && u.pathname.startsWith('/user-attachments/'));
}

const IMAGE_MAX_BYTES = 25 * 1024 * 1024;
const IMAGE_EXT = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp', 'image/svg+xml': '.svg' };

// Download in a child process, because every command is synchronous and
// fetch is not. It prints one JSON line and never throws.
const DOWNLOAD = `
const fs = require('node:fs');
const [url, file, max] = process.argv.slice(1);
const say = (o) => process.stdout.write(JSON.stringify(o));
(async () => {
  const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(30000) });
  const type = (res.headers.get('content-type') || '').split(';')[0].trim();
  if (!res.ok) return say({ status: res.status });
  if (!type.startsWith('image/')) return say({ status: res.status, type });
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > Number(max)) return say({ status: res.status, type, tooBig: buf.length });
  fs.writeFileSync(file, buf);
  say({ status: res.status, type, bytes: buf.length });
})().catch((e) => say({ error: String((e.cause && e.cause.code) || e.name || e.message) }));
`;

// The real path of `dir`, or of its nearest folder that exists.
function realish(dir) {
  const rest = [];
  let at = dir;
  while (!fs.existsSync(at) && path.dirname(at) !== at) {
    rest.unshift(path.basename(at));
    at = path.dirname(at);
  }
  return path.join(fs.realpathSync(at), ...rest);
}

// Download one image attached on GitHub into a folder outside the
// repository, so the agent can look at it. GitHub stays the image's source
// of truth: a folder inside the working tree is refused, so a downloaded
// image is never committed by accident.
function getImage({ exec = run, cwd, url, out } = {}) {
  const t = target({ exec, cwd });
  if (!t.ok) return t;

  let u;
  try {
    u = new URL(url);
  } catch {
    u = null;
  }
  if (!u || !imageHostAllowed(u)) {
    return fail('NOT_THIS_PROVIDER', `${url} is not an image attached on GitHub.`, 'Pass an image URL from the images list that get-item or get-change returned.');
  }

  const top = git({ exec, cwd }, ['rev-parse', '--show-toplevel']);
  if (!top.ok) return gitFailed('find the top of the clone', top);
  const repoDir = fs.realpathSync(top.stdout.trim());
  const dir = realish(path.resolve(cwd || process.cwd(), out));
  if (dir === repoDir || dir.startsWith(repoDir + path.sep)) {
    return fail('INSIDE_REPO', `${out} is inside the repository, where a downloaded image could be committed.`, 'Pass a temporary folder outside the repository, such as the session scratchpad.');
  }
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch (err) {
    return fail('PROVIDER_ERROR', `Cannot create the folder ${dir}: ${err.code || err.message}.`, 'Pass a folder you can write to.');
  }

  const name = path.basename(u.pathname).replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[-.]+/, '') || 'image';
  let file = path.join(dir, name);
  const r = exec(process.execPath, ['-e', DOWNLOAD, u.href, file, String(IMAGE_MAX_BYTES)]);
  let got;
  try {
    got = JSON.parse(r.stdout);
  } catch {
    got = { error: (r.stderr || 'no output').trim().split('\n')[0] };
  }
  const again = 'Image links expire a few minutes after they are read. Read the item or change again, then download right away.';
  if (got.error) return fail('PROVIDER_ERROR', `The image could not be downloaded: ${got.error}.`, again);
  if (got.status >= 400) return fail('PROVIDER_ERROR', `GitHub answered ${got.status} for the image.`, again);
  if (got.tooBig) return fail('PROVIDER_ERROR', `The image is ${got.tooBig} bytes, more than the ${IMAGE_MAX_BYTES} Cairn downloads.`, 'Open it on GitHub instead.');
  if (!got.bytes) return fail('PROVIDER_ERROR', `The link returned ${got.type || 'something'} that is not an image.`, again);

  // Give the file the extension its type says, when the URL had none.
  const ext = IMAGE_EXT[got.type];
  if (ext && path.extname(file).toLowerCase() !== ext && !(ext === '.jpg' && /\.jpe?g$/i.test(file))) {
    fs.renameSync(file, file + ext);
    file += ext;
  }
  return { ok: true, provider: PROVIDER, path: file, type: got.type, bytes: got.bytes };
}

function getImageArgs(args) {
  const f = flags(args, ['url', 'out']);
  if (!f || !f.url || !f.out) return null;
  return getImage({ url: f.url, out: f.out });
}

function getChangeArgs(args) {
  const f = flags(args, ['id']);
  if (!f || !/^\d+$/.test(f.id || '')) return null;
  return getChange({ id: f.id });
}

// A short name is a few lowercase words joined by hyphens.
const SHORT_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SHORT_NAME_MAX = 40;

// `--partial` takes no value here, so take it out before reading the pairs.
function startChangeArgs(args) {
  const partial = args.includes('--partial');
  const f = flags(args.filter((a) => a !== '--partial'), ['for', 'name', 'kind']);
  if (!f || !(/^\d+$/.test(f.for || '') || TRACKER_KEY.test(f.for || ''))) return null;
  if (f.kind !== undefined && (!TRACKER_KEY.test(f.for) || !KINDS.includes(f.kind))) return null;
  if (f.name !== undefined && (!SHORT_NAME.test(f.name) || f.name.length > SHORT_NAME_MAX)) return null;
  return startChange({ id: f.for, name: f.name, partial, kind: f.kind });
}

// `--partial` takes no value here, so take it out before reading the pairs.
function saveChangeArgs(args) {
  const partial = args.includes('--partial');
  const f = flags(args.filter((a) => a !== '--partial'), ['for', 'file', 'closes']);
  if (!f || !(/^\d+$/.test(f.for || '') || TRACKER_KEY.test(f.for || '')) || !f.file) return null;
  if (TRACKER_KEY.test(f.for)) {
    // The router passes a Jira unit's closing keys, partial or not.
    if (f.closes !== undefined && !f.closes.split(',').every((k) => TRACKER_KEY.test(k))) return null;
  } else if (f.closes !== undefined && (!partial || !/^\d+(,\d+)*$/.test(f.closes))) return null;
  return saveChange({ id: f.for, file: f.file, partial, closes: f.closes ? f.closes.split(',') : [] });
}

function listItemsArgs(args) {
  const f = flags(args, ['kind']);
  if (!f || !KINDS.includes(f.kind)) return null;
  return listItems({ kind: f.kind });
}

function saveItemArgs(args) {
  const f = flags(args, ['kind', 'file', 'parent', 'id']);
  if (!f || !f.kind || !f.file || !KINDS.includes(f.kind)) return null;
  if (f.parent !== undefined && !/^\d+$/.test(f.parent)) return null;
  if (f.id !== undefined && (!/^\d+$/.test(f.id) || f.parent !== undefined)) return null;
  return saveItem({ kind: f.kind, file: f.file, parent: f.parent, id: f.id });
}

function accessArgs(args) {
  if (args.length === 0) return access();
  if (args.length === 2 && args[0] === '--for') return access({ action: args[1] });
  return null;
}

const commands = {
  target: (args) => (args.length ? null : target()),
  auth: (args) => (args.length ? null : auth()),
  access: accessArgs,
  check: (args) => (args.length ? null : check()),
  comment: commentArgs,
  'find-item': findItemArgs,
  'get-item': getItemArgs,
  'list-items': listItemsArgs,
  'order-children': orderChildrenArgs,
  'save-item': saveItemArgs,
  'start-change': startChangeArgs,
  'push-change': (args) => (args.length ? null : pushChange()),
  'save-change': saveChangeArgs,
  'get-change': getChangeArgs,
  'get-image': getImageArgs,
  reply: replyArgs,
  'merge-change': mergeChangeArgs,
  'list-changes': listChangesArgs,
  'publish-release': publishReleaseArgs,
  // GitHub links its own issues to their branches and pull requests.
  'link-change': (args) => {
    const f = flags(args, ['id', 'url', 'kind', 'title']);
    if (!f || !f.id || !f.url || !['branch', 'pr'].includes(f.kind) || !f.title) return null;
    const t = target();
    return t.ok ? { ok: true, provider: PROVIDER, linked: false } : t;
  },
  // The GitHub release is the record, so there is nothing more to record.
  'record-release': (args) => {
    const f = flags(args.filter((a) => a !== '--check'), ['tag', 'file', 'ids']);
    if (!f || !f.tag) return null;
    const t = target();
    return t.ok ? { ok: true, provider: PROVIDER, recorded: false } : t;
  },
  // GitHub closes its own issues when their pull request merges, so this
  // only reports what is closed.
  'close-items': (args) => {
    const f = flags(args, ['ids']);
    if (!f || !/^\d+(,\d+)*$/.test(f.ids || '')) return null;
    const t = target();
    if (!t.ok) return t;
    const out = { ok: true, provider: PROVIDER, closed: [], already: [], failed: [] };
    for (const id of f.ids.split(',')) {
      const issue = api({ exec: run }, [`repos/${t.target}/issues/${id}`]);
      if (issue.ok && issue.data.state === 'closed') out.already.push(id);
      else out.failed.push({ id, message: issue.ok ? `#${id} is still open. GitHub closes it when its pull request merges.` : `#${id} was not found in ${t.target}.` });
    }
    return out;
  },
  'find-changes': (args) => {
    const f = flags(args, ['for']);
    return f && TRACKER_KEY.test(f.for || '') ? findChanges({ ref: f.for }) : null;
  },
};

if (require.main === module) {
  process.exitCode = cli(commands, process.argv.slice(2));
}

module.exports = { name: PROVIDER, roles: ['tracker', 'code'], commands, marker, comment, actions: ACTIONS, kinds: KIND_LABELS, parseRemote, target, auth, access, check, findItem, getItem, listItems, orderChildren, saveItem, startChange, pushChange, saveChange, getChange, getImage, reply, mergeChange, listChanges, publishRelease, latestTag, imagesOf, isCairn, checksOf, withLinks };
