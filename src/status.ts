// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Khaled Zaky

const LEVELS = ['filterSpeed', 'speed', 'pumpState', 'valveActuatorState'];

export function isEquipmentOn(node: any): boolean {
  // 0 and 3 to 5 are kinds of off for a relay; 2 is on, waiting for the pump.
  const relay = node['@_relayState'] ?? node['@_switchState'];
  if (relay !== undefined) return [1, 2].includes(Number(relay));
  // A relay that drives a valve is a relay in the config, but reports the last.
  if (LEVELS.some((key) => Number(node[`@_${key}`]) > 0)) return true;
  return /^(1|yes|true|on)$/i.test(String(node['@_enable'] ?? ''));
}

/** On or off if it clearly says so. A suspended pump comes back by itself. */
export function saysOn(node: any): boolean | undefined {
  if (!node || Number(node['@_filterState']) === 7) return undefined;
  const relay = node['@_relayState'] ?? node['@_switchState'];
  if (relay !== undefined && ![0, 1, 2].includes(Number(relay))) return undefined;
  const says = [relay, ...LEVELS.map((key) => node[`@_${key}`]), node['@_enable']]
    .filter((v) => v !== undefined && v !== '');
  if (!says.length) return undefined;
  if (isEquipmentOn(node)) return true;
  // A word nobody knows is no proof that something is off.
  return says.every((v) => /^(-?\d+(\.\d+)?|no|false|off)$/i.test(String(v))) ? false : undefined;
}

const OFF_STATES = new Set([0, 1, 7]);
export const isLightOff = (state: number): boolean => OFF_STATES.has(state);

/** The same for whatever has this ID, when nobody says what it is. */
export function saysAnyOn(node: any): boolean | undefined {
  const light = node?.['@_lightState'];
  if (light !== undefined) return /^\d+$/.test(String(light)) ? !isLightOff(Number(light)) : undefined;
  return saysOn(node);
}

/** Waiting to stop, cooling a heater down, or kept on by the controller. */
const WINDING_DOWN = new Set([3, 4, 5, 6, 8, 11]);
export const isWindingDown = (node: any): boolean => WINDING_DOWN.has(Number(node?.['@_filterState']));

const PLAIN = /^(\d+|yes|no|true|false|on|off)$/i;
const plainState = (node: any): boolean | undefined => {
  const values = ['relayState', 'switchState', 'lightState', ...LEVELS, 'enable'].map((key) => node[`@_${key}`]);
  return values.every((v) => v === undefined || PLAIN.test(String(v))) ? saysAnyOn(node) : undefined;
};
/** Only one that is surely in °F. */
const plainSetpoint = (node: any): number | undefined => {
  const f = Number(node['@_Current-Set-Point']);
  return f >= 50 && f <= 110 ? Math.round(f) : undefined;
};
const differ = <T>(a: T | undefined, b: T | undefined) => a !== undefined && b !== undefined && a !== b;

/**
 * Whether two statuses of one pool can't both be right. Only what both clearly
 * say counts: whether something is on, and how warm a heater is set. Anything
 * written in a way we don't know could mean the same thing.
 */
export function disagree(a: Map<number, any>, b: Map<number, any>): boolean {
  return [...a].some(([id, node]) => {
    const other = b.get(id);
    if (!id || !other) return false;
    // A theme's state isn't equipment.
    if ([node, other].some((n) => n['@_groupState'] !== undefined)) return false;
    return differ(plainState(node), plainState(other)) || differ(plainSetpoint(node), plainSetpoint(other));
  });
}
