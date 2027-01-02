// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Khaled Zaky

import { PlatformAccessory, Service } from 'homebridge';
import { OmniLogicPlatform } from '../platform';
import { AccessoryContext } from '../types';
import { TelemetrySnapshot } from '../omnilogic-api';
import { OptimisticValue } from './optimistic-value';
import { NotAllowedError } from '../changes';
import { RefusedError } from '../errors';
import { OffTimer, TimerHost } from './off-timer';
import { COMMAND_TIMEOUT_MS, Deadline, deadlineIn } from '../settings';

const OFF_PATIENCE_MS = 2_000;

export abstract class BaseAccessory {
  private setQueue: Promise<unknown> = Promise.resolve();
  private running: { deadline: Deadline; done: Promise<void> } | null = null;
  /** Counts the offs, so older commands still waiting know they are stale. */
  private offs = 0;

  constructor(
    protected readonly platform: OmniLogicPlatform,
    protected readonly accessory: PlatformAccessory<AccessoryContext>,
  ) {}

  /** False while the controller doesn't list this equipment. */
  listed = true;
  /** When the controller last reported this equipment. */
  private seenAt: number | null = null;
  private saidSilent = false;

  /** Always the current one: discovery replaces the restored context. */
  protected get ctx(): AccessoryContext {
    return this.accessory.context;
  }

  /**
   * Must be called after construction, and again when the context changes.
   * This can't happen in the constructor: subclass fields are (re)initialized after `super()` returns,
   * which would wipe whatever setup() had just assigned.
   */
  init(): void {
    this.setInformation();
    this.setup();
    if (this.platform.latestTelemetry) {
      this.receive(this.platform.latestTelemetry);
    }
  }

  receive(snap: TelemetrySnapshot): void {
    const isNew = snap !== this.lastSnap;
    this.lastSnap = snap;
    if (this.telemetryNode(snap)) {
      this.seenAt = snap.timestamp;
    } else if (this.seenAt === null && this.listed && !this.saidSilent) {
      this.saidSilent = true;
      this.platform.log.info(
        `OmniLogic: the controller doesn't report the state of ${this.ctx.name}, so Apple Home can only show what you last asked for.`,
      );
    }
    this.onTelemetry(snap);
    // Hayward can send an old status, so it proves nothing while the controller
    // itself can be asked. See HomeNetwork.
    if (snap.fromHome || !this.platform.network?.isReliable) this.confirm(snap);
    if (isNew) this.onNewTelemetry(snap);
  }
  private lastSnap: TelemetrySnapshot | null = null;
  private lastProof: TelemetrySnapshot | null = null;

  /** Tell the off timer. Setting up a tile again shows it the same status twice. */
  confirm(snap: TelemetrySnapshot): void {
    if (snap === this.lastProof) return;
    this.lastProof = snap;
    const isOn = this.reportsOn(snap);
    if (isOn !== undefined) this.offTimer.report(isOn);
  }

  /** On or off if the controller clearly says so, else undefined. */
  protected reportsOn(_snap: TelemetrySnapshot): boolean | undefined {
    return undefined;
  }

  /** For what must count each status once. */
  protected onNewTelemetry(_snap: TelemetrySnapshot): void {}

  /** Turn it off, whatever kind it is. Nothing to do for a sensor. */
  protected turnOff(): Promise<void> {
    return Promise.resolve();
  }

  /** Set once its tile is removed, so it can't come back from the cache. */
  removed = false;

  protected readonly offTimer = new OffTimer(this.timerHost());

  /** Functions, because the context and the fields are replaced later. */
  private timerHost(): TimerHost {
    return {
      name: () => this.ctx.name,
      log: () => this.platform.log,
      // Hiding a tile can go together with removing its timer.
      minutes: () =>
        this.leaving ? 1 : this.platform.offAfterMinutes(this.ctx.equipmentId),
      offAt: () => this.ctx.offAt,
      setOffAt: (at) => {
        if (this.ctx.offAt === at) return;
        this.accessory.context.offAt = at;
        this.save();
      },
      turnOff: () => this.turnOff(),
      isHopeless: () =>
        this.leaving &&
        this.wasRefused &&
        !!this.lastSnap &&
        !this.telemetryNode(this.lastSnap),
    };
  }

  /** Save the context now, so that a crash can't lose it. */
  protected save(): void {
    if (!this.removed) this.platform.hbApi.updatePlatformAccessories([this.accessory]);
  }

  private wasRefused = false;

  /**
   * Take this before sending "off", for offAccepted(). While another command
   * has no answer yet, the two could arrive in the wrong order, so that "off"
   * proves nothing and the timer keeps running.
   */
  protected offTimerMark(): number {
    return this.running ? -1 : this.offTimer.starts;
  }

  /** A theme that Apple Home started is turning this on. */
  startOffTimer(): void {
    this.offTimer.start();
  }

  /** A theme is about to turn this off. Call the result if that is accepted. */
  markOffTimer(): () => void {
    const starts = this.offTimerMark();
    return () => this.offTimer.offAccepted(starts);
  }

  /** Called every few seconds, also while there is no pool status. */
  tick(): void {}

  checkOffTimer(): void {
    // Not known yet whether its tile was hidden, which decides what to do.
    const isUnclear = !this.ctx.checked && !this.leaving;
    if (isUnclear && this.platform.offAfterMinutes(this.ctx.equipmentId) === undefined) return;
    this.offTimer.check();
  }

  /** Its tile is on its way out. It stays while something has to be turned off. */
  leaving = false;

  leave(): void {
    this.leaving = true;
    this.offTimer.hurry();
  }

  /** Fail a read rather than show old or invented data as if it were live. */
  protected assertCurrent(): void {
    const current =
      this.seenAt === null
        ? this.listed && this.platform.isCurrent(this.platform.latestTelemetry?.timestamp)
        : this.platform.isCurrent(this.seenAt);
    if (!current) throw this.noResponse();
  }

  /** Never show a guessed "off" for something that can heat or run dry. */
  private get mustBeSure(): boolean {
    return ['heater', 'filter', 'pump', 'spillover', 'theme'].includes(this.ctx.kind);
  }

  protected readValue<T>(source: OptimisticValue<T>): T {
    if (source.isHeld) return source.value;
    this.assertCurrent();
    const isGuess = !source.known && !source.wasSet;
    if (isGuess && (this.seenAt !== null || this.mustBeSure)) throw this.noResponse();
    return source.value;
  }

  protected noResponse(): Error {
    const { HapStatusError, HAPStatus } = this.platform.hbApi.hap;
    return new HapStatusError(HAPStatus.SERVICE_COMMUNICATION_FAILURE);
  }

  /** Record a reported value, and say so if a change didn't last. */
  protected report<T>(target: OptimisticValue<T>, value: T): void {
    if (target.report(value)) {
      this.platform.log.warn(
        `${this.ctx.name}: the controller accepted your last change but reports something else, so Apple Home shows what it reports.`,
      );
    }
  }

  /** Refuse to turn something on while a fact needed to do it safely is missing. */
  protected refuse(why: string): never {
    this.platform.log.warn(`${this.ctx.name}: not changed. ${why}`);
    this.publish();
    throw this.noResponse();
  }

  /** Leave the equipment to whoever is working on it. "Off" is always sent. */
  protected requireInService(): void {
    if (this.ctx.fire) {
      this.platform.log.warn(
        `${this.ctx.name}: not turned on. This plugin can only turn fire features off, because nobody may be watching the flame.`,
      );
      this.publish();
      const { HapStatusError, HAPStatus } = this.platform.hbApi.hap;
      throw new HapStatusError(HAPStatus.NOT_ALLOWED_IN_CURRENT_STATE);
    }
    if (this.leaving) this.refuse('Its tile is being removed.');
    if (!this.platform.latestTelemetry) {
      this.refuse('The plugin has not heard from the controller yet.');
    }
    if (this.platform.isBeingServiced()) {
      this.refuse('The controller is in service or configuration mode, so someone may be working on the equipment.');
    }
  }

  protected requireReady(): void {
    this.requireInService();
    if (!this.ctx.checked) {
      this.refuse('The plugin is still loading your pool, so it does not know the limits yet.');
    }
  }

  protected setInformation(): void {
    const info =
      this.accessory.getService(this.platform.Service.AccessoryInformation) ??
      this.accessory.addService(this.platform.Service.AccessoryInformation);

    info
      .setCharacteristic(this.platform.Characteristic.Manufacturer, 'Hayward')
      .setCharacteristic(
        this.platform.Characteristic.Model,
        `OmniLogic ${this.ctx.kind}`,
      )
      .setCharacteristic(
        this.platform.Characteristic.SerialNumber,
        `${this.ctx.mspSystemId}-${this.ctx.equipmentId}`,
      );
  }

  protected getOrAddService(type: typeof Service | any): Service {
    return (
      this.accessory.getService(type) ?? this.accessory.addService(type)
    );
  }

  protected telemetryNode(snap: TelemetrySnapshot): any | undefined {
    // The air temperature is reported by the controller, not by its sensor.
    if (this.ctx.kind === 'airTemperature') return snap.byId.get(0);
    return snap.byId.get(this.ctx.equipmentId);
  }

  protected bowTelemetry(snap: TelemetrySnapshot): any | undefined {
    return snap.byId.get(this.ctx.bowId);
  }

  /**
   * Serialize SET operations on this accessory. HomeKit can fire concurrent
   * SETs for related characteristics (e.g. TargetState + TargetTemperature)
   * which race over OmniLogic's serial protocol; we queue them per accessory
   * so each completes before the next begins. HomeKit's time limit starts now,
   * so a command still waiting when it passes is dropped, not sent late.
   */
  protected runSet<T>(fn: (deadline: Deadline) => Promise<T>): Promise<T> {
    const deadline = deadlineIn(COMMAND_TIMEOUT_MS);
    const { offs } = this;
    const next = this.setQueue.then(() => {
      if (offs !== this.offs) {
        throw new Error('It was turned off before this could be sent.');
      }
      if (Date.now() >= deadline.at) {
        throw new Error('An earlier command took too long, so this one was not sent.');
      }
      const result = fn(deadline);
      const running = { deadline, done: result.then(() => undefined, () => undefined) };
      this.running = running;
      return result.finally(() => {
        if (this.running === running) this.running = null;
      });
    });
    // Swallow errors from queue chain so a failure doesn't poison later sets.
    this.setQueue = next.catch(() => undefined);
    return next;
  }

  /**
   * Turn something off ahead of everything still waiting. A command already on
   * its way gets a moment to finish, so that it can't arrive after the "off".
   */
  protected runOff<T>(fn: (deadline: Deadline) => Promise<T>): Promise<T> {
    this.offs += 1;
    const { running } = this;
    const deadline = deadlineIn(COMMAND_TIMEOUT_MS);
    const send = async () => {
      if (running) {
        let timer: NodeJS.Timeout | undefined;
        await Promise.race([
          running.done,
          new Promise((resolve) => (timer = setTimeout(resolve, OFF_PATIENCE_MS))),
        ]);
        clearTimeout(timer);
        running.deadline.at = 0;
      }
      return fn(deadline);
    };
    const result = send();
    const now = { deadline, done: result.then(() => undefined, () => undefined) };
    this.running = now;
    const next = result.finally(() => {
      if (this.running === now) this.running = null;
    });
    this.setQueue = next.catch(() => undefined);
    return next;
  }

  /**
   * Kick a telemetry refresh shortly after a successful SET so HomeKit
   * doesn't show stale state for the full poll interval.
   */
  protected requestPostSetRefresh(): void {
    this.platform.scheduleTelemetryRefresh();
  }

  /**
   * Standard wrapper for a HomeKit SET handler: serialize via the
   * per-accessory mutex, log+rethrow on failure (putting the last reported
   * state back in HomeKit), then fetch the real state either way.
   */
  protected async runApiSet<T>(
    label: string,
    target: OptimisticValue<T>,
    value: T,
    fn: (deadline: Deadline) => Promise<void>,
    isOff = false,
  ): Promise<void> {
    await this.applySet(label, target, value, () =>
      isOff ? this.runOff(fn) : this.runSet(fn),
    );
  }

  /** For a command that also turns it on. Its failure is logged elsewhere. */
  protected async alsoOn(on: OptimisticValue<boolean>, send: () => Promise<void>): Promise<void> {
    await on.set(true, send).catch(() => {
      throw this.noResponse();
    });
  }

  /** runApiSet for accessories that do their own queueing. */
  protected async applySet<T>(
    label: string,
    target: OptimisticValue<T>,
    value: T,
    send: () => Promise<void>,
  ): Promise<void> {
    const note = this.platform.startChange(this.ctx.equipmentId);
    try {
      await target.set(value, send, (kept) => note(kept ? 'confirmed' : 'not-kept'));
      note('accepted');
    } catch (err: any) {
      note('failed');
      this.wasRefused = err instanceof RefusedError;
      const isOwnersNo = err instanceof NotAllowedError;
      const level = this.offTimer.isRetrying ? 'debug' : isOwnersNo ? 'warn' : 'error';
      this.platform.log[level](isOwnersNo ? `${label}: not changed.` : `${label} failed:`, err.message);
      this.publish();
      if (isOwnersNo) {
        // The tile goes back to what is true, without looking broken.
        const { HapStatusError, HAPStatus } = this.platform.hbApi.hap;
        throw new HapStatusError(HAPStatus.NOT_ALLOWED_IN_CURRENT_STATE);
      }
      throw this.noResponse();
    } finally {
      this.requestPostSetRefresh();
    }
  }

  protected abstract setup(): void;
  /** Push the current values to HomeKit. */
  protected abstract publish(): void;
  abstract onTelemetry(snap: TelemetrySnapshot): void;
}
