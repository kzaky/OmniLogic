// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Khaled Zaky

import { COMMAND_TIMEOUT_MS, Deadline, deadlineIn } from '../settings';
import { isServiced } from '../safety';
import { checkAllowed, type Changes } from '../changes';
import { RefusedError } from '../errors';
import {
  BackyardTopology,
  buildTopology,
  deepFind,
  parseXml,
  statusById,
} from '../xml-utils';
import type { TelemetrySnapshot } from '../omnilogic-api';
import { KnownPart, compare, partsOf } from './identity';
import {
  GarbledError, LocalError, LocalLink, LocalParameter, ReadUse, Type, buildXml, within,
} from './protocol';

/** Both sources that name a version need 5.2, or say R05, for all of this. */
const MIN_FIRMWARE = 'R0502000';
/** A command needs a status this new: another device can get the address. */
const FRESH_MS = 2_000;
/** But an "off" has to work even when the controller doesn't answer questions. */
const OFF_FRESH_MS = 10 * 60_000;
const OFF_ASK_MS = 1_500;
/** How often to look whether a lower temperature arrived. */
const SETPOINT_TRIES = 4;
/** Without a checksum, read the whole description this often. */
const CONFIG_AGE_MS = 10 * 60_000;

/** A command went out, and no acknowledgement came back. */
export class UnconfirmedError extends LocalError {}

/** The device at the address must not be used. Trying again won't help. */
export class WrongControllerError extends LocalError {}

export interface Verified {
  ip: string;
  checksum: unknown;
  at: number;
  firmware: string;
}

const NO_SCHEDULE: LocalParameter[] = [
  { name: 'IsCountDownTimer', dataType: 'bool', value: 0 },
  { name: 'StartTimeHours', dataType: 'int', value: 0 },
  { name: 'StartTimeMinutes', dataType: 'int', value: 0 },
  { name: 'EndTimeHours', dataType: 'int', value: 0 },
  { name: 'EndTimeMinutes', dataType: 'int', value: 0 },
  { name: 'DaysActive', dataType: 'int', value: 0 },
  { name: 'Recurring', dataType: 'bool', value: 0 },
];

/**
 * Reads and controls the pool at the address, after making sure that it is the
 * right one. Knows nothing about Hayward's cloud or a login, so that it could
 * be used alone one day.
 */
export class LocalController {
  private checking: { startedAt: number; use: ReadUse; done: Promise<TelemetrySnapshot> } | null = null;
  private config: { node: any; parts: KnownPart[] } | null = null;
  private verified: Verified | null = null;
  snapshot: TelemetrySnapshot | null = null;
  /** A description from before this is too old, whatever its checksum. */
  private describedSince = 0;

  constructor(
    private readonly link: LocalLink,
    /** What the plugin already knows about the owner's pool. */
    private readonly known: () => KnownPart[],
    private readonly heard: (what: string, xml: string) => void = () => undefined,
  ) {}

  get firmware(): string | null {
    return this.verified?.firmware ?? null;
  }

  topology(mspSystemId: number): BackyardTopology {
    if (!this.verified || !this.config) throw new LocalError('The controller has not described your pool yet.');
    return buildTopology(mspSystemId, this.config.node);
  }

  /** The latest description of the pool, also while it has to be compared again. */
  get description(): any {
    return this.config?.node ?? null;
  }

  get isVerified(): boolean {
    return this.verified !== null;
  }

  /** What the plugin knows has changed, so compare again before any use. */
  forget(): void {
    this.verified = null;
  }

  /**
   * Read the status, and make sure that it comes from the owner's pool. A
   * command cuts this short, unless one is waiting for it.
   */
  check(deadline: Deadline): Promise<TelemetrySnapshot> {
    return (this.checking ?? this.begin({ isNeeded: false }, deadline)).done;
  }

  /** The same for a command. Commands sent together share one check. */
  private async checkFor(deadline: Deadline, since = -Infinity): Promise<void> {
    const wait = (done: Promise<unknown>) =>
      within(done, Math.max(0, deadline.at - Date.now()), () =>
        new LocalError('The controller did not answer in time on your home network.'));
    const isEnough = (c: { startedAt: number }) => c.startedAt >= since;
    const earlier = this.checking;
    if (earlier) {
      const wasNeeded = earlier.use.isNeeded;
      earlier.use.isNeeded = true;
      try {
        await wait(earlier.done);
        if (isEnough(earlier)) return;
      } catch (err) {
        // One from the background can have been cut short already.
        if (isEnough(earlier) && (wasNeeded || err instanceof WrongControllerError)) throw err;
      }
    }
    const now = this.checking;
    // It has its own time limit, because others can be waiting for it too.
    await wait((now && isEnough(now)
      ? now
      : this.begin({ isNeeded: true }, deadlineIn(COMMAND_TIMEOUT_MS))).done);
  }

  private begin(use: ReadUse, deadline: Deadline) {
    const done = this.readAll(use, deadline).finally(() => {
      if (this.checking === mine) this.checking = null;
    });
    // Everyone waiting for it can have given up.
    done.catch(() => undefined);
    const mine = { startedAt: Date.now(), use, done };
    this.checking = mine;
    return mine;
  }

  private async readAll(use: ReadUse, deadline: Deadline): Promise<TelemetrySnapshot> {
    try {
      const { snap, firmware, checksum } = await this.readStatus(deadline, use);
      const { verified } = this;
      const isSame =
        verified !== null &&
        verified.ip === this.link.ip &&
        verified.firmware === firmware &&
        (checksum === undefined
          ? Date.now() - verified.at < CONFIG_AGE_MS
          : checksum === verified.checksum);
      if (!isSame) this.verified = null;
      if (!isSame || verified.at < this.describedSince) await this.verify(deadline, use, firmware, checksum);
      this.snapshot = snap;
      return snap;
    } catch (err) {
      if (err instanceof WrongControllerError) this.verified = null;
      throw err;
    }
  }

  private async readStatus(deadline: Deadline, use: ReadUse) {
    const xml = await this.link.read(Type.requestTelemetry, buildXml('RequestTelemetryData'), Type.telemetry, deadline, use);
    this.heard('RequestTelemetryData', xml);
    const status = parse(xml, 'STATUS');
    const byId = statusById(status);
    const yard = status?.Backyard;
    // The sources give the controller ID 0 here. Hayward's cloud gives it the
    // site's number, so don't count on either.
    if (!yard || byId.size < 2) throw new GarbledError();
    const firmware = String(yard['@_mspVersion'] ?? '');
    if (!/^R\d{7}$/.test(firmware)) {
      throw new WrongControllerError('The controller did not say which firmware it has.');
    }
    if (firmware < MIN_FIRMWARE) {
      throw new WrongControllerError(`The controller has firmware ${firmware}, and this needs ${MIN_FIRMWARE} or newer.`);
    }
    const snap: TelemetrySnapshot = { timestamp: Date.now(), byId, raw: status, fromHome: true };
    return { snap, firmware, checksum: yard['@_ConfigChksum'] as unknown };
  }

  private async verify(deadline: Deadline, use: ReadUse, firmware: string, checksum: unknown): Promise<void> {
    const at = Date.now();
    const xml = await this.link.read(Type.requestConfiguration, buildXml('RequestConfiguration'), Type.configuration, deadline, use);
    this.heard('RequestConfiguration', xml);
    const node = parse(xml, 'MSPConfig');
    const topology = buildTopology(0, node);
    if (!topology.bows.length) throw new GarbledError();
    const parts = partsOf(topology);
    const result = compare(this.known(), parts);
    if (result === 'unknown') {
      throw new WrongControllerError('The plugin has to load your pool from Hayward once before it can recognize your controller.');
    }
    if (result === 'different') {
      throw new WrongControllerError('The controller at the address in your settings has other equipment than your pool. If you changed or renamed equipment, restart Homebridge while Hayward can be reached.');
    }
    this.config = { node, parts };
    this.verified = { ip: this.link.ip!, checksum, at, firmware };
  }

  private isKnown(ms: number): boolean {
    const age = this.snapshot ? Date.now() - this.snapshot.timestamp : Infinity;
    return this.verified !== null && age >= 0 && age < ms;
  }

  /** What the owner lets the plugin send. */
  changes: Changes = 'all';

  /** Everything that has to be true before a command may be sent. */
  private async prepare(deadline: Deadline, isOff: boolean): Promise<string> {
    checkAllowed(this.changes, isOff);
    if (!this.isKnown(FRESH_MS)) {
      const mayGoOn = isOff && this.isKnown(OFF_FRESH_MS);
      const until = mayGoOn ? Math.min(deadline.at, Date.now() + OFF_ASK_MS) : deadline.at;
      await this.checkFor({ at: until }).catch((err) => {
        if (!mayGoOn || err instanceof WrongControllerError) throw err;
      });
    }
    // The controller acknowledges a message even if it then ignores it, so it
    // can't be left to refuse this itself.
    if (!isOff && isServiced(this.snapshot)) {
      throw new RefusedError('The controller is in service or configuration mode, so someone may be working on the equipment.');
    }
    if (!this.verified) throw new LocalError('The plugin is still comparing the controller with your pool.');
    return this.verified.ip;
  }

  /**
   * Send a command the controller has to acknowledge. That proves the message
   * arrived, not that the equipment did it; only the next status shows that.
   *
   * It may be sent several times under one message number. No source says that
   * the controller ignores repeats. It doesn't matter here, because every
   * command sets a state, such as "on" or "82°F", and none toggles one.
   */
  private async command(
    type: number, name: string, parameters: LocalParameter[], deadline: Deadline, isOff: boolean, ip?: string,
  ): Promise<void> {
    checkAllowed(this.changes, isOff);
    ip ??= await this.prepare(deadline, isOff);
    try {
      await this.link.command(type, buildXml(name, parameters), deadline, isOff, ip);
    } catch (err) {
      if (!(err instanceof LocalError) || !err.sent) throw err;
      throw new UnconfirmedError('The controller did not confirm the command on your home network, so it may not have happened.', true);
    }
  }

  /**
   * An acknowledgement doesn't show that a lower temperature arrived, so read it
   * back before the heater is turned on.
   */
  async setHeaterEnable(bowId: number, heaterId: number, enabled: boolean, deadline: Deadline, maxF?: number): Promise<void> {
    checkAllowed(this.changes, !enabled);
    if (enabled && maxF !== undefined) await this.waitForSetpoint(heaterId, maxF, deadline);
    await this.command(Type.setHeaterEnabled, 'SetHeaterEnable', [
      { name: 'poolId', dataType: 'int', value: bowId },
      { name: 'HeaterID', dataType: 'int', value: heaterId, alias: 'EquipmentID' },
      { name: 'Enabled', dataType: 'bool', value: enabled, alias: 'Data' },
    ], deadline, !enabled);
  }

  private async waitForSetpoint(heaterId: number, maxF: number, deadline: Deadline): Promise<void> {
    for (let tries = 1; ; tries++) {
      await this.checkFor(deadline, Date.now());
      const setF = Number(this.snapshot?.byId.get(heaterId)?.['@_Current-Set-Point']);
      if (setF > 0 && setF <= maxF) return;
      if (tries >= SETPOINT_TRIES) {
        throw new RefusedError(`The controller has not confirmed a temperature of ${maxF}°F or less, so the heater was not turned on.`);
      }
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
  }

  setHeaterSetpoint(bowId: number, heaterId: number, temperatureF: number, deadline: Deadline): Promise<void> {
    return this.command(Type.setHeater, 'SetUIHeaterCmd', [
      { name: 'poolId', dataType: 'int', value: bowId },
      { name: 'HeaterID', dataType: 'int', value: heaterId, alias: 'EquipmentID' },
      { name: 'Temp', dataType: 'int', value: Math.round(temperatureF), unit: 'F', alias: 'Data' },
    ], deadline, false);
  }

  async setEquipmentState(bowId: number, equipmentId: number, value: number, deadline: Deadline): Promise<void> {
    // Only the description says what this is, so it has to be there first.
    const ip = await this.prepare(deadline, value === 0);
    if (this.config?.parts.some((p) => p.kind === 'chlorinator' && p.id === equipmentId)) {
      return this.turnChlorinatorOff(bowId, value, deadline, ip);
    }
    await this.command(Type.setEquipment, 'SetUIEquipmentCmd', [
      { name: 'poolId', dataType: 'int', value: bowId },
      { name: 'equipmentId', dataType: 'int', value: equipmentId },
      { name: 'isOn', dataType: 'int', value, alias: 'Data' },
      ...NO_SCHEDULE,
    ], deadline, value === 0, ip);
  }

  /**
   * It has a command of its own, for the one at this pool or spa. Both sources
   * have it, but only one names the second parameter "Enabled".
   */
  private async turnChlorinatorOff(bowId: number, value: number, deadline: Deadline, ip: string): Promise<void> {
    if (value !== 0) {
      throw new RefusedError('The plugin can only turn a chlorinator off over your home network, not on. Try again when Hayward can be reached.');
    }
    await this.command(Type.setChlorinatorEnabled, 'SetCHLOREnable', [
      { name: 'poolId', dataType: 'int', value: bowId },
      { name: 'Enabled', dataType: 'bool', value: false, alias: 'Data' },
    ], deadline, true, ip);
  }

  /** Both sources have this command. Turning it on moves a valve, so not here. */
  async setSpillover(bowId: number, speed: number, deadline: Deadline): Promise<void> {
    if (speed !== 0) {
      throw new RefusedError('The plugin can only turn spillover off over your home network, not on. Try again when Hayward can be reached.');
    }
    await this.command(Type.setSpillover, 'SetUISpilloverCmd', [
      { name: 'poolId', dataType: 'int', value: bowId },
      { name: 'Speed', dataType: 'int', value: 0 },
      ...NO_SCHEDULE,
    ], deadline, true);
  }

  /**
   * `allow` sees the pool as it is right now, and throws to stop it. No source
   * says that the checksum also covers themes, so "on" always reads them again.
   */
  async runTheme(themeId: number, on: boolean, deadline: Deadline, allow: () => void): Promise<void> {
    checkAllowed(this.changes, !on);
    if (on) {
      this.describedSince = Date.now();
      await this.checkFor(deadline, this.describedSince);
    }
    const ip = await this.prepare(deadline, !on);
    if (on) allow();
    await this.command(Type.runGroup, 'RunGroupCmd', [
      { name: 'GroupID', dataType: 'int', value: themeId },
      { name: 'Data', dataType: 'int', value: on },
      ...NO_SCHEDULE,
    ], deadline, !on, ip);
  }

  /** The same command for every light: no source knows a V2 one here. */
  setLightShow(
    bowId: number,
    lightId: number,
    look: { show: number; speed: number; brightness: number },
    deadline: Deadline,
  ): Promise<void> {
    return this.command(Type.setLightShow, 'SetStandAloneLightShow', [
      { name: 'poolId', dataType: 'int', value: bowId },
      { name: 'LightID', dataType: 'int', value: lightId, alias: 'equipment_id' },
      { name: 'Show', dataType: 'byte', value: look.show },
      { name: 'Speed', dataType: 'byte', value: look.speed },
      { name: 'Brightness', dataType: 'byte', value: look.brightness },
      { name: 'Reserved', dataType: 'byte', value: 0 },
      ...NO_SCHEDULE,
    ], deadline, false);
  }
}

function parse(xml: string, root: string): any {
  let node: any;
  try {
    node = deepFind(parseXml(xml), root);
  } catch {
    // Said below.
  }
  if (!node || typeof node !== 'object') throw new GarbledError();
  return node;
}
