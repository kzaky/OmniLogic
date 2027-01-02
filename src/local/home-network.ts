// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Khaled Zaky

import { Logger } from 'homebridge';
import type { Changes } from '../changes';
import { BreakError, ControllerOfflineError, HaywardError, RefusedError, SignInError, UNREADABLE } from '../errors';
import { describeXml, maskSecrets } from '../log-privacy';
import type { OmniLogicApi, TelemetrySnapshot } from '../omnilogic-api';
import type { PoolApi } from '../pool-api';
import { NotHereError } from '../pool-api';
import { COMMAND_TIMEOUT_MS, Deadline, deadlineIn } from '../settings';
import { isSpillingOver, isValveTurning } from '../spillover';
import { disagree, isWindingDown, saysAnyOn, saysOn } from '../status';
import { AccessoryContext } from '../types';
import { BackyardTopology, buildTopology } from '../xml-utils';
import { HOLD_MS } from '../accessories/optimistic-value';
import { LocalController, UnconfirmedError, WrongControllerError } from './controller';
import { KnownPart, mostCommonSite, partsOf, partsOfTiles } from './identity';
import { InterruptedError, LocalError, LocalLink } from './protocol';
import type { Theme, ThemeBook } from './themes';

const STILL_STOPPING = 'Something it turns on is still being turned off. Try again in a moment.';
const HOME_READ_MS = 10_000;
/** An "off" also goes the other way when this much time is left. */
const RESERVE_MS = 3_500;
/** Too little time left to try anything else. */
const TOO_LATE_MS = 500;
/** This many failures in a row before Hayward counts as down. */
const OUTAGES = 2;
/** Failures closer together than this are one and the same. */
const OUTAGE_GAP_MS = 4_000;
/** Asked to stay away this long, there won't be a second failure to count soon. */
const LONG_WAIT_MS = 60_000;
/** During such a wait, the controller is tried again this often. */
const BREAK_RETRY_MS = 30_000;
const MAX_CHECK_GAP_MS = 10 * 60_000;
/** Both can be a moment behind, so this long before saying that they differ. */
const DIFFERENT_MS = 3 * 60_000;
const DIFFERENT_READINGS = 3;
/** Two statuses further apart than this can't be compared. */
const TOGETHER_MS = 60_000;
const DAY_MS = 24 * 60 * 60_000;
const PROBE_GAP_MS = 60_000;
const MAX_PROBE_GAP_MS = 5 * 60_000;
const RELAPSE_MS = 15 * 60_000;
/** When to look whether an "off" worked, each counted from the last. */
const LOOK_AFTER_MS = [5_000, 15_000, 40_000, 60_000];
/** After sending "off" again, to end the watch as soon as it worked. */
const CONFIRM_MS = 2_000;
/** An "on" without an answer can still arrive this much later. */
const LATE_ON_MS = 2 * 60_000;
/** The controller ignores messages for 12 to 22 s after a theme starts. */
const QUIET_MS = 22_000;
/** How long a theme's "off" may go on once something newer is waiting. */
const THEME_OFF_PATIENCE_MS = 1_500;

export interface HomeNetworkOptions {
  cloud: OmniLogicApi;
  address: string;
  port: number;
  log: Logger;
  debug: boolean;
  /** Saved tiles that belong to this account. */
  tiles(): AccessoryContext[];
  /** For what the owner has to see even with logs off. */
  realLog: Logger;
  /** Only for an owner who chose a theme. */
  themes?: ThemeBook;
  /** Something new was read there. */
  onRead(): void;
}

/**
 * Hayward's cloud first, and the controller on the home network when Hayward
 * can't be reached. Tiles use this like the cloud alone.
 * Reading at home runs beside the cloud and is never waited for while Hayward
 * works, so an address that is wrong changes nothing.
 */
export class HomeNetwork implements PoolApi {
  readonly cloud: OmniLogicApi;
  private readonly link: LocalLink;
  private readonly controller: LocalController;
  private route: 'cloud' | 'home' = 'cloud';
  private site: number | null = null;
  /** The pool as Hayward described it. Better proof than saved tiles. */
  private fromCloud: KnownPart[] | null = null;
  private savedTiles: KnownPart[] | null = null;

  private outages = 0;
  private lastOutage = -Infinity;
  private returnedAt = -Infinity;
  private neededAnswers = 2;
  private answers = 0;
  private probing = false;
  private probeFailures = 0;
  private probeNotBefore = 0;
  /** Hayward asked not to be asked before this. */
  private stayAwayUntil = 0;
  private homeFailures = 0;

  private isReady = false;
  /** It was the owner's pool at least once since the start. */
  private wasReady = false;
  private checking = false;
  private checkFailures = 0;
  private checkedAt = -Infinity;
  private checkNotBefore = 0;
  private saidState = '';
  private readonly saidAt = new Map<string, number>();
  private saidLogin = false;
  private cloudSnap: TelemetrySnapshot | null = null;
  private compared: TelemetrySnapshot | null = null;
  private different: { since: number; readings: number } | null = null;
  private saidDifference = false;
  /** Only ever set by a theme. */
  private quietUntil = 0;
  private themeLooks: NodeJS.Timeout[] = [];
  private readThemes: { from: unknown; themes: Theme[] | null } | null = null;

  constructor(private readonly options: HomeNetworkOptions) {
    this.cloud = options.cloud;
    this.link = new LocalLink(options.address, options.port);
    this.controller = new LocalController(
      this.link,
      () => this.fromCloud ?? this.saved(),
      (what, xml) => {
        this.remember(`${what} at home: ok`);
        if (options.debug) {
          const text = maskSecrets(describeXml(xml), [options.address, this.site]);
          options.log.info(`OmniLogic ${what} answer from your home network:\n${text}`);
        }
      },
    );
  }

  get recent(): string[] {
    return this.cloud.recent;
  }

  get homeSnapshot(): TelemetrySnapshot | null {
    return this.controller.snapshot;
  }

  /** Whether the controller itself can be asked, so Hayward proves nothing. */
  get isReliable(): boolean {
    return this.isReady;
  }

  get isHome(): boolean {
    return this.route === 'home';
  }

  private isStopped = false;

  stop(): void {
    this.isStopped = true;
    this.cloud.stop();
    this.link.stop();
    for (const off of this.offs) this.drop(off);
    this.themeLooks.forEach(clearTimeout);
  }

  // ----- reading -----------------------------------------------------------

  async getSites(): Promise<number[]> {
    this.quietly(() => {
      this.site ??= mostCommonSite(this.options.tiles());
      this.saved();
    });
    this.checkSoon();
    if (this.route === 'home') {
      void this.probe();
      return [this.site!];
    }
    if (this.isOnBreak && this.site !== null) {
      await this.readDuringBreak();
      return [this.site];
    }
    try {
      const sites = await this.cloud.getSites();
      this.cloudAnswered();
      return sites;
    } catch (err) {
      const isDown = this.isDown(err);
      if (this.site === null) throw err;
      if (isDown) this.goHome('Hayward can\'t be reached');
      else if (this.isOnBreak) await this.readDuringBreak();
      else throw err;
      return [this.site];
    }
  }

  async getMspConfig(mspSystemId: number): Promise<BackyardTopology> {
    this.site = mspSystemId;
    if (this.route === 'home') return this.controller.topology(mspSystemId);
    try {
      const topology = await this.cloud.getMspConfig(mspSystemId);
      this.cloudAnswered();
      this.quietly(() => {
        // Compare again, now with what Hayward says.
        this.isReady = false;
        this.checkNotBefore = 0;
        this.fromCloud = partsOf(topology);
        this.controller.forget();
      });
      return topology;
    } catch (err) {
      this.isDown(err);
      if (!this.isOnBreak) throw err;
      await this.readDuringBreak();
      return this.controller.topology(mspSystemId);
    }
  }

  async getTelemetry(mspSystemId: number): Promise<TelemetrySnapshot> {
    this.checkSoon();
    if (this.route === 'home') {
      void this.probe();
      return this.readHome();
    }
    if (this.isOnBreak) return this.readDuringBreak();
    try {
      const snap = await this.cloud.getTelemetry(mspSystemId);
      this.cloudAnswered();
      this.cloudSnap = snap;
      this.quietly(() => this.compareRoutes());
      return snap;
    } catch (err) {
      const isDown = this.isDown(err);
      if (this.isOnBreak) return this.readDuringBreak();
      if (!isDown) throw err;
      try {
        const snap = await this.controller.check(deadlineIn(HOME_READ_MS));
        this.goHome(
          err instanceof ControllerOfflineError ? 'Hayward shows your controller as offline' : 'Hayward can\'t be reached',
        );
        this.tell();
        return snap;
      } catch {
        this.isReady = false;
        throw err;
      }
    }
  }

  async getAlarmCount(mspSystemId: number): Promise<number> {
    if (this.route === 'home') {
      throw new NotHereError('Alarms only come from Hayward, which can\'t be reached now.');
    }
    return this.cloud.getAlarmCount(mspSystemId);
  }

  /** Hayward is down and said for how long. */
  private get isOnBreak(): boolean {
    return Date.now() < this.stayAwayUntil;
  }

  /**
   * The controller instead of Hayward, or a failure that is worth another try
   * soon. Hayward's own wait must not keep the plugin from looking at home.
   */
  private async readDuringBreak(): Promise<TelemetrySnapshot> {
    try {
      const snap = await this.controller.check(deadlineIn(HOME_READ_MS));
      this.isReady = this.wasReady = true;
      this.goHome('Hayward is down and asked for a longer break');
      this.tell();
      return snap;
    } catch (err: any) {
      this.isReady = false;
      const why = err instanceof HaywardError ? err.message : 'Something went wrong in the plugin.';
      throw new BreakError(
        `Hayward is down and asked for a longer break, and the controller can't be used on your home network. ${why}`,
        BREAK_RETRY_MS,
        this.stayAwayUntil,
      );
    }
  }

  private async readHome(): Promise<TelemetrySnapshot> {
    const { snapshot } = this.controller;
    // It keeps its own time, so tiles still notice when it gets too old.
    if (snapshot && this.isQuiet) return snapshot;
    try {
      const snap = await this.controller.check(deadlineIn(HOME_READ_MS));
      this.homeFailures = 0;
      this.isReady = this.wasReady = true;
      this.tell();
      return snap;
    } catch (err: any) {
      if (err instanceof InterruptedError && snapshot) return snapshot;
      this.homeFailures += 1;
      if (this.homeFailures >= 3 || err instanceof WrongControllerError) {
        this.isReady = false;
        this.leaveHome(`the controller can't be used on your home network either. ${err.message}`, 'warn');
      }
      throw err;
    }
  }

  /** Extra work beside the cloud. A mistake in it must not cost a tile. */
  private quietly(run: () => void): void {
    try {
      run();
    } catch (err: any) {
      this.isReady = false;
      this.options.log.debug('OmniLogic: a problem in the home network part.', err?.name);
    }
  }

  // ----- which way ---------------------------------------------------------

  private cloudAnswered(): void {
    this.outages = 0;
    if (this.isOnBreak) this.stayAwayUntil = this.probeNotBefore = 0;
    this.saidLogin = false;
  }

  /** Count a failure. True once Hayward is down and the home network works. */
  private isDown(err: unknown, isCommand = false): boolean {
    // A refusal, or being too busy, says nothing about the failures before it.
    if (!(err instanceof HaywardError) || !err.outage) return false;
    if (Date.now() - this.lastOutage >= OUTAGE_GAP_MS) {
      this.outages += 1;
      this.lastOutage = Date.now();
      this.checkSoon(true);
    }
    // One refused command says too little to stay away for up to an hour.
    if (!isCommand && err.wasAsked && (err.retryInMs ?? 0) >= LONG_WAIT_MS) {
      this.outages = Math.max(this.outages, OUTAGES);
      this.stayAwayUntil = Date.now() + err.retryInMs!;
    }
    return this.outages >= OUTAGES && this.isReady;
  }

  /**
   * Hayward can go on sending an old status with a new time when the controller
   * isn't connected to it. That is only worth a line in the log: nobody knows
   * yet whether the two always write the same thing in the same way.
   */
  private compareRoutes(): void {
    const { cloudSnap } = this;
    const home = this.controller.snapshot;
    if (this.saidDifference || this.route === 'home' || !this.isReady) return;
    if (!cloudSnap || !home || cloudSnap === this.compared) return;
    if (Math.abs(cloudSnap.timestamp - home.timestamp) > TOGETHER_MS) return;
    this.compared = cloudSnap;
    if (!disagree(cloudSnap.byId, home.byId)) {
      this.different = null;
      return;
    }
    this.different ??= { since: Date.now(), readings: 0 };
    this.different.readings += 1;
    if (this.different.readings < DIFFERENT_READINGS || Date.now() - this.different.since < DIFFERENT_MS) return;
    this.saidDifference = true;
    this.options.log.warn(
      'OmniLogic: for some minutes, Hayward has shown something else than the controller on your home network. The plugin goes on using Hayward, so tiles can be out of date. Check whether the OmniLogic app shows your controller as online.',
    );
  }

  private goHome(why: string): void {
    if (this.route === 'home') return;
    this.route = 'home';
    this.different = null;
    this.homeFailures = 0;
    this.answers = 0;
    this.probeFailures = 0;
    this.probeNotBefore = Math.max(Date.now() + PROBE_GAP_MS, this.stayAwayUntil);
    // It just came back and failed again, so be slower to believe it.
    this.neededAnswers =
      Date.now() - this.returnedAt < RELAPSE_MS ? Math.min(this.neededAnswers * 2, 8) : 2;
    this.options.log.warn(
      `OmniLogic: ${why}, so the plugin now controls your pool over your home network.`,
    );
  }

  private leaveHome(why: string, level: 'info' | 'warn' = 'info'): void {
    if (this.route === 'cloud') return;
    this.route = 'cloud';
    this.options.log[level](`OmniLogic: the plugin uses Hayward again: ${why}`);
  }

  /** Ask Hayward now and then whether it is back. Never waited for. */
  private async probe(): Promise<void> {
    if (this.probing || this.site === null || Date.now() < this.probeNotBefore) return;
    this.probing = true;
    let wait = PROBE_GAP_MS;
    try {
      const snap = await this.cloud.getTelemetry(this.site);
      this.saidLogin = false;
      // It can show an old status for a while, or for hours.
      const home = this.isQuiet
        ? null
        : await this.controller.check(deadlineIn(HOME_READ_MS)).catch(() => null);
      if (home) this.answers = disagree(snap.byId, home.byId) ? 0 : this.answers + 1;
    } catch (err: any) {
      this.answers = 0;
      this.probeFailures += 1;
      wait = Math.min(PROBE_GAP_MS * 2 ** (this.probeFailures - 1), MAX_PROBE_GAP_MS);
      // The pool works at home, but the owner still has to know.
      if (err instanceof SignInError && !err.outage && !this.saidLogin) {
        this.saidLogin = true;
        this.options.realLog.warn(`OmniLogic: ${err.message} Until then, the plugin keeps using your home network.`);
      }
      wait = Math.max(wait, err?.retryInMs ?? 0);
    } finally {
      this.probing = false;
    }
    this.probeNotBefore = Date.now() + wait;
    if (this.answers < this.neededAnswers || this.route === 'cloud') return;
    this.outages = 0;
    this.returnedAt = Date.now();
    this.leaveHome('it answers again.');
  }

  // ----- looking at the home network in the background ----------------------

  private checkSoon(isUrgent = false): void {
    const now = Date.now();
    if (this.checking || this.route === 'home' || this.isQuiet) return;
    if (isUrgent ? now - this.checkedAt < OUTAGE_GAP_MS : now < this.checkNotBefore) return;
    void this.checkHome();
  }

  private async checkHome(): Promise<void> {
    this.checking = true;
    this.checkedAt = Date.now();
    try {
      await this.controller.check(deadlineIn(HOME_READ_MS));
      this.isReady = this.wasReady = true;
      this.checkFailures = 0;
      this.checkNotBefore = 0;
      this.compareRoutes();
      this.sayState(
        'ok',
        `the controller also answers on your home network (firmware ${this.controller.firmware}). The plugin uses that when Hayward can't be reached.`,
      );
      this.tell();
    } catch (err: any) {
      if (err instanceof InterruptedError) return;
      this.isReady = false;
      this.checkFailures += 1;
      this.checkNotBefore = Date.now() + Math.min(30_000 * 2 ** (this.checkFailures - 1), MAX_CHECK_GAP_MS);
      this.options.log.debug('OmniLogic: the home network check failed.', String(err?.message));
      if (err instanceof WrongControllerError || this.checkFailures >= 2) {
        const why = err instanceof HaywardError ? err.message : 'Something went wrong in the plugin.';
        this.sayState('bad', `the controller address in your settings can't be used, so the plugin only has Hayward's cloud. ${why}`);
      }
    } finally {
      this.checking = false;
    }
  }

  /** One line for each time this changes, and at most one a day of each kind. */
  private sayState(state: 'ok' | 'bad', text: string): void {
    if (this.saidState === state) return;
    this.saidState = state;
    if (Date.now() - (this.saidAt.get(state) ?? -Infinity) < DAY_MS) return;
    this.saidAt.set(state, Date.now());
    this.options.log[state === 'ok' ? 'info' : 'warn'](`OmniLogic: ${text}`);
  }

  private tell(): void {
    this.forgetTurnedOn();
    try {
      this.options.onRead();
    } catch (err: any) {
      this.options.log.error('OmniLogic: could not use a status from your home network:', err.message);
    }
  }

  private saved(): KnownPart[] {
    if (!this.savedTiles?.length) {
      this.savedTiles = partsOfTiles(this.options.tiles().filter((t) => t.mspSystemId === this.site));
    }
    return this.savedTiles;
  }

  private remember(line: string): void {
    this.recent.push(line);
    if (this.recent.length > 15) this.recent.shift();
  }

  // ----- commands ----------------------------------------------------------

  setHeaterEnable(
    msp: number, bow: number, heater: number, enabled: boolean, deadline = deadlineIn(COMMAND_TIMEOUT_MS), maxF?: number,
  ): Promise<void> {
    return this.command(msp, about(heater), !enabled, deadline,
      (d) => this.cloud.setHeaterEnable(msp, bow, heater, enabled, d),
      (d) => this.controller.setHeaterEnable(bow, heater, enabled, d, maxF));
  }

  /** Say so before the first step. Call the result once the "on" is sent or has failed. */
  expectOn(id: number): () => void {
    const on = { id };
    this.comingOn.add(on);
    return () => this.comingOn.delete(on);
  }

  setHeaterSetpoint(msp: number, bow: number, heater: number, temperature: number, deadline = deadlineIn(COMMAND_TIMEOUT_MS)): Promise<void> {
    // This doesn't turn it on, so it changes nothing about an earlier "off".
    return this.command(msp, { ...about(heater), touches: [] }, false, deadline,
      (d) => this.cloud.setHeaterSetpoint(msp, bow, heater, temperature, d),
      (d) => this.controller.setHeaterSetpoint(bow, heater, temperature, d));
  }

  setEquipmentState(msp: number, bow: number, equipment: number, value: number, deadline = deadlineIn(COMMAND_TIMEOUT_MS)): Promise<void> {
    return this.command(msp, about(equipment), value === 0, deadline,
      (d) => this.cloud.setEquipmentState(msp, bow, equipment, value, d),
      (d) => this.controller.setEquipmentState(bow, equipment, value, d));
  }

  setLightShow(
    msp: number, bow: number, light: number,
    look: { show: number; speed: number; brightness: number; v2: boolean },
    deadline = deadlineIn(COMMAND_TIMEOUT_MS),
  ): Promise<void> {
    return this.command(msp, about(light), false, deadline,
      (d) => this.cloud.setLightShow(msp, bow, light, look, d),
      (d) => this.controller.setLightShow(bow, light, look, d));
  }

  setSpillover(msp: number, bow: number, speed: number, deadline = deadlineIn(COMMAND_TIMEOUT_MS), pumpId?: number): Promise<void> {
    return this.command(msp, aboutSpillover(bow, pumpId), speed === 0, deadline,
      (d) => this.cloud.setSpillover(msp, bow, speed, d),
      (d) => this.controller.setSpillover(bow, speed, d));
  }

  /**
   * One command on one route. An "on" goes to the other route only if it
   * certainly wasn't sent. An "off" is worth sending twice.
   */
  private async command(
    msp: number,
    target: Target,
    isOff: boolean,
    deadline: Deadline,
    byCloud: Send,
    atHome: Send,
  ): Promise<void> {
    // A tile from another pool must never reach this controller.
    if (msp !== this.site) return byCloud(deadline);
    const viaCloud: Send = async (d) => {
      try {
        await byCloud(d);
        this.cloudAnswered();
      } catch (err) {
        // One that was cut off here says nothing about Hayward.
        if (d.at) this.isDown(err, true);
        throw err;
      }
    };
    if (!isOff) return this.turnOn(target.touches, deadline, (d) => this.sendOn(d, viaCloud, atHome));
    await this.turnOff(target, atHome, deadline, (d, again) => this.sendOff(d, again, viaCloud, atHome));
  }

  private async sendOn(deadline: Deadline, viaCloud: Send, atHome: Send): Promise<void> {
    if (this.route === 'home') return atHome(deadline);
    const wasReady = this.isReady;
    try {
      await viaCloud(deadline);
    } catch (err) {
      const isDown = this.outages >= OUTAGES && this.isReady;
      const wasSent = !(err instanceof HaywardError) || err.outage !== 'not sent';
      if (!wasReady || !isDown || wasSent || deadline.at - Date.now() <= TOO_LATE_MS) throw err;
      await atHome(deadline);
      this.sayDetour();
    }
  }

  /** `again` is the time limit for a second copy, which a newer "on" stops. */
  private async sendOff(deadline: Deadline, again: Deadline, viaCloud: Send, atHome: Send): Promise<void> {
    if (this.route === 'home') {
      await firstToWork(deadline, again, atHome, viaCloud);
    } else if (!this.wasReady) {
      await viaCloud(deadline);
    } else if ((await firstToWork(deadline, again, viaCloud, atHome)) === 2) {
      this.sayDetour();
    }
  }

  private sayDetour(): void {
    this.options.log.info('OmniLogic: Hayward did not confirm that command, so it went over your home network.');
  }

  /**
   * A tile keeps its own commands in order. Spillover and its pump have two
   * tiles, a theme shares its equipment with others, and an "off" is looked at
   * again later, so more is needed here: an old "on" must not undo a newer
   * "off", and the other way around. See isOlder() for which one is newer.
   */
  private readonly starts = new Set<Start>();
  /** Heaters that go on after a step of their own, such as a lower temperature. */
  private readonly comingOn = new Set<{ id: number }>();
  /**
   * Each "on" that may still take effect: one without an answer, and with themes
   * also one that was accepted, because that can happen much later.
   */
  private lateOns: On[] = [];
  private readonly offs = new Set<Off>();
  /** Also finds an older "on" that gets here only now. */
  private lastOffs: { ids: number[] | null; isTheme: boolean; order?: number; at: number; doneAt?: number }[] = [];
  /** What was turned on from here, and when. Only kept with themes. */
  private readonly turnedOn = new Map<number, { at: number; order?: number }>();

  /** `claim` is for a theme: call it just before the first copy is sent. */
  private async turnOn(
    touches: number[],
    deadline: Deadline,
    send: (deadline: Deadline, claim: () => void) => Promise<void>,
    isTheme = false,
  ): Promise<void> {
    const start: Start = { touches, deadline, isTheme, order: deadline.order, isGoing: !isTheme, ended: [] };
    if (touches.length && this.lastOffs.some((off) =>
      !isOlder(off, start) && (isTheme || off.isTheme) && (!off.ids || overlap(off.ids, touches)))) {
      throw new RefusedError('It was turned off before this could be sent.');
    }
    const overlapping = () => [...this.offs].filter((off) => overlap(off.touches, touches));
    const end = (off: Off) => start.ended.push(...this.endFor(off, touches));
    // A theme only ends them once it really starts. See claim().
    const older = isTheme ? [] : overlapping();
    older.forEach(end);
    const underWay = older.filter((off) => !off.isSent && isOfTheme(off));
    const known = [...this.turnedOn.keys()];
    let isNew = (id: number) => id > 0;
    let waitFor: Off[] = [];
    const claim = () => {
      const before = overlapping();
      waitFor = before.filter((off) => !off.isSent);
      if (waitFor.length) throw new RefusedError(STILL_STOPPING);
      before.forEach(end);
      // The copy to Hayward can go on after the one at home has worked.
      for (const off of before) if (!isOfTheme(off)) stopSending(off.deadline);
      const snap = this.controller.snapshot!;
      const wereOff = touches.filter((id) => id > 0 && about(id).look(snap, []) === 'off');
      isNew = (id) => wereOff.includes(id) || known.includes(id);
      start.isGoing = true;
    };
    this.starts.add(start);
    try {
      if (underWay.length) await this.letFinish(underWay, deadline);
      for (let isSent = false; !isSent;) {
        try {
          await send(deadline, claim);
          isSent = true;
        } catch (err) {
          if (!waitFor.length) throw err;
          // It can only be told now, because a theme is read again just before.
          await this.letFinish(waitFor, deadline);
          waitFor = [];
        }
      }
      if (this.options.themes) this.mayBeLate(start, isNew);
    } catch (err) {
      const never =
        err instanceof RefusedError ||
        (err instanceof LocalError ? !err.sent : err instanceof HaywardError && err.outage === 'not sent');
      // Then the "off" before it is still the last thing that counts.
      if (never) for (const off of start.ended) this.resume(off);
      else this.mayBeLate(start, isNew);
      throw err;
    } finally {
      this.starts.delete(start);
    }
  }

  private mayBeLate({ touches, isTheme, order }: Start, isNew: (id: number) => boolean): void {
    this.lateOns.push({ touches, isTheme, order, at: Date.now() });
    if (this.options.themes) for (const id of touches.filter(isNew)) this.turnedOn.set(id, { at: Date.now(), order });
  }

  /** End an "off" for a newer "on". Returns what to go on with if that is never sent. */
  private endFor(off: Off, touches: number[]): Off[] {
    this.drop(off);
    if (!off.theme || touches.includes(off.id)) return [off];
    // The newer "on" is about a part of the theme. The rest still has to go off.
    const parts = off.theme.map((part) =>
      ({ ...laterOff(part, off.deadline), isLateOn: off.lateIds.includes(part.id), done: off.done }));
    for (const part of parts) {
      if (overlap(part.touches, touches)) part.isOver = true;
      else this.resume(part);
    }
    return parts.filter((part) => part.isOver);
  }

  /**
   * An "off" that is still being sent could arrive after a newer "on", and undo
   * it. Tiles see to that themselves, but a theme and its equipment have
   * different ones.
   */
  private async letFinish(offs: Off[], deadline: Deadline): Promise<void> {
    const allDone = Promise.all(offs.map((off) => off.done)).then(() => true);
    const isDoneIn = (ms: number) => {
      let timer: NodeJS.Timeout | undefined;
      const late = new Promise<boolean>((resolve) => {
        timer = setTimeout(resolve, Math.max(0, ms), false);
      });
      return Promise.race([allDone, late]).finally(() => clearTimeout(timer));
    };
    // One for a theme only goes over the home network, so stopping it is enough.
    if (await isDoneIn(THEME_OFF_PATIENCE_MS)) return;
    for (const off of offs.filter(isOfTheme)) {
      off.wasCut = true;
      off.deadline.at = 0;
    }
    if (await isDoneIn(deadline.at - Date.now() - RESERVE_MS)) return;
    throw new RefusedError(STILL_STOPPING);
  }

  private async turnOff(
    target: Target,
    atHome: Send,
    deadline: Deadline,
    send: (deadline: Deadline, again: Deadline) => Promise<void>,
  ): Promise<void> {
    const { id, touches } = target;
    const { order } = deadline;
    const isTheme = isOfTheme(target);
    const isRecent = (one: { at: number }) => Date.now() - one.at < LATE_ON_MS;
    const everything = target.stops === null;
    this.lastOffs = this.lastOffs.filter(isRecent);
    const record: (typeof this.lastOffs)[number] = { ids: everything ? null : target.stops ?? touches, isTheme, order, at: Date.now() };
    this.lastOffs.push(record);
    this.lateOns = this.lateOns.filter(isRecent);

    const isNewer = (on: On | Start) => (isTheme || on.isTheme) && isOlder({ order }, on);
    // One that isn't on its way yet will find this "off", and give way.
    const newer = [...[...this.starts].filter((on) => on.isGoing), ...this.lateOns]
      .filter((on) => isNewer(on) && overlap(on.touches, touches));
    if (newer.length) return this.turnOffRest({ ...target, atHome }, newer, deadline);

    // An earlier one that is still being sent as well: this one looks for both.
    for (const off of this.offs) if (off.id === id) this.drop(off);
    // Known from the start, so that a newer "on" finds it.
    let finished = () => {};
    const off: Off = {
      ...laterOff({ ...target, atHome }, deadline),
      isOver: false, isSent: false, done: new Promise((resolve) => (finished = resolve)),
    };
    this.offs.add(off);
    const isBeaten = (on: On | Start) => {
      if (isNewer(on)) return false;
      const stops = target.stops ?? (on.isTheme ? touches : [id]);
      const ids = on.touches.filter((touched) => everything || stops.includes(touched));
      off.lateIds.push(...ids);
      return ids.length > 0;
    };
    for (const start of this.starts) {
      if (!isBeaten(start)) continue;
      off.isLateOn = true;
      stopSending(start.deadline);
    }
    try {
      await send(deadline, unlessOver(off, deadline));
      record.doneAt = Date.now();
    } finally {
      off.isSent = true;
      finished();
      this.lateOns = this.lateOns.filter(isRecent);
      off.isLateOn = this.lateOns.filter(isBeaten).length > 0 || off.isLateOn;
      const hasNewer = [...this.offs].some((other) => other !== off && other.id === id);
      // An accepted "off" proves nothing, so look in any case. Cut short means
      // that a newer command took over.
      if (off.isOver || hasNewer || (!deadline.at && !off.wasCut) || !this.wasReady) this.drop(off);
      else this.lookLater(off);
    }
  }

  /** This "off" had to wait, and something newer turned (some of) it on meanwhile. */
  private async turnOffRest(target: AtHome, newer: (On | Start)[], deadline: Deadline): Promise<void> {
    const parts = target.theme ?? [target];
    const isOnAgain = (part: Target) => newer.some((on) => overlap(on.touches, part.touches));
    for (const on of newer) {
      if (!('ended' in on)) continue;
      // If that one turns out never to be sent, this still counts.
      on.ended.push(...parts.filter((p) => overlap(p.touches, on.touches)).map((p) => laterOff(p, deadline)));
    }
    const rest = parts.filter((part) => !isOnAgain(part));
    if (!rest.length) throw new RefusedError('Something newer turned it on again.');
    const results = await Promise.allSettled(rest.map((part) =>
      this.turnOff(part, part.atHome, { at: deadline.at, order: deadline.order }, part.atHome)));
    const failed = results.find((r) => r.status === 'rejected');
    if (failed) throw failed.reason;
  }

  /**
   * Look at the controller itself after an "off", and send it again if it is
   * still on. This covers an "off" that got lost, one that was acknowledged and
   * then ignored, one that Hayward accepted but couldn't pass on, and an old
   * "on" that arrived after it. A newer "on" ends it.
   */
  private lookLater(off: Off): void {
    if (off.isOver) return;
    if (off.tries >= LOOK_AFTER_MS.length) {
      this.drop(off);
      if (off.isOn) {
        this.options.log.warn(
          `OmniLogic: ${off.name ?? `Equipment ID ${off.id}`} was still on after several "off" commands. Turn it off at the controller if it should be off.`,
        );
      }
      return;
    }
    clearTimeout(off.timer);
    off.timer = setTimeout(() => {
      void this.lookNow(off).finally(() => this.lookLater(off));
    }, Math.max(LOOK_AFTER_MS[off.tries], this.quietUntil - Date.now()));
    off.tries += 1;
  }

  private async lookNow(off: Off): Promise<void> {
    try {
      const snap = await this.controller.check(deadlineIn(HOME_READ_MS));
      if (this.options.themes) this.tell();
      if (off.isOver) return;
      const state = off.look(snap, off.lateIds);
      off.isOn = state === 'on';
      if (state !== 'on') this.checkRest(off, snap);
      // More "off" commands could cut short how a pump cools a heater down.
      const isOver = state === 'stopping' || state === 'off';
      if (isOver && !off.isLateOn) return this.drop(off);
      // Without a state, one more "off" is all that can be done.
      if (isOver || state === 'moving' || (state === 'unknown' && off.tries > 1)) return;
      await off.atHome(unlessOver(off, deadlineIn(COMMAND_TIMEOUT_MS)));
      this.options.log.info('OmniLogic: something may still have been on after an "off", so the plugin sent it again over your home network.');
      await new Promise((resolve) => (off.timer = setTimeout(resolve, CONFIRM_MS)));
      const later = await this.controller.check(deadlineIn(HOME_READ_MS));
      const after = off.look(later, off.lateIds);
      if (off.isOver) return;
      off.isOn = after === 'on';
      if (after === 'off') this.checkRest(off, later);
      if (after === 'off' && !off.isLateOn) this.drop(off);
    } catch (err: any) {
      this.options.log.debug('OmniLogic: could not look whether an "off" worked.', String(err?.message));
    }
  }

  /**
   * A theme's "off" may only clear the theme's own flag. So turn off each thing
   * that is still on, if it was turned on from here. Anything else was perhaps on
   * before the theme, so that is only worth a line in the log.
   */
  private checkRest(off: Off, snap: TelemetrySnapshot): void {
    if (!isOfTheme(off) || off.inTheme) return;
    for (const id of new Set([...off.turnsOn ?? [], ...off.lateIds])) {
      const isHandled = id < 0 || off.told.has(id) || [...this.offs].some((other) => other.id === id);
      if (isHandled || about(id).look(snap, []) !== 'on') continue;
      const part = off.theme?.find((p) => p.id === id);
      if (part && (this.turnedOn.has(id) || off.lateIds.includes(id))) {
        this.resume(laterOff(part, off.deadline));
        continue;
      }
      off.told.add(id);
      this.options.log.warn(
        `OmniLogic: ${off.name} was turned off, but ${this.nameOf(id)} is still on. The plugin leaves it on, because it may have been on before the theme. Turn it off yourself if it should be off.`,
      );
    }
  }

  private nameOf(id: number): string {
    const { parts } = this.lastPool();
    const part = parts.find((p) => p.id === id);
    const water = parts.find((p) => p.kind === 'water' && p.id === part?.bowId);
    return part?.kind === 'heater' ? `${water?.name} Heater` : part?.name || `Equipment ID ${id}`;
  }

  /** Seen off for a while, so if it is on later, someone else did that. */
  private forgetTurnedOn(): void {
    const snap = this.controller.snapshot;
    for (const [id, { at }] of this.turnedOn) {
      if (snap && Date.now() - at > LATE_ON_MS && about(id).look(snap, []) === 'off') this.turnedOn.delete(id);
    }
  }

  /** Turned on from here, even if no status shows it yet, and not surely off since. */
  private mayBeOn(id: number): boolean {
    if ([...this.comingOn].some((on) => on.id === id)) return true;
    this.forgetTurnedOn();
    const ons = [...this.starts, ...this.lateOns].filter((on) => on.touches.includes(id));
    const known = this.turnedOn.get(id);
    if (known) ons.push({ ...known, touches: [id], isTheme: false });
    const snap = this.controller.snapshot;
    const isOff = snap !== null && about(id).look(snap, []) === 'off' && this.lastOffs.some((off) =>
      off.doneAt !== undefined && snap.timestamp > off.doneAt && off.ids?.includes(id) && !ons.some((on) => isOlder(off, on)));
    return ons.length > 0 && !isOff;
  }

  private resume(off: Off): void {
    if (this.isStopped || [...this.offs].some((other) => other.id === off.id)) return;
    off.isOver = false;
    // One that is still being sent goes on by itself.
    this.offs.add(off);
    if (off.isSent) this.lookLater(off);
  }

  private drop(off: Off): void {
    clearTimeout(off.timer);
    off.isOver = true;
    this.offs.delete(off);
  }

  // ----- themes ------------------------------------------------------------

  private get isQuiet(): boolean {
    return Date.now() < this.quietUntil;
  }

  /** What the controller lists, or null while the plugin can't be sure of it. */
  get themes(): Theme[] | null {
    return this.controller.isVerified ? this.lastThemes : null;
  }

  /** The same, also while the controller has to be compared again. */
  private get lastThemes(): Theme[] | null {
    const { description } = this.controller;
    if (!this.options.themes || !description) return null;
    if (this.readThemes && this.readThemes.from === description) return this.readThemes.themes;
    let themes: Theme[] | null = null;
    try {
      themes = this.options.themes.read(description);
    } catch (err: any) {
      // Its tiles then show No Response, and can still turn it off.
      this.options.log.error('OmniLogic: could not read the themes:', err.message);
    }
    this.readThemes = { from: description, themes };
    return themes;
  }

  /** Why it can't be turned on now, or null. */
  whyNotTheme(theme: Theme): string | null {
    const { snapshot } = this.controller;
    if (!snapshot || !this.options.themes) return 'The controller has not reported its status yet.';
    const tiles = this.options.tiles().filter((t) => t.mspSystemId === this.site);
    const facts = {
      topology: this.controller.topology(this.site ?? 0),
      snap: snapshot,
      known: [...(this.fromCloud ?? []), ...partsOfTiles(tiles)],
      tiles,
      mayBeOn: (id: number) => this.mayBeOn(id),
    };
    try {
      return this.options.themes.whyNot(theme, facts);
    } catch {
      return UNREADABLE;
    }
  }

  /**
   * The equipment a theme changes, or what it turns on, or null when the plugin
   * can't tell. A theme can name a heater by the ID of its burner, so that stands
   * for every heater with that burner.
   */
  equipmentIn(themeId: number, onlyOn = false): number[] | null {
    const steps = this.lastThemes?.find((t) => t.id === themeId)?.steps;
    if (!steps) return null;
    const { parts, heaters } = this.lastPool();
    const ids: number[] = [];
    for (const { equipmentId: id, poolId, turnsOn } of steps) {
      const behind = heaters.filter((h) => h.systemId === id || h.burnerIds?.includes(id)).map((h) => h.systemId);
      const isPart = !behind.length || parts.some((p) => p.id === id);
      const meant = [...new Set(isPart ? [...behind, id] : behind)];
      // Said to be at another pool or spa, so it was misread.
      const isMisplaced = parts.some((p) => meant.includes(p.id) && p.kind !== 'water' && poolId !== undefined && p.bowId !== poolId);
      if (isMisplaced) return null;
      if (turnsOn || !onlyOn) ids.push(...meant);
    }
    return [...new Set(ids)];
  }

  private lastPool() {
    const topology = buildTopology(this.site ?? 0, this.controller.description);
    return { parts: partsOf(topology), heaters: topology.bows.flatMap((b) => b.heaters) };
  }

  /** A theme has a number of its own here, so it is never taken for equipment. */
  private aboutTheme(themeId: number, name: string): Target {
    const inside = this.equipmentIn(themeId);
    const { parts } = inside ? this.lastPool() : { parts: [] };
    const alone = (inside ?? []).map((id) => {
      const found = parts.filter((p) => p.id === id && p.kind !== 'water' && p.bowId > 0);
      return found.length === 1 ? { ...about(id), inTheme: true, atHome: this.offAtHome(found[0]) } : null;
    });
    // Anything unknown in it can also be something that is being turned on now.
    const isKnown = inside?.every((id) => parts.some((p) => p.id === id && p.kind !== 'water'));
    // Without all of its parts, only the theme as a whole can be turned off.
    const theme = inside && !alone.includes(null) ? (alone as AtHome[]) : null;
    return {
      id: -themeId,
      name: `the theme "${name}"`,
      touches: [-themeId, ...(theme ? inside! : [])],
      stops: isKnown ? [-themeId, ...inside!] : null,
      theme,
      turnsOn: this.equipmentIn(themeId, true) ?? [],
      look: (snap, lateIds) => {
        const state = String(snap.byId.get(themeId)?.['@_groupState'] ?? '');
        // Otherwise checkRest() turns those off one by one.
        const isLate = !theme && lateIds.some((id) => id > 0 && about(id).look(snap, []) === 'on');
        return isLate ? 'on' : toState(/^[01]$/.test(state) ? state === '1' : undefined);
      },
    };
  }

  /** What the owner lets the plugin send over the home network. */
  limitChanges(changes: Changes): void {
    this.controller.changes = changes;
  }

  private offAtHome({ kind, id, bowId }: KnownPart): Send {
    return (d) => (kind === 'heater'
      ? this.controller.setHeaterEnable(bowId, id, false, d)
      : this.controller.setEquipmentState(bowId, id, 0, d));
  }

  /** Themes only work at home. `starting` runs just before one is started. */
  async runTheme(
    { mspSystemId, equipmentId: id, equipmentName: name }: AccessoryContext,
    on: boolean,
    deadline: Deadline,
    starting: (turnsOn: number[]) => void,
  ): Promise<void> {
    if (mspSystemId !== this.site) throw new RefusedError('This theme belongs to another pool.');
    if (!on) {
      const send: Send = (d) => this.sendTheme(id, false, d);
      return this.turnOff(this.aboutTheme(id, name ?? ''), send, deadline, send);
    }
    // What it does decides what it has to wait for.
    if (!this.lastThemes) await this.controller.check(deadline);
    const turnsOn = this.equipmentIn(id, true) ?? [];
    await this.turnOn([-id, ...turnsOn], deadline, (d, claim) => this.sendTheme(id, true, d, () => {
      const theme = this.themes?.find((t) => t.id === id);
      if (!d.at) throw new RefusedError('It was turned off before this could be sent.');
      if (!theme) throw new RefusedError('The controller does not list this theme now.');
      if (theme.name !== name) throw new RefusedError(`The controller now has "${theme.name}" in its place.`);
      if (String(this.controller.snapshot?.byId.get(0)?.['@_state']) !== '1') {
        throw new RefusedError('The controller does not say that it is running normally.');
      }
      const why = this.whyNotTheme(theme);
      if (why) throw new RefusedError(why);
      if (String(this.equipmentIn(id, true)) !== String(turnsOn)) {
        throw new RefusedError('This theme was just changed at the controller. Try again.');
      }
      claim();
      starting(turnsOn);
    }), true);
  }

  private async sendTheme(id: number, on: boolean, deadline: Deadline, allow = () => {}): Promise<void> {
    let isGoing = !on;
    try {
      await this.controller.runTheme(id, on, deadline, () => {
        allow();
        isGoing = true;
      });
      this.goQuiet();
    } catch (err: any) {
      // It may have started all the same.
      if (err instanceof UnconfirmedError) this.goQuiet();
      if (isGoing || err instanceof RefusedError) throw err;
      // Only the questions before it were sent.
      throw new LocalError(err instanceof HaywardError ? err.message : 'Something went wrong in the plugin.');
    }
  }

  /**
   * It can also acknowledge a command in that time and then do nothing. So look
   * afterwards, and again once tiles believe the controller more than the tap.
   */
  private goQuiet(): void {
    this.wasReady = true;
    this.quietUntil = Date.now() + QUIET_MS;
    this.themeLooks.forEach(clearTimeout);
    if (this.isStopped) return;
    this.themeLooks = [QUIET_MS + 500, HOLD_MS + 2_000].map((ms) => setTimeout(() => {
      this.controller.check(deadlineIn(HOME_READ_MS)).then(() => this.tell(), (err) => {
        this.options.log.debug('OmniLogic: could not look at the controller after a theme.', String(err?.message));
      });
    }, ms));
  }
}

type Send = (deadline: Deadline) => Promise<void>;
type State = 'on' | 'off' | 'stopping' | 'moving' | 'unknown';

/** What a command is about. */
interface Target {
  id: number;
  /** The equipment an "on" for this turns on, or an "off" for this turns off. */
  touches: number[];
  /** What an "off" for this has to win over: itself, or all of a theme. Null for anything. */
  stops?: number[] | null;
  /** Each part of a theme alone, or null if that isn't possible. Undefined for equipment. */
  theme?: AtHome[] | null;
  /** One part of a theme, turned off instead of the whole. */
  inTheme?: boolean;
  /** What the theme turns on, as far as the plugin can tell. */
  turnsOn?: number[];
  /** For the log, if it isn't equipment. */
  name?: string;
  /** `lateIds` can have been turned on after the "off". */
  look(snap: TelemetrySnapshot, lateIds: number[]): State;
}

type AtHome = Target & { atHome: Send };

/** An "on" that may still take effect. */
interface On {
  touches: number[];
  isTheme: boolean;
  order?: number;
  at: number;
}

/** An "on" that is being sent. */
interface Start extends Omit<On, 'at'> {
  deadline: Deadline;
  /** False while a theme is still being checked. */
  isGoing: boolean;
  /** What to go on turning off if this is never sent. */
  ended: Off[];
}

/**
 * Whether this "off" was tapped before this "on". If nobody knows, "off" wins.
 * Two pieces of equipment aren't compared: there, what arrives last counts.
 */
const isOlder = (off: { order?: number }, on: { order?: number }) => (on.order ?? 0) > (off.order ?? Infinity);
const isOfTheme = (target: Target) => target.theme !== undefined || !!target.inTheme;

const overlap = (a: number[], b: number[]) => a.some((id) => b.includes(id));

const toState = (isOn: boolean | undefined): State => (isOn === undefined ? 'unknown' : isOn ? 'on' : 'off');

const about = (id: number): Target => ({
  id,
  touches: [id],
  look: (snap) => {
    const node = snap.byId.get(id);
    return isWindingDown(node) ? 'stopping' : toState(saysAnyOn(node));
  },
});

/** The pump reports it, and also runs or stops with it. */
const aboutSpillover = (bow: number, pumpId = -1): Target => ({
  id: bow,
  touches: [bow, pumpId],
  look: (snap) => {
    const node = snap.byId.get(pumpId);
    if (isWindingDown(node)) return 'stopping';
    if (isValveTurning(node)) return 'moving';
    const isRunning = saysOn(node);
    return toState(isRunning === undefined ? undefined : isSpillingOver(node, isRunning));
  },
});

/** An "off", from before it is sent until it is sure or a newer "on" ends it. */
interface Off extends AtHome {
  /** For its first copy. */
  deadline: Deadline;
  /** Settled once that is done, whatever came of it. */
  done: Promise<void>;
  isLateOn: boolean;
  lateIds: number[];
  isOver: boolean;
  /** Its first copies are done, whatever came of them. */
  isSent: boolean;
  /** At the last look. */
  isOn: boolean;
  tries: number;
  timer?: NodeJS.Timeout;
  /** Cut short for a newer "on", so it still counts until that is really sent. */
  wasCut?: boolean;
  /** What the log already said is still on. */
  told: Set<number>;
}

/** One that has nothing to send now, only to look later. See resume(). */
const laterOff = (target: AtHome, deadline: Deadline): Off => ({
  ...target, deadline, done: Promise.resolve(), isLateOn: false, lateIds: [], isOver: true,
  isSent: true, isOn: false, tries: 0, told: new Set(),
});

function stopSending(deadline: Deadline): void {
  deadline.at = 0;
  deadline.abort?.();
}

const unlessOver = (off: Off, deadline: Deadline): Deadline => ({
  get at() {
    return off.isOver ? 0 : deadline.at;
  },
  order: deadline.order,
});

/**
 * Try one way, and the other one beside it once the first fails or is slow.
 * Returns which one worked first, or fails with what the first one said.
 */
async function firstToWork(deadline: Deadline, again: Deadline, first: Send, second: Send): Promise<1 | 2> {
  const one = first(deadline).then(() => 1 as const);
  let timer: NodeJS.Timeout | undefined;
  const slow = new Promise<'slow'>((resolve) => {
    timer = setTimeout(resolve, Math.max(0, deadline.at - Date.now() - RESERVE_MS), 'slow');
  });
  const result = await Promise.race([one.catch(() => 'failed' as const), slow]);
  clearTimeout(timer);
  if (result === 1 || again.at - Date.now() <= TOO_LATE_MS) return one;
  return Promise.any([one, second(again).then(() => 2 as const)]).catch(() => one);
}
