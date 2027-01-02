// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Khaled Zaky

import { Service } from 'homebridge';
import { BaseAccessory } from './base-accessory';
import { TelemetrySnapshot } from '../omnilogic-api';

/** A contact sensor, because Apple Home can notify when one opens. */
export abstract class AlertAccessory extends BaseAccessory {
  private service!: Service;
  protected isOpen = false;

  protected setup(): void {
    const { Service: S, Characteristic: C } = this.platform;
    this.service = this.getOrAddService(S.ContactSensor);
    this.service.setCharacteristic(C.Name, this.ctx.name);
    this.service.getCharacteristic(C.ContactSensorState).onGet(() => {
      this.assertCurrent();
      if (!this.isKnown()) throw this.noResponse();
      return this.state;
    });
  }

  private get state(): number {
    const { CONTACT_DETECTED, CONTACT_NOT_DETECTED } =
      this.platform.Characteristic.ContactSensorState;
    return this.isOpen ? CONTACT_NOT_DETECTED : CONTACT_DETECTED;
  }

  protected isKnown(): boolean {
    return true;
  }

  onTelemetry(): void {
    this.publish();
  }

  protected publish(): void {
    if (this.isKnown()) this.push();
  }

  protected push(): void {
    this.service.updateCharacteristic(
      this.platform.Characteristic.ContactSensorState,
      this.state,
    );
  }
}

const isYes = (value: unknown) => /^(yes|true|on|1)$/i.test(String(value));
const isNo = (value: unknown) => /^(no|false|off|0)$/i.test(String(value));
/** Cooled down by this much, warming up again is worth another alert. */
const COOLED_F = 5;

/** Opens once for each time the spa is asked to heat, when it gets there. */
export class SpaReadyAccessory extends AlertAccessory {
  private warmChecks = 0;
  private coolChecks = 0;

  protected setup(): void {
    super.setup();
    this.isOpen = this.ctx.announcedF !== undefined;
  }

  protected onNewTelemetry(snap: TelemetrySnapshot): void {
    const heaters = (this.ctx.heaterIds ?? []).map((id) => snap.byId.get(id));
    const heater = heaters.find((n) => isYes(n?.['@_enable']));
    const targetF = Number(heater?.['@_Current-Set-Point']);
    if (heater && targetF > 0) {
      this.follow(targetF, snap);
    } else if (heaters.length && heaters.every((n) => isNo(n?.['@_enable']))) {
      // Only a clear "off" ends it; a reply can leave the heater out.
      this.announce(undefined);
    }
  }

  private follow(targetF: number, snap: TelemetrySnapshot): void {
    const announced = this.ctx.announcedF;
    // Asking for a higher temperature is a new request.
    if (announced !== undefined && targetF > announced) this.announce(undefined);
    else if (announced !== undefined && targetF < announced) this.announce(targetF);

    const bow = this.bowTelemetry(snap);
    const water = Number(bow?.['@_waterTemp']);
    // The reading is -1, or stops being live, while no water flows.
    if (!(water > 0) || !(Number(bow?.['@_flow'] ?? 1) > 0)) {
      this.warmChecks = 0;
      this.coolChecks = 0;
      return;
    }
    this.warmChecks = water >= targetF ? this.warmChecks + 1 : 0;
    this.coolChecks = water <= targetF - COOLED_F ? this.coolChecks + 1 : 0;
    if (this.coolChecks >= 2) this.announce(undefined);
    if (this.warmChecks >= 2) this.announce(targetF);
  }

  private announce(targetF: number | undefined): void {
    if (targetF === undefined) this.warmChecks = 0;
    if (this.ctx.announcedF === targetF) return;
    this.accessory.context.announcedF = targetF;
    this.isOpen = targetF !== undefined;
    this.save();
    this.publish();
  }
}

/** Opens when the controller is being serviced or Hayward lists an alarm. */
export class PoolAlertAccessory extends AlertAccessory {
  private last: boolean | null = null;
  private sameChecks = 0;

  protected setup(): void {
    super.setup();
    this.isOpen = this.ctx.alertOpen ?? false;
  }

  protected isKnown(): boolean {
    if (this.ctx.alertOpen === undefined) return false;
    // Without the alarms, "closed" would be a guess, also just after a restart.
    // An alert that was open may well still be.
    const { count, failing } = this.platform.alarms;
    return count !== undefined || this.platform.isBeingServiced() || (this.isOpen && !failing);
  }

  protected onNewTelemetry(): void {
    const { count } = this.platform.alarms;
    const reason = this.platform.isBeingServiced()
      ? 'the controller is in service or configuration mode'
      : count
        ? `Hayward lists ${count} alarm${count === 1 ? '' : 's'}. See the OmniLogic app for details`
        : count === undefined
          ? null
          : '';
    // Without the alarms, only the end of a service can be told.
    const isOver = reason === null && this.ctx.alertForService;
    const isWrong = isOver ? false : reason === null ? null : !!reason;
    if (count) this.accessory.context.alertForService = undefined;
    else if (reason && (count === 0 || !this.ctx.alertOpen)) {
      this.accessory.context.alertForService = true;
    }
    this.sameChecks = isWrong === this.last ? this.sameChecks + 1 : 1;
    this.last = isWrong;
    if (isWrong === null || this.sameChecks < 2 || this.ctx.alertOpen === isWrong) return;
    if (isWrong || this.ctx.alertOpen) {
      this.platform.log.info(`${this.ctx.name}: ${reason || 'nothing is reported any more'}.`);
    }
    this.isOpen = isWrong;
    this.accessory.context.alertOpen = isWrong;
    if (!isWrong) this.accessory.context.alertForService = undefined;
    this.save();
    // Even if the alarms are unknown now, or the next alert would be missed.
    this.push();
  }
}
