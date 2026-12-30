/**
 * The transcript file a switch or a move writes (engine-switch-io.ts writeTaskTranscript): a session
 * too large to read whole is written window by window, and whatever the file lacks is named, in it
 * and to the new session. The reads are stubbed; every conversation is made up.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const edges = vi.hoisted(() => ({
  whole: {} as Record<string, { messages: unknown[]; windowed?: boolean; sourceAvailable?: boolean } | Error>,
  /** A send queued at the end of one window and taken in the next, as each window's parse gives it. */
  sentAcross: false,
  /** A session's file as windows of made-up turns: its size, and which windows cannot be read. */
  size: 0,
  broken: (_start: number): boolean => false,
  reads: [] as Array<[number, number]>,
  written: [] as Array<{ host: string; path: string; content: string }>,
}));
vi.mock('../../../src/core/sessions/session-lifecycle.js', () => ({
  readProviderSessionHistory: async (sid: string) => {
    const w = edges.whole[sid];
    if (w instanceof Error) throw w;
    return { windowed: false, sourceAvailable: true, ...w };
  },
}));
vi.mock('../../../src/core/session-history.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/session-history.js')>()),
  readSessionHistoryRange: async (_sid: string, _cwd: string, _host: string, start: number, end: number) => {
    if (start >= edges.size) return { messages: [], fileSize: edges.size };
    edges.reads.push([start, end]);
    if (edges.broken(start)) return null;
    const sent = (ms: number) => ({ role: 'user', text: 'BRAVO', msgId: `queue-2026-12-01T00:00:00.00${ms}Z`, timestamp: `2026-12-01T00:00:00.00${ms}Z` });
    const messages = [{ role: 'user', text: `ASKED-AT-${start};`, timestamp: 't' }, { role: 'assistant', text: 'answered', timestamp: 't' }];
    return { messages: edges.sentAcross ? [...messages, sent(start === 0 ? 3 : 1)] : messages, fileSize: edges.size };
  },
}));
vi.mock('../../../src/core/transfer/transfer.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/transfer/transfer.js')>()),
  writeTargetFile: async (host: string, path: string, content: string) => { edges.written.push({ host, path, content }); },
}));

import { writeTaskTranscript } from '../../../src/core/sessions/engine-switch-io.js';

const MB = 1024 * 1024;
const task = { id: 'task-1', title: 'Marina parser' } as never;
const row = (sid: string, at = '2026-12-01') => ({ claudeSessionId: sid, startedAt: at, host: 'devbox', cwd: '/work/marina', engine: 'claude' }) as never;
const said = (text: string) => ({ messages: [{ role: 'user', text, timestamp: 't' }] });
const write = async (...rows: never[]) => ({ ...(await writeTaskTranscript(task, rows, 'otherbox', 'es-1'))!, content: edges.written.at(-1)!.content });

beforeEach(() => { edges.whole = {}; edges.size = 0; edges.broken = () => false; edges.reads = []; edges.written = []; edges.sentAcross = false; });

describe('the transcript file of a task', () => {
  it('has no gaps when every session was read whole', async () => {
    edges.whole = { a: said('FIRST SESSION'), b: said('SECOND SESSION') };
    const out = await write(row('b', '2026-12-02'), row('a'));
    expect(out.gaps).toEqual([]);
    expect(out.content.indexOf('FIRST SESSION')).toBeLessThan(out.content.indexOf('SECOND SESSION'));
    expect(out.content).not.toContain('Not the whole conversation');
  });

  it('holds a session too large to read whole from its first line, in order', async () => {
    edges.whole = { a: { ...said('THE TAIL'), windowed: true } };
    edges.size = 41 * MB;
    const out = await write(row('a'));
    expect(out.gaps).toEqual([]);
    const starts = [...out.content.matchAll(/ASKED-AT-(\d+);/g)].map((m) => Number(m[1]));
    expect(starts[0]).toBe(0);
    expect(starts).toEqual([...starts].sort((x, y) => x - y));
    // Laid end to end: no byte of the file is left out or read twice.
    const tiles = [...edges.reads].sort((x, y) => x[0] - y[0]);
    expect(tiles[0][0]).toBe(0);
    expect(tiles.at(-1)![1]).toBe(edges.size);
    for (let i = 1; i < tiles.length; i++) expect(tiles[i][0]).toBe(tiles[i - 1][1]);
    expect(out.content).toContain(`Turns: ${starts.length}.`);
  });

  it('names what it left out, and where the whole of it is, when a part cannot be read', async () => {
    edges.whole = { a: { ...said('THE TAIL'), windowed: true }, b: said('LATER') };
    edges.size = 40 * MB;
    edges.broken = (start) => start < 20 * MB;
    const out = await write(row('a'), row('b', '2026-12-02'));
    expect(out.gaps).toHaveLength(1);
    expect(out.gaps[0]).toMatch(/^of session 1 of 2 \(Claude\), the oldest 21 MB of 42 MB were left out; the whole of it is at .*a\.jsonl \(on devbox\)$/);
    expect(out.content).toContain('Not the whole conversation: the oldest 21 MB of 42 MB were left out');
    expect(out.content).not.toContain('ASKED-AT-0;');
  });

  it('holds a message once that was queued in one window and taken in the next', async () => {
    edges.whole = { a: { ...said('THE TAIL'), windowed: true } };
    edges.size = 8 * MB;
    edges.sentAcross = true;
    const out = await write(row('a'));
    expect(edges.reads).toHaveLength(2);
    expect(out.content.match(/BRAVO/g)).toHaveLength(1);
  });

  it('names a session whose record is gone, and not one that never ran a turn', async () => {
    const gone = { messages: [], sourceAvailable: false };
    edges.whole = { a: gone, b: gone, c: said('LATER') };
    const ran = { ...(row('a') as object), firstTurnAt: '2026-12-01T00:00:00.000Z' } as never;
    const out = await write(ran, row('b', '2026-12-02'), row('c', '2026-12-03'));
    expect(out.gaps).toEqual(['of session 1 of 3 (Claude), nothing is there, for its own record is gone']);
  });

  it('names a session that is only its tail, and one that could not be read at all', async () => {
    edges.whole = { a: { ...said('THE TAIL'), windowed: true }, b: new Error('the host dropped the connection'), c: said('LATER') };
    const out = await write(row('a'), row('b', '2026-12-02'), row('c', '2026-12-03'));
    expect(out.gaps).toHaveLength(2);
    expect(out.gaps[0]).toMatch(/session 1 of 3 .*only its newest part is there/);
    expect(out.gaps[1]).toMatch(/session 2 of 3 .*nothing could be read; it is at .*b\.jsonl \(on devbox\)/);
    expect(out.content).toContain('THE TAIL');
  });
});
