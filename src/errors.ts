// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Khaled Zaky

/** A failure that may say how long to wait before asking Hayward again. */
export class HaywardError extends Error {
  constructor(
    message: string,
    readonly retryInMs?: number,
    /**
     * Set when Hayward couldn't be reached or is broken, rather than saying no.
     * 'maybe' means that the request can have arrived.
     */
    readonly outage?: 'not sent' | 'maybe',
    /** Hayward itself asked for that wait; otherwise it is the plugin's own. */
    readonly wasAsked = false,
  ) {
    super(message);
  }
}

/** Hayward works, but the controller isn't connected to it. */
export class ControllerOfflineError extends HaywardError {
  constructor() {
    super(
      "Hayward says that your pool controller is offline, so it only has old values. Check the controller's power and network, and whether the OmniLogic app shows it as online.",
      undefined,
      'not sent',
    );
  }
}

/** The answer was a clear no, so nothing changed. */
export class RefusedError extends HaywardError {}

/** An answer came that makes no sense. With `outage`, it isn't even Hayward's kind. */
export class UnreadableError extends HaywardError {}

/** Hayward asked for a long break and the home network doesn't work either. Worth another look soon. */
export class BreakError extends HaywardError {
  constructor(message: string, retryInMs: number, /** When the break ends. */ readonly until: number) {
    super(message, retryInMs, 'not sent');
  }
}

/** The account can't be used right now. Logged even with logs off. */
export class SignInError extends HaywardError {}

/** Failures where no connection was made, so nothing can have arrived. */
const NEVER_CONNECTED = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED']);
/** These can also end a connection that was already in use. */
const MAYBE_CONNECTED = new Set(['ENETUNREACH', 'EHOSTUNREACH', 'ENETDOWN', 'EHOSTDOWN']);
/** With several addresses to try, Node keeps one error for each. */
const failedToConnect = (err: any): boolean =>
  [err, ...(err.errors ?? []), err.cause, ...(err.cause?.errors ?? [])].some((e) => e?.syscall === 'connect');
export const wasSent = (err: any): 'not sent' | 'maybe' =>
  NEVER_CONNECTED.has(String(err?.code)) ||
  (MAYBE_CONNECTED.has(String(err?.code)) && failedToConnect(err))
    ? 'not sent'
    : 'maybe';

const MAX_RETRY_AFTER_MS = 60 * 60_000;

/** How long a reply asks us to wait, or undefined. */
export function retryAfterMs(headers: any): number | undefined {
  const raw = headers?.['retry-after'];
  if (raw == null || raw === '') return undefined;
  const ms = Number.isFinite(Number(raw))
    ? Number(raw) * 1000
    : Date.parse(String(raw)) - Date.now();
  return ms > 0 ? Math.min(ms, MAX_RETRY_AFTER_MS) : undefined;
}

/**
 * Say in plain words why Hayward couldn't be reached. Never include the
 * original error: axios keeps the password and session token inside it.
 */
export function explainConnectionError(err: any): string {
  const httpStatus = err?.response?.status;
  if (httpStatus) return explainHttpStatus(httpStatus);
  const code = /^[A-Z][A-Z0-9_]+$/.test(String(err?.code)) ? err.code : 'unknown';
  switch (code) {
    case 'ECONNABORTED':
    case 'ETIMEDOUT':
      return `Hayward did not answer in time (${code}).`;
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
      return `Homebridge could not look up Hayward's address (${code}). Check its internet connection.`;
    default:
      return `Homebridge could not reach Hayward (${code}). Check its internet connection.`;
  }
}

export function explainHttpStatus(status: number): string {
  if (status === 429) return 'Hayward is getting too many requests (HTTP 429).';
  if (status >= 500) return `Hayward's service has a problem (HTTP ${status}).`;
  return `Hayward refused the request (HTTP ${status}).`;
}

/** About a theme. */
export const UNREADABLE = 'The plugin can\'t read everything this theme does, so it can\'t rule out a fire feature.';
