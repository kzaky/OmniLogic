// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Khaled Zaky

import { CharacteristicValue, Service } from 'homebridge';
import { BaseAccessory } from './base-accessory';
import { OptimisticValue } from './optimistic-value';
import { TelemetrySnapshot } from '../omnilogic-api';
import { F_MAX, F_MIN, Range, clamp } from '../safety';

export class HeaterAccessory extends BaseAccessory {
  private service!: Service;
  private readonly targetTempC = new OptimisticValue(26);
  private readonly enabled = new OptimisticValue(false);
  private limitsF: Range = { min: F_MIN, max: F_MAX };
  /** Last setpoint the controller reported. */
  private reportedF: number | null = null;
  private isHeating: boolean | undefined;
  private readonly said = new Set<string>();

  protected setup(): void {
    this.limitsF = { min: this.ctx.min ?? F_MIN, max: this.ctx.max ?? F_MAX };
    this.service = this.getOrAddService(this.platform.Service.Thermostat);
    this.service.setCharacteristic(
      this.platform.Characteristic.Name,
      this.ctx.name,
    );

    this.service
      .getCharacteristic(this.platform.Characteristic.TargetHeatingCoolingState)
      .setProps({
        validValues: [
          this.platform.Characteristic.TargetHeatingCoolingState.OFF,
          this.platform.Characteristic.TargetHeatingCoolingState.HEAT,
        ],
      })
      .onGet(() =>
        this.readValue(this.enabled)
          ? this.platform.Characteristic.TargetHeatingCoolingState.HEAT
          : this.platform.Characteristic.TargetHeatingCoolingState.OFF,
      )
      .onSet(this.handleTargetStateSet.bind(this));

    this.service
      .getCharacteristic(this.platform.Characteristic.CurrentHeatingCoolingState)
      .setProps({
        validValues: [
          this.platform.Characteristic.CurrentHeatingCoolingState.OFF,
          this.platform.Characteristic.CurrentHeatingCoolingState.HEAT,
        ],
      })
      .onGet(() => {
        this.readValue(this.enabled);
        return this.currentState;
      });

    const minC = this.fToC(this.limitsF.min);
    const maxC = this.fToC(this.limitsF.max);
    const target = this.service.getCharacteristic(
      this.platform.Characteristic.TargetTemperature,
    );
    // A tile restored from an older version may hold a value outside the range.
    target.value = clamp(Number(target.value) || minC, { min: minC, max: maxC });
    target
      .setProps({ minValue: minC, maxValue: maxC, minStep: 0.5 })
      .onGet(() => this.inRange(this.readValue(this.targetTempC)))
      .onSet(this.handleTargetTempSet.bind(this));

    this.service
      .getCharacteristic(this.platform.Characteristic.CurrentTemperature)
      .onGet(() => {
        this.assertCurrent();
        const tempC = this.ctx.lastTempC;
        if (tempC === undefined) throw this.noResponse();
        return tempC;
      });

    const wantsF = (this.platform.config.temperatureUnits ?? 'F') === 'F';
    this.service.setCharacteristic(
      this.platform.Characteristic.TemperatureDisplayUnits,
      wantsF
        ? this.platform.Characteristic.TemperatureDisplayUnits.FAHRENHEIT
        : this.platform.Characteristic.TemperatureDisplayUnits.CELSIUS,
    );
  }

  onTelemetry(snap: TelemetrySnapshot): void {
    const node = this.telemetryNode(snap);
    const bow = this.bowTelemetry(snap);
    if (!node && !bow) return;

    const reportedF =
      Number(node?.['@_temp']) ||
      Number(bow?.['@_waterTemp']) ||
      Number(bow?.['@_temp']);
    const setpointF =
      Number(node?.['@_Current-Set-Point']) ||
      Number(node?.['@_currentSetPoint']) ||
      Number(node?.['@_settingsTemp']);

    if (Number.isFinite(reportedF) && reportedF > 0) {
      this.accessory.context.lastTempC = this.fToC(reportedF);
    }
    if (Number.isFinite(setpointF) && setpointF > 0) {
      this.reportedF = setpointF;
      this.report(this.targetTempC, this.fToC(setpointF));
    }
    // A reply without it must not show a running heater as off.
    const enabled = this.reportsOn(snap);
    if (enabled !== undefined) this.report(this.enabled, enabled);
    this.isHeating = this.readBurners(snap);
    this.publish();
  }

  protected reportsOn(snap: TelemetrySnapshot): boolean | undefined {
    const node = this.telemetryNode(snap);
    const enable = String(node?.['@_enable'] ?? '').toLowerCase();
    if (enable === '' && node?.['@_heaterState'] === undefined) return undefined;
    return ['true', 'yes', 'on'].includes(enable) || Number(enable) === 1 || Number(node['@_heaterState']) === 1;
  }

  private saidTooWarm = false;

  confirm(snap: TelemetrySnapshot): void {
    super.confirm(snap);
    if (!snap.fromHome) return;
    const setF = Number(this.telemetryNode(snap)?.['@_Current-Set-Point']);
    const isTooWarm = setF > this.limitsF.max && this.reportsOn(snap) === true;
    if (isTooWarm && !this.saidTooWarm) {
      this.platform.log.warn(
        `${this.ctx.name}: it is on and set to ${setF}°F, above the maximum of ${this.limitsF.max}°F. Someone may have set this at the controller.`,
      );
    }
    this.saidTooWarm = isTooWarm;
  }

  /** Whether it is heating now, or undefined if the controller doesn't say. */
  private readBurners(snap: TelemetrySnapshot): boolean | undefined {
    const states = (this.ctx.burnerIds ?? [])
      .map((id) => snap.byId.get(id)?.['@_heaterState'])
      .filter((v) => v !== undefined)
      .map(Number);
    if (!states.length) {
      this.sayOnce('the controller does not say whether it is running, so Apple Home shows Heating whenever it is switched on.');
      return undefined;
    }
    const odd = states.find((n) => !(n >= 0 && n <= 3));
    if (odd !== undefined) {
      this.sayOnce(`it reports a state this plugin doesn't know (${odd}), shown as heating. Please open an issue with this line.`);
    }
    // 0 is off, 2 paused and 3 cooling down.
    return states.some((n) => ![0, 2, 3].includes(n));
  }

  private sayOnce(text: string): void {
    if (this.said.has(text)) return;
    this.said.add(text);
    this.platform.log.info(`${this.ctx.name}: ${text}`);
  }

  private get currentState(): number {
    const { HEAT, OFF } = this.platform.Characteristic.CurrentHeatingCoolingState;
    return (this.isHeating ?? this.enabled.value) ? HEAT : OFF;
  }

  protected turnOff(): Promise<void> {
    return this.handleTargetStateSet(
      this.platform.Characteristic.TargetHeatingCoolingState.OFF,
    );
  }

  protected publish(): void {
    const enabled = this.enabled.value;
    const currentTempC = this.accessory.context.lastTempC;
    if (currentTempC !== undefined) {
      this.service.updateCharacteristic(
        this.platform.Characteristic.CurrentTemperature,
        currentTempC,
      );
    }
    if (this.targetTempC.known || this.targetTempC.isHeld) {
      this.service.updateCharacteristic(
        this.platform.Characteristic.TargetTemperature,
        this.inRange(this.targetTempC.value),
      );
    }
    if (!this.enabled.known && !this.enabled.isHeld) return;
    this.service.updateCharacteristic(
      this.platform.Characteristic.CurrentHeatingCoolingState,
      this.currentState,
    );
    this.service.updateCharacteristic(
      this.platform.Characteristic.TargetHeatingCoolingState,
      enabled
        ? this.platform.Characteristic.TargetHeatingCoolingState.HEAT
        : this.platform.Characteristic.TargetHeatingCoolingState.OFF,
    );
  }

  private async handleTargetStateSet(value: CharacteristicValue): Promise<void> {
    const want =
      value === this.platform.Characteristic.TargetHeatingCoolingState.HEAT;
    const { mspSystemId, bowId, equipmentId, name } = this.ctx;
    if (want) {
      this.requireReady();
      const { maxPoolTemperature, maxSpaTemperature } = this.platform.config;
      if (this.reportedF === null && (maxPoolTemperature ?? maxSpaTemperature) != null) {
        this.refuse('The controller has not said what temperature it is set to, and it may be above your maximum.');
      }
    }
    if (want) this.offTimer.start();
    const starts = this.offTimerMark();
    const sent = want ? this.platform.network?.expectOn(equipmentId) : undefined;
    await this.runApiSet(name, this.enabled, want, async (deadline) => {
      if (want && this.reportedF !== null && this.reportedF > this.limitsF.max) {
        // Otherwise turning it on would heat past the owner's limit.
        await this.platform.api.setHeaterSetpoint(
          mspSystemId,
          bowId,
          equipmentId,
          this.limitsF.max,
          deadline,
        );
        this.reportedF = this.limitsF.max;
      }
      await this.platform.api.setHeaterEnable(
        mspSystemId,
        bowId,
        equipmentId,
        want,
        deadline,
        this.limitsF.max,
      );
    }, !want).finally(sent);
    if (!want) this.offTimer.offAccepted(starts);
  }

  private async handleTargetTempSet(value: CharacteristicValue): Promise<void> {
    this.requireReady();
    const tempF = clamp(this.cToF(Number(value)), this.limitsF);
    // Store it the way telemetry will report it back, so the two can match.
    const tempC = this.fToC(tempF);
    await this.runApiSet(this.ctx.name, this.targetTempC, tempC, async (deadline) => {
      await this.platform.api.setHeaterSetpoint(
        this.ctx.mspSystemId,
        this.ctx.bowId,
        this.ctx.equipmentId,
        tempF,
        deadline,
      );
      this.reportedF = tempF;
    });
  }

  get isOn(): boolean {
    return this.enabled.value;
  }

  /** HomeKit rejects a value outside the range it was given. */
  private inRange(tempC: number): number {
    return clamp(tempC, {
      min: this.fToC(this.limitsF.min),
      max: this.fToC(this.limitsF.max),
    });
  }

  private fToC(f: number): number {
    return Math.round((((f - 32) * 5) / 9) * 2) / 2;
  }

  private cToF(c: number): number {
    return Math.round((c * 9) / 5 + 32);
  }
}
