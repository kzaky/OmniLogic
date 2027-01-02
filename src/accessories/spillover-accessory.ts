// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Khaled Zaky

import { TelemetrySnapshot } from '../omnilogic-api';
import { Deadline } from '../settings';
import { isSpillingOver, isValveTurning } from '../spillover';
import { isEquipmentOn, saysOn } from '../status';
import { pumpSpeedToUse, SwitchAccessory } from './switch-accessory';

/**
 * Water spilling from the spa into the pool. Not yet confirmed on a real pool,
 * so it logs what the controller reports whenever that changes.
 */
export class SpilloverAccessory extends SwitchAccessory {
  private saidStatus = '';
  private byTimer = false;

  /** The pump reports it. */
  protected telemetryNode(snap: TelemetrySnapshot): any | undefined {
    return snap.byId.get(this.ctx.pumpId ?? -1);
  }

  onTelemetry(snap: TelemetrySnapshot): void {
    const node = this.telemetryNode(snap);
    if (!node) return;
    this.pumpSpeed = pumpSpeedToUse(node) ?? this.pumpSpeed ?? 100;
    this.logStatus(node);
    const isOn = isSpillingOver(node, isEquipmentOn(node));
    if (isOn === undefined) {
      if (isValveTurning(node)) return;
      this.reportUnconfirmed();
      this.on.known = false;
      return;
    }
    if (this.on.report(isOn)) {
      this.platform.log.warn(
        `${this.ctx.name}: the controller accepted your last change but still reports spillover ${isOn ? 'on' : 'off'}, so Apple Home shows that. If the water does the opposite of the switch, the valve may be plumbed in reverse. In that case, don't use this switch.`,
      );
    }
    this.publish();
  }

  protected reportsOn(snap: TelemetrySnapshot): boolean | undefined {
    const node = this.telemetryNode(snap);
    const isRunning = saysOn(node);
    if (isRunning === undefined) return undefined;
    if (!isRunning && !isValveTurning(node)) return false;
    const isOn = isSpillingOver(node, isRunning);
    if (isOn) this.settle(true);
    // Apple Home may have started this pump without the valve following. That
    // isn't "off", or its timer would end and leave the pump running.
    return isOn === false && isRunning && !this.ctx.spillSettled ? undefined : isOn;
  }

  protected turnOff(): Promise<void> {
    this.byTimer = true;
    return super.turnOff().finally(() => (this.byTimer = false));
  }

  protected async send(speed: number, deadline: Deadline): Promise<void> {
    if (speed > 0) this.settle(false);
    await this.platform.api.setSpillover(
      this.ctx.mspSystemId,
      this.ctx.bowId,
      speed,
      deadline,
      this.ctx.pumpId,
    );
  }

  protected offAccepted(starts: number): void {
    super.offAccepted(starts);
    // After the owner's own "off", a pump that still runs isn't ours to stop.
    if (!this.byTimer && starts !== -1) this.settle(true);
  }

  private settle(settled: boolean): void {
    if (this.ctx.spillSettled === settled) return;
    this.accessory.context.spillSettled = settled;
    this.save();
  }

  private logStatus(node: any): void {
    const [valve, state, reason] = ['valvePosition', 'filterState', 'whyFilterIsOn'].map(
      (key) => Number(node[`@_${key}`] ?? NaN),
    );
    const status = `valve position ${valve}, pump state ${state}, reason ${reason}`.replace(/NaN/g, 'not given');
    if (status === this.saidStatus) return;
    this.saidStatus = status;
    this.platform.log.info(`${this.ctx.name}: the controller reports ${status}.`);
  }
}
