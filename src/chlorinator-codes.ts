// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Khaled Zaky

/**
 * What a chlorinator's numbers seem to mean. Two open-source projects that talk
 * to the controller read these bits the same way, but no owner has confirmed
 * them yet. So they are only said in the log and the support report, and never
 * open an alert.
 */
interface Field {
  shift: number;
  /** By value. Two bits can hold up to three meanings. */
  problems: Record<number, string>;
  /** Normal, or over by itself. */
  normal?: Record<number, string>;
}

const ALERTS: Field[] = [
  { shift: 0, problems: { 1: 'low salt', 2: 'very low salt' } },
  { shift: 2, problems: { 1: 'high cell current' } },
  { shift: 3, problems: { 1: 'low cell voltage' } },
  { shift: 4, problems: { 3: 'water too warm for the cell' }, normal: { 1: 'cold water', 2: 'less chlorine because of the water temperature' } },
  { shift: 6, problems: { 1: 'circuit board too hot' }, normal: { 2: 'circuit board cooling down' } },
  { shift: 8, problems: { 1: 'chlorine feed ran too long' } },
  { shift: 9, problems: { 2: 'superchlorination ran out of time' }, normal: { 1: 'superchlorinating' } },
  { shift: 11, problems: { 1: 'the cell needs cleaning' } },
];
const sensor = (name: string) => ({ 1: `${name} sensor shorted`, 2: `${name} sensor not connected` });
const relay = (name: string) => ({ 1: `relay ${name} shorted`, 2: `relay ${name} open` });
const ERRORS: Field[] = [
  { shift: 0, problems: sensor('cell current') },
  { shift: 2, problems: sensor('cell voltage') },
  { shift: 4, problems: sensor('cell temperature') },
  { shift: 6, problems: sensor('board temperature') },
  { shift: 8, problems: relay('K1') },
  { shift: 10, problems: relay('K2') },
  { shift: 12, problems: { 1: 'the cell is not one the controller knows', 2: 'the cell could not be identified' } },
];

export interface ChlorinatorNews {
  problems: string[];
  normal: string[];
}

function read(name: string, value: unknown, fields: Field[], out: ChlorinatorNews): void {
  const code = /^\d{1,9}$/.test(String(value ?? '')) ? Number(value) : 0;
  let left = code;
  fields.forEach(({ shift, problems, normal = {} }, i) => {
    // As wide as the room to the next field, and two bits for the last.
    const width = (fields[i + 1]?.shift ?? shift + 2) - shift;
    const part = (code >> shift) & ((1 << width) - 1);
    const says = problems[part] ?? normal[part];
    if (!says) return;
    (problems[part] ? out.problems : out.normal).push(says);
    left -= part << shift;
  });
  if (left) out.problems.push(`unknown ${name} ${left}`);
}

export function chlorinatorNews(node: any): ChlorinatorNews {
  const out: ChlorinatorNews = { problems: [], normal: [] };
  read('chlrAlert', node?.['@_chlrAlert'], ALERTS, out);
  read('chlrError', node?.['@_chlrError'], ERRORS, out);
  return out;
}

/** Says each problem once, after two statuses in a row. */
export class ChlorinatorLog {
  private readonly last = new Map<number, string>();
  private readonly said = new Set<string>();

  constructor(private readonly say: (line: string) => void) {}

  note(chlorinators: { systemId: number; name: string }[], byId: Map<number, any>): void {
    for (const { systemId, name } of chlorinators) {
      const node = byId.get(systemId);
      if (!node) continue;
      const problems = chlorinatorNews(node).problems.join(', ');
      const isSame = this.last.get(systemId) === problems;
      this.last.set(systemId, problems);
      const key = `${systemId} ${problems}`;
      if (!problems || !isSame || this.said.has(key)) continue;
      this.said.add(key);
      this.say(
        `${name}: the controller seems to report: ${problems} (chlrAlert ${Number(node['@_chlrAlert']) || 0}, chlrError ${Number(node['@_chlrError']) || 0}). Please check it in the OmniLogic app.`,
      );
    }
  }
}
