// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Khaled Zaky

import { CharacteristicValue, Service } from 'homebridge';
import { BaseAccessory } from './base-accessory';
import { OptimisticValue } from './optimistic-value';
import { TelemetrySnapshot } from '../omnilogic-api';
import { clamp } from '../safety';
import { Deadline } from '../settings';
import { isEquipmentOn, saysOn } from '../status';

export function isPriming(node: any): boolean {
  return [2, 10].includes(Number(node['@_filterState']));
}

/** What a pump runs at now, or ran at last. Priming speed isn't its own. */
export function pumpSpeedToUse(node: any): number | undefined {
  const now = isPriming(node) ? [] : [node['@_filterSpeed'], node['@_pumpSpeed']];
  return [...now, node['@_lastSpeed']].map(Number).find((s) => s > 0 && s <= 100);
}

/**
 * Generic on/off equipment (pumps, chlorinator, relays).
 */
export class SwitchAccessory extends BaseAccessory {
  private service!: Service;
  protected readonly on = new OptimisticValue(false);
  /** Speed to turn a pump on at: what it runs at now, or ran at last. */
  protected pumpSpeed: number | null = null;

  protected setup(): void {
    // Left over if this pump had a speed slider before.
    const oldFan = this.accessory.getService(this.platform.Service.Fan);
    if (oldFan) this.accessory.removeService(oldFan);

    this.service = this.getOrAddService(this.platform.Service.Switch);
    this.service.setCharacteristic(
      this.platform.Characteristic.Name,
      this.ctx.name,
    );
    this.service
      .getCharacteristic(this.platform.Characteristic.On)
      .onGet(() => this.readValue(this.on))
      .onSet(this.handleOnSet.bind(this));
  }

  protected turnOff(): Promise<void> {
    return this.handleOnSet(false);
  }

  onTelemetry(snap: TelemetrySnapshot): void {
    const node = this.telemetryNode(snap);
    if (!node) return;
    if (this.ctx.kind === 'chlorinator' && (node['@_enable'] ?? '') === '') {
      this.reportUnconfirmed();
      this.on.known = false;
      return;
    }
    this.pumpSpeed = pumpSpeedToUse(node) ?? this.pumpSpeed ?? 100;
    this.report(this.on, isEquipmentOn(node));
    this.publish();
  }

  protected reportsOn(snap: TelemetrySnapshot): boolean | undefined {
    return saysOn(this.telemetryNode(snap));
  }

  protected publish(): void {
    if (!this.on.known && !this.on.isHeld) return;
    this.service.updateCharacteristic(
      this.platform.Characteristic.On,
      this.on.value,
    );
  }

  /** Don't let a missing answer look like success. */
  protected reportUnconfirmed(): void {
    if (!this.on.wasSet || this.saidUnconfirmed) return;
    this.saidUnconfirmed = true;
    this.platform.log.warn(
      `${this.ctx.name}: the controller accepted the command but doesn't report whether it is on. Check it in the OmniLogic app.`,
    );
  }
  private saidUnconfirmed = false;

  private async handleOnSet(value: CharacteristicValue): Promise<void> {
    const on = !!value;
    if (on) this.requireReady();
    const command = on ? this.onValue() : 0;
    if (on) this.offTimer.start();
    const starts = this.offTimerMark();
    await this.runApiSet(this.ctx.name, this.on, on, (deadline) =>
      this.send(command, deadline),
      !on,
    );
    if (!on) this.offAccepted(starts);
  }

  /** `starts` is -1 if an "on" was still on its way when "off" was sent. */
  protected offAccepted(starts: number): void {
    this.offTimer.offAccepted(starts);
  }

  protected send(command: number, deadline: Deadline): Promise<void> {
    return this.platform.api.setEquipmentState(
      this.ctx.mspSystemId,
      this.ctx.bowId,
      this.ctx.equipmentId,
      command,
      deadline,
    );
  }

  /** Pumps take a speed percentage; relays are plain 1/0. */
  private onValue(): number {
    switch (this.ctx.kind) {
      case 'relay':
        return 1;
      case 'filter':
      case 'pump':
      case 'spillover':
        // Before the first status, full speed would be a guess. A pump that
        // never reports a speed only knows on and off.
        if (this.pumpSpeed === null && !this.platform.latestTelemetry) {
          this.refuse('The controller has not reported its speed yet.');
        }
        return clamp(this.pumpSpeed ?? 100, {
          min: this.ctx.min ?? 1,
          max: this.ctx.max ?? 100,
        });
      default:
        return 100;
    }
  }
}
