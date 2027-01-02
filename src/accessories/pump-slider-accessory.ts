// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Khaled Zaky

import { CharacteristicValue, Service } from 'homebridge';
import { BaseAccessory } from './base-accessory';
import { OptimisticValue } from './optimistic-value';
import { isPriming, pumpSpeedToUse } from './switch-accessory';
import { isEquipmentOn, saysOn } from '../status';
import { TelemetrySnapshot } from '../omnilogic-api';
import { clamp } from '../safety';
import { Deadline, nextTap } from '../settings';

/** Wait this long for the finger to stop moving before sending a speed. */
const SETTLE_MS = 600;

/**
 * A variable-speed pump with a speed slider. Apple Home has no pump with a
 * slider, so it's a fan there; that's why owners choose it for each pump.
 */
export class PumpSliderAccessory extends BaseAccessory {
  private service!: Service;
  private readonly on = new OptimisticValue(false);
  private readonly speed = new OptimisticValue(100);
  private priming = false;
  /** The speed to send next, or null if an "off" came after it. */
  private wanted: number | null = null;
  private nextSend: Promise<void> | null = null;
  private tappedAt = 0;

  protected setup(): void {
    const { Service: S, Characteristic: C } = this.platform;
    const oldSwitch = this.accessory.getService(S.Switch);
    if (oldSwitch) this.accessory.removeService(oldSwitch);
    this.service = this.getOrAddService(S.Fan);
    this.service.setCharacteristic(C.Name, this.ctx.name);
    this.service
      .getCharacteristic(C.On)
      .onGet(() => this.readValue(this.on))
      .onSet((v) => this.setPower(v));
    this.service
      .getCharacteristic(C.RotationSpeed)
      .onGet(() => this.readValue(this.speed))
      .onSet((v) => this.setSpeed(v));
  }

  onTelemetry(snap: TelemetrySnapshot): void {
    const node = this.telemetryNode(snap);
    if (!node) return;
    this.priming = isPriming(node);
    this.report(this.on, isEquipmentOn(node));
    const speed = pumpSpeedToUse(node);
    if (speed !== undefined) this.report(this.speed, speed);
    this.publish();
  }

  protected reportsOn(snap: TelemetrySnapshot): boolean | undefined {
    return saysOn(this.telemetryNode(snap));
  }

  protected publish(): void {
    const { Characteristic: C } = this.platform;
    if (this.on.known || this.on.isHeld) {
      this.service.updateCharacteristic(C.On, this.on.value);
    }
    if (this.speed.known || this.speed.isHeld) {
      this.service.updateCharacteristic(C.RotationSpeed, this.speed.value);
    }
  }

  private async setPower(value: CharacteristicValue): Promise<void> {
    if (!value) return this.turnOff();
    this.requireReady();
    // Dragging the slider also says "on"; let the speed it sets win.
    if (this.wanted === null && !this.speed.known) {
      this.refuse('The controller has not reported its speed yet.');
    }
    const speed = this.wanted ?? this.allowed(this.speed.value);
    this.offTimer.start();
    await this.applySet(this.ctx.name, this.on, true, () => this.queue(speed));
    this.publish();
  }

  private async setSpeed(value: CharacteristicValue): Promise<void> {
    if (Number(value) <= 0) return this.turnOff();
    this.requireReady();
    if (this.priming) {
      this.refuse('The pump is priming, and the controller sets its speed until that is done.');
    }
    const speed = this.allowed(Number(value));
    if (!this.on.value) this.offTimer.start();
    await Promise.all([
      this.applySet(`${this.ctx.name} speed`, this.speed, speed, () => this.queue(speed)),
      this.alsoOn(this.on, () => this.queue(speed)),
    ]);
    this.publish();
  }

  /** Goes ahead of everything, and cancels a speed that hasn't been sent yet. */
  protected async turnOff(): Promise<void> {
    this.wanted = null;
    const starts = this.offTimerMark();
    await this.runApiSet(this.ctx.name, this.on, false, (deadline) =>
      this.send(0, deadline),
      true,
    );
    this.offTimer.offAccepted(starts);
    this.publish();
  }

  private allowed(percent: number): number {
    const max = this.ctx.max ?? 100;
    let min = this.ctx.min ?? 1;
    const heating = (this.ctx.heaterIds ?? []).some((id) => this.platform.isHeaterOn(id));
    if (heating && this.ctx.heaterMinSpeed && this.ctx.heaterMinSpeed > min) {
      min = Math.min(this.ctx.heaterMinSpeed, max);
      if (percent < min) {
        this.platform.log.info(
          `${this.ctx.name}: kept at ${min}%, the slowest your heater can run at. Turn the heater off first to go slower.`,
        );
      }
    }
    return Math.round(clamp(percent, { min, max }));
  }

  private queue(speed: number): Promise<void> {
    this.wanted = speed;
    this.tappedAt = nextTap();
    this.nextSend ??= new Promise((resolve) => setTimeout(resolve, SETTLE_MS)).then(() => {
      this.nextSend = null;
      const next = this.wanted;
      this.wanted = null;
      if (next === null) return;
      const order = this.tappedAt;
      return this.runSet((deadline) => this.send(next, Object.assign(deadline, { order })));
    });
    return this.nextSend;
  }

  private send(percent: number, deadline: Deadline): Promise<void> {
    const { mspSystemId, bowId, equipmentId } = this.ctx;
    return this.platform.api.setEquipmentState(
      mspSystemId,
      bowId,
      equipmentId,
      percent,
      deadline,
    );
  }
}
