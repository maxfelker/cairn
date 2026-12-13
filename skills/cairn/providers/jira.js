#!/usr/bin/env node
// Jira provider adapter. It fills the tracker role of contract.md over the
// TWG CLI (`twg`), using the user's own Atlassian login. The code stays on a
// code host, such as GitHub, which another adapter runs.

'use strict';

const crypto = require('node:crypto');
const { imageFolder, KINDS, run, fail, flags, cli, readSetup, readDraft, readBody, matchItems } = require('./lib.js');
const fs = require('node:fs');
const path = require('node:path');

const PROVIDER = 'jira';
const ROLES = ['tracker'];

const INSTALL_FIX = 'Install the TWG CLI from https://developer.atlassian.com/cloud/twg-cli/getting-started/installation/, then run twg setup.';

// The tracker actions. TWG does not report a user's Jira project
// permissions, so access lists them all and Jira refuses what the login
// may not do. Add a row only when a feature needs it.
const ACTIONS = {
  comment: { doing: 'commenting on work items' },
  'create-item': { doing: 'creating work items' },
  label: { doing: 'setting work item types and labels' },
  'link-child': { doing: 'linking child work items' },
  'close-item': { doing: 'moving work items to done' },
  'record-release': { doing: 'recording fix versions' },
};

// The usual work item type for each kind. The adapter reads the project's
// own types, with kindSpecs, before it writes.
const KIND_TYPES = { epic: 'Epic', feature: 'Feature', task: 'Subtask', bug: 'Bug' };

// How each kind is recorded in a project, from its work item types
// ({name, hierarchyLevel, subtask}). The epic is the level 1 type, and the
// feature is the level 0 Feature, or Story. A task is a subtask of its
// feature. A bug is the Bug type, or a Task with the `bug` label when the
// project has no Bug type. A kind with no type is left out.
function kindSpecs(types) {
  const named = (level, ...names) => names
    .map((n) => types.find((t) => t.hierarchyLevel === level && t.name.toLowerCase() === n))
    .find(Boolean);
  const specs = {};
  const epic = types.find((t) => t.hierarchyLevel === 1);
  const feature = named(0, 'feature', 'story');
  const task = types.find((t) => t.hierarchyLevel === -1 || t.subtask);
  const bug = named(0, 'bug');
  const plain = named(0, 'task');
  if (epic) specs.epic = { via: 'type', type: epic.name };
  if (feature) specs.feature = { via: 'type', type: feature.name };
  if (task) specs.task = { via: 'type', type: task.name };
  if (bug) specs.bug = { via: 'type', type: bug.name };
  else if (plain) specs.bug = { via: 'label', type: plain.name, label: 'bug' };
  return specs;
}

// The project's work item types, mapped to kinds.
function projectKinds(ctx, t) {
  const r = twg(ctx, t.site, ['jira', 'workitem', 'types', 'query', '--project', t.project]);
  if (!r.ok) return twgFailed(r, t, `reading the work item types of ${t.project}`);
  return { ok: true, specs: kindSpecs(parse(r).data || []) };
}

// A kind the project has no type for.
function noKind(kind, t) {
  return fail('TARGET_UNAVAILABLE', `The Jira project ${t.project} has no work item type for a ${kind}.`, `Ask a Jira admin of ${t.site} to add one to ${t.project}, or use another project.`);
}

// A tracker source: the Atlassian site, then the project key.
const SOURCE = /^([a-z0-9][a-z0-9.-]*\.[a-z]{2,})\/([A-Z][A-Z0-9_]+)$/i;

// Run twg in agent mode on the clone's site, with the JSON on stdout. In
// agent mode twg otherwise may write a large result to a file and print a
// YAML summary instead. Never throws.
function twg({ exec = run, cwd }, site, args) {
  return exec('twg', [...args, '-o', 'json', '--output-summary', 'none', '--site', site], { cwd, env: { ...process.env, TWG_AGENT_DEFAULTS: '1' } });
}

// TWG's error message. Failures may come as YAML even with -o json.
function twgMessage(r) {
  const text = `${r.stdout}\n${r.stderr}`;
  try {
    const data = JSON.parse(r.stdout);
    if (data && data.error && data.error.message) return data.error.message;
  } catch { /* not JSON */ }
  const m = /message:\s*"?([^"\n]+)"?/.exec(text);
  return m ? m[1].trim() : (text.trim().split('\n')[0] || 'no details');
}

function parse(r) {
  try {
    return JSON.parse(r.stdout) || {};
  } catch {
    return {};
  }
}

// A failed twg call in the contract's words.
function twgFailed(r, t, what) {
  if (r.missing) return fail('CLI_MISSING', 'The TWG CLI (twg) is not installed.', INSTALL_FIX);
  const why = twgMessage(r);
  if (/token|login|auth/i.test(why)) return fail('NOT_LOGGED_IN', `twg is not logged in to ${t.site}: ${why}`, loginFix(t.site));
  if (/does not exist|not found|no project/i.test(why)) return fail('TARGET_UNAVAILABLE', `Jira could not find what Cairn asked for while ${what}: ${why}`, `Check the key, and that your login can see it in ${t.project}.`);
  return fail('PROVIDER_ERROR', `Jira rejected ${what}: ${why}`, 'Check the message above, then try again.');
}

function loginFix(site) {
  return `Run twg setup in your own terminal and sign in to ${site}, then ask again.`;
}

// Which Jira project does this clone's work go to? It comes from .cairn.
function target({ exec = run, cwd } = {}) {
  const s = readSetup({ exec, cwd });
  if (!s.ok) return s;
  if (!s.setup || s.setup.tracker.adapter !== PROVIDER) {
    return fail('NOT_THIS_PROVIDER', 'This clone does not name Jira as its tracker.', 'Run Cairn\'s setup and choose Jira as the tracker.');
  }
  const m = SOURCE.exec(s.setup.tracker.target);
  if (!m) {
    return fail('BAD_SETUP', `${s.path} names the Jira tracker "${s.setup.tracker.target}", which is not SITE/PROJECT.`, 'Run Cairn\'s setup again, with a tracker such as jira:example.atlassian.net/KAN.');
  }
  const site = m[1].toLowerCase();
  const project = m[2].toUpperCase();
  return { ok: true, provider: PROVIDER, target: `${site}/${project}`, site, project };
}

// Is twg logged in to the clone's site? Only the login name is read.
// Tokens and token sources are never copied into the result.
function auth({ exec = run, cwd } = {}) {
  const t = target({ exec, cwd });
  if (!t.ok) return t;
  const r = twg({ exec, cwd }, t.site, ['doctor']);
  if (r.missing) return fail('CLI_MISSING', 'The TWG CLI (twg) is not installed.', INSTALL_FIX);
  let data;
  try {
    data = JSON.parse(r.stdout).data;
  } catch {
    return fail('CLI_MISSING', 'This version of the TWG CLI cannot report its login as JSON.', 'Update it with twg upgrade.');
  }
  const conn = (data && data.connectivity) || {};
  if (!conn.ok) {
    return fail('NOT_LOGGED_IN', `twg is not logged in to ${t.site}: ${conn.message || 'no login found'}`, loginFix(t.site));
  }
  const login = data.auth && data.auth.resolved && data.auth.resolved.user;
  return { ok: true, provider: PROVIDER, login: login || null, site: t.site };
}

// What may the user do in the project? TWG does not report Jira
// permissions, so this checks that the project exists and the login can
// see it, and lists every tracker action. Jira itself refuses a change the
// login may not make.
function access({ exec = run, cwd, action } = {}) {
  if (action !== undefined && !ACTIONS[action]) {
    return fail('UNKNOWN_ACTION', `The Jira provider does not know the action "${action}".`, `Use one of: ${Object.keys(ACTIONS).join(', ')}.`);
  }
  const t = target({ exec, cwd });
  if (!t.ok) return t;
  const r = twg({ exec, cwd }, t.site, ['jira', 'space', 'get', t.project]);
  if (r.missing) return fail('CLI_MISSING', 'The TWG CLI (twg) is not installed.', INSTALL_FIX);
  if (!r.ok) {
    const why = twgMessage(r);
    if (/token|login|auth/i.test(why)) return fail('NOT_LOGGED_IN', `twg is not logged in to ${t.site}: ${why}`, loginFix(t.site));
    return fail('TARGET_UNAVAILABLE', `The Jira project ${t.project} on ${t.site} was not found, or your login cannot see it: ${why}`, `Check the project key in .cairn, or ask a Jira admin of ${t.site} for access to ${t.project}.`);
  }
  return {
    ok: true,
    provider: PROVIDER,
    target: t.target,
    permission: 'unverified',
    allowed: Object.keys(ACTIONS),
    note: 'TWG does not report Jira permissions. Jira refuses a change your login may not make, and Cairn reports it.',
  };
}

// Everything the setup check needs. A failed step leaves the steps after it
// with that same failure.
function check({ exec = run, cwd } = {}) {
  const t = target({ exec, cwd });
  const a = t.ok ? auth({ exec, cwd }) : t;
  const acc = a.ok ? access({ exec, cwd }) : a;
  const first = [t, a, acc].find((r) => !r.ok);
  const head = first
    ? { ok: false, code: first.code, message: first.message, fix: first.fix }
    : { ok: true, provider: PROVIDER };
  return { ...head, target: t, auth: a, access: acc };
}

// --- Work items ---

const KEY = /^([A-Z][A-Z0-9_]+)-(\d+)$/;

// Jira stores descriptions and comments in its own document format (ADF).
// This writes one back as Markdown, in the forms Cairn's drafts use, so a
// saved draft reads back the same.
// The file names of the images a document shows, from its media nodes.
function mediaNames(node) {
  if (!node) return [];
  const here = node.type === 'media' && node.attrs && node.attrs.alt ? [node.attrs.alt] : [];
  return [...here, ...(node.content || []).flatMap(mediaNames)];
}

// An attachment as an entry of an images list.
const imageOf = (a) => ({ url: a.content, alt: a.filename });

function adfToMarkdown(node) {
  if (!node) return '';
  const inline = (nodes = []) => nodes.map((n) => {
    if (n.type === 'hardBreak') return '\n';
    if (n.type === 'mention') return (n.attrs && n.attrs.text) || '';
    if (n.type === 'inlineCard') return (n.attrs && n.attrs.url) || '';
    if (n.type === 'emoji') return (n.attrs && n.attrs.text) || '';
    let text = n.text || '';
    for (const m of n.marks || []) {
      if (m.type === 'code') text = `\`${text}\``;
      else if (m.type === 'strong') text = `**${text}**`;
      else if (m.type === 'em') text = `_${text}_`;
      else if (m.type === 'strike') text = `~~${text}~~`;
      else if (m.type === 'link') text = `[${text}](${m.attrs.href})`;
    }
    return text;
  }).join('');
  const indent = (text, pad) => text.split('\n').map((l, i) => (i && l ? pad + l : l)).join('\n');
  const block = (n) => {
    const kids = n.content || [];
    switch (n.type) {
      case 'doc': return kids.map(block).filter((b) => b !== '').join('\n\n');
      case 'paragraph': return inline(kids);
      case 'heading': return `${'#'.repeat((n.attrs && n.attrs.level) || 1)} ${inline(kids)}`;
      case 'bulletList': return kids.map((li) => `- ${indent(listItem(li), '  ')}`).join('\n');
      case 'orderedList': {
        const start = (n.attrs && n.attrs.order) || 1;
        return kids.map((li, i) => { const p = `${start + i}. `; return p + indent(listItem(li), ' '.repeat(p.length)); }).join('\n');
      }
      case 'codeBlock': return `\`\`\`${(n.attrs && n.attrs.language) || ''}\n${kids.map((k) => k.text || '').join('')}\n\`\`\``;
      case 'blockquote': return kids.map(block).join('\n\n').split('\n').map((l) => `> ${l}`).join('\n');
      case 'rule': return '---';
      // A pasted image: Jira keeps the file as an attachment, named by alt.
      case 'media': return `![${(n.attrs && n.attrs.alt) || 'image'}](attachment)`;
      case 'mediaSingle':
      case 'mediaGroup': return kids.map(block).join('\n\n');
      default: return kids.length ? kids.map(block).join('\n\n') : inline([n]);
    }
  };
  const listItem = (li) => (li.content || []).map((k) => (k.type.endsWith('List') ? block(k) : block(k))).join('\n');
  return block(node).trim();
}

// The same Markdown, whatever line endings and blank lines it came with.
const sameText = (a, b) => normal(a) === normal(b);
function normal(text) {
  return String(text || '').replace(/\r\n/g, '\n').split('\n').map((l) => l.trimEnd()).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

const browse = (t, key) => `https://${t.site}/browse/${key}`;
const isDone = (fields) => ((fields.status && fields.status.statusCategory) || fields.statusCategory || {}).key === 'done';

// The contract kind of a work item: its type, or the bug label on the
// type a bug falls back to.
function kindOf(issue, specs) {
  const type = issue.issuetype && issue.issuetype.name;
  const labels = issue.labels || [];
  for (const kind of KINDS) {
    const s = specs[kind];
    if (s && s.type === type && (s.via === 'type' || labels.includes(s.label))) return kind;
  }
  return null;
}

// JQL for open items of a kind.
function kindJql(t, spec) {
  const label = spec.via === 'label' ? ` AND labels = "${spec.label}"` : '';
  return `project = ${t.project} AND issuetype = "${spec.type}"${label} AND statusCategory != Done ORDER BY created ASC`;
}

// Run a JQL query, and read every page of its results, up to MAX_PAGES.
const PAGE = 100;
const MAX_PAGES = Number(process.env.CAIRN_JIRA_MAX_PAGES || 20);
function query(ctx, t, jql, what) {
  const issues = [];
  let after = null;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const r = twg(ctx, t.site, ['jira', 'workitem', 'query', '--jql', jql, '--fields', 'summary,status,issuetype,labels,parent', '--limit', String(PAGE), ...(after ? ['--after', after] : [])]);
    if (!r.ok) return twgFailed(r, t, what);
    const data = parse(r);
    issues.push(...((data.data || {}).issues || []));
    const info = data.pageInfo || {};
    if (!info.hasNextPage || !info.nextCursor) return { ok: true, issues };
    after = info.nextCursor;
  }
  return fail('PROVIDER_ERROR', `Jira returned more than ${MAX_PAGES * PAGE} work items while ${what}.`, `Narrow the request, or close work items in ${t.project} that are done.`);
}

// One work item, by key.
function getIssue(ctx, t, key, args = []) {
  const r = twg(ctx, t.site, ['jira', 'workitem', 'get', key, ...args]);
  if (!r.ok) {
    if (/does not exist|not have permission|not found/i.test(twgMessage(r))) {
      return fail('TARGET_UNAVAILABLE', `${key} was not found in ${t.target}, or your login cannot see it.`, 'Check the work item key.');
    }
    return twgFailed(r, t, `reading ${key}`);
  }
  const data = parse(r).data;
  return { ok: true, issue: Array.isArray(data) ? data[0] : data };
}

// Cairn's comment map, kept on the work item as a hidden property:
// {"<comment id>": {key, hash, hidden}}. Empty when the item has none.
const PROPERTY = 'cairn.comments';
function readMarks(ctx, t, key) {
  const r = twg(ctx, t.site, ['jira', 'workitem', 'property', 'get', '--issue-id', key, '--property-key', PROPERTY]);
  if (r.ok) return { ok: true, marks: (parse(r).data || {}).value || {} };
  if (/does not exist/i.test(twgMessage(r))) return { ok: true, marks: {} };
  return twgFailed(r, t, `reading Cairn's comments on ${key}`);
}

// A Cairn comment's body as Cairn wrote it: the hidden lines Jira cannot
// keep, such as the marker and an architecture's covers line, come back
// from the property, so architecture.js reads it as it reads GitHub's.
function commentBody(markdown, mark) {
  if (!mark) return markdown;
  const marker = mark.key ? `<!-- cairn key=${mark.key} -->` : '<!-- cairn -->';
  return [markdown, ...(mark.hidden || []), marker].join('\n\n');
}

// Children in the parent's planned order: the order the parent's body
// lists their keys, as for a feature's tasks. The rest follow, oldest first.
function inBodyOrder(children, body) {
  const listed = [...String(body).matchAll(/\b([A-Z][A-Z0-9_]+-\d+)\b/g)].map((m) => m[1]);
  const rank = (c) => { const i = listed.indexOf(c.id); return i < 0 ? listed.length : i; };
  return children.map((c, i) => ({ c, i })).sort((a, b) => rank(a.c) - rank(b.c) || a.i - b.i).map((x) => x.c);
}

function getItem({ exec = run, cwd, id } = {}) {
  const t = target({ exec, cwd });
  if (!t.ok) return t;
  const ctx = { exec, cwd };
  const got = getIssue(ctx, t, id, ['--full']);
  if (!got.ok) return got;
  const kinds = projectKinds(ctx, t);
  if (!kinds.ok) return kinds;
  const marks = readMarks(ctx, t, id);
  if (!marks.ok) return marks;
  const kids = query(ctx, t, `parent = ${id} ORDER BY created ASC`, `reading the children of ${id}`);
  if (!kids.ok) return kids;

  const i = got.issue;
  const body = adfToMarkdown(i.description);
  const pictures = (i.attachment || []).filter((a) => /^image\//.test(a.mimeType || ''));
  const shown = (doc) => {
    const names = mediaNames(doc);
    return pictures.filter((a) => names.includes(a.filename)).map(imageOf);
  };
  const comments = (i.comments || (i.comment && i.comment.comments) || []).map((c) => {
    const mark = marks.marks[c.id];
    return {
      id: String(c.id),
      author: c.author && c.author.displayName,
      body: commentBody(adfToMarkdown(c.body), mark),
      url: `${browse(t, i.key)}?focusedCommentId=${c.id}`,
      // Jira writes local time with an offset, and the contract's times are UTC.
      at: c.created ? new Date(c.created).toISOString() : null,
      cairn: Boolean(mark),
      images: shown(c.body),
    };
  });
  const children = kids.issues.map((c) => ({ id: c.key, title: c.summary, kind: kindOf(c, kinds.specs), state: isDone(c) ? 'closed' : 'open' }));
  return {
    ok: true,
    provider: PROVIDER,
    // Every image attachment, because an image pasted in a comment is also
    // an attachment of the item.
    item: { id: i.key, url: browse(t, i.key), title: i.summary, kind: kindOf(i, kinds.specs), state: isDone(i) ? 'closed' : 'open', body, images: pictures.map(imageOf), parent: (i.parent && i.parent.key) || null },
    comments,
    children: inBodyOrder(children, body),
    changes: [],
  };
}

// Open items of one kind, oldest first.
function listItems({ exec = run, cwd, kind } = {}) {
  const t = target({ exec, cwd });
  if (!t.ok) return t;
  const ctx = { exec, cwd };
  const kinds = projectKinds(ctx, t);
  if (!kinds.ok) return kinds;
  const spec = kinds.specs[kind];
  if (!spec) return noKind(kind, t);
  const res = query(ctx, t, kindJql(t, spec), `listing ${kind} work items`);
  if (!res.ok) return res;
  return { ok: true, provider: PROVIDER, kind, via: spec.via, items: res.issues.map((i) => ({ id: i.key, url: browse(t, i.key), title: i.summary })) };
}

// Turn what the user said into a work item in this project: a key, a
// browse link, or a description matched against open item titles.
function findItem({ exec = run, cwd, query: text0 } = {}) {
  const t = target({ exec, cwd });
  if (!t.ok) return t;
  const ctx = { exec, cwd };
  const text = text0.trim();
  const done = (matches, exact) => ({ ok: true, provider: PROVIDER, query: text, matches, exact });
  const kinds = projectKinds(ctx, t);
  if (!kinds.ok) return kinds;
  const toMatch = (i) => ({ id: i.key, title: i.summary, kind: kindOf(i, kinds.specs), state: isDone(i) ? 'closed' : 'open', url: browse(t, i.key) });

  let key = KEY.test(text.toUpperCase()) ? text.toUpperCase() : null;
  if (!key && /^https?:\/\//i.test(text)) {
    let url;
    try {
      url = new URL(text);
    } catch {
      url = null;
    }
    const m = url && /^\/browse\/([A-Za-z][A-Za-z0-9_]+-\d+)\/?$/.exec(url.pathname);
    if (!url || url.hostname.toLowerCase() !== t.site) {
      return fail('NOT_THIS_PROVIDER', `${text} is not on ${t.site}, the Jira site this clone works on.`, `Give a work item in ${t.target}, or run Cairn from a clone set up for that site.`);
    }
    if (!m) return fail('TARGET_UNAVAILABLE', `${text} is not a link to a work item.`, `Link to a work item, such as ${browse(t, `${t.project}-1`)}.`);
    key = m[1].toUpperCase();
  }
  if (key) {
    if (KEY.exec(key)[1] !== t.project) {
      return fail('NOT_THIS_PROVIDER', `${key} is not in ${t.project}, the Jira project this clone works on.`, `Give a work item in ${t.project}, or set up the clone for that project.`);
    }
    const got = getIssue(ctx, t, key);
    if (!got.ok) return got;
    return done([toMatch(got.issue)], true);
  }
  const open = query(ctx, t, `project = ${t.project} AND statusCategory != Done ORDER BY created ASC`, 'listing open work items');
  if (!open.ok) return open;
  const { matches, exact } = matchItems(text, open.issues.map(toMatch));
  return done(matches, exact);
}

// Find the open item a draft updates: among the parent's children of
// this kind, then an open item of this kind with the same title and no
// parent, such as one left by a run that stopped before linking.
function findExisting(ctx, t, spec, title, parent) {
  const same = (i) => i.summary.trim() === title.trim() && i.issuetype.name === spec.type
    && (spec.via === 'type' || (i.labels || []).includes(spec.label));
  if (parent) {
    const kids = query(ctx, t, `parent = ${parent} AND statusCategory != Done ORDER BY created ASC`, `reading the children of ${parent}`);
    if (!kids.ok) return kids;
    const child = kids.issues.find(same);
    if (child) return { ok: true, key: child.key, linked: true };
  }
  const open = query(ctx, t, kindJql(t, spec), 'listing open work items');
  if (!open.ok) return open;
  const orphan = open.issues.find((i) => same(i) && (!parent || !i.parent));
  return { ok: true, key: orphan ? orphan.key : null, linked: false };
}

// Create a work item, or update the open one of the same kind and title.
// With `parent`, the item is a child of that item. With `id`, update that
// open item, title included, which is how an item is renamed. A draft that
// matches the item already changes nothing.
function saveItem({ exec = run, cwd, kind, file, parent, id } = {}) {
  const draft = readDraft(file);
  if (!draft.ok) return draft;
  const t = target({ exec, cwd });
  if (!t.ok) return t;
  const ctx = { exec, cwd };
  for (const action of parent ? ['create-item', 'label', 'link-child'] : ['create-item', 'label']) {
    const a = access({ exec, cwd, action });
    if (!a.ok) return a;
  }
  const kinds = projectKinds(ctx, t);
  if (!kinds.ok) return kinds;
  const spec = kinds.specs[kind];
  if (!spec) return noKind(kind, t);
  if (parent) {
    const p = getIssue(ctx, t, parent);
    if (!p.ok) return p;
  }

  let found;
  if (id) {
    const got = getIssue(ctx, t, id);
    if (!got.ok) return got;
    if (isDone(got.issue) || kindOf(got.issue, kinds.specs) !== kind) {
      return fail('TARGET_UNAVAILABLE', `${id} is not an open ${kind} in ${t.target}.`, `Check the key, or save without --id to create the ${kind}.`);
    }
    found = { ok: true, key: id, linked: Boolean(parent && got.issue.parent && got.issue.parent.key === parent) };
  } else {
    found = findExisting(ctx, t, spec, draft.title, parent);
    if (!found.ok) return found;
  }

  const body = draft.body.trim();
  let key = found.key;
  let changed = true;
  if (key) {
    const now = getIssue(ctx, t, key);
    if (!now.ok) return now;
    const args = [];
    if (id && now.issue.summary !== draft.title) args.push('--summary', draft.title);
    if (!sameText(adfToMarkdown(now.issue.description), body)) args.push('--description', body, '--description-format', 'markdown');
    if (parent && !found.linked) args.push('--parent', parent);
    changed = args.length > 0;
    if (changed) {
      const r = twg(ctx, t.site, ['jira', 'workitem', 'update', '--id', key, ...args]);
      if (!r.ok) return twgFailed(r, t, `updating ${key}`);
    }
  } else {
    const args = ['jira', 'workitem', 'create', '--space', t.project, '--type', spec.type, '--summary', draft.title, '--description', body, '--description-format', 'markdown'];
    if (spec.via === 'label') args.push('--labels', spec.label);
    if (parent) args.push('--parent', parent);
    const r = twg(ctx, t.site, args);
    if (!r.ok) return twgFailed(r, t, `creating the ${kind}`);
    key = (((parse(r).data || {}).issue) || {}).key;
    if (!key) return fail('PROVIDER_ERROR', `Jira created the ${kind} but did not return its key.`, `Look for "${draft.title}" in ${t.project}, then save again.`);
  }

  const result = { ok: true, provider: PROVIDER, kind, via: spec.via, created: !found.key, changed, item: { id: key, url: browse(t, key), title: draft.title } };
  if (parent) {
    result.parent = parent;
    result.linked = !found.linked;
  }
  return result;
}

// Jira has no order among the children of a work item that Cairn can set,
// so the parent's numbered list is the order of record, and get-item reads
// children in that order. This changes nothing in Jira.
function orderChildren({ exec = run, cwd, parent, ids } = {}) {
  const t = target({ exec, cwd });
  if (!t.ok) return t;
  return { ok: true, provider: PROVIDER, parent, order: ids, moved: 0, via: 'list' };
}

// Lines Jira cannot hide: Cairn's marker, and others such as an
// architecture's covers line. They go in the property, not the comment.
const HIDDEN = /^<!--\s*cairn\b.*-->$/;

// The line a new version of a keyed comment adds, linking the one before.
// Plain, not italic as on GitHub: Jira splits italic text around a link,
// so it would not read back as the same Markdown.
const replacesLine = (url) => `Replaces an [earlier version](${url}).`;

function writeMarks(ctx, t, key, marks) {
  const r = twg(ctx, t.site, ['jira', 'workitem', 'property', 'set', '--issue-id', key, '--property-key', PROPERTY, '--value-json', JSON.stringify(marks)]);
  return r.ok ? { ok: true } : twgFailed(r, t, `saving Cairn's comment list on ${key}`);
}

// Comment on a work item. Cairn never edits a posted comment. With a key,
// a re-run with new text posts a new version that links to the latest
// one, and identical text posts nothing. The issue property records which
// comments are Cairn's, their keys, and their hidden lines.
function comment({ exec = run, cwd, id, file, key } = {}) {
  const body = readBody(file);
  if (!body.ok) return body;
  const t = target({ exec, cwd });
  if (!t.ok) return t;
  const ctx = { exec, cwd };
  const a = access({ exec, cwd, action: 'comment' });
  if (!a.ok) return a;
  const got = getIssue(ctx, t, id, ['--comments']);
  if (!got.ok) return got;
  const marks = readMarks(ctx, t, id);
  if (!marks.ok) return marks;

  const posted = new Set((got.issue.comments || (got.issue.comment && got.issue.comment.comments) || []).map((c) => String(c.id)));
  const toComment = (cid) => ({ id: cid, url: `${browse(t, id)}?focusedCommentId=${cid}` });
  const lines = body.text.split('\n');
  const hidden = lines.filter((l) => HIDDEN.test(l.trim())).map((l) => l.trim());
  const visible = lines.filter((l) => !HIDDEN.test(l.trim())).join('\n').trim();
  const hash = crypto.createHash('sha256').update(body.text.trim()).digest('hex');

  const latest = key
    ? Object.keys(marks.marks).filter((cid) => marks.marks[cid].key === key && posted.has(cid)).sort((x, y) => Number(x) - Number(y)).pop()
    : null;
  if (latest && marks.marks[latest].hash === hash) {
    return { ok: true, provider: PROVIDER, comment: toComment(latest), created: false, changed: false, replaces: null };
  }
  const text = latest ? `${visible}\n\n${replacesLine(toComment(latest).url)}` : visible;
  const r = twg(ctx, t.site, ['jira', 'workitem', 'comment', 'create', '--issue-id', id, '--body', text, '--body-format', 'markdown']);
  if (!r.ok) return twgFailed(r, t, `commenting on ${id}`);
  const cid = String((parse(r).data || {}).id || '');
  if (!cid) return fail('PROVIDER_ERROR', `Jira posted the comment on ${id} but did not return its id.`, `Check the comments on ${browse(t, id)}.`);

  const saved = writeMarks(ctx, t, id, { ...marks.marks, [cid]: { key: key || null, hash, hidden } });
  if (!saved.ok) {
    return fail(saved.code, `The comment is posted on ${id}, but Cairn could not record it as its own: ${saved.message}`, saved.fix);
  }
  return { ok: true, provider: PROVIDER, comment: toComment(cid), created: true, changed: true, replaces: latest ? toComment(latest) : null };
}

// Show a branch or a pull request on the work item, as a remote link.
// TWG keys the link by its URL, so linking again changes nothing.
function linkChange({ exec = run, cwd, id, url, kind, title } = {}) {
  const t = target({ exec, cwd });
  if (!t.ok) return t;
  const ctx = { exec, cwd };
  const a = access({ exec, cwd, action: 'link-child' });
  if (!a.ok) return a;
  const r = twg(ctx, t.site, ['jira', 'workitem', 'link', kind, '--id', id, '--target', url, '--title', title]);
  if (!r.ok) return twgFailed(r, t, `linking ${url} on ${id}`);
  return { ok: true, provider: PROVIDER, linked: true };
}

// Move each item to done, through the transition whose target status is
// in Jira's done category. An item already done is left alone, and a
// failure on one item does not stop the others.
function closeItems({ exec = run, cwd, ids } = {}) {
  const t = target({ exec, cwd });
  if (!t.ok) return t;
  const ctx = { exec, cwd };
  const a = access({ exec, cwd, action: 'close-item' });
  if (!a.ok) return a;
  const out = { ok: true, provider: PROVIDER, closed: [], already: [], failed: [] };
  for (const id of ids) {
    const got = getIssue(ctx, t, id);
    if (!got.ok) { out.failed.push({ id, message: got.message }); continue; }
    if (isDone(got.issue)) { out.already.push(id); continue; }
    const list = twg(ctx, t.site, ['jira', 'workitem', 'transitions', 'query', '--id', id]);
    if (!list.ok) { out.failed.push({ id, message: twgMessage(list) }); continue; }
    const done = (((parse(list).data || {}).transitions) || []).find((tr) => String(tr.category).toLowerCase() === 'done');
    if (!done) { out.failed.push({ id, message: `${id} has no transition to a done status. Move it by hand in Jira.` }); continue; }
    const r = twg(ctx, t.site, ['jira', 'workitem', 'transition', '--id', id, '--transition-id', String(done.id)]);
    if (r.ok) out.closed.push(id);
    else out.failed.push({ id, message: twgMessage(r) });
  }
  return out;
}

// The project's fix version with this name, released or not, or null.
function findVersion(ctx, t, name) {
  const r = twg(ctx, t.site, ['jira', 'space', 'versions', 'query', '--key', t.project, '--filter', 'released,unreleased', '--search-string', name, '--limit', '50']);
  if (!r.ok) return { ok: false, result: twgFailed(r, t, `reading the fix versions of ${t.project}`) };
  const found = (((parse(r).data || {}).versions) || []).find((v) => v.name === name);
  return { ok: true, version: found || null };
}

// Record a release as a released fix version named after the tag: create
// it with the notes, set it on each item, then mark it released. An
// unreleased version with that name is reused, so an interrupted run can
// finish. With `check`, only report whether the release can be recorded.
function recordRelease({ exec = run, cwd, tag, file, ids = [], check = false } = {}) {
  const t = target({ exec, cwd });
  if (!t.ok) return t;
  const ctx = { exec, cwd };
  const found = findVersion(ctx, t, tag);
  if (!found.ok) return found.result;
  if (found.version && found.version.released) {
    return fail('TAG_EXISTS', `The Jira project ${t.project} already has a released fix version ${tag}.`, `Choose another version, or look at the fix version ${tag} in ${t.project}'s releases.`);
  }
  if (check) return { ok: true, provider: PROVIDER, recorded: false, exists: Boolean(found.version) };

  const notes = readBody(file);
  if (!notes.ok) return notes;
  const a = access({ exec, cwd, action: 'record-release' });
  if (!a.ok) return a;
  let version = found.version;
  if (!version) {
    const made = twg(ctx, t.site, ['jira', 'space', 'version', 'create', '--key', t.project, '--name', tag, '--description', notes.text]);
    if (!made.ok) return twgFailed(made, t, `creating the fix version ${tag}`);
    version = parse(made).data;
  }
  const set = [];
  const failed = [];
  for (const id of ids) {
    const r = twg(ctx, t.site, ['jira', 'workitem', 'update', '--id', id, '--add-fix-versions', tag]);
    if (r.ok) set.push(id);
    else {
      const why = twgMessage(r);
      // A project without Releases turned on offers no fix versions.
      const message = /not available/i.test(why) ? `${id} does not offer fix versions. Turn on Releases in ${t.project}'s features, then run the release again. ${why}` : why;
      failed.push({ id, message });
    }
  }
  // The developer's own date, as Jira shows release dates without a time.
  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const rel = twg(ctx, t.site, ['jira', 'space', 'version', 'update', '--id', String(version.id), '--released', 'true', '--release-date', today]);
  if (!rel.ok) return twgFailed(rel, t, `marking the fix version ${tag} as released`);
  return { ok: true, provider: PROVIDER, recorded: true, version: { id: String(version.id), name: tag, created: !found.version }, set, failed };
}

// A Jira attachment's content URL, as get-item lists it.
const ATTACHMENT_URL = /\/rest\/api\/3\/attachment\/content\/(\d+)$/;

// Download one image attached on Jira into a folder outside the clone,
// with the developer's own login through TWG.
function getImage({ exec = run, cwd, url, out } = {}) {
  const t = target({ exec, cwd });
  if (!t.ok) return t;
  const m = ATTACHMENT_URL.exec(url || '');
  if (!m) return fail('NOT_THIS_PROVIDER', `${url} is not an image attached on Jira.`, 'Pass an image URL from the images list that get-item returned.');
  const folder = imageFolder({ exec, cwd }, out);
  if (!folder.ok) return folder;
  const temp = path.join(folder.dir, `.attachment-${m[1]}`);
  const r = twg({ exec, cwd }, t.site, ['jira', 'workitem', 'attachment', 'download', '--attachment-id', m[1], '--output-path', temp]);
  if (!r.ok) return twgFailed(r, t, `downloading the Jira attachment ${m[1]}`);
  const got = parse(r).data || {};
  if (!/^image\//.test(got.contentType || '')) {
    fs.rmSync(temp, { force: true });
    return fail('PROVIDER_ERROR', `The attachment ${m[1]} is ${got.contentType || 'something'}, not an image.`, 'Pass an image URL from the images list that get-item returned.');
  }
  const name = `${m[1]}-${String(got.filename || 'image').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[-.]+/, '')}`;
  const file = path.join(folder.dir, name);
  fs.renameSync(temp, file);
  return { ok: true, provider: PROVIDER, path: file, type: got.contentType, bytes: got.bytes };
}

const commands = {
  target: (args) => (args.length ? null : target()),
  auth: (args) => (args.length ? null : auth()),
  access: (args) => {
    const f = flags(args, ['for']);
    return f && access({ action: f.for });
  },
  check: (args) => (args.length ? null : check()),
  comment: (args) => {
    const f = flags(args, ['on', 'file', 'key']);
    if (!f || !KEY.test(f.on || '') || !f.file) return null;
    if (f.key !== undefined && !/^[a-z0-9][a-z0-9._-]*$/i.test(f.key)) return null;
    return comment({ id: f.on, file: f.file, key: f.key });
  },
  'find-item': (args) => {
    const f = flags(args, ['query']);
    return f && f.query && f.query.trim() ? findItem({ query: f.query }) : null;
  },
  'get-item': (args) => {
    const f = flags(args, ['id']);
    return f && KEY.test(f.id || '') ? getItem({ id: f.id }) : null;
  },
  'list-items': (args) => {
    const f = flags(args, ['kind']);
    return f && KINDS.includes(f.kind) ? listItems({ kind: f.kind }) : null;
  },
  'order-children': (args) => {
    const f = flags(args, ['parent', 'ids']);
    if (!f || !KEY.test(f.parent || '') || !f.ids) return null;
    const ids = f.ids.split(',');
    if (!ids.every((i) => KEY.test(i)) || new Set(ids).size !== ids.length) return null;
    return orderChildren({ parent: f.parent, ids });
  },
  'link-change': (args) => {
    const f = flags(args, ['id', 'url', 'kind', 'title']);
    if (!f || !KEY.test(f.id || '') || !/^https:\/\//.test(f.url || '') || !['branch', 'pr'].includes(f.kind) || !f.title) return null;
    return linkChange(f);
  },
  'get-image': (args) => {
    const f = flags(args, ['url', 'out']);
    if (!f || !f.url || !f.out) return null;
    return getImage(f);
  },
  'record-release': (args) => {
    const check = args.includes('--check');
    const f = flags(args.filter((a) => a !== '--check'), ['tag', 'file', 'ids']);
    if (!f || !f.tag || (!check && !f.file)) return null;
    const ids = f.ids ? f.ids.split(',') : [];
    if (!ids.every((i) => KEY.test(i))) return null;
    return recordRelease({ tag: f.tag, file: f.file, ids, check });
  },
  'close-items': (args) => {
    const f = flags(args, ['ids']);
    if (!f || !f.ids) return null;
    const ids = f.ids.split(',');
    return ids.every((i) => KEY.test(i)) ? closeItems({ ids }) : null;
  },
  'save-item': (args) => {
    const f = flags(args, ['kind', 'file', 'parent', 'id']);
    if (!f || !KINDS.includes(f.kind) || !f.file) return null;
    if ((f.parent && !KEY.test(f.parent)) || (f.id && !KEY.test(f.id))) return null;
    return saveItem({ kind: f.kind, file: f.file, parent: f.parent, id: f.id });
  },
};

if (require.main === module) {
  process.exitCode = cli(commands, process.argv.slice(2));
}

module.exports = { name: PROVIDER, roles: ROLES, commands, actions: ACTIONS, kinds: Object.fromEntries(KINDS.map((k) => [k, KIND_TYPES[k]])), target, auth, access, check, twgMessage, kindSpecs, adfToMarkdown, getItem, listItems, findItem, saveItem, orderChildren, comment, linkChange, closeItems, recordRelease, getImage };
