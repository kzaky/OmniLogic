// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Khaled Zaky

import { isLightOff } from '../status';
import { CharacteristicValue, Service } from 'homebridge';
import { BaseAccessory } from './base-accessory';
import { OptimisticValue } from './optimistic-value';
import { TelemetrySnapshot } from '../omnilogic-api';
import { Deadline, nextTap } from '../settings';
import { Color, LightShow, closestColor, colorOf, showsForLight } from '../light-shows';

/** lightState values that mean dark: off, powering off, cooldown. */
const SHOW_SUBTYPE = 'show-';
const NORMAL_SPEED = 4;
const FULL_BRIGHTNESS = 4;
const WHITE: Color = { hue: 0, saturation: 0 };
/** Wait for the finger to stop: each new color can take the light seconds. */
const COLOR_SETTLE_MS = 400;
const MAX_SETTLE_MS = 2_000;
const AFTER_OFF_MS = 2_000;

interface LightChange {
  on?: boolean;
  show?: number;
  /** The show was picked by name, not from the color wheel. */
  named?: boolean;
  /** Controller level, 0 (20%) to 4 (100%). */
  brightness?: number;
}

/**
 * ColorLogic light: a Lightbulb with on/off, brightness where the light
 * supports it, a color wheel that picks the closest steady color the light has,
 * and one Switch for each show picked in the settings.
 *
 * Plain on/off goes through the equipment command, not the light-show
 * command: show 0 is a real show (Voodoo Lounge), so it can't be used as
 * "off". Turning on without naming a show leaves the choice to the
 * controller, which keeps the last one.
 */
export class LightAccessory extends BaseAccessory {
  private service!: Service;
  private readonly on = new OptimisticValue(false);
  private readonly show = new OptimisticValue<number | null>(null);
  private readonly brightness = new OptimisticValue(FULL_BRIGHTNESS);
  private speed = NORMAL_SPEED;
  private readonly showSwitches: { show: LightShow; service: Service }[] = [];

  private shows: LightShow[] = [];
  /** What the wheel shows while a moving show plays. */
  private lastColor = WHITE;
  private wantedColor: Color | null = null;
  private colorSend: Promise<void> | null = null;
  private settleUntil = 0;

  private waiting: LightChange = {};
  private nextSend: Promise<void> | null = null;

  protected setup(): void {
    const { Service: S, Characteristic: C } = this.platform;
    this.service = this.getOrAddService(S.Lightbulb);
    this.service.setPrimaryService(true);
    this.service.setCharacteristic(C.Name, this.ctx.name);
    this.service
      .getCharacteristic(C.On)
      .onGet(() => this.readValue(this.on))
      .onSet((v) => this.setPower(v));

    if (this.ctx.lightV2) {
      this.service
        .getCharacteristic(C.Brightness)
        .onGet(() => toPercent(this.readValue(this.brightness)))
        .onSet((v) => this.setBrightness(v));
    } else if (this.service.testCharacteristic(C.Brightness)) {
      this.service.removeCharacteristic(
        this.service.getCharacteristic(C.Brightness),
      );
    }
    this.shows = showsForLight(this.ctx.lightType, !!this.ctx.lightV2);
    this.setupColor();
    this.setupShowSwitches();
  }

  private get hasColor(): boolean {
    return this.shows.some(colorOf);
  }

  private setupColor(): void {
    const { Characteristic: C } = this.platform;
    for (const [type, part] of [[C.Hue, 'hue'], [C.Saturation, 'saturation']] as const) {
      if (this.hasColor) {
        this.service
          .getCharacteristic(type)
          .onGet(() => {
            this.readValue(this.on);
            return this.color[part];
          })
          .onSet((v) => this.setColor({ [part]: Number(v) }));
      } else if (this.service.testCharacteristic(type)) {
        this.service.removeCharacteristic(this.service.getCharacteristic(type));
      }
    }
  }

  private get color(): Color {
    const now = colorOf(this.shows.find((s) => s.id === this.show.value));
    if (now) this.lastColor = now;
    return this.lastColor;
  }

  private setupShowSwitches(): void {
    const { Service: S, Characteristic: C } = this.platform;
    const wanted = new Set(this.platform.config.lightShows ?? []);
    const shows = this.shows.filter((s) => wanted.has(s.name));

    const keep = new Set(shows.map((s) => SHOW_SUBTYPE + s.id));
    for (const old of [...this.accessory.services]) {
      if (old.subtype?.startsWith(SHOW_SUBTYPE) && !keep.has(old.subtype)) {
        this.accessory.removeService(old);
      }
    }

    this.showSwitches.length = 0;
    for (const show of shows) {
      const subtype = SHOW_SUBTYPE + show.id;
      let service = this.accessory.getServiceById(S.Switch, subtype);
      if (!service) {
        service = this.accessory.addService(S.Switch, show.name, subtype);
        // Only when new, so a name the user changes in the Home app stays.
        service.addOptionalCharacteristic(C.ConfiguredName);
        service.setCharacteristic(C.ConfiguredName, show.name);
      }
      service
        .getCharacteristic(C.On)
        .onGet(() => this.readValue(this.on) && this.isPlaying(show))
        .onSet((v) => this.setShow(show, v));
      this.showSwitches.push({ show, service });
    }
  }

  onTelemetry(snap: TelemetrySnapshot): void {
    const node = this.telemetryNode(snap);
    // currentShow, speed and brightness keep their values while the light is
    // off, so only the power state says whether it is on.
    const state = Number(node?.['@_lightState'] ?? node?.['@_state']);
    if (!Number.isFinite(state)) return;
    this.report(this.on, !isLightOff(state));

    const show = Number(node['@_currentShow'] ?? NaN);
    if (Number.isInteger(show)) this.report(this.show, show);
    const speed = Number(node['@_speed'] ?? NaN);
    if (Number.isInteger(speed)) this.speed = speed;
    const level = Number(node['@_brightness'] ?? NaN);
    if (Number.isInteger(level) && level >= 0 && level <= FULL_BRIGHTNESS) {
      this.report(this.brightness, level);
    }
    this.publish();
  }

  protected reportsOn(snap: TelemetrySnapshot): boolean | undefined {
    const node = this.telemetryNode(snap);
    const state = Number(node?.['@_lightState'] ?? node?.['@_state']);
    return Number.isFinite(state) ? !isLightOff(state) : undefined;
  }

  protected publish(): void {
    const { Characteristic: C } = this.platform;
    if (!this.on.known && !this.on.isHeld) return;
    this.service.updateCharacteristic(C.On, this.on.value);
    if (this.ctx.lightV2) {
      this.service.updateCharacteristic(
        C.Brightness,
        toPercent(this.brightness.value),
      );
    }
    if (this.hasColor) {
      const { hue, saturation } = this.color;
      this.service.updateCharacteristic(C.Hue, hue);
      this.service.updateCharacteristic(C.Saturation, saturation);
    }
    for (const { show, service } of this.showSwitches) {
      service.updateCharacteristic(C.On, this.isPlaying(show));
    }
  }

  private isPlaying(show: LightShow): boolean {
    return this.on.value && this.show.value === show.id;
  }

  protected turnOff(): Promise<void> {
    return this.setPower(false);
  }

  private async setPower(value: CharacteristicValue): Promise<void> {
    const on = !!value;
    if (on) {
      this.requireInService();
      this.offTimer.start();
    }
    this.offAskedAt = on ? -Infinity : Date.now();
    const starts = this.offTimerMark();
    await this.applySet(this.ctx.name, this.on, on, () =>
      this.request({ on }),
    );
    if (!on) this.offTimer.offAccepted(starts);
    this.publish();
  }

  private async setBrightness(value: CharacteristicValue): Promise<void> {
    // HomeKit turns the light off separately; there is no 0% level.
    if (Number(value) <= 0) return;
    this.requireInService();
    if (await this.isTurningOff()) {
      this.publish();
      return;
    }
    const brightness = toLevel(Number(value));
    // The controller turns the light on for this, so say so.
    const isOff = !this.on.value;
    if (isOff) this.offTimer.start();
    const send = () => this.request(isOff ? { on: true, brightness } : { brightness });
    await Promise.all([
      this.applySet(`${this.ctx.name} brightness`, this.brightness, brightness, send),
      isOff && this.alsoOn(this.on, send),
    ]);
    this.publish();
  }

  /**
   * A scene that turns the light off can also save its brightness and color,
   * and they may arrive a moment later. They must not turn it on again.
   */
  private async isTurningOff(): Promise<boolean> {
    const justNow = () => Date.now() - this.offAskedAt < AFTER_OFF_MS;
    if (!justNow()) return false;
    // An "on" in the same request may still be on its way.
    await new Promise((resolve) => setImmediate(resolve));
    return justNow();
  }
  private offAskedAt = -Infinity;

  /** Hue and saturation arrive separately, so wait for both. */
  private async setColor(part: Partial<Color>): Promise<void> {
    this.requireInService();
    this.wantedColor = { ...(this.wantedColor ?? this.color), ...part };
    this.settleUntil = Date.now() + COLOR_SETTLE_MS;
    this.colorSend ??= new Promise((resolve) => setImmediate(resolve)).then(() => {
      const wanted = this.wantedColor!;
      this.wantedColor = null;
      this.colorSend = null;
      return this.pickColor(wanted);
    });
    return this.colorSend;
  }

  private async pickColor(wanted: Color): Promise<void> {
    // A scene also saves the wheel. Its own show, or "off", matters more.
    if (this.waiting.named || this.waiting.on === false || (await this.isTurningOff())) {
      setImmediate(() => this.publish());
      return;
    }
    const show = closestColor(wanted, this.shows);
    if (show) await this.play(show);
    // Homebridge stores the touched color after this returns; then correct it.
    setImmediate(() => this.publish());
  }

  private async play(show: LightShow, named = false): Promise<void> {
    const change = { on: true, show: show.id, named };
    if (named) this.offAskedAt = -Infinity;
    if (!this.on.value) this.offTimer.start();
    await Promise.all([
      this.applySet(`${this.ctx.name} show "${show.name}"`, this.show, show.id, () =>
        this.request(change),
      ),
      this.alsoOn(this.on, () => this.request(change)),
    ]);
  }

  private async setShow(
    show: LightShow,
    value: CharacteristicValue,
  ): Promise<void> {
    if (value) {
      this.requireInService();
      await this.play(show, true);
    } else if (this.isPlaying(show)) {
      // A scene that turns the light on also saves this switch as off.
      await new Promise((resolve) => setImmediate(resolve));
      const hasNewLook = this.waiting.on || this.waiting.show !== undefined;
      if (!hasNewLook && this.isPlaying(show)) await this.setPower(false);
    }
    // Picking one show turns the other show switches off, and the light on.
    this.publish();
  }

  /**
   * Queue a change. Changes made together (a scene setting power, show and
   * brightness), or while an earlier command is still being sent (dragging
   * the brightness slider), go out as one command with the latest values.
   */
  private request(change: LightChange): Promise<void> {
    Object.assign(this.waiting, change);
    this.tappedAt = nextTap();
    if (this.nextSend) return this.nextSend;
    const send = this.runSet(async (deadline) => {
      await new Promise((resolve) => setImmediate(resolve));
      const latest = Date.now() + MAX_SETTLE_MS;
      while (this.waiting.on !== false && Date.now() < Math.min(this.settleUntil, latest)) {
        const left = Math.min(this.settleUntil, latest) - Date.now();
        await new Promise((resolve) => setTimeout(resolve, left));
      }
      const next = this.waiting;
      this.waiting = {};
      this.nextSend = null;
      deadline.order = this.tappedAt;
      await this.send(next, deadline);
    });
    this.nextSend = send;
    // If its turn came too late, it was dropped without getting this far.
    const forget = () => {
      if (this.nextSend !== send) return;
      this.nextSend = null;
      this.waiting = {};
    };
    send.then(forget, forget);
    return send;
  }

  private tappedAt = 0;

  private async send(change: LightChange, deadline: Deadline): Promise<void> {
    const { mspSystemId, bowId, equipmentId } = this.ctx;
    const picksLook =
      change.show !== undefined || change.brightness !== undefined;
    if (change.on === false || !picksLook) {
      await this.platform.api.setEquipmentState(
        mspSystemId,
        bowId,
        equipmentId,
        change.on ? 1 : 0,
        deadline,
      );
      return;
    }
    const show = change.show ?? this.show.value;
    if (show === null) {
      // Guessing would switch the light to some other show.
      throw new Error('The controller has not reported the current show yet');
    }
    await this.platform.api.setLightShow(mspSystemId, bowId, equipmentId, {
      show,
      speed: this.speed,
      brightness: change.brightness ?? this.brightness.value,
      v2: !!this.ctx.lightV2,
    }, deadline);
  }
}

function toPercent(level: number): number {
  return (level + 1) * 20;
}

function toLevel(percent: number): number {
  return Math.max(0, Math.min(FULL_BRIGHTNESS, Math.ceil(percent / 20) - 1));
}
