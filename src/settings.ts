// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Khaled Zaky

export const PLATFORM_NAME = 'OmniLogicPool';
export const PLUGIN_NAME = '@homebridge-plugins/homebridge-omnilogic-pool';

export const OMNILOGIC_DATA_URL =
  'https://www.haywardomnilogic.com/HAAPI/HomeAutomation/API.ashx';
export const OMNILOGIC_AUTH_URL =
  'https://services-gamma.haywardcloud.net/auth-service/v2/login';
export const OMNILOGIC_REFRESH_URL =
  'https://services-gamma.haywardcloud.net/auth-service/v2/refresh';
export const OMNILOGIC_APP_ID = 'tzwqg83jvkyurxblidnepmachs';

/** Where a controller listens. An object, so that tests can move it. */
export const CONTROLLER = { port: 10444 };

/** Homebridge itself uses 8581. */
export const DEFAULT_PAGE_PORT = 8588;
export const DEFAULT_FEED_PORT = 8587;

export const DEFAULT_POLL_SECONDS = 30;
export const MIN_POLL_SECONDS = 15;
export const MAX_POLL_SECONDS = 600;
export const READ_TIMEOUT_MS = 20_000;
/** HomeKit gives up after 9 seconds, including any time spent waiting. */
export const COMMAND_TIMEOUT_MS = 8_000;

/** When to give up. Set `at` to 0 to stop anything not sent yet. */
export interface Deadline {
  at: number;
  /** Drops the request to Hayward that is under way. Only used with a home network. */
  abort?: () => void;
  /** When it was tapped: a higher number is newer. It can be sent much later. */
  order?: number;
}
let taps = 0;
export const nextTap = (): number => (taps += 1);
export const deadlineIn = (ms: number): Deadline => ({ at: Date.now() + ms, order: nextTap() });
