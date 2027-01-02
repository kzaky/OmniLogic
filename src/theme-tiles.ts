// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Khaled Zaky

import type { Logger, PlatformAccessory } from 'homebridge';
import type { BaseAccessory } from './accessories/base-accessory';
import { ThemeAccessory } from './accessories/theme-accessory';
import type { Theme } from './local/themes';
import { distinctNames } from './names';
import type { OmniLogicPlatform } from './platform';
import type { AccessoryContext } from './types';

type Tile = PlatformAccessory<AccessoryContext>;

/** What the platform lends to this part. */
export interface ThemeHost {
  platform: OmniLogicPlatform;
  log: Logger;
  account: string;
  /** Null until the pool is loaded. */
  site(): number | null;
  isDiscovered(): boolean;
  isOwn(ctx: AccessoryContext): boolean;
  handlerOf(tile: Tile): BaseAccessory | undefined;
  add(ctx: AccessoryContext): void;
  /** Its context was replaced. */
  update(tile: Tile): void;
}

/** The tiles for themes. Only loaded for an owner who chose one. */
export class ThemeTiles {
  private readonly said = new Set<string>();

  constructor(private readonly host: ThemeHost) {}

  private get chosen() {
    return this.host.platform.config.themes ?? [];
  }

  makeHandler(tile: Tile): ThemeAccessory {
    return new ThemeAccessory(this.host.platform, tile, this);
  }

  /** A tile for the pool this plugin controls now. */
  isHere(ctx: AccessoryContext): boolean {
    const site = this.host.site();
    return this.host.isOwn(ctx) && (site === null || ctx.mspSystemId === site);
  }

  private sayOnce(level: 'info' | 'warn', text: string): void {
    if (this.said.has(text)) return;
    this.said.add(text);
    this.host.log[level](`OmniLogic: ${text}`);
  }

  /** Match the tiles to the settings and to what the home network said. */
  sync(): void {
    try {
      this.match();
    } finally {
      for (const tile of this.host.platform.accessories) {
        const handler = this.host.handlerOf(tile);
        if (handler instanceof ThemeAccessory) handler.refresh();
      }
    }
  }

  private match(): void {
    const { platform } = this.host;
    const { network } = platform;
    const all = platform.accessories.filter((a) => a.context?.kind === 'theme');
    if (!network) {
      all.forEach((a) => this.setListed(a, false));
      this.sayOnce('warn', 'themes need the controller address in the plugin settings, so theme tiles show No Response. They stay in Apple Home.');
      return;
    }
    if (!this.host.isDiscovered()) return;
    const tiles = all.filter((a) => this.isHere(a.context));
    all.filter((a) => !tiles.includes(a)).forEach((a) => this.setListed(a, false));
    const { themes, homeSnapshot } = network;
    if (!themes) return;
    this.logThemes(themes);
    for (const { id, name } of this.chosen) {
      const tile = tiles.find((a) => a.context.equipmentId === id);
      const theme = themes.find((t) => t.id === id);
      if (theme) {
        this.syncOne(theme, name ?? tile?.context.equipmentName ?? theme.name, tile);
        continue;
      }
      if (tile) this.setListed(tile, false);
      this.sayOnce('warn', tile
        ? `the controller does not list the theme "${tile.displayName}" now. Its tile stays, and shows No Response.`
        : `the controller lists no theme with ID ${id}.`);
    }
    if (!homeSnapshot) return;
    for (const tile of platform.accessories) {
      const handler = this.host.handlerOf(tile);
      if (handler instanceof ThemeAccessory && this.isHere(tile.context)) handler.receiveHome(homeSnapshot);
    }
  }

  private syncOne(theme: Theme, chosenName: string, tile?: Tile): void {
    // The controller can give an old ID to a new theme, which may heat the spa.
    const isReplaced = theme.name !== chosenName;
    if (isReplaced) {
      this.sayOnce('warn', `the theme with ID ${theme.id} was "${chosenName}" when you chose it, and is "${theme.name}" now. Apple Home can't turn it on until you tick it again in the plugin settings.`);
    } else if (!tile || tile.context.equipmentName !== theme.name || !tile.context.checked) {
      this.show(theme, tile);
    }
    const handler = tile && this.host.handlerOf(tile);
    if (!(handler instanceof ThemeAccessory)) return;
    handler.listed = true;
    handler.isReplaced = isReplaced;
  }

  /** Add its tile, or give one that is there the name the owner chose. */
  private show(theme: Theme, tile?: Tile): void {
    const isSame = tile?.context.equipmentName === theme.name;
    const others = this.host.platform.accessories.filter((a) => a !== tile);
    const name = isSame ? tile!.context.name : distinctNames([
      ...others.map((a) => ({ name: a.displayName, bowName: '', fixed: true })),
      { name: theme.name, bowName: 'Theme', fixed: false },
    ]).at(-1)!;
    const ctx: AccessoryContext = {
      kind: 'theme', mspSystemId: this.host.site()!, bowId: 0, equipmentId: theme.id,
      bowName: 'Theme', name, equipmentName: theme.name, checked: true, account: this.host.account,
    };
    if (!tile) return this.host.add(ctx);
    tile.context = ctx;
    tile.displayName = name;
    this.host.update(tile);
  }

  private setListed(tile: Tile, listed: boolean): void {
    const handler = this.host.handlerOf(tile);
    if (handler) handler.listed = listed;
  }

  /** The owner needs the IDs, and has to know which ones can't be started. */
  private logThemes(themes: Theme[]): void {
    for (const theme of themes) {
      this.sayOnce('info', `found the theme "${theme.name}" (Theme ID ${theme.id}).`);
      if (!this.chosen.some((t) => t.id === theme.id)) continue;
      const why = this.host.platform.network?.whyNotTheme(theme);
      if (why) this.sayOnce('warn', `Apple Home can turn the theme "${theme.name}" off but not on. ${why}`);
    }
  }

  /** A theme that Apple Home started turns these on by itself. */
  startOffTimers(ids: number[]): void {
    for (const handler of this.handlersOf(ids)) handler.startOffTimer();
  }

  /** The same for off. Call the result once the controller accepted it. */
  markOffTimers(ids: number[]): () => void {
    const accepted = this.handlersOf(ids).map((handler) => handler.markOffTimer());
    return () => accepted.forEach((run) => run());
  }

  private handlersOf(ids: number[]): BaseAccessory[] {
    return this.host.platform.accessories
      .filter(({ context: c }) => TIMED.has(c.kind) && this.isHere(c) && ids.includes(c.equipmentId))
      .flatMap((a) => this.host.handlerOf(a) ?? []);
  }
}

/** What an owner can set a timer for. A spillover has the ID of its water. */
const TIMED = new Set<AccessoryContext['kind']>(['heater', 'light', 'pump', 'filter', 'chlorinator', 'relay']);
