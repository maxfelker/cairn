#!/usr/bin/env node
// Cairn's entry point for every adapter command. It reads the clone's
// .cairn file, which names the code source and the tracker source, and runs
// each command on the adapter that fills its role. Without .cairn, the git
// remote's provider fills both roles, exactly as when it runs alone.

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { ROLES, COMMANDS, run, fail, cli, readSetup } = require('./providers/lib.js');

const PROVIDERS = path.join(__dirname, 'providers');

// The adapter for a clone without .cairn. Only GitHub exists as a code host,
// and it reports NOT_THIS_PROVIDER for any other remote.
const DEFAULT = 'github';

// A Jira work item key, such as KAN-12. Other ids are numbers.
const KEY = /^[A-Z][A-Z0-9_]+-\d+$/;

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
  if (role !== 'both') return a[role].commands[name](args);
  const tracker = a.tracker.commands[name](args);
  if (tracker === null) return null;
  const codeHost = a.code.commands[name](args);
  if (codeHost === null) return null;
  const failed = [tracker, codeHost].find((r) => !r.ok);
  return failed ? { ...failed, tracker, codeHost } : { ok: true, tracker, codeHost };
}

const commands = Object.fromEntries(COMMANDS.map((name) => [name, (args) => dispatch(name, args)]));

if (require.main === module) {
  process.exitCode = cli(commands, process.argv.slice(2));
}

module.exports = { commands, dispatch, roleOf, adapters, KEY };
