// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Khaled Zaky

import axios, { AxiosInstance } from 'axios';
import { Logger } from 'homebridge';
import {
  COMMAND_TIMEOUT_MS,
  OMNILOGIC_DATA_URL,
  READ_TIMEOUT_MS,
  Deadline,
  deadlineIn,
} from './settings';
import { TokenStore } from './token-store';
import {
  BackyardTopology,
  RequestParameter,
  buildRequestXml,
  buildTopology,
  statusById,
  deepFind,
  extractEmbeddedPayload,
  extractParameters,
  firstNumber,
  namedChildren,
  parseXml,
} from './xml-utils';
import { checkAllowed, type Changes } from './changes';
import {
  ControllerOfflineError,
  HaywardError,
  SignInError,
  UnreadableError,
  explainConnectionError,
  RefusedError,
  explainHttpStatus,
  retryAfterMs,
  wasSent,
} from './errors';
import { RequestCheck, Session, refuseRequest } from './session';
import { describeXml, haywardMessage, maskSecrets } from './log-privacy';

export {
  BackyardTopology,
  BodyOfWater,
  EquipmentRef,
} from './xml-utils';

export interface TelemetrySnapshot {
  /** Read from the controller itself, so it can't be an old copy. */
  fromHome?: boolean;
  timestamp: number;
  byId: Map<number, any>;
  raw: any;
}

/** How Hayward marks a controller that isn't connected to it. Others say 1. */
const OFFLINE = '4';
/** A controller that is offline can't change anything, so this proves it isn't. */
const CHANGES_THAT_PROVE_IT = 3;

/** Hayward can refuse a session inside a normal reply; act on that rarely. */
const REFUSED_IN_REPLY = /don't have permission|message format is wrong/i;
const REFUSED_IN_REPLY_GAP_MS = 10 * 60_000;

const NO_SCHEDULE: RequestParameter[] = [
  { name: 'IsCountDownTimer', dataType: 'bool', value: false },
  { name: 'StartTimeHours', dataType: 'int', value: 0 },
  { name: 'StartTimeMinutes', dataType: 'int', value: 0 },
  { name: 'EndTimeHours', dataType: 'int', value: 0 },
  { name: 'EndTimeMinutes', dataType: 'int', value: 0 },
  { name: 'DaysActive', dataType: 'int', value: 0 },
  { name: 'Recurring', dataType: 'bool', value: false },
];

/**
 * Client for the Hayward OmniLogic Home Automation Service.
 *
 * Auth lives at services-gamma.haywardcloud.net (REST/JSON), data lives at
 * www.haywardomnilogic.com/HAAPI/.../API.ashx (XML POST). The `Token` and
 * `SiteID` are sent as HTTP headers; the request body is a plain
 * `<Request>...</Request>` XML doc with no SOAP envelope. See
 * djtimca/omnilogic-api for the reference implementation.
 */
export class OmniLogicApi {
  private readonly data: AxiosInstance;
  private readonly session: Session;
  private lastRefusedInReply = -Infinity;
  /** What Hayward said last while it called the controller offline. */
  private offline: { said: string; changes: number } | null = null;
  private offlineMeansNothing = false;
  /** Off unless the owner turns it on: the mark is known from one controller only. */
  watchOffline = false;
  /** What the owner lets the plugin send. Checked before every command. */
  changes: Changes = 'all';
  private siteId: number | null = null;
  /** The last few outcomes, for the support report. */
  readonly recent: string[] = [];

  constructor(
    username: string,
    password: string,
    private readonly log: Logger,
    private readonly debug = false,
    tokenStore: TokenStore | null = null,
    check?: RequestCheck,
  ) {
    this.data = axios.create({
      baseURL: OMNILOGIC_DATA_URL,
      responseType: 'text',
      transformResponse: [(d) => d],
      validateStatus: () => true,
    });
    if (check) this.data.interceptors.request.use(check);
    this.session = new Session(username, password, log, tokenStore, check);
  }

  /** Let running requests finish, but send nothing new. */
  stop(): void {
    this.data.interceptors.request.use(refuseRequest);
    this.session.stop();
  }

  /** Every site on the account, in Hayward's order. */
  async getSites(): Promise<number[]> {
    // Sign in first: the request needs the user ID that comes with it.
    await this.session.getToken();
    const xml = await this.call('GetSiteList', () => [
      { name: 'UserID', dataType: 'String', value: this.session.userId },
    ]);
    const items = [deepFind(parseXml(xml), 'Item') ?? []].flat();
    if (!items.length) {
      requireAccepted(xml, 'list your pools');
      this.log.warn(
        'OmniLogic: Hayward sent no site. Its answer was:\n' +
          this.describe(xml).slice(0, 1000),
      );
      throw new SignInError(
        'This Hayward account has no pool controller. Check that the same login shows your pool in the OmniLogic app.',
        undefined,
        outageIn(xml),
      );
    }
    const ids = items
      .map(namedChildren)
      .map((f) => firstNumber(f, 'MspSystemID') ?? firstNumber(f, 'MspSystemId'))
      .filter((id): id is number => id !== null);
    if (!ids.length) {
      this.log.warn(
        'OmniLogic: the site has no controller ID. Hayward answered:\n' +
          this.describe(xml).slice(0, 1000),
      );
      throw new UnreadableError('Hayward sent no controller ID.');
    }
    return ids;
  }

  async getMspConfig(mspSystemId: number): Promise<BackyardTopology> {
    const xml = await this.call('GetMspConfigFile', () => [
      { name: 'MspSystemID', dataType: 'int', value: mspSystemId },
      { name: 'Version', dataType: 'String', value: '0' },
    ]);
    const inner = extractEmbeddedPayload(xml, ['MSPConfig', 'Backyard']);
    if (!inner) {
      requireAccepted(xml, 'describe your pool');
      throw new UnreadableError(
        'Hayward sent a description of your pool that could not be read.', undefined, outageIn(xml),
      );
    }
    const topology = buildTopology(mspSystemId, inner);
    if (topology.bows.length === 0) {
      // Accepting this would unregister every accessory, and with them the
      // user's rooms, scenes and automations. Fail so discovery retries.
      throw new UnreadableError('Hayward sent a description of your pool without any pool or spa in it.');
    }
    return topology;
  }

  async getTelemetry(mspSystemId: number): Promise<TelemetrySnapshot> {
    const xml = await this.call('GetTelemetryData', () => [
      { name: 'MspSystemID', dataType: 'int', value: mspSystemId },
    ]);
    const inner =
      extractEmbeddedPayload(xml, ['STATUS', 'Status', 'Backyard']) ??
      parseXml(xml);
    const byId = statusById(inner);
    if (byId.size === 0) {
      throw new UnreadableError('Hayward sent a status without any equipment in it.', undefined, outageIn(xml));
    }
    this.checkOnline(byId);
    return { timestamp: Date.now(), byId, raw: inner };
  }

  /**
   * Hayward goes on sending the last status of a controller that is offline,
   * with a new time. That must not pass for how the pool is now.
   */
  private checkOnline(byId: Map<number, any>): void {
    if (!this.watchOffline || this.offlineMeansNothing) return;
    const yard = byId.get(0);
    if (String(yard?.['@_status']) !== OFFLINE) {
      this.offline = null;
      return;
    }
    // The time moves on by itself.
    const said = JSON.stringify([...byId.values()].map((node) => ({ ...node, '@_datetime': undefined })));
    this.offline ??= { said, changes: 0 };
    if (said !== this.offline.said) this.offline = { said, changes: this.offline.changes + 1 };
    if (this.offline.changes >= CHANGES_THAT_PROVE_IT) {
      this.offlineMeansNothing = true;
      this.log.info('OmniLogic: Hayward marks your controller as offline, but its values keep changing, so the plugin uses them.');
      return;
    }
    throw new ControllerOfflineError();
  }

  /** How many alarms Hayward lists for this pool. */
  async getAlarmCount(mspSystemId: number): Promise<number> {
    const xml = await this.call('GetAlarmList', () => [
      { name: 'MspSystemID', dataType: 'int', value: mspSystemId },
      { name: 'Version', dataType: 'String', value: '0' },
    ], undefined, false, false);
    const parameters = extractParameters(xml);
    const list = parameters.find((p) => p?.['@_name'] === 'List');
    if (list === undefined) {
      // Anything else must not be read as "no alarms".
      throw new Error('Hayward sent no alarm list.');
    }
    return Object.entries(typeof list === 'object' ? list : {})
      .filter(([key]) => !key.startsWith('@_') && key !== '#text')
      .flatMap(([, items]) => items)
      .filter((item: any) => item && typeof item === 'object').length;
  }

  async setHeaterEnable(
    mspSystemId: number,
    bowId: number,
    heaterId: number,
    enabled: boolean,
    deadline = deadlineIn(COMMAND_TIMEOUT_MS),
  ): Promise<void> {
    await this.callMutation('SetHeaterEnable', [
      { name: 'MspSystemID', dataType: 'int', value: mspSystemId },
      { name: 'PoolID', dataType: 'int', value: bowId },
      { name: 'HeaterID', dataType: 'int', value: heaterId },
      { name: 'Version', dataType: 'String', value: '0' },
      { name: 'Enabled', dataType: 'bool', value: enabled },
    ], deadline, !enabled);
  }

  async setHeaterSetpoint(
    mspSystemId: number,
    bowId: number,
    heaterId: number,
    temperature: number,
    deadline = deadlineIn(COMMAND_TIMEOUT_MS),
  ): Promise<void> {
    await this.callMutation('SetUIHeaterCmd', [
      { name: 'MspSystemID', dataType: 'int', value: mspSystemId },
      { name: 'PoolID', dataType: 'int', value: bowId },
      { name: 'HeaterID', dataType: 'int', value: heaterId },
      { name: 'Version', dataType: 'String', value: '0' },
      { name: 'Temp', dataType: 'int', value: Math.round(temperature) },
    ], deadline, false);
  }

  async setEquipmentState(
    mspSystemId: number,
    bowId: number,
    equipmentId: number,
    value: number,
    deadline = deadlineIn(COMMAND_TIMEOUT_MS),
  ): Promise<void> {
    await this.callMutation('SetUIEquipmentCmd', [
      { name: 'MspSystemID', dataType: 'int', value: mspSystemId },
      { name: 'PoolID', dataType: 'int', value: bowId },
      { name: 'EquipmentID', dataType: 'int', value: equipmentId },
      { name: 'IsOn', dataType: 'int', value },
      ...NO_SCHEDULE,
    ], deadline, value === 0);
  }

  /** Let water spill from the spa into the pool at this pump speed; 0 stops it. */
  async setSpillover(
    mspSystemId: number,
    bowId: number,
    speed: number,
    deadline = deadlineIn(COMMAND_TIMEOUT_MS),
  ): Promise<void> {
    await this.callMutation('SetUISpilloverCmd', [
      { name: 'MspSystemID', dataType: 'int', value: mspSystemId },
      { name: 'Version', dataType: 'String', value: '0' },
      { name: 'PoolID', dataType: 'int', value: bowId },
      { name: 'Speed', dataType: 'int', value: speed },
      ...NO_SCHEDULE,
    ], deadline, speed === 0);
  }

  /**
   * Pick a show. This also turns the light on. The two commands differ in
   * more than their name: only V2 takes Version, only V1 takes Reserved.
   */
  async setLightShow(
    mspSystemId: number,
    bowId: number,
    lightId: number,
    look: { show: number; speed: number; brightness: number; v2: boolean },
    deadline = deadlineIn(COMMAND_TIMEOUT_MS),
  ): Promise<void> {
    const version: RequestParameter[] = [
      { name: 'Version', dataType: 'String', value: '0' },
    ];
    const reserved: RequestParameter[] = [
      { name: 'Reserved', dataType: 'byte', value: 0 },
    ];
    await this.callMutation(
      look.v2 ? 'SetStandAloneLightShowV2' : 'SetStandAloneLightShow',
      [
        { name: 'MspSystemID', dataType: 'int', value: mspSystemId },
        ...(look.v2 ? version : []),
        { name: 'PoolID', dataType: 'int', value: bowId },
        { name: 'LightID', dataType: 'int', value: lightId },
        { name: 'Show', dataType: 'byte', value: look.show },
        { name: 'Speed', dataType: 'byte', value: look.speed },
        { name: 'Brightness', dataType: 'byte', value: look.brightness },
        ...(look.v2 ? [] : reserved),
        ...NO_SCHEDULE,
      ],
      deadline,
      false,
    );
  }

  // ----- internals ---------------------------------------------------------

  private async callMutation(
    name: string,
    params: RequestParameter[],
    deadline: Deadline,
    isOff: boolean,
  ): Promise<void> {
    checkAllowed(this.changes, isOff);
    const xml = await this.call(name, () => params, deadline, true);
    const parameters = extractParameters(xml);
    const status = firstNumber(parameters, 'Status');
    if (status === null) {
      // An error page or empty body is not a yes. Claiming success here could
      // show a heater as off while it is still running.
      throw new UnreadableError(
        'Hayward did not confirm the command, so it may not have happened.',
        undefined,
        outageIn(xml),
      );
    }
    if (status !== 0) {
      const reason = haywardMessage(parameters, this.secrets());
      throw new RefusedError(
        `The controller refused the command (status ${status}${reason && `: ${reason}`}).`,
      );
    }
  }

  /**
   * Send a request, signing in again if the session was refused. Nothing is
   * sent twice for any other reason: a command that timed out may have worked.
   */
  private async call(
    name: string,
    params: () => RequestParameter[],
    deadline = deadlineIn(READ_TIMEOUT_MS),
    isCommand = false,
    // Without this, a refusal only means that this account may not ask.
    canRenew = true,
  ): Promise<string> {
    const token = await before(deadline, () => this.session.getToken(isCommand), 'not sent');
    let { status, body, headers } = await this.post(name, params(), token, deadline);
    if (!canRenew && (status === 401 || status === 403 || REFUSED_IN_REPLY.test(unescapeQuotes(body)))) {
      throw new RefusedError(`Hayward refused ${name}.`);
    }
    if (status === 401 || status === 403 || this.refusedInReply(status, body)) {
      this.log.debug(`OmniLogic: ${name} was refused, renewing the session.`);
      const fresh = await before(deadline, () => this.session.replaceToken(token, isCommand), 'not sent');
      ({ status, body, headers } = await this.post(name, params(), fresh, deadline));
    }
    if (status < 200 || status >= 300) {
      this.log.debug(
        `OmniLogic: ${name} got HTTP ${status}: ${this.describe(body).slice(0, 300)}`,
      );
      throw new HaywardError(
        explainHttpStatus(status),
        retryAfterMs(headers),
        status >= 500 ? 'maybe' : undefined,
        retryAfterMs(headers) !== undefined,
      );
    }
    if (!REFUSED_IN_REPLY.test(body)) this.session.confirm();
    return body;
  }

  private refusedInReply(status: number, body: string): boolean {
    if (status !== 200 || !REFUSED_IN_REPLY.test(unescapeQuotes(body))) {
      return false;
    }
    if (Date.now() - this.lastRefusedInReply < REFUSED_IN_REPLY_GAP_MS) return false;
    this.lastRefusedInReply = Date.now();
    return true;
  }

  private async post(
    name: string,
    params: RequestParameter[],
    token: string,
    deadline: Deadline,
  ): Promise<{ status: number; body: string; headers: any }> {
    const body = buildRequestXml(name, params);
    const headers: Record<string, string> = {
      'Content-Type': 'text/xml',
      'cache-control': 'no-cache',
      Token: token,
    };
    const site = params.find((p) => p.name === 'MspSystemID')?.value;
    if (site !== undefined) {
      headers['SiteID'] = String(site);
      this.siteId = Number(site);
    }
    if (this.debug) {
      this.log.info(`OmniLogic ${name} request:\n${this.describe(body)}`);
    }
    // axios's own timeout restarts with every byte, so a trickling reply
    // could outlast it. This one is the total.
    const abort = new AbortController();
    deadline.abort = () => abort.abort();
    try {
      const resp = await before(deadline, () =>
        this.data.post('', body, { headers, signal: abort.signal }),
      );
      const text = typeof resp.data === 'string' ? resp.data : String(resp.data);
      if (this.debug) {
        this.log.info(
          `OmniLogic ${name} response (HTTP ${resp.status}):\n${this.describe(text)}`,
        );
      }
      const code = firstNumber(extractSafely(text), 'Status');
      this.remember(name, `HTTP ${resp.status}${code ? `, status ${code}` : ''}`);
      return { status: resp.status, body: text, headers: resp.headers };
    } catch (err: any) {
      abort.abort();
      this.remember(name, /^[A-Z_]{3,20}$/.test(String(err?.code)) ? err.code : 'no answer');
      if (err instanceof HaywardError) throw err;
      // No `cause`: the axios error carries the session token in its headers.
       
      throw new HaywardError(explainConnectionError(err), undefined, wasSent(err));
    }
  }

  private remember(name: string, outcome: string): void {
    this.recent.push(`${name} ${outcome}`);
    if (this.recent.length > 15) this.recent.shift();
  }

  private secrets(): unknown[] {
    return [...this.session.secrets(), this.siteId];
  }

  private describe(xml: string): string {
    return maskSecrets(describeXml(xml), this.secrets());
  }
}

/** A page about maintenance also comes with a 200, and means that it is down. */
const outageIn = (reply: string): 'maybe' | undefined =>
  /(<|&lt;)(\w+:)?(Response|STATUS|Backyard|MSPConfig)\b/i.test(reply) ? undefined : 'maybe';

function unescapeQuotes(text: string): string {
  return text.replace(/&(apos|#39);/g, "'");
}

function extractSafely(xml: string): any[] {
  try {
    return extractParameters(xml);
  } catch {
    return [];
  }
}

/** A refusal inside a normal reply says nothing about the account or pool. */
function requireAccepted(xml: string, what: string): void {
  const status = firstNumber(extractParameters(xml), 'Status');
  if (status) throw new HaywardError(`Hayward refused to ${what} (status ${status}).`);
}

/** Start `run` if there is time left, and stop waiting for it when there isn't. */
async function before<T>(
  deadline: Deadline,
  run: () => Promise<T>,
  outage: 'not sent' | 'maybe' = 'maybe',
): Promise<T> {
  const late = (sent = outage) =>
    new HaywardError('Hayward did not answer in time.', undefined, sent);
  const left = deadline.at - Date.now();
  if (left <= 0) throw late('not sent');
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      run(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(late()), left);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
