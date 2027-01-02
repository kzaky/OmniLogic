// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Khaled Zaky

import dgram from 'node:dgram';
import dns from 'node:dns';
import net from 'node:net';
import { randomInt } from 'node:crypto';
import { inflateSync } from 'node:zlib';
import { HaywardError } from '../errors';
import { Deadline } from '../settings';
import { escapeXml, extractParameters, firstNumber } from '../xml-utils';

/**
 * The controller's own protocol on the home network: XML in UDP packets, each
 * with a 24-byte header, and no login of any kind.
 *
 * What is known comes from python-omnilogic-local 0.21.0 (Apache-2.0), checked
 * against @rygine/omnilogic-local-sdk 1.0.1 and homebridge-omnilogic 1.0.0
 * (both MIT). The code here is our own. None of it has been confirmed on a real
 * controller by this project.
 *
 * Any device on the network can send packets, so everything received is
 * bounded in size, number and time, and only the controller's address counts.
 */

const HEADER_BYTES = 24;
const PROTOCOL_VERSION = '1.19';
/** Each block starts with 8 bytes whose meaning isn't documented. */
const BLOCK_HEADER_BYTES = 8;

export const Type = {
  ackToController: 0,
  requestConfiguration: 1,
  setHeater: 11,
  setChlorinatorEnabled: 121,
  setHeaterEnabled: 147,
  setEquipment: 164,
  requestTelemetry: 300,
  setLightShow: 308,
  setSpillover: 311,
  runGroup: 317,
  ack: 1002,
  configuration: 1003,
  telemetry: 1004,
  lead: 1998,
  block: 1999,
} as const;

/** The sources differ: 0.5 s five times, or 5 s five times. */
const RESEND_MS = 1_000;
const MAX_SENDS = 5;
export const LIMITS = {
  blocks: 512,
  packets: 4_000,
  replyBytes: 1_000_000,
  xmlBytes: 2_000_000,
  leadBytes: 4_096,
  /** A pool with everything has a few thousand. */
  tags: 20_000,
};
const LOOKUP_MS = 3_000;
/** How long an "off" waits for a command that is already being sent. */
const OFF_PATIENCE_MS = 1_500;

/** A failure on the home network. `sent` means that a packet went out. */
export class LocalError extends HaywardError {
  constructor(message: string, readonly sent = false) {
    super(message);
  }
}

/** A status check made way for a command. That says nothing about the address. */
export class InterruptedError extends LocalError {}

export interface Message {
  id: number;
  type: number;
  payload: Buffer;
}

export function pack(id: number, type: number, xml: string): Buffer {
  const header = Buffer.alloc(HEADER_BYTES);
  header.writeUInt32BE(id, 0);
  header.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 1000)), 4);
  header.write(PROTOCOL_VERSION, 12, 'ascii');
  header.writeUInt32BE(type, 16);
  // Byte 20 is 0 for XML, byte 22 is 1 when compressed.
  return Buffer.concat([header, Buffer.from(`${xml}\0`, 'utf8')]);
}

export function unpack(packet: Buffer): Message | null {
  if (packet.length < HEADER_BYTES) return null;
  return {
    id: packet.readUInt32BE(0),
    type: packet.readUInt32BE(16),
    payload: packet.subarray(HEADER_BYTES),
  };
}

export interface LocalParameter {
  name: string;
  dataType: 'int' | 'bool' | 'byte';
  value: number | boolean;
  unit?: string;
  alias?: string;
}

export function buildXml(name: string, parameters: LocalParameter[] = []): string {
  const one = (p: LocalParameter) =>
    `<Parameter name="${p.name}" dataType="${p.dataType}"` +
    (p.unit ? ` unit="${p.unit}"` : '') +
    (p.alias ? ` alias="${p.alias}"` : '') +
    `>${escapeXml(String(Number(p.value)))}</Parameter>`;
  const body = parameters.length ? `<Parameters>${parameters.map(one).join('')}</Parameters>` : '';
  return (
    '<?xml version="1.0" encoding="UTF-8"?>' +
    `<Request xmlns="http://nextgen.hayward.com/api"><Name>${name}</Name>${body}</Request>`
  );
}
const ACK_XML = buildXml('Ack');

/** Whether this address can be in someone's home. The protocol has no login. */
export function isHomeAddress(ip: string): boolean {
  const [a, b] = ip.split('.').map(Number);
  return (
    net.isIPv4(ip) &&
    (a === 10 || a === 127 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254) ||
      (a === 100 && b >= 64 && b <= 127))
  );
}

/** A read that a command waits for must not make way for another command. */
export interface ReadUse {
  isNeeded: boolean;
}

interface Job {
  mayStop(): boolean;
  halted: Error | null;
  stop(err: Error): void;
  done: Promise<void>;
}

/**
 * One conversation at a time, because that is all the sources ever tried. A
 * command cuts a status check short, and an "off" doesn't wait for long.
 */
export class LocalLink {
  private tail: Promise<void> = Promise.resolve();
  private lastCommand: Promise<void> = Promise.resolve();
  private readonly jobs = new Set<Job>();
  private stopped = false;
  /** Where the last conversation went, for noticing that the address moved. */
  ip: string | null = null;

  constructor(
    private readonly address: string,
    private readonly port: number,
  ) {}

  stop(): void {
    this.stopped = true;
    for (const job of this.jobs) job.stop(new LocalError('Homebridge is shutting down.'));
  }

  /** Send a command. Resolves only when the controller acknowledged it. */
  async command(type: number, xml: string, deadline: Deadline, isOff = false, ip?: string): Promise<void> {
    await this.queue({ urgent: isOff, use: null, deadline }, (job) =>
      this.converse({ type, xml, deadline, job, ip }),
    );
  }

  /** Ask for something and put the answer together. */
  async read(
    type: number, xml: string, answer: number, deadline: Deadline, use: ReadUse = { isNeeded: false },
  ): Promise<string> {
    return this.queue({ urgent: false, use, deadline }, async (job) => {
      try {
        return (await this.converse({ type, xml, answer, deadline, job }))!;
      } catch (err) {
        // A garbled answer is worth one more try; asking changes nothing.
        if (!(err instanceof GarbledError)) throw err;
        return (await this.converse({ type, xml, answer, deadline, job }))!;
      }
    });
  }

  private async queue<T>(
    { urgent, use, deadline }: { urgent: boolean; use: ReadUse | null; deadline: Deadline },
    run: (job: Job) => Promise<T>,
  ): Promise<T> {
    if (this.stopped) throw new LocalError('Homebridge is shutting down.');
    if (!use) {
      for (const job of this.jobs) {
        if (job.mayStop()) job.stop(new InterruptedError('A command went first.'));
      }
    }
    // A read that is still waiting for its answer must not hold up an "off".
    const before = urgent ? this.lastCommand : this.tail;
    const patience = urgent ? OFF_PATIENCE_MS : Math.max(0, deadline.at - Date.now());
    const job: Job = {
      mayStop: () => !!use && !use.isNeeded,
      halted: null,
      stop: (err) => (job.halted = err),
      done: Promise.resolve(),
    };
    this.jobs.add(job);
    const result = (async () => {
      await atMost(before, patience);
      if (job.halted) throw job.halted;
      if (deadline.at <= Date.now()) throw new LocalError('The controller was busy for too long.');
      return run(job);
    })();
    const finished = () => void this.jobs.delete(job);
    job.done = result.then(finished, finished);
    this.tail = both(this.tail, job.done);
    if (!use) this.lastCommand = both(this.lastCommand, job.done);
    return result;
  }

  private async lookUp(deadline: Deadline): Promise<string> {
    if (net.isIPv4(this.address)) return this.address;
    const found = new Promise<string>((resolve, reject) => {
      dns.lookup(this.address, { family: 4 }, (err, ip) =>
        err ? reject(new LocalError('Your network does not know the host name in your settings.')) : resolve(ip),
      );
    });
    const ms = Math.min(LOOKUP_MS, Math.max(0, deadline.at - Date.now()));
    return within(found, ms, () => new LocalError('Looking up the host name in your settings took too long.'));
  }

  /** One message, sent again until it is answered, on a socket of its own. */
  private async converse(c: {
    type: number;
    xml: string;
    answer?: number;
    deadline: Deadline;
    job: Job;
    /** Refuse to go anywhere else than here. */
    ip?: string;
  }): Promise<string | undefined> {
    const ip = await this.lookUp(c.deadline);
    if (!isHomeAddress(ip)) {
      throw new LocalError('The address in your settings is not one on a home network.');
    }
    if (c.ip !== undefined && c.ip !== ip) {
      throw new LocalError('The host name in your settings now leads to another device.');
    }
    if (c.job.halted) throw c.job.halted;
    this.ip = ip;
    // The id tells a repeat from a new message, so every repeat keeps it.
    const id = randomInt(1, 0xffffffff);
    const packet = pack(id, c.type, c.xml);
    const reply = c.answer === undefined ? null : new Reply(c.answer);
    const socket = dgram.createSocket('udp4');
    let sends = 0;
    let isAcked = false;
    let resend: NodeJS.Timeout | undefined;
    let late: NodeJS.Timeout | undefined;
    try {
      return await new Promise<string | undefined>((resolve, reject) => {
        const fail = (message: string) => reject(new LocalError(message, sends > 0));
        c.job.stop = (err) => {
          c.job.halted = err;
          reject(err);
        };
        late = setTimeout(
          () => fail(isAcked ? 'The controller stopped partway through its answer.' : NO_ANSWER),
          Math.max(0, c.deadline.at - Date.now()),
        );
        const send = () => {
          if (c.deadline.at <= Date.now()) return fail(NO_ANSWER);
          if (sends >= MAX_SENDS) return fail(NO_ANSWER);
          sends += 1;
          try {
            socket.send(packet, (err) => err && fail(explainSocket(err)));
          } catch (err) {
            return fail(explainSocket(err));
          }
          resend = setTimeout(send, RESEND_MS);
        };
        socket.on('error', (err) => fail(explainSocket(err)));
        socket.on('message', (data, from) => {
          // A connected socket already drops others; this is the second lock.
          if (from.address !== ip || from.port !== this.port) return;
          try {
            const message = unpack(data);
            if (!message) return;
            // One source only knows 1002, and another also takes a 0.
            if (message.type === Type.ack || message.type === Type.ackToController) {
              if (message.id !== id) return;
              isAcked = true;
              clearTimeout(resend);
              if (!reply) resolve(undefined);
              return;
            }
            // Anything else proves nothing about a command.
            if (!reply?.wants(message)) return;
            isAcked = true;
            clearTimeout(resend);
            socket.send(pack(message.id, Type.ackToController, ACK_XML), () => undefined);
            const text = reply.add(message);
            if (text !== undefined) resolve(text);
          } catch (err) {
            reject(err instanceof LocalError ? err : new GarbledError());
          }
        });
        // Node hands a failure to this function, and emits no error then.
        const connected = (err?: Error) => {
          if (err) fail(explainSocket(err));
          else if (this.stopped) fail('Homebridge is shutting down.');
          else send();
        };
        socket.connect(this.port, ip, connected as () => void);
      });
    } finally {
      clearTimeout(resend);
      clearTimeout(late);
      socket.removeAllListeners('message');
      try {
        socket.close();
      } catch {
        // Already closed.
      }
    }
  }
}

const NO_ANSWER = 'The controller did not answer on your home network.';

export class GarbledError extends LocalError {
  constructor(message = 'The controller sent something this plugin does not understand.') {
    super(message, true);
  }
}

/** Never the original message: it holds the address. */
function explainSocket(err: any): string {
  const code = /^[A-Z][A-Z0-9_]{2,20}$/.test(String(err?.code)) ? err.code : 'unknown';
  return `Homebridge could not reach the controller on your home network (${code}).`;
}

/** Puts an answer together, from one packet or from numbered blocks. */
class Reply {
  private lead: { count: number; size: number | null } | null = null;
  private readonly blocks = new Map<number, Buffer>();
  private packets = 0;
  private bytes = 0;

  constructor(private readonly answer: number) {}

  wants(m: Message): boolean {
    return m.type === this.answer || m.type === Type.lead || m.type === Type.block;
  }

  /** The whole text once it is complete. */
  add(m: Message): string | undefined {
    this.packets += 1;
    if (this.packets > LIMITS.packets) throw new GarbledError();
    if (m.type === this.answer) return toText(m.payload);
    if (m.type === Type.lead) {
      this.lead ??= readLead(m.payload);
    } else if (!this.blocks.has(m.id)) {
      // Kept even before the lead message: packets can overtake each other.
      this.blocks.set(m.id, m.payload.subarray(BLOCK_HEADER_BYTES));
      this.bytes += m.payload.length;
      if (this.blocks.size > LIMITS.blocks || this.bytes > LIMITS.replyBytes) throw new GarbledError();
    }
    if (!this.lead || this.blocks.size < this.lead.count) return undefined;
    const whole = Buffer.concat(inOrder([...this.blocks.keys()]).map((id) => this.blocks.get(id)!));
    // One source found padding after the announced size.
    const { size } = this.lead;
    return toText(size && size < whole.length ? whole.subarray(0, size) : whole);
  }
}

/** Blocks carry rising message numbers, which can pass the highest one. */
function inOrder(ids: number[]): number[] {
  const low = Math.min(...ids);
  const wrapped = Math.max(...ids) - low > 2 ** 31;
  const place = (id: number) => (wrapped && id < 2 ** 31 ? id + 2 ** 32 : id);
  return ids.sort((a, b) => place(a) - place(b));
}

function readLead(payload: Buffer): { count: number; size: number | null } {
  if (payload.length > LIMITS.leadBytes) throw new GarbledError();
  const parameters = extractParameters(clean(payload.toString('utf8')));
  const count = firstNumber(parameters, 'MsgBlockCount');
  if (count === null || !Number.isInteger(count) || count < 1 || count > LIMITS.blocks) {
    throw new GarbledError();
  }
  return { count, size: firstNumber(parameters, 'MsgSize') };
}

/**
 * The sources disagree about when the compressed flag can be trusted. No
 * zlib data starts the way XML does, so look at the data instead.
 */
function toText(payload: Buffer): string {
  let data = payload;
  if (payload[0] !== '<'.charCodeAt(0)) {
    data = inflateSync(payload, { maxOutputLength: LIMITS.xmlBytes });
  }
  if (data.length > LIMITS.xmlBytes) throw new GarbledError();
  return clean(data.toString('utf8'));
}

function clean(text: string): string {
  const xml = text.replace(/\0+$/, '');
  // The controller never sends one, and it could make the text grow.
  if (/<!DOCTYPE/i.test(xml) || xml.includes('\0')) throw new GarbledError();
  if (xml.split('<').length > LIMITS.tags) throw new GarbledError();
  return xml;
}

/** Keeps no results: this goes on for as long as Homebridge runs. */
const both = (a: Promise<void>, b: Promise<void>): Promise<void> => Promise.all([a, b]).then(() => undefined);

async function atMost(wait: Promise<unknown>, ms: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([wait, new Promise((resolve) => (timer = setTimeout(resolve, ms)))]);
  clearTimeout(timer);
}

export async function within<T>(wait: Promise<T>, ms: number, late: () => Error): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      wait,
      new Promise<never>((_, reject) => (timer = setTimeout(() => reject(late()), ms))),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
