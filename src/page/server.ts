// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Khaled Zaky

import { promises as fs } from 'node:fs';
import { IncomingMessage, Server, ServerResponse, createServer } from 'node:http';
import { BlockList, isIP } from 'node:net';
import { networkInterfaces } from 'node:os';
import * as path from 'node:path';
import type { Logger } from 'homebridge';
import { BUSY_MS, PAIRED_SECONDS, Passcode, clock } from './passcode';
import type { PageState } from './view';

const FOLDER = path.join(__dirname, '..', '..', 'pool-page');
const FILES: Record<string, [file: string, type: string]> = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/page.css': ['page.css', 'text/css; charset=utf-8'],
  '/page.js': ['page.js', 'text/javascript; charset=utf-8'],
  '/words.js': ['words.js', 'text/javascript; charset=utf-8'],
  '/water.js': ['water.js', 'text/javascript; charset=utf-8'],
  '/inter.woff2': ['inter.woff2', 'font/woff2'],
  '/icon.png': ['icon.png', 'image/png'],
};
/** A browser opens at most six. */
const SOCKETS_PER_ADDRESS = 32;
const SAY_AGAIN_MS = 60 * 60_000;
const PORT_TRIES = 5;
const PORT_RETRY_MS = 3000;
const MAX_BODY = 1024;

/** Home networks, this computer, and the range that VPNs like Tailscale use. */
const HOME = new BlockList();
for (const [net, bits] of [
  ['127.0.0.0', 8], ['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16], ['169.254.0.0', 16], ['100.64.0.0', 10],
] as const) HOME.addSubnet(net, bits, 'ipv4');
for (const [net, bits] of [['::1', 128], ['fc00::', 7], ['fe80::', 10]] as const) HOME.addSubnet(net, bits, 'ipv6');

/**
 * With IPv6, devices at home can have public addresses. Those that share the
 * network part with this computer are at home too. It can change at any time.
 * A VPN tunnel has no hardware address, and its neighbors are strangers.
 */
function isNeighbor(address: string): boolean {
  const own = new BlockList();
  for (const list of Object.values(networkInterfaces())) {
    for (const i of list ?? []) {
      if (i.family === 'IPv6' && !i.internal && i.mac !== '00:00:00:00:00:00') own.addSubnet(i.address, 64, 'ipv6');
    }
  }
  return own.check(address, 'ipv6');
}

export function isHomeAddress(address: string | undefined): boolean {
  const plain = (address ?? '').replace(/^::ffff:(?=\d+\.)/i, '').replace(/%.*$/, '');
  const family = isIP(plain);
  if (family === 4) return HOME.check(plain, 'ipv4');
  return family === 6 && (HOME.check(plain, 'ipv6') || isNeighbor(plain));
}

/**
 * Only names that can't belong to a website. Otherwise a site could point its
 * own name at this computer and read the page through the owner's browser.
 */
export function isHomeHost(host: string | undefined): boolean {
  const name = (host ?? '').toLowerCase().replace(/:\d+$/, '').replace(/^\[(.*)\]$/, '$1');
  // No website can have a name with one of these endings.
  const isLocalName = /^[a-z0-9_-]+(\.(local|lan|home|home\.arpa|internal|localdomain))?\.?$/;
  return isIP(name) ? isHomeAddress(name) : isLocalName.test(name);
}

export interface PageOptions {
  port: number;
  passcode: string;
  /** Where Homebridge lets plugins keep files. */
  folder: string;
  log: Logger;
  state(): PageState;
}

/** The pool page on the home network. It only shows; it has no way to command. */
export class PageServer {
  private server: Server | null = null;
  private passcode!: Passcode;
  private isStopped = false;
  private readonly said = new Map<string, number>();
  private files: Record<string, [body: Buffer, type: string]> = {};
  private readonly sockets = new Map<string, number>();
  /** Services on one host name see each other's cookies, so say whose it is. */
  private readonly cookie: string;

  constructor(private readonly options: PageOptions) {
    this.cookie = `omnilogic-page-${options.port}`;
  }

  async start(): Promise<number> {
    this.passcode = await Passcode.open(this.options.folder, this.options.passcode);
    // Once, so that many requests don't keep the disk busy.
    for (const [url, [file, type]] of Object.entries(FILES)) {
      this.files[url] = [await fs.readFile(path.join(FOLDER, file)), type];
    }
    if (this.isStopped) return 0;
    const limits = { requestTimeout: 10_000, headersTimeout: 5_000, connectionsCheckingInterval: 2_000, maxHeaderSize: 8192 };
    const busy = new WeakSet<object>();
    const server = createServer(limits, (req, res) => {
      // Browsers wait for each answer. Thousands of requests sent at once on one
      // connection would all be answered in memory first.
      if (busy.has(req.socket)) return void req.socket.destroy();
      busy.add(req.socket);
      res.once('close', () => busy.delete(req.socket));
      this.answer(req, res).catch((err) => {
        this.options.log.debug('OmniLogic: the pool page had a problem.', String(err?.message));
        if (!res.headersSent) this.send(res, 500, { error: 'problem' });
        else res.destroy();
      });
    });
    server.maxConnections = 128;
    server.on('connection', (socket) => {
      const from = socket.remoteAddress ?? '';
      const count = (this.sockets.get(from) ?? 0) + 1;
      this.sockets.set(from, count);
      socket.once('close', () => {
        const left = (this.sockets.get(from) ?? 1) - 1;
        if (left > 0) this.sockets.set(from, left);
        else this.sockets.delete(from);
      });
      if (count > SOCKETS_PER_ADDRESS) socket.destroy();
    });
    this.server = server;
    await this.listen(server);
    server.on('error', (err) => this.options.log.debug('OmniLogic: pool page:', err.message));
    if (this.isStopped) this.stop();
    const address = server.address();
    return typeof address === 'object' && address ? address.port : 0;
  }

  /** After a restart, the last one can still hold the port for a moment. */
  private async listen(server: Server): Promise<void> {
    for (let tries = 1; ; tries++) {
      try {
        return await new Promise<void>((resolve, reject) => {
          server.once('error', reject);
          server.listen(this.options.port, () => {
            server.off('error', reject);
            resolve();
          });
        });
      } catch (err: any) {
        if (err.code !== 'EADDRINUSE' || tries >= PORT_TRIES || this.isStopped) throw err;
        await new Promise<void>((resolve) => {
          this.endWait = resolve;
          this.waiting = setTimeout(resolve, PORT_RETRY_MS);
        });
        if (this.isStopped) return;
      }
    }
  }

  private waiting?: NodeJS.Timeout;
  private endWait?: () => void;

  stop(): void {
    this.isStopped = true;
    clearTimeout(this.waiting);
    this.endWait?.();
    this.server?.close();
    this.server?.closeAllConnections();
  }

  private async answer(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!isHomeAddress(req.socket.remoteAddress)) {
      return this.refuse(res, 'it was opened from outside your home network. Away from home, use a VPN to your home network');
    }
    if (!isHomeHost(req.headers.host)) {
      return this.refuse(res, "it was opened with a name that isn't a home network name. Use this computer's IP address or homebridge.local");
    }
    if (['x-forwarded-for', 'forwarded', 'x-real-ip', 'cf-connecting-ip', 'via'].some((h) => h in req.headers)) {
      return this.refuse(res, 'it was opened through a proxy or tunnel, which can put it on the internet. Away from home, use a VPN to your home network');
    }
    const url = (req.url ?? '').split('?')[0];
    const isRead = req.method === 'GET' || req.method === 'HEAD';
    if (isRead && Object.hasOwn(this.files, url)) return this.send(res, 200, ...this.files[url]);
    if (isRead && url === '/state') {
      if (!this.passcode.isPaired(readCookie(req, this.cookie))) return this.send(res, 401, { error: 'passcode' });
      return this.send(res, 200, this.options.state());
    }
    if (req.method === 'POST' && (url === '/pair' || url === '/leave')) {
      // Without one it isn't another website: its browser would have to ask first.
      if ((req.headers.origin ?? `http://${req.headers.host}`) !== `http://${req.headers.host}`) return this.send(res, 403, { error: 'origin' });
      if (url === '/pair') return this.pair(req, res);
      res.setHeader('Set-Cookie', `${this.cookie}=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict`);
      return this.send(res, 200, {});
    }
    this.send(res, 404, { error: 'not found' });
  }

  private async pair(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const guess = await readPasscode(req);
    if (guess === null) return this.send(res, 400, { error: 'bad request' });
    const result = await this.passcode.pair(guess, req.socket.remoteAddress ?? '');
    if (typeof result === 'string') {
      res.setHeader('Set-Cookie', `${this.cookie}=${result}; Path=/; Max-Age=${PAIRED_SECONDS}; HttpOnly; SameSite=Strict`);
      this.options.log.info('OmniLogic: a phone or computer was paired with the pool page.');
      return this.send(res, 200, {});
    }
    if (result === 0) return this.send(res, 401, { error: 'wrong' });
    if (result !== BUSY_MS) this.saySometimes('Someone entered a wrong passcode for the pool page many times. If it was not you, check who is on your network.');
    const seconds = Math.ceil(result / 1000);
    res.setHeader('Retry-After', String(seconds));
    this.send(res, 429, { error: 'wait', seconds });
  }

  private refuse(res: ServerResponse, why: string): void {
    this.saySometimes(`The pool page refused to open, because ${why}.`);
    this.send(res, 403, Buffer.from(`This page did not open, because ${why}.\n`), 'text/plain; charset=utf-8');
  }

  private saySometimes(text: string): void {
    if (clock.now() - (this.said.get(text) ?? -Infinity) < SAY_AGAIN_MS) return;
    this.said.set(text, clock.now());
    this.options.log.warn(`OmniLogic: ${text}`);
  }

  private send(res: ServerResponse, status: number, body: Buffer | object, type = 'application/json'): void {
    res.writeHead(status, {
      'Content-Type': type,
      'Cache-Control': 'no-store',
      'Content-Security-Policy':
        "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; font-src 'self' data:; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'same-origin',
      'Cross-Origin-Resource-Policy': 'same-origin',
    });
    res.end(Buffer.isBuffer(body) ? body : JSON.stringify(body));
  }
}

function readCookie(req: IncomingMessage, wanted: string): string | undefined {
  return (req.headers.cookie ?? '')
    .split(';')
    .map((part) => part.trim().split('='))
    .find(([name]) => name === wanted)?.[1];
}

async function readPasscode(req: IncomingMessage): Promise<string | null> {
  if (!/^application\/json\b/i.test(req.headers['content-type'] ?? '')) return null;
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of req) {
    size += part.length;
    if (size > MAX_BODY) return null;
    parts.push(part);
  }
  try {
    const { passcode } = JSON.parse(Buffer.concat(parts).toString());
    return typeof passcode === 'string' ? passcode : null;
  } catch {
    return null;
  }
}
