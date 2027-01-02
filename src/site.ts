// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Khaled Zaky

import { createHash } from 'node:crypto';
import { AccessoryContext } from './types';

// Which pool the plugin controls, when an account has more than one. The
// settings page uses this too, so both always look at the same pool.

/** Marks which account a tile came from, without storing the email. */
export const accountMark = (username: string): string =>
  createHash('sha256').update(username.trim().toLowerCase()).digest('hex').slice(0, 16);

/** How many tiles each site has. Another account can't say which site to use. */
export function tilesPerSite(
  tiles: (AccessoryContext | undefined)[],
  account: string,
): Map<number, number> {
  const count = new Map<number, number>();
  for (const t of tiles) {
    if (t?.mspSystemId === undefined) continue;
    if (t.account !== undefined && t.account !== account) continue;
    count.set(t.mspSystemId, (count.get(t.mspSystemId) ?? 0) + 1);
  }
  return count;
}

/** The listed site with the most tiles, if any has one. */
export const siteInUse = (ids: number[], tiles: Map<number, number>): number | undefined =>
  ids.filter((id) => tiles.has(id)).sort((a, b) => tiles.get(b)! - tiles.get(a)!)[0];
