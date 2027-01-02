import { describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import * as path from 'node:path';
import type { PlatformAccessory } from 'homebridge';

import { HOLD_MS } from '../src/accessories/optimistic-value';
import { ALL_SHOW_NAMES } from '../src/light-shows';
import { describeXml } from '../src/log-privacy';
import { AccessoryContext } from '../src/types';
import { MSP, status } from './fake-cloud';
import {
  characteristic, clearLogs, cloud, discover, forgetSession, freshHomebridge, hb, launch, light,
  logged, logs, makePlatform, names, platform, poll, pushed, read, restart, settle, use, write,
} from './harness';

describe('telemetry reaches HomeKit', () => {
  it('shows the controller state after discovery', async () => {
    Object.assign(cloud.state, {
      heater: 'yes', lightState: 6, filterSpeed: 100, relay: 1, chlorinator: 1,
    });
    await discover();
    for (const get of [pushed, read]) {
      assert.equal(await get('Pool Light', 'Lightbulb', 'On'), true);
      assert.equal(await get('Filter Pump', 'Switch', 'On'), true);
      assert.equal(await get('Waterfall', 'Switch', 'On'), true);
      assert.equal(await get('Chlorinator', 'Switch', 'On'), true);
      assert.equal(await get('Pool Heater', 'Thermostat', 'TargetHeatingCoolingState'), 1);
      assert.equal(await get('Pool Heater', 'Thermostat', 'TargetTemperature'), 31);
      assert.equal(await get('Pool Heater', 'Thermostat', 'CurrentTemperature'), 29.5);
      assert.equal(await get('Pool Water Temperature', 'TemperatureSensor', 'CurrentTemperature'), 29.4);
    }
  });

  it('follows later changes', async () => {
    await discover();
    Object.assign(cloud.state, {
      waterTemp: 90, setpoint: 92, heater: 'yes', lightState: 6, filterSpeed: 100, relay: 1, chlorinator: 1,
    });
    await poll();
    assert.equal(light(), true);
    assert.equal(pushed('Filter Pump', 'Switch', 'On'), true);
    assert.equal(pushed('Waterfall', 'Switch', 'On'), true);
    assert.equal(pushed('Chlorinator', 'Switch', 'On'), true);
    assert.equal(pushed('Pool Heater', 'Thermostat', 'TargetHeatingCoolingState'), 1);
    assert.equal(pushed('Pool Heater', 'Thermostat', 'TargetTemperature'), 33.5);
    assert.equal(pushed('Pool Water Temperature', 'TemperatureSensor', 'CurrentTemperature'), 32.2);
    assert.deepEqual(logs.filter((l) => l.includes('could not update')), []);
  });
});

describe('lights (#19)', () => {
  for (const [state, on] of [[0, false], [1, false], [3, true], [4, true], [6, true], [7, false]] as const) {
    it(`lightState ${state} is ${on ? 'on' : 'off'}, whatever show is remembered`, async () => {
      await discover();
      for (const currentShow of [0, 3]) {
        Object.assign(cloud.state, { lightState: state, currentShow });
        await poll();
        assert.equal(light(), on);
      }
    });
  }

  it('switches power and never picks a show', async () => {
    await discover();
    await write('Pool Light', 'Lightbulb', 'On', true);
    await write('Pool Light', 'Lightbulb', 'On', false);
    assert.deepEqual(
      cloud.sent.map((c) => [c.name, c.params.EquipmentID, c.params.PoolID, c.params.IsOn]),
      [['SetUIEquipmentCmd', '4', '1', '1'], ['SetUIEquipmentCmd', '4', '1', '0']],
    );
  });
});

describe('light colors and shows (#19)', () => {
  const useLight = async (type: string, v2: boolean, lightShows: string[]) => {
    cloud.msp = MSP.replace(
      '<Name>Pool Light</Name>',
      `<Name>Pool Light</Name><Type>${type}</Type><V2-Active>${v2 ? 'yes' : 'no'}</V2-Active>`,
    );
    use({ lightShows });
    await discover();
  };
  const acc = () => platform.accessories.find((a) => a.displayName === 'Pool Light')!;
  const showSwitches = () => acc().services.filter((s) => s.subtype?.startsWith('show-'));
  const showOn = (name: string) =>
    showSwitches()
      .find((s) => s.displayName === name)!
      .getCharacteristic(hb.hap.Characteristic.On);

  it('adds only chosen shows, and only those the light has', async () => {
    await useLight('COLOR_LOGIC_4_0', false, ['Emerald', 'Warm Red']);
    assert.deepEqual(showSwitches().map((s) => s.displayName), ['Emerald']);
  });

  for (const [type, v2, command, id] of [
    ['COLOR_LOGIC_4_0', false, 'SetStandAloneLightShow', '3'],
    ['COLOR_LOGIC_UCL', false, 'SetStandAloneLightShow', '5'],
    ['COLOR_LOGIC_UCL', true, 'SetStandAloneLightShowV2', '5'],
  ] as const) {
    it(`sends Emerald as ${id} to a ${type}${v2 ? ' V2' : ''}`, async () => {
      await useLight(type, v2, ['Emerald']);
      await showOn('Emerald').handleSetRequest(true);
      assert.deepEqual(
        cloud.sent.map((c) => [c.name, c.params.LightID, c.params.PoolID, c.params.Show, c.params.Speed, c.params.Brightness]),
        [[command, '4', '1', id, '4', '4']],
      );
      // The V1 fields are what 1.0.4 sent, which real lights obeyed (#19).
      const fields = Object.keys(cloud.sent[0].params);
      assert.equal(fields.includes('Version'), v2);
      assert.equal(fields.includes('Reserved'), !v2);
      assert.equal(light(), true);
    });
  }

  it('shows which one is playing, and follows changes made at the pool', async () => {
    await useLight('COLOR_LOGIC_4_0', false, ['Emerald', 'USA']);
    assert.equal(showOn('Emerald').value, false);
    cloud.state.lightState = 6;
    await poll();
    assert.equal(showOn('Emerald').value, true);
    await showOn('USA').handleSetRequest(true);
    assert.equal(showOn('Emerald').value, false);
    assert.equal(showOn('USA').value, true);
  });

  it('turns the light off with the switch of the playing show only', async () => {
    await useLight('COLOR_LOGIC_4_0', false, ['Emerald', 'USA']);
    cloud.state.lightState = 6;
    await poll();
    await showOn('USA').handleSetRequest(false);
    assert.equal(cloud.sent.length, 0);
    await showOn('Emerald').handleSetRequest(false);
    assert.deepEqual(cloud.sent.map((c) => [c.name, c.params.IsOn]), [['SetUIEquipmentCmd', '0']]);
    assert.equal(light(), false);
  });

  it('sends a scene as one command', async () => {
    await useLight('COLOR_LOGIC_UCL', true, ['Emerald', 'Mardi Gras']);
    cloud.state.lightState = 6;
    cloud.state.currentShow = 5;
    await poll();
    await Promise.all([
      showOn('Emerald').handleSetRequest(false),
      write('Pool Light', 'Lightbulb', 'On', true),
      write('Pool Light', 'Lightbulb', 'Brightness', 40),
      showOn('Mardi Gras').handleSetRequest(true),
    ]);
    assert.deepEqual(
      cloud.sent.map((c) => [c.name, c.params.Show, c.params.Brightness]),
      [['SetStandAloneLightShowV2', '15', '1']],
    );
  });

  it('puts the real state back when the controller refuses', async () => {
    await useLight('COLOR_LOGIC_4_0', false, ['USA']);
    cloud.setStatus = 5;
    await assert.rejects(showOn('USA').handleSetRequest(true));
    assert.equal(showOn('USA').value, false);
    assert.equal(light(), false);
  });

  it('offers brightness on V2 lights only, keeping the show', async () => {
    await useLight('COLOR_LOGIC_4_0', false, []);
    const { Lightbulb } = hb.hap.Service;
    const { Brightness } = hb.hap.Characteristic;
    assert.equal(acc().getService(Lightbulb)!.testCharacteristic(Brightness), false);

    await useLight('COLOR_LOGIC_UCL', true, []);
    cloud.state.brightness = 2;
    await poll();
    assert.equal(pushed('Pool Light', 'Lightbulb', 'Brightness'), 60);
    await write('Pool Light', 'Lightbulb', 'Brightness', 75);
    assert.deepEqual([cloud.sent[0].params.Show, cloud.sent[0].params.Brightness], ['3', '3']);
    // HomeKit keeps the 75 it sent until the next refresh.
    await poll();
    assert.equal(pushed('Pool Light', 'Lightbulb', 'Brightness'), 80);
  });

  it('removes a switch when its show is no longer chosen', async () => {
    await useLight('COLOR_LOGIC_4_0', false, ['Emerald', 'USA']);
    const cached = platform.accessories as PlatformAccessory<AccessoryContext>[];
    use({ lightShows: ['USA'] });
    cached.forEach((a) => platform.configureAccessory(a));
    await discover();
    assert.deepEqual(showSwitches().map((s) => s.displayName), ['USA']);
  });

  it('offers every show in the settings screen', () => {
    const schema = JSON.parse(readFileSync('config.schema.json', 'utf8'));
    assert.deepEqual(schema.schema.properties.lightShows.items.enum, ALL_SHOW_NAMES);
  });
});

describe('SET handling', () => {
  it('does not flip back while the cloud still reports the old state', async () => {
    await discover();
    await write('Pool Light', 'Lightbulb', 'On', true);
    await poll();
    assert.equal(light(), true);
    cloud.state.lightState = 6;
    await poll();
    // Agreement ends the hold: a change made at the pool shows right away.
    cloud.state.lightState = 0;
    await poll();
    assert.equal(light(), false);
  });

  it('believes the controller if it never applied the change', async () => {
    await discover();
    await write('Pool Light', 'Lightbulb', 'On', true);
    mock.timers.setTime(Date.now() + HOLD_MS);
    await poll();
    assert.equal(light(), false);
  });

  it('restores the real state when the controller rejects the command', async () => {
    await discover();
    cloud.setStatus = 5;
    await assert.rejects(write('Pool Light', 'Lightbulb', 'On', true));
    assert.equal(await read('Pool Light', 'Lightbulb', 'On'), false);
  });

  it('sends pumps a percentage and relays 1/0', async () => {
    await discover();
    await write('Filter Pump', 'Switch', 'On', true);
    await write('Waterfall', 'Switch', 'On', true);
    await write('Waterfall', 'Switch', 'On', false);
    assert.deepEqual(cloud.sent.map((c) => c.params.IsOn), ['100', '1', '0']);
  });

  it('turns a pump on at its own speed, not full speed', async () => {
    cloud.state.lastSpeed = 45;
    await discover();
    await write('Filter Pump', 'Switch', 'On', true);
    // Already running: a scene that says "on" must not change the speed.
    cloud.state.filterSpeed = 60;
    await poll();
    await write('Filter Pump', 'Switch', 'On', true);
    assert.deepEqual(cloud.sent.map((c) => c.params.IsOn), ['45', '60']);
  });

  it('turns the heater on and off', async () => {
    await discover();
    await write('Pool Heater', 'Thermostat', 'TargetHeatingCoolingState', 1);
    await write('Pool Heater', 'Thermostat', 'TargetHeatingCoolingState', 0);
    assert.deepEqual(
      cloud.sent.map((c) => [c.name, c.params.HeaterID, c.params.Enabled]),
      [['SetHeaterEnable', '3', 'True'], ['SetHeaterEnable', '3', 'False']],
    );
  });

  for (const reply of ['', '<html>maintenance</html>', '{"ok":true}']) {
    it(`does not claim the heater is off after the reply "${reply}"`, async () => {
      cloud.state.heater = 'yes';
      await discover();
      cloud.setReply = reply;
      await assert.rejects(write('Pool Heater', 'Thermostat', 'TargetHeatingCoolingState', 0));
      assert.equal(await read('Pool Heater', 'Thermostat', 'TargetHeatingCoolingState'), 1);
    });
  }

  it('shows an open valve as on', async () => {
    cloud.relayNode = '<ValveActuator systemId="5" valveActuatorState="1"/>';
    await discover();
    assert.equal(pushed('Waterfall', 'Switch', 'On'), true);
  });

  it('round-trips every heater setpoint from 50F to 104F', async () => {
    await discover();
    for (let f = 50; f <= 104; f++) {
      cloud.state.setpoint = f;
      mock.timers.setTime(Date.now() + HOLD_MS);
      await poll();
      const c = pushed('Pool Heater', 'Thermostat', 'TargetTemperature');
      await write('Pool Heater', 'Thermostat', 'TargetTemperature', c as number);
      assert.equal(cloud.sent.at(-1)!.params.Temp, String(f));
    }
  });
});

describe('water temperature without a reading (#20)', () => {
  it('keeps the last real reading when the sensor reports -1', async () => {
    await discover();
    cloud.state.waterTemp = -1;
    await poll();
    assert.equal(await read('Pool Water Temperature', 'TemperatureSensor', 'CurrentTemperature'), 29.4);
    assert.equal(await read('Pool Heater', 'Thermostat', 'CurrentTemperature'), 29.5);
  });

  it('keeps it across a restart', async () => {
    await discover();
    const cached = platform.accessories as PlatformAccessory<AccessoryContext>[];
    cloud.state.waterTemp = -1;
    use();
    cached.forEach((a) => platform.configureAccessory(a));
    await discover();
    assert.equal(await read('Pool Water Temperature', 'TemperatureSensor', 'CurrentTemperature'), 29.4);
  });

  it('reports no reading rather than inventing one', async () => {
    cloud.state.waterTemp = -1;
    await discover();
    await assert.rejects(
      read('Pool Water Temperature', 'TemperatureSensor', 'CurrentTemperature'),
    );
  });
});

describe('waterTemperatureSensors setting (#20)', () => {
  const spa = '<Body-of-water><System-Id>7</System-Id><Name>Spa</Name><Type>BOW_SPA</Type></Body-of-water>';
  const pool = 'Pool Water Temperature';
  for (const [setting, expected] of [
    [undefined, [pool, 'Spa Water Temperature']],
    ['all', [pool, 'Spa Water Temperature']],
    ['pool', [pool]],
    ['none', []],
  ] as const) {
    it(`${setting ?? 'unset'} shows ${expected.length} sensor(s)`, async () => {
      cloud.msp = MSP
        .replace('<Name>Pool</Name>', '<Name>Pool</Name><Type>BOW_POOL</Type>')
        .replace('</Backyard>', `${spa}</Backyard>`);
      use({ waterTemperatureSensors: setting });
      await discover();
      const names = platform.accessories.map((a) => a.displayName);
      assert.deepEqual(names.filter((n) => n.endsWith('Water Temperature')), expected);
      assert.ok(names.includes('Pool Heater'));
    });
  }
});

describe('bad cloud responses', () => {
  it('keeps existing accessories when the config comes back empty', async () => {
    await discover();
    const before = platform.accessories.length;
    assert.equal(before, 6);
    cloud.msp = '<Response><MSPConfig><Backyard><Name>Home</Name></Backyard></MSPConfig></Response>';
    await assert.rejects(discover(), /without any pool or spa/);
    assert.equal(platform.accessories.length, before);
  });

  it('warns once per outage and reports recovery', async () => {
    await discover();
    cloud.telemetryDown = true;
    await assert.rejects(poll());
    await assert.rejects(poll());
    assert.equal(logs.filter((l) => l.startsWith('warn: OmniLogic: could not get')).length, 1);
    cloud.telemetryDown = false;
    await poll();
    assert.equal(logs.filter((l) => l.includes('up to date again')).length, 1);
  });

  it('never logs the user id', async () => {
    (platform.api as any).debug = true;
    await discover();
    assert.ok(logs.some((l) => l.includes('GetSiteList request')));
    assert.deepEqual(logs.filter((l) => l.includes('424242')), []);
  });
});

const relay = (name: string, fn: string) =>
  MSP.replace('<Name>Waterfall</Name>', `<Name>${name}</Name><Function>${fn}</Function>`);

describe('fire features (#31)', () => {
  it('leaves out a fire pit and says why', async () => {
    cloud.msp = relay('Patio', 'RLY_FIREPIT');
    await discover();
    assert.ok(!names().includes('Patio'));
    assert.match(logged('"Patio"').join(), /Equipment ID 5.*by its type.*Fire Features, Off Only/);
  });

  for (const [name, hidden] of [
    ['Fire Bowl', true], ['FirePit', true], ['Tiki torches', true], ['Fire_2', true],
    ['Firefly Lights', false], ['Waterfall', false],
  ] as const) {
    it(`${hidden ? 'leaves out' : 'keeps'} an accessory relay named ${name}`, async () => {
      cloud.msp = relay(name, 'RLY_ACCESSORY');
      await discover();
      assert.equal(names().includes(name), !hidden);
    });
  }

  it('covers pumps too', async () => {
    cloud.msp = MSP.replace('<Relay>', '<Pump><System-Id>8</System-Id><Name>Fire Bowl Pump</Name></Pump><Relay>');
    await discover();
    assert.ok(!names().includes('Fire Bowl Pump'));
  });

  const offOnly = async (name: string) => {
    cloud.state.relay = 1;
    await poll();
    await write(name, 'Switch', 'On', false);
    assert.deepEqual(cloud.sent.map((c) => c.params.IsOn), ['0']);
    cloud.state.relay = 0;
    await poll();
    await assert.rejects(write(name, 'Switch', 'On', true));
    assert.equal(cloud.sent.length, 1);
    assert.equal(await read(name, 'Switch', 'On'), false);
  };

  it('can show one that only turns off', async () => {
    cloud.msp = relay('Patio', 'RLY_FIREPIT');
    use({ showFireFeatures: true });
    await discover();
    await offOnly('Patio');
  });

  it('keeps a tile someone already has, as off-only', async () => {
    await discover();
    const before = platform.accessories.find((a) => a.displayName === 'Waterfall')!.UUID;
    cloud.msp = MSP.replace('</Name></Relay>', '</Name><Function>RLY_FIREPIT</Function></Relay>');
    restart();
    await discover();
    assert.equal(platform.accessories.find((a) => a.displayName === 'Waterfall')?.UUID, before);
    await offOnly('Waterfall');
  });

  it('can release a misleading name, never a fire pit', async () => {
    for (const [fn, shown] of [['RLY_ACCESSORY', true], ['RLY_FIREPIT', false]] as const) {
      freshHomebridge();
      cloud.msp = relay('Fire Truck Slide', fn);
      use({ notFireEquipmentIds: [5] });
      await discover();
      assert.equal(names().includes('Fire Truck Slide'), shown);
    }
    assert.equal(cloud.sent.length, 0);
  });
});

describe('controller limits (#32)', () => {
  const heater = (min: unknown, max: unknown, type = 'BOW_POOL') =>
    MSP.replace('<Name>Pool</Name>', `<Name>Pool</Name><Type>${type}</Type>`).replace(
      '<System-Id>3</System-Id>',
      `<System-Id>3</System-Id><Operation><Heater-Equipment/></Operation><Min-Settable-Water-Temp>${min}</Min-Settable-Water-Temp><Max-Settable-Water-Temp>${max}</Max-Settable-Water-Temp>`,
    );
  const target = () => characteristic('Pool Heater', 'Thermostat', 'TargetTemperature');
  const temps = () => cloud.sent.filter((c) => c.name === 'SetUIHeaterCmd').map((c) => +c.params.Temp);
  const setC = async (c: number) => {
    await (platform as any).handlers
      .get(platform.accessories.find((a) => a.displayName === 'Pool Heater')!.UUID)
      .handleTargetTempSet(c);
  };

  it('never sends a temperature outside them', async () => {
    cloud.msp = heater(60, 85);
    await discover();
    for (let c = 0; c <= 45; c += 0.5) await setC(c);
    assert.equal(Math.min(...temps()), 60);
    assert.equal(Math.max(...temps()), 85);
    assert.deepEqual([target().props.minValue, target().props.maxValue], [15.5, 29.5]);
  });

  for (const [config, type, min, max, expected] of [
    [{}, 'BOW_POOL', 50, 120, 104],
    [{ maxPoolTemperature: 88 }, 'BOW_POOL', 50, 104, 88],
    [{ maxPoolTemperature: 99 }, 'BOW_POOL', 50, 90, 90],
    [{ maxPoolTemperature: 30, temperatureUnits: 'C' }, 'BOW_POOL', 50, 104, 86],
    [{ maxPoolTemperature: 88 }, 'BOW_SPA', 50, 104, 104],
    [{ maxSpaTemperature: 100 }, 'BOW_SPA', 50, 104, 100],
    [{ maxPoolTemperature: 30 }, 'BOW_POOL', 50, 104, 104],
  ] as const) {
    it(`caps a ${type} at ${expected} with ${min}-${max} and ${JSON.stringify(config)}`, async () => {
      cloud.msp = heater(min, max, type);
      use(config);
      await discover();
      await setC(45);
      assert.deepEqual(temps(), [expected]);
    });
  }

  for (const [min, max] of [['', ''], ['x', 'y'], [90, 60], [10, 40]]) {
    it(`keeps 50-104 when the controller says "${min}"-"${max}"`, async () => {
      cloud.msp = heater(min, max);
      await discover();
      await setC(0);
      await setC(45);
      assert.deepEqual(temps(), [50, 104]);
      assert.equal(logged('no usable limits for Pool Heater').length, 1);
    });
  }

  it('lowers a setpoint above the limit before turning the heater on', async () => {
    use({ maxPoolTemperature: 85 });
    cloud.state.setpoint = 95;
    await discover();
    await write('Pool Heater', 'Thermostat', 'TargetHeatingCoolingState', 1);
    assert.deepEqual(
      cloud.sent.map((c) => c.params.Temp ?? c.params.Enabled),
      ['85', 'True'],
    );
  });

  it('narrows a restored tile without HomeKit warnings', async () => {
    cloud.state.setpoint = 104;
    await discover();
    const warnings: string[] = [];
    platform.accessories.forEach((a) =>
      (a as any)._associatedHAPAccessory.on('characteristic-warning', (w: any) => warnings.push(w.message)),
    );
    cloud.msp = heater(60, 85);
    restart();
    await discover();
    assert.equal(await read('Pool Heater', 'Thermostat', 'TargetTemperature'), 29.5);
    assert.deepEqual(warnings, []);
  });

  for (const [last, sent] of [[100, '90'], [10, '30'], [45, '45']] as const) {
    it(`turns on a 30-90% pump that last ran at ${last} at ${sent}`, async () => {
      cloud.msp = MSP.replace('</Filter>', '<Min-Pump-Speed>30</Min-Pump-Speed><Max-Pump-Speed>90</Max-Pump-Speed></Filter>');
      cloud.state.lastSpeed = last;
      await discover();
      await write('Filter Pump', 'Switch', 'On', true);
      assert.deepEqual(cloud.sent.map((c) => c.params.IsOn), [sent]);
    });
  }
});

describe('plain messages (#34)', () => {
  it('starts, polls and sums up what it added', async () => {
    await launch();
    assert.equal(logged('6 tiles in Apple Home').length, 1);
    const before = cloud.reads.length;
    mock.timers.tick(30_000);
    await settle();
    assert.deepEqual(cloud.reads.slice(before), ['GetTelemetryData']);
    assert.deepEqual(logs.filter((l) => /^(info|warn|error).*(BoW|MspSystemID|telemetry)/i.test(l)), []);
  });

  it('names equipment it cannot control yet', async () => {
    cloud.msp = MSP.replace('</Backyard>', '<Relay><System-Id>20</System-Id><Name>Yard Lamp</Name></Relay></Backyard>');
    await launch();
    assert.equal(logged('Relay "Yard Lamp" (Equipment ID 20)').length, 1);
  });

  it('points at the password only when Hayward rejects the login', async () => {
    for (const [loginStatus, loginError, about] of [
      [401, null, /Hayward rejected the login.*email and password/],
      [403, null, /refused the request \(HTTP 403\)/],
      [503, null, /has a problem \(HTTP 503\)/],
      [200, 'ECONNABORTED', /did not answer in time/],
      [200, 'EAI_AGAIN', /internet connection/],
    ] as const) {
      freshHomebridge();
      clearLogs();
      forgetSession();
      Object.assign(cloud, { loginStatus, loginError });
      // Shown even to people who turned the log off.
      use({ disableLogs: true });
      await launch();
      assert.equal(logs.length, 1, logs.join('\n'));
      assert.match(logs[0], about);
      assert.equal(logs[0].includes('password'), loginStatus === 401);
      hb.signalShutdown();
    }
  });

  it('says when the settings are empty, even with logs off', () => {
    makePlatform({ disableLogs: true, offTimers: [{ equipmentId: 1, minutes: 9999 }] });
    assert.ok(logs.some((l) => l.includes('ignoring a timer to turn something off')));
    makePlatform({ disableLogs: true, password: '' });
    assert.match(logs.join(), /enter your OmniLogic email and password/);
  });

  it('does not blame the account when Hayward refuses to answer', async () => {
    cloud.faults = [{ status: 200, data: status(5) }];
    await launch();
    assert.match(logs.join(), /Hayward refused to list your pools \(status 5\)/);
    assert.doesNotMatch(logs.join(), /has no pool controller/);
  });

  it('says when the account has no controller', async () => {
    cloud.faults = [{ status: 200, data: '<Response><Parameters/></Response>' }];
    await launch();
    assert.match(logs.join(), /has no pool controller/);
  });

  it('passes on why the controller refused, without private details', async () => {
    await discover();
    cloud.setReply = status(5, 'Pump is locked by me@example.com on site 1234567');
    await assert.rejects(write('Filter Pump', 'Switch', 'On', true));
    const [line] = logged('Filter Pump failed');
    assert.match(line, /status 5: Pump is locked by \(hidden\) on \(hidden\)\)/);
    assert.doesNotMatch(line, /example\.com|1234567/);
  });

  for (const code of [401, 403]) {
    it(`signs in again after HTTP ${code} and finishes the command`, async () => {
      await discover();
      cloud.faults = [{ status: code, data: '' }];
      await write('Waterfall', 'Switch', 'On', true);
      assert.equal(cloud.sent.length, 1);
    });
  }

  for (const code of [429, 503]) {
    it(`reports HTTP ${code} without claiming success`, async () => {
      await discover();
      cloud.faults = [{ status: code, data: '<html>busy</html>' }];
      await assert.rejects(write('Waterfall', 'Switch', 'On', true));
      assert.equal(await read('Waterfall', 'Switch', 'On'), false);
      assert.equal(logged(`HTTP ${code}`).length > 0, true);
    });
  }
});

describe('private details stay out of the log (#30)', () => {
  const secrets = ['SECRETTOKEN', 'me@example.com', 'hunter2pw', '424242', '7654321', '12 Elm Street', '555-0100', 'Smith Residence'];
  const shapes: [string, (s: string) => string][] = [
    ['parameter', (s) => `<Response><Parameters><Parameter name="Owner">${s}</Parameter></Parameters></Response>`],
    ['single quotes', (s) => `<Response><Parameter name='Token'>${s}</Parameter></Response>`],
    ['CDATA', (s) => `<Response><Parameter name="Owner"><![CDATA[${s}]]></Parameter></Response>`],
    ['escaped', (s) => `<Response><Parameter name="D">&lt;Site&gt;&lt;Address&gt;${s}&lt;/Address&gt;&lt;/Site&gt;</Parameter></Response>`],
    ['attribute', (s) => `<Response><Site address="${s}" Type="${s}"/></Response>`],
    ['known field', (s) => `<Response><Type>${s}</Type><Status>${s}</Status></Response>`],
    ['refusal', (s) => status(5, `Refused for ${s}`)],
    ['JSON', (s) => JSON.stringify({ token: s })],
    ['truncated', (s) => `<Response><Parameters><Parameter name="Owner">${s}`],
    ['HTML', (s) => `<html><body>${s}</body></html>`],
    ['plain text', (s) => s],
  ];
  for (const [shape, wrap] of shapes) {
    for (const code of [200, 500]) {
      it(`hides them in a ${shape} reply with HTTP ${code}`, async () => {
        cloud.token = 'SECRETTOKEN';
        use({ debug: true, password: 'hunter2pw' });
        await discover();
        for (const s of secrets) {
          cloud.faults = [{ status: code, data: wrap(s) }];
          await write('Waterfall', 'Switch', 'On', true).catch(() => undefined);
          cloud.faults = [{ status: code, data: wrap(s) }];
          await discover().catch(() => undefined);
        }
        const text = logs.join('\n');
        for (const s of secrets) assert.ok(!text.includes(s), `${s} was logged`);
      });
    }
  }

  it('does not log the site name or controller ID', async () => {
    await launch();
    assert.deepEqual(logged('Home"'), []);
    assert.deepEqual(logs.filter((l) => /\b9\b/.test(l)), []);
  });

  it('keeps what is needed to fix problems', () => {
    const out = describeXml(
      '<R><Relay systemId="5" relayState="1" newField="abc"/><Type>COLOR_LOGIC_UCL</Type><Parameter name="Status" dataType="int">6</Parameter></R>',
    );
    assert.match(out, /Relay systemId=5 relayState=1 newField=\(hidden\)/);
    assert.match(out, /Type: COLOR_LOGIC_UCL/);
    assert.match(out, /Parameter name=Status: 6/);
  });

  it('describes a 1 MB reply in under a second', () => {
    const big = `<R>${'<Relay systemId="5" relayState="1"/>'.repeat(29_000)}</R>`;
    assert.ok(big.length > 1_000_000);
    const start = performance.now();
    describeXml(big);
    assert.ok(performance.now() - start < 1000);
  });
});

describe('public text', () => {
  const readme = readFileSync('README.md', 'utf8');
  it('makes no claim the project cannot back up', () => {
    for (const file of ['README.md', 'config.schema.json', '.github/ISSUE_TEMPLATE/bug_report.yml']) {
      assert.doesNotMatch(
        readFileSync(file, 'utf8'),
        /homebridge-verified|unmaintained|safe to (share|use)/i,
        file,
      );
    }
  });

  it('lists the same settings in the README, the form and the schema', () => {
    const { schema, layout } = JSON.parse(readFileSync('config.schema.json', 'utf8'));
    const all = Object.keys(schema.properties).filter((k) => k !== 'name').sort();
    const documented = [...readme.matchAll(/^\| `(\w+)` \|/gm)].map((m) => m[1]).sort();
    assert.deepEqual(documented, all);
    for (const [, key, value] of readme.matchAll(/^\| `(\w+)` \| `([^`]+)` \|/gm)) {
      const standard = schema.properties[key].default;
      if (standard !== undefined) assert.equal(value.replace(/^\[\]$/, ''), String(standard), key);
    }
    const inForm = layout.flatMap((i: any) => i.items ?? i).map((i: any) => i.key ?? i).sort();
    // Still honoured in config.json, but hiding the log makes problems harder.
    // Spillover is offered on the page itself, only if the controller has it.
    assert.deepEqual(inForm, all.filter((k) => !['disableLogs', 'spilloverIds'].includes(k)));
  });

  it('uses plain words in the form', () => {
    const { schema } = JSON.parse(readFileSync('config.schema.json', 'utf8'));
    for (const p of Object.values<any>(schema.properties)) {
      assert.doesNotMatch(p.title, /expose|telemetry|username/i);
    }
  });

  it('quotes only messages that the plugin prints', () => {
    const source = readdirSync('src', { recursive: true })
      .filter((f) => String(f).endsWith('.ts'))
      .map((f) => readFileSync(path.join('src', String(f)), 'utf8'))
      .join('\n')
      .replace(/\$\{[^}]*\}/g, '...')
      .replace(/\\'/g, "'");
    const table = readFileSync('docs/troubleshooting.md', 'utf8').matchAll(/^\| (`.+?) \| /gm);
    const quotes = [...table].flatMap(([, cell]) => [...cell.matchAll(/`([^`]+)`/g)].map((m) => m[1]));
    assert.ok(quotes.length >= 8);
    for (const quote of quotes.filter((q) => q !== 'HTTP 5xx')) {
      assert.ok(source.includes(quote), quote);
    }
  });

  it('is found by what owners search for', () => {
    // The rule of the Homebridge UI (5.31.0, matchesPlugin in plugins.service.js):
    // every word has to begin a word of the name, the keywords or the description.
    const { name, description, keywords } = JSON.parse(readFileSync('package.json', 'utf8'));
    const words = [name, ...keywords, description].join(' ').toLowerCase().split(/\W+/);
    for (const search of [
      'omnilogic', 'hayward', 'pool', 'spa', 'swimming pool', 'hot tub', 'pool pump', 'pool heater',
      'pool lights', 'colorlogic', 'chlorinator',
    ]) {
      for (const term of search.split(' ')) {
        assert.ok(words.some((w: string) => w.startsWith(term)), search);
      }
    }
  });

  it('has no broken links between its pages', () => {
    const slug = (h: string) => h.toLowerCase().replace(/[^\w\s-]/g, '').trim().replace(/\s/g, '-');
    const pages = ['README.md', 'CONTRIBUTING.md', 'SECURITY.md', ...readdirSync('docs').map((f) => `docs/${f}`)];
    for (const page of pages) {
      const text = readFileSync(page, 'utf8');
      for (const [, a, b] of text.matchAll(/\]\(([^)\s]+)\)|^\[[^\]]+\]: (\S+)$/gm)) {
        const link = a ?? b;
        const own = link.replace('https://github.com/homebridge-plugins/homebridge-omnilogic-pool/blob/main/', '/');
        if (/^https?:/.test(own)) continue;
        const [file, anchor] = own.split('#');
        const target = file.startsWith('/') ? file.slice(1) : file ? path.join(path.dirname(page), file) : page;
        assert.ok(existsSync(target), `${page} links to ${link}`);
        if (anchor) {
          const heads = [...readFileSync(target, 'utf8').matchAll(/^#+ (.+)$/gm)].map((m) => slug(m[1]));
          assert.ok(heads.includes(anchor), `${page} links to ${link}`);
        }
      }
    }
  });
});
