#!/usr/bin/env node

'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const EXPECTED_VERSION = '1.0.117-0';
const COPILOT = process.env.COPILOT_BIN || 'copilot';

function runResult(args, env) {
  const result = spawnSync(COPILOT, ['--no-auto-update', ...args], {
    cwd: ROOT,
    env,
    encoding: 'utf8',
    timeout: 120_000,
  });

  if (result.error) {
    throw new Error(`could not run Copilot: ${result.error.message}`);
  }
  return result;
}

function run(stage, args, env) {
  const result = runResult(args, env);
  if (result.status !== 0) {
    const detail = `${result.stderr || result.stdout || 'no output'}`.trim();
    throw new Error(`${stage} failed with exit ${result.status}: ${detail}`);
  }
  return result.stdout.trim();
}

function json(stage, args, env) {
  const output = run(stage, args, env);
  try {
    return JSON.parse(output);
  } catch (error) {
    throw new Error(`${stage} returned invalid JSON: ${error.message}\n${output}`);
  }
}

function requireValue(condition, stage, message) {
  if (!condition) throw new Error(`${stage}: ${message}`);
}

function runNode(stage, args, env, input) {
  const result = spawnSync(process.execPath, args, {
    cwd: ROOT,
    env,
    input,
    encoding: 'utf8',
    timeout: 30_000,
  });

  if (result.error) {
    throw new Error(`${stage} could not run Node: ${result.error.message}`);
  }
  if (result.status !== 0) {
    const detail = `${result.stderr || result.stdout || 'no output'}`.trim();
    throw new Error(`${stage} failed with exit ${result.status}: ${detail}`);
  }
  return result.stdout.trim();
}

function isolatedProfile(label) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `cairn-copilot-${label}-`));
  const home = path.join(root, 'home');
  const cache = path.join(root, 'cache');
  fs.mkdirSync(home);
  fs.mkdirSync(cache);
  requireValue(home !== cache, `${label} isolation`, 'COPILOT_HOME and COPILOT_CACHE_HOME must differ');
  return {
    root,
    env: {
      ...process.env,
      COPILOT_HOME: home,
      COPILOT_CACHE_HOME: cache,
    },
  };
}

function assertInstallState(label, { marketplaces, plugins, skills, expectedSource }) {
  requireValue(
    marketplaces.some((marketplace) => marketplace.name === 'cairn' && !marketplace.isDefault),
    `${label} marketplace registration`,
    'the cairn marketplace is not registered',
  );

  const plugin = plugins.find((entry) => entry.name === 'cairn' && entry.marketplace === 'cairn');
  requireValue(Boolean(plugin), `${label} plugin loading`, 'the Cairn plugin is not installed from its marketplace');
  requireValue(plugin.enabled === true, `${label} plugin loading`, 'the Cairn plugin is not enabled');
  requireValue(
    plugin.source === expectedSource,
    `${label} plugin loading`,
    `expected source ${expectedSource}, received ${plugin.source}`,
  );

  const skill = skills.find((entry) => entry.name === 'cairn' && entry.source === 'plugin');
  requireValue(Boolean(skill), `${label} skill discovery`, 'the shared Cairn skill is not discoverable');
  requireValue(skill.enabled === true, `${label} skill discovery`, 'the shared Cairn skill is disabled');
  requireValue(
    skill.path.replaceAll('\\', '/').endsWith('/skills/cairn'),
    `${label} skill discovery`,
    `the discovered skill path is unexpected: ${skill.path}`,
  );
  return skill;
}

function assertRunnableSkill(label, skill, env) {
  const output = runNode(
    `${label} shared script`,
    [path.join(skill.path, 'structure.js'), 'comment', '-'],
    env,
    '**Decision:** Use the shared installed skill for both hosts.\n\n'
      + 'The installed path keeps one workflow implementation and exercises the host boundary.\n',
  );
  const result = JSON.parse(output);
  requireValue(result.ok === true, `${label} shared script`, 'the installed shared script rejected a valid draft');
  requireValue(
    result.comment === 'decision',
    `${label} shared script`,
    `expected a decision comment, received ${JSON.stringify(result)}`,
  );
}

function assertUnrelatedState(label, before, after) {
  for (const marketplace of before.marketplaces.filter((entry) => entry.name !== 'cairn')) {
    requireValue(
      after.marketplaces.some((entry) => entry.name === marketplace.name),
      `${label} unrelated marketplace`,
      `marketplace ${marketplace.name} disappeared`,
    );
  }
  for (const plugin of before.plugins.filter((entry) => entry.name !== 'cairn')) {
    requireValue(
      after.plugins.some((entry) => entry.name === plugin.name && entry.marketplace === plugin.marketplace),
      `${label} unrelated plugin`,
      `plugin ${plugin.name} disappeared`,
    );
  }
}

function assertCairnUnavailable(label, { plugins, skills, expectedSource }) {
  requireValue(
    !plugins.some((entry) => entry.name === 'cairn' && entry.enabled),
    `${label} uninstall`,
    'Cairn is still enabled in plugin discovery',
  );
  requireValue(
    !skills.some((entry) => entry.name === 'cairn' && entry.source === 'plugin' && entry.enabled),
    `${label} fresh skill discovery`,
    'Cairn is still discoverable after uninstall',
  );
  if (expectedSource === 'live') {
    const remaining = plugins.find((entry) => entry.name === 'cairn' && entry.marketplace === 'cairn');
    requireValue(Boolean(remaining), `${label} live uninstall`, 'the disabled live plugin entry disappeared unexpectedly');
    requireValue(
      remaining.source === 'live' && remaining.enabled === false,
      `${label} live uninstall`,
      'the live plugin was not left as a disabled entry',
    );
  }
}

function verifyLifecycle(label, source, expectedSource, { initiallyEnabled = true } = {}) {
  const profile = isolatedProfile(label);
  try {
    run(`${label} marketplace add`, ['plugin', 'marketplace', 'add', source], profile.env);
    const marketplaces = json(
      `${label} marketplace list`,
      ['plugin', 'marketplace', 'list', '--json'],
      profile.env,
    );

    run(`${label} plugin install`, ['plugin', 'install', 'cairn@cairn'], profile.env);
    const plugins = json(`${label} plugin list`, ['plugin', 'list', '--json'], profile.env);
    const skills = json(`${label} skill list`, ['skill', 'list', '--json'], profile.env);
    const skill = assertInstallState(label, { marketplaces, plugins, skills, expectedSource });
    assertRunnableSkill(label, skill, profile.env);
    if (!initiallyEnabled) {
      run(`${label} plugin disable`, ['plugin', 'disable', 'cairn@cairn'], profile.env);
      const disabled = json(`${label} disabled skill list`, ['skill', 'list', '--json'], profile.env);
      requireValue(
        !disabled.some((entry) => entry.name === 'cairn' && entry.enabled),
        `${label} plugin disable`,
        'the disabled plugin still exposes the Cairn skill',
      );
    } else {
      const blockedRemoval = runResult(
        ['plugin', 'marketplace', 'remove', 'cairn'],
        profile.env,
      );
      requireValue(
        blockedRemoval.status !== 0,
        `${label} marketplace removal order`,
        'removing an enabled plugin marketplace unexpectedly succeeded without --force',
      );
      const retained = json(
        `${label} marketplace retention`,
        ['plugin', 'marketplace', 'list', '--json'],
        profile.env,
      );
      requireValue(
        retained.some((entry) => entry.name === 'cairn'),
        `${label} marketplace retention`,
        'the rejected removal changed the Cairn marketplace',
      );
    }

    run(`${label} plugin uninstall`, ['plugin', 'uninstall', 'cairn@cairn'], profile.env);
    const pluginsAfterUninstall = json(
      `${label} plugins after uninstall`,
      ['plugin', 'list', '--json'],
      profile.env,
    );
    const skillsAfterUninstall = json(
      `${label} skills after uninstall`,
      ['skill', 'list', '--json'],
      profile.env,
    );
    assertCairnUnavailable(label, {
      plugins: pluginsAfterUninstall,
      skills: skillsAfterUninstall,
      expectedSource,
    });
    assertUnrelatedState(label, {
      marketplaces,
      plugins,
    }, {
      marketplaces: json(`${label} marketplaces after uninstall`, ['plugin', 'marketplace', 'list', '--json'], profile.env),
      plugins: pluginsAfterUninstall,
    });

    if (expectedSource === 'live') {
      requireValue(
        fs.existsSync(path.join(ROOT, 'skills', 'cairn', 'SKILL.md')),
        `${label} live checkout`,
        'uninstall removed files from the live checkout',
      );
    }

    run(`${label} marketplace force remove`, [
      'plugin',
      'marketplace',
      'remove',
      'cairn',
      '--force',
    ], profile.env);
    const marketplacesAfterRemoval = json(
      `${label} marketplaces after removal`,
      ['plugin', 'marketplace', 'list', '--json'],
      profile.env,
    );
    requireValue(
      !marketplacesAfterRemoval.some((entry) => entry.name === 'cairn'),
      `${label} marketplace removal`,
      'the Cairn marketplace is still registered',
    );
    assertUnrelatedState(label, {
      marketplaces,
      plugins,
    }, {
      marketplaces: marketplacesAfterRemoval,
      plugins: json(`${label} plugins after marketplace removal`, ['plugin', 'list', '--json'], profile.env),
    });

    const repeated = runResult(['plugin', 'uninstall', 'cairn@cairn'], profile.env);
    requireValue(
      repeated.status !== 0,
      `${label} repeated uninstall`,
      'a repeated uninstall unexpectedly succeeded',
    );
    requireValue(
      /not installed/i.test(`${repeated.stderr}\n${repeated.stdout}`),
      `${label} repeated uninstall`,
      'the repeated uninstall did not report a not-installed result',
    );
    console.log(`✓ ${label}: installed, discovered, executed, uninstalled, and cleaned up`);
  } finally {
    fs.rmSync(profile.root, { recursive: true, force: true });
  }
}

function main() {
  const version = run('version check', ['--version'], process.env);
  requireValue(
    version.includes(`GitHub Copilot CLI ${EXPECTED_VERSION}.`),
    'version check',
    `expected Copilot CLI ${EXPECTED_VERSION}, received: ${version}`,
  );

  verifyLifecycle('GitHub marketplace', 'maxfelker/cairn', 'installed');
  verifyLifecycle('local marketplace', ROOT, 'live');
  verifyLifecycle('disabled local marketplace', ROOT, 'live', { initiallyEnabled: false });
}

if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error(`✗ ${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = {
  EXPECTED_VERSION,
  assertInstallState,
  assertRunnableSkill,
  assertCairnUnavailable,
  assertUnrelatedState,
  isolatedProfile,
  json,
};
