#!/usr/bin/env node
// Cairn's entry point for every adapter command. It reads the clone's
// .cairn file, which names the code source and the tracker source, and runs
// each command on the adapter that fills its role. Without .cairn, the git
// remote's provider fills both roles, exactly as when it runs alone.

'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ROLES, COMMANDS, SETUP_FILE, run, fail, flags, cli, readSetup } = require('./providers/lib.js');

const PROVIDERS = path.join(__dirname, 'providers');

// The adapter for a clone without .cairn. Only GitHub exists as a code host,
// and it reports NOT_THIS_PROVIDER for any other remote.
const DEFAULT = 'github';

// A Jira work item key, such as KAN-12. Other ids are numbers.
const KEY = /^[A-Z][A-Z0-9_]+-\d+$/;

// The Jira key a branch names, as in feature-KAN-12/jira-setup.
const BRANCH_KEY = /(?:^|-)([A-Z][A-Z0-9_]+-\d+)\//;

function load(name) {
  const file = path.join(PROVIDERS, `${name}.js`);
  if (!/^[a-z][a-z0-9-]*$/.test(name) || !fs.existsSync(file)) return null;
  return require(file);
}

// The adapter for each role. Fails with BAD_SETUP when .cairn names an
// adapter that does not exist or does not fill the role.
function adapters({ exec = run, cwd, load: loadAdapter = load } = {}) {
  const s = readSetup({ exec, cwd });
  if (!s.ok) return s;
  if (!s.setup) {
    const one = loadAdapter(DEFAULT);
    return { ok: true, tracker: one, code: one };
  }
  const out = { ok: true };
  for (const role of ['tracker', 'code']) {
    const name = s.setup[role].adapter;
    const mod = loadAdapter(name);
    if (!mod) return fail('BAD_SETUP', `${s.path} names "${name}" as the ${role} source, and Cairn has no ${name} adapter.`, 'Run Cairn\'s setup again with a supported source.');
    if (!(mod.roles || []).includes(role)) return fail('BAD_SETUP', `${s.path} names "${name}" as the ${role} source, and ${name} cannot be a ${role}.`, 'Run Cairn\'s setup again with a supported source.');
    out[role] = mod;
  }
  return out;
}

// Which role a command goes to. Commands of one role go to it. `comment`
// goes by the id it posts on, and `access --for` by the action's role.
// The other shared commands go to both.
function roleOf(name, args) {
  const inTracker = ROLES.tracker.commands.includes(name);
  const inCode = ROLES.code.commands.includes(name);
  if (inTracker !== inCode) return inTracker ? 'tracker' : 'code';
  const value = (flag) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : undefined; };
  if (name === 'comment') return KEY.test(value('--on') || '') ? 'tracker' : 'code';
  // The router asks the tracker first, then the code host. See joined.
  if (name === 'get-image') return 'code';
  if (name === 'access' && value('--for')) {
    const action = value('--for');
    return ROLES.code.actions.includes(action) && !ROLES.tracker.actions.includes(action) ? 'code' : 'tracker';
  }
  return 'both';
}

// Run one command. With one adapter for both roles, its result is returned
// unchanged. With two, a command for both roles returns each result, as
// `tracker` and `codeHost`, and fails when either fails.
function dispatch(name, args, opts = {}) {
  if (!COMMANDS.includes(name)) return null;
  const a = adapters(opts);
  if (!a.ok) return a;
  const role = roleOf(name, args);
  if (a.tracker === a.code) return a.code.commands[name](args);
  if (role !== 'both') return joined(a, name, args);
  const tracker = a.tracker.commands[name](args);
  if (tracker === null) return null;
  const codeHost = a.code.commands[name](args);
  if (codeHost === null) return null;
  const failed = [tracker, codeHost].find((r) => !r.ok);
  return failed ? { ...failed, tracker, codeHost } : { ok: true, tracker, codeHost };
}

// One approved release goes to both tools. The tracker is checked first,
// so a version it already released stops the release before anything is
// published. A failure to record it in the tracker is reported, and never
// undoes the published release.
function publishBoth(a, args, value) {
  const tag = value('--tag');
  const check = a.tracker.commands['record-release'](['--tag', tag, '--check']);
  if (!check || !check.ok) return check;
  // shortcut: the items come from the changes since the latest tag, so a
  // release made with --merged-since records the default range in the tracker.
  const listed = a.code.commands['list-changes']([]);
  const keys = listed && listed.ok ? [...new Set(listed.changes.flatMap((c) => c.closes).filter((id) => KEY.test(id)))] : [];

  // Both tools read the notes, and stdin can be read only once.
  const file = value('--file');
  let text;
  try { text = fs.readFileSync(file === '-' ? 0 : file, 'utf8'); } catch { return a.code.commands['publish-release'](args); }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairn-notes-'));
  const notes = path.join(dir, 'notes.md');
  fs.writeFileSync(notes, text);
  try {
    const i = args.indexOf('--file');
    const result = a.code.commands['publish-release']([...args.slice(0, i + 1), notes, ...args.slice(i + 2)]);
    if (!result || !result.ok) return result;
    const rec = a.tracker.commands['record-release'](['--tag', tag, '--file', notes, ...(keys.length ? ['--ids', keys.join(',')] : [])]);
    const trackerRelease = rec && rec.ok
      ? { recorded: rec.recorded, version: rec.version, set: rec.set, failed: rec.failed }
      : { recorded: false, message: rec ? rec.message : 'The tracker did not answer.' };
    if (listed && !listed.ok) trackerRelease.message = `The fix version is not set on any item, because Cairn could not read the released changes: ${listed.message}`;
    return { ...result, trackerRelease };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// A command of one role, with what the other role adds when the tracker
// and the code host differ.
function joined(a, name, args) {
  const value = (flag) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : undefined; };
  const unit = value('--for');
  // The code host names a branch by the item's kind, which only the tracker knows.
  if (name === 'start-change' && KEY.test(unit || '') && value('--kind') === undefined) {
    const item = a.tracker.commands['get-item'](['--id', unit]);
    if (!item || !item.ok) return item;
    args = item.item.kind ? [...args, '--kind', item.item.kind] : args;
  }
  // A full change for a Jira item closes the item and its open children,
  // which only the tracker knows.
  if (name === 'save-change' && KEY.test(unit || '') && !args.includes('--partial') && value('--closes') === undefined) {
    const item = a.tracker.commands['get-item'](['--id', unit]);
    if (!item || !item.ok) return item;
    const ids = [unit, ...item.children.filter((c) => c.state !== 'closed').map((c) => c.id)];
    args = [...args, '--closes', ids.join(',')];
  }
  if (name === 'publish-release' && args.includes('--approved') && !args.includes('--draft')) return publishBoth(a, args, value);
  // An image is downloaded by the tool it is attached on, with that tool's
  // login. The tracker answers NOT_THIS_PROVIDER for an image it does not hold.
  if (name === 'get-image') {
    const fromTracker = a.tracker.commands['get-image'](args);
    if (!fromTracker || fromTracker.code !== 'NOT_THIS_PROVIDER') return fromTracker;
  }
  const result = a[roleOf(name, args)].commands[name](args);
  // Show the pushed branch and the pull request on the item. A failed link
  // is reported, and never fails the change.
  const link = (key, url, kind, title) => {
    const r = a.tracker.commands['link-change'](['--id', key, '--url', url, '--kind', kind, '--title', title]);
    return r && r.ok ? { linked: true } : { linked: false, message: r ? r.message : 'The tracker could not link it.' };
  };
  // After a merge, move the Jira items the change closes to done. A failed
  // move is reported, and never undoes or fails the merge. Running it again
  // on a merged change finishes an interrupted run.
  if (name === 'merge-change' && result && result.ok) {
    const change = a.code.commands['get-change'](['--id', value('--id')]);
    const keys = change && change.ok ? change.change.closes.filter((id) => KEY.test(id)) : [];
    if (!change || !change.ok) return { ...result, closed: [], notClosed: [{ id: null, message: `Cairn could not read what the change closes: ${change ? change.message : 'no result'}` }] };
    if (!keys.length) return result;
    const moved = a.tracker.commands['close-items'](['--ids', keys.join(',')]);
    if (!moved || !moved.ok) return { ...result, closed: [], notClosed: keys.map((id) => ({ id, message: moved ? moved.message : 'The tracker did not answer.' })) };
    return { ...result, closed: [...moved.closed, ...moved.already], notClosed: moved.failed };
  }
  if (name === 'push-change' && result && result.ok) {
    const key = (BRANCH_KEY.exec(result.branch) || [])[1];
    if (key) return { ...result, link: link(key, result.url, 'branch', result.branch) };
  }
  if (name === 'save-change' && result && result.ok && KEY.test(unit || '')) {
    return { ...result, link: link(unit, result.change.url, 'pr', `Pull request #${result.change.id}`) };
  }
  // Release notes group the work by feature, and only the tracker knows the
  // Jira items the merged changes closed. Each item is read once.
  if (name === 'list-changes' && result && result.ok) {
    const keys = [...new Set(result.changes.flatMap((c) => c.closes).filter((id) => KEY.test(id)))];
    const items = [];
    for (const key of keys) {
      const got = a.tracker.commands['get-item'](['--id', key]);
      if (!got || !got.ok) return got;
      const { id, url, title, kind, state, parent } = got.item;
      items.push({ id, url, title, kind, state, parent });
    }
    return { ...result, items: [...result.items, ...items] };
  }
  // A tracker that is not the code host does not know an item's changes.
  if (name === 'get-item' && result && result.ok && KEY.test(result.item.id)) {
    const found = a.code.commands['find-changes'](['--for', result.item.id]);
    if (!found.ok) return found;
    return { ...result, changes: found.changes };
  }
  return result;
}

// Write .cairn with the code source and the tracker source, after checking
// both. A failed check puts back what was there before, so a clone is never
// left with a setup that does not work. Cairn never edits .gitignore: the
// result says whether git ignores .cairn, so the developer can add it.
function setup({ code, tracker, exec = run, cwd, load: loadAdapter } = {}) {
  const top = exec('git', ['rev-parse', '--show-toplevel'], { cwd });
  if (top.missing) return fail('GIT_MISSING', 'git is not installed.', 'Install Git from https://git-scm.com/downloads.');
  if (!top.ok) return fail('NOT_A_REPO', 'This directory is not inside a git clone.', 'cd into a clone of the repository, or clone it first.');
  const root = top.stdout.trim();
  const file = path.join(root, SETUP_FILE);
  const text = `${JSON.stringify({ code, tracker }, null, 2)}\n`;
  let before = null;
  try { before = fs.readFileSync(file, 'utf8'); } catch { /* no file yet */ }

  fs.writeFileSync(file, text);
  const opts = { exec, cwd, load: loadAdapter };
  const a = adapters(opts);
  // The targets come first, because they need no network: a source that
  // does not match the clone is named before any login is checked.
  let result = a.ok ? dispatch('target', [], opts) : a;
  if (result.ok) {
    const split = a.tracker === a.code ? { tracker: result, codeHost: result } : result;
    const wrong = [['code', code, split.codeHost], ['tracker', tracker, split.tracker]]
      .find(([, source, r]) => r.target && !source.endsWith(`:${r.target}`));
    if (wrong) {
      result = fail('BAD_SETUP', `The ${wrong[0]} source ${wrong[1]} does not match this clone, whose ${wrong[0]} target is ${wrong[2].target}.`, `Run setup again with ${wrong[1].split(':')[0]}:${wrong[2].target}.`);
    }
  }
  if (result.ok) result = dispatch('check', [], opts);
  if (!result.ok) {
    if (before === null) fs.rmSync(file, { force: true });
    else fs.writeFileSync(file, before);
    return { ...result, written: false };
  }
  const ignored = exec('git', ['check-ignore', '-q', SETUP_FILE], { cwd: root }).ok;
  return { ok: true, path: file, code, tracker, changed: before !== text, ignored, check: result };
}

function setupArgs(args) {
  const f = flags(args, ['code', 'tracker']);
  if (!f || !f.code || !f.tracker) return null;
  return setup({ code: f.code, tracker: f.tracker });
}

const commands = {
  ...Object.fromEntries(COMMANDS.map((name) => [name, (args) => dispatch(name, args)])),
  setup: setupArgs,
};

if (require.main === module) {
  process.exitCode = cli(commands, process.argv.slice(2));
}

module.exports = { commands, dispatch, roleOf, adapters, setup, KEY };
