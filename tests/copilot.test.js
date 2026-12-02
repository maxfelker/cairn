'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { assertInstallState, assertRunnableSkill, isolatedProfile } = require('./copilot-lifecycle.js');

const ROOT = path.join(__dirname, '..');

function readJson(file) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, file), 'utf8'));
}

test('the Copilot marketplace uses the existing shared plugin', () => {
  const marketplace = readJson('.claude-plugin/marketplace.json');
  const plugin = marketplace.plugins.find((entry) => entry.name === 'cairn');

  assert.equal(marketplace.name, 'cairn');
  assert.ok(plugin, 'the cairn marketplace includes the cairn plugin');
  assert.equal(plugin.source, './');
  assert.ok(fs.existsSync(path.join(ROOT, 'skills', 'cairn', 'SKILL.md')));
  assert.equal(
    fs.existsSync(path.join(ROOT, '.github', 'plugin')),
    false,
    'Copilot can consume the existing Claude-compatible package',
  );
});

test('the shared marketplace plugin has a valid version', () => {
  const plugin = readJson('.claude-plugin/plugin.json');

  assert.match(plugin.name, /^[a-z0-9-]+$/);
  assert.match(plugin.version, /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/);
});

test('Copilot install checks allow unrelated built-in entries', () => {
  assert.doesNotThrow(() => assertInstallState('test install', {
    marketplaces: [
      { name: 'awesome-copilot', isDefault: true },
      { name: 'cairn', isDefault: false },
    ],
    plugins: [
      { name: 'browser-use', marketplace: '', source: 'builtin', enabled: false },
      { name: 'cairn', marketplace: 'cairn', source: 'installed', enabled: true },
    ],
    skills: [
      { name: 'built-in', source: 'builtin', enabled: true, path: '/opt/copilot/builtin' },
      { name: 'cairn', source: 'plugin', enabled: true, path: '/tmp/home/skills/cairn' },
    ],
    expectedSource: 'installed',
  }));
});

test('Copilot install checks report missing shared skill discovery', () => {
  assert.throws(() => assertInstallState('test install', {
    marketplaces: [{ name: 'cairn', isDefault: false }],
    plugins: [{ name: 'cairn', marketplace: 'cairn', source: 'live', enabled: true }],
    skills: [{ name: 'other', source: 'plugin', enabled: true, path: '/tmp/other' }],
    expectedSource: 'live',
  }), /skill discovery: the shared Cairn skill is not discoverable/);
});

test('Copilot install profiles isolate home and cache', () => {
  const profile = isolatedProfile('unit');
  try {
    assert.notEqual(profile.env.COPILOT_HOME, profile.env.COPILOT_CACHE_HOME);
    assert.ok(fs.existsSync(profile.env.COPILOT_HOME));
    assert.ok(fs.existsSync(profile.env.COPILOT_CACHE_HOME));
  } finally {
    fs.rmSync(profile.root, { recursive: true, force: true });
  }
});

test('Copilot can execute the shared skill from a root containing spaces', () => {
  const profile = isolatedProfile('path with spaces');
  const skillRoot = path.join(profile.root, 'installed plugins', 'skills', 'cairn');
  fs.mkdirSync(path.dirname(skillRoot), { recursive: true });
  fs.cpSync(path.join(ROOT, 'skills', 'cairn'), skillRoot, { recursive: true });
  try {
    assert.doesNotThrow(() => assertRunnableSkill(
      'spaced path',
      { path: skillRoot },
      profile.env,
    ));
  } finally {
    fs.rmSync(profile.root, { recursive: true, force: true });
  }
});

test('shared instructions resolve an absolute host-provided skill root', () => {
  const skill = fs.readFileSync(path.join(ROOT, 'skills', 'cairn', 'SKILL.md'), 'utf8');
  const body = skill.split('---').slice(2).join('---');

  assert.match(body, /Claude Code sets `CLAUDE_SKILL_DIR` to that directory/);
  assert.match(body, /Copilot CLI exposes it as the `path` of the discovered `cairn` plugin skill/);
  assert.match(body, /node "<skill-root>\/providers\/<provider>\.js"/);
  assert.doesNotMatch(body, /\$\{CLAUDE_SKILL_DIR\}/);
  assert.match(body, /host's native question or permission facility/);
  assert.match(body, /denied host permission remains a denial/);
});

test('GitHub guidance keeps interaction and authentication host-neutral', () => {
  const guidance = fs.readFileSync(
    path.join(ROOT, 'skills', 'cairn', 'providers', 'github.md'),
    'utf8',
  );
  const adapter = fs.readFileSync(
    path.join(ROOT, 'skills', 'cairn', 'providers', 'github.js'),
    'utf8',
  );

  assert.match(guidance, /node "<skill-root>\/providers\/github\.js"/);
  assert.match(guidance, /In Copilot\s+CLI, present the same command/);
  assert.match(adapter, /Run gh auth login in your host shell/);
});
