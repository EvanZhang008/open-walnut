/**
 * The repair of saved session tails (src/core/sessions/archive-sender-repair.ts): a stopped
 * session's saved tail keeps the sender each row had when it was saved, so a tail saved before
 * the scheduler fire fix still says `person` for a /loop's fired prompt. The repair changes that
 * one word where the parse now says nobody typed the row, and nothing else: no row added or
 * dropped, no other field, never toward `person`, the file as it was copied first, and never
 * over a file somebody else wrote meanwhile.
 */
import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createMockConstants } from '../../helpers/mock-constants.js';

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-archive-sender-repair'));

import { TRANSCRIPT_CACHE_DIR, WALNUT_HOME } from '../../../src/constants.js';
import { repairArchiveSenders, type ArchiveSenderRepairDeps } from '../../../src/core/sessions/archive-sender-repair.js';
import { writeTranscriptCache, writeTranscriptCacheIf } from '../../../src/core/projection-cache.js';

const LOOP = '/loop check the mill, rate it with two agents until 8/10';
const row = (timestamp: string | undefined, text: string, sentBy: string | undefined, more: Record<string, unknown> = {}) =>
  ({ role: 'user', text, ...(timestamp ? { timestamp } : {}), ...(sentBy ? { sentBy } : {}), ...more });
const said = (timestamp: string, text: string) => ({ role: 'assistant', text, timestamp });
const tailOf = (sessionId: string, messages: unknown[]) => ({ version: 1, sessionId, exportedAt: '2026-12-20T16:34:22.052Z', truncated: false, messages });

/** What was saved before the fix: the typed /loop and two fires, all the person's. */
const SAVED = [
  row('2026-12-19T16:17:44.298Z', LOOP, 'person'),
  said('2026-12-19T16:17:50.000Z', 'Round 1.'),
  row('2026-12-19T16:49:00.116Z', LOOP, 'person'),
  said('2026-12-19T16:49:05.000Z', 'Round 2.'),
  row('2026-12-19T17:20:22.053Z', LOOP, 'person', { textWithoutContext: LOOP }),
  row('2026-12-19T17:30:00.000Z', '<walnut-message kind="notification" from="Walnut">\nA subtask stopped.\n</walnut-message>', 'agent'),
];
/** What the parse gives now for the same rows. */
const NOW = [
  row('2026-12-19T16:17:44.298Z', LOOP, 'person'),
  said('2026-12-19T16:17:50.000Z', 'Round 1.'),
  row('2026-12-19T16:49:00.116Z', LOOP, 'agent'),
  said('2026-12-19T16:49:05.000Z', 'Round 2.'),
  row('2026-12-19T17:20:22.053Z', LOOP, 'agent'),
  row('2026-12-19T17:30:00.000Z', '<walnut-message kind="notification" from="Walnut">\nA subtask stopped.\n</walnut-message>', 'agent'),
];

let backupDir: string;
const live = new Map<string, unknown[] | Error | Promise<never>>();
const sessions = new Map<string, { status: string; skip?: 'otherEngine' | 'handedOver' } | null>();
const pushed: string[] = [];
const builds: string[] = [];
/** Runs while a session is read again: what another writer does meanwhile. */
let meanwhile: ((sid: string) => Promise<void>) | undefined;
/** Runs when the session's state is asked the second time, after its read and before its write. */
let beforeWrite: ((sid: string) => Promise<void> | void) | undefined;
const asked = new Map<string, number>();
const stalledReads: Array<Promise<unknown>> = [];
const file = (sid: string) => path.join(TRANSCRIPT_CACHE_DIR, `${sid}.json`);
const deps: ArchiveSenderRepairDeps = {
  build: async (sid) => {
    builds.push(sid);
    await meanwhile?.(sid);
    const rows = live.get(sid);
    if (rows instanceof Error) throw rows;
    if (rows instanceof Promise) return rows;
    return { messages: (rows ?? []) as never };
  },
  sessionOf: async (sid) => {
    asked.set(sid, (asked.get(sid) ?? 0) + 1);
    if (asked.get(sid) === 2) await beforeWrite?.(sid);
    return sessions.get(sid);
  },
  // The real check-and-write, under the lock every write of a saved tail takes.
  writeIf: writeTranscriptCacheIf,
  push: (sid) => { pushed.push(sid); },
  onStalled: (read) => { stalledReads.push(read); },
};
const save = async (sid: string, messages: unknown[], state: string | null = 'stopped', now?: unknown[] | Error | Promise<never>) => {
  const text = JSON.stringify(tailOf(sid, messages), null, 2);
  await fs.writeFile(file(sid), text);
  sessions.set(sid, state === null ? null : { status: state });
  if (now) live.set(sid, now);
  return text;
};
const saved = async (sid: string) => JSON.parse(await fs.readFile(file(sid), 'utf8')) as { messages: Array<Record<string, unknown>> };
const text = (sid: string) => fs.readFile(file(sid), 'utf8');
const run = (more: Record<string, unknown> = {}) => repairArchiveSenders({ backupDir, ...more }, deps);
const backups = async () => (await fs.readdir(backupDir).catch(() => [] as string[])).sort();

beforeEach(async () => {
  await fs.rm(TRANSCRIPT_CACHE_DIR, { recursive: true, force: true });
  await fs.mkdir(TRANSCRIPT_CACHE_DIR, { recursive: true });
  backupDir = await fs.mkdtemp(path.join(os.tmpdir(), 'walnut-sender-backup-'));
  await fs.rm(backupDir, { recursive: true, force: true });
  live.clear(); sessions.clear(); pushed.length = 0; builds.length = 0; stalledReads.length = 0; meanwhile = undefined; beforeWrite = undefined; asked.clear();
});
afterAll(async () => { await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}); });

describe('the repair of a saved tail\'s senders', () => {
  it('a fired prompt saved as the person\'s takes the sender the parse gives now, and nothing else changes', async () => {
    const before = await save('s-loop', SAVED, 'stopped', NOW);
    const result = await run();

    expect(result).toMatchObject({
      done: true, dryRun: false, scanned: 1, withPersonRows: 1, read: 1, rowsChanged: 2, unmatchedPersonRows: 0, unreadable: [], changedMeanwhile: [],
      before: { person: 3, agent: 1, cli: 0, unset: 0 }, after: { person: 1, agent: 3, cli: 0, unset: 0 },
      changed: [{
        sessionId: 's-loop', backup: path.join(backupDir, 's-loop.json'),
        rows: [
          { timestamp: '2026-12-19T16:49:00.116Z', was: 'person', to: 'agent', opens: LOOP },
          { timestamp: '2026-12-19T17:20:22.053Z', was: 'person', to: 'agent', opens: LOOP },
        ],
      }],
    });
    const after = await saved('s-loop');
    // Every row as it was saved, but for the sender of the two fires.
    const expected = JSON.parse(before) as { messages: Array<Record<string, unknown>> };
    expected.messages[2]!.sentBy = 'agent';
    expected.messages[4]!.sentBy = 'agent';
    expect(after).toEqual(expected);
    // The same keys in the same order, row by row: a reader of the file meets nothing new.
    expect(after.messages.map((m) => Object.keys(m))).toEqual(expected.messages.map((m) => Object.keys(m)));
    expect(Object.keys(after)).toEqual(Object.keys(JSON.parse(before) as object));
    // The file as it was is in the backup, byte for byte, and the companion's copy is told.
    expect(await fs.readFile(path.join(backupDir, 's-loop.json'), 'utf8')).toBe(before);
    expect(pushed).toEqual(['s-loop']);
  });

  it('a second run changes nothing and keeps the first backup', async () => {
    const before = await save('s-loop', SAVED, 'stopped', NOW);
    await run();
    const once = await text('s-loop');
    const again = await run();
    expect(again).toMatchObject({ rowsChanged: 0, changed: [], before: { person: 1, agent: 3 }, after: { person: 1, agent: 3 } });
    expect(await text('s-loop')).toBe(once);
    expect(await backups()).toEqual(['s-loop.json']);
    expect(await fs.readFile(path.join(backupDir, 's-loop.json'), 'utf8')).toBe(before);
    expect(pushed).toEqual(['s-loop']);
  });

  it('a dry run counts the change and writes nothing, not even the backup folder', async () => {
    const before = await save('s-loop', SAVED, 'stopped', NOW);
    const result = await run({ dryRun: true });
    expect(result).toMatchObject({ dryRun: true, rowsChanged: 2, before: { person: 3, agent: 1 }, after: { person: 1, agent: 3 } });
    expect(result.changed[0]).not.toHaveProperty('backup');
    expect(await text('s-loop')).toBe(before);
    await expect(fs.stat(backupDir)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(pushed).toEqual([]);
  });

  it('never makes a row the person\'s, and a row that leaves the person loses personText only', async () => {
    const mixed = [
      row('2026-12-19T10:00:00.000Z', 'a note Walnut framed', 'agent'),
      row('2026-12-19T10:05:00.000Z', LOOP, 'person', { personText: 'old words', added: [{ kind: 'hint', text: 'h' }] }),
    ];
    await save('s-mixed', mixed, 'stopped', [
      row('2026-12-19T10:00:00.000Z', 'a note Walnut framed', 'person'),
      row('2026-12-19T10:05:00.000Z', LOOP, 'cli'),
    ]);
    const result = await run();
    expect(result.changed.map((c) => c.rows)).toEqual([[{ timestamp: '2026-12-19T10:05:00.000Z', was: 'person', to: 'cli', opens: LOOP }]]);
    const after = await saved('s-mixed');
    expect(after.messages[0]).toEqual(mixed[0]);
    expect(after.messages[1]).toEqual({ role: 'user', text: LOOP, timestamp: '2026-12-19T10:05:00.000Z', sentBy: 'cli', added: [{ kind: 'hint', text: 'h' }] });
  });

  it('a row saved with no sender, which readers take for the person\'s, gets one only when nobody typed it', async () => {
    await save('s-unset', [row('2026-10-01T09:00:00.000Z', 'ship it', undefined), row('2026-10-01T10:00:00.000Z', LOOP, undefined)], 'stopped',
      [row('2026-10-01T09:00:00.000Z', 'ship it', 'person'), row('2026-10-01T10:00:00.000Z', LOOP, 'agent')]);
    const result = await run();
    expect(result).toMatchObject({ rowsChanged: 1, before: { person: 0, agent: 0, unset: 2 }, after: { person: 0, agent: 1, unset: 1 } });
    expect(result.changed[0]!.rows).toEqual([{ timestamp: '2026-10-01T10:00:00.000Z', was: 'unset', to: 'agent', opens: LOOP }]);
    const after = await saved('s-unset');
    expect(after.messages[0]).not.toHaveProperty('sentBy');
    expect(after.messages[1]).toHaveProperty('sentBy', 'agent');
  });

  it('two sends of one drained line share a time: each is matched by its own words', async () => {
    const at = '2026-12-19T14:00:41.000Z';
    await save('s-drained', [row(at, 'yes, ship the mill fix', 'person'), row(at, LOOP, 'person')], 'stopped',
      [row(at, 'yes, ship the mill fix', 'person'), row(at, LOOP, 'agent')]);
    const result = await run();
    expect(result.rowsChanged).toBe(1);
    expect((await saved('s-drained')).messages.map((m) => m.sentBy)).toEqual(['person', 'agent']);
  });

  it('a row an older build clipped another way is still that row when it is the only one at its time and opens the same', async () => {
    const long = `${LOOP} and then ${'keep going '.repeat(30)}`;
    await save('s-clipped', [row('2026-12-19T16:49:00.116Z', `${long.slice(0, 120)}…`, 'person')], 'stopped', [row('2026-12-19T16:49:00.116Z', long, 'agent')]);
    expect((await run()).rowsChanged).toBe(1);
    expect((await saved('s-clipped')).messages[0]).toMatchObject({ sentBy: 'agent', text: `${long.slice(0, 120)}…` });
  });

  it('a person row the tail read now no longer holds, holds in other words, or that has no time, is left and counted', async () => {
    await save('s-older', [row('2026-12-01T09:00:00.000Z', LOOP, 'person'), row('2026-12-02T09:00:00.000Z', 'ship it', 'person'), row(undefined, LOOP, 'person')], 'stopped',
      [row('2026-12-02T09:00:00.000Z', 'something else entirely', 'agent'), row('2026-12-03T09:00:00.000Z', LOOP, 'agent'), row(undefined, LOOP, 'agent')]);
    const result = await run();
    expect(result).toMatchObject({ rowsChanged: 0, unmatchedPersonRows: 3, changed: [] });
    expect((await saved('s-older')).messages.map((m) => m.sentBy)).toEqual(['person', 'person', 'person']);
  });

  it('a tail with no person row is not read again; a session that is alive, has no record, runs another engine or is being handed over is left alone', async () => {
    await save('s-agents', [row('2026-12-19T10:00:00.000Z', 'a note', 'agent')], 'stopped', NOW);
    await save('s-idle', SAVED, 'idle', NOW);
    await save('s-running', SAVED, 'running', NOW);
    await save('s-norecord', SAVED, null, NOW);
    await save('s-acp', SAVED, 'stopped', NOW);
    sessions.set('s-acp', { status: 'stopped', skip: 'otherEngine' });
    await save('s-handover', SAVED, 'stopped', NOW);
    sessions.set('s-handover', { status: 'stopped', skip: 'handedOver' });
    const result = await run();
    expect(result).toMatchObject({ scanned: 6, withPersonRows: 5, read: 0, rowsChanged: 0, done: true, skipped: { alive: 2, noRecord: 1, otherEngine: 1, handedOver: 1 } });
    expect(builds).toEqual([]);
    expect(result.before).toEqual(result.after);
  });

  it('a session whose transcript cannot be read now, or reads empty, is named and left as it is', async () => {
    const gone = await save('s-gone', SAVED, 'stopped', new Error('host away'));
    const empty = await save('s-empty', SAVED, 'stopped', []);
    const result = await run();
    expect(result).toMatchObject({ read: 2, rowsChanged: 0, unreadable: ['s-empty', 's-gone'] });
    expect(await text('s-gone')).toBe(gone);
    expect(await text('s-empty')).toBe(empty);
    // Named again later, once it can be read.
    live.set('s-gone', NOW);
    const retry = await run({ sessionIds: ['s-gone'] });
    expect(retry).toMatchObject({ scanned: 1, rowsChanged: 2, unreadable: [] });
  });

  // The export sweep rebuilds a stopped session's tail with its last turn (writeTranscriptCache).
  const newer = (sid: string) => tailOf(sid, [...NOW, said('2026-12-19T18:00:00.000Z', 'The last turn.')]);
  it.each([
    ['while its session was read', (sid: string) => { meanwhile = () => writeTranscriptCache(sid, newer(sid)); }],
    ['after the read, before the write', (sid: string) => { beforeWrite = () => writeTranscriptCache(sid, newer(sid)); }],
    ['started and not yet done when the repair writes', (sid: string) => { beforeWrite = () => { void writeTranscriptCache(sid, newer(sid)); }; }],
  ])('a file somebody else wrote %s is left as that writer made it', async (_when, arrange) => {
    const before = await save('s-raced', SAVED, 'stopped', NOW);
    arrange('s-raced');
    const result = await run();
    expect(result).toMatchObject({ rowsChanged: 0, changed: [], changedMeanwhile: ['s-raced'], before: { person: 3 }, after: { person: 3 } });
    expect(await saved('s-raced')).toEqual(newer('s-raced'));
    expect(pushed).toEqual([]);
    // The copy taken before the check is the file as the repair read it: harmless, and never the newer rows' only home.
    expect(await backups()).toEqual(['s-raced.json']);
    expect(await fs.readFile(path.join(backupDir, 's-raced.json'), 'utf8')).toBe(before);
  });

  it('two rows of one time and one text pair off in order: only the one nobody typed changes', async () => {
    const at = '2026-12-19T14:00:41.000Z';
    await save('s-same', [row(at, 'go', 'person'), row(at, 'go', 'person')], 'stopped', [row(at, 'go', 'cli'), row(at, 'go', 'person')]);
    const result = await run();
    expect(result.rowsChanged).toBe(1);
    expect((await saved('s-same')).messages.map((m) => m.sentBy)).toEqual(['cli', 'person']);
  });

  it('a backup folder that became a link into Walnut\'s own after the call began stops the call with nothing written', async () => {
    const before = await save('s-loop', SAVED, 'stopped', NOW);
    meanwhile = async () => { await fs.symlink(TRANSCRIPT_CACHE_DIR, backupDir); };
    try {
      await expect(run()).rejects.toThrow(/inside Walnut's own folder/);
    } finally { await fs.rm(backupDir, { force: true }); }
    expect(await text('s-loop')).toBe(before);
    expect(pushed).toEqual([]);
  });

  it('a backup that is the saved tail itself, under another name, is no backup: nothing is written', async () => {
    const before = await save('s-loop', SAVED, 'stopped', NOW);
    await fs.mkdir(backupDir, { recursive: true });
    await fs.link(file('s-loop'), path.join(backupDir, 's-loop.json'));
    await expect(run()).rejects.toThrow(/would be the saved tail itself/);
    expect(await text('s-loop')).toBe(before);
    expect(pushed).toEqual([]);
  });

  it('a session that started while it was read is left to the export sweep', async () => {
    const before = await save('s-woke', SAVED, 'stopped', NOW);
    meanwhile = async (sid) => { sessions.set(sid, { status: 'running' }); };
    const result = await run();
    expect(result).toMatchObject({ rowsChanged: 0, changedMeanwhile: ['s-woke'] });
    expect(await text('s-woke')).toBe(before);
    expect(await backups()).toEqual([]);
  });

  it('a backup of other content already under the session\'s name is kept, and this file gets a backup of its own', async () => {
    const first = await save('s-twice', SAVED, 'stopped', NOW);
    await run();
    // The session ran again and stopped: its tail was saved anew, with one more fire saved wrongly.
    const later = [...NOW, row('2026-12-20T09:00:00.000Z', LOOP, 'person')];
    const second = await save('s-twice', later, 'stopped', [...NOW, row('2026-12-20T09:00:00.000Z', LOOP, 'agent')]);
    const result = await run();
    expect(result.rowsChanged).toBe(1);
    const names = await backups();
    expect(names).toHaveLength(2);
    expect(names[0]).toMatch(/^s-twice\.\d+\.json$/);
    expect(await fs.readFile(path.join(backupDir, 's-twice.json'), 'utf8')).toBe(first);
    expect(await fs.readFile(path.join(backupDir, names[0]!), 'utf8')).toBe(second);
    expect(result.changed[0]!.backup).toBe(path.join(backupDir, names[0]!));
  });

  it('refuses a backup folder inside Walnut\'s own, by name or through a link, before it reads anything', async () => {
    const before = await save('s-loop', SAVED, 'stopped', NOW);
    const link = path.join(os.tmpdir(), `walnut-sender-link-${process.pid}`);
    await fs.rm(link, { force: true });
    await fs.symlink(TRANSCRIPT_CACHE_DIR, link);
    try {
      for (const dir of [TRANSCRIPT_CACHE_DIR, path.join(WALNUT_HOME, 'cache', 'sender-backup'), WALNUT_HOME, link, path.join(link, 'deeper')]) {
        await expect(repairArchiveSenders({ backupDir: dir }, deps), dir).rejects.toThrow(/inside Walnut's own folder/);
      }
    } finally { await fs.rm(link, { force: true }); }
    expect(builds).toEqual([]);
    expect(await text('s-loop')).toBe(before);
  });

  it('a read that outlives its deadline ends the call there and hands the read to the caller', async () => {
    await save('s-1', SAVED, 'stopped', NOW);
    const before = await save('s-2', SAVED, 'stopped', new Promise<never>(() => { /* never answers */ }));
    await save('s-3', SAVED, 'stopped', NOW);
    const result = await run({ readMs: 50 });
    expect(result).toMatchObject({ done: false, stalledOn: 's-2', next: 's-2', unreadable: ['s-2'], rowsChanged: 2 });
    expect(result.changed.map((c) => c.sessionId)).toEqual(['s-1']);
    expect(stalledReads).toHaveLength(1);
    expect(builds).toEqual(['s-1', 's-2']);
    expect(await text('s-2')).toBe(before);
  });

  it('a call reads at most `limit` sessions and says where to go on; the calls together cover every tail once', async () => {
    for (const sid of ['s-1', 's-2', 's-3', 's-4', 's-5']) await save(sid, SAVED, 'stopped', NOW);
    const seen: string[] = [];
    let after: string | undefined;
    let calls = 0;
    for (;;) {
      const result = await run({ limit: 2, ...(after ? { after } : {}) });
      calls++;
      seen.push(...result.changed.map((c) => c.sessionId));
      if (result.done) break;
      expect(result.next).toBeDefined();
      after = result.next;
    }
    expect(seen).toEqual(['s-1', 's-2', 's-3', 's-4', 's-5']);
    expect(calls).toBe(3);
  });

  it('a file that is not a saved tail, or an id unfit for a file name, is passed over', async () => {
    await fs.writeFile(path.join(TRANSCRIPT_CACHE_DIR, 'broken.json'), '{not json');
    await fs.writeFile(path.join(TRANSCRIPT_CACHE_DIR, 'notes.txt'), 'x');
    await save('s-ok', SAVED, 'stopped', NOW);
    const result = await run({ sessionIds: ['../etc/passwd', 'broken', 's-ok'] });
    expect(result).toMatchObject({ scanned: 1, rowsChanged: 2, done: true });
  });
});
