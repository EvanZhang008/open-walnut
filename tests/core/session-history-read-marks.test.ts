/**
 * The steps of one history read on its line (history-read-marks.ts): after a host restart the
 * first reads of open chats waited 14 s and more before their window read began, and the line
 * could not say where. Each step's ms from the read's entry is on the window read's line, with
 * the step that waited longest, and a read of the same key that joined it with its wait.
 *
 * The clock is the test's own, moved inside each step by the doubles (the stat, the find, the
 * disk cache, the session row, the window's bytes), so a mark taken before its step ends reads
 * wrong, and no test sleeps.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createMockConstants } from '../helpers/mock-constants.js';
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js';

vi.mock('../../src/constants.js', () => createMockConstants());
const clock = vi.hoisted(() => ({
  t: 1_000,
  /** ms the next stat takes (then 0), the find, the disk cache read, the session row read, a window's bytes. */
  statMs: 0, findMs: 0, diskMs: 0, rowMs: 0, rangeMs: 0,
  findDirs: 0,
  statGate: undefined as Promise<void> | undefined,
  statEntered: undefined as (() => void) | undefined,
}));
vi.mock('../../src/core/daemon-file-reader.js', () => {
  const actual = mockLocalDaemonReader();
  class Reader extends actual.DaemonFileReader {
    async stat(p: string) {
      clock.statEntered?.();
      clock.statEntered = undefined;
      const gate = clock.statGate;
      clock.statGate = undefined;
      if (gate) await gate;
      clock.t += clock.statMs;
      clock.statMs = 0;
      return super.stat(p);
    }
    // As the real reader: one find per root, counting the folders each read.
    async findSessionPath(sessionId: string, _timeoutMs?: number, walked?: { roots: number; dirs?: number }) {
      clock.t += clock.findMs;
      if (walked) { walked.roots += 1; walked.dirs = (walked.dirs ?? 0) + clock.findDirs; }
      return super.findSessionPath(sessionId);
    }
    async readFileRangeBuffer(remotePath: string, start: number) {
      clock.t += clock.rangeMs;
      return super.readFileRangeBuffer(remotePath, start);
    }
  }
  return { ...actual, DaemonFileReader: Reader };
});
vi.mock('../../src/core/history-disk-cache.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/core/history-disk-cache.js')>();
  return { ...actual, readHistoryCache: async (sid: string) => { clock.t += clock.diskMs; return actual.readHistoryCache(sid); } };
});
vi.mock('../../src/core/session-tracker.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/core/session-tracker.js')>();
  return { ...actual, getSessionByClaudeId: async (sid: string) => { clock.t += clock.rowMs; return actual.getSessionByClaudeId(sid); } };
});

import { CLAUDE_HOME } from '../../src/constants.js';
import { encodeProjectPath, readSessionHistory, _resetHistoryCacheForTesting, _settleHistoryWarmupsForTesting } from '../../src/core/session-history.js';
import { _setReadMarksClockForTesting } from '../../src/core/history-read-marks.js';
import { log } from '../../src/logging/index.js';

const tmpBase = CLAUDE_HOME as string;
const CWD = '/tmp/read-marks-test-project';
const WINDOW = { skipSubagents: true, maxColdReadBytes: 4096 };

async function writeTranscript(sessionId: string, projectDir = encodeProjectPath(CWD)): Promise<void> {
  const p = path.join(tmpBase, 'projects', projectDir, `${sessionId}.jsonl`);
  await fsp.mkdir(path.dirname(p), { recursive: true });
  const lines: unknown[] = [];
  for (let i = 0; i < 60; i++) {
    lines.push({ type: 'user', uuid: `u-${i}`, timestamp: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(), message: { role: 'user', content: `question ${i} ${'x'.repeat(200)}` } });
    lines.push({ type: 'assistant', uuid: `a-${i}`, timestamp: new Date(Date.UTC(2026, 0, 1, 0, i, 30)).toISOString(), message: { role: 'assistant', id: `msg_${i}`, content: [{ type: 'text', text: `answer ${i} ${'y'.repeat(200)}` }] } });
  }
  await fsp.writeFile(p, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
}

function windowLines(spy: { mock: { calls: unknown[][] } }): Array<Record<string, unknown>> {
  return spy.mock.calls.filter((c) => c[0] === 'history cold read bounded to tail window').map((c) => c[1] as Record<string, unknown>);
}

beforeEach(async () => {
  await fsp.rm(tmpBase, { recursive: true, force: true });
  await fsp.mkdir(tmpBase, { recursive: true });
  _resetHistoryCacheForTesting();
  Object.assign(clock, { t: 1_000, statMs: 0, findMs: 0, diskMs: 0, rowMs: 0, rangeMs: 0, findDirs: 0, statGate: undefined, statEntered: undefined });
  _setReadMarksClockForTesting(() => clock.t);
});

afterEach(async () => {
  await _settleHistoryWarmupsForTesting();
  _setReadMarksClockForTesting(null);
  await fsp.rm(tmpBase, { recursive: true, force: true }).catch(() => {});
  vi.restoreAllMocks();
});

describe('history read marks', () => {
  it('names a slow stat as the largest gap, and marks each step where it ends', async () => {
    const sid = 'marks-slow-stat';
    await writeTranscript(sid);
    const info = vi.spyOn(log.session, 'info');
    Object.assign(clock, { statMs: 13_900, diskMs: 7, rowMs: 11, rangeMs: 109 });

    const messages = await readSessionHistory(sid, CWD, undefined, undefined, WINDOW);

    expect(messages.length).toBeGreaterThan(0);
    const lines = windowLines(info);
    expect(lines).toHaveLength(1);
    const line = lines[0]!;
    expect(line.largestGap).toBe('stat');
    expect(line.largestGapMs).toBe(13_900);
    const marks = line.marks as Record<string, number>;
    // Every step up to the read's return, in the order the read passed them.
    expect(Object.keys(marks)).toEqual(['import', 'stat', 'locate', 'diskCache', 'rewinds', 'windowStart', 'windowDone', 'cached']);
    expect(marks.stat).toBe(13_900);
    expect(marks.locate).toBe(13_900);
    // Each step's own time lands on its own mark: a mark taken before its step would read short.
    expect(marks.diskCache! - marks.locate!).toBe(7);
    expect(marks.rewinds! - marks.diskCache!).toBe(11);
    expect(marks.windowStart).toBe(marks.rewinds);
    expect(marks.windowDone! - marks.windowStart!).toBeGreaterThanOrEqual(109);
    expect(marks.cached!).toBeGreaterThanOrEqual(marks.windowDone!);
    expect(line.diskCache).toBe('none');
    expect(line.joinedReads).toBeUndefined();
    expect(line.findRoots).toBeUndefined();
    expect(line.findDirs).toBeUndefined();
  });

  it('a read of the same key that joins a running one is counted on its line with its wait', async () => {
    const sid = 'marks-joined';
    await writeTranscript(sid);
    const info = vi.spyOn(log.session, 'info');
    let release!: () => void;
    clock.statGate = new Promise<void>((resolve) => { release = resolve; });
    const entered = new Promise<void>((resolve) => { clock.statEntered = resolve; });

    const first = readSessionHistory(sid, CWD, undefined, undefined, WINDOW);
    await entered;
    clock.t += 3_000;
    const joined = readSessionHistory(sid, CWD, undefined, undefined, WINDOW);
    clock.t += 2_000;
    release();
    const [a, b] = await Promise.all([first, joined]);

    expect(b).toBe(a);
    const lines = windowLines(info);
    expect(lines).toHaveLength(1);
    expect(lines[0]!.joinedReads).toBe(1);
    // Joined 3 s into the read, answered 5 s in: it waited 2 s for it.
    expect(lines[0]!.joinWaitMs).toBe(2_000);
    expect(lines[0]!.largestGap).toBe('stat');
    expect(lines[0]!.largestGapMs).toBe(5_000);
  });

  it('a cwd too long for its own path falls to a find: the find is the gap, with the roots and folders it walked', async () => {
    // A cwd over 200 characters: the CLI hashes its folder name, so no path is known and the
    // transcript is found by a walk of the projects dirs (2026-12-13: one such read walked 1,909).
    const longCwd = `/home/u/${'deep-folder/'.repeat(20)}project`;
    const sid = 'marks-find';
    await writeTranscript(sid, '-home-u-deep-folder-hashed-1a2b3c');
    const info = vi.spyOn(log.session, 'info');
    Object.assign(clock, { findMs: 7_000, findDirs: 1_909, statMs: 5 });

    const messages = await readSessionHistory(sid, longCwd, undefined, undefined, WINDOW);

    expect(messages.length).toBeGreaterThan(0);
    const line = windowLines(info)[0]!;
    expect(line).toBeDefined();
    const marks = line.marks as Record<string, number>;
    expect(Object.keys(marks).slice(0, 4)).toEqual(['import', 'stat', 'find', 'locate']);
    // No path to stat first; the find takes 7 s; the stat of the found file 5 ms.
    expect(marks.stat).toBe(0);
    expect(marks.find).toBe(7_000);
    expect(marks.locate).toBe(7_005);
    expect(line.largestGap).toBe('find');
    expect(line.largestGapMs).toBe(7_000);
    expect(line.findRoots).toBe(1);
    expect(line.findDirs).toBe(1_909);
  });
});
