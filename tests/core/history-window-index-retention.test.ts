/**
 * The older-history window index (session-history-pages.ts) keeps a timestamp per window it
 * read, and nothing else of the window: no kept string may share the storage of the window
 * text it was cut from (lib/own-string.ts).
 *
 * 2026-12-06: a heap snapshot of the Mac server held 298 MB of 4 MB transcript windows (8 MB
 * each as two-byte text) behind 46 timestamps of 24 characters in that index, a third of its
 * live heap after a full collection.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createMockConstants } from '../helpers/mock-constants.js';
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js';

vi.mock('../../src/constants.js', () => createMockConstants());
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader());

import { CLAUDE_HOME } from '../../src/constants.js';
import { encodeProjectPath, _resetHistoryCacheForTesting } from '../../src/core/session-history.js';
import { readSessionHistoryBefore, _resetHistoryPagesForTests } from '../../src/core/session-history-pages.js';
import { _resetKeptWindowsForTests } from '../../src/core/jsonl-window.js';
import { _resetParsedWindowsForTests } from '../../src/core/history-window-parsed.js';
import { _resetEchoClaimsForTest } from '../../src/core/echo-claims.js';
import { ownString } from '../../src/lib/own-string.js';

type Jsc = { fullGC(): number; heapSize(): number };
const jsc: Jsc | null = await import('bun:jsc' as string).then((m) => m as Jsc).catch(() => null);
const MB = 1048576;
const CWD = '/tmp/window-index-retention';
const tmpBase = CLAUDE_HOME as string;
const prevLimit = process.env.WALNUT_MAX_FILE_READ_BYTES;

function settledHeap(): number {
  jsc!.fullGC();
  jsc!.fullGC();
  return jsc!.heapSize();
}

beforeEach(async () => {
  await fsp.rm(tmpBase, { recursive: true, force: true });
  await fsp.mkdir(tmpBase, { recursive: true });
  _resetHistoryCacheForTesting();
  _resetHistoryPagesForTests();
  _resetKeptWindowsForTests();
  _resetParsedWindowsForTests();
  _resetEchoClaimsForTest();
});
afterEach(async () => {
  await fsp.rm(tmpBase, { recursive: true, force: true }).catch(() => {});
  if (prevLimit === undefined) delete process.env.WALNUT_MAX_FILE_READ_BYTES;
  else process.env.WALNUT_MAX_FILE_READ_BYTES = prevLimit;
});

describe('strings kept past the read they were cut from', () => {
  it.skipIf(!jsc)('ownString owns its characters, while a slice keeps the whole text it was cut from', () => {
    const base = settledHeap();
    const sliced: string[] = [];
    for (let i = 0; i < 8; i++) sliced.push(`{"timestamp":"2026-12-04T22:54:0${i}.000Z"`.padEnd(MB, '\u4e2d').slice(14, 38));
    // The engine shares a slice's storage (8 two-byte texts of 1 M characters): what the guard is about.
    expect(settledHeap() - base).toBeGreaterThan(12 * MB);
    const owned = sliced.map(ownString);
    sliced.length = 0;
    expect(settledHeap() - base).toBeLessThan(2 * MB);
    expect(owned[3]).toBe('2026-12-04T22:54:03.000Z');
  });

  it.skipIf(!jsc)('the window index of an older page holds its timestamps, not the windows they were read from', async () => {
    const dir = path.join(tmpBase, 'projects', encodeProjectPath(CWD));
    await fsp.mkdir(dir, { recursive: true });
    // About 16 MB of two-byte text: four 4 MB windows, each 8 MB as a string once read.
    const fd = fs.openSync(path.join(dir, 'whale-a.jsonl'), 'w');
    for (let i = 0; i < 8_000; i++) {
      const ts = new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString();
      const line = i % 2 === 0
        ? { type: 'user', uuid: `u-${i}`, timestamp: ts, message: { role: 'user', content: `question ${i} ${'\u4e2d'.repeat(650)}` } }
        : { type: 'assistant', uuid: `a-${i}`, timestamp: ts, message: { role: 'assistant', id: `msg_${i}`, content: [{ type: 'text', text: `answer ${i} ${'\u6587'.repeat(650)}` }] } };
      fs.writeSync(fd, JSON.stringify(line) + '\n');
    }
    fs.closeSync(fd);
    await fsp.copyFile(path.join(dir, 'whale-a.jsonl'), path.join(dir, 'whale-b.jsonl'));
    process.env.WALNUT_MAX_FILE_READ_BYTES = String(4 * MB);
    const page = async (sid: string): Promise<void> => {
      const got = await readSessionHistoryBefore(sid, CWD, undefined, '2099-01-01T00:00:00.000Z',
        { minMessages: 1e9, minText: 1e9, isText: () => true });
      expect(got?.windowsRead).toBeGreaterThanOrEqual(4);
      expect(got!.messages.length).toBeGreaterThan(1_000);
      // Every cache that keeps a window on purpose (each with its own budget) lets go; the index stays.
      _resetKeptWindowsForTests();
      _resetParsedWindowsForTests();
      _resetHistoryCacheForTesting();
      _resetEchoClaimsForTest();
    };
    // The first page loads the read path's modules and code: not part of what is measured.
    await page('whale-a');
    const base = settledHeap();
    await page('whale-b');
    const held = settledHeap() - base;
    expect(held, `the window index holds ${Math.round(held / MB)} MB`).toBeLessThan(4 * MB);
  });

  it('a JSONL line check (the length and the first and last 64 characters a reader keeps) has one home', () => {
    // A copy kept its head and tail as cuts of the window they came from: session-changes.ts's
    // Changed tab cache held 2 MB of two-byte text per entry that way (review of 2026-12-06).
    const root = path.join(__dirname, '../../src');
    const offenders: string[] = [];
    const walk = (dir: string): void => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.tsx?$/.test(e.name) && !p.endsWith(path.join('lib', 'jsonl-line-check.ts'))) {
          if (/\.slice\(0, 64\)[\s\S]{0,40}\.slice\(-64\)/.test(fs.readFileSync(p, 'utf8'))) offenders.push(path.relative(root, p));
        }
      }
    };
    walk(root);
    expect(offenders, 'use jsonlLineCheckOf / jsonlLineMatches from src/lib/jsonl-line-check.ts').toEqual([]);
  });
});
