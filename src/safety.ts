// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Khaled Zaky

import { EquipmentRef } from './xml-utils';

export const F_MIN = 50;
export const F_MAX = 104;

const FIRE_WORDS = new Set([
  'fire', 'fires', 'firepit', 'firepits', 'firebowl', 'firebowls', 'fireplace',
  'flame', 'flames', 'torch', 'torches', 'burner', 'burners',
]);

/**
 * Why this relay or pump may control a flame, or undefined if it doesn't seem
 * to. Installers can label a fire bowl as ordinary equipment, so names count.
 */
export function fireReason(
  equipment: EquipmentRef,
  notFireIds: ReadonlySet<number>,
): 'type' | 'name' | undefined {
  if (equipment.function === 'RLY_FIREPIT') return 'type';
  if (notFireIds.has(equipment.systemId)) return undefined;
  const words = equipment.name.toLowerCase().split(/[^a-z]+/);
  return words.some((w) => FIRE_WORDS.has(w)) ? 'name' : undefined;
}

export interface Range {
  min: number;
  max: number;
}

/** A controller's limits, kept inside `outer`, or null if they make no sense. */
export function usableRange(
  min: number | undefined,
  max: number | undefined,
  outer: Range,
): Range | null {
  if (min === undefined || max === undefined) return null;
  if (!Number.isFinite(min) || !Number.isFinite(max) || min < 0) return null;
  const range = { min: Math.max(min, outer.min), max: Math.min(max, outer.max) };
  return min <= max && range.min <= range.max ? range : null;
}

export const clamp = (n: number, range: Range): number =>
  Math.min(range.max, Math.max(range.min, n));

/** Whether the controller says it is in service or configuration mode. */
export function isServiced(status: { byId: Map<number, any> } | null): boolean {
  return [2, 3, 4].includes(Number(status?.byId.get(0)?.['@_state']));
}
