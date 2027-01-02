// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Khaled Zaky

/** Checked this often, whether or not the pool status can be read. */
export const OFF_TIMER_CHECK_MS = 15_000;
/** Waits between tries, counted in checks so a clock change can't stretch them. */
const AFTER_FAILURE = [2, 4, 8, 20];
const AFTER_ACCEPTED = [4, 8, 20];
/** Then something else, such as freeze protection, wants it on. */
const MAX_TRIES = 6;
/** Off this long without Apple Home asking means someone turned it off. */
const OFF_ELSEWHERE_MS = 10 * 60_000;
/** One status says nothing about a long time before it. */
const MAX_COVERED_MS = 2 * 60_000;

export interface TimerHost {
  name(): string;
  log(): { info(text: string): void; warn(text: string): void };
  /** How long the owner lets it run, or undefined without a timer. */
  minutes(): number | undefined;
  /** When to turn it off. Saved, so a restart doesn't leave it running. */
  offAt(): number | undefined;
  setOffAt(at: number | undefined): void;
  turnOff(): Promise<void>;
  /** After a failure: whether trying again forever is pointless. */
  isHopeless(): boolean;
}

/**
 * Turns equipment off a set time after Apple Home turned it on. Once set, it
 * stays until the controller confirms the equipment is off: a lost answer, a
 * late status or an odd reply must never leave a heater running.
 */
export class OffTimer {
  /** Counts the times it was turned on, to know which one an "off" came after. */
  starts = 0;
  private askedOff = false;
  private offReadings = 0;
  private offForMs = 0;
  private offSeenAt: number | null = null;
  private accepted = 0;
  private failures = 0;
  private hopeless = 0;
  private skip = 0;
  private busy = false;

  constructor(private readonly host: TimerHost) {}

  /** While true, the failure was already logged. */
  get isRetrying(): boolean {
    return this.busy && this.failures > 0;
  }

  /**
   * Call before sending "on": it can work even if no answer comes back. A
   * refusal doesn't undo this, because another "on" sent at the same time may
   * have worked. If nothing did, the reported "off" ends the timer.
   */
  start(): void {
    this.starts += 1;
    const minutes = this.host.minutes();
    if (minutes === undefined) return;
    this.reset();
    this.host.setOffAt(Date.now() + minutes * 60_000);
  }

  /**
   * An "off" was accepted, which doesn't mean yet that it happened. Pass
   * `starts` from when it was sent: it says nothing about a later "on".
   */
  offAccepted(starts: number): void {
    if (this.askedOff || starts !== this.starts) return;
    this.askedOff = true;
    this.offReadings = 0;
  }

  /** Only for what the controller clearly says about this equipment. */
  report(isOn: boolean): void {
    if (this.host.offAt() === undefined) return;
    if (isOn) {
      this.offReadings = 0;
      this.offForMs = 0;
      this.offSeenAt = null;
      return;
    }
    this.offReadings += 1;
    const now = Date.now();
    const gap = Math.max(0, now - (this.offSeenAt ?? now));
    this.offForMs += Math.min(gap, MAX_COVERED_MS);
    this.offSeenAt = now;
    const isOff = this.askedOff ? this.offReadings >= 2 : this.offForMs >= OFF_ELSEWHERE_MS;
    if (isOff) this.finish();
  }

  /** Turn it off at the next check. */
  hurry(): void {
    if (this.host.offAt() !== undefined) this.host.setOffAt(Date.now());
  }

  check(): void {
    const offAt = this.host.offAt();
    if (offAt === undefined || this.busy) return;
    const minutes = this.host.minutes();
    if (minutes === undefined) {
      this.finish();
      return;
    }
    // The clock went back, or the owner chose a shorter time.
    const latest = Date.now() + minutes * 60_000;
    if (offAt > latest) this.host.setOffAt(latest);
    if (Date.now() < offAt) return;
    if (this.skip > 0) {
      this.skip -= 1;
      return;
    }
    if (this.accepted >= MAX_TRIES) {
      this.giveUp();
      return;
    }
    void this.send();
  }

  private async send(): Promise<void> {
    if (!this.accepted && !this.failures) {
      this.host.log().info(`${this.host.name()}: time is up, so the plugin is turning it off.`);
    }
    const offAt = this.host.offAt();
    this.busy = true;
    try {
      await this.host.turnOff();
      // Turned on again meanwhile, which started a new timer.
      if (this.host.offAt() !== offAt) return;
      this.accepted += 1;
      this.failures = 0;
      this.skip = pick(AFTER_ACCEPTED, this.accepted);
    } catch {
      if (this.host.offAt() !== offAt) return;
      this.failures += 1;
      if (this.host.isHopeless() && ++this.hopeless >= MAX_TRIES) {
        this.giveUp();
        return;
      }
      this.skip = pick(AFTER_FAILURE, this.failures);
      if (this.failures === 1) {
        this.host.log().warn(
          `${this.host.name()}: could not turn it off when its time was up. The plugin keeps trying.`,
        );
      }
    } finally {
      this.busy = false;
    }
  }

  private giveUp(): void {
    this.host.log().warn(
      `${this.host.name()}: its time was up, but the controller has not confirmed that it is off after ${MAX_TRIES} tries. Check it in the OmniLogic app or at the equipment.`,
    );
    this.finish();
  }

  private finish(): void {
    this.reset();
    this.host.setOffAt(undefined);
  }

  private reset(): void {
    this.askedOff = false;
    this.offReadings = 0;
    this.offForMs = 0;
    this.offSeenAt = null;
    this.accepted = 0;
    this.failures = 0;
    this.hopeless = 0;
    this.skip = 0;
  }
}

function pick(waits: number[], tries: number): number {
  return waits[Math.min(tries, waits.length) - 1];
}
