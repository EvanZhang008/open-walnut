/**
 * Claude Code's own data of a session's folder, carried on a move to another host (task_move with
 * `carry_records`, the `move_carries_engine_data` experiment, and every org node that follows a new
 * leader: org/agents-follow.ts). A move starts a new session on the target with the conversation as
 * text (engine-switch.ts); without this, nothing of Claude Code's own dir went along. What goes, and
 * where (CD = the engine's dir on a host: the one the old transcript is under, `localClaudeProjectsDir`'s
 * parent for this machine's own daemon, else `~/.claude`; F = the engine's folder name of a cwd):
 *
 *   CD/projects/M(old)/memory/**        -> CD/projects/M(new)/memory/**   the folder's memory (M: the name of its
 *                                          repository, not of a worktree or subfolder: engine-memory-root.ts), read by the
 *                                          new session at its start. Never over a file already there: one
 *                                          that differs is set aside as `<name>.before-<move>` first and the
 *                                          carried one (the newer) takes its place; MEMORY.md keeps the lines
 *                                          only the target's held, so no note drops out of its index.
 *   CD/projects/F(old)/<sid>.jsonl      -> <move dir>/claude/<sid>.jsonl  the raw transcript, as it was
 *   CD/projects/F(old)/<sid>/**         -> <move dir>/claude/<sid>/**     subagent transcripts, tool results
 *   CD/tasks/<sid>/*.json               -> <move dir>/claude/tasks/        the task list (its open items are
 *                                          named in the carried context: the new session has another id)
 *   plans the conversation names        -> CD/plans/<name> on the target (beside, never over, one there)
 *   pictures it names outside the task  -> <move dir>/claude/images/
 *   <cwd>/.claude/scheduled_tasks.json  (a folder of the task's own; a shared one's stay: `sharedCwd`)
 *                                       -> the same place under the new cwd (when the task's work did not
 *                                          bring it), then set aside on the old host once the new session
 *                                          holds the task (finishEngineRecords), so its crons run on one host
 *   session crons (CronCreate, not durable) the conversation made: named for the new session to recreate
 *   <move dir>/claude/<sid>.jsonl       -> CD/projects/F(new)/<sid>.jsonl on the target, only for the second tier
 *                                          (`resume`: the new session forks it, engine-switch-records.ts): never over
 *                                          a file already there unless it is the same bytes (an earlier try of the move)
 *
 * The move's other pieces carry the task's work (task-work.ts); this adds only the engine's records. A piece
 * that did not come is said, never silent (`missed`), and the memory is checked on the target by sha256.
 * Nothing else of the engine's dir is read: not its settings, credentials, plugins, history or another
 * folder's records. All I/O goes through `RecordsIo` (defaultRecordsIo: the hosts' daemons).
 */
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { log } from '../../logging/index.js';
import type { SessionHistoryMessage } from '../history-parse.js';
import { extractImageFilePathFromInput, isImagePath } from '../history-parse.js';
import { encodeProjectPath, isSafeForProjectEncoding } from '../session-file-reader.js';
import { oneAtATime } from '../../lib/one-at-a-time.js';
import { interruptedByShutdown } from '../server-stopping.js';
import { errClause } from '../../utils/format.js';
import { LOCAL_HOST } from './planner.js';
import { transfersDir } from './workspace.js';
import { heldByPath, isWalnutDataFolder, type LeftFolder } from './held-folder.js';
import { memoryRootOn, realDirOn } from './engine-memory-root.js';
import { forEachBounded } from '../../providers/fs-find-core.js';
import type { EngineRecordsCarry, MissedPiece } from './carry-types.js';
export type { EngineRecordsCarry, MissedPiece } from './carry-types.js';

/** A piece that did not come: said in words (the new session's context) and kept by kind. */
function miss(out: EngineRecordsCarry, words: string, ...pieces: MissedPiece[]): void {
  out.missed.push(words);
  (out.missedPieces ??= []).push(...pieces);
}

export interface RecordsEntry { name: string; type: string; size?: number }

export interface RecordsIo {
  find(host: string, sid: string): Promise<{ kind: 'one'; path: string } | { kind: 'none' | 'unreachable' | 'many'; error?: string }>;
  realpath(host: string, p: string): Promise<string>;
  /** Null: the folder is not there. */
  list(host: string, dir: string): Promise<RecordsEntry[] | null>;
  read(host: string, p: string, maxBytes: number): Promise<Buffer | null>;
  /** Writes (replacing) and answers the sha256 the host stored. */
  write(host: string, p: string, data: Buffer): Promise<string>;
  /** As write, of a file that is not there: refused (EEXIST) when one is by then. */
  create(host: string, p: string, data: Buffer): Promise<string>;
  relay(fromHost: string, fromPath: string, toHost: string, toPath: string): Promise<{ bytes: number; sha256: string }>;
  rename(host: string, from: string, to: string): Promise<void>;
  exists(host: string, p: string): Promise<boolean>;
  engineDirOn(host: string): Promise<string>;
  moveDir(host: string, moveId: string): string;
}

export interface CarryRecordsInput {
  sessionId: string;
  sourceHost: string;
  targetHost: string;
  sourceCwd: string;
  targetCwd: string;
  /** The task directory on the source host: pictures inside it came with the task's work. */
  sourceTaskDir?: string;
  /** Other sessions may work in the source folder (a shared checkout, not the task's own): its scheduled tasks are
   *  theirs too, so they stay there and go on running there, and the new session is told. */
  sharedCwd?: boolean;
  moveId: string;
  /** The old session's context as read for the move (plans, pictures and crons it names). */
  messages: readonly SessionHistoryMessage[];
  /** The second tier: also place the transcript where the target's CLI resumes it (resumed, else resumeRefused). */
  resume?: boolean;
  /**
   * The old host is lost: the records come from a copy of its engine dir kept on `host` (the org nodes' standby copy,
   * session-carry.ts orgCarryCopy). Only what that copy holds comes (the transcript, its sidecar, the folder's memory,
   * the task list); what lives only on the old host (plans, pictures, the folder's scheduled tasks) is said as missed.
   */
  copy?: { host: string; engineDir: string; /** The engine's folder that holds this session's memory, when it is not the transcript's (SessionRecord.memoryFolder). */ memoryFolder?: string };
  /** The memory comes after the move (left-memory.ts), beside a session that runs: no file already there is changed. */
  late?: boolean;
  /** The old folder is gone and nothing says of which repository it was: only the memory under its own name is its. */
  ownNameOnly?: boolean;
  /** The old folder is one never copied whole (MovedWork.held), as the move of the work found it; unset: by its path. */
  held?: LeftFolder | null;
  io?: RecordsIo;
}

export const MEMORY_FILE_MAX = 5 * 1024 * 1024;
/** A repository worked in for months holds over a thousand notes. */
const MEMORY_FILES_MAX = 5000;
/** Notes copied at once: each is a few round trips to two hosts. */
const MEMORY_AT_ONCE = 8;
const SIDECAR_BYTES_MAX = 512 * 1024 * 1024;
const SIDECAR_FILES_MAX = 5000;
const TASK_FILE_MAX = 256 * 1024;
const PLANS_MAX = 20;
const IMAGES_MAX = 40;
const IMAGE_BYTES_MAX = 20 * 1024 * 1024;
/** The sidecar's copies end this long after they began, and so do the pictures': the move holds the task's messages while it
 *  carries. Counted from the move's start, a long conversation's own file (minutes on the link) left none for its tool results. */
const ARCHIVE_MS_MAX = 90_000;
const CRON_FILE = '.claude/scheduled_tasks.json';

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const join = (...p: string[]) => path.posix.join(...p);

/** The engine's folder name of `cwd` on `host` (its real path, as the CLI there names it), or null past its length. */
async function folderOn(io: RecordsIo, host: string, cwd: string): Promise<string | null> {
  if (!cwd) return null;
  return folderNamed(await io.realpath(host, cwd).catch(() => cwd));
}

const folderNamed = (real: string): string | null => (isSafeForProjectEncoding(real) ? encodeProjectPath(real) : null);

/**
 * The folder's memory, from where the old CLI kept it to where the new one reads it. `srcFolder`: the transcript's
 * folder, whose memory is taken when the repository's has none (a CLI from before memory was one per repository), and
 * from a copy, whose host does not hold the old folder.
 */
async function carryFolderMemory(io: RecordsIo, i: CarryRecordsInput, src: CarryRecordsInput, srcDir: string, srcFolder: string | null, dstDir: string, out: EngineRecordsCarry): Promise<void> {
  const stays = (dir: string) => miss(out, `The memory of ${dir} stays on the old host: every session that ran in that folder shares it.`, { kind: 'memory' });
  // Every session that ran in a home or temp folder writes its notes to that folder's one memory. Walnut's data folder is its agents' own.
  if (heldOf(i) === 'shared' || (i.late && await isHome(io, i.sourceHost, i.sourceCwd))) { stays(i.sourceCwd); return; }
  const root = i.copy || i.ownNameOnly ? null : await memoryRootOn(io, i.sourceHost, i.sourceCwd);
  // A repository that is a home or Walnut's data: its memory is about everything there, not this session's folder.
  const everyones = !!root && (heldByPath(root, i.sourceHost) !== null || (!!i.late && await isHome(io, i.sourceHost, root))) && root !== await realDirOn(io, i.sourceHost, i.sourceCwd);
  if (everyones) stays(root);
  const dstRoot = await memoryRootOn(io, i.targetHost, i.targetCwd);
  const dstName = folderNamed(dstRoot);
  const memoryOf = (name: string) => join(srcDir, 'projects', name, 'memory');
  const rootName = root && !everyones ? folderNamed(root) : null;
  // An empty folder is none: the notes may still lie where an older CLI kept them.
  const first = i.copy ? i.copy.memoryFolder : rootName;
  const srcName = first && (await io.list(src.sourceHost, memoryOf(first)))?.length ? first : srcFolder;
  if (!srcName || !dstName) { miss(out, 'The folder\'s memory could not be placed: a folder name is longer than Claude Code names a folder by.', { kind: 'memory' }); return; }
  // Others read and write that memory too: Walnut's data folder (every ask runs there, so its notes may be newer than
  // what this session brings back), and a repository the new folder is only a part or a worktree of.
  const shared = isWalnutDataFolder(i.targetCwd, i.targetHost) || dstRoot !== await realDirOn(io, i.targetHost, i.targetCwd);
  await carryMemory(io, src, memoryOf(srcName), join(dstDir, 'projects', dstName, 'memory'), shared, out);
  if (i.copy && !out.memory && !out.missedPieces?.some((p) => p.kind === 'memory')) miss(out, 'The standby\'s copy holds no memory of the old folder: if there was any, it stays on the old host.', { kind: 'memory' });
}

/**
 * The memory alone, for a task that moved without it (left-memory.ts). `memory` unset with nothing missed: the old
 * host holds none. Throws when a host did not answer, so the caller tries again.
 */
export async function bringFolderMemory({ sourceRepo, ...i }: Omit<CarryRecordsInput, 'messages' | 'copy' | 'late'> & { /** The repository the old folder was a worktree of, for one removed since. */ sourceRepo?: string }): Promise<Pick<EngineRecordsCarry, 'memory' | 'missed'>> {
  const io = i.io ?? testIo ?? defaultRecordsIo();
  const gone = !await io.exists(i.sourceHost, i.sourceCwd);
  const input: CarryRecordsInput = { ...i, ...(!gone ? {} : sourceRepo ? { sourceCwd: sourceRepo } : { ownNameOnly: true }), messages: [], late: true };
  const out: EngineRecordsCarry = { missed: [] };
  const found = await io.find(i.sourceHost, i.sessionId);
  if (found.kind === 'unreachable') throw new Error(`the old host did not answer${found.error ? ` (${found.error})` : ''}`);
  const srcFile = found.kind === 'one' ? found.path : null;
  const srcDir = srcFile ? path.posix.dirname(path.posix.dirname(path.posix.dirname(srcFile))) : await io.engineDirOn(i.sourceHost);
  const srcFolder = srcFile ? path.posix.basename(path.posix.dirname(srcFile)) : folderNamed(await realDirOn(io, i.sourceHost, i.sourceCwd));
  await carryFolderMemory(io, input, input, srcDir, srcFolder, await io.engineDirOn(i.targetHost), out);
  return out;
}

/** The host's home, wherever it lies: a move of the work sees that by itself (held). */
const isHome = async (io: RecordsIo, host: string, dir: string): Promise<boolean> => await realDirOn(io, host, dir) === await io.realpath(host, '~');

/** Every file under `dir` on `host` (relative paths), depth first, up to `max` files. */
async function walk(io: RecordsIo, host: string, dir: string, max: number): Promise<{ files: Array<{ rel: string; size: number }>; cut: boolean } | null> {
  const top = await io.list(host, dir);
  if (top === null) return null;
  const files: Array<{ rel: string; size: number }> = [];
  const queue: Array<{ rel: string; entries: RecordsEntry[] }> = [{ rel: '', entries: top }];
  while (queue.length) {
    const { rel, entries } = queue.shift()!;
    for (const e of entries) {
      if (e.name.endsWith('.walnut-part')) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.type === 'directory' || e.type === 'dir') {
        const sub = await io.list(host, join(dir, r));
        if (sub) queue.push({ rel: r, entries: sub });
      } else if (e.type === 'file') {
        if (files.length >= max) return { files, cut: true };
        files.push({ rel: r, size: e.size ?? 0 });
      }
    }
  }
  return { files, cut: false };
}

/** MEMORY.md as placed: the carried text, then the lines only the target's held (its own notes stay indexed). */
export function mergeMemoryIndex(carried: string, there: string): string {
  const have = new Set(carried.split('\n').map((l) => l.trim()).filter(Boolean));
  const extra = there.split('\n').filter((l) => l.trim() && !have.has(l.trim()));
  if (!extra.length) return carried;
  return `${carried.replace(/\n*$/, '\n')}\n${extra.join('\n')}\n`;
}

/** The setaside name of `p` for this move: `<base>.before-<move><ext>` (or `.from-<move>`, see freeName). */
export function setAsideName(p: string, moveId: string, mark: 'before' | 'from' = 'before'): string {
  const ext = path.posix.extname(p);
  return `${p.slice(0, p.length - ext.length)}.${mark}-${moveId}${ext}`;
}

/** A free name beside `p` for what this move sets aside (`mark`: before, what was there; from, what came). */
async function freeName(io: RecordsIo, host: string, p: string, moveId: string, mark: 'before' | 'from' = 'before'): Promise<string> {
  let name = setAsideName(p, moveId, mark);
  for (let k = 2; await io.exists(host, name); k++) name = setAsideName(p, `${moveId}-${k}`, mark);
  return name;
}

/** One at a time into one folder: tasks of one repository may arrive in it together, and each looks before it writes. */
const carryMemory = (io: RecordsIo, i: CarryRecordsInput, from: string, to: string, shared: boolean, out: EngineRecordsCarry): Promise<void> =>
  oneAtATime(`memory:${i.targetHost}:${to}`, () => carryMemoryInto(io, i, from, to, shared, out));

async function carryMemoryInto(io: RecordsIo, i: CarryRecordsInput, from: string, to: string, shared: boolean, out: EngineRecordsCarry): Promise<void> {
  const found = await walk(io, i.sourceHost, from, MEMORY_FILES_MAX).catch((e: unknown) => { if (i.late || interruptedByShutdown(e)) throw e; miss(out, `The folder's memory could not be listed on the old host (${errClause(e)}).`, { kind: 'memory' }); return undefined; });
  if (found === undefined || found === null) return;
  if (found.cut) miss(out, `The folder's memory holds more than ${MEMORY_FILES_MAX} files: only the first ${MEMORY_FILES_MAX} came.`, { kind: 'memory' });
  const m: NonNullable<EngineRecordsCarry['memory']> = { dir: to, files: found.files.length, placed: 0, same: 0, setAside: [], verified: true };
  out.memory = m;
  const one = async (f: { rel: string; size: number }, again = false): Promise<void> => {
    const target = join(to, f.rel);
    try {
      if (f.size > MEMORY_FILE_MAX) throw new Error(`it is over ${MEMORY_FILE_MAX / 1024 / 1024} MB`);
      const bytes = await io.read(i.sourceHost, join(from, f.rel), MEMORY_FILE_MAX);
      if (!bytes) throw new Error('it could not be read');
      const there = await io.exists(i.targetHost, target) ? await io.read(i.targetHost, target, MEMORY_FILE_MAX) : null;
      if (there && sha(there) === sha(bytes)) { m.same++; return; }
      let place = bytes;
      // The index there lists all of it already.
      if (there && i.late && f.rel === 'MEMORY.md' && mergeMemoryIndex(there.toString('utf8'), bytes.toString('utf8')) === there.toString('utf8')) { m.same++; return; }
      if (there && (i.late || (shared && f.rel !== 'MEMORY.md'))) {
        // Other sessions read and write this note too: theirs stands, what came is kept beside it.
        const earlier = i.late ? await io.read(i.targetHost, setAsideName(target, i.moveId, 'from'), MEMORY_FILE_MAX) : null;
        if (earlier && sha(earlier) === sha(bytes)) { m.same++; (m.beside ??= []).push(setAsideName(target, i.moveId, 'from')); return; }
        const beside = await freeName(io, i.targetHost, target, i.moveId, 'from');
        if (await (i.late ? io.create : io.write)(i.targetHost, beside, bytes) !== sha(bytes)) throw new Error('the copy on the new host does not match');
        (m.beside ??= []).push(beside);
        m.placed++;
        return;
      }
      if (there) {
        // The target's own copy is kept, never written over (an older one from an earlier move here, or another; a
        // rerun of this move after a restart sets its first result aside beside the original, never over it).
        const aside = await freeName(io, i.targetHost, target, i.moveId);
        await io.rename(i.targetHost, target, aside);
        m.setAside.push(aside);
        if (f.rel === 'MEMORY.md') place = Buffer.from(mergeMemoryIndex(bytes.toString('utf8'), there.toString('utf8')), 'utf8');
      }
      const stored = await (i.late ? io.create : io.write)(i.targetHost, target, place);
      if (stored !== sha(place)) throw new Error('the copy on the new host does not match');
      m.placed++;
    } catch (e) {
      if (interruptedByShutdown(e)) throw e;
      // The session there wrote that note since it was looked for: beside it, then.
      if (i.late && !again && /\bEEXIST\b/.test(String((e as Error)?.message))) return one(f, true);
      m.verified = false;
      miss(out, `Memory note ${f.rel} did not come: ${errClause(e)}.`, { kind: 'memory', name: f.rel });
    }
  };
  // The index first: a session reads the notes by it.
  const queue = [...found.files.filter((f) => f.rel === 'MEMORY.md'), ...found.files.filter((f) => f.rel !== 'MEMORY.md')];
  if (queue[0]?.rel === 'MEMORY.md') await one(queue.shift()!);
  // Every worker ends before the first failure is thrown, so nothing is written after this returns.
  const ends = await Promise.allSettled(Array.from({ length: MEMORY_AT_ONCE }, async () => { for (let f = queue.shift(); f; f = queue.shift()) await one(f); }));
  const failed = ends.find((e): e is PromiseRejectedResult => e.status === 'rejected');
  if (failed) throw failed.reason;
}

async function carrySidecar(io: RecordsIo, i: CarryRecordsInput, from: string, to: string, out: EngineRecordsCarry, by: number): Promise<void> {
  const found = await walk(io, i.sourceHost, from, SIDECAR_FILES_MAX).catch((e: unknown) => { if (interruptedByShutdown(e)) throw e; miss(out, `The subagent transcripts and tool results could not be listed on the old host (${errClause(e)}): they stayed at ${from}.`, { kind: 'subagents' }); return null; });
  if (!found || !found.files.length) return;
  let bytes = 0;
  let files = 0;
  for (const f of found.files) {
    if (bytes + f.size > SIDECAR_BYTES_MAX) { miss(out, `Subagent transcripts and tool results past ${SIDECAR_BYTES_MAX / 1024 / 1024} MB stayed on the old host at ${from}.`, { kind: 'subagents' }); break; }
    if (Date.now() > by) { miss(out, `Subagent transcripts and tool results past ${files} file(s) stayed on the old host at ${from} (the copy took too long).`, { kind: 'subagents' }); break; }
    try { bytes += (await io.relay(i.sourceHost, join(from, f.rel), i.targetHost, join(to, f.rel))).bytes; files++; } catch (e) { if (interruptedByShutdown(e)) throw e; miss(out, `${join(from, f.rel)} did not come: ${errClause(e)}.`, { kind: 'subagents', name: path.posix.basename(f.rel) }); }
  }
  if (found.cut) miss(out, `The session's sidecar holds more than ${SIDECAR_FILES_MAX} files: the rest stayed at ${from} on the old host.`, { kind: 'subagents' });
  out.sidecar = { files, bytes };
}

/** The task list's open items, one line each ("#3 [in_progress] Fix the build"). */
export function openTaskLines(items: unknown[]): string[] {
  const out: string[] = [];
  for (const raw of items) {
    const t = raw as { id?: unknown; subject?: unknown; status?: unknown; description?: unknown };
    if (!t || typeof t.subject !== 'string' || t.status === 'completed' || t.status === 'deleted') continue;
    out.push(`#${String(t.id ?? '?')} [${String(t.status ?? 'pending')}] ${t.subject}${typeof t.description === 'string' && t.description ? `: ${t.description.slice(0, 300)}` : ''}`);
  }
  return out;
}

async function carryTasks(io: RecordsIo, i: CarryRecordsInput, from: string, to: string, out: EngineRecordsCarry): Promise<void> {
  const list = await io.list(i.sourceHost, from).catch((e: unknown) => { if (interruptedByShutdown(e)) throw e; return null; });
  const files = (list ?? []).filter((e) => e.type === 'file' && e.name.endsWith('.json'));
  if (!files.length) return;
  const items: unknown[] = [];
  let n = 0;
  for (const f of files) {
    try {
      const b = await io.read(i.sourceHost, join(from, f.name), TASK_FILE_MAX);
      if (!b) continue;
      await io.write(i.targetHost, join(to, f.name), b);
      n++;
      // A torn item is kept as it is, not named.
      const item = parseJson(b.toString('utf8'));
      if (item !== undefined) items.push(item as never);
    } catch (e) { if (interruptedByShutdown(e)) throw e; miss(out, `Task list item ${f.name} did not come: ${errClause(e)}.`, { kind: 'tasks', name: f.name }); }
  }
  const order = (x: unknown) => Number((x as { id?: unknown })?.id) || 0;
  out.tasks = { files: n, open: openTaskLines(items.sort((a, b) => order(a) - order(b))) };
}

/** Paths the conversation names: plan files under an engine dir's plans/, and pictures (tool inputs and words). */
export function namedPaths(messages: readonly SessionHistoryMessage[]): { plans: string[]; images: string[] } {
  const plans = new Set<string>();
  const images = new Set<string>();
  // Word by word, and only a word that holds such a path is looked into: read as one text, a long line with no
  // space in it (a pasted base64 blob) held the event loop for seconds.
  const scan = (text: string) => {
    for (const [word] of text.matchAll(/[^\s'"`()<>]+/g)) {
      if (word.includes('/.claude/plans/')) for (const m of word.matchAll(/(?:~|\/.{0,1024})\/\.claude\/plans\/[A-Za-z0-9._-]{1,255}\.md/g)) plans.add(m[0]);
      if (/\.(?:png|jpe?g|gif|webp)\b/i.test(word)) for (const m of word.matchAll(/(?:~|\/).{0,1024}\.(?:png|jpe?g|gif|webp)\b/gi)) if (isImagePath(m[0])) images.add(m[0]);
    }
  };
  for (const msg of messages) {
    if (msg.text) scan(msg.text);
    for (const t of msg.tools ?? []) {
      const img = extractImageFilePathFromInput(t.input ?? {});
      if (img && path.posix.isAbsolute(img)) images.add(img);
      const fp = (t.input as { file_path?: unknown; plan_file?: unknown })?.file_path;
      if (typeof fp === 'string') scan(fp);
    }
  }
  return { plans: [...plans].slice(0, PLANS_MAX), images: [...images] };
}

/** The crons the old session made of its own (CronCreate, not durable), named for the new one. */
export function sessionCronLines(messages: readonly SessionHistoryMessage[]): string[] {
  const out: string[] = [];
  let deletes = 0;
  for (const msg of messages) for (const t of msg.tools ?? []) {
    if (t.name === 'CronDelete') deletes++;
    if (t.name !== 'CronCreate') continue;
    const inp = t.input as { cron?: unknown; prompt?: unknown; recurring?: unknown; durable?: unknown };
    if (inp.durable === true) continue;
    out.push(`\`${String(inp.cron ?? '?')}\`${inp.recurring === false ? ' (once)' : ''}: ${String(inp.prompt ?? '').slice(0, 200)}`);
  }
  if (out.length && deletes) out.push(`(${deletes} CronDelete call(s) came later in the conversation: some above may already be gone.)`);
  return out.slice(0, 30);
}

async function carryPlans(io: RecordsIo, i: CarryRecordsInput, plans: string[], targetDir: string, out: EngineRecordsCarry): Promise<void> {
  const placed: string[] = [];
  for (const p of plans) {
    const name = path.posix.basename(p);
    let dest = join(targetDir, 'plans', name);
    try {
      const bytes = await io.read(i.sourceHost, p, MEMORY_FILE_MAX);
      if (!bytes) continue;
      if (await io.exists(i.targetHost, dest)) {
        const there = await io.read(i.targetHost, dest, MEMORY_FILE_MAX);
        if (there && sha(there) === sha(bytes)) { placed.push(dest); continue; }
        dest = join(targetDir, 'plans', `${name.replace(/\.md$/, '')}.moved-${i.moveId}.md`);
      }
      await io.write(i.targetHost, dest, bytes);
      placed.push(`${p} -> ${dest}`);
    } catch (e) { if (interruptedByShutdown(e)) throw e; miss(out, `Plan ${p} did not come: ${errClause(e)}.`, { kind: 'plan', name: path.posix.basename(p) }); }
  }
  if (placed.length) out.plans = placed;
}

const heldOf = (i: CarryRecordsInput): LeftFolder | null => (i.held !== undefined ? i.held : i.sourceCwd ? heldByPath(i.sourceCwd, i.sourceHost) : null);

async function carryImages(io: RecordsIo, i: CarryRecordsInput, images: string[], to: string, out: EngineRecordsCarry, by: number): Promise<void> {
  const inside = (p: string, dir?: string) => !!dir && (p === dir || p.startsWith(dir.replace(/\/+$/, '') + '/'));
  const took: Array<{ from: string; to: string }> = [];
  // A folder that did not ride (held-folder.ts): a picture in it is outside the task like any other.
  const cwdStays = heldOf(i) !== null;
  for (const p of images) {
    if (inside(p, i.sourceTaskDir) || (!cwdStays && inside(p, i.sourceCwd)) || p.startsWith('~')) continue;
    if (took.length >= IMAGES_MAX) { miss(out, `The conversation names more than ${IMAGES_MAX} pictures outside the task: the rest stayed on the old host.`, { kind: 'picture' }); break; }
    if (Date.now() > by) { miss(out, 'Pictures the conversation names past those listed stayed on the old host (the copy took too long).', { kind: 'picture' }); break; }
    const dest = join(to, `${took.length + 1}-${path.posix.basename(p)}`);
    try {
      const head = await io.read(i.sourceHost, p, IMAGE_BYTES_MAX);
      if (!head) continue; // gone on the old host too: nothing to carry
      await io.write(i.targetHost, dest, head);
      took.push({ from: p, to: dest });
    } catch (e) { if (interruptedByShutdown(e)) throw e; miss(out, `Picture ${p} did not come: ${errClause(e)}.`, { kind: 'picture', name: path.posix.basename(p) }); }
  }
  if (took.length) out.images = took;
}

async function carryDurableCrons(io: RecordsIo, i: CarryRecordsInput, out: EngineRecordsCarry): Promise<void> {
  if (!i.sourceCwd || !i.targetCwd) return;
  const from = join(i.sourceCwd, CRON_FILE);
  if (!await io.exists(i.sourceHost, from).catch((e: unknown) => { if (interruptedByShutdown(e)) throw e; return false; })) return;
  // So does every session that ran in a folder others share (a home, notes, Walnut's data).
  if (i.sharedCwd || heldOf(i)) {
    miss(out, `The scheduled tasks of ${i.sourceCwd} (${from}) stay on the old host and run there: other sessions share them. Recreate here (CronCreate) only one this task made for itself.`, { kind: 'scheduled' });
    return;
  }
  const to = join(i.targetCwd, CRON_FILE);
  try {
    let carried = false;
    const b = await io.read(i.sourceHost, from, MEMORY_FILE_MAX);
    if (!b) throw new Error('it could not be read');
    if (!await io.exists(i.targetHost, to)) {
      await io.write(i.targetHost, to, b);
      carried = true;
    } else {
      // The work brought it (the same file), or the new folder has its own: then the old host's stays and runs there.
      const there = await io.read(i.targetHost, to, MEMORY_FILE_MAX);
      if (!there || sha(there) !== sha(b)) {
        miss(out, `The new folder has scheduled tasks of its own (${to}), not the old folder's: the old host's (${from}) stay there and run there.`, { kind: 'scheduled' });
        return;
      }
    }
    out.crons = { ...(out.crons ?? { session: [] }), durable: { from, to, carried } };
  } catch (e) { if (interruptedByShutdown(e)) throw e; miss(out, `The folder's scheduled tasks (${from}) did not come: ${errClause(e)}. They stay on the old host.`, { kind: 'scheduled' }); }
}

/** Calls to the host in flight at once while a copy's folders are checked for a transcript. */
const RECORDS_FIND_WINDOW = 16;

/** A session's transcript in a copy of an engine dir (`<dir>/projects/<F>/<sid>.jsonl`), looked for in each folder. */
export async function findIn(io: Pick<RecordsIo, 'list' | 'exists'>, host: string, engineDir: string, sid: string): Promise<{ kind: 'one'; path: string } | { kind: 'none' | 'many' }> {
  const folders = (await io.list(host, join(engineDir, 'projects')) ?? []).filter((f) => f.type === 'directory' || f.type === 'dir');
  // One check per folder, each a call to the host: RECORDS_FIND_WINDOW at once, never one after another
  // (1,910 folders were 1,910 round trips in series) nor all at once (a flood on the host's link).
  const held: boolean[] = new Array(folders.length).fill(false);
  const at = (name: string) => join(engineDir, 'projects', name, `${sid}.jsonl`);
  await forEachBounded(folders, async (f, n) => { held[n] = await io.exists(host, at(f.name)); }, RECORDS_FIND_WINDOW);
  const hits = folders.filter((_, n) => held[n]).map((f) => at(f.name));
  return hits.length === 1 ? { kind: 'one', path: hits[0]! } : { kind: hits.length ? 'many' : 'none' };
}

/** JSON text parsed, or undefined for a torn one (bytes already in hand: no daemon call). */
function parseJson(text: string): unknown {
  try { return JSON.parse(text); } catch { /* torn */ }
  return undefined;
}

/** The newest time a transcript's user or assistant entry names (ms), or null. */
function newestEntry(text: string): number | null {
  let newest: number | null = null;
  for (const line of text.split('\n')) {
    if (!line.includes('"timestamp"')) continue;
    const o = parseJson(line) as { type?: string; timestamp?: string } | undefined;
    const t = o && (o.type === 'user' || o.type === 'assistant') && o.timestamp ? Date.parse(o.timestamp) : NaN;
    if (Number.isFinite(t) && (newest === null || t > newest)) newest = t;
  }
  return newest;
}

/**
 * Whether a standby copy of a lost host's transcript is behind Walnut's own copy of the conversation (the move's
 * messages): a turn Walnut has that the copy lacks would be lost by a fork of it, so such a move goes as text.
 */
async function copyBehind(io: RecordsIo, host: string, copy: { path: string; bytes: number }, messages: readonly SessionHistoryMessage[]): Promise<{ asOf: string } | { refused: string }> {
  const raw = await io.read(host, copy.path, copy.bytes + 1).catch((e: unknown) => { if (interruptedByShutdown(e)) throw e; return null; });
  const copyAt = raw ? newestEntry(raw.toString('utf8')) : null;
  if (copyAt === null) return { refused: 'the age of the standby\'s copy of the transcript is not known' };
  let walnutAt: number | null = null;
  for (const m of messages) {
    const t = m.role === 'system' ? NaN : Date.parse(m.timestamp);
    if (Number.isFinite(t) && (walnutAt === null || t > walnutAt)) walnutAt = t;
  }
  const asOf = new Date(copyAt).toISOString();
  if (walnutAt !== null && walnutAt > copyAt) {
    return { refused: `the standby's copy of the transcript (newest entry ${asOf}) is older than Walnut's own copy of the conversation (newest ${new Date(walnutAt).toISOString()})` };
  }
  return { asOf };
}

/**
 * The second tier's copy: the archived transcript placed where the target's CLI resumes it by id. A file already there is
 * used when it holds the same bytes; an older one (an earlier try of a move that failed, after which the old session went
 * on) is kept beside it under another name, or every later try would find it and be refused. A copy that does not check
 * out leaves the move to the first tier.
 */
async function placeForResume(io: RecordsIo, i: CarryRecordsInput, from: { path: string; bytes: number; sha256?: string }, to: string, out: EngineRecordsCarry): Promise<void> {
  try {
    if (!from.sha256) { out.resumeRefused = 'the raw transcript\'s checksum is not known'; return; }
    let placed = false;
    if (await io.exists(i.targetHost, to)) {
      const there = await io.read(i.targetHost, to, from.bytes + 1);
      placed = !!there && there.length === from.bytes && sha(there) === from.sha256;
      if (!placed) await io.rename(i.targetHost, to, await freeName(io, i.targetHost, to, i.moveId));
    }
    if (!placed) {
      const r = await io.relay(i.targetHost, from.path, i.targetHost, to);
      if (r.sha256 !== from.sha256) { out.resumeRefused = `the copy at ${to} did not check out`; return; }
    }
    // On a test server the fork there needs to know the copy is its own conversation (a no-op on any other server).
    (await import('../../providers/ephemeral-session-gate.js')).ownCarriedTranscript(i.sourceHost, i.targetHost, i.sessionId);
    out.resumed = { path: to };
  } catch (e) {
    if (interruptedByShutdown(e)) throw e;
    out.resumeRefused = `the transcript could not be placed at ${to} (${errClause(e)})`;
  }
}

/**
 * Carry the engine's records of a Claude Code session moving from `sourceHost` to `targetHost` (both its
 * engine). Throws only this server's stop (the move pauses for the next boot): what did not come is in `missed`. Its `lines` go into the new session's context.
 */
export async function carryEngineRecords(i: CarryRecordsInput): Promise<{ carry: EngineRecordsCarry; lines: string[] }> {
  const io = i.io ?? testIo ?? defaultRecordsIo();
  const out: EngineRecordsCarry = { missed: [] };
  const t0 = Date.now();
  try {
    // From a copy, every read goes to the copy's host: `src` is the input as its reads see it.
    const src: CarryRecordsInput = i.copy ? { ...i, sourceHost: i.copy.host } : i;
    const found = i.copy ? await findIn(io, i.copy.host, i.copy.engineDir, i.sessionId) : await io.find(i.sourceHost, i.sessionId);
    const srcFile = found.kind === 'one' ? found.path : null;
    if (i.copy && !srcFile) {
      miss(out, `The standby's copy of the old host's records holds no transcript of this session (${found.kind}): only Walnut's own copy of the conversation came. Claude Code's memory of the old folder stays there too, until that host answers again.`, { kind: 'transcript' }, { kind: 'memory' });
      return { carry: out, lines: recordsLines(out) };
    }
    if (!srcFile) miss(out, `The old session's own transcript was not found on the old host (${found.kind}${'error' in found && found.error ? `: ${found.error}` : ''}): only the text below came.`, { kind: 'transcript' });
    // The engine dir the old CLI wrote in, from its transcript's place; its folder name, from that place too.
    const srcDir = srcFile ? path.posix.dirname(path.posix.dirname(path.posix.dirname(srcFile))) : await io.engineDirOn(i.sourceHost);
    const srcFolder = srcFile ? path.posix.basename(path.posix.dirname(srcFile)) : await folderOn(io, i.sourceHost, i.sourceCwd);
    const dstDir = await io.engineDirOn(i.targetHost);
    const dstFolder = await folderOn(io, i.targetHost, i.targetCwd);
    const archive = join(io.moveDir(i.targetHost, i.moveId), 'claude');
    out.archive = archive;
    if (!i.targetCwd || !i.sourceCwd) miss(out, 'The folder\'s memory and scheduled tasks could not be placed: the old or the new folder is not known.', { kind: 'memory' }, { kind: 'scheduled' });
    else {
      await carryFolderMemory(io, i, src, srcDir, srcFolder, dstDir, out).catch((e: unknown) => {
        if (interruptedByShutdown(e)) throw e;
        miss(out, `The folder's memory did not come: where Claude Code keeps it could not be read (${errClause(e)}).`, { kind: 'memory' });
      });
    }
    if (srcFile) {
      try {
        const r = await io.relay(src.sourceHost, srcFile, i.targetHost, join(archive, `${i.sessionId}.jsonl`));
        out.transcript = { path: join(archive, `${i.sessionId}.jsonl`), bytes: r.bytes, ...(r.sha256 ? { sha256: r.sha256 } : {}) };
      } catch (e) { if (interruptedByShutdown(e)) throw e; miss(out, `The raw transcript did not come (${errClause(e)}); it stays at ${srcFile} on the old host.`, { kind: 'transcript' }); }
      await carrySidecar(io, src, join(path.posix.dirname(srcFile), i.sessionId), join(archive, i.sessionId), out, Date.now() + ARCHIVE_MS_MAX);
    }
    if (i.resume) {
      // A lost host's copy is as old as the standby's last batch: forked only when it holds every turn Walnut has.
      const behind = i.copy && out.transcript ? await copyBehind(io, i.targetHost, out.transcript, i.messages) : null;
      if (!out.transcript) out.resumeRefused = 'the raw transcript did not come';
      else if (!dstFolder) out.resumeRefused = 'the new folder\'s engine name is not known';
      else if (behind && 'refused' in behind) out.resumeRefused = behind.refused;
      else await placeForResume(io, i, out.transcript, join(dstDir, 'projects', dstFolder, `${i.sessionId}.jsonl`), out);
      if (out.resumed && behind && 'asOf' in behind) out.resumed.asOf = behind.asOf;
    }
    await carryTasks(io, src, join(srcDir, 'tasks', i.sessionId), join(archive, 'tasks'), out);
    const named = namedPaths(i.messages);
    if (i.copy) {
      // The copy holds only the engine dir's records: these live on the old host, which is lost.
      if (named.plans.length || named.images.length) miss(out, 'Plans and pictures the conversation names stayed on the old host, which could not be reached.', ...(named.plans.length ? [{ kind: 'plan' as const }] : []), ...(named.images.length ? [{ kind: 'picture' as const }] : []));
      miss(out, `The folder's scheduled tasks (${CRON_FILE}), if it had any, stayed on the old host: recreate those still needed.`, { kind: 'scheduled' });
    } else {
      await carryPlans(io, i, named.plans, dstDir, out);
      await carryImages(io, i, named.images, join(archive, 'images'), out, Date.now() + ARCHIVE_MS_MAX);
      await carryDurableCrons(io, i, out);
    }
    const session = sessionCronLines(i.messages);
    if (session.length) out.crons = { ...(out.crons ?? {}), session };
  } catch (e) {
    if (interruptedByShutdown(e)) throw e;
    miss(out, `Claude Code's own records could not be carried: ${errClause(e)}.`, { kind: 'rest' });
  }
  log.session.info('task move: Claude Code records carried', {
    sessionId: i.sessionId, from: i.sourceHost, to: i.targetHost, ms: Date.now() - t0, memory: out.memory?.placed ?? 0,
    memorySame: out.memory?.same ?? 0, resumed: !!out.resumed, ...(out.resumeRefused ? { resumeRefused: out.resumeRefused } : {}), setAside: out.memory?.setAside.length ?? 0, sidecar: out.sidecar?.files ?? 0,
    tasks: out.tasks?.files ?? 0, plans: out.plans?.length ?? 0, images: out.images?.length ?? 0, missed: out.missed.length,
  });
  return { carry: out, lines: recordsLines(out) };
}

/** The carried context's lines for the records (engine-switch-context.ts renders them after the work). */
export function recordsLines(c: EngineRecordsCarry): string[] {
  const lines: string[] = [];
  if (c.memory && c.memory.files) {
    lines.push(`Claude Code's memory of the old folder (${c.memory.files} file(s)) is in place for this folder at ${c.memory.dir}`
      + `${c.memory.setAside.length ? `; what this host held there before is kept beside it (${c.memory.setAside.map((p) => path.posix.basename(p)).join(', ')})` : ''}`
      + `${c.memory.beside?.length ? `; where a note differs from the one here, this host's stands and the one that came is beside it (${c.memory.beside.map((p) => path.posix.basename(p)).join(', ')}): merge what is still true` : ''}.`);
  }
  if (c.transcript) {
    const beside = c.sidecar?.files ? `, with its subagents' transcripts and tool results beside it (${c.sidecar.files} file(s))` : '';
    lines.push(c.resumed
      ? `A copy of the old session's raw transcript is kept at ${c.transcript.path}${beside}.`
      : `The old session's raw transcript is at ${c.transcript.path}${beside}: read it for any detail the text below lacks.`);
  }
  if (c.tasks?.open.length) lines.push(`Its task list had these open items (it is a new session, so recreate those still to do):\n${c.tasks.open.map((l) => `- ${l}`).join('\n')}`);
  if (c.plans?.length) lines.push(`Plan files it named, now on this host: ${c.plans.join('; ')}.`);
  if (c.images?.length) lines.push(`Pictures it named, copied here: ${c.images.map((x) => `${x.from} -> ${x.to}`).join('; ')}.`);
  if (c.crons?.durable) lines.push(`The folder's scheduled tasks (${CRON_FILE}) are at ${c.crons.durable.to}; the old host's copy is set aside, so they run only here.`);
  if (c.crons?.session.length) lines.push(`The old session had scheduled tasks of its own, which ended with it. Recreate each one still needed (CronCreate):\n${c.crons.session.map((l) => `- ${l}`).join('\n')}`);
  if (c.missed.length) lines.push(`Not carried:\n${c.missed.map((l) => `- ${l}`).join('\n')}`);
  return lines;
}

/**
 * After the new session holds the task: the old host's durable cron file is set aside, so a CLI started in the
 * old folder later never runs the folder's crons beside the new host's. Answers what it did, for the record.
 */
export async function finishEngineRecords(c: EngineRecordsCarry | undefined, sourceHost: string, moveId: string, io: RecordsIo = testIo ?? defaultRecordsIo()): Promise<string | null> {
  const d = c?.crons?.durable;
  if (!d) return null;
  try {
    await io.rename(sourceHost, d.from, `${d.from}.moved-${moveId}`);
    return `${d.from} set aside on the old host`;
  } catch (e) {
    log.session.warn('task move: the old folder\'s scheduled tasks could not be set aside', { sourceHost, file: d.from, error: errClause(e) });
    return `${d.from} could not be set aside on the old host (${errClause(e)}): its crons may run there too`;
  }
}

let testIo: RecordsIo | undefined;
/** Tests: the hosts' files as a test gives them (null: the daemons again). */
export function __setRecordsIoForTesting(io: RecordsIo | null): void { testIo = io ?? undefined; }

/** The stat of `p`, or null when nothing is there to read; a host that did not answer throws, never reads as "not there". */
async function statOrNone(r: { stat(p: string): Promise<unknown> }, p: string): Promise<unknown> {
  try { return await r.stat(p); } catch (e) {
    if (/\b(?:ENOTDIR|EACCES|EPERM|ELOOP|ENAMETOOLONG)\b/.test(String((e as Error)?.message))) return null;
    throw e;
  }
}

/** The hosts' daemons: reads, writes and relays through the move's own commands. */
export function defaultRecordsIo(): RecordsIo {
  const reader = async (host: string) => new (await import('../daemon-file-reader.js')).DaemonFileReader(host);
  return {
    find: async (host, sid) => (await import('./daemon-transfer-client.js')).findTranscript(host, sid) as never,
    realpath: async (host, p) => (await import('./daemon-transfer-client.js')).realpathOn(host, p),
    list: async (host, dir) => {
      const r = await reader(host);
      if (!await statOrNone(r, dir)) return null;
      const entries = await r.listDirDetailed(dir);
      // Empty is also what a folder that could not be read answers: asked again so that one is said.
      if (!entries.length) await r.listDirStrict(dir);
      return entries.map((e) => ({ name: e.name, type: e.type, ...(e.size !== undefined ? { size: e.size } : {}) }));
    },
    read: async (host, p, max) => (await reader(host)).readFileBytes(p, max),
    write: async (host, p, data) => {
      const { writeFileInParts } = await import('./daemon-transfer-client.js');
      const r = await writeFileInParts(host, p, data);
      return r.sha256 ?? sha(data);
    },
    create: async (host, p, data) => {
      const r = await reader(host);
      await r.ensureDir(path.posix.dirname(p));
      const { MAX_UPLOAD_FRAME_BYTES } = await import('../../providers/ssh-upload-budget.js');
      if (data.length <= MAX_UPLOAD_FRAME_BYTES) { await r.createFile(p, data); return sha(data); }
      // Whole under a name of its own first: the host's rename refuses a name that is taken.
      const { writeFileInParts } = await import('./daemon-transfer-client.js');
      const part = `${p}.${randomUUID().slice(0, 8)}.walnut-part`;
      const w = await writeFileInParts(host, part, data);
      await r.renamePath(part, p);
      return w.sha256 ?? sha(data);
    },
    relay: async (from, fp, to, tp) => {
      const { relayFile } = await import('./daemon-transfer-client.js');
      const r = await relayFile(from, fp, to, tp, {});
      return { bytes: r.bytes, sha256: r.sha256 };
    },
    rename: async (host, from, to) => (await reader(host)).renamePath(from, to),
    exists: async (host, p) => !!(await statOrNone(await reader(host), p)),
    engineDirOn: async (host) => {
      if (host === LOCAL_HOST) {
        const { localEngineDir } = await import('../leader/switch/session-carry.js');
        return localEngineDir();
      }
      // The host's own spelling of its engine dir (its home), so every later path is absolute there.
      return (await import('./daemon-transfer-client.js')).realpathOn(host, '~/.claude').catch(() => '~/.claude');
    },
    moveDir: (host, moveId) => `${transfersDir(host)}/${moveId}`,
  };
}
