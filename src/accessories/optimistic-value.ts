// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Khaled Zaky

/** How long to trust a successful SET over contradicting telemetry. */
export const HOLD_MS = 30_000;

/**
 * A value HomeKit can set and telemetry can report.
 *
 * The Hayward cloud keeps reporting the old state for a while after it
 * accepts a command, so applying telemetry blindly makes a tile flip back
 * right after it is tapped. While a SET is in flight, and for HOLD_MS after
 * it succeeds, contradicting telemetry is ignored; agreement ends the hold.
 */
export class OptimisticValue<T> {
  private reported: T;
  private pending: { value: T; until: number; ended?: (kept: boolean) => void } | null = null;
  /** Whether the controller has ever reported it; if not, it's a guess. */
  known = false;

  constructor(initial: T) {
    this.reported = initial;
  }

  get value(): T {
    return this.pending ? this.pending.value : this.reported;
  }

  /** Set by the owner, and not reported otherwise since. */
  get wasSet(): boolean {
    return this.pending !== null;
  }

  /** True just after the owner changed it. */
  get isHeld(): boolean {
    return this.pending !== null && Date.now() < this.pending.until;
  }

  /** Returns true if the controller didn't keep a change it had accepted. */
  report(value: T): boolean {
    this.reported = value;
    this.known = true;
    if (!this.pending || this.pending.until === Infinity) return false;
    const agrees = value === this.pending.value;
    if (!agrees && Date.now() < this.pending.until) return false;
    const { ended } = this.pending;
    this.pending = null;
    ended?.(agrees);
    return !agrees;
  }

  /**
   * Apply `value` now, run the SET, and fall back to telemetry if it fails.
   * `ended` hears once whether the controller kept an accepted change.
   */
  async set(value: T, send: () => Promise<void>, ended?: (kept: boolean) => void): Promise<void> {
    const attempt = { value, until: Infinity, ended };
    this.pending = attempt;
    try {
      await send();
      attempt.until = Date.now() + HOLD_MS;
    } catch (err) {
      // A newer SET may have replaced this one; leave that alone.
      if (this.pending === attempt) this.pending = null;
      throw err;
    }
  }
}
