// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Khaled Zaky

import { HaywardError, UNREADABLE } from './errors';
import type { Theme } from './local/themes';
import { ADDRESS_HINT, isAddress, readAddress } from './pool-api';
import { accountMark } from './site';
import { CONTROLLER, deadlineIn } from './settings';
import { AccessoryContext, OmniLogicPlatformConfig } from './types';

// Behind the Check button on the settings page. It only ever reads.

export interface CheckRequest {
  username?: unknown;
  address?: unknown;
  tiles?: AccessoryContext[];
  /** The settings that decide what a theme may do. */
  config?: Partial<OmniLogicPlatformConfig>;
}
export type CheckReply =
  | { ok: true; themes: { id: number; name: string; offOnly: string | null }[] }
  | { ok: false; message: string };

const CHECK_MS = 20_000;

export async function checkController(request: CheckRequest): Promise<CheckReply> {
  const address = readAddress(request?.address);
  if (address === null) return { ok: false, message: 'Enter an address first, or leave it empty to use only Hayward.' };
  if (!isAddress(address)) {
    return { ok: false, message: `That is not an IP address or host name. ${ADDRESS_HINT}` };
  }
  let link: { stop(): void } | undefined;
  try {
    const { LocalLink } = await import('./local/protocol');
    const { LocalController } = await import('./local/controller');
    const { mostCommonSite, partsOfTiles } = await import('./local/identity');
    const { ThemeBook } = await import('./local/themes');
    // The same tiles the plugin itself goes by: never those of another account.
    const account = accountMark(typeof request.username === 'string' ? request.username : '');
    const all = (Array.isArray(request.tiles) ? request.tiles : [])
      .filter((t) => t?.kind && (t.account === undefined || t.account === account));
    const site = mostCommonSite(all);
    const tiles = all.filter((t) => t.mspSystemId === site);
    const open = new LocalLink(address, CONTROLLER.port);
    link = open;
    const controller = new LocalController(open, () => partsOfTiles(tiles));
    const snap = await controller.check(deadlineIn(CHECK_MS));
    const config = request.config ?? {};
    const book = new ThemeBook({ ...config, notFireIds: new Set([config.notFireEquipmentIds ?? []].flat().map(Number)) });
    const facts = { topology: controller.topology(0), snap, known: partsOfTiles(tiles), tiles };
    const offOnly = (theme: Theme) => {
      try {
        return book.whyNot(theme, facts);
      } catch {
        return UNREADABLE;
      }
    };
    const themes = book.read(controller.description) ?? [];
    return { ok: true, themes: themes.map((t) => ({ id: t.id, name: t.name, offOnly: offOnly(t) })) };
  } catch (err) {
    // Other errors can hold the address.
    return {
      ok: false,
      message: err instanceof HaywardError ? err.message : 'Something went wrong while checking. Your pool still works through Hayward.',
    };
  } finally {
    link?.stop();
  }
}
