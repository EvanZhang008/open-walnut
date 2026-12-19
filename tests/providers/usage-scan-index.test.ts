import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { appendFile, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, truncate, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { scanCanonicalUsage, type CanonicalUsageRecord } from '../../src/providers/usage-scan-core.js';
import { INDEX_HORIZON_MS, _entryLinesMadeForTesting, _setIndexGrowSlackForTesting, scanCanonicalUsageIndexed } from '../../src/providers/usage-scan-index.js';

// The index must give exactly the full scan's answer for the same files and window.
const NOW = Date.parse('2026-10-14T12:00:00.000Z');
const SINCE = '2026-10-14T09:00:00.000Z';
const UNTIL = '2026-10-14T12:00:00.000Z';
const at = (hh: number, mm = 0, ss = 0) => `2026-10-14T${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}.000Z`;
const USAGE = { input_tokens: 12, output_tokens: 8, cache_creation_input_tokens: 0, cache_read_input_tokens: 30,
  speed: 'standard', inference_geo: '', service_tier: 'standard', server_tool_use: { web_search_requests: 0, web_fetch_requests: 0 }, iterations: [] };

function reply(id: string, timestamp: string, extra: Record<string, unknown> = {}, usage: Record<string, unknown> = {}) {
  return { type: 'assistant', timestamp, ...extra, message: { id, model: 'claude-opus-4-8', stop_reason: 'end_turn', usage: { ...USAGE, ...usage } } };
}
const line = (row: unknown) => JSON.stringify(row) + '\n';

let root: string;
let indexPath: string;
async function write(relative: string, rows: unknown[], raw = '') {
  const target = path.join(root, 'projects', relative);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, rows.map(line).join('') + raw);
  return target;
}
const file = (relative: string) => path.join(root, 'projects', relative);

function sorted(records: CanonicalUsageRecord[]) {
  return [...records].sort((a, b) => `${a.model}|${a.responseId}`.localeCompare(`${b.model}|${b.responseId}`));
}

async function both(opts: { since?: string; until?: string; sessionIds?: string[]; now?: number } = {}) {
  const window = { projectsDir: path.join(root, 'projects'), since: opts.since ?? SINCE, until: opts.until ?? UNTIL, sessionIds: opts.sessionIds };
  const indexed = await scanCanonicalUsageIndexed({ ...window, indexPath, now: opts.now ?? NOW });
  const full = await scanCanonicalUsage(window);
  expect(sorted(indexed.records)).toEqual(sorted(full.records));
  return indexed;
}

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'usage-index-'));
  indexPath = path.join(root, 'index', 'projects.jsonl');
  await mkdir(path.join(root, 'projects'), { recursive: true });
});
afterEach(async () => { _setIndexGrowSlackForTesting(); await rm(root, { recursive: true, force: true }); });

describe('scanCanonicalUsageIndexed', () => {
  it('builds the index on the first scan and then reads only what the files gained', async () => {
    await write('p/main.jsonl', [reply('m1', at(9, 30)), reply('m2', at(10))]);
    await write('p/other.jsonl', [reply('o1', at(9, 45))]);
    await write('p/main/subagents/agent-a.jsonl', [reply('a1', at(10, 5))]);
    const first = await both();
    expect(first.scan.mode).toBe('rebuilt');
    expect(first.records).toHaveLength(4);
    await appendFile(file('p/main.jsonl'), line(reply('m3', at(11))));
    const second = await both();
    expect(second.scan).toMatchObject({ mode: 'incremental', filesUnchanged: 2, filesReread: 0 });
    expect(second.records.map(r => r.responseId).sort()).toEqual(['a1', 'm1', 'm2', 'm3', 'o1']);
    // main.jsonl's new line, plus one small check read per file and main's head and mark.
    expect(second.scan.bytesRead).toBeLessThan(line(reply("m3", at(11))).length + 3 * 1024 + 256 + 1024 + 256);
  });

  it('reads new calls in an old conversation whatever its modification time says', async () => {
    const target = await write('p/old.jsonl', [reply('before', at(9, 10))]);
    await both();
    await appendFile(target, line(reply('new-call', at(11))));
    await utimes(target, new Date('2000-01-01'), new Date('2000-01-01'));
    const again = await both();
    expect(again.records.map(r => r.responseId).sort()).toEqual(['before', 'new-call']);
  });

  it('notices a file rewritten in place at the same size, and one truncated, and one replaced', async () => {
    const same = await write('p/same.jsonl', [reply('s1', at(9, 30), {}, { output_tokens: 10 })]);
    const short = await write('p/short.jsonl', [reply('t1', at(9, 30)), reply('t2', at(9, 40))]);
    const moved = await write('p/moved.jsonl', [reply('r1', at(9, 30))]);
    await both();
    await writeFile(same, line(reply('s1', at(9, 30), {}, { output_tokens: 20 })));
    await truncate(short, 0);
    await writeFile(short, line(reply('t3', at(10))));
    await writeFile(`${moved}.new`, line(reply('r2', at(10))));
    await rename(`${moved}.new`, moved);
    const again = await both();
    expect(again.scan.filesReread).toBeGreaterThanOrEqual(2);
    expect(sorted(again.records).map(r => [r.responseId, r.output_tokens])).toEqual([['r2', 8], ['s1', 20], ['t3', 8]]);
  });

  it('counts a last line still being written once, and its final form once it ends', async () => {
    const target = await write('p/live.jsonl', [reply('done', at(9, 30))],
      JSON.stringify({ type: 'assistant', timestamp: at(10), message: { id: 'live', model: 'claude-opus-4-8', stop_reason: null, usage: { ...USAGE, output_tokens: 3 } } }));
    const first = await both();
    expect(first.records.find(r => r.responseId === 'live')?.output_tokens).toBe(3);
    await appendFile(target, '\n' + line(reply('live', at(10), {}, { output_tokens: 50 })));
    const second = await both();
    expect(second.records.filter(r => r.responseId === 'live').map(r => r.output_tokens)).toEqual([50]);
  });

  it('keeps a response with its own session when a fork made after the last scan copies it', async () => {
    await write('p/origin.jsonl', [reply('shared', at(10), { sessionId: 'origin' })]);
    await both();
    await write('p/fork.jsonl', [reply('shared', at(10), { sessionId: 'origin', forkedFrom: { sessionId: 'origin' } }), reply('fork-own', at(11), { sessionId: 'fork' })]);
    const again = await both();
    expect(sorted(again.records).map(r => [r.responseId, r.sessionId])).toEqual([['fork-own', 'fork'], ['shared', 'origin']]);
    await both({ sessionIds: ['fork'] });
  });

  it('never charges today a copy of a response first written before the horizon', async () => {
    const before = new Date(NOW - 3 * 86_400_000).toISOString();
    await write('z/original.jsonl', [reply('hist', before, { sessionId: 'original' })]);
    // Copied before the index exists: the rebuild must see the old line too.
    await write('a/fork.jsonl', [reply('hist', at(10), { sessionId: 'fork' }), reply('fork-own', at(10, 5), { sessionId: 'fork' })]);
    expect((await both()).records.map(r => r.responseId)).toEqual(['fork-own']);
    // Copied after: the index answers from the old line's hash alone.
    await write('a/later.jsonl', [reply('hist', at(11), { sessionId: 'later' })]);
    const again = await both();
    expect(again.scan.mode).toBe('incremental');
    expect(again.records.map(r => r.responseId)).toEqual(['fork-own']);
    await both({ sessionIds: ['later'] });
  });

  it('remembers a response the horizon moved past, so a later copy of it stays history', async () => {
    await write('p/main.jsonl', [reply('aging', at(10))]);
    await both();
    const later = NOW + INDEX_HORIZON_MS + 86_400_000;
    const window = { now: later, since: new Date(later - 3 * 3_600_000).toISOString(), until: new Date(later).toISOString() };
    await both(window);
    await write('p/copy.jsonl', [reply('aging', new Date(later - 3_600_000).toISOString())]);
    const again = await both(window);
    expect(again.scan.mode).toBe('incremental');
    expect(again.records).toEqual([]);
  });

  it('cleans up after a save that fails', async () => {
    await write('p/main.jsonl', [reply('m1', at(10))]);
    await mkdir(indexPath, { recursive: true });
    expect((await both()).records).toHaveLength(1);
    expect(await readdir(path.dirname(indexPath))).toEqual([path.basename(indexPath)]);
  });

  it('rebuilds for a window up to a week back in one read, and takes the full scan past that', async () => {
    await write('p/main.jsonl', [reply('early', at(1)), reply('late', at(10))]);
    const past = await both({ since: '2026-10-11T00:00:00.000Z' });
    expect(past.scan.mode).toBe('rebuilt');
    expect(past.records).toHaveLength(2);
    expect((await both({ since: '2026-10-01T00:00:00.000Z' })).scan.mode).toBe('full');
    const later = NOW + INDEX_HORIZON_MS + 86_400_000;
    const gap = await both({ now: later, since: new Date(later - 3 * 3_600_000).toISOString(), until: new Date(later).toISOString() });
    // The index still holds every response from its own horizon on, so a gap needs no rebuild.
    expect(gap.scan.mode).toBe('incremental');
  });

  it('starts over from a missing, unreadable or foreign index', async () => {
    await write('p/main.jsonl', [reply('m1', at(10))]);
    await mkdir(path.dirname(indexPath), { recursive: true });
    await writeFile(indexPath, 'not json\n');
    expect((await both()).scan.mode).toBe('rebuilt');
    await writeFile(indexPath, JSON.stringify({ v: 1, root: '/elsewhere', horizon: 0 }) + '\n');
    expect((await both()).scan.mode).toBe('rebuilt');
    expect((await both()).scan.mode).toBe('incremental');
  });
});

// 2026-12-10: a host with 52 MB of index wrote all of it at every scan (every 30 minutes and at
// every server start). A scan now adds only the lines of the transcripts that changed.
describe('what a scan writes to the index file', () => {
  const indexFile = async () => ({ text: await readFile(indexPath, 'utf8'), ino: (await stat(indexPath)).ino });
  async function seed(files = 40) {
    for (let i = 0; i < files; i++) await write(`p/s${i}.jsonl`, [reply(`r${i}-1`, at(9, 30)), reply(`r${i}-2`, at(10))]);
    expect((await both()).scan.mode).toBe('rebuilt');
    return indexFile();
  }

  it('writes nothing when no transcript changed', async () => {
    const first = await seed();
    for (let i = 0; i < 5; i++) {
      const scan = (await both()).scan;
      expect(scan).toMatchObject({ mode: 'incremental', indexBytesWritten: 0 });
    }
    expect(await indexFile()).toEqual(first);
  });

  it('adds one transcript\'s line when one transcript grew, and the next scan reads it', async () => {
    const first = await seed();
    let written = 0;
    for (let round = 0; round < 10; round++) {
      await appendFile(file('p/s3.jsonl'), line(reply(`grow-${round}`, at(11, round))));
      const scan = (await both()).scan;
      expect(scan.mode).toBe('incremental');
      written += scan.indexBytesWritten!;
    }
    const after = await indexFile();
    // The same file, longer: its first bytes are the first write, untouched.
    expect(after.ino).toBe(first.ino);
    expect(after.text.startsWith(first.text)).toBe(true);
    expect(after.text.length - first.text.length).toBe(written);
    // Ten scans wrote less than the whole index once, where they used to write it ten times.
    expect(written).toBeLessThan(first.text.length);
    expect((await both()).records.map(r => r.responseId)).toContain('grow-9');
  });

  // 2026-12-19: every save still serialized and hashed every entry to find the few that changed, about
  // 150 MB of strings on the Mac's 74 MB index, at every server start and every 30 minutes. A scan now
  // makes the lines of only the transcripts whose entry changed; one that grows with the store fails here.
  it('makes the lines of only the transcripts whose entry changed', async () => {
    await seed(40);
    await appendFile(file('p/s3.jsonl'), line(reply('grow', at(11))));
    let made = _entryLinesMadeForTesting();
    expect((await both()).scan).toMatchObject({ mode: 'incremental', filesUnchanged: 39 });
    expect(_entryLinesMadeForTesting() - made).toBe(1);
    made = _entryLinesMadeForTesting();
    expect((await both()).scan).toMatchObject({ mode: 'incremental', indexBytesWritten: 0 });
    expect(_entryLinesMadeForTesting() - made).toBe(0);
    // The horizon moving past every file's responses changes every entry: all are written again, and
    // the file read back gives the same answers and needs nothing more.
    const later = NOW + INDEX_HORIZON_MS + 86_400_000;
    const window = { now: later, since: new Date(later - 3 * 3_600_000).toISOString(), until: new Date(later).toISOString() };
    made = _entryLinesMadeForTesting();
    expect((await both(window)).scan.mode).toBe('incremental');
    expect(_entryLinesMadeForTesting() - made).toBe(40);
    made = _entryLinesMadeForTesting();
    expect((await both(window)).scan).toMatchObject({ mode: 'incremental', indexBytesWritten: 0 });
    expect(_entryLinesMadeForTesting() - made).toBe(0);
  });

  it('forgets a transcript that is gone', async () => {
    await seed(3);
    await rm(file('p/s1.jsonl'));
    const scan = (await both()).scan;
    expect(scan.mode).toBe('incremental');
    expect(scan.indexBytesWritten).toBeLessThan(400);
    expect((await both()).scan).toMatchObject({ mode: 'incremental', files: 2, indexBytesWritten: 0 });
  });

  it('is written whole once it would pass one and a half times its live lines, and stays bounded', async () => {
    _setIndexGrowSlackForTesting(0);
    const first = await seed(4);
    let wholeWrites = 0;
    for (let round = 0; round < 12; round++) {
      await appendFile(file('p/s0.jsonl'), line(reply(`grow-${round}`, at(11, round))));
      const before = await indexFile();
      await both();
      const after = await indexFile();
      if (after.ino !== before.ino) wholeWrites++;
      const live = after.text.split('\n').filter(Boolean).reduce((m, l) => { const r = JSON.parse(l); return r.p ? m.set(r.p, l.length + 1) : m; }, new Map<string, number>());
      const liveBytes = [...live.values()].reduce((a, b) => a + b, 0);
      expect(after.text.length).toBeLessThanOrEqual(1.5 * liveBytes + 200);
    }
    expect(wholeWrites).toBeGreaterThan(0);
    expect(wholeWrites).toBeLessThan(12);
    expect(first.text.length).toBeGreaterThan(0);
  });

  it('a whole write that never closed is not this module\'s file: the index is built again', async () => {
    const first = await seed(4);
    const lines = first.text.split('\n').filter(Boolean);
    expect(JSON.parse(lines.at(-1)!).end).toBeTypeOf('number');
    await writeFile(indexPath, lines.slice(0, -1).map(l => l + '\n').join(''));
    expect((await both()).scan.mode).toBe('rebuilt');
    expect((await both()).scan).toMatchObject({ mode: 'incremental', indexBytesWritten: 0 });
  });

  it('opens an index an older version wrote, and writes it whole in the new layout', async () => {
    const first = await seed(5);
    const rows = first.text.split('\n').filter(Boolean).map(l => JSON.parse(l));
    const old = [{ ...rows[0], v: 1 }, ...rows.filter(r => r.p)].map(r => JSON.stringify(r) + '\n').join('');
    await writeFile(indexPath, old);
    const scan = (await both()).scan;
    expect(scan).toMatchObject({ mode: 'incremental', filesUnchanged: 5 });
    expect(JSON.parse((await indexFile()).text.split('\n')[0]!).v).toBe(2);
    expect((await both()).scan).toMatchObject({ mode: 'incremental', indexBytesWritten: 0 });
  });

  it('does not read a batch that never closed, and writes the file whole after it', async () => {
    const first = await seed(5);
    await appendFile(file('p/s2.jsonl'), line(reply('grown', at(11))));
    await both();
    const good = await indexFile();
    // A save that died part way: an entry line and half of another, no closing line.
    const lastEntry = good.text.split('\n').filter(l => l.includes('"p":')).pop()!;
    await appendFile(indexPath, lastEntry.replace('"z":', '"z":1') + '\n' + lastEntry.slice(0, 40));
    const scan = (await both()).scan;
    expect(scan.mode).toBe('incremental');
    const after = await indexFile();
    expect(after.ino).not.toBe(good.ino);
    for (const l of after.text.split('\n').filter(Boolean)) expect(() => JSON.parse(l)).not.toThrow();
    expect(first.text.length).toBeGreaterThan(0);
    expect((await both()).scan).toMatchObject({ mode: 'incremental', indexBytesWritten: 0 });
  });
});
