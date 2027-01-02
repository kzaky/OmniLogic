// SPDX-License-Identifier: Apache-2.0
// Copyright 2027 Khaled Zaky

import { RefusedError } from './errors';

/**
 * What the owner lets the plugin send. "off-only" is a pool that is closed for
 * the season: nothing may start, and anything may still be stopped.
 */
export type Changes = 'all' | 'off-only' | 'none';

/**
 * How the last command ended. pending: on its way. accepted: taken, and the
 * controller has not shown it yet. confirmed: the controller shows it.
 * failed: refused, or there was no clear yes. not-kept: taken, but the
 * controller went on showing something else.
 */
export interface LastChange {
  /** The equipment it was for. */
  id: number;
  result: 'pending' | 'accepted' | 'confirmed' | 'failed' | 'not-kept';
  /** When it got this result. */
  at: number;
}

/** The owner's settings say no, so nothing was sent. */
export class NotAllowedError extends RefusedError {}

export const VIEW_ONLY = 'The plugin is set to view only, so nothing was sent. Turn on Allow Changes in the plugin settings to control the pool.';
export const CLOSED = 'The pool is marked as closed in the plugin settings, so the plugin only turns things off.';

/** Only a clear "false" makes it view-only, and only a clear "true" closes the pool. */
export function changesOf(config: { allowChanges?: unknown; poolClosed?: unknown }): Changes {
  if (config.allowChanges === false) return 'none';
  return config.poolClosed === true ? 'off-only' : 'all';
}

/** Throws before anything is sent. `isOff` is a command that can only stop something. */
export function checkAllowed(changes: Changes, isOff: boolean): void {
  if (changes === 'none') throw new NotAllowedError(VIEW_ONLY);
  if (changes === 'off-only' && !isOff) throw new NotAllowedError(CLOSED);
}
