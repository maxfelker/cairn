'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { assertInstallState, isolatedProfile } = require('./copilot-lifecycle.js');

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
