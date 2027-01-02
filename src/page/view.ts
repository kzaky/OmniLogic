// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Khaled Zaky

import type { Changes, LastChange } from '../changes';
import { colorOf, showsForLight } from '../light-shows';
import type { TelemetrySnapshot } from '../omnilogic-api';
import { fireReason, isServiced } from '../safety';
import { isLightOff, isWindingDown, saysOn } from '../status';
import type { BackyardTopology, BodyOfWater, EquipmentRef, LightRef } from '../xml-utils';

/**
 * What the pool page shows, in plain words and numbers. Undefined always means
 * "the controller didn't say", which is never the same as off.
 */
export interface PageItem {
  id: number;
  kind: 'heater' | 'light' | 'pump' | 'chlorinator' | 'relay' | 'fire';
  name: string;
  /** The pool or spa it belongs to. */
  water: number;
  on?: boolean;
  /** Pumps: percent. */
  speed?: number;
  /** Heaters: what it is set to, in °F, and whether it burns right now. */
  targetF?: number;
  heating?: boolean;
  /** Pumps: what the controller is doing with it, if that isn't simply on or off. */
  doing?: 'priming' | 'paused' | 'stopping' | 'kept on';
  /** Lights: the color or show it plays. */
  show?: string;
  /** The color of that, unless it moves: hue 0-360 and saturation 0-100. */
  color?: [hue: number, saturation: number];
  /** When the plugin turns it off. */
  offAt?: number;
  /** Chlorinators: salt in parts per million, as the controller averages it. */
  saltPpm?: number;
  /** Chlorinators: salt as the cell measures it now. Missing while it isn't measuring. */
  saltNowPpm?: number;
}

export interface PageWater {
  id: number;
  name: string;
  isSpa: boolean;
  tempF?: number;
  /** When that was measured, if the water isn't being measured now. */
  tempFrom?: number;
  /** When it should reach what the heater is set to, judged by how fast it warms. */
  readyAt?: number;
  /** Only with a unit that measures them. No owner has confirmed these yet. */
  ph?: number;
  /** In millivolts. */
  orpMv?: number;
}

export interface PageState {
  /** "old" is shown as it was, never as it is. */
  status: 'starting' | 'live' | 'old';
  now: number;
  seenAt?: number;
  /** Read from the controller at home, because Hayward can't be reached. */
  atHome: boolean;
  service: boolean;
  /** Hayward marks the controller as offline. Left out otherwise, and without the Controller Offline Check. */
  offline?: true;
  /** False when the plugin is set to view only. Left out by older versions. */
  allowChanges?: boolean;
  /** The owner marked the pool as closed, so the plugin only turns things off. */
  closed?: true;
  /** How the last command ended. Left out when there was none since the plugin started. */
  lastChange?: LastChange;
  units: 'F' | 'C';
  pool?: string;
  airF?: number;
  waters: PageWater[];
  items: PageItem[];
}

export interface PageSource {
  topology: BackyardTopology | null;
  snap: TelemetrySnapshot | null;
  isCurrent: boolean;
  atHome: boolean;
  offline?: boolean;
  changes?: Changes;
  lastChange?: LastChange;
  units: 'F' | 'C';
  hiddenIds: ReadonlySet<number>;
  notFireIds: ReadonlySet<number>;
  offAt: ReadonlyMap<number, number>;
  /** Equipment that was known to be a flame before, if a reply leaves that out. */
  fireIds: ReadonlySet<number>;
}

const num = (value: unknown): number | undefined => {
  const n = value === undefined || value === '' ? NaN : Number(value);
  return Number.isFinite(n) ? n : undefined;
};
const inRange = (value: unknown, min: number, max: number): number | undefined => {
  const n = num(value);
  return n !== undefined && n >= min && n <= max ? n : undefined;
};

const MINUTE = 60_000;
/** A longer gap means the plugin missed part of the warming. */
const WARMING_GAP_MS = 10 * MINUTE;
const WARMING_STEPS = 5;
/** At first the sensor feels the cool water from the pipes, then the warm water. */
const SETTLING_MS = 4 * MINUTE;
/** Two steps closer together than this say little about the pace. */
const SHORTEST_PACE_MS = 3 * MINUTE;
/** No heater warms a spa faster than this, so it is the sensor that settles. */
const MAX_DEGREES_PER_MINUTE = 3;

/**
 * Keeps the last water temperatures, because a still pump measures nothing,
 * and how fast each water warms while its heater burns.
 */
export class PageView {
  private readonly lastTemps = new Map<number, { f: number; at: number }>();
  /**
   * The moments the reading went up by a degree or more, since the heater
   * began to burn. The first entry is only where it started: the controller
   * reports whole degrees, so nobody knows how long it had been at that one.
   */
  private readonly warming = new Map<number, { steps: { f: number; at: number }[]; seenAt: number; since: number }>();
  private readonly gapMs: number;

  constructor(pollMs = 0) {
    this.gapMs = Math.max(WARMING_GAP_MS, 2.5 * pollMs);
  }

  /** Call this for every status, whether or not anyone looks at the page. */
  note(snap: TelemetrySnapshot, topology?: BackyardTopology | null): void {
    for (const [id, node] of snap.byId) {
      const f = measuredF(node);
      if (f !== undefined) this.lastTemps.set(id, { f, at: snap.timestamp });
    }
    for (const bow of topology?.bows ?? []) this.noteWarming(bow, snap, topology!);
  }

  private noteWarming(bow: BodyOfWater, snap: TelemetrySnapshot, topology: BackyardTopology): void {
    const f = measuredF(snap.byId.get(bow.systemId));
    const at = snap.timestamp;
    if (f === undefined || !bow.heaters.some((h) => burning(h, snap, topology))) {
      this.warming.delete(bow.systemId);
      return;
    }
    const known = this.warming.get(bow.systemId);
    const last = known?.steps.at(-1);
    const isJump = known && last && f - last.f > 1 &&
      f - last.f > (MAX_DEGREES_PER_MINUTE * (at - known.seenAt)) / MINUTE;
    // A reading between two degrees goes back and forth, so one less is no cooling.
    if (!known || !last || at - known.seenAt > this.gapMs || at < known.seenAt || f < last.f - 1 || isJump) {
      this.warming.set(bow.systemId, { steps: [{ f, at }], seenAt: at, since: at });
      return;
    }
    known.seenAt = at;
    if (last.at - known.since < SETTLING_MS && known.steps.length === 1) {
      known.steps = [{ f, at }];
      return;
    }
    if (f > last.f) {
      known.steps.push({ f, at });
      // Keep where it started out of the sums: drop from the second entry.
      if (known.steps.length > WARMING_STEPS + 1) known.steps.splice(1, 1);
    }
  }

  /**
   * Two moments at which it got warmer give a pace. Fewer give none, and so
   * does a pace that says it should have been there already.
   */
  private readyAt(bow: BodyOfWater, tempF: number, snap: TelemetrySnapshot, now: number, source: PageSource): number | undefined {
    const heater = bow.heaters.find((h) => !source.hiddenIds.has(h.systemId) && burning(h, snap, source.topology!));
    const targetF = heater && inRange(snap.byId.get(heater.systemId)?.['@_Current-Set-Point'], 32, 120);
    const steps = this.warming.get(bow.systemId)?.steps.slice(1) ?? [];
    const [first, last] = [steps[0], steps.at(-1)];
    if (!targetF || !first || !last || last.at - first.at < SHORTEST_PACE_MS || last.f - tempF > 1 || targetF <= tempF) return undefined;
    const msPerDegree = (last.at - first.at) / (last.f - first.f);
    const at = last.at + (targetF - last.f) * msPerDegree;
    if (at <= now || at - now > 12 * 60 * MINUTE) return undefined;
    // "About": to five minutes, and never earlier than the sums say.
    return Math.ceil(at / (5 * MINUTE)) * 5 * MINUTE;
  }

  read(source: PageSource): PageState {
    const { topology, snap } = source;
    const now = Date.now();
    // From the future means that the clock was set back, so nobody knows how old it is.
    const isCurrent = source.isCurrent && !!snap && snap.timestamp - now < 2 * MINUTE;
    const state: PageState = {
      status: !topology || !snap ? 'starting' : isCurrent ? 'live' : 'old',
      now,
      atHome: source.atHome,
      service: isServiced(snap),
      ...(source.offline ? { offline: true as const } : {}),
      ...(source.changes ? { allowChanges: source.changes !== 'none' } : {}),
      ...(source.changes === 'off-only' ? { closed: true as const } : {}),
      ...(source.lastChange && !source.hiddenIds.has(source.lastChange.id) ? { lastChange: source.lastChange } : {}),
      units: source.units,
      waters: [],
      items: [],
    };
    if (!topology || !snap) return state;
    const air = inRange(snap.byId.get(0)?.['@_airTemp'], -40, 140);
    return {
      ...state,
      seenAt: snap.timestamp,
      pool: topology.backyardName,
      airF: air === -1 ? undefined : air,
      waters: topology.bows
        .filter((bow) => !source.hiddenIds.has(bow.systemId))
        .map((bow) => this.water(bow, snap, source, isCurrent ? now : undefined)),
      items: topology.bows
        .flatMap((bow) => itemsOf(bow, snap, source))
        .filter((item) => !source.hiddenIds.has(item.id)),
    };
  }

  private water(bow: BodyOfWater, snap: TelemetrySnapshot, source: PageSource, now?: number): PageWater {
    const water = { id: bow.systemId, name: bow.name, isSpa: bow.type === 'BOW_SPA', ...chemistryOf(bow, snap) };
    const tempF = measuredF(snap.byId.get(bow.systemId));
    if (tempF !== undefined) {
      const readyAt = now === undefined ? undefined : this.readyAt(bow, tempF, snap, now, source);
      return readyAt === undefined ? { ...water, tempF } : { ...water, tempF, readyAt };
    }
    const last = this.lastTemps.get(bow.systemId);
    return last ? { ...water, tempF: last.f, tempFrom: last.at } : water;
  }
}

/**
 * The controller reports -1 while no water flows past the sensor, or keeps its
 * last value and says that nothing flows.
 */
const measuredF = (node: any): number | undefined =>
  num(node?.['@_flow']) === 0 ? undefined : inRange(node?.['@_waterTemp'], 1, 140);

/** More salt than seawater is not a reading, and neither is none at all. */
const ppm = (value: unknown): number | undefined => {
  const n = inRange(value, 1, 20_000);
  return n === undefined ? undefined : Math.round(n);
};

/** An average of 0 means the controller has none yet, and 0 now that the cell isn't measuring. */
function saltOf(node: any): Partial<PageItem> {
  const salt: Partial<PageItem> = {};
  const average = ppm(node?.['@_avgSaltLevel']);
  const now = ppm(node?.['@_instantSaltLevel']);
  if (average !== undefined) salt.saltPpm = average;
  if (now !== undefined) salt.saltNowPpm = now;
  return salt;
}

/**
 * A unit that isn't there reports nothing, or 0, or -1. None of those is a
 * reading, and neither is a pH outside the scale.
 */
function chemistryOf(bow: BodyOfWater, snap: TelemetrySnapshot): Pick<PageWater, 'ph' | 'orpMv'> {
  const out: Pick<PageWater, 'ph' | 'orpMv'> = {};
  for (const id of bow.chemistryIds ?? []) {
    const node = id > 0 ? snap.byId.get(id) : undefined;
    const ph = num(node?.['@_ph']);
    const orp = inRange(node?.['@_orp'], 1, 2000);
    if (out.ph === undefined && ph !== undefined && ph > 0 && ph <= 14) out.ph = Math.round(ph * 10) / 10;
    if (out.orpMv === undefined && orp !== undefined) out.orpMv = Math.round(orp);
  }
  return out;
}

function itemsOf(bow: BodyOfWater, snap: TelemetrySnapshot, source: PageSource): PageItem[] {
  const item = (kind: PageItem['kind'], e: EquipmentRef, more: Partial<PageItem>, fallback: string): PageItem => {
    const isFire = (kind === 'pump' || kind === 'relay') &&
      (!!fireReason(e, source.notFireIds) || source.fireIds.has(e.systemId));
    const about: PageItem = {
      id: e.systemId,
      kind: isFire ? 'fire' : kind,
      name: kind === 'heater' ? `${bow.name} Heater` : e.name || `${bow.name} ${fallback}`,
      water: bow.systemId,
      on: saysOn(snap.byId.get(e.systemId)),
      offAt: source.offAt.get(e.systemId),
      ...more,
    };
    // Nothing is left to turn off.
    return about.on === false ? { ...about, offAt: undefined } : about;
  };
  const node = (e: EquipmentRef) => snap.byId.get(e.systemId);
  const pump = (e: EquipmentRef) => {
    const speed = inRange(node(e)?.['@_filterSpeed'] ?? node(e)?.['@_pumpSpeed'], 1, 100);
    const doing = pumpPhase(node(e));
    // While it primes, it reports the speed of that and not the one it is set to.
    return item('pump', e, { doing, speed: e.variableSpeed && doing !== 'priming' ? speed : undefined }, 'Pump');
  };
  return [
    ...bow.heaters.map((h) => item('heater', h, {
      on: heaterOn(node(h)),
      targetF: inRange(node(h)?.['@_Current-Set-Point'], 32, 120),
      heating: burning(h, snap, source.topology!),
    }, 'Heater')),
    ...bow.lights.map((l) => item('light', l, lightState(l, node(l)), 'Light')),
    ...[...bow.filters, ...bow.pumps].map(pump),
    ...bow.chlorinators.map((c) => item('chlorinator', c, saltOf(node(c)), 'Chlorinator')),
    ...bow.relays.map((r) => item('relay', r, {}, 'Relay')),
  ];
}

function pumpPhase(node: any): PageItem['doing'] {
  const state = num(node?.['@_filterState']);
  if (state === 2 || state === 10) return 'priming';
  if (state === 7) return 'paused';
  if (state === 3 || state === 4 || state === 6) return 'stopping';
  return isWindingDown(node) ? 'kept on' : undefined;
}

function heaterOn(node: any): boolean | undefined {
  const enable = String(node?.['@_enable'] ?? '');
  if (/^(yes|true|on|1)$/i.test(enable)) return true;
  return /^(no|false|off|0)$/i.test(enable) ? false : undefined;
}

/**
 * 0 is off, 2 paused and 3 cooling down. A pool and a spa can share a burner,
 * and then it only says something about the one heater that is switched on.
 */
function burning(heater: EquipmentRef, snap: TelemetrySnapshot, topology: BackyardTopology): boolean | undefined {
  const ids = heater.burnerIds ?? [];
  const states = ids.map((id) => inRange(snap.byId.get(id)?.['@_heaterState'], 0, 3));
  if (states.includes(1)) {
    const on = (h: EquipmentRef) => heaterOn(snap.byId.get(h.systemId));
    const others = topology.bows.flatMap((bow) => bow.heaters)
      .filter((h) => h.systemId !== heater.systemId && h.burnerIds?.some((id) => ids.includes(id)));
    if (!others.length) return true;
    return on(heater) && others.every((h) => on(h) === false) ? true : undefined;
  }
  return states.length && !states.includes(undefined) ? false : undefined;
}

function lightState(light: LightRef, node: any): Partial<PageItem> {
  const state = inRange(node?.['@_lightState'], 0, 7);
  if (state === undefined) return { on: undefined };
  const id = num(node?.['@_currentShow']);
  const show = showsForLight(light.type, !!light.v2).find((s) => s.id === id);
  const color = colorOf(show);
  return { on: !isLightOff(state), show: show?.name, color: color && [color.hue, color.saturation] };
}
