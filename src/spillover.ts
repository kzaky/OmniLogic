// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Khaled Zaky

import { fireReason, usableRange } from './safety';
import { BackyardTopology, BodyOfWater, EquipmentRef } from './xml-utils';

const VALVE_AT_SPILLOVER = 3;
/** Reasons to run that the published clients name after spillover. */
const RUNNING_FOR_SPILLOVER = [12, 13, 16, 17];
const VALVE_IS_TURNING = 6;

/**
 * The pump that makes this water spill over, or why there is no safe choice.
 * A pool and spa can share one pump, listed under only one of them.
 */
export function spilloverPump(
  topology: BackyardTopology,
  bow: BodyOfWater,
): { pump: EquipmentRef } | { why: string } {
  if (!bow.spillover) return { why: 'the controller does not list spillover for it' };
  const filters = bow.filters.length ? bow.filters : topology.bows.flatMap((b) => b.filters);
  if (filters.length !== 1) return { why: 'it is not clear which pump it uses' };
  const [pump] = filters;
  if (fireReason(pump, new Set())) return { why: 'its pump may control a flame' };
  if (pump.variableSpeed !== false && !usableRange(pump.min, pump.max, { min: 1, max: 100 })) {
    return { why: 'the controller sent no usable speed limits for its pump' };
  }
  return { pump };
}

export function isValveTurning(pump: any): boolean {
  return Number(pump?.['@_whyFilterIsOn']) === VALVE_IS_TURNING;
}

/** From the pump's status. Undefined while the valve turns, or if it doesn't say. */
export function isSpillingOver(pump: any, isRunning: boolean): boolean | undefined {
  if (!pump) return undefined;
  const [valve, reason] = [pump['@_valvePosition'], pump['@_whyFilterIsOn']].map(
    (v) => (v === undefined || v === '' ? undefined : Number(v)),
  );
  if (isValveTurning(pump)) return undefined;
  if (valve === undefined && reason === undefined) return undefined;
  return (
    isRunning &&
    (valve === VALVE_AT_SPILLOVER || RUNNING_FOR_SPILLOVER.includes(reason ?? -1))
  );
}
