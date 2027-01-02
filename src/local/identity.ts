// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Khaled Zaky

import { AccessoryContext } from '../types';
import { BackyardTopology } from '../xml-utils';

/** One thing the plugin knows is part of the owner's pool. */
export interface KnownPart {
  kind: string;
  id: number;
  bowId: number;
  /** Undefined in a tile from an older version. */
  name?: string;
  /** The model of a light or pump, or pool or spa. */
  type?: string;
  /** What a relay or pump is for. */
  function?: string;
}

/**
 * Whether a tile proves that the controller has something. A wrong `true` would
 * make the plugin take the owner's controller for another one, so the compiler
 * asks for an answer for every new kind.
 */
const IS_PART: Record<AccessoryContext['kind'], boolean> = {
  heater: true, light: true, pump: true, filter: true, chlorinator: true, relay: true, temperature: true,
  airTemperature: false, spaReady: false, poolAlert: false, pumpAlert: false, heaterAlert: false,
  offlineAlert: false, spillover: false, theme: false,
};

export function partsOf(topology: BackyardTopology): KnownPart[] {
  const yard: KnownPart[] = topology.yard.map((e) => ({
    kind: e.kind.toLowerCase(), id: e.systemId, bowId: 0, name: e.name, type: e.type, function: e.function,
  }));
  return yard.concat(topology.bows.flatMap((bow) => {
    const at = (kind: string, list: { systemId: number; name: string; type?: string; function?: string }[]) =>
      list.map((e) => ({
        kind, id: e.systemId, bowId: bow.systemId, name: e.name, type: e.type, function: e.function,
      }));
    return [
      { kind: 'water', id: bow.systemId, bowId: bow.systemId, name: bow.name, type: bow.type },
      ...at('heater', bow.heaters), ...at('light', bow.lights), ...at('filter', bow.filters),
      ...at('pump', bow.pumps), ...at('relay', bow.relays), ...at('chlorinator', bow.chlorinators),
    ];
  }));
}

/** What the saved tiles say about the pool, for a start without the internet. */
export function partsOfTiles(tiles: AccessoryContext[]): KnownPart[] {
  const parts = new Map<string, KnownPart>();
  for (const t of tiles) {
    // A tile the controller had already stopped listing says nothing now.
    if (!IS_PART[t.kind] || t.unlisted) continue;
    parts.set(`water ${t.bowId}`, {
      kind: 'water', id: t.bowId, bowId: t.bowId, name: t.bowName, type: t.reported?.bowType,
    });
    if (t.kind === 'temperature') continue;
    parts.set(`${t.kind} ${t.equipmentId}`, {
      kind: t.kind, id: t.equipmentId, bowId: t.bowId, name: t.equipmentName, type: t.lightType,
    });
  }
  return [...parts.values()];
}

/**
 * Whether the controller at the address is the pool we know. Every known part
 * must be there with the same ID, kind, place and name, because a wrong answer
 * would control someone else's heater. More equipment than we know is fine.
 */
export function compare(known: KnownPart[], found: KnownPart[]): 'same' | 'different' | 'unknown' {
  // Water alone is not enough: nearly every controller has a "Pool" with ID 1.
  if (!known.some((k) => k.kind !== 'water' && k.name)) return 'unknown';
  const at = new Map(found.map((f) => [`${f.kind} ${f.id}`, f]));
  const isSame = known.every((k) => {
    const f = at.get(`${k.kind} ${k.id}`);
    return (
      !!f &&
      f.bowId === k.bowId &&
      (k.name === undefined || k.name === f.name) &&
      (k.type === undefined || f.type === undefined || k.type === f.type) &&
      (k.function === undefined || f.function === undefined || k.function === f.function)
    );
  });
  return isSame ? 'same' : 'different';
}

/** The pool that most of these tiles belong to. */
export function mostCommonSite(tiles: AccessoryContext[]): number | null {
  const count = new Map<number, number>();
  for (const { mspSystemId: id } of tiles) if (id > 0) count.set(id, (count.get(id) ?? 0) + 1);
  return [...count].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}
