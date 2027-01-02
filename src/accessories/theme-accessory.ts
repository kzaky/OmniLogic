// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Khaled Zaky

import { CharacteristicValue, PlatformAccessory, Service } from 'homebridge';
import { BaseAccessory } from './base-accessory';
import { OptimisticValue } from './optimistic-value';
import type { TelemetrySnapshot } from '../omnilogic-api';
import type { OmniLogicPlatform } from '../platform';
import type { ThemeTiles } from '../theme-tiles';
import type { AccessoryContext } from '../types';

/**
 * A theme from the controller. It can only be started over the home network, so
 * its state comes from there too. Hayward's cloud also reports a groupState, but
 * nobody has checked yet that both use the same IDs.
 */
export class ThemeAccessory extends BaseAccessory {
  private service!: Service;
  private readonly on = new OptimisticValue(false);
  /** The controller has another theme in its place, which may only be turned off. */
  isReplaced = false;
  /** The last status said something, but neither on nor off. */
  private isUnclear = false;
  /** A command failed then, so only a newer status can say what it is now. */
  private failedAt: number | null = null;

  constructor(
    platform: OmniLogicPlatform,
    accessory: PlatformAccessory<AccessoryContext>,
    private readonly themes: ThemeTiles,
  ) {
    super(platform, accessory);
  }

  protected setup(): void {
    const { Service: S, Characteristic: C } = this.platform;
    this.service = this.getOrAddService(S.Switch);
    this.service.setCharacteristic(C.Name, this.ctx.name);
    this.service
      .getCharacteristic(C.On)
      .onGet(() => {
        if (!this.isKnown) throw this.noResponse();
        return this.readValue(this.on);
      })
      .onSet(this.handleOnSet.bind(this));
  }

  /** Only what the controller says counts, or for a short while the last tap. */
  private get isKnown(): boolean {
    if (!this.listed || this.isReplaced || this.isUnclear || this.failedAt !== null) return false;
    return this.on.isHeld || (this.on.known && !this.on.wasSet);
  }

  /** Something other than its state has changed. */
  refresh(): void {
    this.publish();
  }

  receive(): void {
    // From Hayward, or whichever route is in use. See receiveHome.
  }

  receiveHome(snap: TelemetrySnapshot): void {
    super.receive(snap);
  }

  onTelemetry(snap: TelemetrySnapshot): void {
    const node = this.telemetryNode(snap);
    if (!node || (this.failedAt !== null && snap.timestamp <= this.failedAt)) return;
    this.failedAt = null;
    const state = String(node['@_groupState'] ?? '');
    this.isUnclear = !/^[01]$/.test(state);
    if (!this.isUnclear) this.report(this.on, state === '1');
    this.publish();
  }

  protected publish(): void {
    const { On } = this.platform.Characteristic;
    if (this.isKnown) this.service.updateCharacteristic(On, this.on.value);
    else this.service.updateCharacteristic(On, this.noResponse());
  }

  private async handleOnSet(value: CharacteristicValue): Promise<void> {
    const on = !!value;
    const { network } = this.platform;
    if (!network) this.refuse('Themes need the controller address in the plugin settings.');
    if (!this.themes.isHere(this.ctx)) this.refuse('This theme belongs to another pool or account.');
    if (on) {
      if (!this.listed) this.refuse('The controller does not list this theme now.');
      if (this.isReplaced) this.refuse('The controller now has another theme in its place. Tick it again in the plugin settings if you want that one.');
      this.requireReady();
    }
    // While its own "on" has no answer yet, "off" proves nothing. See offTimerMark().
    const isSure = !on && this.offTimerMark() !== -1;
    let offAccepted = () => {};
    await this.runApiSet(this.ctx.name, this.on, on, async (deadline) => {
      if (isSure) offAccepted = this.themes.markOffTimers(network.equipmentIn(this.ctx.equipmentId) ?? []);
      try {
        // The owner's timers count for what a theme turns on, too.
        await network.runTheme(this.ctx, on, deadline, (turnsOn) => this.themes.startOffTimers(turnsOn));
        this.failedAt = null;
      } catch (err) {
        this.failedAt = Date.now();
        throw err;
      }
    }, !on);
    offAccepted();
  }
}
