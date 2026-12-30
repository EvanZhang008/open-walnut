/**
 * Claude Code's own records of a moving session's folder (src/core/transfer/engine-records.ts), over two
 * folders of this machine standing in for the two hosts (tests/helpers/records-io.ts).
 *
 * Pinned: the folder's memory lands under the new folder's engine name and is checked by sha256; a memory
 * file already there is never written over (set aside, MEMORY.md keeps its lines); the raw transcript, its
 * subagents and tool results and the task list go to the move's archive; open task items, plans, pictures
 * and crons are named for the new session; the old folder's cron file is carried and later set aside; what
 * did not come is said.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
// The test server's session gate hears of a placed copy; on this (not a test) server it would ignore it.
const carried = vi.hoisted(() => [] as string[][]);
vi.mock('../../../src/providers/ephemeral-session-gate.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/providers/ephemeral-session-gate.js')>()),
  ownCarriedTranscript: (from: string, to: string, sid: string) => { carried.push([from, to, sid]); },
}));
import { bringFolderMemory, carryEngineRecords, finishEngineRecords, mergeMemoryIndex, openTaskLines, recordsLines, sessionCronLines, setAsideName, namedPaths } from '../../../src/core/transfer/engine-records.js';
import { encodeProjectPath } from '../../../src/core/session-file-reader.js';
import { folderRecordsIo, type FolderHosts } from '../../helpers/records-io.js';
import type { SessionHistoryMessage } from '../../../src/core/history-parse.js';

const SID = '11111111-2222-4333-8444-555555555555';
let root: string;
let hosts: FolderHosts;
let A: string;
let B: string;
let srcCwd: string;
let dstCwd: string;

const put = (f: string, text: string) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
const projects = (home: string, cwd: string) => path.join(home, '.claude', 'projects', encodeProjectPath(fs.realpathSync(cwd)));

beforeEach(() => {
  carried.length = 0;
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-engine-records-')));
  A = path.join(root, 'mac');
  B = path.join(root, 'cloud');
  srcCwd = path.join(A, 'tasks', 'vp-1');
  dstCwd = path.join(B, 'tasks', 'vp-1');
  for (const d of [srcCwd, dstCwd, path.join(A, '.claude'), path.join(B, '.claude')]) fs.mkdirSync(d, { recursive: true });
  hosts = { homes: { __local__: A, cloud: B }, writes: [], failWrite: new Set(), failRename: new Set() };
});
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

function seedSource(): void {
  const p = projects(A, srcCwd);
  put(path.join(p, `${SID}.jsonl`), '{"type":"user","uuid":"u1"}\n{"type":"assistant","uuid":"a1"}\n');
  put(path.join(p, SID, 'subagents', 'agent-x.jsonl'), '{"type":"user"}\n');
  put(path.join(p, SID, 'tool-results', 'r1.txt'), 'big output');
  put(path.join(p, 'memory', 'MEMORY.md'), '# Memory\n- [Rule](rule.md) - the VP rule\n');
  put(path.join(p, 'memory', 'rule.md'), 'The answer is 42.\n');
  put(path.join(A, '.claude', 'tasks', SID, '1.json'), JSON.stringify({ id: '1', subject: 'Ship the follow job', status: 'in_progress' }));
  put(path.join(A, '.claude', 'tasks', SID, '2.json'), JSON.stringify({ id: '2', subject: 'Old step', status: 'completed' }));
}

const input = (messages: SessionHistoryMessage[] = []) => ({
  sessionId: SID, sourceHost: '__local__', targetHost: 'cloud', sourceCwd: srcCwd, targetCwd: dstCwd,
  sourceTaskDir: srcCwd, moveId: 'xf-1', messages, io: folderRecordsIo(hosts),
});

describe('carryEngineRecords', () => {
  it('places the folder\'s memory under the new folder, archives the transcript, sidecar and task list, and names open items', async () => {
    seedSource();
    const { carry, lines } = await carryEngineRecords(input());
    const mem = path.join(projects(B, dstCwd), 'memory');
    expect(fs.readFileSync(path.join(mem, 'rule.md'), 'utf8')).toBe('The answer is 42.\n');
    expect(fs.readFileSync(path.join(mem, 'MEMORY.md'), 'utf8')).toContain('[Rule](rule.md)');
    expect(carry.memory).toMatchObject({ files: 2, placed: 2, same: 0, setAside: [], verified: true });
    const archive = path.join(B, '.open-walnut-transfers', 'xf-1', 'claude');
    expect(fs.readFileSync(path.join(archive, `${SID}.jsonl`), 'utf8')).toContain('"a1"');
    expect(fs.existsSync(path.join(archive, SID, 'subagents', 'agent-x.jsonl'))).toBe(true);
    expect(fs.existsSync(path.join(archive, SID, 'tool-results', 'r1.txt'))).toBe(true);
    expect(carry.sidecar).toMatchObject({ files: 2 });
    expect(fs.existsSync(path.join(archive, 'tasks', '1.json'))).toBe(true);
    expect(carry.tasks?.open).toEqual(['#1 [in_progress] Ship the follow job']);
    expect(carry.missed).toEqual([]);
    const text = lines.join('\n');
    expect(text).toContain(mem);
    expect(text).toContain('Ship the follow job');
    expect(text).not.toContain('Old step');
    // The old host's records stay as they were.
    expect(fs.existsSync(path.join(projects(A, srcCwd), 'memory', 'rule.md'))).toBe(true);
  });

  it('a transcript that takes minutes to cross leaves the tool results their own time: they come too', async () => {
    seedSource();
    const io = folderRecordsIo(hosts);
    let late = 0;
    const now = vi.spyOn(Date, 'now').mockImplementation(() => 1_798_000_000_000 + late);
    try {
      const slow = { ...io, relay: async (...a: Parameters<typeof io.relay>) => { const r = await io.relay(...a); if (a[1].endsWith(`${SID}.jsonl`)) late += 300_000; return r; } };
      const { carry } = await carryEngineRecords({ ...input(), io: slow });
      expect(late).toBeGreaterThan(0);
      expect(carry.sidecar).toMatchObject({ files: 2 });
      expect(carry.missed).toEqual([]);
    } finally { now.mockRestore(); }
  });

  it('tool results that cannot be listed are named as left behind, never passed over', async () => {
    seedSource();
    const io = folderRecordsIo(hosts);
    const { carry } = await carryEngineRecords({ ...input(), io: { ...io, list: async (host, dir) => { if (dir.endsWith(`/${SID}`) && dir.includes('/projects/')) throw new Error('the link dropped'); return io.list(host, dir); } } });
    expect(carry.sidecar).toBeUndefined();
    expect(carry.missed.join('\n')).toContain('could not be listed on the old host (the link dropped)');
  });

  it('never writes over a memory file already there: the target\'s is set aside, and MEMORY.md keeps its own lines', async () => {
    seedSource();
    const mem = path.join(projects(B, dstCwd), 'memory');
    put(path.join(mem, 'MEMORY.md'), '# Memory\n- [Here](here.md) - only on the new host\n');
    put(path.join(mem, 'rule.md'), 'The answer was 41.\n');
    put(path.join(mem, 'here.md'), 'a note only the new host has\n');
    const { carry } = await carryEngineRecords(input());
    expect(fs.readFileSync(path.join(mem, 'rule.md'), 'utf8')).toBe('The answer is 42.\n');
    expect(fs.readFileSync(path.join(mem, setAsideName('rule.md', 'xf-1')), 'utf8')).toBe('The answer was 41.\n');
    const index = fs.readFileSync(path.join(mem, 'MEMORY.md'), 'utf8');
    expect(index).toContain('[Rule](rule.md)');
    expect(index).toContain('[Here](here.md)');
    expect(fs.readFileSync(path.join(mem, 'here.md'), 'utf8')).toBe('a note only the new host has\n');
    expect(carry.memory?.setAside.map((p) => path.basename(p)).sort()).toEqual(['MEMORY.before-xf-1.md', 'rule.before-xf-1.md']);
    expect(carry.memory?.verified).toBe(true);
    // The same move run again after a restart: its first result is set aside beside the original, never over it.
    put(path.join(mem, 'rule.md'), 'Changed meanwhile.\n');
    const again = await carryEngineRecords(input());
    expect(fs.readFileSync(path.join(mem, setAsideName('rule.md', 'xf-1')), 'utf8')).toBe('The answer was 41.\n');
    expect(fs.readFileSync(path.join(mem, setAsideName('rule.md', 'xf-1-2')), 'utf8')).toBe('Changed meanwhile.\n');
    expect(again.carry.memory?.verified).toBe(true);
  });

  describe('the memory of a git repository is one for its worktrees and subfolders, as Claude Code files it', () => {
    const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'protocol.file.allow=always', ...a], { cwd, stdio: 'pipe' });
    const repoAt = (dir: string) => { fs.mkdirSync(path.join(dir, 'sub', 'x'), { recursive: true }); put(path.join(dir, 'sub', 'x', 'a.txt'), 'a'); git(dir, 'init', '-q'); git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'a'); return dir; };
    const noted = (dir: string, note = 'The answer is 42.\n') => { const m = path.join(projects(A, dir), 'memory'); put(path.join(m, 'MEMORY.md'), '- [Rule](rule.md)\n'); put(path.join(m, 'rule.md'), note); };
    /** The session's transcript is under its own folder, whatever the repository. */
    const ranIn = (cwd: string) => { put(path.join(projects(A, cwd), `${SID}.jsonl`), '{"type":"user","uuid":"u1"}\n'); return cwd; };
    const arrived = (cwd = dstCwd) => path.join(projects(B, cwd), 'memory', 'rule.md');

    // Each row: where the session runs, given a repository, and whose memory Claude Code reads there (measured on 2.1.358).
    it.each<[string, (repo: string) => { cwd: string; memoryOf: string }]>([
      ['the repository itself', (r) => ({ cwd: r, memoryOf: r })],
      ['a subfolder', (r) => ({ cwd: path.join(r, 'sub', 'x'), memoryOf: r })],
      ['a worktree', (r) => { git(r, 'worktree', 'add', '-q', '../wt', '-b', 'wt'); return { cwd: path.join(r, '..', 'wt'), memoryOf: r }; }],
      ['a subfolder of a worktree', (r) => { git(r, 'worktree', 'add', '-q', '../wt', '-b', 'wt'); return { cwd: path.join(r, '..', 'wt', 'sub', 'x'), memoryOf: r }; }],
      ['a worktree of a bare store', (r) => { const b = path.join(r, '..', 'store.git'); git(r, 'clone', '-q', '--bare', r, b); git(b, 'worktree', 'add', '-q', '../bw', '-b', 'bw'); return { cwd: path.join(r, '..', 'bw'), memoryOf: b }; }],
      ['a submodule', (r) => { const s = repoAt(path.join(r, '..', 'super')); git(s, 'submodule', '--quiet', 'add', r, 'mod'); return { cwd: path.join(s, 'mod'), memoryOf: path.join(s, 'mod') }; }],
      ['a clone inside the repository', (r) => ({ cwd: repoAt(path.join(r, 'inner')), memoryOf: path.join(r, 'inner') })],
    ])('%s', async (_name, make) => {
      const { cwd, memoryOf } = make(repoAt(path.join(A, 'code', 'repo')));
      noted(memoryOf);
      const { carry } = await carryEngineRecords({ ...input(), sourceCwd: ranIn(path.resolve(cwd)) });
      expect(fs.readFileSync(arrived(), 'utf8')).toBe('The answer is 42.\n');
      expect(carry.memory).toMatchObject({ files: 2, placed: 2, verified: true });
      expect(carry.missed).toEqual([]);
    });

    it('on the new host too: the notes go where a session in a subfolder reads them, and those of the others there stand', async () => {
      seedSource();
      const there = repoAt(path.join(B, 'code', 'repo'));
      const mem = path.join(projects(B, there), 'memory');
      put(path.join(mem, 'rule.md'), 'The answer is 43, found since.\n');
      const cwd = path.join(there, 'sub', 'x');
      const { carry } = await carryEngineRecords({ ...input(), targetCwd: cwd, resume: true });
      expect(fs.readFileSync(path.join(mem, 'rule.md'), 'utf8')).toBe('The answer is 43, found since.\n');
      expect(fs.readFileSync(path.join(mem, 'rule.from-xf-1.md'), 'utf8')).toBe('The answer is 42.\n');
      expect(fs.existsSync(path.dirname(arrived(cwd)))).toBe(false);
      // The conversation is still filed under the session's own folder.
      expect(carry.resumed).toEqual({ path: path.join(projects(B, cwd), `${SID}.jsonl`) });
    });

    it('two tasks of one shared folder: each takes the memory along, and the old host keeps it for the other', async () => {
      const repo = ranIn(repoAt(path.join(A, 'code', 'repo')));
      noted(repo);
      const second = path.join(B, 'tasks', 'vp-2');
      fs.mkdirSync(second, { recursive: true });
      for (const targetCwd of [dstCwd, second]) {
        await carryEngineRecords({ ...input(), sourceCwd: repo, targetCwd, sharedCwd: true });
        expect(fs.readFileSync(arrived(targetCwd), 'utf8')).toBe('The answer is 42.\n');
        expect(fs.readFileSync(path.join(projects(A, repo), 'memory', 'rule.md'), 'utf8')).toBe('The answer is 42.\n');
      }
    });

    it('notes an older Claude Code left under the worktree\'s own name still come when the repository has none', async () => {
      const repo = repoAt(path.join(A, 'code', 'repo'));
      git(repo, 'worktree', 'add', '-q', '../wt', '-b', 'wt');
      const wt = ranIn(path.join(A, 'code', 'wt'));
      noted(wt);
      await carryEngineRecords({ ...input(), sourceCwd: wt });
      expect(fs.readFileSync(arrived(), 'utf8')).toBe('The answer is 42.\n');
    });

    it('a home kept in git: its memory is every folder\'s there, so it stays and the move says so', async () => {
      const base = folderRecordsIo(hosts);
      // Walnut's data folder kept in git (its sync), with a task's folder in it, is the same case.
      for (const [home, cwd] of [['/home/pier', '/home/pier/notes'], ['/home/pier/.open-walnut', '/home/pier/.open-walnut/tasks/t1']] as const) {
        const io = {
          ...base,
          realpath: async (h: string, p: string) => (p.startsWith(root) ? base.realpath(h, p) : p),
          exists: async (h: string, p: string) => p === `${home}/.git` || p === `${home}/.git/HEAD` || (p.startsWith(root) && base.exists(h, p)),
        };
        const { carry } = await carryEngineRecords({ ...input(), sourceCwd: cwd, io });
        expect(carry.memory).toBeUndefined();
        expect(carry.missed.join(' ')).toContain(`The memory of ${home} stays on the old host`);
      }
    });

    it('an empty memory folder of the repository does not hide the notes an older Claude Code left', async () => {
      const repo = repoAt(path.join(A, 'code', 'repo'));
      const sub = ranIn(path.join(repo, 'sub', 'x'));
      noted(sub);
      fs.mkdirSync(path.join(projects(A, repo), 'memory'), { recursive: true });
      await carryEngineRecords({ ...input(), sourceCwd: sub });
      expect(fs.readFileSync(arrived(), 'utf8')).toBe('The answer is 42.\n');
    });

    it('a .git folder that holds no repository is no reason to fail: the notes of the folder come', async () => {
      const dir = path.join(A, 'code', 'odd');
      fs.mkdirSync(path.join(dir, '.git'), { recursive: true });
      ranIn(dir);
      noted(dir);
      const { carry } = await carryEngineRecords({ ...input(), sourceCwd: dir });
      expect(carry.missed).toEqual([]);
      expect(fs.readFileSync(arrived(), 'utf8')).toBe('The answer is 42.\n');
    });

    it.each(['realpath', 'exists', 'list'] as const)('a host that does not answer (%s) is said: nothing is placed on a guess', async (op) => {
      const repo = repoAt(path.join(A, 'code', 'repo'));
      const sub = ranIn(path.join(repo, 'sub', 'x'));
      noted(repo);
      const there = repoAt(path.join(B, 'code', 'repo'));
      const base = folderRecordsIo(hosts);
      const drops = (h: string, p: string) => (op === 'list' ? h === '__local__' && p.endsWith('/memory') : h === 'cloud' && p.startsWith(there));
      const io = { ...base, [op]: async (h: string, p: string) => { if (drops(h, p)) throw new Error('the link dropped'); return (base[op] as (h: string, p: string) => Promise<unknown>)(h, p); } };
      const { carry } = await carryEngineRecords({ ...input(), sourceCwd: sub, targetCwd: path.join(there, 'sub', 'x'), io });
      expect(carry.memory).toBeUndefined();
      expect(carry.missed.join(' ')).toMatch(/memory did not come: .*the link dropped/);
      expect(hosts.writes.filter((w) => w.includes('/memory/'))).toEqual([]);
    });
  });

  it('a memory of over a thousand notes comes whole, its index first', async () => {
    seedSource();
    const from = path.join(projects(A, srcCwd), 'memory');
    for (let n = 0; n < 1100; n++) put(path.join(from, `a-note-${n}.md`), `note ${n}\n`);
    const { carry } = await carryEngineRecords(input());
    expect(carry.memory).toMatchObject({ files: 1102, placed: 1102, verified: true });
    expect(carry.missed).toEqual([]);
    expect(hosts.writes.find((w) => w.includes('/memory/'))).toMatch(/MEMORY\.md$/);
  });

  describe('brought after the move (left-memory.ts), beside a session that runs', () => {
    const late = (over: Record<string, unknown> = {}) => bringFolderMemory({ sessionId: SID, sourceHost: '__local__', targetHost: 'cloud', sourceCwd: srcCwd, targetCwd: dstCwd, moveId: 'xf-1', io: folderRecordsIo(hosts), ...over });
    const all = (dir: string) => Object.fromEntries(fs.readdirSync(dir).sort().map((n) => [n, fs.readFileSync(path.join(dir, n), 'utf8')]));

    it('no file there is changed or renamed, the index too; run again, it puts nothing there twice; the originals stay', async () => {
      seedSource();
      const from = path.join(projects(A, srcCwd), 'memory');
      const to = path.join(projects(B, dstCwd), 'memory');
      put(path.join(from, 'new.md'), 'only there\n');
      put(path.join(to, 'MEMORY.md'), '- [Mine](mine.md)\n');
      put(path.join(to, 'rule.md'), 'The answer is 7.\n');
      const [was, orig] = [all(to), all(from)];
      const out = await late();
      expect(out).toMatchObject({ missed: [], memory: { files: 3, placed: 3, setAside: [], verified: true } });
      const now = all(to);
      expect(now).toMatchObject(was);
      expect(now['new.md']).toBe('only there\n');
      expect(now['rule.from-xf-1.md']).toBe('The answer is 42.\n');
      expect(now['MEMORY.from-xf-1.md']).toBe(orig['MEMORY.md']);
      expect(await late()).toMatchObject({ memory: { placed: 0, same: 3 } });
      expect(all(to)).toEqual(now);
      expect(all(from)).toEqual(orig);
      expect(hosts.writes.filter((w) => w.startsWith('__local__'))).toEqual([]);
    });

    it('an index there that lists all of it already is enough', async () => {
      seedSource();
      const to = path.join(projects(B, dstCwd), 'memory');
      put(path.join(to, 'MEMORY.md'), '# Memory\n- [Mine](mine.md)\n- [Rule](rule.md) - the VP rule\n');
      expect(await late()).toMatchObject({ memory: { placed: 1, same: 1 } });
      expect(fs.readdirSync(to).sort()).toEqual(['MEMORY.md', 'rule.md']);
    });

    it('of a worktree removed since, by the repository it was made from', async () => {
      const repo = path.join(A, 'code', 'repo');
      fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
      put(path.join(repo, '.git', 'HEAD'), 'ref: refs/heads/main\n');
      put(path.join(projects(A, repo), 'memory', 'rule.md'), 'The answer is 42.\n');
      const removed = { sourceCwd: path.join(A, 'worktrees', 'gone'), sourceRepo: repo };
      expect((await late({ ...removed, sourceRepo: undefined })).memory).toBeUndefined();
      expect(await late(removed)).toMatchObject({ memory: { placed: 1 } });
    });

    it('a note the session there writes while its own is looked for stands: what came goes beside it', async () => {
      seedSource();
      const to = path.join(projects(B, dstCwd), 'memory');
      const base = folderRecordsIo(hosts);
      const io = { ...base, create: async (h: string, p: string, d: Buffer) => { if (p.endsWith('/rule.md') && !fs.existsSync(p)) put(p, 'written meanwhile\n'); return base.create(h, p, d); } };
      expect(await late({ io })).toMatchObject({ missed: [], memory: { placed: 2, verified: true } });
      expect(fs.readFileSync(path.join(to, 'rule.md'), 'utf8')).toBe('written meanwhile\n');
      expect(fs.readFileSync(path.join(to, 'rule.from-xf-1.md'), 'utf8')).toBe('The answer is 42.\n');
    });

    it('two tasks bring theirs into one folder at once: both notes are there', async () => {
      seedSource();
      const other = path.join(A, 'tasks', 'vp-2');
      fs.mkdirSync(other, { recursive: true });
      put(path.join(projects(A, other), 'memory', 'rule.md'), 'The answer is 9.\n');
      await Promise.all([late(), late({ sessionId: '99999999-2222-4333-8444-555555555555', sourceCwd: other, moveId: 'xf-2' })]);
      const to = path.join(projects(B, dstCwd), 'memory');
      expect([fs.readFileSync(path.join(to, 'rule.md'), 'utf8'), fs.readFileSync(path.join(to, 'rule.from-xf-2.md'), 'utf8')]).toEqual(['The answer is 42.\n', 'The answer is 9.\n']);
    });

    it('a home, wherever it lies, keeps its memory; of a folder that is gone only the memory under its own name comes', async () => {
      seedSource();
      put(path.join(projects(A, A), 'memory', 'rule.md'), 'of everything done there\n');
      const kept = await late({ sessionId: '99999999-2222-4333-8444-555555555555', sourceCwd: A });
      expect(kept.memory).toBeUndefined();
      expect(kept.missed.join(' ')).toContain('stays on the old host');
      const outer = path.join(A, 'code', 'outer');
      put(path.join(outer, '.git', 'HEAD'), 'ref: refs/heads/main\n');
      put(path.join(projects(A, outer), 'memory', 'rule.md'), 'of the repository around it\n');
      expect(await late({ sessionId: '99999999-2222-4333-8444-555555555555', sourceCwd: path.join(outer, 'gone') })).toEqual({ missed: [] });
    });

    it('nothing there is an answer; a host that does not answer is not', async () => {
      expect(await late()).toEqual({ missed: [] });
      seedSource();
      const base = folderRecordsIo(hosts);
      await expect(late({ io: { ...base, list: async () => { throw new Error('the link dropped'); } } })).rejects.toThrow('the link dropped');
      await expect(late({ io: { ...base, find: async () => ({ kind: 'unreachable' }) } })).rejects.toThrow('did not answer');
    });
  });

  it('into Walnut\'s data folder, whose notes other sessions share, theirs stand and what came is kept beside them', async () => {
    seedSource();
    const home = path.join(root, 'here', '.open-walnut');
    fs.mkdirSync(home, { recursive: true });
    const mem = path.join(projects(B, home), 'memory');
    put(path.join(mem, 'rule.md'), 'The answer is 43, found since.\n');
    put(path.join(mem, 'MEMORY.md'), '# Memory\n- [Here](here.md) - only here\n');
    const { carry, lines } = await carryEngineRecords({ ...input(), targetCwd: home });
    expect(fs.readFileSync(path.join(mem, 'rule.md'), 'utf8')).toBe('The answer is 43, found since.\n');
    expect(fs.readFileSync(path.join(mem, 'rule.from-xf-1.md'), 'utf8')).toBe('The answer is 42.\n');
    expect(fs.readFileSync(path.join(mem, 'MEMORY.md'), 'utf8')).toMatch(/Rule[\s\S]*Here/);
    expect(carry.memory?.beside?.map((p) => path.basename(p))).toEqual(['rule.from-xf-1.md']);
    expect(lines.join('\n')).toContain('merge what is still true');
  });

  it('a memory file the same on both hosts is left alone; one that cannot be written is said, and the check fails', async () => {
    seedSource();
    const mem = path.join(projects(B, dstCwd), 'memory');
    put(path.join(mem, 'rule.md'), 'The answer is 42.\n');
    hosts.failWrite!.add(path.join(mem, 'MEMORY.md'));
    const { carry, lines } = await carryEngineRecords(input());
    expect(carry.memory).toMatchObject({ same: 1, placed: 0, verified: false });
    expect(carry.missed.join(' ')).toContain('Memory note MEMORY.md did not come');
    expect(lines.join('\n')).toContain('Not carried:');
  });

  it('a session whose transcript is not on the old host carries the folder\'s memory still and says what is missing', async () => {
    const p = projects(A, srcCwd);
    put(path.join(p, 'memory', 'MEMORY.md'), '- a note\n');
    const { carry } = await carryEngineRecords({ ...input(), io: { ...folderRecordsIo(hosts), find: async () => ({ kind: 'none' as const }) } });
    expect(carry.memory?.placed).toBe(1);
    expect(carry.transcript).toBeUndefined();
    expect(carry.missed[0]).toContain('transcript was not found');
  });

  it('plans and pictures the conversation names come along, beside (never over) a file already there; pictures in the task stay with its work', async () => {
    seedSource();
    const plan = path.join(A, '.claude', 'plans', 'brave-plan.md');
    put(plan, '# Plan\n');
    put(path.join(B, '.claude', 'plans', 'brave-plan.md'), '# Another plan\n');
    const shot = path.join(root, 'shots', 'screen.png');
    put(shot, 'PNG');
    const inTask = path.join(srcCwd, 'evidence', 'in-task.png');
    put(inTask, 'PNG2');
    const messages: SessionHistoryMessage[] = [
      { role: 'assistant', text: `Plan written to ${plan}.`, timestamp: 't1' },
      { role: 'assistant', text: 'look', timestamp: 't2', tools: [{ name: 'Read', input: { file_path: shot } }, { name: 'Read', input: { file_path: inTask } }] },
    ];
    const { carry } = await carryEngineRecords(input(messages));
    expect(fs.readFileSync(path.join(B, '.claude', 'plans', 'brave-plan.moved-xf-1.md'), 'utf8')).toBe('# Plan\n');
    expect(fs.readFileSync(path.join(B, '.claude', 'plans', 'brave-plan.md'), 'utf8')).toBe('# Another plan\n');
    expect(carry.images).toHaveLength(1);
    expect(carry.images![0].from).toBe(shot);
    expect(fs.readFileSync(carry.images![0].to, 'utf8')).toBe('PNG');
  });

  it('the folder\'s cron file is carried when the work did not bring it, and set aside on the old host only after the move', async () => {
    seedSource();
    const crons = path.join(srcCwd, '.claude', 'scheduled_tasks.json');
    put(crons, '[{"cron":"*/5 * * * *"}]');
    const { carry, lines } = await carryEngineRecords(input());
    expect(fs.readFileSync(path.join(dstCwd, '.claude', 'scheduled_tasks.json'), 'utf8')).toContain('*/5');
    expect(carry.crons?.durable).toMatchObject({ carried: true });
    expect(fs.existsSync(crons)).toBe(true);
    expect(lines.join('\n')).toContain('run only here');
    expect(await finishEngineRecords(carry, '__local__', 'xf-1', folderRecordsIo(hosts))).toContain('set aside');
    expect(fs.existsSync(crons)).toBe(false);
    expect(fs.existsSync(`${crons}.moved-xf-1`)).toBe(true);
  });

  it('the cron file of a folder other work shares stays and runs there, and that is said', async () => {
    seedSource();
    const crons = path.join(srcCwd, '.claude', 'scheduled_tasks.json');
    put(crons, '[{"cron":"*/5 * * * *"}]');
    const { carry } = await carryEngineRecords({ ...input(), sharedCwd: true });
    expect(fs.existsSync(path.join(dstCwd, '.claude', 'scheduled_tasks.json'))).toBe(false);
    expect(carry.missed.join(' ')).toContain('other sessions share them');
    await finishEngineRecords(carry, '__local__', 'xf-1', folderRecordsIo(hosts));
    expect(fs.existsSync(crons)).toBe(true);
  });

  it('of a plain folder others may work in, the memory comes (a copy) and the scheduled tasks stay', async () => {
    seedSource();
    const crons = path.join(srcCwd, '.claude', 'scheduled_tasks.json');
    put(crons, '[{"cron":"*/5 * * * *"}]');
    const { carry, lines } = await carryEngineRecords({ ...input(), held: 'plain', sharedCwd: true });
    expect(carry.memory).toMatchObject({ files: 2, placed: 2, verified: true });
    expect(fs.readFileSync(path.join(projects(B, dstCwd), 'memory', 'rule.md'), 'utf8')).toBe('The answer is 42.\n');
    expect(fs.readFileSync(path.join(projects(A, srcCwd), 'memory', 'rule.md'), 'utf8')).toBe('The answer is 42.\n');
    expect(lines.join('\n')).not.toContain('The memory of');
    expect(carry.missed.join(' ')).toContain('other sessions share them');
    expect(fs.existsSync(crons)).toBe(true);
  });

  it('a cron file the new folder has of its own is never set aside for: the old host\'s stays and runs there; one the work brought is', async () => {
    seedSource();
    const crons = path.join(srcCwd, '.claude', 'scheduled_tasks.json');
    put(crons, '[{"cron":"*/5 * * * *"}]');
    put(path.join(dstCwd, '.claude', 'scheduled_tasks.json'), '[{"cron":"0 1 * * *"}]');
    const own = await carryEngineRecords(input());
    expect(own.carry.crons?.durable).toBeUndefined();
    expect(own.carry.missed.join(' ')).toContain('scheduled tasks of its own');
    expect(await finishEngineRecords(own.carry, '__local__', 'xf-1', folderRecordsIo(hosts))).toBeNull();
    expect(fs.existsSync(crons)).toBe(true);
    expect(fs.readFileSync(path.join(dstCwd, '.claude', 'scheduled_tasks.json'), 'utf8')).toContain('0 1');
    // The same file (the work's copy brought it): the old one is set aside.
    put(path.join(dstCwd, '.claude', 'scheduled_tasks.json'), '[{"cron":"*/5 * * * *"}]');
    const same = await carryEngineRecords(input());
    expect(same.carry.crons?.durable).toMatchObject({ carried: false });
    expect(await finishEngineRecords(same.carry, '__local__', 'xf-1', folderRecordsIo(hosts))).toContain('set aside');
  });

  it('a home folder\'s memory and scheduled tasks are every session\'s there: they stay, and the move says so', async () => {
    const wrote: string[] = [];
    const base = folderRecordsIo(hosts);
    const io = {
      ...base,
      exists: async (h: string, p: string) => p === '/home/pier/.claude/scheduled_tasks.json' || base.exists(h, p),
      write: async (h: string, p: string, b: Buffer) => { wrote.push(p); return base.write(h, p, b); },
    };
    const { carry } = await carryEngineRecords({ ...input(), sourceCwd: '/home/pier', io });
    expect(carry.crons?.durable).toBeUndefined();
    expect(carry.missed.join(' ')).toContain('The scheduled tasks of /home/pier (/home/pier/.claude/scheduled_tasks.json) stay on the old host');
    expect(carry.missed.join(' ')).toContain('The memory of /home/pier stays on the old host');
    expect(carry.memory).toBeUndefined();
    expect(wrote.filter((p) => /scheduled_tasks|\/memory\//.test(p))).toEqual([]);
    // A home at a path no rule knows: the move of the work found it held, and that answer counts here too.
    const found = await carryEngineRecords({ ...input(), held: 'shared' });
    expect(found.carry.memory).toBeUndefined();
  });

  it('a move whose folder is not known places no memory and no crons, and says so', async () => {
    seedSource();
    const { carry, lines } = await carryEngineRecords({ ...input(), targetCwd: '' });
    expect(carry.memory).toBeUndefined();
    expect(carry.crons?.durable).toBeUndefined();
    expect(lines.join('\n')).toContain('folder is not known');
  });

  it('a set-aside that fails is said, never hidden', async () => {
    seedSource();
    const crons = path.join(srcCwd, '.claude', 'scheduled_tasks.json');
    put(crons, '[]');
    const { carry } = await carryEngineRecords(input());
    hosts.failRename!.add(crons);
    expect(await finishEngineRecords(carry, '__local__', 'xf-1', folderRecordsIo(hosts))).toContain('could not be set aside');
  });
});

describe('carryEngineRecords: the second tier (the new session forks a placed copy)', () => {
  const placedAt = () => path.join(projects(B, dstCwd), `${SID}.jsonl`);

  it('places the transcript under the new folder\'s engine name, checked against the archived copy, and the context names only the kept copy', async () => {
    seedSource();
    const { carry, lines } = await carryEngineRecords({ ...input(), resume: true });
    expect(carry.resumed).toEqual({ path: placedAt() });
    expect(carry.resumeRefused).toBeUndefined();
    // A test server may then fork that copy on the target (ephemeral-session-gate.ts ownCarriedTranscript).
    expect(carried).toEqual([['__local__', 'cloud', SID]]);
    expect(fs.readFileSync(placedAt())).toEqual(fs.readFileSync(path.join(projects(A, srcCwd), `${SID}.jsonl`)));
    expect(carry.transcript?.sha256).toMatch(/^[0-9a-f]{64}$/);
    const text = lines.join('\n');
    expect(text).toContain('A copy of the old session\'s raw transcript is kept at');
    expect(text).not.toContain('the text below lacks');
  });

  it('without the ask, nothing is placed in the target\'s engine dir beside the memory', async () => {
    seedSource();
    const { carry } = await carryEngineRecords(input());
    expect(carry.resumed).toBeUndefined();
    expect(fs.existsSync(placedAt())).toBe(false);
  });

  it('a copy an earlier try placed (the same bytes) is used again; an older one is kept beside the new, so a retry is never stuck on it', async () => {
    seedSource();
    await carryEngineRecords({ ...input(), resume: true });
    hosts.writes.length = 0;
    carried.length = 0;
    const again = await carryEngineRecords({ ...input(), resume: true });
    expect(again.carry.resumed).toEqual({ path: placedAt() });
    expect(carried).toEqual([['__local__', 'cloud', SID]]);
    expect(hosts.writes.filter((w) => w === `cloud:${placedAt()}`)).toEqual([]);
    put(placedAt(), '{"type":"user","uuid":"other"}\n');
    carried.length = 0;
    const other = await carryEngineRecords({ ...input(), resume: true });
    expect(other.carry.resumed).toEqual({ path: placedAt() });
    expect(other.carry.resumeRefused).toBeUndefined();
    expect(carried).toEqual([['__local__', 'cloud', SID]]);
    expect(fs.readFileSync(placedAt(), 'utf8')).toContain('"a1"');
    expect(fs.readFileSync(setAsideName(placedAt(), 'xf-1'), 'utf8')).toContain('"other"');
  });

  it('a transcript that did not come, or a copy that cannot be placed, leaves the move to the first tier with why', async () => {
    seedSource();
    hosts.failWrite!.add(placedAt());
    carried.length = 0;
    const failed = await carryEngineRecords({ ...input(), resume: true });
    expect(failed.carry.resumed).toBeUndefined();
    expect(carried).toEqual([]);
    expect(failed.carry.resumeRefused).toContain('could not be placed');
    expect(failed.lines.join('\n')).toContain('the text below lacks');
    const none = await carryEngineRecords({ ...input(), resume: true, io: { ...folderRecordsIo(hosts), find: async () => ({ kind: 'none' as const }) } });
    expect(none.carry.resumeRefused).toBe('the raw transcript did not come');
    expect(carried).toEqual([]);
  });
});

describe('engine records: the small rules', () => {
  it('session crons: CronCreate calls that are not durable, with a note when deletes followed', () => {
    const lines = sessionCronLines([
      { role: 'assistant', text: '', timestamp: 't', tools: [
        { name: 'CronCreate', input: { cron: '0 9 * * *', prompt: 'Check the build', recurring: true } },
        { name: 'CronCreate', input: { cron: '0 * * * *', prompt: 'durable one', durable: true } },
        { name: 'CronDelete', input: { id: 'x' } },
      ] },
    ]);
    expect(lines[0]).toBe('`0 9 * * *`: Check the build');
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain('CronDelete');
  });

  it('open task items skip completed ones', () => {
    expect(openTaskLines([{ id: 3, subject: 'A', status: 'pending', description: 'why' }, { id: 4, subject: 'B', status: 'completed' }, null])).toEqual(['#3 [pending] A: why']);
  });

  it('MEMORY.md union keeps the carried text first and adds only the lines the target alone had', () => {
    expect(mergeMemoryIndex('a\nb\n', 'b\nc\n')).toBe('a\nb\n\nc\n');
    expect(mergeMemoryIndex('a\n', 'a\n')).toBe('a\n');
  });

  it('nothing carried, nothing said', () => {
    expect(recordsLines({ missed: [] })).toEqual([]);
  });
});

describe('the paths a conversation names', () => {
  it('a long line with no space in it (a pasted blob) is read in one pass, and the paths beside it are still named', () => {
    // Every "/" could start a path: unbounded, this read took minutes, and nothing else ran meanwhile.
    const text = `${'/a'.repeat(200_000)} /tmp/x/shot.png ~/pics/y.jpeg /home/u/.claude/plans/p-1.md ~/.claude/plans/q.md`;
    const named = namedPaths([{ role: 'user', text, timestamp: '' }]);
    expect(named.images).toEqual(['/tmp/x/shot.png', '~/pics/y.jpeg']);
    expect(named.plans).toEqual(['/home/u/.claude/plans/p-1.md', '~/.claude/plans/q.md']);
  });
});
