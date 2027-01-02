// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Khaled Zaky

import { Service } from 'homebridge';
import { BaseAccessory } from './base-accessory';
import { TelemetrySnapshot } from '../omnilogic-api';

export class TemperatureSensorAccessory extends BaseAccessory {
  private service!: Service;

  protected setup(): void {
    this.service = this.getOrAddService(
      this.platform.Service.TemperatureSensor,
    );
    this.service.setCharacteristic(
      this.platform.Characteristic.Name,
      this.ctx.name,
    );
    this.service
      .getCharacteristic(this.platform.Characteristic.CurrentTemperature)
      .setProps({ minValue: -50, maxValue: 100, minStep: 0.1 })
      .onGet(() => {
        this.assertCurrent();
        const tempC = this.ctx.lastTempC;
        // Never had a reading: say so instead of inventing one.
        if (tempC === undefined) throw this.noResponse();
        return tempC;
      });
    this.publish();
  }

  onTelemetry(snap: TelemetrySnapshot): void {
    const tempF = this.ctx.kind === 'airTemperature' ? airTempF(snap) : this.waterTempF(snap);
    if (tempF === undefined) {
      // Air is always there to measure, so without a reading the sensor is broken.
      if (this.ctx.kind === 'airTemperature') this.accessory.context.lastTempC = undefined;
      return;
    }
    this.accessory.context.lastTempC =
      Math.round((((tempF - 32) * 5) / 9) * 10) / 10;
    this.publish();
  }

  protected publish(): void {
    const tempC = this.accessory.context.lastTempC;
    if (tempC === undefined) return;
    this.service.updateCharacteristic(
      this.platform.Characteristic.CurrentTemperature,
      tempC,
    );
  }

  private waterTempF(snap: TelemetrySnapshot): number | undefined {
    const bow = this.bowTelemetry(snap);
    const tempF =
      Number(bow?.['@_waterTemp']) ||
      Number(bow?.['@_temp']) ||
      Number(bow?.['@_currentTemp']);
    // The controller reports -1 while no water flows past the sensor; keep
    // the last real reading.
    return tempF > 0 ? tempF : undefined;
  }
}

function airTempF(snap: TelemetrySnapshot): number | undefined {
  const raw = snap.byId.get(0)?.['@_airTemp'];
  const tempF = raw === undefined || raw === '' ? NaN : Number(raw);
  // -1 and 255 mean "no reading". A real -1°F is so rare that hiding it is
  // better than showing it for a broken sensor.
  return tempF >= -40 && tempF <= 140 && tempF !== -1 ? tempF : undefined;
}
