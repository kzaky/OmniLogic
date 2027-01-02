// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Khaled Zaky

import { XMLParser } from 'fast-xml-parser';
import { UnreadableError } from './errors';

/**
 * Pure helpers for talking to the OmniLogic SOAP service. Kept free of
 * I/O and class state so they're cheap to test in isolation.
 */

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  parseAttributeValue: true,
  parseTagValue: true,
  trimValues: true,
});

export type ParamValue = string | number | boolean;
export type ParamDataType =
  | 'String'
  | 'int'
  | 'bool'
  | 'double'
  | 'unsignedInt'
  | 'byte';

export interface RequestParameter {
  name: string;
  dataType: ParamDataType;
  value: ParamValue;
}

export function escapeXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function encodeValue(
  value: ParamValue,
  dataType: ParamDataType,
): string {
  if (dataType === 'bool') {
    return value ? 'True' : 'False';
  }
  return escapeXml(String(value));
}

export function buildRequestXml(
  name: string,
  params: RequestParameter[],
): string {
  const paramXml = params
    .map((p) => {
      const value = encodeValue(p.value, p.dataType);
      return `<Parameter name="${p.name}" dataType="${p.dataType}">${value}</Parameter>`;
    })
    .join('');
  return (
    '<Request>' +
    `<Name>${name}</Name>` +
    `<Parameters>${paramXml}</Parameters>` +
    '</Request>'
  );
}

export function parseXml(xml: string): any {
  try {
    return parser.parse(xml);
  } catch {
    // The parser's own message quotes the reply, with names and addresses.
    throw new UnreadableError('Hayward sent an answer that could not be read.');
  }
}

export function extractParameters(xml: string): any[] {
  const parsed = parseXml(xml);
  const params = deepFind(parsed, 'Parameter');
  if (params == null) return [];
  return Array.isArray(params) ? params : [params];
}

export function firstString(params: any[], name: string): string | null {
  const p = params.find((x) => x?.['@_name'] === name);
  if (p == null) return null;
  const raw = '#text' in p ? p['#text'] : undefined;
  return raw == null ? null : String(raw);
}

export function firstNumber(params: any[], name: string): number | null {
  const v = firstString(params, name);
  if (v == null) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/**
 * Walk an `<Item>`-style container and return every direct child object
 * that carries a `name` attribute, regardless of the child element's tag.
 * The new (post-2025) Hayward API returns lists as
 * `<Parameters><Parameter><Item><X name="Foo" dataType="...">v</X>...</Item>`
 * where X varies. This flattener lets `firstString`/`firstNumber` work
 * against the resulting array.
 */
export function namedChildren(node: any): any[] {
  if (!node || typeof node !== 'object') return [];
  const out: any[] = [];
  for (const [key, value] of Object.entries(node)) {
    if (key.startsWith('@_') || key === '#text') continue;
    const arr = Array.isArray(value) ? value : [value];
    for (const v of arr) {
      if (v && typeof v === 'object' && '@_name' in v) {
        out.push(v);
      }
    }
  }
  return out;
}

/**
 * MSP config and telemetry responses both wrap the meaningful payload
 * as a string-encoded XML fragment inside a `<Parameter dataType="XML">`
 * child. Try element-walking first, then fall back to re-parsing
 * `#text` content as XML.
 */
export function extractEmbeddedPayload(
  xml: string,
  roots: string[],
): any | undefined {
  const parsed = parseXml(xml);
  for (const root of roots) {
    const direct = deepFind(parsed, root);
    if (direct !== undefined) return direct;
  }
  const params = deepFind(parsed, 'Parameter');
  const arr = Array.isArray(params) ? params : params ? [params] : [];
  for (const p of arr) {
    const text = typeof p === 'object' ? p?.['#text'] : undefined;
    if (typeof text !== 'string') continue;
    if (!text.trimStart().startsWith('<')) continue;
    try {
      const sub = parseXml(text);
      for (const root of roots) {
        const found = deepFind(sub, root);
        if (found !== undefined) return found;
      }
    } catch {
      // not parseable XML, ignore
    }
  }
  return undefined;
}

export interface BodyOfWater {
  systemId: number;
  name: string;
  /** Undefined when the reply didn't say. */
  type?: string;
  heaters: EquipmentRef[];
  filters: EquipmentRef[];
  pumps: EquipmentRef[];
  lights: LightRef[];
  chlorinators: EquipmentRef[];
  relays: EquipmentRef[];
  /** Units that measure pH and ORP in this water. */
  chemistryIds?: number[];
  /** Water can spill from the spa into the pool. */
  spillover?: boolean;
}

/** Equipment in the yard, not at a pool or spa. */
export interface YardItem extends EquipmentRef {
  kind: 'Relay' | 'Light';
}

export interface EquipmentRef {
  systemId: number;
  name: string;
  /** The controller's word for its model. */
  type?: string;
  /** What a relay or pump drives, such as RLY_WATERFALL. */
  function?: string;
  /** The controller's own limits: °F for heaters, percent for pumps. */
  min?: number;
  max?: number;
  /** A pump whose speed can be set. */
  variableSpeed?: boolean;
  /** The slowest pump speed a heater can run at. */
  minPumpSpeed?: number;
  /** The machines behind a heater, which report whether they are running. */
  burnerIds?: number[];
}

export interface LightRef extends EquipmentRef {
  /** Undefined when the reply didn't say. */
  v2?: boolean;
}

export interface BackyardTopology {
  mspSystemId: number;
  backyardName: string;
  bows: BodyOfWater[];
  airSensor?: EquipmentRef;
  /** Found, but this plugin can't control it yet. */
  yard: YardItem[];
  /** What else the controller calls equipment, which this plugin doesn't know. */
  unknown: string[];
}

export function buildTopology(
  mspSystemId: number,
  mspNode: any,
): BackyardTopology {
  const backyard = deepFind(mspNode, 'Backyard') ?? mspNode;
  const backyardName = String(deepFind(backyard, 'Name') ?? 'Backyard');

  const bowNodes = [
    ...collectArray(backyard, 'Body-of-water'),
    ...collectArray(backyard, 'BodyOfWater'),
  ];

  const bows: BodyOfWater[] = bowNodes.map((bow) => ({
    systemId: readBowId(bow),
    name: String(deepFind(bow, 'Name') ?? 'Body of Water'),
    type: typeof bow?.Type === 'string' ? bow.Type : undefined,
    heaters: collectEquipment(bow, ['Heater'], (n) => ({
      min: readNumber(n, 'Min-Settable-Water-Temp'),
      max: readNumber(n, 'Max-Settable-Water-Temp'),
      minPumpSpeed: readNumber(n, 'Min-Speed-For-Operation'),
      burnerIds: burnersOf(n),
      ...typeOf(n, 'Heater-Type'),
    })),
    filters: collectEquipment(bow, ['Filter'], pumpDetails),
    pumps: collectEquipment(bow, ['Pump'], pumpDetails),
    lights: collectLights(bow),
    chlorinators: collectEquipment(bow, ['Chlorinator'], (n) => typeOf(n, 'Cell-Type')),
    relays: collectEquipment(bow, ['Relay'], functionOf),
    // Without an ID of its own it can't be told from the controller, which is 0.
    chemistryIds: [bow?.CSAD ?? []].flat().map((n: any) => Number(n?.['System-Id'])).filter((id) => id > 0),
    spillover: /^(yes|true|1)$/i.test(String(bow?.['Supports-Spillover'] ?? '')),
  }));

  // Direct children only: anything deeper belongs to a pool or spa.
  const yard = (
    [['Relay', 'Relay'], ['ColorLogic-Light', 'Light'], ['Light', 'Light']] as const
  ).flatMap(([tag, kind]) =>
    [backyard?.[tag] ?? []].flat().map((n: any): YardItem => {
      const type = deepFind(n, 'Type');
      return {
        kind,
        systemId: readSystemId(n),
        name: String(deepFind(n, 'Name') ?? tag),
        type: type === undefined ? undefined : String(type),
        ...functionOf(n),
      };
    }),
  );

  const airSensor = collectEquipment(backyard, ['Sensor'], (n) => ({
    isAir: String(deepFind(n, 'Type')) === 'SENSOR_AIR_TEMP',
  })).find((s) => s.isAir);

  const unknown = [backyard, ...bowNodes].flatMap(unknownEquipment);

  return { mspSystemId, backyardName, bows, airSensor, yard, unknown };
}

const KNOWN_TAGS = new Set([
  'Body-of-water', 'BodyOfWater', 'Sensor', 'Heater', 'Filter', 'Pump', 'ColorLogic-Light',
  'Light', 'Chlorinator', 'Relay',
]);

/** Direct children with an ID, by the name of their tag. */
function unknownEquipment(parent: any): string[] {
  return Object.entries(parent ?? {})
    .filter(([tag]) => !KNOWN_TAGS.has(tag) && /^[A-Za-z][A-Za-z-]{0,29}$/.test(tag))
    .flatMap(([tag, nodes]) =>
      [nodes].flat().filter((n: any) => Number(n?.['System-Id']) > 0).map(() => tag),
    );
}

const typeOf = (node: any, key: string): { type?: string } => {
  const value = deepFind(node, key);
  return value === undefined || value === '' ? {} : { type: String(value) };
};

/**
 * A pool's own ID. Taking one from the equipment inside it instead would make
 * every tile look new, and lose their rooms.
 */
function readBowId(bow: any): number {
  const id = Number(bow?.['System-Id'] ?? bow?.SystemId ?? bow?.systemId);
  if (!(id > 0)) {
    throw new UnreadableError('Hayward sent an incomplete description of your pool.');
  }
  return id;
}

function burnersOf(heater: any): number[] {
  return collectArray(heater, 'Heater-Equipment')
    .map((n) => Number(n?.['System-Id']))
    .filter((id) => id > 0);
}

function functionOf(node: any): { function?: string } {
  const value = deepFind(node, 'Function');
  return value === undefined ? {} : { function: String(value) };
}

function pumpDetails(node: any): Partial<EquipmentRef> {
  const type = deepFind(node, 'Filter-Type') ?? deepFind(node, 'Type');
  return {
    ...functionOf(node),
    min: readNumber(node, 'Min-Pump-Speed'),
    max: readNumber(node, 'Max-Pump-Speed'),
    variableSpeed: type === undefined ? undefined : /VARIABLE_SPEED/.test(String(type)),
  };
}

function readNumber(node: any, key: string): number | undefined {
  const value = deepFind(node, key);
  const n = value === '' || value == null ? NaN : Number(value);
  return Number.isFinite(n) ? n : undefined;
}

function collectLights(bow: any): LightRef[] {
  return collectEquipment(bow, ['ColorLogic-Light', 'Light'], (n) => {
    const type = deepFind(n, 'Type');
    const v2 = deepFind(n, 'V2-Active');
    return {
      type: type === undefined ? undefined : String(type),
      v2: v2 === undefined ? undefined : String(v2).toLowerCase() === 'yes',
    };
  });
}

function collectEquipment<T extends object = object>(
  parent: any,
  tags: string[],
  extra: (node: any) => T = () => ({}) as T,
): (EquipmentRef & T)[] {
  const out: (EquipmentRef & T)[] = [];
  for (const tag of tags) {
    for (const n of collectArray(parent, tag)) {
      const systemId = readSystemId(n);
      if (!Number.isFinite(systemId) || systemId <= 0) continue;
      out.push({
        systemId,
        name: String(deepFind(n, 'Name') ?? ''),
        ...extra(n),
      });
    }
  }
  return out;
}

export function readSystemId(node: any): number {
  const raw =
    deepFind(node, 'System-Id') ??
    deepFind(node, 'SystemId') ??
    deepFind(node, 'systemId') ??
    0;
  return Number(raw);
}

export function collectTelemetryNodes(
  node: any,
  byId: Map<number, any> = new Map(),
): Map<number, any> {
  if (!node || typeof node !== 'object') return byId;
  if (Array.isArray(node)) {
    for (const item of node) collectTelemetryNodes(item, byId);
    return byId;
  }
  const idAttr =
    node['@_systemId'] ??
    node['@_SystemId'] ??
    node['@_systemID'] ??
    node['@_system-Id'];
  if (idAttr !== undefined) {
    const id = Number(idAttr);
    if (Number.isFinite(id)) {
      // Merged in place: copying each time takes forever when all share one ID.
      const merged = byId.get(id);
      if (merged) Object.assign(merged, node);
      else byId.set(id, { ...node });
    }
  }
  for (const v of Object.values(node)) {
    if (v && typeof v === 'object') collectTelemetryNodes(v, byId);
  }
  return byId;
}

/**
 * The status of each thing by its ID, with the controller itself under 0. The
 * cloud gives the controller the site's number instead, and something without
 * an ID of its own, such as a CSAD that isn't there, can also come as 0.
 */
export function statusById(root: any): Map<number, any> {
  const byId = collectTelemetryNodes(root);
  const [yard] = [deepFind(root, 'Backyard')].flat();
  if (yard) byId.set(0, yard);
  else byId.delete(0);
  return byId;
}

function collectArray(node: any, key: string): any[] {
  if (!node || typeof node !== 'object') return [];
  const direct = node[key];
  if (direct !== undefined) {
    return Array.isArray(direct) ? direct : [direct];
  }
  const out: any[] = [];
  for (const v of Object.values(node)) {
    if (v && typeof v === 'object') {
      out.push(...collectArray(v, key));
    }
  }
  return out;
}

export function deepFind(node: any, key: string): any {
  if (!node || typeof node !== 'object') return undefined;
  if (Object.prototype.hasOwnProperty.call(node, key)) {
    return (node as any)[key];
  }
  for (const v of Object.values(node)) {
    const found = deepFind(v, key);
    if (found !== undefined) return found;
  }
  return undefined;
}
