// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Khaled Zaky

import { deepFind, parseXml } from './xml-utils';

/**
 * What the plugin may say about Hayward's messages. Logs get pasted into
 * public issues, so values are hidden unless listed here: a new field can only
 * ever show its name.
 */
const NUMBER_FIELDS = new Set(
  `Status System-Id systemId bowId PoolID EquipmentID HeaterID LightID IsOn Temp
  Show Speed Brightness Reserved Version waterTemp airTemp temp flow filterState
  filterSpeed filterValvePosition pumpState pumpSpeed lastSpeed heaterState
  Current-Set-Point currentSetPoint settingsTemp SolarSetPoint relayState
  valveActuatorState valvePosition lightState currentShow specialEffect switchState
  operatingMode operatingState scMode chlrAlert chlrError status state enable
  avgSaltLevel instantSaltLevel Timed-Percent ph orp state whyFilterIsOn
  whyHeaterIsOn whyOn mode Max-Pump-Speed Min-Pump-Speed Max-Pump-RPM
  Min-Pump-RPM Min-Speed-For-Operation Max-Water-Temp Min-Settable-Water-Temp Max-Settable-Water-Temp
  StartTimeHours StartTimeMinutes EndTimeHours EndTimeMinutes DaysActive`
    .toLowerCase()
    .split(/\s+/),
);
const WORD_FIELDS = new Set(
  `Type Function Filter-Type Heater-Type Cell-Type V2-Active Enabled enable
  Shared-Type state filterState heaterState relayState lightState mode
  IsCountDownTimer Recurring Units`
    .toLowerCase()
    .split(/\s+/),
);
/** Shapes a setting has and a name, token or address doesn't. */
const SHORT_NUMBER = /^-?\d{1,5}(\.\d{1,4})?$/;
const CONSTANT = /^([A-Z][A-Z0-9]*(_[A-Z0-9]+)+|yes|no|true|false|on|off)$/i;
const SAFE_NAME = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/;
const HIDDEN = '(hidden)';

/** Describe a message from or to Hayward without its private contents. */
export function describeXml(text: string): string {
  const start = text.trimStart();
  if (!start) return '(empty)';
  if (/^<(!doctype|html)/i.test(start)) {
    return `(a web page, ${text.length} characters)`;
  }
  if (!start.startsWith('<')) return `(not XML, ${text.length} characters)`;
  try {
    const lines: string[] = [];
    walk(parseXml(start), 0, lines);
    return lines.join('\n') || '(no contents)';
  } catch {
    return `(unreadable XML, ${text.length} characters)`;
  }
}

function walk(node: any, depth: number, lines: string[]): void {
  if (!node || typeof node !== 'object' || depth > 30) return;
  for (const [key, value] of Object.entries(node)) {
    if (key.startsWith('@_') || key === '#text' || key.startsWith('?')) continue;
    for (const item of Array.isArray(value) ? value : [value]) {
      const isNode = item !== null && typeof item === 'object';
      const attrs = isNode
        ? Object.entries(item).filter(([k]) => k.startsWith('@_'))
        : [];
      const field = attrs.find(([k]) => k === '@_name')?.[1];
      const text = isNode ? (item as any)['#text'] : item;
      let line = '  '.repeat(depth) + safeName(key);
      for (const [k, v] of attrs) {
        const attr = k.slice(2);
        if (attr === 'dataType') continue;
        line += ` ${safeName(attr)}=${attr === 'name' ? safeName(String(v)) : safeValue(attr, v)}`;
      }
      let embedded: any;
      if (typeof text === 'string' && text.trimStart().startsWith('<')) {
        try {
          embedded = parseXml(text);
        } catch {
          // Falls through to a hidden value.
        }
      }
      if (text !== undefined && text !== '' && !embedded) {
        line += `: ${safeValue(field === undefined ? key : String(field), text)}`;
      }
      lines.push(line);
      if (isNode) walk(item, depth + 1, lines);
      if (embedded) walk(embedded, depth + 1, lines);
    }
  }
}

function safeName(name: string): string {
  return SAFE_NAME.test(name) ? name : HIDDEN;
}

/** Whether a value has a known name and a harmless shape. */
export function isSafeValue(field: string, value: unknown): boolean {
  return value !== undefined && safeValue(field, value) !== HIDDEN;
}

function safeValue(field: string, value: unknown): string {
  const f = field.toLowerCase();
  const v = String(value).trim();
  if (NUMBER_FIELDS.has(f) && SHORT_NUMBER.test(v)) return v;
  if (WORD_FIELDS.has(f) && CONSTANT.test(v)) return v;
  return HIDDEN;
}

/** The only words shown from a message: anything else could be a name or address. */
const MESSAGE_WORDS = new Set(
  `a again already an and are at be busy by can cannot change changed chlorinator
  command config configuration connected connection controller current disabled
  enabled equipment error exist expired failed filter flow for format found freeze
  has have heater in internal interlock invalid is light locked low message missing
  mode must no not of off offline on online operation out parameter permission
  permitted pool priming protection pump range refused relay request response
  running schedule server service session spa speed supported system temperature
  the this timed timeout to token try unable unavailable unknown unsupported value
  valve water while with wrong you your don't can't isn't`.split(/\s+/),
);

/** Hayward's own explanation of a refusal, if it sent one. */
export function haywardMessage(
  parameters: any[],
  secrets: Iterable<unknown>,
): string {
  const raw = parameters.find((p) => p?.['@_name'] === 'StatusMessage')?.['#text'];
  if (raw == null || deepFind(raw, 'html') !== undefined) return '';
  const words = maskSecrets(String(raw).slice(0, 500), secrets)
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => {
      const plain = word.toLowerCase().replace(/[.,:;!]+$/, '');
      return MESSAGE_WORDS.has(plain) ? word : HIDDEN;
    })
    .filter((word, i, all) => word !== HIDDEN || all[i - 1] !== HIDDEN);
  return words.join(' ').slice(0, 120);
}

/** A second net: these exact values never reach the log. */
export function maskSecrets(text: string, secrets: Iterable<unknown>): string {
  let out = text;
  for (const secret of secrets) {
    const s = secret == null ? '' : String(secret);
    // Shorter values would blank out ordinary words and numbers.
    if (s.length >= 4) out = out.split(s).join(HIDDEN);
  }
  return out;
}
