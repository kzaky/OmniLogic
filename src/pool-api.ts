// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Khaled Zaky

import { HaywardError } from './errors';
import type { OmniLogicApi } from './omnilogic-api';
import type { Deadline } from './settings';

/** What tiles and the platform need, whichever way it reaches the pool. */
export type PoolApi = Pick<
  OmniLogicApi,
  | 'stop' | 'recent' | 'getSites' | 'getMspConfig' | 'getTelemetry' | 'getAlarmCount'
  | 'setHeaterSetpoint' | 'setEquipmentState' | 'setLightShow'
> & {
  /** At home, it is only turned on if it is set to `maxF` or less. */
  setHeaterEnable(
    mspSystemId: number, bowId: number, heaterId: number, enabled: boolean, deadline?: Deadline, maxF?: number,
  ): Promise<void>;
  /** `pumpId` is the pump that makes the water spill over. */
  setSpillover(
    mspSystemId: number, bowId: number, speed: number, deadline?: Deadline, pumpId?: number,
  ): Promise<void>;
};

/** This can't be known over the route in use, which is not the same as "none". */
export class NotHereError extends HaywardError {}

/**
 * The controller address from the settings, or null without one. Anything that
 * isn't text counts as empty, and none of that is worth a word in the log.
 */
export function readAddress(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

export const ADDRESS_HINT =
  'An address looks like 192.168.1.50, with nothing before or after it, and no extra zeros as in 192.168.001.050.';

/**
 * An IPv4 address or a host name, with nothing else around it. With extra zeros
 * a computer can read 050 as 40, and so go to another device.
 */
export function isAddress(text: string): boolean {
  if (/^[\d.]+$/.test(text)) {
    return /^(\d{1,3}\.){3}\d{1,3}$/.test(text) && text.split('.').every((n) => +n <= 255 && !/^0\d/.test(n));
  }
  return (
    text.length <= 253 &&
    /^([a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?\.)*[a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?\.?$/i.test(text)
  );
}
