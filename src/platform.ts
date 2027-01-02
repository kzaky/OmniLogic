// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Khaled Zaky

import {
  API,
  Characteristic,
  DynamicPlatformPlugin,
  Logger,
  PlatformAccessory,
  Service,
} from 'homebridge';

import {
  CONTROLLER,
  DEFAULT_FEED_PORT,
  DEFAULT_PAGE_PORT,
  DEFAULT_POLL_SECONDS,
  MAX_POLL_SECONDS,
  MIN_POLL_SECONDS,
  PLATFORM_NAME,
  PLUGIN_NAME,
} from './settings';
import { accountMark, siteInUse, tilesPerSite } from './site';
import { distinctNames } from './names';
import {
  OmniLogicApi,
  TelemetrySnapshot,
  BackyardTopology,
} from './omnilogic-api';
import type { HomeNetwork } from './local/home-network';
import type { PageServer } from './page/server';
import type { StatusFeed } from './page/feed';
import type { PageState, PageView } from './page/view';
import type { ThemeTiles } from './theme-tiles';
import { ADDRESS_HINT, NotHereError, PoolApi, isAddress, readAddress } from './pool-api';
import { AccessoryContext, OmniLogicPlatformConfig, ReportedFacts } from './types';
import { TokenStore } from './token-store';
import { ChlorinatorLog } from './chlorinator-codes';
import { showsForLight, unavailableShows } from './light-shows';
import { HeaterAccessory } from './accessories/heater-accessory';
import { LightAccessory } from './accessories/light-accessory';
import { PumpSliderAccessory } from './accessories/pump-slider-accessory';
import { SpilloverAccessory } from './accessories/spillover-accessory';
import { SwitchAccessory } from './accessories/switch-accessory';
import { TemperatureSensorAccessory } from './accessories/temperature-sensor-accessory';
import { BaseAccessory } from './accessories/base-accessory';
import { changesOf, type Changes, type LastChange } from './changes';
import { BreakError, ControllerOfflineError, HaywardError, RefusedError, SignInError } from './errors';
import { OFF_TIMER_CHECK_MS } from './accessories/off-timer';
import { F_MAX, F_MIN, fireReason, isServiced, usableRange } from './safety';
import { spilloverPump } from './spillover';
import { BodyOfWater, EquipmentRef } from './xml-utils';
import { PoolAlertAccessory, SpaReadyAccessory } from './accessories/alert-accessory';
import { HeaterAlertAccessory, OfflineAlertAccessory, PumpAlertAccessory } from './accessories/watch-accessory';
import { isReportDue, markReportPrinted, saveReport, supportReport } from './support-report';
import { version } from './version';

const ALARM_GAP_MS = 10 * 60_000;
const ALARM_MAX_AGE_MS = 60 * 60_000;
/** Ask this rarely once Hayward says that the account may not. */
const ALARM_REFUSED_GAP_MS = 6 * 60 * 60_000;

/** Tiles that only show something. Several can share one Equipment ID. */
const SENSORS = new Set<AccessoryContext['kind']>([
  'temperature', 'airTemperature', 'spaReady', 'poolAlert', 'pumpAlert', 'heaterAlert', 'offlineAlert',
]);

/** Equipment IDs to hide don't apply to these. */
const HAS_OWN_SETTING = new Set<AccessoryContext['kind']>(['spaReady', 'spillover', 'pumpAlert', 'heaterAlert']);

/** Not at every reading, which would wear out an SD card. */
const REPORT_EVERY_MS = 60 * 60_000;

/** For the report, which must be safe to post: only what the plugin wrote itself. */
const problemOf = (err: any): string =>
  err instanceof HaywardError ? err.message : `Something went wrong in the plugin (${err?.name}).`;

export class OmniLogicPlatform implements DynamicPlatformPlugin {
  public readonly Service: typeof Service;
  public readonly Characteristic: typeof Characteristic;

  public readonly accessories: PlatformAccessory<AccessoryContext>[] = [];
  private readonly handlers = new Map<string, BaseAccessory>();

  public readonly api: PoolApi;
  /** What the owner lets the plugin send. */
  public readonly changes: Changes;
  private lastChange?: LastChange;

  /** Call at the start of a command, and the answer with how it ended. An older command never overwrites a newer one. */
  startChange(id: number): (result: LastChange['result']) => void {
    let mine: LastChange = { id, result: 'pending', at: Date.now() };
    this.lastChange = mine;
    return (result) => {
      if (this.lastChange !== mine) return;
      mine = { id, result, at: Date.now() };
      this.lastChange = mine;
    };
  }
  /** Null without a controller address, and then nothing local is loaded. */
  public readonly network: HomeNetwork | null = null;
  /** Null unless the owner chose a theme, and then none of its code is loaded. */
  private readonly themeTiles: ThemeTiles | null = null;
  private isDiscovered = false;
  public readonly config: OmniLogicPlatformConfig;
  public readonly log: Logger;
  /** Also speaks when the owner has hidden the plugin's logs. */
  private readonly realLog: Logger;
  public latestTelemetry: TelemetrySnapshot | null = null;
  public topology: BackyardTopology | null = null;

  /** Null unless the owner turned the pool page on. */
  public page: PageServer | null = null;
  private pageView: PageView | null = null;
  /** Hayward marks the controller as offline. Only known with the Controller Offline Check on. */
  private isControllerOffline = false;
  private feed: StatusFeed | null = null;

  private pollTimer: NodeJS.Timeout | null = null;
  private refreshTimer: NodeJS.Timeout | null = null;
  private mspSystemId: number | null = null;
  private shuttingDown = false;
  private telemetryFailing = false;
  private hiddenIds: Set<number>;
  private notFireIds: Set<number>;
  private readonly pollSeconds: number;
  private readonly account: string;
  private refreshing: Promise<void> | null = null;
  private retryTimer: NodeJS.Timeout | null = null;
  private pollFailures = 0;
  /** `count` is undefined until Hayward answers, and when that is too old. */
  readonly alarms: { count?: number; failing: boolean } = { failing: false };
  private readonly chlorinatorLog = new ChlorinatorLog((line) => this.log.info(line));
  private readonly offTimers = new Map<number, number>();
  private offTimerCheck: NodeJS.Timeout | null = null;
  /** Removed tiles whose equipment still has to be turned off. */
  private alarmsNotBefore = -Infinity;
  private alarmsKnownAt = Date.now();
  private pollNotBefore = 0;
  /** Hayward asked for this pause, so a command doesn't end it. */
  private askedToWaitUntil = 0;
  private saidUnknownState = false;
  private otherSite: { id: number; count: number; since: number } | null = null;

  constructor(
    homebridgeLog: Logger,
    config: OmniLogicPlatformConfig,
    public readonly hbApi: API,
  ) {
    this.Service = hbApi.hap.Service;
    this.Characteristic = hbApi.hap.Characteristic;
    this.config = tidy(config);
    this.realLog = makeLogger(homebridgeLog, () => this.shuttingDown);
    this.log = makeLogger(this.realLog, () => !!config?.disableLogs);
    this.hiddenIds = new Set(this.config.hideEquipmentIds);
    this.notFireIds = new Set(this.config.notFireEquipmentIds);
    this.readOffTimers();
    this.pollSeconds = this.readPollSeconds();
    for (const key of ['pumpAlertHours', 'heaterAlertHours'] as const) {
      this.config[key] = this.readAlertHours(key);
    }
    this.account = accountMark(String(config?.username ?? ''));

    this.changes = changesOf(config ?? {});
    if (!config?.username || !config?.password) {
      this.realLog.error(
        'OmniLogic: enter your OmniLogic email and password in the plugin settings, then restart Homebridge. Nothing works until then.',
      );
      this.api = new OmniLogicApi('', '', this.log);
      return;
    }

    const tokenStore = new TokenStore(hbApi.user.persistPath(), this.log);
    const cloud = new OmniLogicApi(
      config.username,
      config.password,
      this.log,
      !!config.debug,
      tokenStore,
    );
    cloud.watchOffline = config.offlineCheck === true;
    cloud.changes = this.changes;
    this.themeTiles = this.openThemes();
    this.network = this.openHomeNetwork(cloud);
    this.network?.limitChanges(this.changes);
    if (this.changes === 'none') this.log.info('OmniLogic: view only. The plugin shows your pool and sends no commands.');
    if (this.changes === 'off-only') this.log.info('OmniLogic: the pool is marked as closed. The plugin only turns things off.');
    this.api = this.network ?? cloud;

    hbApi.on('didFinishLaunching', () => {
      this.removeUntickedThemes();
      this.syncThemes();
      this.discoverWithBackoff();
      void this.openPage();
      void this.openFeed();
      // Its own clock: "off" can work while the pool status doesn't.
      this.offTimerCheck = setInterval(() => {
        this.checkOffTimers();
        this.tickAlerts();
      }, OFF_TIMER_CHECK_MS);
    });

    hbApi.on('shutdown', () => {
      this.shuttingDown = true;
      this.api.stop();
      this.page?.stop();
      this.feed?.stop();
      if (this.pollTimer) clearInterval(this.pollTimer);
      if (this.offTimerCheck) clearInterval(this.offTimerCheck);
      if (this.refreshTimer) clearTimeout(this.refreshTimer);
      if (this.retryTimer) clearTimeout(this.retryTimer);
    });
  }

  private openThemes(): ThemeTiles | null {
    if (!this.config.themes?.length) return null;
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { ThemeTiles: Tiles }: typeof import('./theme-tiles') = require('./theme-tiles');
    return new Tiles({
      platform: this,
      log: this.log,
      account: this.account,
      site: () => this.mspSystemId,
      isDiscovered: () => this.isDiscovered,
      isOwn: (c) => this.isOwn(c),
      handlerOf: (a) => this.handlers.get(a.UUID),
      add: (ctx) => void this.addTile(ctx, this.uuidFor(ctx)),
      update: (a) => {
        this.bindHandler(a);
        this.hbApi.updatePlatformAccessories([a]);
      },
    });
  }

  /** Extra work, so a mistake in it must not cost the other tiles. */
  private syncThemes(): void {
    try {
      this.themeTiles?.sync();
    } catch (err: any) {
      this.log.error('OmniLogic: could not update the themes:', err.message);
    }
  }

  /** Only unticking a theme removes its tile, never a reply or a lost address. */
  private removeUntickedThemes(): void {
    this.unregister(this.accessories.filter(({ context: c }) =>
      c?.kind === 'theme' && !this.config.themes?.some((t) => t.id === c.equipmentId)));
  }

  /** Optional in every way: whatever goes wrong here, the cloud still works. */
  private openHomeNetwork(cloud: OmniLogicApi): HomeNetwork | null {
    const address = readAddress(this.config.controllerAddress);
    if (address === null) return null;
    if (!isAddress(address)) {
      this.log.warn(
        `OmniLogic: the controller address in your settings is not an IP address or host name, so the plugin only uses Hayward's cloud. ${ADDRESS_HINT}`,
      );
      return null;
    }
    try {
      // Loaded only here, so nobody without an address runs any of it.
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const local: typeof import('./local/home-network') = require('./local/home-network');
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const themes: typeof import('./local/themes') | null = this.themeTiles && require('./local/themes');
      return new local.HomeNetwork({
        cloud,
        address,
        port: CONTROLLER.port,
        log: this.log,
        debug: !!this.config.debug,
        tiles: () => this.accessories.map((a) => a.context).filter((c) => this.isOwn(c)),
        themes: themes ? new themes.ThemeBook({ ...this.config, notFireIds: this.notFireIds }) : undefined,
        realLog: this.realLog,
        onRead: () => {
          const snap = this.network?.homeSnapshot;
          if (snap) this.handlers.forEach((handler) => handler.confirm(snap));
          this.syncThemes();
        },
      });
    } catch (err: any) {
      this.log.warn(
        `OmniLogic: the home network part of the plugin could not start (${err?.name}), so the plugin only uses Hayward's cloud.`,
      );
      return null;
    }
  }

  /** Optional as well: a problem with the page never touches the tiles. */
  private async openPage(): Promise<void> {
    if (this.config.showPoolPage !== true) return;
    const passcode = String(this.config.poolPagePasscode ?? '');
    const port = Number(this.config.poolPagePort ?? DEFAULT_PAGE_PORT);
    const no = (why: string) => this.realLog.warn(`OmniLogic: the pool page is off. ${why}`);
    if (passcode.length < 8) return no('Set a passcode of at least 8 characters in the plugin settings.');
    if (passcode === this.config.password) return no('Its passcode must not be your OmniLogic password.');
    if (!Number.isInteger(port) || port < 1024 || port > 65535) return no('Its port must be from 1024 to 65535.');
    try {
      // Loaded only here, so nobody without the page runs any of it.
      const [{ PageServer }, { PageView }] = await Promise.all([import('./page/server'), import('./page/view')]);
      if (this.shuttingDown) return;
      this.page = new PageServer({
        port,
        passcode,
        folder: this.hbApi.user.persistPath(),
        log: this.log,
        state: this.stateOf(PageView),
      });
      await this.page.start();
      this.log.info(`OmniLogic: the pool page is ready at port ${port} of this computer, such as http://homebridge.local:${port}. It only shows your pool and can't change anything.`);
    } catch (err: any) {
      no(err?.code === 'EADDRINUSE'
        ? `Something else already uses port ${port}. Choose another in the plugin settings.`
        : `It could not start (${err?.code ?? err?.name}).`);
    }
  }

  /** What the pool page and the status feed show. Both read the same view. */
  private stateOf(View: typeof PageView): () => PageState {
    const isNew = !this.pageView;
    const view = (this.pageView ??= new View(this.pollSeconds * 1000));
    // Once, or the same reading would count twice toward how fast the water warms.
    if (isNew && this.latestTelemetry) view.note(this.latestTelemetry, this.topology);
    const own = () => this.accessories
      .map((a) => a.context)
      .filter((c) => this.isOwn(c) && c.mspSystemId === this.mspSystemId && !SENSORS.has(c.kind));
    return () => view.read({
      topology: this.topology,
      snap: this.latestTelemetry,
      isCurrent: this.isCurrent(this.latestTelemetry?.timestamp),
      atHome: !!this.latestTelemetry?.fromHome,
      offline: this.isControllerOffline,
      changes: this.changes,
      lastChange: this.lastChange,
      units: this.config.temperatureUnits === 'C' ? 'C' : 'F',
      hiddenIds: this.hiddenIds,
      notFireIds: this.notFireIds,
      offAt: new Map(
        own().flatMap((c) => (c.offAt === undefined ? [] : [[c.equipmentId, c.offAt] as const])),
      ),
      fireIds: new Set(own().filter((c) => c.fire).map((c) => c.equipmentId)),
    });
  }

  /** For a dashboard on the same computer. Off unless the owner turns it on. */
  private async openFeed(): Promise<void> {
    if (this.config.statusFeed !== true) return;
    const port = Number(this.config.statusFeedPort ?? DEFAULT_FEED_PORT);
    const no = (why: string) => this.realLog.warn(`OmniLogic: the status feed is off. ${why}`);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) return no('Its port must be from 1024 to 65535.');
    if (this.config.showPoolPage === true && port === Number(this.config.poolPagePort ?? DEFAULT_PAGE_PORT)) {
      return no('Its port must differ from the pool page\'s.');
    }
    try {
      const [{ StatusFeed }, { PageView }] = await Promise.all([import('./page/feed'), import('./page/view')]);
      if (this.shuttingDown) return;
      this.feed = new StatusFeed({ port, log: this.log, state: this.stateOf(PageView) });
      await this.feed.start();
      this.log.info(`OmniLogic: status feed: http://127.0.0.1:${port}/state (read-only, this computer only).`);
    } catch (err: any) {
      this.feed = null;
      no(err?.code === 'EADDRINUSE'
        ? `Something else already uses port ${port}. Choose another in the plugin settings.`
        : `It could not start (${err?.code ?? err?.name}).`);
    }
  }

  /** A tile from this account. Older versions didn't say which. */
  private isOwn(c: AccessoryContext | undefined): boolean {
    return c?.mspSystemId !== undefined && (c.account === undefined || c.account === this.account);
  }

  configureAccessory(restored: PlatformAccessory): void {
    const accessory = restored as PlatformAccessory<AccessoryContext>;
    // Limits and settings may have changed since; discovery checks them again.
    if (accessory.context) accessory.context.checked = false;
    this.accessories.push(accessory);
    try {
      // Connect it now. Without this, a tap while Hayward is down would look
      // like it worked although nothing was sent.
      this.bindHandler(accessory);
    } catch (err: any) {
      this.log.warn(`OmniLogic: could not restore a tile yet. ${err.message}`);
    }
  }

  /** Whether data from this moment is recent enough to show as live. */
  isCurrent(timestamp: number | undefined): boolean {
    const maxAge = Math.max(3 * this.pollSeconds, 120) * 1000;
    return timestamp !== undefined && Date.now() - timestamp <= maxAge;
  }

  /** Includes a heater that was turned on a moment ago. */
  isHeaterOn(equipmentId: number): boolean {
    for (const a of this.accessories) {
      const handler = this.handlers.get(a.UUID);
      if (a.context.equipmentId === equipmentId && handler instanceof HeaterAccessory) {
        return handler.isOn;
      }
    }
    const enable = this.latestTelemetry?.byId.get(equipmentId)?.['@_enable'];
    return /^(yes|true|1)$/i.test(String(enable));
  }

  /** Whether the controller says it is in service or configuration mode. */
  isBeingServiced(): boolean {
    return isServiced(this.latestTelemetry);
  }

  private unknownStates = 0;

  /** Say once that service mode can't be recognized. */
  private checkServiceState(snap: TelemetrySnapshot): void {
    const state = snap.byId.get(0)?.['@_state'];
    const isKnown = /^[0-4]$/.test(String(state ?? ''));
    this.unknownStates = isKnown ? 0 : this.unknownStates + 1;
    // One reply can leave it out.
    if (this.unknownStates < 2 || this.saidUnknownState) return;
    this.saidUnknownState = true;
    this.log.warn(
      `OmniLogic: the controller ${state ? "reports a state this plugin doesn't know" : "doesn't report its state"}, so the plugin can't tell when it is in service mode. Cut the power before anyone works on the equipment.`,
    );
  }

  /** How long the owner lets this run, or undefined. */
  offAfterMinutes(equipmentId: number): number | undefined {
    return this.offTimers.get(equipmentId);
  }

  private readOffTimers(): void {
    for (const row of asList<any>(this.config.offTimers)) {
      const id = Number(row?.equipmentId || NaN);
      const minutes = Number(row?.minutes || NaN);
      if (id > 0 && minutes >= 1 && minutes <= 1440 && !this.offTimers.has(id)) {
        this.offTimers.set(id, minutes);
      } else if (row && Object.keys(row).length) {
        this.realLog.warn(
          this.offTimers.has(id)
            ? `OmniLogic: Equipment ID ${id} has more than one timer to turn it off. The plugin uses the first.`
            : 'OmniLogic: ignoring a timer to turn something off. It needs an Equipment ID and 1 to 1440 minutes.',
        );
      }
    }
  }

  /** The owner relies on these, so say which ones work. */
  private logOffTimers(): void {
    for (const [id, minutes] of this.offTimers) {
      const tile = this.accessories.find(
        ({ UUID, context: c }) =>
          c.equipmentId === id && !SENSORS.has(c.kind) && c.kind !== 'theme' &&
          !this.handlers.get(UUID)?.leaving,
      );
      if (tile) {
        this.log.info(
          `OmniLogic: "${tile.displayName}" turns off ${minutes} minutes after you turn it on in Apple Home.`,
        );
      } else {
        this.realLog.warn(
          `OmniLogic: the timer for Equipment ID ${id} does nothing, because no light, pump, heater or relay in Apple Home has that ID.`,
        );
      }
    }
  }

  private checkOffTimers(): void {
    for (const handler of this.handlers.values()) {
      handler.checkOffTimer();
    }
    this.unregister(
      this.accessories.filter(
        (a) => this.handlers.get(a.UUID)?.leaving && a.context.offAt === undefined,
      ),
    );
  }

  /** Apart from the timers, so a mistake in an alert can't cost an "off". */
  private tickAlerts(): void {
    for (const handler of this.handlers.values()) {
      try {
        handler.tick();
      } catch (err: any) {
        this.log.error('OmniLogic: could not check an alert:', err.message);
      }
    }
  }

  /** Ask for alarms now and then. A failure here never affects other tiles. */
  private async checkAlarms(): Promise<void> {
    if (!this.config.showPoolAlert || this.mspSystemId === null) return;
    // Going to the home network makes them unknown at once.
    if (Date.now() < this.alarmsNotBefore && !this.network?.isHome) return;
    this.alarmsNotBefore = Date.now() + ALARM_GAP_MS;
    try {
      this.alarms.count = await this.api.getAlarmCount(this.mspSystemId);
      this.alarmsKnownAt = Date.now();
      if (this.alarms.failing) this.log.info('OmniLogic: alarms are being checked again.');
      this.alarms.failing = false;
    } catch (err: any) {
      this.log.debug('OmniLogic: could not get the alarms.', err.message);
      const isElsewhere = err instanceof NotHereError;
      const refused = err instanceof RefusedError;
      if (refused) this.alarmsNotBefore = Date.now() + ALARM_REFUSED_GAP_MS;
      // Asking costs nothing then, so notice at once when Hayward is back.
      else if (isElsewhere) this.alarmsNotBefore = 0;
      else if (Date.now() - this.alarmsKnownAt < ALARM_MAX_AGE_MS) return;
      this.alarms.count = undefined;
      if (!this.alarms.failing) {
        this.log.warn(
          `OmniLogic: alarms are not being checked, because Hayward ${
            refused
              ? 'does not let this account see them'
              : isElsewhere ? 'can\'t be reached and the home network does not have them' : 'has not sent them for an hour'
          }.`,
        );
      }
      this.alarms.failing = true;
    }
  }

  private printedProblem = false;
  private reportSavedAt = 0;
  /** Why the pool status can't be loaded now. */
  private statusProblem?: string;

  private get isReportOld(): boolean {
    return Date.now() - this.reportSavedAt >= REPORT_EVERY_MS;
  }

  /** Keep the latest report for the settings page. */
  private makeReport(problem = this.statusProblem): string {
    const report = supportReport({
      versions: {
        plugin: version,
        Homebridge: this.hbApi.serverVersion,
        'Node.js': process.versions.node,
        system: `${process.platform} ${process.arch}`,
      },
      config: this.config,
      topology: this.topology,
      telemetry: this.latestTelemetry,
      recent: this.api.recent,
      problem,
    });
    saveReport(this.hbApi.user.persistPath(), report);
    this.reportSavedAt = Date.now();
    return report;
  }

  /** Once, if the owner asked for it. With `problem`, the pool can't be loaded. */
  private printReport(report: string, problem?: string): void {
    const folder = this.hbApi.user.persistPath();
    if (!isReportDue(folder, !!this.config.printSupportReport, problem !== undefined)) return;
    if (problem !== undefined && this.printedProblem) return;
    this.printedProblem = problem !== undefined;
    markReportPrinted(folder, problem !== undefined);
    this.realLog.info(`\n${report}`);
  }

  scheduleTelemetryRefresh(): void {
    if (this.shuttingDown || this.mspSystemId == null) return;
    if (this.refreshTimer) return;
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = null;
      // One already under way may have started before the command.
      const earlier = this.refreshing ?? Promise.resolve();
      earlier.catch(() => undefined).then(() => {
        if (Date.now() >= this.askedToWaitUntil) return this.refreshTelemetry();
      }).catch((err) => {
        this.log.debug('OmniLogic post-set refresh failed:', err.message);
      });
    }, 1500);
  }

  private refreshTelemetry(): Promise<void> {
    this.refreshing ??= this.fetchTelemetry().finally(() => {
      this.refreshing = null;
    });
    return this.refreshing;
  }

  private async fetchTelemetry(): Promise<void> {
    if (this.mspSystemId == null) return;
    let snap: TelemetrySnapshot;
    try {
      snap = await this.api.getTelemetry(this.mspSystemId);
    } catch (err: any) {
      const wait =
        err.retryInMs ??
        Math.min(this.pollSeconds * 1000 * 2 ** this.pollFailures, 300_000);
      this.pollFailures += 1;
      this.pollNotBefore = Date.now() + wait;
      // For sign-in, the session keeps to its own waits.
      if (err.retryInMs && !(err instanceof SignInError)) this.askedToWaitUntil = this.pollNotBefore;
      // Say it once per outage, not on every poll.
      const isNew = !this.telemetryFailing;
      this.statusProblem = problemOf(err);
      this.isControllerOffline = err instanceof ControllerOfflineError;
      if ((isNew || this.isReportOld) && !this.shuttingDown) this.makeReport();
      if (isNew) {
        this.telemetryFailing = true;
        const log = err instanceof SignInError ? this.realLog : this.log;
        log.warn(
          `OmniLogic: could not get the latest pool status. ${err.message} Tiles show No Response if this lasts more than about two minutes.`,
        );
      }
      throw err;
    }
    this.pollFailures = 0;
    this.pollNotBefore = 0;
    const isBack = this.telemetryFailing;
    this.statusProblem = undefined;
    this.isControllerOffline = false;
    if (isBack) {
      this.telemetryFailing = false;
      this.log.info('OmniLogic: pool status is up to date again.');
    }
    this.broadcast(snap);
    if (isBack || this.isReportOld) this.makeReport();
    // Not awaited: slow alarms must not hold up the pool status.
    void this.checkAlarms();
  }

  private broadcast(snap: TelemetrySnapshot): void {
    this.latestTelemetry = snap;
    this.pageView?.note(snap, this.topology);
    this.checkServiceState(snap);
    this.chlorinatorLog.note(this.topology?.bows.flatMap((b) => b.chlorinators.map((c) => ({
      systemId: c.systemId, name: c.name || `${b.name} Chlorinator`,
    }))) ?? [], snap.byId);
    for (const handler of this.handlers.values()) {
      try {
        handler.receive(snap);
      } catch (err: any) {
        this.log.error('OmniLogic: could not update a tile:', err.message);
      }
    }
  }

  /**
   * Run discovery, retrying with exponential backoff on failure. Many
   * Homebridge restarts happen overnight when the Hayward cloud may be
   * briefly down; we don't want a transient failure to permanently
   * disable the plugin until the next restart.
   */
  private discoverWithBackoff(): void {
    let attempt = 0;
    let failures = 0;
    const said = new Set<string>();
    const run = async () => {
      if (this.shuttingDown) return;
      try {
        await this.discover();
      } catch (err: any) {
        if (this.shuttingDown) return;
        // Only the controller is asked during a break, so it can be often.
        const isBreak = err instanceof BreakError;
        const delay = isBreak
          ? err.retryInMs!
          : Math.max(Math.min(5_000 * 2 ** attempt, 300_000), err.retryInMs ?? 0);
        this.retryTimer = setTimeout(run, delay);
        failures += 1;
        if (!isBreak) attempt += 1;
        // Once per break and reason, not every half a minute.
        const news = isBreak ? `${err.until} ${err.message}` : '';
        const isNews = !isBreak || !said.has(news);
        said.add(news);
        // Sign-in problems need the owner, so they show even with logs off.
        const log = err instanceof SignInError ? this.realLog : this.log;
        if (isNews) log.error(
          `OmniLogic: could not load your pool. ${err.message}` +
            // A rejected password already says how long it waits.
            (err.message.includes('before it tries again')
              ? ''
              : ` Trying again in ${Math.round(delay / 1000)} seconds.`),
        );
        // One failed try at startup says little; wait for the full report.
        if (!isNews && failures !== 3 && !this.isReportOld) return;
        const report = this.makeReport(problemOf(err));
        if (err instanceof SignInError || failures >= 3) this.printReport(report, err.message);
      }
    };
    run();
  }

  private async discover(): Promise<void> {
    const site = this.chooseSite(await this.api.getSites());
    const topology = await this.api.getMspConfig(site);
    this.mspSystemId = site;
    this.topology = topology;
    this.logEquipmentInventory(topology);

    try {
      await this.refreshTelemetry();
    } catch {
      // Already logged. Tiles show No Response until a poll succeeds.
    }
    if (this.shuttingDown) return;

    const all = this.findEquipment(topology);
    const desired = all.filter((c) => c.wanted).map((c) => c.ctx);
    this.nameNewTiles(desired);
    this.syncAccessories(desired, all.map((c) => c.ctx));
    this.logSummary(desired, topology);
    this.printReport(this.makeReport());
    this.logUnavailableShows();
    this.logOffTimers();
    this.isDiscovered = true;
    this.syncThemes();
    this.startPolling();
  }

  /**
   * Print the discovered topology so users can copy IDs into
   * `hideEquipmentIds` if they want to suppress an accessory.
   */
  private logEquipmentInventory(topology: BackyardTopology): void {
    this.log.info(
      'OmniLogic: found this equipment:',
    );
    for (const bow of topology.bows) {
      this.log.info(`  ${bow.name} (Equipment ID ${bow.systemId}):`);
      for (const [kind, list] of [
        ['Heater', bow.heaters],
        ['Filter', bow.filters],
        ['Pump', bow.pumps],
        ['Light', bow.lights],
        ['Chlorinator', bow.chlorinators],
        ['Relay', bow.relays],
      ] as const) {
        for (const e of list) {
          this.log.info(`    ${kind} "${e.name || kind}" (Equipment ID ${e.systemId})`);
        }
      }
      for (const l of bow.lights) {
        const shows = showsForLight(l.type, !!l.v2).map((s) => s.name);
        this.log.info(
          `    "${l.name}" is a ${l.type ?? 'light of unknown type'}${l.v2 ? ' (V2)' : ''}. ` +
            (shows.length
              ? `Shows: ${shows.join(', ')}.`
              : 'Its shows are not known to this plugin; please open an issue with this line.'),
        );
      }
    }
  }

  private logSummary(desired: AccessoryContext[], topology: BackyardTopology): void {
    const counts = new Map<string, number>();
    for (const { kind } of desired) {
      const label = kind === 'temperature' ? 'water temperature' : kind;
      counts.set(label, (counts.get(label) ?? 0) + 1);
    }
    const list = [...counts].map(([label, n]) => `${label} ${n}`).join(', ');
    this.log.info(`OmniLogic: ${desired.length} tiles in Apple Home (${list || 'none'}).`);
    for (const e of topology.yard) {
      const about = [e.type, e.function].filter(Boolean).join(', ');
      const fire = fireReason(e, this.notFireIds) ? ' It looks like a fire feature.' : '';
      this.log.info(
        `OmniLogic: found but not supported yet, because it is in the yard and not at a pool: ${e.kind} "${e.name}" (Equipment ID ${e.systemId}${about && `, ${about}`}).${fire}`,
      );
    }
    if (topology.unknown.length) {
      this.log.info(
        `OmniLogic: found, but this plugin doesn't know what it is: ${topology.unknown.join(', ')}. Please open an issue with this line.`,
      );
    }
  }

  private logUnavailableShows(): void {
    const lights = this.accessories
      .filter((a) => a.context.kind === 'light')
      .map(({ context: c }) => ({ type: c.lightType, v2: c.lightV2 }));
    const missing = unavailableShows(this.config.lightShows ?? [], lights);
    if (lights.length && missing.length) {
      this.realLog.warn(
        `OmniLogic: skipped these light shows, because no light in Apple Home has them: ${missing.join(', ')}.`,
      );
    }
  }

  /** What to send a heater: inside the controller's limits and the owner's. */
  private heaterLimits(heater: EquipmentRef, bow: BodyOfWater) {
    const label = `${bow.name} Heater`;
    const outer = { min: F_MIN, max: F_MAX };
    const range = usableRange(heater.min, heater.max, outer);
    if (!range) this.logNoLimits(label, `${F_MIN}-${F_MAX}°F`);
    const { min, max } = range ?? outer;
    const isSpa = bow.type === 'BOW_SPA';
    const setting = isSpa
      ? this.config.maxSpaTemperature
      : this.config.maxPoolTemperature;
    if (setting === undefined || setting === null) return { min, max };
    const ownerF =
      this.config.temperatureUnits === 'C' ? (setting * 9) / 5 + 32 : setting;
    if (!(ownerF >= min)) {
      this.realLog.warn(
        `OmniLogic: ignoring the maximum ${isSpa ? 'spa' : 'pool'} temperature of ${setting}, because it is below the lowest this heater accepts. Check it matches your Temperature Units setting.`,
      );
      return { min, max };
    }
    return { min, max: Math.min(max, Math.floor(ownerF)) };
  }

  private pumpLimits(pump: EquipmentRef, bow: BodyOfWater): { min?: number; max?: number } {
    const range = usableRange(pump.min, pump.max, { min: 1, max: 100 });
    if (!range) this.logNoLimits(pump.name || `${bow.name} Pump`, 'up to 100% speed');
    return range ?? {};
  }

  private logNoLimits(name: string, used: string): void {
    this.log.info(
      `OmniLogic: the controller gave no usable limits for ${name}, so it accepts ${used}.`,
    );
  }

  /** Leave out things that control a flame unless asked for. */
  private allowFire(e: EquipmentRef, ctx: AccessoryContext): boolean {
    const reason = fireReason(e, this.notFireIds);
    // A reply can leave the type out; that doesn't make the flame go away.
    const before = this.accessories.find((a) => a.UUID === this.uuidFor(ctx));
    const stillFire =
      before?.context.fire &&
      e.function === undefined &&
      !this.notFireIds.has(e.systemId);
    if (!reason && !stillFire) return true;
    ctx.fire = true;
    // Removing a tile someone already has would break their automations.
    const shown = !!before || !!this.config.showFireFeatures;
    this.log.warn(
      `OmniLogic: "${e.name}" (Equipment ID ${e.systemId}) looks like a fire feature by its ${reason ?? 'earlier type'}, so ` +
        (shown
          ? 'Apple Home can turn it off but not on.'
          : 'it is not in Apple Home. To add an off-only tile, turn on Fire Features, Off Only.') +
        (reason === 'name'
          ? ' If it is not a fire feature, add its ID to Not a Fire Feature.'
          : ''),
    );
    return shown;
  }

  /** Everything the controller lists, and whether the settings want it shown. */
  private findEquipment(
    topology: BackyardTopology,
  ): { ctx: AccessoryContext; wanted: boolean }[] {
    const cfg = this.config;
    const found: { ctx: AccessoryContext; wanted: boolean }[] = [];
    const sensors = cfg.waterTemperatureSensors ?? 'all';

    for (const bow of topology.bows) this.fillGaps(topology.mspSystemId, bow);
    // A spa's own pump can rest for days. It only counts if there is no pool.
    const filtered = topology.bows.filter((bow) => bow.filters.length);
    const pools = filtered.filter((bow) => bow.type !== 'BOW_SPA');
    const watchesPump = (bow: BodyOfWater) => (pools.length ? pools : filtered).includes(bow);
    for (const bow of topology.bows) {
      const add = (
        kind: AccessoryContext['kind'],
        e: EquipmentRef,
        shown: boolean,
        fallbackName: string,
        extra: Partial<AccessoryContext> = {},
      ) => {
        const ctx: AccessoryContext = {
          kind,
          mspSystemId: topology.mspSystemId,
          bowId: bow.systemId,
          equipmentId: e.systemId,
          bowName: bow.name,
          name: e.name || fallbackName,
          equipmentName: e.name,
          checked: true,
          account: this.account,
          reported: {
            min: e.min,
            max: e.max,
            variableSpeed: e.variableSpeed,
            minPumpSpeed: e.minPumpSpeed,
            bowType: bow.type,
            burnerIds: e.burnerIds,
          },
          ...extra,
        };
        // These share their ID with the water temperature, which is what hiding
        // that ID is for. They have their own setting.
        const wanted = shown && (HAS_OWN_SETTING.has(kind) || !this.hiddenIds.has(e.systemId));
        const canBurn = kind === 'pump' || kind === 'relay';
        const allowed = !canBurn || this.allowFire(e, ctx);
        if (ctx.fire) ctx.slider = undefined;
        found.push({ ctx, wanted: wanted && allowed });
      };

      const showHeaters = cfg.exposeHeaters !== false;
      for (const h of bow.heaters) {
        const name = `${bow.name} Heater`;
        add('heater', h, showHeaters, name, {
          name,
          burnerIds: h.burnerIds,
          ...this.heaterLimits(h, bow),
        });
      }
      for (const l of bow.lights) {
        add('light', l, cfg.exposeLights !== false, `${bow.name} Light`, {
          lightType: l.type,
          lightV2: l.v2,
        });
      }
      const showPumps = cfg.exposePumps !== false;
      for (const f of bow.filters) {
        const fire = !!fireReason(f, this.notFireIds);
        add('filter', f, showPumps, `${bow.name} Pump`, this.pumpExtras(f, bow, fire));
      }
      for (const p of bow.pumps) {
        const fire = !!fireReason(p, this.notFireIds);
        add('pump', p, showPumps, `${bow.name} Pump`, this.pumpExtras(p, bow, fire));
      }
      for (const c of bow.chlorinators) {
        add('chlorinator', c, cfg.exposeChlorinator !== false, `${bow.name} Chlorinator`);
      }
      for (const r of bow.relays) {
        add('relay', r, cfg.exposeRelays !== false, `${bow.name} Relay`);
      }
      add(
        'temperature',
        { systemId: bow.systemId, name: `${bow.name} Water Temperature` },
        sensors === 'all' || (sensors === 'pool' && bow.type !== 'BOW_SPA'),
        '',
      );
      if (bow.type === 'BOW_SPA' && bow.heaters.length) {
        add(
          'spaReady',
          { systemId: bow.systemId, name: `${bow.name} Ready` },
          !!cfg.showSpaReady,
          '',
          { heaterIds: bow.heaters.map((h) => h.systemId) },
        );
      }
      const alert = (kind: 'pumpAlert' | 'heaterAlert', what: string, hours: number | undefined, on: EquipmentRef[]) =>
        add(kind, { systemId: bow.systemId, name: `${bow.name} ${what}` }, !!hours, '', {
          watchedIds: on.map((e) => e.systemId),
        });
      if (bow.heaters.length) alert('heaterAlert', 'Heater Left On', cfg.heaterAlertHours, bow.heaters);
      if (watchesPump(bow)) alert('pumpAlert', 'Pump Stopped', cfg.pumpAlertHours, bow.filters);
      if (cfg.spilloverIds?.includes(bow.systemId)) {
        const spillover = spilloverPump(topology, bow);
        if ('pump' in spillover) {
          const { pump } = spillover;
          add('spillover', { systemId: bow.systemId, name: `${bow.name} Spillover` }, true, '', {
            pumpId: pump.systemId,
            ...this.pumpLimits(pump, bow),
          });
        } else {
          this.realLog.warn(`OmniLogic: no spillover switch for ${bow.name}, because ${spillover.why}.`);
        }
      }
    }
    if (cfg.showSpaReady && !found.some(({ ctx }) => ctx.kind === 'spaReady')) {
      this.log.info('OmniLogic: no Spa Ready alert, because the controller lists no spa with a heater.');
    }
    if (cfg.pumpAlertHours && !filtered.length) {
      this.log.info('OmniLogic: no Pump Stopped alert, because the controller lists no filter pump.');
    }
    if (cfg.heaterAlertHours && !topology.bows.some((bow) => bow.heaters.length)) {
      this.log.info('OmniLogic: no Heater Left On alert, because the controller lists no heater.');
    }
    const siteWide = {
      mspSystemId: topology.mspSystemId,
      bowId: 0,
      bowName: '',
      checked: true,
      account: this.account,
    };
    found.push({
      ctx: { ...siteWide, kind: 'poolAlert', equipmentId: 0, name: 'Pool Needs Attention' },
      wanted: !!cfg.showPoolAlert,
    });
    found.push({
      ctx: { ...siteWide, kind: 'offlineAlert', equipmentId: 0, name: 'Pool Offline' },
      wanted: !!cfg.showOfflineAlert,
    });
    const air = topology.airSensor;
    if (air) {
      const ctx: AccessoryContext = {
        ...siteWide,
        kind: 'airTemperature',
        equipmentId: air.systemId,
        name: 'Air Temperature',
        equipmentName: air.name,
      };
      const wanted = !!cfg.showAirTemperature && !this.hiddenIds.has(air.systemId);
      found.push({ ctx, wanted });
    } else if (cfg.showAirTemperature) {
      this.log.info('OmniLogic: the controller lists no air temperature sensor.');
    }
    return found;
  }

  /**
   * Use what the controller said before for anything this reply leaves out, so
   * an odd reply can't widen a limit or turn a slider back into a switch.
   */
  private fillGaps(mspSystemId: number, bow: BodyOfWater): void {
    const before = (e: EquipmentRef): ReportedFacts =>
      this.accessories.find(
        ({ context: c }) =>
          c?.mspSystemId === mspSystemId &&
          c.bowId === bow.systemId &&
          c.equipmentId === e.systemId,
      )?.context.reported ?? {};
    for (const e of [...bow.heaters, ...bow.filters, ...bow.pumps]) {
      const old = before(e);
      e.min ??= old.min;
      e.max ??= old.max;
      e.variableSpeed ??= old.variableSpeed;
      e.minPumpSpeed ??= old.minPumpSpeed;
      if (!e.burnerIds?.length) e.burnerIds = old.burnerIds;
      bow.type ??= old.bowType;
    }
  }

  /** Settings for a pump: its limits, and its slider if the owner chose one. */
  private pumpExtras(
    pump: EquipmentRef,
    bow: BodyOfWater,
    fire: boolean,
  ): Partial<AccessoryContext> {
    const limits = this.pumpLimits(pump, bow);
    if (!this.config.pumpSliderEquipmentIds?.includes(pump.systemId)) return limits;
    const why = fire
      ? 'it may control a flame'
      : !pump.variableSpeed
        ? 'the controller does not list it as variable speed'
        : limits.max === undefined && 'the controller sent no usable speed limits';
    if (why) {
      this.realLog.warn(`OmniLogic: no speed slider for ${pump.name || bow.name}, because ${why}.`);
      return limits;
    }
    const minimums = bow.heaters.map((h) => h.minPumpSpeed ?? 0);
    if (bow.heaters.some((h) => h.minPumpSpeed === undefined)) {
      this.log.warn(
        `OmniLogic: the controller doesn't say how fast ${pump.name || bow.name} must run for the heater, so don't slow it down while heating.`,
      );
    }
    return {
      ...limits,
      slider: true,
      heaterIds: bow.heaters.map((h) => h.systemId),
      heaterMinSpeed: Math.max(0, ...minimums),
    };
  }

  /** Name new tiles apart; a tile someone already has keeps its name. */
  private nameNewTiles(desired: AccessoryContext[]): void {
    const names = distinctNames(
      desired.map((ctx) => {
        const old = this.accessories.find((a) => a.UUID === this.uuidFor(ctx))?.context;
        const renamedAtPool =
          old?.equipmentName !== undefined && old.equipmentName !== ctx.equipmentName;
        const fixed = !!old?.name && !renamedAtPool;
        return { name: fixed ? old.name : ctx.name, bowName: ctx.bowName, fixed };
      }),
    );
    desired.forEach((ctx, i) => (ctx.name = names[i]));
    const twice = new Set(names.filter((n, i) => names.indexOf(n) !== i));
    for (const name of twice) {
      this.log.info(
        `OmniLogic: more than one tile is called "${name}". Rename them in the Home app so Siri can tell them apart.`,
      );
    }
  }

  /**
   * Stay on the site the existing tiles belong to. Only an email change, or
   * the same other site several times in a row, moves to another one.
   */
  private chooseSite(ids: number[]): number {
    if (ids.length > 1) {
      this.log.info(
        `OmniLogic: this account has ${ids.length} pools. The plugin controls one of them.`,
      );
    }
    const tiles = tilesPerSite(this.accessories.map((a) => a.context), this.account);
    const known = siteInUse(ids, tiles);
    if (known !== undefined) return known;
    if (!tiles.size) return ids[0];

    if (this.otherSite?.id !== ids[0]) {
      this.otherSite = { id: ids[0], count: 0, since: Date.now() };
    }
    this.otherSite.count += 1;
    if (this.otherSite.count >= 3 && Date.now() - this.otherSite.since >= 15 * 60_000) {
      return ids[0];
    }
    throw new HaywardError(
      'Hayward listed a different pool than before. If this lasts 15 minutes, the plugin switches to it.',
    );
  }

  /** Equipment that gets another tile keeps its running timer. */
  private moveOffTimer(ctx: AccessoryContext, uuid: string): void {
    const old = this.accessories.find(
      (a) =>
        a.UUID !== uuid &&
        a.context?.offAt !== undefined &&
        a.context.mspSystemId === ctx.mspSystemId &&
        a.context.equipmentId === ctx.equipmentId,
    );
    if (!old || SENSORS.has(ctx.kind)) return;
    ctx.offAt = old.context.offAt;
    old.context.offAt = undefined;
  }

  private syncAccessories(desired: AccessoryContext[], all: AccessoryContext[]): void {
    const wanted = new Set<string>();
    for (const ctx of desired) {
      const uuid = this.uuidFor(ctx);
      this.moveOffTimer(ctx, uuid);
      wanted.add(uuid);
      const existing = this.accessories.find((a) => a.UUID === uuid);
      if (existing) {
        const old = existing.context;
        existing.context = {
          ...ctx,
          // A reply that leaves the model out must not take away its shows.
          lightType: ctx.lightType ?? old.lightType,
          lightV2: ctx.lightV2 ?? old.lightV2,
          lastTempC: old.lastTempC,
          offAt: old.offAt ?? ctx.offAt,
          spillSettled: old.spillSettled,
          announcedF: old.announcedF,
          alertOpen: old.alertOpen,
          watchSince: old.watchSince,
          watchSeenAt: old.watchSeenAt,
          alertForService: old.alertForService,
        };
        existing.displayName = ctx.name;
        this.bindHandler(existing);
        this.hbApi.updatePlatformAccessories([existing]);
      } else {
        this.addTile(ctx, uuid);
      }
    }
    this.removeUnwanted(wanted, all);
  }

  private addTile(ctx: AccessoryContext, uuid: string): void {
    const accessory = new this.hbApi.platformAccessory<AccessoryContext>(ctx.name, uuid);
    accessory.context = ctx;
    this.bindHandler(accessory);
    this.hbApi.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [accessory]);
    this.accessories.push(accessory);
  }

  /**
   * Removing a tile also removes its room, scenes and automations, so only the
   * owner's settings do that, never something missing from Hayward's reply.
   */
  private removeUnwanted(wanted: Set<string>, all: AccessoryContext[]): void {
    const listed = new Map(all.map((c) => [this.uuidFor(c), c]));
    const slot = (c: AccessoryContext) => `${c?.mspSystemId}:${c?.bowId}:${c?.equipmentId}`;
    const slots = new Set(all.filter((c) => !SENSORS.has(c.kind)).map(slot));
    const remove: PlatformAccessory<AccessoryContext>[] = [];
    const missing: PlatformAccessory<AccessoryContext>[] = [];
    for (const a of this.accessories) {
      if (wanted.has(a.UUID)) continue;
      const c = a.context;
      // They come from the home network and have rules of their own.
      if (c?.kind === 'theme') continue;
      const isUnwanted =
        listed.has(a.UUID) ||
        // Another controller can use the same IDs for other equipment.
        (this.hiddenIds.has(c?.equipmentId) &&
          !HAS_OWN_SETTING.has(c.kind) &&
          c.mspSystemId === this.mspSystemId) ||
        this.isTurnedOff(c) ||
        // The same thing now has a tile of another type.
        (!SENSORS.has(c?.kind) && slots.has(slot(c)));
      (isUnwanted ? remove : missing).push(a);
    }
    for (const a of missing) {
      const handler = this.handlers.get(a.UUID);
      if (handler) handler.listed = false;
      if (this.network && a.context && !a.context.unlisted) {
        a.context.unlisted = true;
        this.hbApi.updatePlatformAccessories([a]);
      }
      this.log.warn(
        `OmniLogic: the controller no longer lists "${a.displayName}". Its tile stays, so you keep its room and automations. If it is gone for good, ${
          a.context?.mspSystemId === this.mspSystemId
            ? HAS_OWN_SETTING.has(a.context.kind)
              ? `turn it off in the plugin settings${a.context.kind === 'spillover' ? ' (spilloverIds in config.json)' : ''}`
              : `add Equipment ID ${a.context.equipmentId} to Hide Equipment IDs`
            : 'remove it under Remove Individual Accessories in the Homebridge settings, because it belongs to another pool'
        }.`,
      );
    }
    // One with a running timer stays until it is off, so that a restart can't
    // forget it. See checkOffTimers().
    const isRunning = (a: PlatformAccessory<AccessoryContext>) =>
      a.context?.offAt !== undefined && this.handlers.has(a.UUID);
    for (const a of remove.filter(isRunning)) {
      this.handlers.get(a.UUID)!.leave();
      this.log.info(
        `OmniLogic: "${a.displayName}" was on with a timer, so the plugin turns it off and then removes its tile.`,
      );
    }
    this.unregister(remove.filter((a) => !isRunning(a)));
  }

  private unregister(gone: PlatformAccessory<AccessoryContext>[]): void {
    if (!gone.length) return;
    this.hbApi.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, gone);
    for (const a of gone) {
      this.accessories.splice(this.accessories.indexOf(a), 1);
      const handler = this.handlers.get(a.UUID);
      if (handler) handler.removed = true;
      this.handlers.delete(a.UUID);
    }
  }

  private isTurnedOff(ctx: AccessoryContext | undefined): boolean {
    const c = this.config;
    switch (ctx?.kind) {
      case 'spillover':
        return !c.spilloverIds?.includes(ctx.bowId);
      case 'heater':
        return c.exposeHeaters === false;
      case 'light':
        return c.exposeLights === false;
      case 'filter':
      case 'pump':
        return c.exposePumps === false;
      case 'chlorinator':
        return c.exposeChlorinator === false;
      case 'relay':
        return c.exposeRelays === false;
      case 'temperature':
        return c.waterTemperatureSensors === 'none';
      case 'airTemperature':
        return !c.showAirTemperature;
      case 'spaReady':
        return !c.showSpaReady;
      case 'poolAlert':
        return !c.showPoolAlert;
      case 'pumpAlert':
        return !c.pumpAlertHours;
      case 'heaterAlert':
        return !c.heaterAlertHours;
      case 'offlineAlert':
        return !c.showOfflineAlert;
      default:
        return false;
    }
  }

  private bindHandler(
    accessory: PlatformAccessory<AccessoryContext>,
  ): void {
    const ctx = accessory.context;
    if (!ctx?.kind) return;
    const bound = this.handlers.get(accessory.UUID);
    if (bound && bound instanceof PumpSliderAccessory === !!ctx.slider) {
      bound.init();
      return;
    }
    let handler: BaseAccessory | undefined;
    switch (ctx.kind) {
      case 'heater':
        handler = new HeaterAccessory(this, accessory);
        break;
      case 'light':
        handler = new LightAccessory(this, accessory);
        break;
      case 'filter':
      case 'pump':
      case 'chlorinator':
      case 'relay':
        handler = ctx.slider
          ? new PumpSliderAccessory(this, accessory)
          : new SwitchAccessory(this, accessory);
        break;
      case 'spillover':
        handler = new SpilloverAccessory(this, accessory);
        break;
      case 'temperature':
      case 'airTemperature':
        handler = new TemperatureSensorAccessory(this, accessory);
        break;
      case 'spaReady':
        handler = new SpaReadyAccessory(this, accessory);
        break;
      case 'theme':
        handler = this.themeTiles?.makeHandler(accessory);
        break;
      case 'poolAlert':
        handler = new PoolAlertAccessory(this, accessory);
        break;
      case 'pumpAlert':
        handler = new PumpAlertAccessory(this, accessory);
        break;
      case 'heaterAlert':
        handler = new HeaterAlertAccessory(this, accessory);
        break;
      case 'offlineAlert':
        handler = new OfflineAlertAccessory(this, accessory);
        break;
    }
    if (handler) {
      handler.init();
      this.handlers.set(accessory.UUID, handler);
    }
  }

  private startPolling(): void {
    if (this.shuttingDown) return;
    this.pollTimer = setInterval(() => {
      // One at a time, and less often while Hayward is struggling.
      if (this.refreshing || Date.now() < this.pollNotBefore) return;
      this.refreshTelemetry().catch((err) => {
        this.log.debug('OmniLogic: status check failed:', err.message);
      });
    }, this.pollSeconds * 1000);
  }

  /** Undefined means no alert. */
  private readAlertHours(key: 'pumpAlertHours' | 'heaterAlertHours'): number | undefined {
    const raw: unknown = this.config[key];
    if (raw === undefined || raw === null || raw === '') return undefined;
    const hours = Number(raw);
    if (typeof raw !== 'boolean' && hours >= 1 && hours <= 168) return hours;
    const name = key === 'pumpAlertHours' ? 'Pump Stopped' : 'Heater Left On';
    this.realLog.warn(`OmniLogic: no ${name} alert, because it needs 1 to 168 hours.`);
    return undefined;
  }

  private readPollSeconds(): number {
    const raw = this.config?.pollIntervalSeconds;
    if (raw === undefined || raw === null) return DEFAULT_POLL_SECONDS;
    const n = Number(raw);
    const seconds =
      Number.isFinite(n) && n > 0
        ? Math.min(MAX_POLL_SECONDS, Math.max(MIN_POLL_SECONDS, n))
        : DEFAULT_POLL_SECONDS;
    if (seconds !== raw) {
      this.realLog.warn(
        `OmniLogic: a check every ${raw} seconds isn't possible, so the plugin checks every ${seconds}.`,
      );
    }
    return seconds;
  }

  private uuidFor(ctx: AccessoryContext): string {
    return this.hbApi.hap.uuid.generate(
      `omnilogic:${ctx.mspSystemId}:${ctx.bowId}:${ctx.equipmentId}:${ctx.kind}`,
    );
  }
}

function asList<T>(value: T | T[] | null | undefined): T[] {
  return [value ?? []].flat() as T[];
}

/** A setting typed by hand in the wrong shape must not stop Homebridge. */
function tidy(config: OmniLogicPlatformConfig): OmniLogicPlatformConfig {
  const ids = (value: unknown) => asList(value).map(Number).filter((id) => id > 0);
  return {
    ...config,
    hideEquipmentIds: ids(config?.hideEquipmentIds),
    notFireEquipmentIds: ids(config?.notFireEquipmentIds),
    spilloverIds: ids(config?.spilloverIds),
    pumpSliderEquipmentIds: ids(config?.pumpSliderEquipmentIds),
    themes: asList<any>(config?.themes)
      .map((t) => ({ id: Number(t?.id), name: typeof t?.name === 'string' && t.name.trim() ? t.name.trim() : undefined }))
      // One tile for each ID.
      .filter((t, i, all) => Number.isInteger(t.id) && t.id > 0 && all.findIndex((o) => o.id === t.id) === i),
    lightShows: asList(config?.lightShows).filter((name) => typeof name === 'string'),
  };
}

function makeLogger(target: Logger, isQuiet: () => boolean): Logger {
  const levels = (['info', 'warn', 'error', 'debug'] as const).map((level) => [
    level,
    (message: string, ...rest: unknown[]) => {
      if (!isQuiet()) target[level](message, ...rest);
    },
  ]);
  return Object.fromEntries(levels) as Logger;
}
