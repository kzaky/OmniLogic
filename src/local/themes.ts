// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Khaled Zaky

import type { TelemetrySnapshot } from '../omnilogic-api';
import { UNREADABLE } from '../errors';
import { F_MAX, F_MIN, fireReason } from '../safety';
import { saysOn } from '../status';
import { AccessoryContext, OmniLogicPlatformConfig } from '../types';
import { BackyardTopology, EquipmentRef } from '../xml-utils';
import { KnownPart, partsOf } from './identity';

/**
 * A theme, which the controller calls a group: a stored list of commands that
 * run together. This shape comes from @rygine/omnilogic-local-sdk 1.0.1 (MIT),
 * the only source that reads it. The names inside a stored command are an
 * assumption, so anything unexpected makes the whole theme unreadable.
 */
export interface Theme {
  id: number;
  name: string;
  /** Null when the plugin can't tell everything that is in it. */
  steps: ThemeStep[] | null;
}

export interface ThemeStep {
  equipmentId: number;
  /** What this command is for. Anything else means that it was misread. */
  kinds: KnownPart['kind'][];
  turnsOn: boolean;
  /** Where the command says that it is. */
  poolId?: number;
  /** What a pump is set to. For one with a single speed, 1 and 100 mean on. */
  speed?: number;
  /** The °F a heater is set to. */
  setF?: number;
}

const list = (v: any): any[] => [v ?? []].flat();
const plain = (name: unknown) => String(name ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
const hasOnly = (node: any, keys: string[]) =>
  !!node && typeof node === 'object' && !Array.isArray(node) &&
  Object.keys(node).every((k) => keys.includes(k));

/** Every theme the controller lists, or null when this reply doesn't say. */
function readThemes(config: any): Theme[] | null {
  if (config?.Groups === undefined) return null;
  const themes = new Map<number, Theme>();
  for (const g of list(config.Groups).flatMap((groups) => list(groups?.Group)).slice(0, 200)) {
    const id = Number(g?.['System-Id']);
    if (!Number.isInteger(id) || id <= 0) continue;
    const name = String(g.Name ?? '').trim() || `Theme ${id}`;
    // With the same ID twice, nobody knows which one would run.
    themes.set(id, { id, name, steps: themes.has(id) ? null : readSteps(g) });
  }
  return [...themes.values()];
}

function readSteps(group: any): ThemeStep[] | null {
  if (!hasOnly(group, ['System-Id', 'Name', 'Icon-Id', 'Countdown-Timer', 'Request'])) return null;
  const steps = list(group.Request).map(readStep);
  return steps.length && !steps.includes(null) ? (steps as ThemeStep[]) : null;
}

const SCHEDULE = [
  'iscountdowntimer', 'starttimehours', 'starttimeminutes', 'endtimehours', 'endtimeminutes',
  'daysactive', 'recurring',
];
const LIGHT = {
  id: ['lightid', 'equipmentid'], level: ['show', 'data'],
  also: ['speed', 'brightness', 'reserved', ...SCHEDULE], kinds: ['light'],
};
/** All the plugin understands: whose ID, what level, and what else may be there. */
const COMMANDS: Record<string, { id: string[]; level: string[]; also: string[]; kinds: string[] }> = {
  setuiequipmentcmd: {
    id: ['equipmentid'], level: ['ison', 'data'], also: SCHEDULE,
    kinds: ['filter', 'pump', 'relay', 'light'],
  },
  setuifilterspeedcmd: { id: ['filterid', 'equipmentid'], level: ['speed', 'data'], also: [], kinds: ['filter', 'pump'] },
  setheaterenable: { id: ['heaterid', 'equipmentid'], level: ['enabled', 'data'], also: [], kinds: ['heater'] },
  setuiheatercmd: { id: ['heaterid', 'equipmentid'], level: ['temp', 'data'], also: [], kinds: ['heater'] },
  setstandalonelightshow: LIGHT,
  setstandalonelightshowv2: LIGHT,
};

function readStep(request: any): ThemeStep | null {
  if (!hasOnly(request, ['Name', 'Parameters']) || !hasOnly(request.Parameters, ['Parameter'])) return null;
  const command = plain(request.Name);
  if (!Object.hasOwn(COMMANDS, command)) return null;
  const { id, level, also, kinds } = COMMANDS[command];
  const known = ['poolid', ...id, ...level, ...also];

  const values = new Map<string, number>();
  for (const p of list(request.Parameters.Parameter)) {
    if (!hasOnly(p, ['#text', '@_name', '@_dataType', '@_unit', '@_alias'])) return null;
    const name = plain(p['@_name']);
    const value = readValue(p['#text']);
    const isKnown = known.includes(name) && (p['@_alias'] === undefined || known.includes(plain(p['@_alias'])));
    if (!isKnown || value === null || values.has(name)) return null;
    if (p['@_unit'] !== undefined && p['@_unit'] !== 'F') return null;
    values.set(name, value);
  }
  const one = (names: string[]) => {
    const found = names.filter((n) => values.has(n));
    return found.length === 1 ? values.get(found[0])! : null;
  };
  const equipmentId = one(id);
  const to = one(level);
  if (!equipmentId || to === null) return null;
  const poolId = values.get('poolid');
  if (command === 'setuiheatercmd') {
    // Below this it can't be °F, so the unit isn't what we think.
    return to < F_MIN ? null : { equipmentId, kinds, poolId, turnsOn: false, setF: to };
  }
  // A light show starts the light, whatever its number.
  return { equipmentId, kinds, poolId, speed: to, turnsOn: command.startsWith('setstandalone') || to !== 0 };
}

function readValue(raw: unknown): number | null {
  const text = String(raw ?? '');
  if (/^(true|yes)$/i.test(text)) return 1;
  if (/^(false|no)$/i.test(text)) return 0;
  return /^\d{1,6}$/.test(text) ? Number(text) : null;
}

/** What the plugin knows about something a theme can touch. */
interface ThemePart {
  id: number;
  kind: KnownPart['kind'];
  name: string;
  /** Why it may be a flame. */
  fire?: string;
  /** The highest °F this heater may be set to. */
  maxF: number;
  /** What it is set to now, if known. */
  setF?: number;
  bowId: number;
  pump?: PumpFacts;
}

interface PumpFacts {
  /** Undefined when nobody says. */
  variableSpeed?: boolean;
  min?: number;
  max?: number;
  /** The heaters in the same water, and how fast each needs it. */
  heaters: { id: number; isOn: boolean; minPumpSpeed?: number }[];
}

/**
 * Why this theme may not be turned on, or null when it may. A theme runs inside
 * the controller, which knows nothing about the owner's settings here, so all
 * of it is checked before it starts.
 */
function whyNot(theme: Theme, part: (id: number) => ThemePart | string | undefined): string | null {
  if (!theme.steps) {
    return UNREADABLE;
  }
  const setTo = new Map<number, number>();
  const heats = theme.steps.filter((s) => s.turnsOn).map((s) => part(s.equipmentId))
    .flatMap((p) => (typeof p === 'object' && p.kind === 'heater' ? p.id : []));
  for (const { equipmentId, kinds, turnsOn, setF, poolId, speed } of theme.steps) {
    const p = part(equipmentId);
    if (!p) return `It uses equipment this plugin doesn't know (Equipment ID ${equipmentId}).`;
    if (typeof p === 'string') return p;
    // Even a step that turns it off: the plugin may have misread it.
    if (p.fire) return `It includes "${p.name}", ${p.fire}`;
    if (!kinds.includes(p.kind)) return `It does something with "${p.name}" that this plugin doesn't know.`;
    // Said to be at another pool or spa, so it was misread.
    if (poolId !== undefined && poolId !== p.bowId) return UNREADABLE;
    const why = p.pump && turnsOn && whyNotSpeed(p.name, p.pump, speed!, heats);
    if (why) return why;
    if (p.kind !== 'heater') continue;
    if (setF !== undefined) setTo.set(p.id, setF);
    else if (!turnsOn) continue;
    // Every step counts, because the heater can be on in between.
    const goesTo = setTo.get(p.id) ?? p.setF;
    if (goesTo === undefined) {
      return `It uses "${p.name}", and the controller has not said how warm that would get.`;
    }
    if (goesTo > p.maxF) return `It would heat "${p.name}" to ${goesTo}°F, above the maximum of ${p.maxF}°F.`;
  }
  return null;
}

function whyNotSpeed(name: string, pump: PumpFacts, speed: number, heats: number[]): string | null {
  const { min, max } = pump;
  if (pump.variableSpeed === false) {
    return speed === 1 || speed === 100 ? null : `It sets "${name}" to ${speed}%, and that pump has only one speed.`;
  }
  if (pump.variableSpeed === undefined || min === undefined || max === undefined) {
    return `It starts "${name}", and the controller doesn't say how fast that may run.`;
  }
  if (speed === 1) return `It turns on "${name}" without a clear speed.`;
  if (speed < min || speed > max) return `It sets "${name}" to ${speed}%, outside its limits of ${min} to ${max}%.`;
  for (const heater of pump.heaters) {
    if (!heater.isOn && !heats.includes(heater.id)) continue;
    if (heater.minPumpSpeed === undefined && speed < max) {
      return `It sets "${name}" to ${speed}%, and the controller doesn't say how fast it must run for the heater.`;
    }
    if (speed < (heater.minPumpSpeed ?? 0)) {
      return `It sets "${name}" to ${speed}%, and the heater needs at least ${heater.minPumpSpeed}%.`;
    }
  }
  return null;
}

/** The settings that decide what a theme may do. */
export type ThemeRules = Pick<
  OmniLogicPlatformConfig, 'maxPoolTemperature' | 'maxSpaTemperature' | 'temperatureUnits'
> & { notFireIds: ReadonlySet<number> };

/** All there is to know about the pool right now. */
export interface PoolFacts {
  topology: BackyardTopology;
  snap: TelemetrySnapshot;
  /** What Hayward and the saved tiles say. */
  known: KnownPart[];
  tiles: AccessoryContext[];
  /** Just turned on, so the status can be too old to show it. */
  mayBeOn?(id: number): boolean;
}

/** Only loaded for an owner who chose a theme, and for the Check button. */
export class ThemeBook {
  constructor(private readonly rules: ThemeRules) {}

  read(config: any): Theme[] | null {
    return readThemes(config);
  }

  /** Why it can't be turned on now, or null. */
  whyNot(theme: Theme, facts: PoolFacts): string | null {
    return whyNot(theme, (id) => partOf(id, facts, this.rules));
  }
}

/** The heaters this ID stands for: a heater, or a burner that several can share. */
export const heatersBehind = (topology: BackyardTopology, id: number): EquipmentRef[] =>
  topology.bows.flatMap((b) => b.heaters)
    .filter((h) => h.systemId === id || h.burnerIds?.includes(id));

/** What both sources list, except a fire pit and what a gas valve could be. */
const HARMLESS = new RegExp(`^(RLY|PMP)_(${[
  'PUMP', 'WATER_FEATURE', 'WATERFALL', 'WATER_SLIDE', 'LAMINARS', 'FOUNTAIN', 'JETS', 'BLOWER',
  'SPILLOVER', 'LIGHT', 'BACKYARD_LIGHT', 'POOL_LIGHT',
  'CLEANER(_(PRESSURE|SUCTION|ROBOTIC|IN_FLOOR))?',
].join('|')})$`);

/**
 * Look something up for whyNot(). Text is a reason to refuse. Themes are stricter
 * than tiles, because nobody chose the equipment here: a relay or pump has to say
 * what it drives.
 */
function partOf(id: number, facts: PoolFacts, rules: ThemeRules): ThemePart | string | undefined {
  const { topology, snap, known, tiles } = facts;
  const heaters = heatersBehind(topology, id);
  // Which water would get warm, and which maximum counts?
  if (heaters.length > 1) {
    return `It uses a burner that heats more than one pool or spa (Equipment ID ${id}), so the plugin can't tell which one would get warm.`;
  }
  const [heater] = heaters;
  const all = partsOf(topology);
  // The burner, or something else with the same ID?
  if (heater && heater.systemId !== id && all.some((p) => p.id === id)) return undefined;
  const found = all.filter((p) => p.id === (heater?.systemId ?? id) && p.kind !== 'water');
  // Two things with one ID: which one would it be?
  if (found.length !== 1) return undefined;
  const [part] = found;
  const reports = [part, ...known.filter((k) => k.id === part.id && k.kind !== 'water')];
  const wasFire = tiles.some((t) => t.fire && t.equipmentId === part.id && t.kind !== 'theme');
  return {
    id: part.id,
    kind: part.kind,
    name: heater ? `${bowOf(topology, part)?.name} Heater` : part.name || `Equipment ID ${part.id}`,
    fire: flame(reports, wasFire, rules.notFireIds),
    bowId: part.bowId,
    pump: pumpFacts(part, facts),
    maxF: heater ? maxFor(part, heater, facts, rules) : F_MAX,
    setF: Number(snap.byId.get(part.id)?.['@_Current-Set-Point']) || undefined,
  };
}

function pumpFacts(part: KnownPart, { topology, snap, tiles, mayBeOn }: PoolFacts): PumpFacts | undefined {
  if (part.kind !== 'filter' && part.kind !== 'pump') return undefined;
  const bow = bowOf(topology, part);
  const pump = [...bow?.filters ?? [], ...bow?.pumps ?? []].find((p) => p.systemId === part.id);
  // The saved values are for a reply that leaves some out.
  const saved = (id: number) => tiles.find((t) => t.equipmentId === id && t.reported && t.kind !== 'theme')?.reported;
  const old = saved(part.id);
  return {
    variableSpeed: pump?.variableSpeed ?? old?.variableSpeed,
    min: pump?.min ?? old?.min,
    max: pump?.max ?? old?.max,
    heaters: (bow?.heaters ?? []).map((h) => ({
      id: h.systemId,
      // If nobody says, it may be on.
      isOn: saysOn(snap.byId.get(h.systemId)) !== false || !!mayBeOn?.(h.systemId),
      minPumpSpeed: h.minPumpSpeed ?? saved(h.systemId)?.minPumpSpeed,
    })),
  };
}

function flame(reports: KnownPart[], wasFire: boolean, notFireIds: ReadonlySet<number>): string | undefined {
  const { id, kind } = reports[0];
  const looksLikeIt = reports.some((r) =>
    fireReason({ systemId: id, name: r.name ?? '', function: r.function }, notFireIds));
  if (looksLikeIt || (wasFire && !notFireIds.has(id))) return 'which looks like a fire feature.';
  if ((kind !== 'relay' && kind !== 'pump') || notFireIds.has(id)) return undefined;
  const uses = reports.flatMap((r) => r.function || []);
  return uses.length && uses.every((use) => HARMLESS.test(use))
    ? undefined
    : `and the controller doesn't say what that is for. If it is not a fire feature, add its Equipment ID, ${id}, to Not a Fire Feature.`;
}

const bowOf = (topology: BackyardTopology, part: KnownPart) =>
  topology.bows.find((b) => b.systemId === part.bowId);

/** The lowest of what the controller, the owner and the plugin allow. */
function maxFor(
  part: KnownPart,
  heater: EquipmentRef,
  { topology, known, tiles }: PoolFacts,
  { maxPoolTemperature: pool, maxSpaTemperature: spa, temperatureUnits }: ThemeRules,
): number {
  const type = bowOf(topology, part)?.type ??
    known.find((k) => k.kind === 'water' && k.id === part.bowId && k.type)?.type;
  // Not told which water it heats? Then the lower maximum counts.
  const chosen = (type === undefined ? [pool, spa] : [type === 'BOW_SPA' ? spa : pool])
    .filter((s) => s !== undefined && s !== null)
    .map((s) => Math.floor(temperatureUnits === 'C' ? (s * 9) / 5 + 32 : s))
    .filter((f) => f >= F_MIN);
  const reported = [
    heater.max,
    ...tiles.filter((t) => t.kind === 'heater' && t.equipmentId === part.id).map((t) => t.reported?.max),
  ].filter((f) => f !== undefined && Number.isFinite(f));
  return Math.min(F_MAX, ...chosen, ...(reported as number[]));
}
