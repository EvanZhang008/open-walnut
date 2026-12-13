/**
 * The steps of one history read on its line (history-read-marks.ts): after a host restart the
 * first reads of open chats waited 14 s and more before their window read began, and the line
 * could not say where. Each step's ms from the read's entry is on the window read's line, with
 * the step that waited longest, and a read of the same key that joined it with its wait.
 *
 * The clock is the test's own (moved by the reader double), so no test sleeps.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createMockConstants } from '../helpers/mock-constants.js';
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js';

vi.mock('../../src/constants.js', () => createMockConstants());
const clock = vi.hoisted(() => ({ t: 1_000, statCostMs: 0, statGate: undefined as Promise<void> | undefined, statEntered: undefined as (() => void) | undefined }));
vi.mock('../../src/core/daemon-file-reader.js', () => {
  const actual = mockLocalDaemonReader();
  class Reader extends actual.DaemonFileReader {
    // The stat of the transcript: as slow as the test says, held while the test holds it.
    async stat(p: string) {
      clock.statEntered?.();
      clock.statEntered = undefined;
      const gate = clock.statGate;
      clock.statGate = undefined;
      if (gate) await gate;
      clock.t += clock.statCostMs;
      clock.statCostMs = 0;
      return super.stat(p);
    }
  }
  return { ...actual, DaemonFileReader: Reader };
});

import { CLAUDE_HOME } from '../../src/constants.js';
import { encodeProjectPath, readSessionHistory, _resetHistoryCacheForTesting, _settleHistoryWarmupsForTesting } from '../../src/core/session-history.js';
import { _setReadMarksClockForTesting, ReadMarks } from '../../src/core/history-read-marks.js';
import { log } from '../../src/logging/index.js';

const tmpBase = CLAUDE_HOME as string;
const CWD = '/tmp/read-marks-test-project';
const WINDOW = { skipSubagents: true, maxColdReadBytes: 4096 };

async function writeTranscript(sessionId: string): Promise<void> {
  const p = path.join(tmpBase, 'projects', encodeProjectPath(CWD), `${sessionId}.jsonl`);
  await fsp.mkdir(path.dirname(p), { recursive: true });
  const lines: unknown[] = [];
  for (let i = 0; i < 60; i++) {
    lines.push({ type: 'user', uuid: `u-${i}`, timestamp: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(), message: { role: 'user', content: `question ${i} ${'x'.repeat(200)}` } });
    lines.push({ type: 'assistant', uuid: `a-${i}`, timestamp: new Date(Date.UTC(2026, 0, 1, 0, i, 30)).toISOString(), message: { role: 'assistant', id: `msg_${i}`, content: [{ type: 'text', text: `answer ${i} ${'y'.repeat(200)}` }] } });
  }
  await fsp.writeFile(p, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
}

function windowLines(spy: ReturnType<typeof vi.spyOn>): Array<Record<string, unknown>> {
  return spy.mock.calls.filter((c) => c[0] === 'history cold read bounded to tail window').map((c) => c[1] as Record<string, unknown>);
}

beforeEach(async () => {
  await fsp.rm(tmpBase, { recursive: true, force: true });
  await fsp.mkdir(tmpBase, { recursive: true });
  _resetHistoryCacheForTesting();
  clock.t = 1_000;
  clock.statCostMs = 0;
  clock.statGate = undefined;
  clock.statEntered = undefined;
  _setReadMarksClockForTesting(() => clock.t);
});

afterEach(async () => {
  await _settleHistoryWarmupsForTesting();
  _setReadMarksClockForTesting(null);
  await fsp.rm(tmpBase, { recursive: true, force: true }).catch(() => {});
  vi.restoreAllMocks();
});

describe('history read marks', () => {
  it('names a slow stat as the largest gap on the window read line', async () => {
    const sid = 'marks-slow-stat';
    await writeTranscript(sid);
    const info = vi.spyOn(log.session, 'info');
    clock.statCostMs = 13_900;

    const messages = await readSessionHistory(sid, CWD, undefined, undefined, WINDOW);

    expect(messages.length).toBeGreaterThan(0);
    const lines = windowLines(info);
    expect(lines).toHaveLength(1);
    const line = lines[0]!;
    expect(line.largestGap).toBe('stat');
    expect(line.largestGapMs).toBe(13_900);
    const marks = line.marks as Record<string, number>;
    // Every step up to the window read, in the order the read passed them.
    expect(Object.keys(marks)).toEqual(['import', 'stat', 'locate', 'diskCache', 'rewinds', 'windowStart', 'windowDone']);
    expect(marks.stat).toBe(13_900);
    expect(marks.windowDone).toBe(13_900);
    expect(line.diskCache).toBe('miss');
    expect(line.joinedReads).toBeUndefined();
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

  it('reports the find with the roots and folders it walked', () => {
    // The find step's facts come from the reader (DaemonFileReader.findSessionPath's walked counts).
    const marks = new ReadMarks();
    clock.t += 10;
    marks.mark('stat');
    clock.t += 7_000;
    marks.mark('find');
    marks.findRoots = 2;
    marks.findDirs = 4_100;
    clock.t += 5;
    marks.mark('locate');
    expect(marks.fields()).toEqual({
      marks: { stat: 10, find: 7_010, locate: 7_015 },
      largestGap: 'find', largestGapMs: 7_000, findRoots: 2, findDirs: 4_100,
    });
  });
});
