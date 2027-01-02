// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Khaled Zaky

export interface Named {
  name: string;
  bowName: string;
  /** Already in someone's Home app, so it must not change. */
  fixed: boolean;
}

/**
 * Give new tiles names Siri can tell apart. Only colliding names change: first
 * by adding the pool or spa, then a number.
 */
export function distinctNames(items: Named[]): string[] {
  const key = (s: string) => s.trim().toLowerCase();
  const count = new Map<string, number>();
  for (const { name } of items) count.set(key(name), (count.get(key(name)) ?? 0) + 1);

  const isUnique = (name: string) => count.get(key(name)) === 1;
  // A name that is free to stay as it is must not be taken by a changed one.
  const used = new Set(items.filter((i) => i.fixed || isUnique(i.name)).map((i) => key(i.name)));
  return items.map(({ name, bowName, fixed }) => {
    if (fixed || isUnique(name)) return name;
    const base =
      !key(name).startsWith(key(bowName)) ? `${bowName} ${name}` : name;
    let result = base;
    for (let n = 2; used.has(key(result)); n++) result = `${base} ${n}`;
    used.add(key(result));
    return result;
  });
}
