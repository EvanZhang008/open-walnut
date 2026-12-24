/**
 * Two reads of one session at the same time (the panel's tail read and a full read have their own
 * in-flight keys) grow ONE kept parse. The state they grow from must be the same for both, whatever
 * the other one finished meanwhile: a read that advanced the shared state a second time moved its
 * offset past the next turn, whose last line could then pass for the one already parsed, and the
 * new turn was kept as "nothing new" for as long as the file stood still (seen 2026-12-24: a turn
 * in the transcript, absent from every history answer 8 minutes later).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createMockConstants } from '../helpers/mock-constants.js';
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js';

vi.mock('../../src/constants.js', () => createMockConstants());
/** The range reads under way are answered together (or after 40 ms), the later ones `lag` loop turns later (below 0: the earlier ones): the interleaving is chosen, not hoped for. */
const gate = vi.hoisted(() => ({ readers: 0, lag: 0, waiting: [] as Array<() => void> }));
vi.mock('../../src/core/daemon-file-reader.js', () => {
  const mod = mockLocalDaemonReader();
  const range = mod.DaemonFileReader.prototype.readFileRange;
  mod.DaemonFileReader.prototype.readFileRange = async function (this: never, ...args: Parameters<typeof range>) {
    const answer = await range.apply(this, args);
    if (gate.readers < 2) return answer;
    const place = gate.waiting.length;
    await new Promise<void>((go) => {
      gate.waiting.push(go);
      const open = () => gate.waiting.splice(0).forEach((g) => g());
      if (gate.waiting.length >= gate.readers) open(); else setTimeout(open, 40);
    });
    const turns = gate.lag < 0 ? (gate.readers - 1 - place) * -gate.lag : place * gate.lag;
    for (let i = 0; i < turns; i++) await new Promise((r) => setImmediate(r));
    return answer;
  } as typeof range;
  return mod;
});

import { CLAUDE_HOME } from '../../src/constants.js';
import { deleteHistoryCache, readHistoryCache } from '../../src/core/history-disk-cache.js';
import { encodeProjectPath, readSessionHistory, _resetHistoryCacheForTesting } from '../../src/core/session-history.js';

const CWD = '/tmp/concurrent-history-reads';
const SID = '2487eac9-89ca-4dbc-8852-d4b5c94dce68';
const FILE = () => path.join(CLAUDE_HOME, 'projects', encodeProjectPath(CWD), `${SID}.jsonl`);

/** Every kind of reader the server has: each has its own in-flight key, so they run side by side. */
const TAIL = { skipSubagents: true, maxColdReadBytes: 4 * 1024 * 1024 };
const WHOLE = { skipSubagents: true };
const OTHER = { skipSubagents: true, maxColdReadBytes: 2 * 1024 * 1024 };
const read = (options: typeof TAIL | typeof WHOLE) => readSessionHistory(SID, CWD, undefined, undefined, options);
const texts = (rows: Array<{ text: string }>) => rows.map((m) => m.text);

let n = 0;
let clock = Date.parse('2026-12-24T06:33:20.000Z');
const uuid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
/** A turn as a transcript holds it: the line's first and last 64 characters say nothing about which turn it is. */
function turn(name: string, stateLine = false): string {
  const shared = { sessionId: SID, cwd: CWD, timestamp: new Date(clock += 1000).toISOString(), isSidechain: false };
  const lines: unknown[] = [
    { ...shared, type: 'user', uuid: uuid(), message: { role: 'user', content: `ROUND ${name}` } },
    { ...shared, type: 'assistant', uuid: uuid(), message: { id: `msg_${uuid()}`, role: 'assistant', content: [{ type: 'text', text: `echo: ROUND ${name}` }], stop_reason: null, usage: { input_tokens: 10, output_tokens: 5 } } },
  ];
  if (stateLine) lines.push({ type: 'permission-mode', permissionMode: 'bypassPermissions', sessionId: SID });
  return lines.map((l) => JSON.stringify(l)).join('\n') + '\n';
}
async function write(text: string, how: 'new' | 'append' = 'append'): Promise<void> {
  await fsp.mkdir(path.dirname(FILE()), { recursive: true });
  await (how === 'new' ? fsp.writeFile(FILE(), text) : fsp.appendFile(FILE(), text));
  const at = new Date(clock += 1000);
  await fsp.utimes(FILE(), at, at);
}
const rowsOf = (...names: string[]) => names.flatMap((r) => [`ROUND ${r}`, `echo: ROUND ${r}`]);

beforeEach(async () => {
  await fsp.rm(CLAUDE_HOME, { recursive: true, force: true });
  await deleteHistoryCache(SID);
  _resetHistoryCacheForTesting();
});
afterEach(async () => { await fsp.rm(CLAUDE_HOME, { recursive: true, force: true }).catch(() => {}); });

/** Every reader at once, their range reads answered together. */
async function readTogether(readers: number, lag: number): Promise<string[][]> {
  Object.assign(gate, { readers, lag, waiting: [] });
  try {
    return (await Promise.all([TAIL, WHOLE, OTHER].slice(0, readers).map(read))).map(texts);
  } finally { gate.readers = 0; }
}

/** Two readers advancing twice land exactly on the next turn; three run past the end of the file. */
const CASES = [2, 3].flatMap((readers) => [0, 1, 3, 8, -8].map((lag) => [readers, lag] as const));

describe('reads of one session side by side', () => {
  it.each(CASES.flatMap(([readers, lag]) => [[readers, lag, 'its words', false], [readers, lag, 'the same state line every turn', true]] as const))('every turn is in every answer, once (%i readers, lag %i, last line: %s)', async (readers, lag, _last, stateLine) => {
    await write(turn('a1', stateLine), 'new');
    await read(WHOLE);
    const seen = ['a1'];
    for (const name of ['a2', 'a3', 'a4', 'a5']) {
      seen.push(name);
      await write(turn(name, stateLine));
      for (const rows of await readTogether(readers, lag)) expect(rows).toEqual(rowsOf(...seen));
      // The file stands still from here: what a later read answers is what was kept.
      expect(texts(await read(WHOLE))).toEqual(rowsOf(...seen));
    }
  });

  it.each(CASES)('a read beside the one that resumes the kept parse after a restart gets every row (%i readers, lag %i)', async (readers, lag) => {
    await write(turn('a1') + turn('a2'), 'new');
    await read(WHOLE);
    await vi.waitFor(async () => expect((await readHistoryCache(SID))?.messages?.length).toBe(4));
    // The restart, then a read of the unchanged file: the kept parse is in memory, not yet resumed.
    _resetHistoryCacheForTesting();
    await read(WHOLE);
    await write(turn('a3'));
    // The second read starts while the first waits for its bytes, the state it resumes half built.
    Object.assign(gate, { readers, lag, waiting: [] });
    try {
      const first = read(TAIL);
      await vi.waitFor(() => expect(gate.waiting.length).toBe(1), { interval: 1 });
      for (const rows of await Promise.all([first, read(WHOLE), read(OTHER)])) expect(texts(rows)).toEqual(rowsOf('a1', 'a2', 'a3'));
    } finally { gate.readers = 0; }
    expect(texts(await read(WHOLE))).toEqual(rowsOf('a1', 'a2', 'a3'));
  });
});
