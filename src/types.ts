// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Khaled Zaky

import { PlatformConfig } from 'homebridge';

export interface OmniLogicPlatformConfig extends PlatformConfig {
  username: string;
  password: string;
  pollIntervalSeconds?: number;
  temperatureUnits?: 'F' | 'C';
  waterTemperatureSensors?: 'all' | 'pool' | 'none';
  /** Names from light-shows.ts; each becomes a switch on lights that have it. */
  lightShows?: string[];
  exposeChlorinator?: boolean;
  exposeRelays?: boolean;
  exposePumps?: boolean;
  exposeLights?: boolean;
  exposeHeaters?: boolean;
  /** Upper limits in the unit of temperatureUnits; they can only lower. */
  maxPoolTemperature?: number;
  maxSpaTemperature?: number;
  /** Show relays that control a flame. They can only be turned off. */
  showFireFeatures?: boolean;
  /** Equipment treated as a flame because of its name, but which isn't. */
  notFireEquipmentIds?: number[];
  hideEquipmentIds?: number[];
  /** Variable-speed pumps to show with a speed slider. */
  pumpSliderEquipmentIds?: number[];
  /** IDs of the pools or spas that get a spillover switch. */
  spilloverIds?: number[];
  showAirTemperature?: boolean;
  /** A contact sensor that opens when the spa reaches its temperature. */
  showSpaReady?: boolean;
  /** A contact sensor that opens when the controller reports a problem. */
  showPoolAlert?: boolean;
  /** Early: believe Hayward when it marks the controller as offline. */
  offlineCheck?: boolean;
  /** False makes the plugin view-only: it sends no commands. */
  allowChanges?: boolean;
  /** The pool is closed for the season: the plugin only turns things off. */
  poolClosed?: boolean;
  /** A contact sensor that opens when no filter pump ran for this many hours. */
  pumpAlertHours?: number;
  /** The same for a heater that stayed switched on. */
  heaterAlertHours?: number;
  /** A contact sensor that opens when there is no pool status. */
  showOfflineAlert?: boolean;
  /** Turn equipment off this long after Apple Home turned it on. */
  offTimers?: { equipmentId?: number; minutes?: number }[];
  /** The controller on the home network, for when Hayward can't be reached. */
  controllerAddress?: string;
  /** A page on the home network that shows the pool. Needs a passcode. */
  showPoolPage?: boolean;
  poolPagePasscode?: string;
  poolPagePort?: number;
  /** The pool's state as JSON for other programs on this computer. */
  statusFeed?: boolean;
  statusFeedPort?: number;
  /**
   * Themes to show as switches. They need the controller address. The name is
   * the one the owner chose, so that another theme can't take its place.
   */
  themes?: { id: number; name?: string }[];
  /** Print a report for a bug report once. */
  printSupportReport?: boolean;
  debug?: boolean;
  disableLogs?: boolean;
}

export interface ReportedFacts {
  min?: number;
  max?: number;
  variableSpeed?: boolean;
  minPumpSpeed?: number;
  bowType?: string;
  burnerIds?: number[];
}

export interface AccessoryContext {
  kind: 'heater' | 'light' | 'pump' | 'filter' | 'chlorinator' | 'relay' | 'temperature' | 'airTemperature' | 'spaReady' | 'poolAlert' | 'pumpAlert' | 'heaterAlert' | 'offlineAlert' | 'spillover' | 'theme';
  mspSystemId: number;
  bowId: number;
  equipmentId: number;
  bowName: string;
  name: string;
  lightType?: string;
  /** The light supports brightness and the extended UCL colors. */
  lightV2?: boolean;
  /** Controls a flame, so it may only be turned off. */
  fire?: boolean;
  /** Limits for what is sent: °F for heaters, percent for pumps. */
  min?: number;
  max?: number;
  /** Show a pump with a speed slider. */
  slider?: boolean;
  /** Heaters on the same water, and the slowest speed they can run at. */
  heaterIds?: number[];
  heaterMinSpeed?: number;
  /** The pump that makes the water spill over. */
  pumpId?: number;
  /** The controller's name for it, to notice when it is renamed there. */
  equipmentName?: string;
  burnerIds?: number[];
  /** When to turn it off, as a timestamp. */
  offAt?: number;
  /** Spillover was seen on, or turned off, since Apple Home last turned it on. */
  spillSettled?: boolean;
  /** The setpoint (°F) that Spa Ready already announced. */
  announcedF?: number;
  /** The equipment an alert watches. */
  watchedIds?: number[];
  /** Since when it lasts, and when that was last seen. */
  watchSince?: number;
  watchSeenAt?: number;
  /** Whether an alert is open, so a restart doesn't repeat it. */
  alertOpen?: boolean;
  /** It opened for service mode only, with no alarm known. */
  alertForService?: boolean;
  /** Set once limits and fire checks were made, so turning on is safe. */
  checked?: boolean;
  /** The controller had stopped listing it, but its tile stays. */
  unlisted?: boolean;
  /** What the controller last said, for replies that leave it out. */
  reported?: ReportedFacts;
  /** Which account it came from, as a hash. */
  account?: string;
  /** Last real temperature reading, kept across restarts. */
  lastTempC?: number;
}
