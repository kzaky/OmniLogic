import { afterEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';

import { changesOf, checkAllowed, CLOSED, NotAllowedError, VIEW_ONLY } from '../src/changes';
import { LocalController } from '../src/local/controller';
import { PageView } from '../src/page/view';
import { cloud, hb, idle, launch, logged, platform, poll, read, restart, use, write } from './harness';

// The whole plugin with a fake cloud. Nothing here may reach it unless allowed.

const NOT_ALLOWED = /-70412/;
const heat = (v: number) => write('Pool Heater', 'Thermostat', 'TargetHeatingCoolingState', v);
const setpoint = (v: number) => write('Pool Heater', 'Thermostat', 'TargetTemperature', v);
const pump = (on: boolean) => write('Filter Pump', 'Switch', 'On', on);
const waterfall = (on: boolean) => write('Waterfall', 'Switch', 'On', on);
const lightOn = (on: boolean) => write('Pool Light', 'Lightbulb', 'On', on);
const chlorinator = (on: boolean) => write('Chlorinator', 'Switch', 'On', on);
const refused = async (what: () => Promise<unknown>) => {
  await assert.rejects(what, (err: any) => NOT_ALLOWED.test(String(err?.hapStatus ?? err)));
};
const sent = () => cloud.sent.map((c) => `${c.name} ${String(c.params.IsOn ?? c.params.Enabled ?? c.params.Temp ?? c.params.Show).toLowerCase()}`);
const state = () => (platform as any).stateOf(PageView)();
const open = async (config: object) => {
  use({ exposeRelays: true, exposeChlorinator: true, ...config });
  await launch();
  cloud.sent = [];
};

afterEach(() => hb.signalShutdown());

describe('what the owner lets the plugin send', () => {
  it('is everything unless a setting clearly says otherwise', () => {
    for (const config of [{}, { allowChanges: true }, { allowChanges: 'false' }, { allowChanges: 0 }, { allowChanges: null },
      { poolClosed: false }, { poolClosed: 'true' }, { poolClosed: 1 }]) {
      assert.equal(changesOf(config), 'all', JSON.stringify(config));
    }
    assert.equal(changesOf({ allowChanges: false }), 'none');
    assert.equal(changesOf({ poolClosed: true }), 'off-only');
    assert.equal(changesOf({ allowChanges: false, poolClosed: true }), 'none');
    checkAllowed('all', false);
    checkAllowed('off-only', true);
    assert.throws(() => checkAllowed('off-only', false), NotAllowedError);
    assert.throws(() => checkAllowed('none', true), NotAllowedError);
    assert.throws(() => checkAllowed('none', false), NotAllowedError);
  });

  it('changes nothing for a home that sets neither', async () => {
    await open({});
    await pump(true);
    await heat(1);
    assert.deepEqual(sent(), ['SetUIEquipmentCmd 100', 'SetHeaterEnable true']);
    assert.equal(logged('view only').length + logged('marked as closed').length, 0);
    assert.equal(state().allowChanges, true);
    assert.ok(!('closed' in state()));
  });
});

describe('view only', () => {
  it('sends no command of any kind, on or off, and says why', async () => {
    cloud.state.filterSpeed = 100;
    cloud.state.heater = 'yes';
    await open({ allowChanges: false });
    assert.equal(logged('OmniLogic: view only. The plugin shows your pool and sends no commands.').length, 1);
    for (const tap of [() => pump(true), () => pump(false), () => heat(1), () => heat(0), () => setpoint(30),
      () => waterfall(true), () => lightOn(true), () => lightOn(false), () => chlorinator(false)]) {
      await refused(tap);
    }
    assert.deepEqual(sent(), []);
    assert.ok(logged(VIEW_ONLY).length >= 9);
    assert.equal(logged(' failed:').length, 0);
  });

  it('still shows the pool, and puts the tile back to what is true', async () => {
    cloud.state.filterSpeed = 100;
    await open({ allowChanges: false });
    await refused(() => pump(false));
    assert.equal(await read('Filter Pump', 'Switch', 'On'), true);
    await poll();
    assert.equal(await read('Filter Pump', 'Switch', 'On'), true);
    assert.equal(state().allowChanges, false);
    assert.equal(state().status, 'live');
  });

  it('runs no timers that turn things off, even one started before', async () => {
    const offTimers = [{ equipmentId: 2, minutes: 1 }];
    await open({ offTimers });
    await pump(true);
    const wait = async () => {
      for (let i = 0; i < 6; i++) {
        mock.timers.tick(30_000);
        await idle(40);
      }
    };
    restart({ allowChanges: false, offTimers });
    await launch();
    cloud.sent = [];
    await wait();
    assert.deepEqual(sent(), []);
    // The same timer does run once changes are allowed, so the silence above means something.
    restart({ offTimers });
    await launch();
    await wait();
    assert.deepEqual(sent(), ['SetUIEquipmentCmd 0']);
  });
});

describe('a pool that is closed for the season', () => {
  it('refuses everything that starts something, and says why', async () => {
    await open({ poolClosed: true });
    assert.equal(logged('OmniLogic: the pool is marked as closed. The plugin only turns things off.').length, 1);
    for (const tap of [() => pump(true), () => heat(1), () => setpoint(30), () => waterfall(true), () => lightOn(true)]) {
      await refused(tap);
    }
    assert.deepEqual(sent(), []);
    assert.ok(logged(CLOSED).length >= 5);
    assert.equal(state().closed, true);
    assert.equal(state().allowChanges, true);
  });

  it('still turns anything off', async () => {
    cloud.state.filterSpeed = 100;
    cloud.state.heater = 'yes';
    cloud.state.chlorinator = 1;
    await open({ poolClosed: true });
    await pump(false);
    await heat(0);
    await chlorinator(false);
    assert.deepEqual(sent(), ['SetUIEquipmentCmd 0', 'SetHeaterEnable false', 'SetUIEquipmentCmd 0']);
  });
});

describe('over the home network', () => {
  // A link that fails the test if it is touched at all.
  const untouched = new Proxy({}, {
    get: (_t, key) => () => {
      throw new Error(`the link was used: ${String(key)}`);
    },
  });
  const controller = (changes: 'none' | 'off-only') => {
    const c = new (LocalController as any)(untouched, () => null, () => undefined);
    c.changes = changes;
    // As if the controller had just been read and checked.
    c.isKnown = () => true;
    c.verified = { ip: '127.0.0.1' };
    return c as LocalController;
  };
  const deadline = { at: Date.now() + 1000 } as any;

  it('view only sends nothing, on or off', async () => {
    const c = controller('none');
    for (const go of [
      () => c.setEquipmentState(1, 3, 0, deadline), () => c.setEquipmentState(1, 3, 100, deadline),
      () => c.setHeaterEnable(1, 4, false, deadline), () => c.setHeaterSetpoint(1, 4, 80, deadline),
      () => c.setSpillover(1, 0, deadline), () => c.runTheme(9, false, deadline, () => undefined),
      () => c.setLightShow(1, 5, { show: 1, speed: 4, brightness: 4 }, deadline),
    ]) {
      await assert.rejects(go, NotAllowedError);
    }
  });

  it('a closed pool starts nothing', async () => {
    const c = controller('off-only');
    for (const go of [
      () => c.setEquipmentState(1, 3, 100, deadline), () => c.setHeaterEnable(1, 4, true, deadline),
      () => c.setHeaterSetpoint(1, 4, 80, deadline), () => c.runTheme(9, true, deadline, () => undefined),
      () => c.setLightShow(1, 5, { show: 1, speed: 4, brightness: 4 }, deadline),
    ]) {
      await assert.rejects(go, NotAllowedError);
    }
    // "Off" gets past the owner's rule, and only then reaches for the link.
    await assert.rejects(() => c.setEquipmentState(1, 3, 0, deadline), /the link was used/);
  });
});

describe('how the last command ended', () => {
  const last = () => state().lastChange;

  it('is left out before the first one', async () => {
    await open({});
    assert.ok(!('lastChange' in state()));
  });

  it('is accepted, then confirmed when the controller shows it', async () => {
    await open({});
    await pump(true);
    assert.equal(last().result, 'accepted');
    assert.equal(last().id, 2);
    // The simulated controller only does what the test says.
    cloud.state.filterSpeed = 100;
    await poll();
    assert.equal(last().result, 'confirmed');
  });

  it('is not kept when the controller goes on showing something else', async () => {
    await open({});
    await pump(true);
    await poll();
    assert.equal(last().result, 'accepted');
    mock.timers.setTime(Date.now() + 31_000);
    await poll();
    assert.equal(last().result, 'not-kept');
  });

  it('is failed when it is refused, by the owner too', async () => {
    await open({ poolClosed: true });
    await refused(() => pump(true));
    assert.equal(last().result, 'failed');
  });

  it('never lets an older command overwrite a newer one', async () => {
    await open({});
    const first = platform.startChange(3);
    const second = platform.startChange(4);
    assert.equal(last().result, 'pending');
    first('failed');
    assert.deepEqual([last().id, last().result], [4, 'pending']);
    second('accepted');
    second('confirmed');
    assert.deepEqual([last().id, last().result], [4, 'confirmed']);
  });
});
