import { afterEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';

import { isThisComputer } from '../src/page/feed';
import { clearLogs, cloud, hb, launch, logged, logs, names, platform, poll, use } from './harness';

// The whole plugin with a fake cloud. The feed is asked over real HTTP on this computer.

let port = 0;
const freePort = () =>
  new Promise<number>((resolve) => {
    const probe = net.createServer().listen(0, () => {
      const { port: free } = probe.address() as net.AddressInfo;
      probe.close(() => resolve(free));
    });
  });
const open = async (config: Record<string, unknown> = {}) => {
  port = (config.statusFeedPort as number) ?? await freePort();
  clearLogs();
  use({ statusFeed: true, statusFeedPort: port, ...config });
  await launch();
  const start = performance.now();
  while (!logged('status feed').length && performance.now() - start < 5000) await new Promise((r) => setImmediate(r));
};

interface Answer { status: number; headers: http.IncomingHttpHeaders; text: string; json: any }
const ask = (url = '/state', { method = 'GET', headers = {}, at = port }: { method?: string; headers?: object; at?: number } = {}) =>
  new Promise<Answer>((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: at, path: url, method, agent: false, headers: { ...headers } }, (res) => {
      let text = '';
      res.on('data', (d) => (text += d));
      res.on('end', () => {
        let json;
        try {
          json = JSON.parse(text);
        } catch {
          // Nothing to read.
        }
        resolve({ status: res.statusCode!, headers: res.headers, text, json });
      });
    });
    req.on('error', reject);
    req.end();
  });

afterEach(() => {
  hb.signalShutdown();
  cloud.chlorinatorNode = undefined;
  cloud.telemetryDown = false;
});

describe('the status feed', () => {
  it('is off unless the owner turns it on, and opens no port', async () => {
    const free = await freePort();
    for (const setting of [undefined, false, 'true', 1]) {
      clearLogs();
      use({ statusFeed: setting, statusFeedPort: free });
      await launch();
      await new Promise((r) => setImmediate(r));
      await assert.rejects(ask('/state', { at: free }), `setting ${String(setting)}`);
      assert.equal(logged('status feed').length, 0);
      assert.equal((platform as any).feed, null);
      hb.signalShutdown();
    }
  });

  it('gives what the pool page shows, without a passcode, on this computer only', async () => {
    cloud.chlorinatorNode = '<Chlorinator systemId="6" operatingMode="1" enable="1" avgSaltLevel="3200" instantSaltLevel="0"/>';
    await open();
    assert.deepEqual(logged('status feed'), [`info: OmniLogic: status feed: http://127.0.0.1:${port}/state (read-only, this computer only).`]);
    const answer = await ask();
    assert.equal(answer.status, 200);
    assert.equal(answer.headers['content-type'], 'application/json; charset=utf-8');
    assert.equal(answer.headers['cache-control'], 'no-store');
    assert.equal(answer.headers['access-control-allow-origin'], undefined);
    assert.equal(answer.json.version, 1);
    assert.equal(answer.json.status, 'live');
    assert.deepEqual(answer.json.waters, [{ id: 1, name: 'Pool', isSpa: false, tempF: 85 }]);
    const chlorinator = answer.json.items.find((i: any) => i.kind === 'chlorinator');
    assert.equal(chlorinator.saltPpm, 3200);
    assert.ok(!('saltNowPpm' in chlorinator));
    assert.equal(((platform as any).feed.server.address() as net.AddressInfo).address, '127.0.0.1');
  });

  it('holds nothing private: no account, password, token or address', async () => {
    await open({ username: 'owner@example.com', password: 'hunter2-secret', controllerIp: '192.168.9.9' });
    const { text } = await ask();
    for (const secret of ['owner@example.com', 'hunter2-secret', '192.168.9.9', 'token', 'Token', 'password', 'userId']) {
      assert.ok(!text.includes(secret), secret);
    }
    assert.deepEqual(Object.keys((await ask()).json).sort(),
      ['airF', 'allowChanges', 'atHome', 'items', 'now', 'pool', 'seenAt', 'service', 'status', 'units', 'version', 'waters'].sort());
  });

  it('asks Hayward for nothing, however often it is read', async () => {
    await open();
    const before = cloud.reads.length + cloud.sent.length;
    for (let i = 0; i < 50; i++) await ask();
    assert.equal(cloud.reads.length + cloud.sent.length, before);
  });

  it('has no way to change anything', async () => {
    await open();
    const before = cloud.reads.length + cloud.sent.length;
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const answer = await ask('/state', { method });
      assert.equal(answer.status, 405, method);
      assert.equal(answer.headers.allow, 'GET, HEAD');
    }
    for (const url of ['/', '/state/', '/pair', '/leave', '/config', '/state/../pair', '/STATE']) {
      assert.equal((await ask(url)).status, 404, url);
    }
    assert.equal((await ask('/state?x=1')).status, 200);
    assert.equal((await ask('/state', { method: 'HEAD' })).text, '');
    assert.equal(cloud.reads.length + cloud.sent.length, before);
  });

  it('refuses a website\'s name and anything passed on by a proxy', async () => {
    await open();
    assert.equal((await ask('/state', { headers: { Host: `evil.example:${port}` } })).status, 403);
    assert.equal((await ask('/state', { headers: { Host: `192.168.4.27:${port}` } })).status, 403);
    for (const header of ['X-Forwarded-For', 'Forwarded', 'X-Real-IP', 'CF-Connecting-IP', 'Via']) {
      assert.equal((await ask('/state', { headers: { [header]: '203.0.113.9' } })).status, 403, header);
    }
    for (const host of ['127.0.0.1', '127.0.0.1:8587', 'localhost', 'LOCALHOST:8587', '[::1]:8587']) assert.ok(isThisComputer(host), host);
    for (const host of [undefined, '', 'evil.example', 'homebridge.local', 'localhost.evil.example', '127.0.0.1.evil.example', '127.0.0.1:8587@evil.example']) {
      assert.ok(!isThisComputer(host), String(host));
    }
  });

  it('calls old values old', async () => {
    await open();
    assert.equal((await ask()).json.status, 'live');
    cloud.telemetryDown = true;
    mock.timers.setTime(Date.now() + 121_000);
    const answer = await ask();
    assert.equal(answer.json.status, 'old');
    assert.equal(answer.json.waters[0].tempF, 85);
  });

  it('works beside the pool page, and shows the same', async () => {
    const pagePort = await freePort();
    await open({ showPoolPage: true, poolPagePasscode: 'blue heron 42', poolPagePort: pagePort });
    const start = performance.now();
    while (!logged('the pool page is ready').length && performance.now() - start < 10_000) await new Promise((r) => setImmediate(r));
    const feed = (await ask()).json;
    assert.equal(feed.status, 'live');
    // The page itself still wants its passcode.
    assert.equal((await ask('/state', { at: pagePort })).status, 401);
    // As it goes over the wire, where what isn't known is left out.
    const page = JSON.parse(JSON.stringify((platform as any).page.options.state()));
    delete feed.version;
    assert.deepEqual({ ...feed, now: 0 }, { ...page, now: 0 });
  });

  it('stays off, and says why, with a port that can\'t be used', async () => {
    for (const bad of [80, 70000, 8587.5, 'abc']) {
      clearLogs();
      use({ statusFeed: true, statusFeedPort: bad });
      await launch();
      await new Promise((r) => setImmediate(r));
      assert.deepEqual(logged('status feed'), ['warn: OmniLogic: the status feed is off. Its port must be from 1024 to 65535.']);
      hb.signalShutdown();
    }
    const same = await freePort();
    clearLogs();
    use({ statusFeed: true, statusFeedPort: same, showPoolPage: true, poolPagePasscode: 'blue heron 42', poolPagePort: same });
    await launch();
    await new Promise((r) => setImmediate(r));
    assert.ok(logged('status feed').includes('warn: OmniLogic: the status feed is off. Its port must differ from the pool page\'s.'));
  });

  it('says so when the port is taken, and the tiles work as usual', async () => {
    const other = http.createServer().listen(0, '127.0.0.1');
    await new Promise((r) => other.once('listening', r));
    const taken = (other.address() as net.AddressInfo).port;
    try {
      await open({ statusFeedPort: taken });
      assert.deepEqual(logged('status feed'),
        [`warn: OmniLogic: the status feed is off. Something else already uses port ${taken}. Choose another in the plugin settings.`]);
      assert.ok(names().length > 0);
      await poll();
    } finally {
      other.close();
    }
  });

  it('stops at shutdown, and never logs more than where it is', async () => {
    await open();
    hb.signalShutdown();
    await assert.rejects(ask());
    assert.equal(logs.filter((l: string) => /status feed/i.test(l)).length, 1);
  });
});
