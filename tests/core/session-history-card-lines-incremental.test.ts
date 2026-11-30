/**
 * A message of only card lines, read through the REAL incremental history read (a frozen prefix
 * plus a tail parsed again on every read, rolled into the prefix when it grows).
 *
 * The parse gives such a message's lines to the turn's reply. When that reply sits in the frozen
 * prefix, the tail's parse has no reply to give them to: they ride beside the tail's rows and the
 * join (joinParsedRows) gives them to the prefix's reply, on a copy, so the frozen row never gains
 * them once per read. And only the whole history's newest turn reply is marked unsettled, so a row
 * frozen while it was the newest does not stay on the client's re-ask list for ever.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createMockConstants } from '../helpers/mock-constants.js';
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js';

vi.mock('../../src/constants.js', () => createMockConstants());
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader());

import { CLAUDE_HOME } from '../../src/constants.js';
import {
  encodeProjectPath,
  readSessionHistory,
  _resetHistoryCacheForTesting,
  _historyCacheGetForTesting,
  type SessionHistoryMessage,
} from '../../src/core/session-history.js';
import { deleteHistoryCache } from '../../src/core/history-disk-cache.js';
import { collectUnsettledIds } from '../../web/src/hooks/history-anchor';

const CWD = '/tmp/card-lines-inc-project';
const CARD = '<walnut-card thread="th-a1b2c3d4e5f6" state="answered"/>';

beforeEach(async () => {
  await fsp.rm(CLAUDE_HOME, { recursive: true, force: true });
  await fsp.mkdir(CLAUDE_HOME, { recursive: true });
  _resetHistoryCacheForTesting();
});

afterEach(async () => {
  await fsp.rm(CLAUDE_HOME, { recursive: true, force: true }).catch(() => {});
});

const file = (sid: string): string => path.join(CLAUDE_HOME, 'projects', encodeProjectPath(CWD), `${sid}.jsonl`);

async function write(sid: string, lines: unknown[]): Promise<void> {
  await fsp.mkdir(path.dirname(file(sid)), { recursive: true });
  await fsp.writeFile(file(sid), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
}

async function append(sid: string, lines: unknown[]): Promise<void> {
  await fsp.appendFile(file(sid), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
}

let n = 0;
async function read(sid: string): Promise<SessionHistoryMessage[]> {
  // A new mtime each read, so the cache's mtime fast path never answers in place of the read.
  const at = new Date(Date.now() + 1_000 + ++n * 1_000);
  await fsp.utimes(file(sid), at, at);
  return readSessionHistory(sid, CWD, undefined, undefined, { skipSubagents: true });
}

const user = (text: string) => ({
  type: 'user', uuid: `u-${++n}`, timestamp: new Date().toISOString(), message: { role: 'user', content: text },
});
const assistant = (text: string, id: string) => ({
  type: 'assistant', uuid: `a-${++n}`, timestamp: new Date().toISOString(),
  message: { id, role: 'assistant', content: [{ type: 'text', text }] },
});
/** A line the history parse ignores, `bytes` long: it moves the seed's boundary past the reply. */
const filler = (bytes: number) => ({ type: 'file-history-snapshot', messageId: `f-${++n}`, snapshot: { blob: 'x'.repeat(bytes) } });
const fillers = (count: number, bytes: number) => Array.from({ length: count }, () => filler(bytes));

const count = (text: string | undefined, part: string): number => (text ?? '').split(part).length - 1;
const rowOf = (rows: readonly SessionHistoryMessage[], msgId: string) => rows.find((m) => m.msgId === msgId);

/** A session whose reply ends up in the frozen prefix: 1.5 MB the parse ignores comes after it. */
async function seedWithReplyInPrefix(sid: string): Promise<void> {
  await write(sid, [user('How are the garden beds laid out?'), assistant('Rows along the fence.', 'msg_reply'), filler(1_500_000), filler(10)]);
  const first = await read(sid);
  expect(first.map((m) => m.text)).toEqual(['How are the garden beds laid out?', 'Rows along the fence.']);
  const inc = _historyCacheGetForTesting(sid)?.inc;
  expect(inc, 'the read seeded the incremental state').toBeDefined();
  expect(inc!.prefixMessages.map((m) => m.msgId)).toContain('msg_reply');
}

describe('a later message of only card lines, through the incremental read', () => {
  it('reaches the reply in the frozen prefix once, read after read and after a roll', async () => {
    const sid = 'card-lines-prefix';
    await seedWithReplyInPrefix(sid);

    await append(sid, [assistant(CARD, 'msg_cards')]);
    const second = await read(sid);
    expect(second.map((m) => m.msgId)).toEqual([expect.any(String), 'msg_reply']);
    expect(count(rowOf(second, 'msg_reply')?.hidden, CARD)).toBe(1);
    expect(rowOf(second, 'msg_reply')?.unsettled).toBe(true);
    // The frozen row is never changed: the next read joins it again from scratch.
    expect(rowOf(_historyCacheGetForTesting(sid)!.inc!.prefixMessages, 'msg_reply')?.hidden).toBeUndefined();

    // A read with nothing new, then one with an ignored line: still once.
    const third = await read(sid);
    expect(count(rowOf(third, 'msg_reply')?.hidden, CARD)).toBe(1);
    await append(sid, [filler(10)]);
    const fourth = await read(sid);
    expect(count(rowOf(fourth, 'msg_reply')?.hidden, CARD)).toBe(1);

    // Grow the tail past the roll size: the card lines' part is frozen onto the prefix.
    await append(sid, fillers(10, 500_000));
    const rolled = await read(sid);
    const inc = _historyCacheGetForTesting(sid)!.inc!;
    expect(inc.tailStartByte, 'the tail rolled past the card lines').toBeGreaterThan(2_000_000);
    expect(count(rowOf(rolled, 'msg_reply')?.hidden, CARD)).toBe(1);
    expect(count(rowOf(inc.prefixMessages, 'msg_reply')?.hidden, CARD), 'frozen with the lines, once').toBe(1);
    const afterRoll = await read(sid);
    expect(count(rowOf(afterRoll, 'msg_reply')?.hidden, CARD)).toBe(1);

    // A restart resumes the prefix from the disk cache, which kept the joined rows: still once.
    _resetHistoryCacheForTesting();
    const resumed = await read(sid);
    expect(count(rowOf(resumed, 'msg_reply')?.hidden, CARD)).toBe(1);
    await append(sid, [filler(10)]);
    expect(count(rowOf(await read(sid), 'msg_reply')?.hidden, CARD)).toBe(1);

    // The same as one parse of the whole file.
    _resetHistoryCacheForTesting();
    await deleteHistoryCache(sid);
    const cold = await read(sid);
    expect(rowOf(cold, 'msg_reply')?.hidden).toBe(rowOf(afterRoll, 'msg_reply')?.hidden);
  });

  it('marks only the newest turn reply, so the re-ask list does not grow with turns or rolls', async () => {
    const sid = 'card-lines-mark';
    await seedWithReplyInPrefix(sid);
    const lists: string[][] = [collectUnsettledIds(await read(sid))];
    expect(lists[0]).toEqual(['msg_reply']);

    for (let turn = 1; turn <= 3; turn++) {
      await append(sid, [user(`Next question ${turn}`), assistant(`Answer ${turn}`, `msg_answer_${turn}`)]);
      const rows = await read(sid);
      lists.push(collectUnsettledIds(rows));
      expect(rowOf(rows, 'msg_reply')?.unsettled, 'the old reply is settled').toBeUndefined();
      // A roll between turns freezes the newest reply of its moment: it loses the mark later.
      await append(sid, fillers(10, 500_000));
      lists.push(collectUnsettledIds(await read(sid)));
    }
    expect(lists.slice(1)).toEqual([
      ['msg_answer_1'], ['msg_answer_1'],
      ['msg_answer_2'], ['msg_answer_2'],
      ['msg_answer_3'], ['msg_answer_3'],
    ]);
    // One turn after the rolls, the frozen rows still hand out no stale mark.
    await append(sid, [user('Last question'), assistant('Last answer', 'msg_last')]);
    expect(collectUnsettledIds(await read(sid))).toEqual(['msg_last']);
  });
});
