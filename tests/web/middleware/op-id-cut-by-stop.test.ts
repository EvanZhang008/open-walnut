/**
 * A write with an op id still running when its server stops (a handover's stop past its 1 s settle, a
 * bail) is marked `cut` on the way out (ledger.ts markOpsCutByStop), so the next server refuses a
 * resend of that id instead of running it again: the first run may have applied in part. Against the
 * REAL applied-ops ledger (a temp sqlite file, reopened as a new process would) and a real HTTP server.
 * The real handover with two server processes: tests/e2e/op-id-cut-by-restart-e2e.test.ts.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll } from 'vitest';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { opIdMiddleware } from '../../../src/web/middleware/op-id.js';
import { _setLedgerFileForTesting, cutMarksTraceLine, lookupApplied, markOpsCutByStop, noteOwnStart, noteStartUnanswered, recordApplied, reserveJournaled, reserveOp, LOCAL_HOST } from '../../../src/core/offline-merge/ledger.js';
import { resumeLeaderClocks, stopLeaderClocks } from '../../../src/lib/leader-clocks.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-op-cut-'));
const HOME = '/data/walnut-marina';

let applied: string[] = [];
/** The handler applied its change and now waits (its answer not sent): the write a stop cuts. */
let release: (() => void) | null = null;
let hold = false;
let server: Server;
let base = '';
let file = '';

function app(): express.Express {
  const a = express();
  a.use(express.json());
  a.use('/api', opIdMiddleware({ home: HOME }));
  a.post('/api/tasks', async (req, res) => {
    applied.push((req.body as { title: string }).title);
    if (hold) await new Promise<void>((r) => { release = r; });
    res.status(201).json({ ok: true, n: applied.length });
  });
  return a;
}

async function listen(): Promise<void> {
  server = app().listen(0, '127.0.0.1');
  await new Promise<void>((r) => server.once('listening', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function stopServer(): Promise<void> {
  server.closeAllConnections?.();
  await new Promise<void>((r) => server.close(() => r()));
}

function post(opId: string, title: string, signal?: AbortSignal): Promise<Response> {
  return fetch(`${base}/api/tasks`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-walnut-op-id': opId }, body: JSON.stringify({ title }), signal });
}

async function until(cond: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 10));
  }
}

beforeEach(() => {
  file = path.join(tmp, `ledger-${Math.random().toString(16).slice(2)}.sqlite`);
  _setLedgerFileForTesting(file);
  applied = [];
  hold = false;
  release = null;
});

afterEach(async () => {
  const r = release as (() => void) | null;
  release = null;
  r?.();
  if (server?.listening) await stopServer();
});

afterAll(() => {
  _setLedgerFileForTesting(null);
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('a write cut by its server\'s stop', () => {
  it('is marked cut on the way out; on the next server a resend with its op id is refused 409 op_cut_by_restart, every time, and never runs again', async () => {
    await listen();
    hold = true;
    const ac = new AbortController();
    const first = post('op-cut-1', 'Water the beds', ac.signal).catch((e: unknown) => e);
    await until(() => release !== null);
    expect(applied).toEqual(['Water the beds']);
    // The stop: the client's connection is cut, the handler never answers, the process ends.
    ac.abort();
    await first;
    await stopServer();
    expect(markOpsCutByStop().marked).toBe(1);
    // The next server: the same ledger file, opened by a new process (nothing of the old one's memory).
    release = null;
    _setLedgerFileForTesting(file);
    hold = false;
    await listen();
    for (let i = 0; i < 2; i++) {
      const again = await post('op-cut-1', 'Water the beds');
      expect(again.status).toBe(409);
      expect(again.headers.get('x-walnut-op-replayed')).toBe('1');
      const body = await again.json() as { error: { code: string; message: string } };
      expect(body.error.code).toBe('op_cut_by_restart');
      expect(body.error.message).toMatch(/still running when Walnut restarted/);
    }
    expect(applied).toEqual(['Water the beds']);
    // A new action (a new op id) runs as usual.
    expect((await post('op-cut-2', 'Water the beds, again')).status).toBe(201);
    expect(applied).toHaveLength(2);
  });

  it('a write that finished before the stop is not marked: its resend is answered its first answer', async () => {
    await listen();
    expect((await post('op-done-1', 'Quarterly report')).status).toBe(201);
    await stopServer();
    expect(markOpsCutByStop().marked).toBe(0);
    _setLedgerFileForTesting(file);
    await listen();
    const again = await post('op-done-1', 'Quarterly report');
    expect(again.status).toBe(201);
    expect(again.headers.get('x-walnut-op-replayed')).toBe('1');
    expect(await again.json()).toEqual({ ok: true, n: 1 });
    expect(applied).toEqual(['Quarterly report']);
  });

  it('a running write is marked once: a second mark finds its row and changes nothing', () => {
    const key = { hostKey: LOCAL_HOST, home: HOME, opId: 'op-raced', rev: 1 };
    const held = reserveOp(key, { route: 'POST /api/tasks' });
    expect(held.owner).toBe(true);
    expect(markOpsCutByStop().marked).toBe(1);
    expect(lookupApplied(key)?.outcome).toBe('cut');
    // A second mark (another exit listener) changes nothing.
    expect(markOpsCutByStop().marked).toBe(0);
    if (held.owner) held.finish(null);
  });

  it('a start this companion makes itself names the session it makes, until it is known to be a message or the primary\'s', () => {
    const key = (opId: string) => ({ hostKey: LOCAL_HOST, home: HOME, opId, rev: 1 });
    const start = { taskId: 'bed-1', sid: 'sid-1' };
    for (const id of ['op-start', 'op-message']) { reserveOp(key(id), { route: 'POST /api/v1/sessions' }); noteOwnStart(id, start); }
    noteOwnStart('op-message', null);
    markOpsCutByStop();
    expect(lookupApplied(key('op-start'))).toMatchObject({ outcome: 'cut', route: 'POST /api/v1/sessions', taskId: 'bed-1', startSid: 'sid-1' });
    expect(lookupApplied(key('op-message'))?.startSid).toBeUndefined();
  });

  it('a start whose cut named nothing is named once it is made from the book; a finished write and another start keep their rows', () => {
    const key = (opId: string) => ({ hostKey: LOCAL_HOST, home: HOME, opId, rev: 1 });
    reserveOp(key('op-bare'), { route: 'POST /api/v1/sessions' });
    markOpsCutByStop();
    expect(lookupApplied(key('op-bare'))?.startSid).toBeUndefined();
    recordApplied(key('op-done'), { outcome: 'applied', source: 'http' });
    for (const id of ['op-bare', 'op-done', 'op-new']) noteStartUnanswered(HOME, id, { taskId: 'bed-1', sid: 'sid-1' });
    noteStartUnanswered(HOME, 'op-new', { taskId: 'bed-2', sid: 'sid-2' });
    expect(lookupApplied(key('op-bare'))).toMatchObject({ outcome: 'cut', route: 'POST /api/v1/sessions', taskId: 'bed-1', startSid: 'sid-1' });
    expect(lookupApplied(key('op-done'))).toMatchObject({ outcome: 'applied' });
    expect(lookupApplied(key('op-new'))).toMatchObject({ outcome: 'cut', taskId: 'bed-1', startSid: 'sid-1' });
  });

  it('is marked also after the stop stopped the home\'s clocks (a handover\'s quiesce does, web/handover/quiesce.ts)', () => {
    const key = { hostKey: LOCAL_HOST, home: HOME, opId: 'op-quiesced', rev: 1 };
    const held = reserveOp(key, { route: 'POST /api/tasks' });
    stopLeaderClocks();
    try {
      expect(markOpsCutByStop().marked).toBe(1);
      expect(lookupApplied(key)?.outcome).toBe('cut');
    } finally {
      resumeLeaderClocks();
      if (held.owner) held.finish(null);
    }
  });

  it('a write whose id the orphan timer freed (its client gone) is still marked while its handler runs; once it ends, it is not', () => {
    const key = { hostKey: LOCAL_HOST, home: HOME, opId: 'op-orphaned', rev: 1 };
    const held = reserveOp(key, { route: 'POST /api/tasks' });
    if (!held.owner) throw new Error('expected the owner');
    held.release();
    // Freed: a copy may run now.
    const copy = reserveOp(key);
    expect(copy.owner).toBe(true);
    if (copy.owner) copy.finish(null);
    expect(markOpsCutByStop().marked).toBe(1);
    expect(lookupApplied(key)?.outcome).toBe('cut');
    const other = { hostKey: LOCAL_HOST, home: HOME, opId: 'op-orphaned-ended', rev: 1 };
    const ended = reserveOp(other, { route: 'POST /api/tasks' });
    if (!ended.owner) throw new Error('expected the owner');
    ended.release();
    ended.finish(null);
    expect(markOpsCutByStop().marked).toBe(0);
    expect(lookupApplied(other)).toBeNull();
  });

  it('a mark the ledger file cannot take is counted as not kept, and the exit trace says a resend may run it again', () => {
    // A ledger file that cannot be opened (its folder would be under a plain file): rows go to memory only.
    const blocker = path.join(tmp, 'not-a-folder');
    fs.writeFileSync(blocker, 'x');
    _setLedgerFileForTesting(path.join(blocker, 'ledger.sqlite'));
    const held = reserveOp({ hostKey: LOCAL_HOST, home: HOME, opId: 'op-not-kept', rev: 1 }, { route: 'POST /api/tasks' });
    try {
      const marks = markOpsCutByStop();
      expect(marks).toEqual({ marked: 0, notKept: 1 });
      expect(cutMarksTraceLine(marks)).toMatch(/could not be marked in the ledger file .*may run it again/);
      expect(cutMarksTraceLine({ marked: 0, notKept: 0 })).toBeNull();
      expect(cutMarksTraceLine({ marked: 2, notKept: 0 })).toMatch(/^2 write\(s\) .* marked cut/);
    } finally {
      if (held.owner) held.finish(null);
    }
  });

  it('the test hook that holds an answer is read once at load: an env set later never holds a write', async () => {
    await listen();
    const before = process.env.WALNUT_TEST_HOLD_ANSWERS;
    process.env.WALNUT_TEST_HOLD_ANSWERS = '1';
    try {
      // A hold longer than the test's own timeout: a write the hook held would fail the test by timing out.
      const r = await fetch(`${base}/api/tasks`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-walnut-op-id': 'op-no-hold', 'x-walnut-test-hold-answer-ms': '120000' },
        body: JSON.stringify({ title: 'Answered at once' }),
      });
      expect(r.status).toBe(201);
    } finally {
      if (before === undefined) delete process.env.WALNUT_TEST_HOLD_ANSWERS; else process.env.WALNUT_TEST_HOLD_ANSWERS = before;
    }
  });

  it('a host drain\'s reservation (no route) is never marked: the drain records only after it applied, and acks the record only then', () => {
    const key = { hostKey: 'old-box', home: HOME, opId: 'op-drain', rev: 1 };
    const held = reserveJournaled(key);
    expect(held.owner).toBe(true);
    expect(markOpsCutByStop().marked).toBe(0);
    expect(lookupApplied(key)).toBeNull();
    if (held.owner) held.finish(null);
  });
});
