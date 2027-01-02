import { afterEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { existsSync, readFileSync, statSync } from 'node:fs';
import * as path from 'node:path';
import vm from 'node:vm';

import { Passcode, clock, guesserOf } from '../src/page/passcode';
import { isHomeAddress, isHomeHost } from '../src/page/server';
import { clearLogs, cloud, launch, logged, logs, names, platform, poll, storage, use, write, idle, hb } from './harness';
import { PageView } from '../src/page/view';
import { buildTopology, parseXml, statusById } from '../src/xml-utils';

// The whole plugin with a fake cloud, asked over real HTTP on this computer.

const PASSCODE = 'blue heron 42';
let port = 0;
const freePort = () =>
  new Promise<number>((resolve) => {
    const probe = net.createServer().listen(0, () => {
      const { port: free } = probe.address() as net.AddressInfo;
      probe.close(() => resolve(free));
    });
  });
const open = async (config: { poolPagePort?: number; [key: string]: unknown } = {}) => {
  port = config.poolPagePort ?? await freePort();
  clearLogs();
  use({ showPoolPage: true, poolPagePasscode: PASSCODE, poolPagePort: port, ...config });
  await launch();
  // Making the key takes real time, and the plugin's clock stands still.
  const start = performance.now();
  while (!logged('the pool page is').length && performance.now() - start < 10_000) {
    // It tries a busy port again after a while.
    if (config.poolPagePort) mock.timers.tick(100);
    await new Promise((r) => setImmediate(r));
  }
};

interface Answer { status: number; headers: http.IncomingHttpHeaders; text: string; json: any }
const ask = (url: string, { method = 'GET', headers = {}, body }: { method?: string; headers?: object; body?: string } = {}) =>
  new Promise<Answer>((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: url, method, agent: false, headers: { ...headers } }, (res) => {
      let text = '';
      res.on('data', (d) => (text += d));
      res.on('end', () => {
        let json;
        try {
          json = JSON.parse(text);
        } catch {
          // A page or a script.
        }
        resolve({ status: res.statusCode!, headers: res.headers, text, json });
      });
    });
    req.on('error', reject);
    req.end(body);
  });
const pair = (passcode: unknown = PASSCODE, headers = {}) =>
  ask('/pair', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: `http://127.0.0.1:${port}`, ...headers },
    body: JSON.stringify({ passcode }),
  });
/** The page's own clock, which nobody can set back. */
let later = 0;
clock.now = () => performance.now() + later;
const cookieOf = (a: Answer) => a.headers['set-cookie']![0].split(';')[0];
const state = async (cookie?: string) => ask('/state', { headers: { Cookie: cookie ?? cookieOf(await pair()) } });
const item = (a: Answer, name: string) => a.json.items.find((i: any) => i.name === name);

afterEach(() => hb.signalShutdown());

describe('the pool page only opens when asked for', () => {
  it('is off without the setting, and loads none of its code', async () => {
    const loaded = () => Object.keys(require.cache).filter((f) => f.includes('/src/page/'));
    const before = loaded().length;
    use({});
    await launch();
    assert.equal(platform.page, null);
    assert.equal(loaded().length, before);
    assert.equal(logged('pool page').length, 0);
  });

  for (const [what, config, why] of [
    ['no passcode', { poolPagePasscode: undefined }, 'at least 8 characters'],
    ['a short one', { poolPagePasscode: '1234567' }, 'at least 8 characters'],
    ['the Hayward password', { poolPagePasscode: 'long password', password: 'long password' }, 'must not be your OmniLogic password'],
    ['a port that needs root', { poolPagePort: 80 }, 'from 1024 to 65535'],
  ] as const) {
    it(`stays off with ${what}, and the tiles still work`, async () => {
      await open(config);
      assert.equal(platform.page, null);
      assert.equal(logged(why).length, 1);
      assert.ok(platform.accessories.length > 3);
    });
  }

  it('says so when the port is taken, and the tiles still work', async () => {
    const other = net.createServer().listen(0);
    await new Promise((r) => other.once('listening', r));
    const taken = (other.address() as net.AddressInfo).port;
    await open({ poolPagePort: taken });
    assert.equal(logged(`already uses port ${taken}`).length, 1);
    assert.ok(platform.accessories.length > 3);
    other.close();
  });

  it('closes with Homebridge', async () => {
    await open();
    hb.signalShutdown();
    await assert.rejects(ask('/'));
  });
});

describe('who may see the pool page', () => {
  it('shows nothing about the pool without the passcode', async () => {
    await open();
    const page = await ask('/');
    assert.equal(page.status, 200);
    assert.match(String(page.headers['content-security-policy']), /default-src 'none'.*frame-ancestors 'none'/);
    for (const cookie of ['', 'omnilogic-page=1', `omnilogic-page-${port}=${Date.now() + 1e9}.${'a'.repeat(18)}.${'b'.repeat(64)}`]) {
      const answer = await state(cookie);
      assert.equal(answer.status, 401);
      assert.deepEqual(answer.json, { error: 'passcode' });
    }
  });

  it('pairs a phone, for 90 days, with a cookie that scripts and other sites can\'t use', async () => {
    await open();
    const answer = await pair();
    assert.equal(answer.status, 200);
    assert.match(answer.headers['set-cookie']![0], /; HttpOnly; SameSite=Strict$/);
    const cookie = cookieOf(answer);
    assert.equal((await state(cookie)).status, 200);
    mock.timers.setTime(Date.now() + 91 * 24 * 60 * 60_000);
    assert.equal((await state(cookie)).status, 401);
  });

  it('keeps a phone paired over a restart, and signs it out with a new passcode', async () => {
    await open();
    const cookie = cookieOf(await pair());
    await open({ poolPagePort: port });
    assert.equal((await state(cookie)).status, 200);
    await open({ poolPagePort: port, poolPagePasscode: 'a new passcode' });
    assert.equal((await state(cookie)).status, 401);
  });

  it('slows down guessing, also with many at once, and leaves paired phones alone', async () => {
    await open();
    const cookie = cookieOf(await pair());
    const many = await Promise.all(Array.from({ length: 20 }, () => pair('a wrong guess')));
    assert.ok(many.filter((a) => a.status === 401).length < 5);
    for (let i = 0; i < 6; i++) await pair('a wrong guess');
    const right = await pair();
    assert.equal(right.status, 429);
    assert.ok(Number(right.headers['retry-after']) >= 25);
    assert.equal(logged('wrong passcode').length, 1);
    mock.timers.setTime(Date.now() + 24 * 60 * 60_000);
    assert.equal((await pair()).status, 429);
    assert.equal((await state(cookie)).status, 200);
    later += 16 * 60_000;
    assert.equal((await pair()).status, 200);
  });

  it('has a limit for all guesses together, which one address can\'t reach', async () => {
    const folder = path.join(storage, 'persist');
    const lock = await Passcode.open(folder, PASSCODE);
    for (let i = 0; i < 12; i++) {
      await lock.pair('wrong', 'one');
      later += 16 * 60_000;
    }
    assert.equal(typeof (await lock.pair(PASSCODE, 'owner')), 'string');
    // A stranger with several addresses is stopped, and the owner is not.
    for (let i = 0; i < 35; i++) await lock.pair('wrong', `device ${i % 7}`);
    later += 60_000;
    assert.ok((await lock.pair('wrong', 'device 0')) > 30 * 60_000);
    assert.equal(typeof (await lock.pair(PASSCODE, 'owner')), 'string');
    (lock as any).recent = Array(300).fill(clock.now());
    assert.equal(typeof (await lock.pair(PASSCODE, 'owner')), 'number');
    later += 61 * 60_000;
    assert.equal(typeof (await lock.pair(PASSCODE, 'owner')), 'string');
  });

  it('counts all IPv6 addresses of one device as one', () => {
    assert.equal(guesserOf('fd00:1:2:3:aaaa::1'), guesserOf('fd00:1:2:3:bbbb:cccc:dddd:eeee'));
    assert.equal(guesserOf('fe80::1%en0'), 'fe80:0:0:0');
    assert.equal(guesserOf('::1'), '0:0:0:0');
    assert.notEqual(guesserOf('fd00:1:2:3::1'), guesserOf('fd00:1:2:4::1'));
    assert.notEqual(guesserOf('::ffff:192.168.1.5'), guesserOf('::ffff:192.168.1.6'));
    assert.equal(guesserOf('192.168.1.5'), '192.168.1.5');
  });

  it('stays open for others when one device opens many connections', async () => {
    await open();
    const idleOnes = Array.from({ length: 60 }, () => net.connect({ port, host: '127.0.0.1', localAddress: '127.0.0.2' }).on('error', () => undefined));
    await new Promise((r) => idleOnes[59].once('close', r));
    assert.equal((await ask('/')).status, 200);
    idleOnes.forEach((s) => s.destroy());
  });

  it('answers one request at a time on a connection, so a flood can\'t fill the memory', async () => {
    await open();
    const flood = net.connect(port, '127.0.0.1').on('error', () => undefined);
    let answers = 0;
    flood.on('data', (d) => (answers += d.toString().split('HTTP/1.1 ').length - 1));
    flood.write(`GET /page.js HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n\r\n`.repeat(2000));
    await new Promise((r) => flood.once('close', r));
    assert.ok(answers <= 1, String(answers));
    assert.equal((await ask('/')).status, 200);
  });

  it('pairs several phones at the same moment, without a false alarm', async () => {
    await open();
    const all = await Promise.all(Array.from({ length: 6 }, () => pair()));
    assert.deepEqual(all.map((a) => a.status), [200, 200, 200, 200, 200, 200]);
    assert.equal(logged('wrong passcode').length, 0);
  });

  it('refuses other websites, other names and proxies', async () => {
    await open();
    const cookie = cookieOf(await pair());
    assert.equal((await pair(PASSCODE, { Origin: 'http://evil.example' })).status, 403);
    assert.equal((await pair(PASSCODE, { Origin: 'null' })).status, 403);
    const without = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ passcode: PASSCODE }) };
    assert.equal((await ask('/pair', without)).status, 200);
    assert.equal((await pair(PASSCODE, { 'Content-Type': 'text/plain' })).status, 400);
    for (const headers of [{ Host: 'evil.example' }, { Host: `pool.evil.example:${port}` }, { 'X-Forwarded-For': '8.8.8.8' }, { 'CF-Connecting-IP': '8.8.8.8' }]) {
      assert.equal((await ask('/state', { headers: { Cookie: cookie, ...headers } })).status, 403);
    }
    assert.equal(logged('proxy or tunnel').length, 1);
  });

  it('refuses odd requests', async () => {
    await open();
    assert.equal((await pair(12345678)).status, 400);
    assert.equal((await pair('x'.repeat(5000))).status, 400);
    for (const url of ['/../package.json', '/%2e%2e/package.json', '/constructor', '/page.js.map', '/state/']) {
      assert.equal((await ask(url)).status, 404, url);
    }
    for (const method of ['PUT', 'DELETE', 'POST']) assert.equal((await ask('/state', { method })).status, 404);
  });

  it('knows a home address and name from the internet', () => {
    for (const a of ['127.0.0.1', '::1', '::ffff:192.168.1.5', '10.1.2.3', '172.31.0.1', '100.100.1.1', 'fd00::1', 'fe80::1%eth0']) assert.ok(isHomeAddress(a), a);
    for (const a of ['8.8.8.8', '::ffff:8.8.8.8', '172.32.0.1', '100.128.0.1', '2001:db8::1', '', undefined, 'x']) assert.ok(!isHomeAddress(a), String(a));
    for (const h of ['homebridge', 'homebridge.local:8588', '192.168.1.5:8588', '[::1]:8588', 'localhost', 'pi.lan', 'pi.home.arpa', 'my_pi.home', 'homebridge.local.:8588']) assert.ok(isHomeHost(h), h);
    for (const h of ['evil.com', 'evil.local.com', '8.8.8.8', '', undefined, 'a.b.local', 'pi.lan.evil.com', '192.168.1.5.evil.com']) assert.ok(!isHomeHost(h), String(h));
  });

  it('saves only a random number, for its owner only, and never logs the passcode', async () => {
    await open({ debug: true });
    await pair();
    const file = path.join(storage, 'persist', 'omnilogic-pool-page.json');
    assert.ok(existsSync(file));
    assert.deepEqual(Object.keys(JSON.parse(readFileSync(file, 'utf8'))), ['salt']);
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.ok(!logs.join('\n').includes(PASSCODE));
  });
});

describe('what the pool page says', () => {
  it('shows what the controller reports, and nothing private', async () => {
    cloud.state.filterSpeed = 55;
    cloud.state.heater = 'yes';
    await open({ poolPagePasscode: PASSCODE });
    const answer = await state();
    assert.equal(answer.json.status, 'live');
    assert.deepEqual(answer.json.waters, [{ id: 1, name: 'Pool', isSpa: false, tempF: 85 }]);
    assert.equal(answer.json.airF, 77);
    assert.equal(item(answer, 'Pool Heater').on, true);
    assert.equal(item(answer, 'Pool Heater').targetF, 88);
    assert.equal(item(answer, 'Pool Heater').heating, undefined);
    assert.equal(item(answer, 'Filter Pump').on, true);
    assert.equal(item(answer, 'Waterfall').on, false);
    for (const file of ['/words.js', '/water.js', '/inter.woff2', '/icon.png']) assert.equal((await ask(file)).status, 200, file);
    for (const secret of ['me@example.com', '424242', 'mspSystemId', PASSCODE, '"t"']) assert.ok(!answer.text.includes(secret), secret);
  });

  it('never sends a command or asks Hayward more', async () => {
    await open();
    const cookie = cookieOf(await pair());
    const asked = cloud.reads.length;
    for (let i = 0; i < 20; i++) await state(cookie);
    assert.equal(cloud.reads.length, asked);
    assert.deepEqual(cloud.sent, []);
  });

  it('calls old what is old', async () => {
    await open();
    const cookie = cookieOf(await pair());
    const seenAt = (await state(cookie)).json.seenAt;
    cloud.telemetryDown = true;
    mock.timers.setTime(Date.now() + 121_000);
    const answer = await state(cookie);
    assert.equal(answer.json.status, 'old');
    assert.equal(answer.json.seenAt, seenAt);
  });

  it('is waiting, not empty or off, until the first answer', async () => {
    cloud.loginError = 'ENOTFOUND';
    await open();
    assert.deepEqual((await state()).json.items, []);
    assert.equal((await state()).json.status, 'starting');
  });

  it('keeps the last water temperature with its time while no water flows', async () => {
    await open();
    const cookie = cookieOf(await pair());
    const { seenAt } = (await state(cookie)).json;
    // Nobody looks at the page while it gets warmer.
    cloud.state.waterTemp = 88;
    mock.timers.setTime(Date.now() + 30_000);
    await poll();
    cloud.state.waterTemp = -1;
    mock.timers.setTime(Date.now() + 30_000);
    await poll();
    assert.deepEqual((await state(cookie)).json.waters, [{ id: 1, name: 'Pool', isSpa: false, tempF: 88, tempFrom: seenAt + 30_000 }]);
  });

  it('shows fire as fire, a timer, service mode and what is hidden', async () => {
    cloud.msp = cloud.msp.replace('Waterfall', 'Fire Bowls');
    cloud.state.relay = 1;
    cloud.backyardState = '2';
    await open({ hideEquipmentIds: [6], offTimers: [{ equipmentId: 4, minutes: 10 }] });
    const cookie = cookieOf(await pair());
    let answer = await state(cookie);
    assert.equal(answer.json.service, true);
    assert.equal(item(answer, 'Fire Bowls').kind, 'fire');
    assert.equal(item(answer, 'Fire Bowls').on, true);
    assert.equal(item(answer, 'Chlorinator'), undefined);
    cloud.backyardState = '1';
    await poll();
    const now = Date.now();
    const tapping = write('Pool Light', 'Lightbulb', 'On', true);
    await idle(200);
    await tapping;
    await poll();
    assert.equal(item(await state(cookie), 'Pool Light').offAt, undefined);
    cloud.state.lightState = 6;
    await poll();
    answer = await state(cookie);
    assert.equal(item(answer, 'Pool Light').on, true);
    assert.equal(item(answer, 'Pool Light').offAt, now + 10 * 60_000);
  });

  it('says where the shown status came from, not which way is used now', async () => {
    await open();
    const cookie = cookieOf(await pair());
    platform.latestTelemetry!.fromHome = true;
    assert.equal((await state(cookie)).json.atHome, true);
  });

  it('keeps calling fire what was fire, and shows no timer of another pool', async () => {
    cloud.state.relay = 1;
    await open();
    const cookie = cookieOf(await pair());
    const tile = platform.accessories.find((a) => a.displayName === 'Waterfall')!.context;
    tile.fire = true;
    tile.offAt = Date.now() + 1000;
    assert.equal(item(await state(cookie), 'Waterfall').kind, 'fire');
    assert.equal(item(await state(cookie), 'Waterfall').offAt, tile.offAt);
    tile.mspSystemId = 77;
    assert.equal(item(await state(cookie), 'Waterfall').offAt, undefined);
  });

  it('says what a pump is doing, and hides a pool the owner hides', async () => {
    cloud.state.filterSpeed = 100;
    cloud.filterState = 2;
    await open({ hideEquipmentIds: [1] });
    const cookie = cookieOf(await pair());
    assert.equal(item(await state(cookie), 'Filter Pump').doing, 'priming');
    assert.deepEqual((await state(cookie)).json.waters, []);
    for (const [reported, doing] of [[3, 'stopping'], [6, 'stopping'], [5, 'kept on'], [11, 'kept on'], [1, undefined]] as const) {
      cloud.filterState = reported;
      await poll();
      assert.equal(item(await state(cookie), 'Filter Pump').doing, doing);
    }
    cloud.filterState = 7;
    await poll();
    const paused = item(await state(cookie), 'Filter Pump');
    assert.deepEqual([paused.on, paused.doing], [undefined, 'paused']);
  });

  it('doesn\'t take a word it doesn\'t know for off', async () => {
    cloud.relayNode = '<Relay systemId="5" valveActuatorState="half"/>';
    cloud.state.lightState = 99;
    await open();
    const answer = await state();
    assert.equal(item(answer, 'Waterfall').on, undefined);
    assert.equal(item(answer, 'Pool Light').on, undefined);
  });

  it('doesn\'t say off when the controller doesn\'t say', async () => {
    cloud.relayNode = '<Relay systemId="5"/>';
    await open();
    const waterfall = item(await state(), 'Waterfall');
    assert.equal(waterfall.on, undefined);
  });
});

describe('salt, pH and ORP on the pool page', () => {
  // The status of a real controller, from the log of 31 December 2026: off for the winter, no sensing unit.
  const REAL = '<STATUS version="1.0"><Backyard systemId="123456" statusVersion="12" airTemp="62" status="4" state="1" /><BodyOfWater systemId="1" flow="255" waterTemp="-1" /><Filter systemId="2" filterSpeed="0" filterState="0" lastSpeed="100" /><Chlorinator systemId="12" operatingMode="1" Timed-Percent="60" scMode="0" chlrError="0" chlrAlert="2048" avgSaltLevel="3200" instantSaltLevel="0" status="2" enable="0" /><CSAD systemId="0" ph="" orp="" status="0" mode="0" /></STATUS>';
  const config = (csad = '') => buildTopology(9, parseXml(
    `<MSPConfig><Backyard><Name>Home</Name><Body-of-water><System-Id>1</System-Id><Name>Pool</Name><Type>BOW_POOL</Type>
      <Chlorinator><System-Id>12</System-Id><Name>Chlorinator</Name></Chlorinator>${csad}</Body-of-water></Backyard></MSPConfig>`,
  ));
  const read = (status: string, topology = config(), isCurrent = true) => {
    const snap = { timestamp: Date.now(), byId: statusById(parseXml(status)), raw: null };
    return new PageView().read({
      topology, snap, isCurrent, atHome: false, units: 'F', hiddenIds: new Set<number>(), notFireIds: new Set<number>(),
      offAt: new Map<number, number>(), fireIds: new Set<number>(),
    });
  };
  const chlorinator = (attrs: string) => read(`<STATUS><Backyard systemId="9"/><Chlorinator systemId="12" enable="1" ${attrs}/></STATUS>`).items[0];
  const UNIT = '<CSAD><System-Id>40</System-Id><Name>Acid</Name></CSAD>';
  const water = (attrs: string, csad = UNIT, id = 40) =>
    read(`<STATUS><Backyard systemId="9"/><BodyOfWater systemId="1" waterTemp="80" flow="1"/><CSAD systemId="${id}" ${attrs}/></STATUS>`, config(csad)).waters[0];

  it('shows a real controller\'s salt, and not the 0 of a cell that is off', () => {
    const state = read(REAL);
    const item = state.items.find((i) => i.kind === 'chlorinator')!;
    assert.equal(item.saltPpm, 3200);
    assert.ok(!('saltNowPpm' in item));
    assert.equal(item.on, false);
    assert.deepEqual(state.waters, [{ id: 1, name: 'Pool', isSpa: false }]);
  });

  it('shows what the cell measures now beside the average', () => {
    assert.deepEqual(
      (({ saltPpm, saltNowPpm }) => ({ saltPpm, saltNowPpm }))(chlorinator('avgSaltLevel="3200" instantSaltLevel="3150"')),
      { saltPpm: 3200, saltNowPpm: 3150 },
    );
  });

  for (const bad of ['', '-1', '0', 'abc', 'NaN', 'Infinity', '20001', '-3200', '1e9', ' ']) {
    it(`never takes a salt level of "${bad}" for a reading`, () => {
      const item = chlorinator(`avgSaltLevel="${bad}" instantSaltLevel="${bad}"`);
      assert.ok(!('saltPpm' in item) && !('saltNowPpm' in item), JSON.stringify(item));
      assert.ok(!/null|NaN/.test(JSON.stringify(item)));
    });
  }

  it('says nothing about salt when the controller doesn\'t', () => {
    const item = chlorinator('');
    assert.ok(!('saltPpm' in item) && !('saltNowPpm' in item));
  });

  it('has no salt without a chlorinator', () => {
    const state = read('<STATUS><Backyard systemId="9" avgSaltLevel="3200"/><BodyOfWater systemId="1" avgSaltLevel="3200"/></STATUS>',
      buildTopology(9, parseXml('<MSPConfig><Backyard><Name>Home</Name><Body-of-water><System-Id>1</System-Id><Name>Pool</Name></Body-of-water></Backyard></MSPConfig>')));
    assert.ok(!/salt/i.test(JSON.stringify(state)));
  });

  it('shows pH and ORP of a sensing unit with an ID of its own', () => {
    const w = water('ph="7.46" orp="652" status="1" mode="1"');
    assert.equal(w.ph, 7.5);
    assert.equal(w.orpMv, 652);
  });

  it('takes nothing from a unit that isn\'t there, which comes as ID 0', () => {
    // Under 0 is the controller itself. Its numbers must not pass for the water's.
    const none = read('<STATUS><Backyard systemId="9" ph="7.2" orp="700"/><BodyOfWater systemId="1" waterTemp="80" flow="1"/><CSAD systemId="0" ph="7.4" orp="650"/></STATUS>');
    assert.deepEqual(none.waters, [{ id: 1, name: 'Pool', isSpa: false, tempF: 80 }]);
    const listed = water('ph="7.4" orp="650"', '<CSAD><System-Id>0</System-Id></CSAD>', 0);
    assert.ok(!('ph' in listed) && !('orpMv' in listed));
    assert.deepEqual(config('<CSAD><System-Id>0</System-Id></CSAD><CSAD><Name>None</Name></CSAD>').bows[0].chemistryIds, []);
  });

  it('takes no pH or ORP from a unit the controller doesn\'t list for that water', () => {
    const w = water('ph="7.4" orp="650"', '');
    assert.ok(!('ph' in w) && !('orpMv' in w));
  });

  for (const bad of ['', '-1', '0', 'abc', '14.1', '-7', 'NaN']) {
    it(`never takes a pH of "${bad}" for a reading`, () => {
      const w = water(`ph="${bad}" orp="650"`);
      assert.ok(!('ph' in w), JSON.stringify(w));
      assert.equal(w.orpMv, 650);
    });
  }

  for (const bad of ['', '-1', '0', 'abc', '2001', 'NaN']) {
    it(`never takes an ORP of "${bad}" for a reading`, () => {
      const w = water(`ph="7.4" orp="${bad}"`);
      assert.ok(!('orpMv' in w), JSON.stringify(w));
      assert.equal(w.ph, 7.4);
    });
  }

  it('keeps each water\'s own unit apart', () => {
    const topology = buildTopology(9, parseXml(
      `<MSPConfig><Backyard><Name>Home</Name>
        <Body-of-water><System-Id>1</System-Id><Name>Pool</Name><CSAD><System-Id>40</System-Id></CSAD></Body-of-water>
        <Body-of-water><System-Id>2</System-Id><Name>Spa</Name><Type>BOW_SPA</Type><CSAD><System-Id>41</System-Id></CSAD></Body-of-water>
      </Backyard></MSPConfig>`));
    const state = read('<STATUS><Backyard systemId="9"/><CSAD systemId="40" ph="7.4" orp="650"/><CSAD systemId="41" ph="7.8" orp=""/></STATUS>', topology);
    assert.deepEqual(state.waters.map(({ ph, orpMv }) => [ph, orpMv]), [[7.4, 650], [7.8, undefined]]);
  });

  it('is on the page and in its data, and adds nothing to Apple Home', async () => {
    cloud.chlorinatorNode = '<Chlorinator systemId="6" operatingMode="1" enable="1" avgSaltLevel="3200" instantSaltLevel="3100"/>';
    cloud.msp = cloud.msp.replace('<Relay>', '<CSAD><System-Id>40</System-Id><Name>Acid</Name></CSAD><Relay>');
    cloud.extraStatus = '<CSAD systemId="40" ph="7.4" orp="650" status="1" mode="1"/>';
    await open();
    const answer = await state();
    assert.equal(item(answer, 'Chlorinator').saltPpm, 3200);
    assert.equal(item(answer, 'Chlorinator').saltNowPpm, 3100);
    assert.equal(answer.json.waters[0].ph, 7.4);
    assert.equal(answer.json.waters[0].orpMv, 650);
    const tiles = names().sort();
    cloud.chlorinatorNode = undefined;
    cloud.extraStatus = '';
    hb.signalShutdown();
    cloud.msp = cloud.msp.replace('<CSAD><System-Id>40</System-Id><Name>Acid</Name></CSAD>', '');
    await open();
    assert.deepEqual(names().sort(), tiles);
    const plain = await state();
    assert.ok(!('saltPpm' in item(plain, 'Chlorinator')));
    assert.ok(!('ph' in plain.json.waters[0]));
  });

  it('calls old chemistry old', async () => {
    cloud.chlorinatorNode = '<Chlorinator systemId="6" enable="1" avgSaltLevel="3200"/>';
    await open();
    const cookie = cookieOf(await pair());
    assert.equal((await state(cookie)).json.status, 'live');
    cloud.telemetryDown = true;
    mock.timers.setTime(Date.now() + 121_000);
    const answer = await state(cookie);
    assert.equal(answer.json.status, 'old');
    assert.equal(item(answer, 'Chlorinator').saltPpm, 3200);
    cloud.chlorinatorNode = undefined;
  });
});

describe('when the water will be ready', () => {
  const MIN = 60_000;
  const START = Date.UTC(2027, 5, 1, 18, 0);
  const topology = {
    mspSystemId: 9, backyardName: 'Home',
    bows: [{
      systemId: 2, name: 'Spa', type: 'BOW_SPA', heaters: [{ systemId: 3, name: '', burnerIds: [4] }],
      lights: [], filters: [], pumps: [], chlorinators: [], relays: [],
    }],
  } as never;
  const snap = (minute: number, f: number, more: { burner?: number; target?: number; flow?: number } = {}) => ({
    timestamp: START + minute * MIN,
    byId: new Map<number, object>([
      [0, {}],
      [2, { '@_waterTemp': f, '@_flow': more.flow ?? 1 }],
      [3, { '@_Current-Set-Point': more.target ?? 102, '@_enable': 'yes' }],
      [4, { '@_heaterState': more.burner ?? 1 }],
    ]),
  }) as never;
  const source = (s: unknown, isCurrent = true) => ({
    topology, snap: s, isCurrent, atHome: false, units: 'F', hiddenIds: new Set<number>(), notFireIds: new Set<number>(),
    offAt: new Map<number, number>(), fireIds: new Set<number>(),
  }) as never;
  /** Feeds one reading a minute, and answers as the page would at the last one. */
  function after(readings: [minute: number, f: number, more?: object][], isCurrent = true, pollMs = 0) {
    // The pump and the heater have already run for a while.
    return raw([[readings[0][0] - 4, readings[0][1]], ...readings], isCurrent, pollMs);
  }
  function raw(readings: [minute: number, f: number, more?: object][], isCurrent = true, pollMs = 0) {
    const view = new PageView(pollMs);
    let last: unknown;
    for (const [minute, f, more] of readings) view.note((last = snap(minute, f, more)), topology);
    mock.timers.setTime((last as { timestamp: number }).timestamp);
    return view.read(source(last, isCurrent)).waters[0];
  }
  const everyMinute = (from: number, to: number, f: number): [number, number][] =>
    Array.from({ length: to - from }, (_, i) => [from + i, f]);

  it('takes the pace from two moments at which it got warmer', () => {
    // 96 from the start, 97 at minute 3, 98 at minute 7: four minutes a degree.
    const water = after([...everyMinute(0, 3, 96), ...everyMinute(3, 7, 97), [7, 98]]);
    assert.equal(water.tempF, 98);
    // Four more degrees take 16 minutes: 18:23, said as 18:25.
    assert.equal(water.readyAt, START + 25 * MIN);
  });

  it('says nothing after one step, because nobody knows how long the first degree took', () => {
    assert.equal(after([...everyMinute(0, 3, 96), [3, 97]]).readyAt, undefined);
    assert.equal(after(everyMinute(0, 30, 96)).readyAt, undefined);
  });

  it('follows the pace as it changes, by the last five steps', () => {
    // Two minutes a degree at first, then ten minutes a degree.
    const fast: [number, number][] = [[0, 80], [2, 81], [4, 82], [6, 83]];
    const slow: [number, number][] = [16, 26, 36, 46, 56].map((minute, i) => [minute, 84 + i]);
    const water = after([...fast, ...slow]);
    assert.equal(water.tempF, 88);
    // The last five steps: 84 at 16 to 88 at 56. 14 more degrees take 140 minutes,
    // to minute 196, said as 200.
    assert.equal(water.readyAt, START + 200 * MIN);
  });

  it('starts again when the heater stops, the water cools, no water flows or the plugin missed a while', () => {
    const warm: [number, number][] = [[0, 96], [3, 97], [7, 98]];
    assert.equal(after([...warm, [8, 98, { burner: 0 }], [9, 98]]).readyAt, undefined);
    assert.equal(after([...warm, [8, 96], [9, 98]]).readyAt, undefined);
    assert.equal(after([...warm, [8, 98, { flow: 0 }], [9, 98]]).readyAt, undefined);
    assert.equal(after([...warm, [19, 98]]).readyAt, undefined);
    assert.equal(after([...warm, [8, 98]]).readyAt, START + 25 * MIN);
  });

  it('says nothing when it is there, overdue, more than half a day away, or old', () => {
    const warm: [number, number][] = [[0, 96], [3, 97], [7, 98]];
    assert.equal(after([...warm, [8, 98, { target: 98 }]]).readyAt, undefined);
    assert.equal(after([...warm, [8, 98, { target: 96 }]]).readyAt, undefined);
    // At four minutes a degree, 99 was due at minute 11.
    assert.equal(after([...warm, ...everyMinute(8, 12, 98).map(([m, f]) => [m, f, { target: 99 }] as [number, number, object])]).readyAt, undefined);
    assert.equal(after([[0, 50], [5, 51], [9 * 60, 52, {}]]).readyAt, undefined);
    assert.equal(after([[0, 60], [400, 61], [800, 62]].map(([m, f]) => [m, f] as [number, number])).readyAt, undefined);
    assert.equal(after(warm, false).readyAt, undefined);
  });

  it('is not fooled by a sensor that first warms up itself', () => {
    // Cool water from the pipes, then the real 90 and a degree every three minutes.
    const readings: [number, number][] = [[0, 70], [0.5, 78], [1, 85], [1.5, 90]];
    for (let m = 2; m <= 13; m += 0.5) readings.push([m, 90 + Math.floor((m - 1.5) / 3)]);
    for (let n = 1; n <= readings.length; n++) {
      const { readyAt } = raw(readings.slice(0, n));
      // The truth is minute 37.5.
      if (readyAt) assert.ok(readyAt >= START + 35 * MIN && readyAt <= START + 45 * MIN, `${n}: ${(readyAt - START) / MIN}`);
    }
    assert.ok(raw(readings).readyAt);
    // The same again later, such as after the valves turned.
    const warm: [number, number][] = [[0, 90], [3, 91], [6, 92]];
    assert.ok(after(warm).readyAt);
    assert.equal(after([...warm, [6.5, 97], [7, 98], [9, 99]]).readyAt, undefined);
  });

  it('stays while the reading goes back and forth between two degrees', () => {
    const warm: [number, number][] = [[0, 96], [3, 97], [7, 98]];
    assert.equal(after([...warm, [8, 97], [8.5, 98], [9, 97]]).readyAt, START + 25 * MIN);
  });

  it('works with a check every ten minutes that takes a moment longer', () => {
    const slow: [number, number][] = [[0, 90], [10.02, 92], [20.05, 94], [30.1, 96]];
    assert.ok(after(slow, true, 600_000).readyAt);
    assert.equal(after([...slow, [60, 97]], true, 600_000).readyAt, undefined);
  });

  it('goes by the heater that is shown', () => {
    const view = new PageView();
    for (const [m, f] of [[-4, 96], [0, 96], [3, 97], [7, 98]]) view.note(snap(m, f), topology);
    mock.timers.setTime(START + 7 * MIN);
    const hidden = { ...(source(snap(7, 98)) as object), hiddenIds: new Set([3]) } as never;
    assert.equal(view.read(hidden).waters[0].readyAt, undefined);
  });

  it('calls a status from the future old, because the clock was set back', () => {
    mock.timers.setTime(START - 60 * MIN);
    assert.equal(new PageView().read(source(snap(0, 96))).status, 'old');
  });

  it('knows which water a shared burner heats, or says nothing', () => {
    const bow = (systemId: number, heater: number) => ({
      systemId, name: `Water ${systemId}`, heaters: [{ systemId: heater, name: '', burnerIds: [4] }],
      lights: [], filters: [], pumps: [], chlorinators: [], relays: [],
    });
    const shared = { mspSystemId: 9, backyardName: 'Home', bows: [bow(1, 3), bow(2, 5)] } as never;
    const heating = (pool: string, spa: string) => {
      mock.timers.setTime(START);
      const s = {
        timestamp: START,
        byId: new Map<number, object>([[0, {}], [3, { '@_enable': pool }], [5, { '@_enable': spa }], [4, { '@_heaterState': 1 }]]),
      };
      return new PageView().read({ ...(source(s) as object), topology: shared } as never).items.map((i) => i.heating);
    };
    assert.deepEqual(heating('no', 'yes'), [undefined, true]);
    assert.deepEqual(heating('yes', 'yes'), [undefined, undefined]);
    assert.deepEqual(heating('no', 'no'), [undefined, undefined]);
  });

  it('is never earlier than the sums say', () => {
    // 97 at 3, 98 at 6: three minutes a degree, 4 degrees: 18:18 exactly, said as 18:20.
    assert.equal(after([[0, 96], [3, 97], [6, 98]]).readyAt, START + 20 * MIN);
    // 1 degree to go: 18:09, said as 18:10.
    assert.equal(after([[0, 96], [3, 97], [6, 98, { target: 99 }]]).readyAt, START + 10 * MIN);
  });
});

describe('the words on the pool page', () => {
  const read = (file: string) => readFileSync(path.join(__dirname, '..', 'pool-page', file), 'utf8');
  const Words = vm.runInNewContext(`${read('words.js')}; Words`, { Date });
  const spa = { id: 2, name: 'Spa', isSpa: true, tempF: 97 };
  const heater = { id: 3, kind: 'heater', name: 'Spa Heater', water: 2, on: true, targetF: 102, heating: true };
  const live = (more = {}) => ({ status: 'live', now: 0, seenAt: 1, units: 'F', waters: [spa], items: [heater], ...more });
  const say = (h: object, water: object = spa, more = {}) => Words.water(water, live({ seenAt: (more as any).now ?? 0, items: [{ ...heater, ...h }], ...more }));

  it('says how the water is', () => {
    assert.equal(say({}), 'Heating to 102°');
    assert.equal(say({}, spa, { units: 'C' }), 'Heating to 39°');
    const soon = Date.now() + 3_600_000;
    assert.match(say({}, { ...spa, readyAt: soon }, { now: Date.now() }), /^Heating to 102°\nReady about .*\d{1,2}:\d\d/);
    // Not when that time has passed, or when it isn't heating.
    assert.equal(say({}, { ...spa, readyAt: soon }, { now: soon + 1 }), 'Heating to 102°');
    assert.equal(say({ heating: false }, { ...spa, readyAt: soon }, { now: Date.now() }), 'Set to 102°, not heating now');
    assert.equal(say({ heating: false }, { ...spa, tempF: 102 }), 'Ready');
    assert.equal(say({ heating: false }, { ...spa, tempF: 102, isSpa: false }), 'Warm enough, set to 102°');
    assert.equal(say({ heating: false }), 'Set to 102°, not heating now');
    assert.equal(say({ on: false, heating: false }), 'Heat is off');
    assert.equal(say({ on: false }), 'Switched off, but still heating');
    assert.equal(Words.water(spa, live({ items: [] })), '');
  });

  it('claims nothing the controller didn\'t say', () => {
    assert.equal(say({ heating: undefined }), 'Heat is on, set to 102°');
    assert.equal(say({ on: undefined, heating: undefined }), 'The heater’s state isn’t known');
    assert.equal(Words.item({ kind: 'light', name: 'Light' }, live()).word, 'Not known');
    assert.equal(Words.item({ kind: 'light', name: 'Light' }, live()).isOn, false);
    assert.match(say({}, { ...spa, tempF: undefined }), /isn’t being measured/);
    assert.match(say({ heating: false }, { ...spa, tempF: 102, tempFrom: 1 }), /when water last flowed/);
  });

  it('never shows an old value as a current one', () => {
    const old = live({ status: 'old', now: 9e9 });
    assert.match(Words.water({ ...spa, tempF: 102 }, old), /^From /);
    assert.equal(Words.item({ ...heater, offAt: 1 }, old).word, 'Was heating');
    assert.ok(!/turning off/i.test(Words.item({ ...heater, offAt: 1 }, old).small));
    assert.match(Words.note(old, true)[1], /last values/);
    assert.match(Words.note(live(), false)[0], /Can’t reach Homebridge/);
    // Before the first answer there are no last values.
    assert.ok(!/last values/.test(Words.note({ status: 'starting' }, false)[1]));
  });

  it('says from when a reading is that is some minutes old', () => {
    const at = Date.now();
    assert.match(say({ on: false, heating: false }, spa, { now: at, seenAt: at - 6 * 60_000 }), /^Heat is off\nAs of .*\d:\d\d/);
    assert.equal(say({ on: false, heating: false }, spa, { now: at, seenAt: at - 60_000 }), 'Heat is off');
  });

  it('gives the day only when the time alone could mislead', () => {
    const day = /[A-Z][a-z]{2} \d|\d [A-Z][a-z]{2}/;
    assert.doesNotMatch(Words.time(Date.now() + 11 * 3_600_000), day);
    assert.match(Words.time(Date.now() + 25 * 3_600_000), day);
    assert.match(Words.time(Date.now() - 25 * 3_600_000), day);
  });

  it('warns of service mode before anything smaller', () => {
    assert.match(Words.note(live({ service: true, atHome: true }), true)[0], /working on it/);
    assert.match(Words.note(live({ atHome: true }), true)[0], /Hayward/);
    assert.equal(Words.note(live(), true), null);
    assert.deepEqual([...Words.note({ status: 'starting', offline: true }, true)],
      ['Your pool controller is offline', 'Hayward can’t reach it. Check its power and network.']);
    assert.match(Words.note(live({ status: 'old', offline: true }), true)[1], /Check its power and network\. These are the last values/);
    assert.equal(Words.water(undefined, { status: 'starting', offline: true }), 'The controller is offline');
    assert.equal(Words.water(undefined, { status: 'starting' }), 'Waiting for your pool');
  });

  it('shows a fire, a pump and a timer in few words', () => {
    const timed = Words.item({ kind: 'light', on: true, show: 'Emerald', offAt: 60_000 }, live());
    assert.equal(timed.word, 'On');
    assert.match(timed.small, /^Emerald, off at /);
    assert.deepEqual({ ...Words.item({ kind: 'pump', on: true, speed: 55 }, live()) }, { word: 'On', small: '55%', isOn: true });
    assert.equal(Words.item({ kind: 'pump', doing: 'paused' }, live()).word, 'Paused');
    const order = Words.itemsOf(live({ items: ['pump', 'fire', 'light', 'heater'].map((kind) => ({ kind, water: 2 })) }), spa);
    assert.deepEqual([...order].map((i: any) => i.kind), ['heater', 'light', 'fire', 'pump']);
  });

  it('says the salt in small print, also while the chlorinator is off', () => {
    const c = { kind: 'chlorinator', name: 'Chlorinator', water: 2 };
    assert.deepEqual({ ...Words.item({ ...c, on: false, saltPpm: 3200 }, live()) }, { word: 'Off', small: 'Salt 3,200 ppm', isOn: false });
    assert.equal(Words.item({ ...c, on: true, saltPpm: 3200, saltNowPpm: 3100 }, live()).small, 'Salt 3,200 ppm');
    assert.equal(Words.item({ ...c, on: true, saltNowPpm: 950 }, live()).small, 'Salt now 950 ppm');
    assert.equal(Words.item({ ...c, on: true, saltPpm: 12500 }, live()).small, 'Salt 12,500 ppm');
    assert.equal(Words.item({ ...c, on: true }, live()).small, '');
    assert.equal(Words.item({ ...c, on: undefined, saltPpm: 3200 }, live()).word, 'Not known');
    assert.equal(Words.item({ ...c, on: true, saltPpm: 3200 }, live({ status: 'old' })).word, 'Was on');
  });

  it('gives pH and ORP a row of their own, and none without a reading', () => {
    assert.equal(Words.chemistry(spa, live()), null);
    assert.equal(Words.chemistry(undefined, live()), null);
    assert.deepEqual({ ...Words.chemistry({ ...spa, ph: 7.4, orpMv: 650 }, live()) },
      { name: 'Water chemistry', word: 'pH 7.4', small: 'ORP 650 mV', isOn: false });
    assert.deepEqual({ ...Words.chemistry({ ...spa, ph: 7 }, live()) }, { name: 'Water chemistry', word: 'pH 7.0', small: '', isOn: false });
    assert.equal(Words.chemistry({ ...spa, orpMv: 650 }, live()).word, 'ORP 650 mV');
    assert.equal(Words.chemistry({ ...spa, ph: 7.4 }, live({ status: 'old' })).word, 'Was pH 7.4');
  });

  it('has the README\'s logo, and loads nothing from elsewhere', () => {
    const drawing = (file: string) => readFileSync(path.join(__dirname, '..', file), 'utf8').match(/<rect width="512"[\s\S]*?<\/svg>/)![0].replace(/\s+/g, ' ');
    assert.equal(drawing('pool-page/index.html'), drawing('assets/logo.svg'));
    for (const file of ['index.html', 'page.css', 'page.js', 'words.js', 'water.js']) assert.ok(!/https?:\/\//.test(read(file)), file);
  });
});
