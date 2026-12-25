/**
 * No read of older history holds a row twice.
 *
 * A long transcript is read in 4 MB windows, each parsed apart, and an older page lays the rows
 * of several windows above one another. They were joined with no check (2026-12-25, two real
 * transcripts, read as their rows' ids, roles and times):
 *   - a 133 MB one: the CLI had written 1,055 lines again further down the file (same uuids, same
 *     stamps), two windows from where they first stood, and the page that spanned both showed
 *     those 250 rows twice;
 *   - a 54 MB one: two sends of his enqueued in the last lines of one window and taken in the
 *     first lines of the next showed twice, once as still waiting and once where they were taken.
 * The join is now the one rule every reader that lays an older read above a newer one uses
 * (history-same-send.ts olderNotHeld): the newer read's place stands.
 *
 * The guard: every transcript below is read as one page and paged from its end to its start, the
 * pages laid above one another as the reader lays them, and an id that comes twice fails.
 *
 * Known limit, not covered: a run of lines written again so long that a whole page (the windows
 * one press reads) holds nothing else. Such a page brings nothing the reader does not hold, and a
 * page that brings nothing moves no cursor.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createMockConstants } from '../helpers/mock-constants.js';
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js';

vi.mock('../../src/constants.js', () => createMockConstants('walnut-history-page-no-row-twice'));
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader());

const CWD = '/tmp/history-page-no-row-twice';

import { CLAUDE_HOME } from '../../src/constants.js';
import { encodeProjectPath, parseSessionMessages, type SessionHistoryMessage } from '../../src/core/session-history.js';
import { olderNotHeld, rowIdentity } from '../../src/core/history-same-send.js';

const tmpBase = path.dirname(CLAUDE_HOME);
const WINDOW = 4 * 1024 * 1024;

beforeEach(async () => {
  const { _resetKeptWindowsForTests } = await import('../../src/core/jsonl-window.js');
  const { _resetHistoryPagesForTests } = await import('../../src/core/session-history-pages.js');
  _resetKeptWindowsForTests();
  _resetHistoryPagesForTests();
  await fsp.rm(tmpBase, { recursive: true, force: true });
  await fsp.mkdir(tmpBase, { recursive: true });
});

afterEach(async () => {
  await fsp.rm(tmpBase, { recursive: true, force: true }).catch(() => {});
});

const file = (sessionId: string): string => path.join(CLAUDE_HOME, 'projects', encodeProjectPath(CWD), `${sessionId}.jsonl`);

// ── Made-up transcripts ──

/** About 40 KB a reply, so a window holds about a hundred turns. */
const PAD = 'p'.repeat(40_000);
const at = (s: number, ms = 0) => new Date(Date.UTC(2026, 9, 24, 6, 0, 0) + s * 1000 + ms).toISOString();
const bytes = (l: unknown) => Buffer.byteLength(JSON.stringify(l)) + 1;

const ask = (name: string, s: number) =>
  ({ type: 'user', uuid: `u-${name}`, timestamp: at(s), message: { role: 'user', content: [{ type: 'text', text: `ask ${name}` }] } });
const reply = (name: string, s: number, text = `reply ${name} ${PAD}`) =>
  ({ type: 'assistant', uuid: `l-${name}`, timestamp: at(s), message: { id: `r-${name}`, role: 'assistant', content: [{ type: 'text', text }] } });
const turn = (name: string, s: number): unknown[] => [ask(name, s), reply(name, s + 1)];
const turns = (name: string, n: number, s: number): unknown[] => Array.from({ length: n }, (_, i) => turn(`${name}-${i}`, s + i * 2)).flat();

/** Lines in file order, with the byte the next one starts at. */
class Transcript {
  readonly lines: unknown[] = [];
  size = 0;
  add(...more: unknown[]): this {
    for (const l of more) { this.lines.push(l); this.size += bytes(l); }
    return this;
  }
  /** Turns `<name>-<n>` until the next line starts at or past `byte`. */
  fillTo(byte: number, name: string, s: number): this {
    for (let i = 0; this.size < byte; i++) this.add(...turn(`${name}-${i}`, s + i * 2));
    return this;
  }
  /** The window the next line starts in. */
  get window(): number { return Math.floor(this.size / WINDOW); }
  async write(sessionId: string): Promise<void> {
    await fsp.mkdir(path.dirname(file(sessionId)), { recursive: true });
    await fsp.writeFile(file(sessionId), this.lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  }
}

/** The rows a parse of the whole file makes: what any read of it may show, each once. */
const wholeParse = (sessionId: string): SessionHistoryMessage[] => parseSessionMessages(fs.readFileSync(file(sessionId), 'utf8'));

const ids = (rows: readonly SessionHistoryMessage[]) => rows.map((m) => m.msgId);
/** The ids that come more than once. */
function twice(rows: readonly SessionHistoryMessage[]): string[] {
  const seen = new Set<string>();
  const again = new Set<string>();
  for (const m of rows) {
    if (!m.msgId) continue;
    if (seen.has(m.msgId)) again.add(m.msgId);
    seen.add(m.msgId);
  }
  return [...again];
}
/** A row by what a reader sees of it: who and the start of its words. */
const seen = (rows: readonly SessionHistoryMessage[]) => rows.map((m) => `${m.role}:${(m.text ?? '').slice(0, 48)}`);

// ── The reads ──

const isTurn = (m: SessionHistoryMessage) => m.role === 'user' && !m.injected;
/** A page's own time limit (3 s) is not what these read for: a slow machine must not cut one short. */
const NO_HURRY_MS = 600_000;

/** One page before the transcript's end that reads back as far as a page may. */
async function onePage(sessionId: string) {
  const { readSessionHistoryBefore } = await import('../../src/core/session-history-pages.js');
  const got = await readSessionHistoryBefore(sessionId, CWD, undefined, at(9_000_000),
    { minMessages: 0, minText: 1_000_000, isText: isTurn }, undefined, NO_HURRY_MS);
  if (!got) throw new Error(`the page of ${sessionId} could not be read`);
  return got;
}

/**
 * From the end to the start as the reader goes: it holds the transcript's last window (its tail)
 * and where that began, then asks a page of `size` turns at a time before the oldest row it
 * holds, named by id, from the byte the read before began at while that read's oldest row is the
 * oldest held (web/src/hooks/history-merge.ts bindHeldStart), and lays each page above what it
 * holds by its own rule (prependOlderPage).
 */
async function pagedToStart(sessionId: string, size: number) {
  const { readSessionHistoryBefore } = await import('../../src/core/session-history-pages.js');
  const { readSessionHistoryRange } = await import('../../src/core/session-history.js');
  const fileSize = fs.statSync(file(sessionId)).size;
  const lastWindow = Math.floor((fileSize - 1) / WINDOW);
  const tail = await readSessionHistoryRange(sessionId, CWD, undefined, lastWindow * WINDOW, fileSize);
  if (!tail) throw new Error(`the tail of ${sessionId} could not be read`);
  const pages: SessionHistoryMessage[][] = [tail.messages];
  let held: SessionHistoryMessage[] = tail.messages;
  let start: { byte: number; epoch?: string } | undefined = { byte: lastWindow * WINDOW, ...(tail.epoch !== undefined ? { epoch: tail.epoch } : {}) };
  for (let n = 1; n < 200; n++) {
    const head = held.find((m) => m.timestamp);
    if (!head) break;
    const got = await readSessionHistoryBefore(sessionId, CWD, undefined, head.timestamp,
      { minMessages: 0, minText: size, isText: isTurn, ...(head.msgId !== undefined ? { beforeId: head.msgId } : {}) }, start, NO_HURRY_MS);
    if (!got) throw new Error(`page ${n} of ${sessionId} could not be read`);
    pages.push(got.messages);
    const fresh = olderNotHeld(got.messages, held);
    held = [...fresh, ...held];
    if (got.reachedStart) return { pages, held, reachedStart: true };
    // Nothing new and not at the start: the reader would ask for the same page again.
    if (fresh.length === 0) break;
    const own = got.messages.find((m) => m.timestamp);
    const oldest = held.find((m) => m.timestamp);
    start = got.windowStart && own && oldest && rowIdentity(own) === rowIdentity(oldest) ? got.windowStart : undefined;
  }
  return { pages, held, reachedStart: false };
}

/** Turns a page is asked for: fewer than a window holds, the reader's own 20, more than the file holds. */
const PAGE_SIZES = [5, 20, 400];

describe('lines the CLI wrote again further down the file', () => {
  /** A, the run B, C across a whole window, B again (same uuids, same stamps), D. */
  async function writtenAgain(sessionId: string) {
    const run = turns('B', 6, 1_000);
    const t = new Transcript().add(...turns('A', 10, 0), ...run);
    expect(t.window).toBe(0);
    t.fillTo(2 * WINDOW, 'C', 2_000);
    expect(t.window).toBe(2); // the first copy is in window 0, the second starts window 2
    t.add(...run, ...turns('D', 10, 9_000));
    await t.write(sessionId);
    return { run: parseSessionMessages(run.map((l) => JSON.stringify(l)).join('\n')) };
  }

  it('a page that spans both copies holds each row once, the later copy where it stands', async () => {
    const { run } = await writtenAgain('s-again');
    const whole = wholeParse('s-again');
    const got = await onePage('s-again');
    expect(got.reachedStart).toBe(true);
    expect(twice(got.messages)).toEqual([]);
    expect(new Set(ids(got.messages))).toEqual(new Set(ids(whole)));
    expect(got.messages).toHaveLength(whole.length);
    // The run stands where the newest read has it: after C, before D.
    const first = got.messages.findIndex((m) => m.msgId === run[0].msgId);
    expect(ids(got.messages.slice(first, first + run.length))).toEqual(ids(run));
    expect(got.messages[first - 1].msgId?.startsWith('r-C-')).toBe(true);
    expect(got.messages[first + run.length].msgId).toBe('u-D-0');
  }, 120_000);

  it.each(PAGE_SIZES)('paged to the start %i turns at a time, no row is read twice and none is missing', async (size) => {
    await writtenAgain(`s-again-${size}`);
    const whole = wholeParse(`s-again-${size}`);
    const got = await pagedToStart(`s-again-${size}`, size);
    expect(got.reachedStart).toBe(true);
    for (const [n, page] of got.pages.entries()) expect(twice(page), `page ${n}`).toEqual([]);
    expect(twice(got.held)).toEqual([]);
    expect(new Set(ids(got.held))).toEqual(new Set(ids(whole)));
    expect(got.held).toHaveLength(whole.length);
  }, 120_000);
});

describe('a send enqueued at the end of one window and taken at the start of the next', () => {
  const F = 'use the blue one instead';
  const G = 'and keep the old name';
  const enqueue = (content: string, s: number) => ({ type: 'queue-operation', operation: 'enqueue', timestamp: at(s), sessionId: 's', content });
  const dequeue = (s: number) => ({ type: 'queue-operation', operation: 'dequeue', timestamp: at(s), sessionId: 's' });
  const remove = (content: string, s: number) => ({ type: 'queue-operation', operation: 'remove', timestamp: at(s), sessionId: 's', content });
  /** The take, as the CLI writes it: the attachment names the send's time, often a few ms before its enqueue's. */
  const taken = (uuid: string, prompt: string, s: number, sentAt: string) => ({
    type: 'attachment', uuid, timestamp: at(s),
    attachment: { type: 'queued_command', prompt, commandMode: 'prompt', source_uuid: `src-${uuid}`, timestamp: sentAt },
  });
  /** A turn the way a CLI that logs its queue writes it: enqueue, dequeue, his line, the reply. */
  const queuedTurn = (name: string, s: number): unknown[] => [
    enqueue(`ask ${name}`, s), dequeue(s),
    { type: 'user', uuid: `u-${name}`, timestamp: at(s), message: { role: 'user', content: `ask ${name}` } },
    reply(name, s + 1),
  ];

  async function takenAcrossTheBorder(sessionId: string) {
    const t = new Transcript();
    for (let i = 0; t.size < WINDOW - 8 * bytes(reply('x', 0)); i++) t.add(...queuedTurn(`E-${i}`, i * 2));
    // A turn at work; his two sends wait in the queue; the reply goes on to the window's end.
    t.add(...queuedTurn('long', 5_000), enqueue(F, 5_010), enqueue(G, 5_020));
    expect(t.window).toBe(0);
    for (let i = 0; t.size < WINDOW; i++) t.add(reply(`before-take-${i}`, 5_030 + i));
    expect(t.window).toBe(1);
    // The next window begins with the takes: F named 1 ms before its enqueue, G at its enqueue's time.
    t.add(taken('q1', F, 5_100, at(5_010, -1)), remove(F, 5_100), taken('q2', G, 5_101, at(5_020)), remove(G, 5_101),
      reply('after-take', 5_110), ...turns('H', 10, 6_000));
    await t.write(sessionId);
  }

  const sends = (rows: readonly SessionHistoryMessage[], text: string) => rows.filter((m) => m.role === 'user' && m.text === text);

  it('each window alone holds the send: waiting in the first, taken in the second', async () => {
    await takenAcrossTheBorder('s-take-windows');
    const { readSessionHistoryRange } = await import('../../src/core/session-history.js');
    const first = await readSessionHistoryRange('s-take-windows', CWD, undefined, 0, WINDOW);
    const second = await readSessionHistoryRange('s-take-windows', CWD, undefined, WINDOW, 2 * WINDOW);
    expect(sends(first!.messages, F).map((m) => m.msgId)).toEqual([`queue-${at(5_010)}`]);
    expect(sends(second!.messages, F).map((m) => m.msgId)).toEqual([`queue-${at(5_010, -1)}`]);
    expect(sends(first!.messages, G).map((m) => m.msgId)).toEqual([`queue-${at(5_020)}`]);
    expect(sends(second!.messages, G).map((m) => m.msgId)).toEqual([`queue-${at(5_020)}`]);
  }, 120_000);

  it('a page that spans both holds it once, where it was taken', async () => {
    await takenAcrossTheBorder('s-take');
    const got = await onePage('s-take');
    expect(got.reachedStart).toBe(true);
    expect(twice(got.messages)).toEqual([]);
    for (const [text, uuid] of [[F, 'q1'], [G, 'q2']] as const) {
      const rows = sends(got.messages, text);
      expect(rows, text).toHaveLength(1);
      expect(rows[0].sourceUuid, text).toBe(`src-${uuid}`);
      expect(rows[0].queued, text).toBeUndefined();
      // After the words written before it was taken, before the reply that saw it.
      const place = got.messages.indexOf(rows[0]);
      expect(got.messages.findIndex((m) => m.msgId === 'r-after-take'), text).toBeGreaterThan(place);
      expect(got.messages.findIndex((m) => m.msgId === 'r-before-take-0'), text).toBeLessThan(place);
    }
    // Every row a parse of the whole file makes is on the page, in its order.
    expect(seen(got.messages)).toEqual(seen(wholeParse('s-take')));
  }, 120_000);

  it.each(PAGE_SIZES)('paged to the start %i turns at a time, it is read once', async (size) => {
    await takenAcrossTheBorder(`s-take-${size}`);
    const got = await pagedToStart(`s-take-${size}`, size);
    expect(got.reachedStart).toBe(true);
    for (const [n, page] of got.pages.entries()) expect(twice(page), `page ${n}`).toEqual([]);
    expect(twice(got.held)).toEqual([]);
    expect(sends(got.held, F)).toHaveLength(1);
    expect(sends(got.held, G)).toHaveLength(1);
    expect(seen(got.held)).toEqual(seen(wholeParse(`s-take-${size}`)));
  }, 120_000);
});

describe('what the rule leaves alone', () => {
  it.each(PAGE_SIZES)('a transcript with nothing written twice is paged as a whole parse reads it (%i turns at a time)', async (size) => {
    await new Transcript().fillTo(2 * WINDOW + 400_000, 'P', 0).write(`s-plain-${size}`);
    const got = await pagedToStart(`s-plain-${size}`, size);
    expect(got.reachedStart).toBe(true);
    expect(ids(got.held)).toEqual(ids(wholeParse(`s-plain-${size}`)));
  }, 120_000);

  it('a message a window\'s start cuts in two stays two rows of one id: the first half is not taken for a repeat', async () => {
    const t = new Transcript().fillTo(WINDOW - 3 * bytes(reply('x', 0)), 'M', 0);
    // One reply written as two lines of one message id; its second line starts the next window.
    const firstHalf = { type: 'assistant', uuid: 'l-cut-1', timestamp: at(8_000), message: { id: 'r-cut', role: 'assistant', content: [{ type: 'text', text: `first half ${'q'.repeat(4 * 40_000)}` }] } };
    const secondHalf = { type: 'assistant', uuid: 'l-cut-2', timestamp: at(8_003), message: { id: 'r-cut', role: 'assistant', content: [{ type: 'text', text: 'second half' }] } };
    t.add(ask('cut', 7_999));
    expect(t.window).toBe(0);
    t.add(firstHalf);
    expect(t.window).toBe(1);
    t.add(secondHalf, ...turns('N', 10, 8_100));
    await t.write('s-cut');
    const got = await onePage('s-cut');
    const halves = got.messages.filter((m) => m.msgId === 'r-cut');
    expect(halves).toHaveLength(2);
    expect(new Set(halves.map((m) => m.timestamp)).size).toBe(2);
    expect(halves.some((m) => m.text?.startsWith('first half'))).toBe(true);
    expect(halves.some((m) => m.text?.includes('second half'))).toBe(true);
  }, 120_000);
});

describe('every join of two reads of a transcript goes through the one rule', () => {
  const ROOT = path.resolve(__dirname, '../..');
  const source = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

  it('the windows of a page, a tail and the page before it, the page a reader adds above what it holds', () => {
    // A new line that lays a window's rows above the rows read so far must take them through the rule.
    const joins = source('src/core/session-history-pages.ts').split('\n')
      .filter((l) => /\bcollected\s*=(?!=)(?!\s*\[\];)/.test(l) && !/^\s*(let|const)\b/.test(l));
    expect(joins.length).toBeGreaterThan(0);
    for (const l of joins) expect(l.trim()).toMatch(/olderNotHeld\(/);
    expect(source('src/core/sessions/open-history-read.ts')).toContain('olderNotHeld(page.messages, history.messages)');
    const merge = source('web/src/hooks/history-merge.ts');
    const prepend = merge.slice(merge.indexOf('export function prependOlderPage'));
    expect(prepend.slice(0, prepend.indexOf('\n}\n'))).toContain('olderNotHeld(page, held)');
  });

  it('nobody builds a row\'s identity by hand: a second key would drift from the one the joins read', () => {
    const made: string[] = [];
    const walk = (dir: string): void => {
      for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
        const rel = `${dir}/${e.name}`;
        if (e.isDirectory()) { if (e.name !== 'node_modules' && e.name !== 'dist') walk(rel); continue; }
        if (!/\.tsx?$/.test(e.name)) continue;
        const text = source(rel);
        if (/msgId\s*\}\s*\|\s*\$\{[^}\n]*timestamp/.test(text) || /msgId\s*\+\s*['"`]\|['"`]\s*\+[^\n]*timestamp/.test(text)) made.push(rel);
      }
    };
    walk('src');
    walk('web/src');
    expect(made).toEqual(['src/core/history-same-send.ts']);
  });
});
