import type { InternalAxiosRequestConfig } from 'axios';

/**
 * A strict stand-in for Hayward's cloud: it refuses anything the published
 * clients wouldn't send. Agreeing with them is not proof of what a real
 * controller does.
 */
export const MSP = `<Response><MSPConfig><Backyard><System-Id>0</System-Id><Name>Home</Name>
  <Body-of-water><System-Id>1</System-Id><Name>Pool</Name>
    <Filter><System-Id>2</System-Id><Name>Filter Pump</Name></Filter>
    <Heater><System-Id>3</System-Id></Heater>
    <ColorLogic-Light><System-Id>4</System-Id><Name>Pool Light</Name></ColorLogic-Light>
    <Relay><System-Id>5</System-Id><Name>Waterfall</Name></Relay>
    <Chlorinator><System-Id>6</System-Id><Name>Chlorinator</Name></Chlorinator>
  </Body-of-water></Backyard></MSPConfig></Response>`;

export const status = (n: number, message = '') =>
  `<Response><Parameters><Parameter name="Status">${n}</Parameter>${
    message && `<Parameter name="StatusMessage">${message}</Parameter>`
  }</Parameters></Response>`;

type Rule = [type: string, ok: (v: string) => boolean];
const int = (min: number, max: number): Rule => [
  'int',
  (v) => /^-?\d+$/.test(v) && +v >= min && +v <= max,
];
const byte = (min: number, max: number): Rule => ['byte', int(min, max)[1]];
const bool: Rule = ['bool', (v) => v === 'True' || v === 'False'];
const version: Rule = ['String', (v) => v === '0'];
const id = int(1, 99);
const site: Rule = ['int', (v) => v === '9'];
const schedule = {
  IsCountDownTimer: bool,
  StartTimeHours: int(0, 23),
  StartTimeMinutes: int(0, 59),
  EndTimeHours: int(0, 23),
  EndTimeMinutes: int(0, 59),
  DaysActive: int(0, 127),
  Recurring: bool,
};
const look = { Show: byte(0, 26), Speed: byte(0, 8), Brightness: byte(0, 4) };

/** Names, types and ranges from omnilogic@0.6.1 on PyPI. */
const COMMANDS: Record<string, Record<string, Rule>> = {
  GetSiteList: { UserID: ['String', (v) => v === '424242'] },
  GetMspConfigFile: { MspSystemID: site, Version: version },
  GetTelemetryData: { MspSystemID: site },
  GetAlarmList: { MspSystemID: site, Version: version },
  SetHeaterEnable: { MspSystemID: site, PoolID: id, HeaterID: id, Version: version, Enabled: bool },
  SetUIHeaterCmd: { MspSystemID: site, PoolID: id, HeaterID: id, Version: version, Temp: int(50, 104) },
  SetUIEquipmentCmd: { MspSystemID: site, PoolID: id, EquipmentID: id, IsOn: int(0, 100), ...schedule },
  SetUISpilloverCmd: { MspSystemID: site, Version: version, PoolID: id, Speed: int(0, 100), ...schedule },
  SetStandAloneLightShow: { MspSystemID: site, PoolID: id, LightID: id, ...look, Reserved: byte(0, 0), ...schedule },
  SetStandAloneLightShowV2: { MspSystemID: site, Version: version, PoolID: id, LightID: id, ...look, ...schedule },
};
/** Where the plugin knowingly differs from that client. */
export const EXCEPTIONS = {
  // It uses SetCHLORParams. Whether this works is unconfirmed (issue #53).
  chlorinatorUsesEquipmentCommand: true,
};
const ON_OFF_ONLY = new Set(['4', '5']);

export interface Reply {
  status: number;
  data: string;
}

export class FakeCloud {
  state = {
    waterTemp: 85,
    filterSpeed: 0,
    lastSpeed: 100,
    setpoint: 88,
    heater: 'no',
    lightState: 0,
    currentShow: 3,
    brightness: 4,
    relay: 0,
    chlorinator: 0,
  };
  msp = MSP;
  setStatus = 0;
  setReply: string | null = null;
  relayNode = '';
  /** More equipment in the status. */
  extraStatus = '';
  chlorinatorNode?: string;
  alarms = 0;
  alarmsDown = false;
  alarmsRefused = false;
  backyardState = '1';
  /** 1 for a controller that is connected, 4 for one that isn't. */
  backyardStatus = '1';
  airTemp = '77';
  filterState: number | null = null;
  /** More about the filter pump, such as its valve. */
  filterMore = '';
  telemetryDown = false;
  /** Replies to give, once each, before answering normally. */
  faults: Reply[] = [];
  loginStatus = 200;
  loginError: string | null = null;
  token = 't';
  /** Which token requests must carry; others get a 401. Off when null. */
  validToken: string | null = null;
  refreshStatus = 400;
  retryAfter: string | null = null;
  passwordLogins = 0;
  refreshes = 0;
  sites = [9];
  /** How long each kind of request takes, in fake milliseconds. */
  delay: (name: string) => number = () => 0;
  inFlight = 0;
  mostInFlight = 0;
  sent: { name: string; params: Record<string, string> }[] = [];
  reads: string[] = [];
  /** Broken rules. The tests fail if there are any. */
  violations: string[] = [];

  /** Laid out like the reply for a real controller: its ID is the site's. */
  telemetry(): string {
    const s = this.state;
    return `<STATUS version="1.0"><Backyard systemId="${this.sites[0]}" statusVersion="12" airTemp="${this.airTemp}" status="${this.backyardStatus}" state="${this.backyardState}"/>
      <BodyOfWater systemId="1" waterTemp="${s.waterTemp}" flow="1"/>
      <Filter systemId="2" filterState="${this.filterState ?? (s.filterSpeed ? 1 : 0)}" filterSpeed="${s.filterSpeed}" lastSpeed="${s.lastSpeed}" ${this.filterMore}/>
      <VirtualHeater systemId="3" Current-Set-Point="${s.setpoint}" enable="${s.heater}"/>
      <ColorLogic-Light systemId="4" lightState="${s.lightState}" currentShow="${s.currentShow}" speed="4" brightness="${s.brightness}" specialEffect="0"/>
      ${this.relayNode || `<Relay systemId="5" relayState="${s.relay}"/>`}
      ${this.chlorinatorNode ?? `<Chlorinator systemId="6" operatingMode="1" enable="${s.chlorinator}"/>`}<CSAD systemId="0" ph="" orp="" status="0" mode="0"/>${this.extraStatus}</STATUS>`;
  }

  async answerSignIn(config: InternalAxiosRequestConfig): Promise<any> {
    const fail = (status: number) => {
      throw Object.assign(new Error('pw'), {
        response: { status, headers: this.retryAfter ? { 'retry-after': this.retryAfter } : {} },
        config,
      });
    };
    const body = JSON.parse(config.data);
    if (body.password === undefined) {
      this.refreshes += 1;
      if (this.refreshStatus !== 200) fail(this.refreshStatus);
    } else {
      this.passwordLogins += 1;
      if (this.loginError) throw Object.assign(new Error('pw'), { code: this.loginError, config });
      if (this.loginStatus !== 200) fail(this.loginStatus);
    }
    if (this.validToken) this.token = this.validToken;
    return {
      data: { token: this.token, refreshToken: 'r', userID: 424242 },
      status: 200, statusText: '', headers: {}, config,
    };
  }

  async answer(config: InternalAxiosRequestConfig): Promise<any> {
    const name = /<Name>(\w+)<\/Name>/.exec(config.data)![1];
    this.inFlight += 1;
    this.mostInFlight = Math.max(this.mostInFlight, this.inFlight);
    try {
      const wait = this.delay(name);
      if (this.validToken && config.headers.Token !== this.validToken) {
        return { status: 401, data: '', statusText: '', headers: {}, config };
      }
      const reply = this.handle(config.data, config.headers);
      if (wait) {
        await new Promise<void>((resolve, reject) => {
          setTimeout(resolve, wait);
          config.signal?.addEventListener?.('abort', () => reject(new Error('aborted')));
        });
      }
      const headers = this.retryAfter ? { 'retry-after': this.retryAfter } : {};
      return { ...reply, statusText: '', headers, config };
    } finally {
      this.inFlight -= 1;
    }
  }

  handle(xml: string, headers: Record<string, unknown>): Reply {
    const name = /<Name>(\w+)<\/Name>/.exec(xml)![1];
    const params: Record<string, string> = {};
    const types: Record<string, string> = {};
    for (const m of xml.matchAll(/name="(\w+)" dataType="(\w+)">([^<]*)</g)) {
      types[m[1]] = m[2];
      params[m[1]] = m[3];
    }
    this.check(name, params, types, headers);
    const fault = this.faults.shift();
    if (fault) return fault;
    const ok = (data: string): Reply => ({ status: 200, data });
    if (name.startsWith('Get')) this.reads.push(name);
    switch (name) {
      case 'GetSiteList':
        return ok(
          `<Response>${this.sites.map((n) => `<Item><P name="MspSystemID">${n}</P><P name="BackyardName">Home</P></Item>`).join('')}</Response>`,
        );
      case 'GetMspConfigFile':
        return ok(this.msp);
      case 'GetTelemetryData':
        return ok(this.telemetryDown ? status(6) : this.telemetry());
    }
    if (name === 'GetAlarmList') {
      if (this.alarmsRefused) return { status: 403, data: '' };
      if (this.alarmsDown) return ok(status(6));
      const item = '<Item><P name="BowID">1</P><P name="EquipmentID">2</P></Item>';
      return ok(`<Response><Parameters><Parameter name="Status">0</Parameter><Parameter name="List">${item.repeat(this.alarms)}</Parameter></Parameters></Response>`);
    }
    this.sent.push({ name, params });
    return ok(this.setReply ?? status(this.setStatus));
  }

  private check(
    name: string,
    params: Record<string, string>,
    types: Record<string, string>,
    headers: Record<string, unknown>,
  ): void {
    const bad = (why: string) => this.violations.push(`${name}: ${why}`);
    const rules = COMMANDS[name];
    if (!rules) {
      bad('unknown command');
      return;
    }
    if (headers.Token !== this.token) bad(`Token header is ${headers.Token}`);
    const siteId = name === 'GetSiteList' ? undefined : '9';
    if (headers.SiteID !== siteId) bad(`SiteID header is ${headers.SiteID}`);
    for (const p of new Set([...Object.keys(rules), ...Object.keys(params)])) {
      if (!rules[p]) bad(`unexpected parameter ${p}`);
      else if (!(p in params)) bad(`missing parameter ${p}`);
      else if (types[p] !== rules[p][0]) bad(`${p} has type ${types[p]}`);
      else if (!rules[p][1](params[p])) bad(`${p} is ${params[p]}`);
    }
    if (name === 'SetUIEquipmentCmd' && ON_OFF_ONLY.has(params.EquipmentID) && +params.IsOn > 1) {
      bad(`IsOn is ${params.IsOn} for something that only takes 0 or 1`);
    }
  }
}
