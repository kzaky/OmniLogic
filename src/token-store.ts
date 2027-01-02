// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Khaled Zaky

import { promises as fs } from 'fs';
import * as path from 'path';
import { Logger } from 'homebridge';

export interface CachedToken {
  token: string;
  refreshToken: string | null;
  userId: string | null;
  expiresAt: number;
  /** Username the token was issued to; cache is invalidated if this changes. */
  username: string;
  /** Schema version. v=3 invalidates v=2 caches that stored null userId. */
  v: 3;
}

/** The last rejected sign-in. The key is a salted hash, never the password. */
export interface SignInHistory {
  salt: string;
  key: string;
  count: number;
  at: number;
  /** When each of the last ones was, whatever the password. Settings page only. */
  recent?: number[];
}

const SKEW_MS = 5 * 60 * 1000;

/**
 * Persists the OmniLogic session token to Homebridge's plugin-private
 * persist directory so we don't re-authenticate on every restart.
 *
 * Storage rules:
 *  - File written atomically (tmp + rename) to avoid torn writes.
 *  - Mode 0600; explicit chmod after rename for platforms that ignore the
 *    write-mode flag.
 *  - Cache is bound to the configured username; changing the username
 *    invalidates the cache automatically.
 */
export class TokenStore {
  private readonly filePath: string;
  private readonly historyPath: string;

  constructor(
    storageDir: string,
    private readonly log: Logger,
    prefix = 'omnilogic',
  ) {
    this.filePath = path.join(storageDir, `${prefix}-token.json`);
    this.historyPath = path.join(storageDir, `${prefix}-signin.json`);
  }

  async load(forUsername: string): Promise<CachedToken | null> {
    let raw: string;
    try {
      raw = await fs.readFile(this.filePath, 'utf8');
    } catch (err: any) {
      if (err?.code !== 'ENOENT') {
        this.log.debug(`TokenStore: read failed (${err?.code ?? 'unknown'}).`);
      }
      return null;
    }

    let parsed: CachedToken;
    try {
      parsed = JSON.parse(raw);
    } catch {
      this.log.debug('TokenStore: cache file unreadable, ignoring.');
      return null;
    }

    if (
      !parsed ||
      parsed.v !== 3 ||
      typeof parsed.token !== 'string' ||
      typeof parsed.expiresAt !== 'number' ||
      typeof parsed.username !== 'string'
    ) {
      return null;
    }
    if (parsed.username !== forUsername) {
      this.log.debug('TokenStore: cached token is for a different user, ignoring.');
      return null;
    }
    if (parsed.expiresAt <= Date.now() + SKEW_MS) {
      // Too old to use, but it can still be renewed without the password.
      return parsed.refreshToken ? { ...parsed, token: '', expiresAt: 0 } : null;
    }
    return parsed;
  }

  async save(token: CachedToken): Promise<void> {
    const tmp = this.filePath + '.tmp';
    try {
      await fs.mkdir(path.dirname(this.filePath), { recursive: true });
      await fs.writeFile(tmp, JSON.stringify(token), { mode: 0o600 });
      await fs.rename(tmp, this.filePath);
      try {
        await fs.chmod(this.filePath, 0o600);
      } catch {
        // Windows or noatime FS — best effort.
      }
    } catch (err: any) {
      this.log.warn(`TokenStore: failed to persist token (${err?.code ?? 'unknown'}).`);
      // Clean up tmp file if it was created.
      try {
        await fs.unlink(tmp);
      } catch {
        // ignore
      }
    }
  }

  /** Rejected passwords, so a restart doesn't start guessing again. */
  async loadHistory(): Promise<SignInHistory | null> {
    try {
      const h = JSON.parse(await fs.readFile(this.historyPath, 'utf8'));
      const valid =
        typeof h?.salt === 'string' &&
        typeof h.key === 'string' &&
        Number.isInteger(h.count) &&
        h.count > 0 &&
        typeof h.at === 'number';
      return valid ? h : null;
    } catch {
      return null;
    }
  }

  async saveHistory(history: SignInHistory): Promise<void> {
    try {
      await fs.mkdir(path.dirname(this.historyPath), { recursive: true });
      await fs.writeFile(this.historyPath, JSON.stringify(history), { mode: 0o600 });
    } catch (err: any) {
      this.log.debug(`TokenStore: history not saved (${err?.code ?? 'unknown'}).`);
    }
  }

  async clearHistory(): Promise<void> {
    await fs.rm(this.historyPath, { force: true }).catch(() => undefined);
  }

  async clear(): Promise<void> {
    try {
      await fs.unlink(this.filePath);
    } catch (err: any) {
      if (err?.code !== 'ENOENT') {
        this.log.debug(`TokenStore: clear failed (${err?.code ?? err?.message}).`);
      }
    }
  }
}
