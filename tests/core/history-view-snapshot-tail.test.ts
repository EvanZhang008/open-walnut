/**
 * A transcript that moved with no row changed writes no view file (src/core/history-view-tail.ts).
 *
 * 2026-12-22: every start of the live server wrote again the views of sessions at rest (part of 88
 * writes, 96 MB in ten minutes). Claude Code appends about 0.9 KB of bookkeeping to a transcript
 * when its process ends, after the turn's view was kept, and the view's text then differed at its last row, at its top and in its `total`. Pinned here with the
 * daemon's own builder over a made-up transcript of real size: the file stays, its `.meta` moves,
 * and a reader gets the view exactly as it was saved. A real change is written as before.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { createMockConstants } from '../helpers/mock-constants.js';

vi.mock('../../src/constants.js', () => createMockConstants());

import { WALNUT_HOME, HISTORY_CACHE_DIR } from '../../src/constants.js';
import {
  _resetHistoryViewsForTesting, flushHistoryViews, readHistoryView, saveHistoryView, type HistoryViewSnapshot,
} from '../../src/core/history-view-snapshot.js';
import { VIEW_TAIL_MAX_CHARS } from '../../src/core/history-view-tail.js';
import type { SessionHistoryMessage } from '../../src/core/session-history.js';
import { buildReadyView, READY_MAX_JSON_BYTES, type ReadyAnswer } from '../../src/providers/history-ready-core.js';

const viewsDir = path.join(HISTORY_CACHE_DIR as string, 'views');
const file = (sid: string) => path.join(viewsDir, `${sid}.json`);
/** A rewrite is a rename: a new inode. */
const inode = (sid: string) => fs.statSync(file(sid)).ino;
const onDisk = (sid: string) => JSON.parse(fs.readFileSync(file(sid), 'utf-8')) as HistoryViewSnapshot;
const meta = (sid: string) => JSON.parse(fs.readFileSync(path.join(viewsDir, `${sid}.meta`), 'utf-8')) as { readyKey?: string; contentAt?: number; tail?: { rows: number; total: number } };

beforeEach(async () => { await fsp.mkdir(WALNUT_HOME as string, { recursive: true }); _resetHistoryViewsForTesting(); });
afterEach(async () => { _resetHistoryViewsForTesting(); await fsp.rm(WALNUT_HOME as string, { recursive: true, force: true }); });

/** Words that do not repeat from line to line, the same on every run. */
function words(seed: number, chars: number): string {
  let x = (seed + 1) * 2654435761 % 4294967296;
  let out = '';
  while (out.length < chars) { x = (x * 1664525 + 1013904223) % 4294967296; out += `${x.toString(36)} `; }
  return out.slice(0, chars);
}

/** A made-up transcript: `turns` turns of `tools` tool calls each. */
function writeTranscript(turns: number, tools: number, resultChars = 2_500): string {
  const lines: string[] = [];
  let parentUuid: string | null = null;
  let n = 0;
  const line = (fields: Record<string, unknown>) => {
    const uuid = `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
    lines.push(JSON.stringify({ parentUuid, isSidechain: false, uuid, timestamp: new Date(1_790_000_000_000 + n * 1_500).toISOString(), sessionId: 's', cwd: '/w', version: '2.0', ...fields }));
    parentUuid = uuid;
  };
  const usage = { input_tokens: 1, output_tokens: 1 };
  for (let t = 0; t < turns; t++) {
    line({ type: 'user', message: { role: 'user', content: `question ${t} ${words(n, 200)}` } });
    for (let k = 0; k < tools; k++) {
      const id = `toolu_${t}_${k}`;
      line({ type: 'assistant', message: { id: `msg_${t}_${k}`, role: 'assistant', model: 'm', content: [{ type: 'tool_use', id, name: 'Bash', input: { command: `echo ${words(n, 150)}` } }], usage } });
      line({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: words(n, resultChars) }] } });
    }
    line({ type: 'assistant', message: { id: `msg_${t}_end`, role: 'assistant', model: 'm', stop_reason: 'end_turn', content: [{ type: 'text', text: `answer ${t} ${words(n, 900)}` }], usage } });
  }
  const at = path.join(WALNUT_HOME as string, 'transcript.jsonl');
  fs.writeFileSync(at, `${lines.join('\n')}\n`);
  return at;
}

/** What Claude Code writes when its process ends (measured on 2.x: these three lines, about 0.9 KB). */
const exitLines = (cost: number): string => [
  { type: 'last-prompt', lastPrompt: words(cost, 120), sessionId: 's' },
  { type: 'api-request-route', sessionId: 's', route: words(cost + 1, 300) },
  { type: 'cost-state', sessionId: 's', totalCostUSD: cost, modelUsage: words(cost + 2, 300) },
].map((l) => `${JSON.stringify(l)}\n`).join('');

/** The daemon's ready view of the transcript now, as history-ready-view.ts keeps it. */
async function readyView(transcript: string): Promise<Omit<HistoryViewSnapshot, 'savedAt' | 'contentAt'> & { jsonBytes: number }> {
  const st = fs.statSync(transcript);
  const built = await buildReadyView({ path: transcript, size: st.size, mtimeMs: st.mtimeMs, key: `k|${st.size}`, cutsKey: '', turns: 10, rows: 400, stageBytes: [] });
  expect(built.status).toBe('ready');
  const a = built as ReadyAnswer;
  return {
    messages: JSON.parse(zlib.gunzipSync(Buffer.from(a.rowsGz, 'base64')).toString('utf8')) as SessionHistoryMessage[],
    total: a.total, windowed: a.windowed, readyKey: a.key, origin: 'ready', jsonBytes: a.jsonBytes,
  };
}

let clock = 1_000;
async function keep(sid: string, view: Omit<HistoryViewSnapshot, 'savedAt' | 'contentAt'>): Promise<void> {
  const { messages, total, windowed, readyKey, origin, forkBoundaryIndex } = view;
  expect(saveHistoryView(sid, { messages, total, windowed, readyKey, origin, forkBoundaryIndex }, { generation: 0, at: clock += 1_000 })).toBe(true);
  await flushHistoryViews();
}
const shown = (v: Pick<HistoryViewSnapshot, 'messages' | 'total' | 'windowed' | 'readyKey'> | null) => v && { messages: v.messages, total: v.total, windowed: v.windowed, readyKey: v.readyKey };

describe('a transcript that moved with no row changed', () => {
  it.each([
    ['tool work, its turns whole', 60, 25],
    ['short turns, the window full of rows', 300, 1],
    ['long turns, the view at its size cap', 30, 90],
  ])('writes no view, across a restart and in one process: %s', async (_name, turns, tools) => {
    const transcript = writeTranscript(turns, tools);
    await keep('s1', await readyView(transcript));
    const first = inode('s1');
    const bytes = fs.statSync(file('s1')).size;
    let moved = 0;
    for (let i = 1; i <= 8; i++) {
      fs.appendFileSync(transcript, exitLines(i));
      if (i % 2) _resetHistoryViewsForTesting(); // a restart: only the files are left
      const next = await readyView(transcript);
      if (JSON.stringify(next.messages) !== JSON.stringify(onDisk('s1').messages)) moved++;
      await keep('s1', next);
      expect(inode('s1')).toBe(first);
      expect(meta('s1').readyKey).toBe(next.readyKey);
      _resetHistoryViewsForTesting();
      // A reader of the files gets what was saved, top row, total and bookkeeping included.
      expect(shown(await readHistoryView('s1'))).toEqual(shown(next));
      expect(fs.statSync(path.join(viewsDir, 's1.meta')).size).toBeLessThan(bytes / 10);
    }
    // Each of those answers really differed from the file: what an unchanged text would hide.
    expect(moved).toBe(8);
  });

  it('covers a view whose top rows left the window', async () => {
    const transcript = writeTranscript(300, 1);
    const before = await readyView(transcript);
    await keep('s1', before);
    for (let i = 1; i <= 8; i++) fs.appendFileSync(transcript, exitLines(i));
    const after = await readyView(transcript);
    expect(after.messages.length).toBeLessThan(before.messages.length);
    expect(after.total).toBeLessThan(before.total);
    const first = inode('s1');
    await keep('s1', after);
    expect(inode('s1')).toBe(first);
    expect(meta('s1').tail).toMatchObject({ rows: after.messages.length, total: after.total });
  });

  it('the size-capped shape above is at the cap', async () => {
    expect((await readyView(writeTranscript(30, 90))).jsonBytes).toBeGreaterThan(READY_MAX_JSON_BYTES * 0.95);
  });
});

const row = (id: string, more: Partial<SessionHistoryMessage> = {}): SessionHistoryMessage => ({ role: 'assistant', text: `text ${id}`, timestamp: '', msgId: id, ...more });
const view = (messages: SessionHistoryMessage[], more: Partial<HistoryViewSnapshot> = {}) => ({ messages, total: messages.length, windowed: true, ...more });

describe('the id of a send, which only the process that made the send knows', () => {
  it('lost at a restart: nothing is written and the file keeps it', async () => {
    await keep('s1', view([row('a', { role: 'user', walnutMessageId: 'qm-1' }), row('b')]));
    const first = inode('s1');
    _resetHistoryViewsForTesting();
    await keep('s1', view([row('a', { role: 'user' }), row('b')]));
    expect(inode('s1')).toBe(first);
    _resetHistoryViewsForTesting();
    expect((await readHistoryView('s1'))!.messages[0]!.walnutMessageId).toBe('qm-1');
  });

  it('known now and not in the file, or another one: written', async () => {
    await keep('s1', view([row('a', { role: 'user' }), row('b')]));
    await keep('s1', view([row('a', { role: 'user', walnutMessageId: 'qm-1' }), row('b')]));
    expect(onDisk('s1').messages[0]!.walnutMessageId).toBe('qm-1');
    await keep('s1', view([row('a', { role: 'user', walnutMessageId: 'qm-2' }), row('b')]));
    expect(onDisk('s1').messages[0]!.walnutMessageId).toBe('qm-2');
  });
});

describe('a real change is written', () => {
  const kept = () => view([row('a'), row('b'), row('c')]);
  it.each<[string, () => Parameters<typeof keep>[1]]>([
    ['a new row', () => view([row('a'), row('b'), row('c'), row('d')])],
    ['the last row grew', () => view([row('a'), row('b'), row('c', { text: 'text c and more' })])],
    ['an earlier row learned its agent ended', () => view([row('a'), row('b', { unsettled: true }), row('c')])],
    ['an earlier row\'s bookkeeping', () => view([row('a'), row('b', { asides: [{ who: 'engine', kind: 'lines', text: 'x' }] }), row('c')])],
    ['the last row is gone', () => view([row('a'), row('b')])],
    ['a view that is the whole conversation, with fewer rows', () => view([row('b'), row('c')], { windowed: undefined })],
    ['rows left the top of a view that holds an index into them', () => view([row('b'), row('c')], { forkBoundaryIndex: 1 })],
    ['bookkeeping too large for a .meta', () => view([row('a'), row('b'), row('c', { asides: [{ who: 'engine', kind: 'lines', text: 'x'.repeat(VIEW_TAIL_MAX_CHARS) }] })])],
  ])('%s', async (_name, next) => {
    for (const restart of [false, true]) {
      _resetHistoryViewsForTesting();
      await keep('s1', kept());
      const first = inode('s1');
      if (restart) _resetHistoryViewsForTesting();
      const changed = next();
      await keep('s1', changed);
      expect(inode('s1')).not.toBe(first);
      expect(onDisk('s1').messages).toEqual(changed.messages);
      expect(meta('s1').tail).toBeUndefined();
      await fsp.rm(viewsDir, { recursive: true, force: true }); // force: the prune a reset lets start may take a file away meanwhile
    }
  });

  it('after a save that moved only the .meta, the next real change is written whole and the tail is gone', async () => {
    await keep('s1', kept());
    await keep('s1', view([row('b'), row('c', { asides: [{ who: 'engine', kind: 'lines', text: 'x', after: true }] })]));
    expect(meta('s1').tail).toMatchObject({ rows: 2, total: 2 });
    // The rows the file holds, as they were: no tail stays behind.
    await keep('s1', kept());
    expect(meta('s1').tail).toBeUndefined();
    await keep('s1', view([row('b'), row('c'), row('d')]));
    _resetHistoryViewsForTesting();
    expect((await readHistoryView('s1'))!.messages.map((m) => m.msgId)).toEqual(['b', 'c', 'd']);
  });
});

describe('older and newer Walnut on the same files', () => {
  it('a file keeps the fields an older Walnut reads, and a .meta it wrote has no tail and is taken as it is', async () => {
    await keep('s1', view([row('a'), row('b')], { readyKey: 'k1', origin: 'ready' }));
    await keep('s1', view([row('b')], { readyKey: 'k2', origin: 'ready' }));
    // An older reader takes the view file alone: every row it had, valid.
    expect(onDisk('s1')).toMatchObject({ total: 2, windowed: true, readyKey: 'k1' });
    expect(onDisk('s1').messages.map((m) => m.msgId)).toEqual(['a', 'b']);
    // An older writer's `.meta` over the same file (its rows are the file's).
    const { tail: _tail, ...older } = meta('s1');
    fs.writeFileSync(path.join(viewsDir, 's1.meta'), JSON.stringify(older));
    _resetHistoryViewsForTesting();
    expect((await readHistoryView('s1'))!.messages.map((m) => m.msgId)).toEqual(['a', 'b']);
  });

  it('a broken tail is no tail', async () => {
    await keep('s1', view([row('a'), row('b')]));
    for (const tail of [{ rows: 0, total: 1 }, { rows: 'x', total: 1 }, { rows: 1 }, 7]) {
      fs.writeFileSync(path.join(viewsDir, 's1.meta'), JSON.stringify({ ...meta('s1'), tail }));
      _resetHistoryViewsForTesting();
      expect((await readHistoryView('s1'))!.messages).toHaveLength(2);
    }
  });
});
