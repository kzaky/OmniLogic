import assert from 'node:assert/strict';
import { ChildProcess, execFile, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { promisify } from 'node:util';
import ts from 'typescript';

// Installs the packed plugin next to real Homebridge and starts it. Set
// BOOT_HOMEBRIDGE to test one version, such as BOOT_HOMEBRIDGE=2.

const run = promisify(execFile);
const root = path.resolve(__dirname, '../..');
const work = mkdtempSync(path.join(tmpdir(), 'omnilogic-boot-'));
const versions = (process.env.BOOT_HOMEBRIDGE ?? '1,2').split(',');
const running = new Set<ChildProcess>();
let tarball: string;
let preload: string;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const account = { platform: 'OmniLogicPool', name: 'Pool', username: 'me@example.com', password: 'hunter2-secret' };

before(async () => {
  await run('npm', ['run', 'build'], { cwd: root });
  const { stdout } = await run('npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', work], { cwd: root });
  const [{ filename, files }] = JSON.parse(stdout);
  tarball = path.join(work, filename);
  const extra = files
    .map((f: { path: string }) => f.path)
    .filter((f: string) => !/^(dist\/|homebridge-ui\/|pool-page\/|(package|config\.schema)\.json$|(README|CHANGELOG)\.md$|(LICENSE|NOTICE)$)/.test(f));
  assert.deepEqual(extra, [], 'the package has files that users do not need');

  for (const file of ['fake-cloud.ts', 'fake-controller.ts', 'boot/preload.ts']) {
    const js = ts.transpileModule(readFileSync(path.join(root, 'tests', file), 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    });
    const out = path.join(work, 'tests', file.replace('.ts', '.js'));
    mkdirSync(path.dirname(out), { recursive: true });
    writeFileSync(out, js.outputText);
  }
  preload = path.join(work, 'tests/boot/preload.js');
});

after(() => {
  for (const child of running) child.kill('SIGKILL');
  rmSync(work, { recursive: true, force: true });
});

async function freePort(): Promise<number> {
  const server = createServer().listen(0);
  await new Promise((r) => server.once('listening', r));
  const { port } = server.address() as { port: number };
  await new Promise((r) => server.close(r));
  return port;
}

for (const version of versions) {
  describe(`Homebridge ${version}`, { concurrency: true }, () => {
    const home = path.join(work, `homebridge-${version}`);
    const modules = path.join(home, 'node_modules');

    before(async () => {
      mkdirSync(home);
      writeFileSync(path.join(home, 'package.json'), '{"private":true}');
      await run('npm', ['install', '--no-audit', '--no-fund', `homebridge@${version}`, tarball], { cwd: home });
    });

    let bridges = 0;
    function newBridge(platforms: unknown[]) {
      const storage = path.join(home, `storage-${++bridges}`);
      mkdirSync(storage);
      return { storage, platforms, id: `0E:00:00:00:0${version[0]}:${bridges + 10}`, port: 0 };
    }

    async function start(bridge: ReturnType<typeof newBridge>, env: Record<string, string> = {}) {
      bridge.port ||= await freePort();
      const { storage, platforms, id, port } = bridge;
      writeFileSync(
        path.join(storage, 'config.json'),
        JSON.stringify({ bridge: { name: `Boot ${id}`, username: id, port, pin: '031-45-154' }, accessories: [], platforms }),
      );
      const { bin } = JSON.parse(readFileSync(path.join(modules, 'homebridge/package.json'), 'utf8'));
      const child = spawn(
        process.execPath,
        ['--require', preload, path.join(modules, 'homebridge', typeof bin === 'string' ? bin : bin.homebridge),
          '-U', storage, '-P', modules, '--strict-plugin-resolution', '-T', '-Q'],
        { env: { PATH: process.env.PATH, HOME: storage, BOOT_PLUGIN: path.join(modules, '@homebridge-plugins/homebridge-omnilogic-pool/package.json'), ...env } },
      );
      running.add(child);
      let output = '';
      child.stdout.on('data', (d) => (output += d));
      child.stderr.on('data', (d) => (output += d));
      const exited = new Promise<void>((resolve) => child.once('close', () => {
        running.delete(child);
        resolve();
      }));

      const waitFor = async (text: string | RegExp) => {
        const found = () => (typeof text === 'string' ? output.includes(text) : text.test(output));
        for (let i = 0; i < 300 && !found() && child.exitCode === null; i++) await sleep(100);
        assert.ok(found(), `did not see ${text} in:\n${output}`);
      };
      const stop = async () => {
        assert.equal(child.exitCode, null, `Homebridge stopped by itself:\n${output}`);
        const asked = Date.now();
        child.kill('SIGTERM');
        await exited;
        // Homebridge 1 always takes 5 seconds. Version 2 stops at once unless
        // something, such as a forgotten timer, holds it up.
        const limit = version.startsWith('1') ? 12_000 : 4_000;
        assert.ok(Date.now() - asked < limit, 'slow to stop, so something is still running');
        const [before, late] = output.split(/Got SIGTERM.*\n/);
        assert.notEqual(late, undefined, output);
        assert.doesNotMatch(output, /\[boot-test\] (UNHANDLED|OUTSIDE|WRONG)|^\s+at .+:\d+/m);
        assert.doesNotMatch(output, /hunter2-secret|me@example|ERROR (LOADING|INITIALIZING)|Error loading/);
        assert.doesNotMatch(late, /\[boot-test\]|OmniLogic|\[Pool\]/, 'busy after shutdown');
        return before;
      };
      await waitFor(/Homebridge v\S+ .*is running on port/);
      return { waitFor, stop };
    }

    test('without an entry in the settings', async () => {
      const hb = await start(newBridge([]));
      const log = await hb.stop();
      assert.match(log, /Loaded plugin: @homebridge-plugins\/homebridge-omnilogic-pool/);
      assert.doesNotMatch(log, /\[boot-test\] request/);
    });

    test('without an email and password', async () => {
      const hb = await start(newBridge([{ platform: 'OmniLogicPool' }]));
      await hb.waitFor('enter your OmniLogic email and password');
      await sleep(1000);
      assert.doesNotMatch(await hb.stop(), /\[boot-test\] request/);
    });

    test('with wrong settings', async () => {
      const wrong = {
        ...account, username: 5, password: 12345678, pollIntervalSeconds: 'often', maxPoolTemperature: 'hot', temperatureUnits: 7,
        hideEquipmentIds: 5, notFireEquipmentIds: 'none', lightShows: 'all', pumpSliderEquipmentIds: 2,
        controllerAddress: 5, themes: 'all',
      };
      const hb = await start(newBridge([wrong]));
      await hb.waitFor('tiles in Apple Home');
      await hb.stop();
    });

    test('without a network, stopped while it waits to retry', async () => {
      const hb = await start(newBridge([account]), { BOOT_NETWORK: 'offline' });
      await hb.waitFor('Trying again in 5 seconds');
      // The retry would now fall before Homebridge exits.
      await sleep(1000);
      assert.match(await hb.stop(), /\[boot-test\] request services-gamma/);
    });

    test('with a controller, stopped between two checks, then started offline', async () => {
      const bridge = newBridge([{ ...account, pollIntervalSeconds: 15, debug: true }]);
      const hb = await start(bridge);
      await hb.waitFor('tiles in Apple Home');
      // The next check would now fall before Homebridge exits.
      await sleep(12_000);
      const log = await hb.stop();
      assert.match(log, /\[boot-test\] request GetTelemetryData/);
      assert.doesNotMatch(log, /\[boot-test\] udp|controller address|home network/);

      const again = await start(bridge, { BOOT_NETWORK: 'offline' });
      await again.waitFor('could not load your pool');
      await again.stop();
    });

    test('with the pool page open on a phone', async () => {
      const port = await freePort();
      const poolPagePasscode = 'blue heron 42';
      const hb = await start(newBridge([{ ...account, showPoolPage: true, poolPagePasscode, poolPagePort: port }]));
      await hb.waitFor('the pool page is ready');
      await hb.waitFor('tiles in Apple Home');
      const url = `http://127.0.0.1:${port}`;
      for (const file of ['/', '/page.js', '/words.js', '/water.js', '/page.css', '/inter.woff2', '/icon.png']) assert.equal((await fetch(url + file)).status, 200, file);
      assert.equal((await fetch(`${url}/state`)).status, 401);
      const paired = await fetch(`${url}/pair`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: url },
        body: JSON.stringify({ passcode: poolPagePasscode }),
      });
      const Cookie = paired.headers.getSetCookie()[0].split(';')[0];
      const state = await (await fetch(`${url}/state`, { headers: { Cookie } })).json() as any;
      assert.equal(state.status, 'live');
      assert.ok(state.items.length > 3);
      // Its connection is still open, which must not hold Homebridge up.
      assert.ok(!(await hb.stop()).includes(poolPagePasscode));
    });

    test('with a controller address, then started offline', async () => {
      const bridge = newBridge([{ ...account, controllerAddress: '127.0.0.1', themes: [{ id: 40, name: 'Party' }], pollIntervalSeconds: 15 }]);
      const hb = await start(bridge, { BOOT_CONTROLLER: '1' });
      await hb.waitFor('also answers on your home network');
      await hb.waitFor('found the theme "Party"');
      await hb.stop();

      const again = await start(bridge, { BOOT_CONTROLLER: '1', BOOT_NETWORK: 'offline' });
      await again.waitFor('controls your pool over your home network');
      await again.waitFor('tiles in Apple Home');
      await sleep(1000);
      const log = await again.stop();
      assert.doesNotMatch(log, /no longer lists|does not list/);
    });

    test('with a controller address where nothing answers', async () => {
      const hb = await start(newBridge([{ ...account, controllerAddress: '127.0.0.1' }]));
      await hb.waitFor('tiles in Apple Home');
      await sleep(1000);
      assert.match(await hb.stop(), /\[boot-test\] udp to this computer/);
    });

    for (const [code, controllerAddress] of [['EACCES', '192.168.77.255'], ['ENETUNREACH', '192.168.77.5']]) {
      test(`with a controller address that fails with ${code}`, async () => {
        const hb = await start(newBridge([{ ...account, controllerAddress }]), { BOOT_UDP_ERROR: code });
        await hb.waitFor('tiles in Apple Home');
        await hb.waitFor(`udp refused with ${code}`);
        await sleep(1000);
        await hb.stop();
      });
    }

    for (const step of ['sign-in', 'GetSiteList', 'GetMspConfigFile', 'GetTelemetryData']) {
      test(`stopped while waiting for the answer to ${step}`, async () => {
        const hb = await start(newBridge([account]), { BOOT_DELAY: '800' });
        await hb.waitFor(`[boot-test] request ${step}`);
        await hb.stop();
      });
    }

    test('an outside connection fails this test', async () => {
      for (const host of ['192.0.2.1', 'example.com']) {
        const hb = await start(newBridge([]), { BOOT_PROBE: host });
        await assert.rejects(hb.stop(), new RegExp(`OUTSIDE ${host}`));
      }
    });
  });
}
