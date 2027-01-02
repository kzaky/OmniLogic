// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Khaled Zaky

import { createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';

const PAIRED_MS = 90 * 24 * 60 * 60_000;
/** For one phone or computer. */
const FREE_GUESSES = 5;
const FIRST_WAIT_MS = 30_000;
const MAX_WAIT_MS = 15 * 60_000;
/**
 * For all together, so that many addresses are no way around it. Someone who
 * hasn't guessed much gets more, or a stranger's guesses would lock out the owner.
 */
const GUESSES_PER_HOUR = 30;
const FIRST_GUESSES_PER_HOUR = 300;
/** Several phones can pair at the same moment. */
const MOST_WAITING = 20;
export const BUSY_MS = 1000;
const HOUR_MS = 60 * 60_000;

/** Not the time of day, which someone can set back. */
export const clock = { now: (): number => performance.now() };

const derive = (passcode: string, salt: string): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    scrypt(passcode, salt, 32, (err, key) => (err ? reject(err) : resolve(key)));
  });
/** One device can have any number of IPv6 addresses, but they start the same. */
export function guesserOf(address: string): string {
  if (!address.includes(':') || address.includes('.')) return address;
  const [head, tail] = address.split('%')[0].split('::');
  const start = head ? head.split(':') : [];
  const end = tail ? tail.split(':') : [];
  const zeros = Array<string>(Math.max(0, 8 - start.length - end.length)).fill('0');
  return [...start, ...zeros, ...end].slice(0, 4).join(':');
}

const isSame = (a: Buffer, b: Buffer) => a.length === b.length && timingSafeEqual(a, b);

/**
 * Pairs a phone once with the passcode from the settings. The cookie it gets
 * is signed with a key made from the passcode, so a new passcode signs every
 * phone out, and nothing about phones has to be saved.
 */
export class Passcode {
  private readonly guessers = new Map<string, { wrong: number; notBefore: number }>();
  /** When wrong guesses were made in the last hour. */
  private recent: number[] = [];
  private queue: Promise<unknown> = Promise.resolve();
  private waiting = 0;

  private constructor(private readonly key: Buffer, private readonly salt: string) {}

  static async open(folder: string, passcode: string): Promise<Passcode> {
    const file = path.join(folder, 'omnilogic-pool-page.json');
    let salt = '';
    try {
      salt = String(JSON.parse(await fs.readFile(file, 'utf8')).salt ?? '');
    } catch {
      // The first start.
    }
    if (!/^[0-9a-f]{32}$/.test(salt)) {
      salt = randomBytes(16).toString('hex');
      await fs.mkdir(folder, { recursive: true });
      await fs.writeFile(file, JSON.stringify({ salt }), { mode: 0o600 });
    }
    return new Passcode(await derive(passcode, salt), salt);
  }

  /** A cookie value, how long to wait before another guess, or 0 for a wrong one. */
  async pair(guess: string, from: string): Promise<string | number> {
    // One at a time, so that many at once are no way around the wait.
    if (this.waiting >= MOST_WAITING) return BUSY_MS;
    this.waiting += 1;
    const turn = this.queue.then(() => this.check(guess, from)).finally(() => (this.waiting -= 1));
    this.queue = turn.catch(() => undefined);
    return turn;
  }

  private async check(guess: string, address: string): Promise<string | number> {
    const from = guesserOf(address);
    const guesser = this.guessers.get(from) ?? { wrong: 0, notBefore: 0 };
    this.recent = this.recent.filter((at) => clock.now() - at < HOUR_MS);
    const most = guesser.wrong < FREE_GUESSES ? FIRST_GUESSES_PER_HOUR : GUESSES_PER_HOUR;
    const mostAt = this.recent.at(-most);
    const wait = Math.max(
      guesser.notBefore - clock.now(),
      mostAt === undefined ? 0 : mostAt + HOUR_MS - clock.now(),
    );
    if (wait > 0) return wait;
    if (isSame(await derive(guess, this.salt), this.key)) {
      this.guessers.delete(from);
      const start = `${Date.now() + PAIRED_MS}.${randomBytes(9).toString('hex')}`;
      return `${start}.${this.sign(start)}`;
    }
    this.recent.push(clock.now());
    guesser.wrong += 1;
    if (this.guessers.size >= 500) this.guessers.clear();
    this.guessers.set(from, guesser);
    if (guesser.wrong < FREE_GUESSES) return 0;
    const next = Math.min(FIRST_WAIT_MS * 2 ** (guesser.wrong - FREE_GUESSES), MAX_WAIT_MS);
    guesser.notBefore = clock.now() + next;
    return next;
  }

  isPaired(cookie: string | undefined): boolean {
    const [, start, until, mark] = /^((\d{13,15})\.[0-9a-f]{18})\.([0-9a-f]{64})$/.exec(cookie ?? '') ?? [];
    if (!start || !isSame(Buffer.from(mark), Buffer.from(this.sign(start)))) return false;
    return Number(until) > Date.now();
  }

  private sign(text: string): string {
    return createHmac('sha256', this.key).update(text).digest('hex');
  }
}
export const PAIRED_SECONDS = PAIRED_MS / 1000;
