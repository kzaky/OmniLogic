// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Khaled Zaky

import { AlertAccessory } from './alert-accessory';
import { TelemetrySnapshot } from '../omnilogic-api';
import { saysOn } from '../status';

const HOUR_MS = 60 * 60_000;
/** Homebridge saves at a clean stop. This is for a power cut, and rare because of SD cards. */
const SAVE_EVERY_MS = HOUR_MS;
/** Longer without a status, and something may have happened unseen. */
const UNSEEN_MS = 2 * HOUR_MS;

/** Opens when something has lasted for the hours the owner chose. It only looks. */
abstract class WatchAccessory extends AlertAccessory {
  private goodChecks = 0;
  private savedAt = 0;

  /** Whether it is so right now. Undefined if the controller doesn't clearly say. */
  protected abstract lasts(snap: TelemetrySnapshot): boolean | undefined;
  protected abstract readonly startsOverUnseen: boolean;
  protected abstract readonly news: string;
  /** From the settings, because the tile can still hold the ones from before. */
  protected abstract get hours(): number | undefined;

  protected setup(): void {
    super.setup();
    this.isOpen = this.ctx.alertOpen ?? false;
  }

  protected isKnown(): boolean {
    return this.ctx.alertOpen !== undefined;
  }

  protected onNewTelemetry(snap: TelemetrySnapshot): void {
    const now = snap.timestamp;
    const { hours } = this;
    const lasts = this.lasts(snap);
    if (lasts === undefined || !hours) return;
    if (!lasts) {
      this.goodChecks += 1;
      // One odd reply must not start the count again.
      if (this.goodChecks >= 2 || this.ctx.watchSince === undefined) this.end();
      return;
    }
    this.goodChecks = 0;
    const context = this.accessory.context;
    const { watchSince: since, watchSeenAt: seenAt } = context;
    const unseen = now - (seenAt ?? now);
    const isLongUnseen = unseen > UNSEEN_MS;
    // The clock can also have been set back.
    if (since === undefined || since > now || (isLongUnseen && this.startsOverUnseen)) {
      context.watchSince = now;
    } else if (isLongUnseen) {
      // Go on from where it was, without the time that nobody saw.
      context.watchSince = since + unseen;
    }
    context.watchSeenAt = now;
    const hasLasted = now - context.watchSince! >= hours * HOUR_MS;
    // An alert stays open until it is over, also after a gap or with more hours.
    if (hasLasted || context.alertOpen === undefined) this.set(hasLasted);
    else if (since === undefined || now - this.savedAt >= SAVE_EVERY_MS) this.keep();
  }

  private end(): void {
    const context = this.accessory.context;
    const wasCounting = context.watchSince !== undefined;
    context.watchSince = context.watchSeenAt = undefined;
    if (context.alertOpen !== false) this.set(false);
    else if (wasCounting) this.keep();
  }

  private set(isOpen: boolean): void {
    if (this.ctx.alertOpen === isOpen) return;
    if (isOpen) this.platform.log.info(`${this.ctx.name}: ${this.news} for ${this.hours} hours.`);
    else if (this.ctx.alertOpen) this.platform.log.info(`${this.ctx.name}: this is over.`);
    this.accessory.context.alertOpen = this.isOpen = isOpen;
    this.keep();
    this.publish();
  }

  private keep(): void {
    this.savedAt = Date.now();
    this.save();
  }

  /** What the equipment it watches says: true if any is on, false if all are off. */
  protected anyOn(snap: TelemetrySnapshot): boolean | undefined {
    const says = (this.ctx.watchedIds ?? []).map((id) => saysOn(snap.byId.get(id)));
    if (says.includes(true)) return true;
    return says.length && !says.includes(undefined) ? false : undefined;
  }
}

/** Water that doesn't move turns green. */
export class PumpAlertAccessory extends WatchAccessory {
  // It may have run while nobody could see it.
  protected readonly startsOverUnseen = true;
  protected readonly news = 'the plugin has not seen the filter pump run';
  protected get hours(): number | undefined {
    return this.platform.config.pumpAlertHours;
  }

  protected lasts(snap: TelemetrySnapshot): boolean | undefined {
    const isOn = this.anyOn(snap);
    return isOn === undefined ? undefined : !isOn;
  }
}

/** Switched on, which is not the same as burning. */
export class HeaterAlertAccessory extends WatchAccessory {
  protected readonly startsOverUnseen = false;
  protected readonly news = 'the heater has been switched on';
  protected get hours(): number | undefined {
    return this.platform.config.heaterAlertHours;
  }

  protected lasts(snap: TelemetrySnapshot): boolean | undefined {
    return this.anyOn(snap);
  }
}

const OFFLINE_MS = 15 * 60_000;
/** The computer slept, so nobody was trying meanwhile. */
const SLEPT_MS = 5 * 60_000;

/** Opens when the plugin has had no pool status for a while, whatever the reason. */
export class OfflineAlertAccessory extends AlertAccessory {
  private tryingSince = Date.now();
  private tickedAt = Date.now();

  protected setup(): void {
    super.setup();
    // After a restart an outage goes on until a status arrives.
    this.isOpen = this.ctx.alertOpen ?? false;
  }

  /** The one tile that has something to say without a status. */
  protected assertCurrent(): void {}

  protected onNewTelemetry(): void {
    this.set(false);
  }

  tick(): void {
    const now = Date.now();
    const gap = now - this.tickedAt;
    this.tickedAt = now;
    if (gap > SLEPT_MS || gap < 0) this.tryingSince = now;
    const seenAt = this.platform.latestTelemetry?.timestamp ?? 0;
    // A status from the future means that the clock was set back.
    const since = Math.max(seenAt > now ? 0 : seenAt, this.tryingSince);
    // With slow checks, a few of them have to fail first.
    if (now - since < OFFLINE_MS || this.platform.isCurrent(since)) return;
    this.set(true, Math.round((now - since) / 60_000));
  }

  private set(isOpen: boolean, minutes = 0): void {
    if (this.ctx.alertOpen === isOpen) return;
    const wasOpen = this.isOpen;
    this.accessory.context.alertOpen = this.isOpen = isOpen;
    if (isOpen) this.platform.log.info(`${this.ctx.name}: no pool status for ${minutes} minutes.`);
    if (wasOpen !== isOpen) this.save();
    this.publish();
  }
}
