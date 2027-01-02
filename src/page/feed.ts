// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Khaled Zaky

import http from 'node:http';
import type { Logger } from 'homebridge';
import type { PageState } from './view';

const THIS_COMPUTER = '127.0.0.1';
/** What a tunnel or a reverse proxy adds. Those would hand the feed to other computers. */
const PROXY_HEADERS = ['x-forwarded-for', 'forwarded', 'x-real-ip', 'cf-connecting-ip', 'cdn-loop', 'cf-ray', 'via'];

/**
 * Only this computer's own names. Otherwise a website could point its name
 * here and read the feed through a browser running on this computer.
 */
export function isThisComputer(host: string | undefined): boolean {
  return /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host ?? '');
}

export interface FeedOptions {
  port: number;
  log: Logger;
  state(): PageState;
}

/**
 * What the pool page shows, as JSON, for other programs on this computer,
 * such as a dashboard. It only shows. It has no way to command, it asks
 * Hayward and the controller for nothing, and no other device can reach it.
 */
export class StatusFeed {
  private server?: http.Server;

  constructor(private readonly options: FeedOptions) {}

  start(): Promise<void> {
    const limits = { requestTimeout: 10_000, headersTimeout: 5_000, maxHeaderSize: 8192 };
    const server = http.createServer(limits, (req, res) => {
      try {
        this.answer(req, res);
      } catch (err: any) {
        this.options.log.debug('OmniLogic: the status feed had a problem.', err?.message);
        if (res.headersSent) res.destroy();
        else this.send(res, 500, { error: 'problem' });
      }
    });
    server.maxConnections = 16;
    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(this.options.port, THIS_COMPUTER, () => {
        server.off('error', reject);
        server.on('error', (err) => this.options.log.debug('OmniLogic: status feed:', err.message));
        this.server = server;
        resolve();
      });
    });
  }

  stop(): void {
    this.server?.close();
    this.server?.closeAllConnections?.();
    this.server = undefined;
  }

  private answer(req: http.IncomingMessage, res: http.ServerResponse): void {
    if (!isThisComputer(req.headers.host) || PROXY_HEADERS.some((header) => header in req.headers)) {
      return this.send(res, 403, { error: 'this computer only' });
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD');
      return this.send(res, 405, { error: 'read-only' });
    }
    if ((req.url ?? '').split('?')[0] !== '/state') return this.send(res, 404, { error: 'not found' });
    this.send(res, 200, { version: 1, ...this.options.state() }, req.method === 'HEAD');
  }

  private send(res: http.ServerResponse, code: number, body: object, headOnly = false): void {
    const json = JSON.stringify(body);
    res.writeHead(code, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(json),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(headOnly ? undefined : json);
  }
}
