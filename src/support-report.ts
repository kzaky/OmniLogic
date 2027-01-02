// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Khaled Zaky

import * as fs from 'node:fs';
import * as path from 'node:path';
import { chlorinatorNews } from './chlorinator-codes';
import { isSafeValue } from './log-privacy';
import { BackyardTopology, TelemetrySnapshot } from './omnilogic-api';
import { readAddress } from './pool-api';
import { OmniLogicPlatformConfig } from './types';
import { EquipmentRef } from './xml-utils';

/** Settings whose value says nothing about the owner. */
const PLAIN_SETTINGS = [
  'pollIntervalSeconds', 'temperatureUnits', 'maxPoolTemperature', 'maxSpaTemperature',
  'waterTemperatureSensors', 'exposeHeaters', 'exposePumps', 'exposeLights',
  'exposeRelays', 'exposeChlorinator', 'showAirTemperature', 'showFireFeatures',
  'showSpaReady', 'showPoolAlert', 'pumpAlertHours', 'heaterAlertHours', 'showOfflineAlert', 'debug', 'disableLogs',
] as const;
const LIST_SETTINGS = [
  'lightShows', 'hideEquipmentIds', 'pumpSliderEquipmentIds', 'notFireEquipmentIds', 'offTimers',
  'spilloverIds', 'themes',
] as const;

export interface ReportInput {
  versions: Record<string, string>;
  config: OmniLogicPlatformConfig;
  topology: BackyardTopology | null;
  telemetry: TelemetrySnapshot | null;
  recent: readonly string[];
  problem?: string;
}

/** Everything here is chosen on purpose: names and IDs become "Light 1". */
export function supportReport(r: ReportInput): string {
  const lines = [
    '----- OmniLogic support report: copy from here -----',
    Object.entries(r.versions).map(([k, v]) => `${k} ${v}`).join(', '),
    `Settings: ${settings(r.config)}`,
  ];
  if (r.problem) lines.push(`Problem: ${r.problem}`);
  lines.push(...equipment(r));
  lines.push(`Last requests: ${r.recent.join('; ') || 'none'}`);
  lines.push('----- end of report -----');
  return lines.join('\n');
}

function settings(config: OmniLogicPlatformConfig): string {
  const out: string[] = [];
  for (const key of PLAIN_SETTINGS) {
    const value = config[key];
    if (typeof value === 'number' || typeof value === 'boolean' || /^\w{1,5}$/.test(String(value ?? ''))) {
      out.push(`${key}=${value}`);
    }
  }
  for (const key of LIST_SETTINGS) {
    const list = config[key];
    if (Array.isArray(list) && list.length) out.push(`${key}: ${list.length}`);
  }
  // Whether there is one, never which.
  if (readAddress(config.controllerAddress)) out.push('controllerAddress: set');
  return out.join(', ') || 'all defaults';
}

function equipment({ topology, telemetry }: ReportInput): string[] {
  if (!topology) return ['Equipment: not loaded'];
  const counts = new Map<string, number>();
  const label = (kind: string) => {
    const n = (counts.get(kind) ?? 0) + 1;
    counts.set(kind, n);
    return `${kind} ${n}`;
  };
  const state = (id: number) =>
    Object.entries(telemetry?.byId.get(id) ?? {})
      .filter(([k, v]) => k.startsWith('@_') && !/id$/i.test(k) && isSafeValue(k.slice(2), v))
      .map(([k, v]) => `${k.slice(2)}=${v}`)
      .join(' ') || 'no status';
  const facts = (e: EquipmentRef & { v2?: boolean }) =>
    [
      isSafeValue('Type', e.type) && e.type,
      e.v2 && 'V2',
      isSafeValue('Function', e.function) && e.function,
      e.min !== undefined && `min ${e.min}`,
      e.max !== undefined && `max ${e.max}`,
      e.variableSpeed && 'variable speed',
      e.minPumpSpeed !== undefined && `needs pump at ${e.minPumpSpeed}`,
    ].filter(Boolean).join(', ');
  const line = (kind: string, e: EquipmentRef, indent = '  ') => {
    const about = facts(e);
    return `${indent}${label(kind)}${about && ` (${about})`}: ${state(e.systemId)}`;
  };

  const out = [`Controller: ${state(0)}`];
  for (const bow of topology.bows) {
    const type = isSafeValue('Type', bow.type) ? ` (${bow.type})` : '';
    out.push(`${label('Water')}${type}${bow.spillover ? ', spillover' : ''}: ${state(bow.systemId)}`);
    for (const h of bow.heaters) {
      out.push(line('Heater', h));
      for (const id of h.burnerIds ?? []) out.push(`    ${label('Heater machine')}: ${state(id)}`);
    }
    for (const [kind, list] of [
      ['Filter', bow.filters], ['Pump', bow.pumps], ['Light', bow.lights],
      ['Chlorinator', bow.chlorinators], ['Relay', bow.relays],
    ] as const) {
      for (const e of list) {
        out.push(line(kind, e));
        if (kind !== 'Chlorinator') continue;
        const { problems, normal } = chlorinatorNews(telemetry?.byId.get(e.systemId));
        const says = [...problems, ...normal].join(', ');
        if (says) out.push(`    Its codes seem to mean: ${says}`);
      }
    }
  }
  for (const y of topology.yard) {
    out.push(`${line(`Yard ${y.kind.toLowerCase()}`, y, '')} [not supported yet]`);
  }
  if (topology.airSensor) out.push('Air temperature sensor: yes');
  if (topology.unknown.length) out.push(`Unknown to this plugin: ${topology.unknown.join(', ')}`);
  return out;
}

/** The latest report, for the Copy button on the settings page. */
const latestFile = (folder: string) => path.join(folder, 'omnilogic-support-report.txt');

export function saveReport(folder: string, report: string): void {
  try {
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(latestFile(folder), report, { mode: 0o600 });
  } catch {
    // It can still be printed in the log.
  }
}

export function savedReport(folder: string): { ok: true; report: string; at: number } | { ok: false } {
  try {
    const file = latestFile(folder);
    return { ok: true, report: fs.readFileSync(file, 'utf8'), at: fs.statSync(file).mtimeMs };
  } catch {
    return { ok: false };
  }
}

const PROBLEM = 'problem';
const markFile = (folder: string) => path.join(folder, 'omnilogic-report-printed');

/**
 * True until it was printed once, each time the owner turns the setting on. A
 * full report still follows one about a problem.
 */
export function isReportDue(folder: string, wanted: boolean, isProblem: boolean): boolean {
  try {
    if (!wanted) fs.rmSync(markFile(folder), { force: true });
    else if (fs.existsSync(markFile(folder))) {
      return !isProblem && fs.readFileSync(markFile(folder), 'utf8') === PROBLEM;
    }
  } catch {
    // Printing it twice is better than not at all.
  }
  return wanted;
}

export function markReportPrinted(folder: string, isProblem: boolean): void {
  try {
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(markFile(folder), isProblem ? PROBLEM : '');
  } catch {
    // As above.
  }
}
