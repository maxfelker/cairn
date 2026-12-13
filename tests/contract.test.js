'use strict';

// Every provider adapter in skills/cairn/providers/ must pass these tests.
// A new provider needs no changes here.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const DIR = path.join(__dirname, '..', 'skills', 'cairn', 'providers');
const { CODES, ACTIONS, COMMANDS, KINDS, ROLES, fail } = require(path.join(DIR, 'lib.js'));

const providers = fs.readdirSync(DIR)
  .filter((f) => f.endsWith('.js') && f !== 'lib.js')
  .map((f) => ({ file: path.join(DIR, f), mod: require(path.join(DIR, f)) }));

// Backticked names in the first column of a contract.md section's table.
function tableNames(section) {
  const md = fs.readFileSync(path.join(DIR, 'contract.md'), 'utf8');
  const body = md.split(/^## /m).find((s) => s.startsWith(section));
  assert.ok(body, `contract.md has a ${section} section`);
  return body.split('\n')
    .filter((line) => line.startsWith('| `'))
    .flatMap((line) => line.split('|')[1].match(/`([^`\s]+)/g).map((m) => m.slice(1)));
}

test('contract.md and lib.js agree on codes, actions, and commands', () => {
  assert.deepEqual(tableNames('Codes').sort(), [...CODES].sort());
  assert.deepEqual(tableNames('Actions').sort(), [...ACTIONS].sort());
  assert.deepEqual(tableNames('Commands').sort(), [...COMMANDS].sort());
  assert.deepEqual(tableNames('Kinds').sort(), [...KINDS].sort());
});

// Each row of contract.md's Roles table: the role, then the backticked
// commands and actions.
function rolesTable() {
  const md = fs.readFileSync(path.join(DIR, 'contract.md'), 'utf8');
  const body = md.split(/^## /m).find((s) => s.startsWith('Roles'));
  assert.ok(body, 'contract.md has a Roles section');
  const names = (cell) => (cell.match(/`([^`\s]+)`/g) || []).map((m) => m.slice(1, -1));
  return Object.fromEntries(body.split('\n')
    .filter((line) => line.startsWith('| `'))
    .map((line) => {
      const [, role, commands, actions] = line.split('|');
      return [names(role)[0], { commands: names(commands), actions: names(actions) }];
    }));
}

test('contract.md and lib.js agree on roles, and the roles cover the contract', () => {
  const table = rolesTable();
  assert.deepEqual(Object.keys(table).sort(), Object.keys(ROLES).sort());
  for (const [role, { commands, actions }] of Object.entries(ROLES)) {
    assert.deepEqual(table[role].commands.sort(), [...commands].sort(), `${role} commands`);
    assert.deepEqual(table[role].actions.sort(), [...actions].sort(), `${role} actions`);
  }
  const all = (key) => [...new Set(Object.values(ROLES).flatMap((r) => r[key]))].sort();
  assert.deepEqual(all('commands'), [...COMMANDS].sort());
  assert.deepEqual(all('actions'), [...ACTIONS].sort());
});

test('fail() only accepts contract codes', () => {
  assert.throws(() => fail('MADE_UP', 'm', 'f'));
  assert.deepEqual(fail('NO_REMOTE', 'm', 'f'), { ok: false, code: 'NO_REMOTE', message: 'm', fix: 'f' });
});

test('at least one provider exists', () => {
  assert.ok(providers.length > 0);
});

for (const { file, mod } of providers) {
  const base = path.basename(file, '.js');

  const roles = mod.roles || [];
  const ofRoles = (key) => [...new Set(roles.flatMap((r) => ROLES[r][key]))].sort();

  test(`${base}: exports a name, its roles, a guidance file, and every command of its roles`, () => {
    assert.equal(mod.name, base);
    assert.ok(roles.length > 0 && roles.every((r) => r in ROLES), `${base} exports known roles`);
    assert.ok(fs.existsSync(path.join(DIR, `${base}.md`)), `${base}.md exists`);
    assert.deepEqual(Object.keys(mod.commands).sort(), ofRoles('commands'), 'implements exactly the commands of its roles');
  });

  test(`${base}: maps every action of its roles, and a tracker maps every kind`, () => {
    assert.deepEqual(Object.keys(mod.actions || {}).sort(), ofRoles('actions'));
    if (roles.includes('tracker')) assert.deepEqual(Object.keys(mod.kinds || {}).sort(), [...KINDS].sort());
  });

  test(`${base}: wrong usage exits 2 with no JSON`, () => {
    const r = spawnSync(process.execPath, [file, 'not-a-command'], { encoding: 'utf8' });
    assert.equal(r.status, 2);
    assert.equal(r.stdout, '');
  });

  // With nothing on PATH, every command must fail cleanly with a contract
  // result: no stack trace, no network, no hanging prompt.
  test(`${base}: every command returns a contract result with no tools installed`, () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'cairn-contract-'));
    const emptyPath = fs.mkdtempSync(path.join(os.tmpdir(), 'cairn-path-'));
    const draft = path.join(cwd, 'draft.md');
    fs.writeFileSync(draft, '# A title\n\nA body.\n');
    // An item id in the adapter's own form.
    const [one, two, three] = base === 'jira' ? ['KAN-1', 'KAN-2', 'KAN-3'] : ['1', '2', '3'];
    const sampleArgs = { comment: ['--on', one, '--file', draft], 'find-item': ['--query', one], 'get-item': ['--id', one], 'list-items': ['--kind', 'epic'], 'order-children': ['--parent', one, '--ids', `${two},${three}`], 'save-item': ['--kind', 'epic', '--file', draft], 'start-change': ['--for', '1'], 'save-change': ['--for', '1', '--file', draft], 'get-change': ['--id', '1'], 'find-changes': ['--for', 'KAN-1'], 'close-items': ['--ids', one], 'record-release': ['--tag', 'v9.9.9', '--check'], 'link-change': ['--id', 'KAN-1', '--url', 'https://github.com/o/r/pull/1', '--kind', 'pr', '--title', 'PR'], 'get-image': ['--url', 'https://private-user-images.githubusercontent.com/1/a.png', '--out', emptyPath], reply: ['--on', 'PRRT_1', '--file', draft], 'merge-change': ['--id', '1', '--approved'], 'publish-release': ['--tag', 'v1.0.0', '--target', 'a'.repeat(40), '--file', draft, '--approved'] };
    for (const name of Object.keys(mod.commands)) {
      const r = spawnSync(process.execPath, [file, name, ...(sampleArgs[name] || [])], {
        cwd,
        encoding: 'utf8',
        env: { PATH: emptyPath, HOME: cwd },
        timeout: 10000,
      });
      assert.equal(r.status, 1, `${name} exits 1: ${r.stderr}`);
      const result = JSON.parse(r.stdout);
      assert.equal(result.ok, false, name);
      assert.ok(CODES.includes(result.code), `${name} returns a contract code, got ${result.code}`);
      assert.equal(typeof result.message, 'string');
      assert.equal(typeof result.fix, 'string');
    }
  });
}
