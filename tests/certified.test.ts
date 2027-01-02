import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import * as path from 'node:path';
import { describe, it } from 'node:test';

import { PLATFORM_NAME, PLUGIN_NAME } from '../src/settings';

// The checks of "Certified by Homebridge" that can be read from our own
// files, by their names in
// https://github.com/homebridge/plugins/blob/latest/CHECKS.md. A change that
// breaks one fails here, before a release can cost the green shield. The
// checks that need a running Homebridge are in tests/boot.

const root = path.resolve(__dirname, '..');
const read = (file: string) => readFileSync(path.join(root, file), 'utf8');
const pkg = JSON.parse(read('package.json'));
const schema = JSON.parse(read('config.schema.json'));
const keywords: string[] = pkg.keywords;

describe("Homebridge's certification checks", () => {
  it('keyword, extra-keywords, transport-keywords', () => {
    assert.ok(keywords.includes('homebridge-plugin'));
    assert.ok(keywords.includes('supports-hap') || keywords.includes('supports-matter'));
    for (const brand of ['hayward', 'omnilogic', 'pool']) assert.ok(keywords.includes(brand), brand);
    assert.equal(new Set(keywords).size, keywords.length, 'a keyword is there twice');
  });

  it('no-install-scripts', () => {
    for (const script of ['preinstall', 'install', 'postinstall']) {
      assert.equal(pkg.scripts[script], undefined, script);
    }
  });

  it('no-bundled-homebridge, npm-dependencies', () => {
    const used = { ...pkg.dependencies, ...pkg.optionalDependencies, ...pkg.peerDependencies };
    assert.equal(used.homebridge, undefined);
    assert.equal(used['hap-nodejs'], undefined);
    assert.ok(pkg.devDependencies.homebridge);
    assert.equal(pkg.bundledDependencies ?? pkg.bundleDependencies, undefined);
    for (const [name, range] of Object.entries(used)) {
      assert.match(String(range), /^[\^~]?\d+\.\d+\.\d+$/, `${name} must come from npm, with a plain version`);
    }
  });

  it('node-versions: 22, 24 and 26', () => {
    const ranges: string[] = pkg.engines.node.split('||').map((r: string) => r.trim());
    for (const major of [22, 24, 26]) {
      assert.ok(ranges.some((r) => new RegExp(`^\\^${major}(\\.\\d+){0,2}$`).test(r)), `Node ${major} in ${pkg.engines.node}`);
    }
  });

  it('homebridge-version: 1.8 and later, and 2', () => {
    const ranges: string[] = pkg.engines.homebridge.split('||').map((r: string) => r.trim());
    assert.ok(ranges.includes('^1.8.0'), pkg.engines.homebridge);
    assert.ok(ranges.some((r) => /^\^2\.0\.0(-beta\.\d+)?$/.test(r)), pkg.engines.homebridge);
  });

  it('schema-exists, schema-required-list, plugin-alias, alias-matches-code, name-setting', () => {
    assert.equal(schema.pluginAlias, PLATFORM_NAME);
    assert.equal(schema.pluginType, 'platform');
    assert.equal(pkg.name, PLUGIN_NAME);
    assert.ok(schema.schema.properties.name, 'a name setting');
    const visit = (node: unknown, where: string): void => {
      if (!node || typeof node !== 'object') return;
      for (const [key, value] of Object.entries(node)) {
        // A setting may itself be called "required"; the rule is about the keyword.
        if (key === 'required' && !where.endsWith('.properties')) {
          assert.ok(Array.isArray(value), `"required" must be a list at ${where}`);
        }
        visit(value, `${where}.${key}`);
      }
    };
    visit(schema.schema, 'schema');
  });

  it('licence, homepage, bugs-url, github-name', () => {
    assert.ok(pkg.license);
    assert.ok(existsSync(path.join(root, 'LICENSE')));
    assert.match(pkg.homepage, /^https:\/\//);
    assert.match(pkg.bugs.url, /^https:\/\//);
    assert.match(pkg.repository.url, /github\.com\/homebridge-plugins\/homebridge-omnilogic-pool(\.git)?$/);
    assert.equal(pkg.repository.directory, undefined);
  });

  it('free-to-use', () => {
    const words = /licen[cs]e key|\btrial\b|premium|subscription|\bpaid\b|purchase/i;
    for (const file of ['README.md', 'config.schema.json']) {
      assert.doesNotMatch(read(file), words, file);
    }
  });

  it('the lock file has the same version, so a release is built from what was tested', () => {
    const lock = JSON.parse(read('package-lock.json'));
    assert.equal(lock.version, pkg.version);
    assert.equal(lock.packages[''].version, pkg.version);
    assert.deepEqual(lock.packages[''].engines, pkg.engines);
  });
});
