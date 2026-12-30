/**
 * What a move decides about a task's files (work-plan.ts) and carries out (task-work.ts), over three
 * hosts whose daemons are the real move cores on three folders of this machine, with real git. The
 * packs themselves are pinned in tests/providers/transfer-pack-whole.test.ts.
 *
 * Pinned: the task's own work comes from wherever it is (its task directory, its isolated workspace, a
 * checkout or folder the session only reached into), the session goes on where it was, a return finds
 * the copies it left through every move since, and the look before a move says what the move then does.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { createMockConstants } from '../../helpers/mock-constants.js';
import { gitChildEnv } from '../../../src/lib/git-env.js';

const W = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const [f, o, p] = [require('node:fs'), require('node:os'), require('node:path')] as [typeof import('node:fs'), typeof import('node:os'), typeof import('node:path')];
  const root = f.realpathSync(f.mkdtempSync(p.join(o.tmpdir(), 'walnut-move-whole-')));
  return {
    root, home: (h: string) => p.join(root, h), taskDir: (h: string) => p.join(root, h, 'tasks', 'T1'),
    changes: [] as Array<{ repoRoot: string; files: Array<{ relPath: string; filePath: string; status: string; before: string; after: string; partial: boolean }> }>,
    known: {} as Record<string, string>,
    noRecord: false,
  };
});
vi.mock('../../../src/constants.js', () => createMockConstants('move-whole'));
vi.mock('../../../src/core/sessions/task-dir-place.js', () => ({
  taskDirForHost: async (_t: string, h: string) => W.taskDir(h),
  ensureTaskDirOnHost: async (_t: string, h: string) => { (await import('node:fs')).mkdirSync(W.taskDir(h), { recursive: true }); return { path: W.taskDir(h), host: h }; },
}));
vi.mock('../../../src/core/daemon-file-reader.js', () => ({
  DaemonNeedsUpgradeError: class extends Error {},
  DaemonFileReader: class { async listDirStrict(p: string) { return (await import('node:fs')).readdirSync(p); } },
}));
vi.mock('../../../src/core/session-changes.js', () => ({ computeSessionChanges: async () => ({ sessionId: 's', groups: W.changes, fileCount: W.changes.length, ...(W.noRecord ? { noRecord: true } : {}) }) }));
vi.mock('../../../src/core/hosts/host-profile.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/hosts/host-profile.js')>()),
  readHostProfile: async (h: string) => ({ observed: { reaches: {}, repoPaths: W.known[h] ? new Proxy({}, { get: (_t, k) => (String(k).includes('marina') ? { path: W.known[h] } : undefined) }) : {} } }),
  recordReach: async () => {},
}));

import { moveTaskWork, type MovedWork } from '../../../src/core/transfer/task-work.js';
import { leftCopiesOn } from '../../../src/core/transfer/left-copies.js';
import { planFiles, planWork } from '../../../src/core/transfer/work-plan.js';
import * as client from '../../../src/core/transfer/daemon-transfer-client.js';
import type { SessionRecord } from '../../../src/core/types.js';
import { createTransferPack, type TransferPackDeps } from '../../../src/providers/transfer-pack-core.js';
import { createTransferCore, type TransferCoreDeps } from '../../../src/providers/transfer-core.js';

const gitconfig = path.join(W.root, 'gitconfig');
fs.writeFileSync(gitconfig, '[user]\n\tname = Mover\n\temail = mover@example.com\n[init]\n\tdefaultBranch = main\n[protocol "file"]\n\tallow = always\n');
const env = { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: W.root, TMPDIR: W.root, GIT_CONFIG_GLOBAL: gitconfig, GIT_CONFIG_NOSYSTEM: '1', LANG: 'C' };
/** A real remote reached by an address no local folder has: git reads it from the bare repository. */
const URL = 'https://example.invalid/acme/marina.git';
const bare = path.join(W.root, 'remote.git');
fs.appendFileSync(gitconfig, `[url "${bare}"]\n\tinsteadOf = ${URL}\n`);
const guarded = ((cmd: string, args: string[], o: Record<string, unknown>) => {
  if (o.cwd !== '/' && !String(o.cwd).startsWith(W.root)) throw new Error('spawn outside the test root: ' + String(o.cwd));
  return spawn(cmd, args, o);
});
const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, env: gitChildEnv(env), stdio: 'pipe' }).toString('utf8').trim();
const write = (file: string, text: string): void => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const read = (file: string): string => fs.readFileSync(file, 'utf8');
/** Every file under `dir`, relative, git's own data left out. */
const files = (dir: string): string[] => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.relative(dir, path.join(e.parentPath, e.name))).filter((p) => !p.split('/').includes('.git')).sort();
const commit = (cwd: string, message: string): void => { git(cwd, 'add', '-A'); git(cwd, 'commit', '-q', '-m', message); };

const HOSTS = ['one', 'two', 'three'];
const sent: Array<{ host: string; cmd: string; p: Record<string, unknown> }> = [];
client.__setTransferConnectionResolverForTesting(async (host) => {
  if (!HOSTS.includes(host)) return [];
  const home = W.home(host);
  const pack = createTransferPack({ fs, path, crypto, spawn: guarded as unknown as TransferPackDeps['spawn'], env, home });
  const core = createTransferCore({ fs, path, crypto, spawn: guarded as unknown as TransferCoreDeps['spawn'], env, home });
  const answer = async (fn: () => Promise<unknown>): Promise<Record<string, unknown>> => {
    try { return { ok: true, ...(await fn() as Record<string, unknown>) }; } catch (err) { const e = err as Error & { code?: string }; return { ok: false, error: e.message, code: e.code ?? 'failed' }; }
  };
  return [{
    hasCapability: () => true,
    send: async (cmd, p) => {
      sent.push({ host, cmd, p });
      if (cmd === 'transfer.pack') return answer(() => pack.pack(p));
      if (cmd === 'transfer.scan') return answer(() => pack.scan(p));
      if (cmd === 'transfer.apply') return answer(() => pack.apply(p));
      if (cmd === 'transfer.recent') return answer(() => pack.recent(p));
      if (cmd === 'transfer.realpath') return answer(async () => ({ path: fs.realpathSync(String(p.path).replace(/^~/, home)) }));
      if (cmd === 'fs.writePart') return answer(() => core.writePart(p, { boundHome: null, origin: null }));
      if (cmd === 'fs.readRange') {
        const buf = fs.readFileSync(String(p.path).replace(/^~/, home));
        const part = buf.subarray(Number(p.start), Number(p.start) + Number(p.length));
        return { ok: true, data: part.toString('base64'), bytesRead: part.length, fileSize: buf.length };
      }
      return { ok: false, error: `${cmd} is not in this test daemon`, code: 'unknown' };
    },
  }];
});

let shared = '';
let moves = 0;
beforeEach(() => {
  for (const d of [...HOSTS, 'remote.git', 'code']) fs.rmSync(path.join(W.root, d), { recursive: true, force: true });
  for (const h of HOSTS) fs.mkdirSync(W.home(h), { recursive: true });
  W.changes = []; W.noRecord = false; W.known = {}; sent.length = 0;
  execFileSync('git', ['init', '-q', '--bare', bare], { env: gitChildEnv(env) });
  shared = path.join(W.root, 'code', 'one', 'marina');
  fs.mkdirSync(path.dirname(shared), { recursive: true });
  git(path.dirname(shared), 'clone', '-q', URL, shared);
  write(path.join(shared, 'a.txt'), 'a1\n'); write(path.join(shared, 'web/index.ts'), 'x\n');
  commit(shared, 'base'); git(shared, 'push', '-q', 'origin', 'main');
  fs.mkdirSync(W.taskDir('one'), { recursive: true });
});
afterAll(() => { client.__setTransferConnectionResolverForTesting(null); if (W.root.includes('walnut-move-whole-')) fs.rmSync(W.root, { recursive: true, force: true }); });

const session = (cwd: string, host = 'one', extra: Partial<SessionRecord> = {}): SessionRecord => ({ claudeSessionId: `s-${host}`, taskId: 'T1', cwd, host, ...extra }) as SessionRecord;
const move = (s: SessionRecord, to: string, more: Partial<Parameters<typeof moveTaskWork>[0]> = {}): Promise<MovedWork> =>
  moveTaskWork({ task: { id: 'T1', title: 'T' }, session: s, sourceHost: s.host!, targetHost: to, moveId: `xf-${++moves}`, ...more });
const wrote = (root: string, ...rel: string[]) => ({ repoRoot: root, files: rel.map((r) => ({ relPath: r, filePath: path.join(root, r), status: 'added', before: '', after: 'x', partial: false })) });

describe('the task\'s own files come from wherever they are', () => {
  it('a session in a folder of its task directory goes on in that folder, there and back', async () => {
    write(path.join(W.taskDir('one'), 'site/pages/index.html'), 'hi\n');
    const work = await move(session(path.join(W.taskDir('one'), 'site/pages')), 'two');
    expect(work.cwd).toBe(path.join(W.taskDir('two'), 'site/pages'));
    // And on the way back, in the folder it once left there.
    write(path.join(work.cwd, 'index.html'), 'hi again\n');
    const back = await move(session(work.cwd, 'two'), 'one', { leftOnTarget: work.leftCopies });
    expect(back.cwd).toBe(path.join(W.taskDir('one'), 'site/pages'));
    expect(read(path.join(back.cwd, 'index.html'))).toBe('hi again\n');
  }, 60_000);

  it('a task directory that is a repository itself arrives once, as that repository', async () => {
    const dir = W.taskDir('one');
    git(dir, 'init', '-q'); write(path.join(dir, 'plan.md'), 'plan\n'); commit(dir, 'mine'); write(path.join(dir, 'new.md'), 'new\n');
    const work = await move(session(dir), 'two');
    expect(work.pieces.map((p) => [p.kind, p.applied])).toEqual([['repo', true]]);
    expect(git(work.pieces[0]!.dest, 'log', '-1', '--format=%s')).toBe('mine');
    expect(read(path.join(work.pieces[0]!.dest, 'new.md'))).toBe('new\n');
    expect(fs.readdirSync(W.taskDir('two'))).toEqual([path.basename(work.pieces[0]!.dest)]);
  }, 60_000);

  it('files the session wrote in another checkout and in a plain folder ride, and stay where they are; a dot folder is named', async () => {
    const other = path.join(W.root, 'code', 'one', 'other');
    fs.mkdirSync(other); git(other, 'init', '-q'); write(path.join(other, 'o.txt'), 'o\n'); commit(other, 'other');
    write(path.join(other, 'mine.txt'), 'mine\n'); write(path.join(other, 'theirs.txt'), 'theirs\n');
    const scratch = path.join(W.root, 'code', 'one', 'scratch');
    write(path.join(scratch, 'draft.md'), 'draft\n'); write(path.join(scratch, 'not-mine.md'), 'no\n');
    write(path.join(W.home('one'), '.config/tool.json'), '{}\n');
    W.changes = [wrote(other, 'mine.txt'), wrote(scratch, 'draft.md'), wrote(W.home('one'), '.config/tool.json')];
    const work = await move(session(W.taskDir('one')), 'two');
    const t = W.taskDir('two');
    expect(read(path.join(t, 'other/mine.txt'))).toBe('mine\n');
    expect(fs.existsSync(path.join(t, 'other/theirs.txt'))).toBe(false);
    expect(read(path.join(t, 'files-elsewhere', scratch, 'draft.md'))).toBe('draft\n');
    expect(fs.existsSync(path.join(t, 'files-elsewhere', scratch, 'not-mine.md'))).toBe(false);
    expect(work.clearable).toEqual([]);
    expect(work.summary.join('\n')).toMatch(/1 file this task changed under dot folders .*\.config\/tool\.json/);
  }, 60_000);

  it('of a folder others may work in, only the files the task wrote go, the session continues beside them, and another task\'s stay unread', async () => {
    const notes = path.join(W.root, 'code/one/notes');
    write(path.join(notes, 'plans/mine.md'), 'mine\n'); write(path.join(notes, 'theirs.md'), 'another task\n'); write(path.join(notes, 'plans/theirs.md'), 'another task\n');
    const theirs = path.join(notes, 'their-repo');
    write(path.join(theirs, 'r.txt'), 'r\n'); git(theirs, 'init', '-q'); commit(theirs, 'theirs'); write(path.join(theirs, 'open.txt'), 'open\n');
    const ours = path.join(notes, 'our-repo');
    write(path.join(ours, 'o.txt'), 'o\n'); git(ours, 'init', '-q'); commit(ours, 'ours'); write(path.join(ours, 'new.txt'), 'new\n'); write(path.join(ours, 'not-ours.txt'), 'x\n');
    W.changes = [wrote(notes, 'plans/mine.md'), wrote(ours, 'new.txt')];
    const s = session(notes);
    const looked = planFiles(await planWork({ client, session: s, sourceHost: 'one', targetHost: 'two', moveId: 'look', sourceTaskDir: W.taskDir('one'), targetTaskDir: 'the task directory', existing: [], targetMoves: true, canInto: false, look: true }));
    const work = await move(s, 'two');
    expect(looked).toEqual(work.files);
    // The repository keeps its place beside the files, where the session's own paths lead.
    expect(files(W.taskDir('two'))).toEqual(['notes/our-repo/new.txt', 'notes/our-repo/o.txt', 'notes/plans/mine.md']);
    expect(work).toMatchObject({ cwd: path.join(W.taskDir('two'), 'notes'), held: 'shared' });
    expect(work.files.stays).toContainEqual(expect.objectContaining({ code: 'folder', names: [notes], why: expect.stringContaining('others may work there too') }));
    expect(work.summary.join('\n')).toMatch(/notes: not copied \(a folder outside the task directory.*only what this task's record says it wrote there\. Every other file there stayed, among them .*theirs\.md, .*their-repo\/\. If a command of this task made one of them, copy it from there\./);
    expect(files(notes)).toContain('plans/mine.md');
    // One whose record names nothing there: nothing rides, and the session goes on in the task directory.
    W.changes = [];
    const none = await move(session(notes), 'three');
    expect(none.cwd).toBe(W.taskDir('three'));
    expect(files(W.taskDir('three'))).toEqual([]);
  }, 60_000);

  it('of such a folder, everything the record names goes: a repository committed and never pushed, dot files, and past the cap what fits', async () => {
    const dir = path.join(W.root, 'code/one/projects');
    const tool = path.join(dir, 'newtool');
    write(path.join(tool, 'main.txt'), 'm\n'); git(tool, 'init', '-q'); commit(tool, 'the task made it');
    const theirs = path.join(dir, 'theirs');
    write(path.join(theirs, 't.txt'), 't\n'); git(theirs, 'init', '-q'); commit(theirs, 'not the task');
    write(path.join(dir, 'a.md'), 'a\n'); write(path.join(dir, '.gitignore'), 'x\n'); write(path.join(dir, '.github/workflows/ci.yml'), 'on: push\n'); write(path.join(dir, '.env'), 'KEY=made-up\n');
    fs.writeFileSync(path.join(dir, 'huge.bin'), ''); fs.truncateSync(path.join(dir, 'huge.bin'), 201 * 1024 * 1024);
    W.changes = [wrote(tool, 'main.txt'), wrote(theirs, 'only-read.txt'), wrote(dir, 'a.md', '.gitignore', '.github/workflows/ci.yml', '.env', 'huge.bin')];
    const work = await move(session(dir), 'two');
    const t = W.taskDir('two');
    expect(files(t)).toEqual(['projects/.github/workflows/ci.yml', 'projects/.gitignore', 'projects/a.md', 'projects/newtool/main.txt']);
    expect(git(path.join(t, 'projects/newtool'), 'log', '-1', '--format=%s')).toBe('the task made it');
    expect(work.files.stays).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'secret', names: ['.env'] }), expect.objectContaining({ code: 'large', names: ['huge.bin'] })]));
    expect(work.summary.join('\n')).toMatch(/theirs: nothing this task changed there is uncommitted.*1 commit there no remote has, none of them to a file of this task\./);
    expect(work.summary.join('\n')).not.toMatch(/dot folders/);
    // Only a key: nothing rides, and it is named as one.
    W.changes = [wrote(dir, '.env')];
    const key = await move(session(dir), 'three');
    expect(files(W.taskDir('three'))).toEqual([]);
    expect(key.files.stays).toContainEqual(expect.objectContaining({ code: 'secret', names: ['.env'] }));
    expect(key.summary.join('\n')).toMatch(/none could ride\.\n {2}Keys and sign-ins never move.*\.env/);
  }, 60_000);

  it('while what the task wrote in such a folder cannot be read, nothing moves', async () => {
    write(path.join(W.root, 'code/one/notes/mine.md'), 'mine\n');
    W.changes = null as never;
    await expect(move(session(path.join(W.root, 'code/one/notes')), 'two')).rejects.toMatchObject({ code: 'changes_unread', status: 503 });
    expect(fs.existsSync(W.taskDir('two')) ? files(W.taskDir('two')) : []).toEqual([]);
  }, 60_000);

  it.each([['its transcript is gone', {}, true], ['another engine ran it', { engine: 'codex' }, false]] as const)('with no record of what the task wrote (%s), it moves and says that nothing says it', async (_why, extra, gone) => {
    const notes = path.join(W.root, 'code/one/notes');
    write(path.join(notes, 'mine.md'), 'mine\n');
    W.noRecord = gone;
    const s = session(notes, 'one', extra as Partial<SessionRecord>);
    const looked = planFiles(await planWork({ client, session: s, sourceHost: 'one', targetHost: 'two', moveId: 'look', sourceTaskDir: W.taskDir('one'), targetTaskDir: 'the task directory', existing: [], targetMoves: true, canInto: false, look: true }));
    const work = await move(s, 'two');
    expect(files(W.taskDir('two'))).toEqual([]);
    expect(looked).toEqual(work.files);
    expect(looked.stays).toContainEqual(expect.objectContaining({ words: expect.stringContaining(`No record says which files this task wrote in ${notes}`) }));
    expect(work.summary.join('\n')).not.toMatch(/its record names no file/);
  }, 60_000);

  it('a session that worked in a folder of the home\'s own dot folder (a skill) takes what it wrote there, and still leaves the other settings', async () => {
    const skill = path.join(W.home('one'), '.tools/skills/tides');
    write(path.join(skill, 'SKILL.md'), 's\n'); write(path.join(skill, '.config/run.toml'), 'r\n');
    write(path.join(W.home('one'), '.tools/settings.json'), '{}\n');
    W.changes = [wrote(skill, 'SKILL.md', '.config/run.toml'), wrote(path.join(W.home('one'), '.tools'), 'settings.json')];
    const work = await move(session(skill), 'two');
    expect(files(W.taskDir('two'))).toEqual(['tides/.config/run.toml', 'tides/SKILL.md']);
    expect(work.cwd).toBe(path.join(W.taskDir('two'), 'tides'));
    expect(work.summary.join('\n')).toMatch(/1 file this task changed under dot folders .*settings\.json/);
  }, 60_000);

  it('a repository inside another, both in such a folder, are set up the outer one first, whatever order the record names them in', async () => {
    const dir = path.join(W.root, 'code/one/projects');
    const [tool, lib] = [path.join(dir, 'tool'), path.join(dir, 'tool/lib')];
    write(path.join(tool, 't.txt'), 't\n'); git(tool, 'init', '-q'); commit(tool, 'theirs'); write(path.join(tool, 'ours.txt'), 'o\n'); git(tool, 'add', 'ours.txt'); git(tool, 'commit', '-q', '-m', 'ours'); write(path.join(tool, 't2.txt'), 't2\n');
    write(path.join(lib, 'l.txt'), 'l\n'); git(lib, 'init', '-q'); commit(lib, 'lib'); write(path.join(lib, 'l2.txt'), 'l2\n');
    write(path.join(dir, 'n.md'), 'n\n');
    W.changes = [wrote(lib, 'l2.txt'), wrote(tool, 't2.txt', 'ours.txt'), wrote(dir, 'n.md')];
    const work = await move(session(dir), 'two');
    expect(work.pieces.map((p) => [p.source, p.applied])).toEqual([[dir, true], [tool, true], [lib, true]]);
    expect(files(W.taskDir('two'))).toEqual(['projects/n.md', 'projects/tool/lib/l.txt', 'projects/tool/lib/l2.txt', 'projects/tool/ours.txt', 'projects/tool/t.txt', 'projects/tool/t2.txt']);
    // One history: what others committed under the task's own commit came along, and it is said.
    expect(work.summary.join('\n')).toMatch(/tool: 1 of its commits no remote has is to files this task's record does not name; it came too/);
  }, 60_000);

  it('an edit in a submodule of the shared checkout is no part of it, and still comes', async () => {
    const lib = path.join(shared, 'lib');
    fs.mkdirSync(lib); git(lib, 'init', '-q'); write(path.join(lib, 'l.txt'), 'l\n'); commit(lib, 'lib'); write(path.join(lib, 'mine.txt'), 'mine\n');
    W.changes = [wrote(lib, 'mine.txt')];
    await move(session(shared), 'two');
    expect(read(path.join(W.taskDir('two'), 'lib/mine.txt'))).toBe('mine\n');
  }, 60_000);

  it('a changed file the record does not name never rides, is named before and after, and the new session is told where it is', async () => {
    write(path.join(shared, 'mine.txt'), 'mine\n'); write(path.join(shared, 'generated.txt'), 'by a script, or by another\n');
    W.changes = [wrote(shared, 'mine.txt')];
    const s = session(shared);
    const looked = planFiles(await planWork({ client, session: s, sourceHost: 'one', targetHost: 'two', moveId: 'look', sourceTaskDir: W.taskDir('one'), targetTaskDir: 'the task directory', existing: [], targetMoves: true, canInto: false, look: true }));
    const work = await move(s, 'two');
    expect(looked).toEqual(work.files);
    expect(files(path.join(W.taskDir('two'), 'marina'))).toEqual(['a.txt', 'mine.txt', 'web/index.ts']);
    expect(work.files.stays).toContainEqual(expect.objectContaining({ code: 'others', names: ['generated.txt'] }));
    expect(work.summary.join('\n')).toContain('(generated.txt). If a command of this task made one of them, copy it from there.');
    expect(read(path.join(shared, 'generated.txt'))).toBe('by a script, or by another\n');
    // With no file of its own there, the same is said of all of them.
    W.changes = [];
    const none = await move(session(shared), 'three');
    expect(none.files.stays).toContainEqual(expect.objectContaining({ code: 'others', names: ['generated.txt', 'mine.txt'] }));
    expect(none.summary.join('\n')).toContain('if a command of this task did, copy what it made from there');
    // Nor when the session goes on in the clone its task directory has of it.
    git(W.taskDir('one'), 'clone', '-q', URL, path.join(W.taskDir('one'), 'marina'));
    git(path.join(W.taskDir('one'), 'marina'), 'checkout', '-q', '-b', 'task/own');
    write(path.join(W.taskDir('one'), 'marina/own.txt'), 'own\n');
    const own = await move(session(shared), 'two');
    expect(own.files.stays).toContainEqual(expect.objectContaining({ code: 'others', names: ['generated.txt', 'mine.txt'] }));
  }, 60_000);

  it('the isolated workspace rides whole when the session ran somewhere else', async () => {
    const ws = path.join(W.root, 'code', 'one', 'ws');
    git(shared, 'worktree', 'add', '-q', '-b', 'task/ws', ws); write(path.join(ws, 'w.txt'), 'w\n'); commit(ws, 'in the workspace');
    const work = await move(session(W.taskDir('one')), 'two', { ownRoots: [ws] });
    expect(git(path.join(W.taskDir('two'), 'ws'), 'log', '-1', '--format=%s')).toBe('in the workspace');
    expect(work.ownRootsMoved).toEqual([ws]);
    // One that is gone never stops the move.
    const gone = await move(session(W.taskDir('one')), 'three', { ownRoots: [path.join(W.root, 'code', 'one', 'gone')] });
    expect(gone.summary.join('\n')).toMatch(/gone: the task's isolated workspace could not be packed/);
  }, 60_000);

  it('a clean clone is cloned again; when that cannot be done it is named and the move goes on', async () => {
    const ref = path.join(W.taskDir('one'), 'ref');
    git(W.taskDir('one'), 'clone', '-q', URL, ref);
    const work = await move(session(W.taskDir('one')), 'two');
    expect(git(path.join(W.taskDir('two'), 'ref'), 'rev-parse', 'HEAD')).toBe(git(ref, 'rev-parse', 'HEAD'));
    expect(work.cleanRepos).toEqual([]);
    git(ref, 'remote', 'set-url', 'origin', 'https://example.invalid/none/none.git');
    write(path.join(ref, '.git/info/exclude'), 'local.config\n'); write(path.join(ref, 'local.config'), 'port=1\n');
    const unreached = await move(session(W.taskDir('one')), 'three');
    expect(unreached.cleanRepos).toMatchObject([{ source: ref, why: expect.stringContaining('could not be cloned again there') }]);
    expect(unreached.pieces.every((p) => p.applied)).toBe(true);
    expect(unreached.files.stays).toContainEqual(expect.objectContaining({ names: [ref], again: true }));
    expect(unreached.files.stays).toContainEqual(expect.objectContaining({ code: 'ignored', names: ['local.config'] }));
  }, 60_000);
});

describe('a session that only read a shared checkout goes on in one', () => {
  beforeEach(() => { write(path.join(shared, 'c.txt'), 'c\n'); commit(shared, 'not pushed'); });

  it('in the new host\'s own checkout, in the same folder of it, untouched', async () => {
    const there = path.join(W.root, 'code', 'two', 'boats');
    fs.mkdirSync(path.dirname(there), { recursive: true }); git(path.dirname(there), 'clone', '-q', URL, there);
    W.known.two = there;
    const work = await move(session(path.join(shared, 'web')), 'two');
    expect(work.cwd).toBe(path.join(there, 'web'));
    expect(git(there, 'status', '--porcelain')).toBe('');
    expect(sent.filter((s) => s.host === 'two' && s.cmd === 'transfer.apply' && String(s.p.dest).includes('marina'))).toEqual([]);
    expect(work.summary.join('\n')).toContain(`The session continues in ${there}/web, two's own checkout of it (main at `);
  }, 60_000);

  it('in a new clone at the newest commit its remote has, when the new host has none', async () => {
    const work = await move(session(path.join(shared, 'web')), 'two');
    expect(work.cwd).toBe(path.join(W.taskDir('two'), 'marina/web'));
    expect(git(path.join(W.taskDir('two'), 'marina'), 'log', '--format=%s')).toBe('base');
    expect(work.summary.join('\n')).toContain('1 commit of the shared checkout is on no remote and stayed');
  }, 60_000);
});

describe('a return finds the copies it left', () => {
  it('through another host, also when the folder got another name on the way', async () => {
    const home = path.join(W.taskDir('one'), 'marina');
    git(W.taskDir('one'), 'clone', '-q', URL, home);
    write(path.join(home, 'work.txt'), 'one\n'); commit(home, 'first'); write(path.join(home, 'open.txt'), 'open\n');
    // Host two holds something else by that name.
    write(path.join(W.taskDir('two'), 'marina/note.txt'), 'taken\n');
    const s1 = session(home, 'one');
    const toTwo = await move(s1, 'two');
    expect(toTwo.cwd).toBe(path.join(W.taskDir('two'), 'marina-2'));
    const s2 = session(toTwo.cwd, 'two', { engineSwitch: { fromSessionId: 's-one', at: '', carriedTurns: 0, trimmedTurns: 0, fromHost: 'one', leftCopies: toTwo.leftCopies } });
    write(path.join(toTwo.cwd, 'work.txt'), 'two\n'); git(toTwo.cwd, 'commit', '-q', '-am', 'second');
    const toThree = await move(s2, 'three');
    const s3 = session(toThree.cwd, 'three', { engineSwitch: { fromSessionId: 's-two', at: '', carriedTurns: 0, trimmedTurns: 0, fromHost: 'two', leftCopies: toThree.leftCopies } });
    write(path.join(toThree.cwd, 'work.txt'), 'three\n'); git(toThree.cwd, 'commit', '-q', '-am', 'third');

    const left = leftCopiesOn('one', s3, [s1, s2, s3]);
    expect(left).toMatchObject([{ path: home, now: toThree.cwd }]);
    const back = await move(s3, 'one', { leftOnTarget: left });
    expect(back.cwd).toBe(home);
    expect(git(home, 'log', '--format=%s').split('\n')).toEqual(['third', 'second', 'first', 'base']);
    expect(read(path.join(home, 'open.txt'))).toBe('open\n');
    expect(fs.readdirSync(W.taskDir('one')).filter((n) => n.startsWith('marina'))).toEqual(['marina']);
  }, 120_000);

  it('a repository inside it returns with it, into its old place or beside it into the new one', async () => {
    const home = path.join(W.taskDir('one'), 'marina');
    git(W.taskDir('one'), 'clone', '-q', URL, home);
    const helper = path.join(home, 'tools/helper');
    write(path.join(helper, 'run.sh'), 'one\n'); git(helper, 'init', '-q'); commit(helper, 'helper');
    const s1 = session(home);
    const toTwo = await move(s1, 'two');
    const there = path.join(toTwo.cwd, 'tools/helper');
    write(path.join(there, 'run.sh'), 'two\n'); commit(there, 'written on');
    const s2 = session(toTwo.cwd, 'two', { engineSwitch: { fromSessionId: 's-one', at: '', carriedTurns: 0, trimmedTurns: 0, fromHost: 'one', leftCopies: toTwo.leftCopies } });
    // The record names the copies through a link to the task directory, as /home is one on some hosts.
    const link = path.join(W.root, 'two-link');
    fs.rmSync(link, { force: true }); fs.symlinkSync(W.home('two'), link);
    const left = leftCopiesOn('one', s2, [s1, s2]).map((l) => ({ ...l, now: l.now!.replace(W.home('two'), link) }));
    const back = await move(s2, 'one', { leftOnTarget: left });
    expect(back.pieces.map((p) => [p.dest, p.applied, p.intoRefused?.why])).toEqual([[home, true, undefined], [helper, true, undefined]]);
    expect(read(path.join(helper, 'run.sh'))).toBe('two\n');
    // The old copy changed since: the repository goes beside it, and what is inside goes with it.
    write(path.join(home, 'a.txt'), 'changed here since\n');
    const beside = await move(s2, 'one', { leftOnTarget: left });
    expect(beside.cwd).toBe(path.join(W.taskDir('one'), 'marina-2'));
    expect(read(path.join(beside.cwd, 'tools/helper/run.sh'))).toBe('two\n');
    expect(read(path.join(home, 'a.txt'))).toBe('changed here since\n');
  }, 120_000);
});

describe('the look before a move', () => {
  it('says what the move then carries and leaves, and writes nothing', async () => {
    const clone = path.join(W.taskDir('one'), 'marina');
    git(W.taskDir('one'), 'clone', '-q', URL, clone);
    write(path.join(clone, 'new.txt'), 'n\n'); write(path.join(clone, '.env'), 'TOKEN=1\n'); write(path.join(W.taskDir('one'), 'plan.md'), 'plan\n');
    write(path.join(W.root, 'code/one/scratch/draft.md'), 'draft\n');
    W.changes = [wrote(path.join(W.root, 'code/one/scratch'), 'draft.md')];
    const tree = () => execFileSync('find', [W.root, '-newer', gitconfig, '-type', 'f', '-not', '-path', '*/remote.git/*'], { encoding: 'utf8' }).split('\n').sort();
    const before = tree();
    const s = session(clone);
    const plan = await planWork({ client, session: s, sourceHost: 'one', targetHost: 'two', moveId: 'look', sourceTaskDir: W.taskDir('one'), targetTaskDir: 'the task directory', existing: [], targetMoves: true, canInto: false, look: true });
    expect(tree()).toEqual(before);
    const looked = planFiles(plan);
    const moved = (await move(s, 'two')).files;
    expect(looked).toEqual(moved);
    expect(moved.goes.map((g) => g.code)).toEqual(['repository', 'folder', 'files']);
    expect(moved.stays).toEqual([expect.objectContaining({ code: 'secret', names: ['.env'], why: 'keys and sign-ins never move' })]);
  }, 60_000);
});
