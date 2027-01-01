/**
 * A node's MEMORY.md (sessions/agent-memory.ts) as a file: `artifacts/nodes/<taskId>/MEMORY.md`, its
 * only place. An older layout kept it
 * on the task row (`agent_memory`). A row may still carry one (an older release wrote it after
 * a roll back, a sync brought one): every read and write of that memory takes it in first, merged
 * with the file so neither loses a line, and clears it from the row (migrate.ts takeLegacyMemory).
 *
 * Format: front matter of Walnut's fields (each value a JSON string, valid YAML too), then the text
 * the agent wrote. A person may change the text by hand; Walnut reads it, dated by the file's time
 * when the text no longer matches the hash Walnut wrote with it (a sync or a touch that only moves
 * the file's time changes nothing). `ops` holds the offline writes already applied
 * (offline-merge/apply-agent-memory.ts), so a journal replayed twice writes once.
 *
 * A change that carries `move_out` (sessions/agent-memory.ts moveOverflow: kept lines the file has no
 * room for) appends those lines to FROM_THE_USER_FILE in the task's memory folder first, under this
 * file's lock and the folder's, and only then writes the file without them: a crash between the two
 * leaves the lines in both places, never in neither. The block carries the move's id (`move_id`, the
 * offline op key, else a digest of the lines), and a retry whose id is the file's last block appends
 * nothing: the lines are there once. An older release reading the file ignores the `moved_*` fields.
 * A change that carries `left_out` (the lines a rewrite left out, agent-memory.ts fitAgentMemory) appends
 * them to LEFT_OUT_FILE the same way, with the same id, before the file is written: no line leaves disk.
 * changeNodeMemory is the guard of that itself: a line of the file it had that is in neither the new text,
 * `move_out` nor `left_out` (a writer that built its text without fitAgentMemory) goes to LEFT_OUT_FILE too.
 * Every line is appended whole and in order, each write (no dedupe: a line put back and left out again must be at
 * the file's end, where a read starts). Past APPENDED_FILE_MAX_BYTES either file is renamed to
 * `<name>.part-<date>.md` beside it and a new one starts whose heading names it (memory-folder.ts isAppendedFile
 * reads both as Walnut's).
 */
import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { AgentMemory } from '../sessions/agent-memory.js';
import { withFileLock } from '../../utils/file-lock.js';
import { writeTextFile } from '../../utils/fs.js';
import { isFollower } from '../server-role.js';
import { artifactsByProject, artifactsDir, memoryCopyOf, notesDirOf, TASK_ID_RE } from './paths.js';
import {
  FROM_THE_USER_FILE, LEFT_OUT_FILE, LEFT_OUT_POINTER, appendedFileOf, appendedPartName, isWalnutMemoryLine, withWalnutLines,
} from '../sessions/agent-memory-limits.js';
import { NOTE_LEFT_OUT_FILE } from '../note-sections.js';
import { log } from '../../logging/index.js';
import { TREE_PROJECTS_DIR } from './unify/layout.js';
import { keepMasked, type MaskedStore } from '../credential-originals.js';

export interface StoredMemory extends AgentMemory {
  /** Offline op keys applied, newest last. */
  ops?: string[];
  /** Kept lines this change moves out to FROM_THE_USER_FILE (never stored here: changeNodeMemory writes them there). */
  move_out?: string[];
  /** Lines a rewrite left out, for LEFT_OUT_FILE (never stored here: changeNodeMemory writes them there). */
  left_out?: string[];
  /** The move's id (an offline op key); absent, a digest of the lines. Never stored here. */
  move_id?: string;
}

/** What the file holds: nothing, the read copy the release before wrote (no fields), or a memory. */
export type MemoryFileRead = { format: 'none' } | { format: 'copy'; memory: StoredMemory } | { format: 'file'; memory: StoredMemory };

const OPS_KEPT = 200;

const textHash = (text: string): string => crypto.createHash('sha256').update(text.trim()).digest('hex').slice(0, 16);

export function renderMemoryFile(m: StoredMemory): string {
  const head = [`at: ${JSON.stringify(m.at)}`];
  if (m.by) head.push(`by: ${JSON.stringify(m.by)}`);
  if (m.by_name) head.push(`by_name: ${JSON.stringify(m.by_name)}`);
  if (m.by_at) head.push(`by_at: ${JSON.stringify(m.by_at)}`);
  if (m.refused) head.push(`refused_at: ${JSON.stringify(m.refused.at)}`, `refused_chars: ${JSON.stringify(String(m.refused.chars))}`, ...(m.refused.kept ? [`refused_kept: ${JSON.stringify(String(m.refused.kept))}`] : []));
  if (m.ops?.length) head.push(`ops: ${JSON.stringify(m.ops.slice(-OPS_KEPT).join(' '))}`);
  if (m.dropped) head.push(`dropped: ${JSON.stringify(JSON.stringify(m.dropped))}`);
  if (m.moved) head.push(`moved_at: ${JSON.stringify(m.moved.at)}`, `moved_lines: ${JSON.stringify(String(m.moved.lines))}`);
  head.push(`hash: ${JSON.stringify(textHash(m.text))}`, 'kind: "memory"');
  return `---\n${head.join('\n')}\n---\n\n${m.text.trim()}\n`;
}

function value(raw: string): string {
  const v = raw.trim();
  if (v.startsWith('"')) {
    try { const s = JSON.parse(v); if (typeof s === 'string') return s; } catch { /* a bare value */ }
  }
  return v.replace(/^'(.*)'$/, '$1');
}

/** A rewrite's left-out record read back; a malformed one is none. Pure. */
function droppedOf(raw: string | undefined): StoredMemory['dropped'] {
  if (!raw) return undefined;
  try {
    const d = JSON.parse(raw) as { at?: unknown; items?: unknown; kept?: unknown; left?: unknown; trimmed?: unknown };
    if (typeof d.at !== 'string' || !Array.isArray(d.items)) return undefined;
    const left = Number.isInteger(d.left) && (d.left as number) > 0 ? { left: d.left as number } : {};
    const lines = Array.isArray(d.trimmed) ? d.trimmed.filter((x): x is string => typeof x === 'string').slice(0, 20) : [];
    const trimmed = lines.length ? { trimmed: lines } : {};
    return { at: d.at, items: d.items.filter((x): x is string => typeof x === 'string').slice(0, 20), kept: Number.isInteger(d.kept) ? d.kept as number : 0, ...left, ...trimmed };
  } catch { return undefined; }
}

/** The file's text read back. Pure; `mtimeMs` dates a hand edit. */
export function parseMemoryFile(text: string, mtimeMs: number): MemoryFileRead {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  const fields: Record<string, string> = {};
  for (const line of (m ? m[1] : '').split(/\r?\n/)) {
    const kv = /^([a-z_]+):\s?(.*)$/.exec(line);
    if (kv) fields[kv[1]] = value(kv[2]);
  }
  if (!m || fields.kind !== 'memory') {
    // The release before's read copy: a comment line, then the text.
    const body = text.replace(/^<!--[\s\S]*?-->\s*/, '').trim();
    return body ? { format: 'copy', memory: { text: body, at: new Date(mtimeMs).toISOString() } } : { format: 'none' };
  }
  const body = m[2].trim();
  // Changed by hand since Walnut wrote it (or no date at all): dated by the file's time.
  const edited = !fields.at || !Number.isFinite(Date.parse(fields.at)) || (!!fields.hash && fields.hash !== textHash(body));
  const at = edited ? new Date(mtimeMs).toISOString() : fields.at!;
  const chars = Number(fields.refused_chars);
  const memory: StoredMemory = {
    text: body, at,
    ...(fields.by ? { by: fields.by as StoredMemory['by'] } : {}),
    ...(fields.by_name ? { by_name: fields.by_name } : {}),
    ...(fields.by_at ? { by_at: fields.by_at } : {}),
    ...(fields.refused_at && Number.isFinite(chars) ? { refused: { at: fields.refused_at, chars, ...(Number(fields.refused_kept) > 0 ? { kept: Number(fields.refused_kept) } : {}) } } : {}),
    ...(fields.ops ? { ops: fields.ops.split(/\s+/).filter(Boolean) } : {}),
    ...(droppedOf(fields.dropped) ? { dropped: droppedOf(fields.dropped)! } : {}),
    ...(fields.moved_at && Number(fields.moved_lines) > 0 ? { moved: { at: fields.moved_at, lines: Number(fields.moved_lines) } } : {}),
  };
  return { format: 'file', memory };
}

/** The file as it is. Any error but a missing file throws: a read that fails for a moment never reads as empty. */
export async function readMemoryFileAt(file: string): Promise<MemoryFileRead> {
  let text: string;
  let mtimeMs: number;
  try {
    [text, mtimeMs] = await Promise.all([fsp.readFile(file, 'utf-8'), fsp.stat(file).then((st) => st.mtimeMs)]);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return { format: 'none' };
    throw err;
  }
  return parseMemoryFile(text, mtimeMs);
}

const publicOf = (m: StoredMemory | undefined): AgentMemory | undefined => {
  if (!m || !m.text.trim()) return undefined;
  const { ops: _ops, move_out: _out, left_out: _left, move_id: _id, ...rest } = m;
  return rest;
};

const BLOCK_RE = /^## (?:Moved|Left out) \S+ \(move ([^)\s]+)\)$/gm;

/** The two files Walnut appends MEMORY.md's lines to: each one's heading, written the first time, and its blocks' title. */
const APPENDED = {
  moved: {
    file: FROM_THE_USER_FILE, block: 'Moved',
    head: '# Kept lines moved from MEMORY.md\n\n(Walnut keeps this file: lines another session or the user wrote, or holding the user\'s '
      + 'words, that MEMORY.md had no room for, word for word and in order. Walnut only adds to it.)\n',
  },
  left: {
    file: LEFT_OUT_FILE, block: 'Left out',
    head: '# Lines left out of MEMORY.md\n\n(Walnut keeps this file: every line a rewrite of MEMORY.md left out, word for word and in '
      + 'order, under the time of the write. Walnut only adds to it.)\n',
  },
  note: {
    file: NOTE_LEFT_OUT_FILE, block: 'Left out',
    head: '# Lines left out of the task note\n\n(Walnut keeps this file: every line the turn-end summary took out of a section of the '
      + 'note it shortened, and every entry line a replace left out, word for word and in order, under the time of the rewrite. '
      + 'Walnut only adds to it.)\n',
  },
} as const;

/**
 * Past this size one of Walnut's appended files is renamed to `<name>.part-<date>.md` (an earlier part, which
 * memory-folder.ts isAppendedFile reads as Walnut's own) and a new one starts, so neither grows without bound; nothing is deleted.
 */
export const APPENDED_FILE_MAX_BYTES = 256 * 1024;

/** A file's text, or null when it is not there. Bounded by APPENDED_FILE_MAX_BYTES (plus one write) once rotation runs. */
async function textOf(file: string): Promise<string | null> {
  try { return await fsp.readFile(file, 'utf-8'); } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return null;
    throw err;
  }
}

/**
 * The archive name a full file is renamed to: `<name>.part-<date>.md`, then `-2`, `-3` the same day (a suffix no
 * agent's own note takes: `left-out-2026-12-11.md` stays an agent's). Only a name that is not there is free: any
 * other failure to look throws, so a rename never replaces an archive (2026-12-11 review).
 */
async function archiveName(dir: string, name: string, at: string): Promise<string> {
  const day = /^\d{4}-\d{2}-\d{2}/.test(at) ? at.slice(0, 10) : new Date().toISOString().slice(0, 10);
  for (let n = 1; ; n++) {
    const candidate = appendedPartName(name, day, n);
    try {
      await fsp.access(path.join(dir, candidate));
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return candidate;
      throw err;
    }
  }
}

/** The newest archive of `name` in `dir` (archiveName's names, by day then number), or undefined for none. */
async function newestArchive(dir: string, name: string): Promise<string | undefined> {
  const names = await fsp.readdir(dir).catch((err: NodeJS.ErrnoException) => {
    if (err?.code === 'ENOENT') return [] as string[];
    throw err;
  });
  const parts = names.flatMap((n) => {
    const a = appendedFileOf(n);
    return a?.file === name && a.part ? [{ n, day: a.part.day, k: a.part.n }] : [];
  });
  parts.sort((a, b) => (a.day === b.day ? a.k - b.k : a.day < b.day ? -1 : 1));
  return parts.at(-1)?.n;
}

/** The line a new file's heading adds after its full one was renamed: where the earlier lines are and the call that reads them. */
export const earlierPartLine = (archive: string): string =>
  `(The lines before these are in ${archive}: agent_memory_read {"file":"${archive}"}. Its own heading names the part before it, if any.)`;

/**
 * Lines of MEMORY.md appended word for word and in order to one of Walnut's files in the memory folder
 * (FROM_THE_USER_FILE: kept lines it had no room for; LEFT_OUT_FILE: lines a rewrite left out), made with
 * its heading the first time, under the folder's lock its other writers take (memory-folder.ts
 * writeOwnNote). Only appended: nothing in it is ever rewritten or cut. A block whose move id is already
 * the file's last is not appended again (a write retried after a crash between this append and
 * MEMORY.md's): false then. Every other block goes in whole, a line already in the file too: a dedupe hid a
 * rule put back and left out again far above where a read starts, and cut Markdown blocks apart (2026-12-11
 * review). A file past APPENDED_FILE_MAX_BYTES is renamed to its archive first and a new one starts, whose
 * heading names the archive.
 */
async function appendLines(taskId: string, kind: keyof typeof APPENDED, lines: readonly string[], at: string, id: string): Promise<boolean> {
  const { file: name, block, head } = APPENDED[kind];
  const dir = notesDirOf(taskId);
  const file = path.join(dir, name);
  await fsp.mkdir(dir, { recursive: true });
  const { notesLockOf } = await import('./migrate.js');
  return withFileLock(notesLockOf(taskId), async () => {
    const was = await textOf(file);
    const last = was === null ? undefined : [...was.matchAll(BLOCK_RE)].pop()?.[1];
    if (last === id || !lines.length) return false;
    const blockText = `\n## ${block} ${at} (move ${id})\n${lines.join('\n')}\n`;
    let fresh = was === null;
    let renamed: string | undefined;
    if (was !== null && Buffer.byteLength(was) + Buffer.byteLength(blockText) > APPENDED_FILE_MAX_BYTES) {
      // Never dated before the newest part: an offline replay carries its away time, and a part named by it would
      // sort before newer parts (2026-12-11 review).
      const newest = await newestArchive(dir, name);
      const newestDay = newest ? appendedFileOf(newest)?.part?.day : undefined;
      const archive = await archiveName(dir, name, newestDay && newestDay > at.slice(0, 10) ? newestDay : at);
      renamed = archive;
      await fsp.rename(file, path.join(dir, archive));
      log.task.info('agent memory: an appended memory-folder file was full, renamed and a new one started', { taskId, file: name, archive, bytes: Buffer.byteLength(was) });
      fresh = true;
    }
    // A new file's heading names the part before it: the one just renamed, or (a crash after its rename) the newest.
    const earlier = renamed ?? (fresh ? await newestArchive(dir, name) : undefined);
    const fh = await fsp.open(file, 'a');
    try {
      await fh.write(`${fresh ? `${head}${earlier ? `${earlierPartLine(earlier)}\n` : ''}` : ''}${blockText}`);
      await fh.sync();
    } finally {
      await fh.close();
    }
    return true;
  });
}

/** A move's id when its writer names none: the moved lines' digest, the same on a retry of the same write. */
const moveIdOf = (lines: readonly string[]): string => crypto.createHash('sha256').update(lines.join('\n')).digest('hex').slice(0, 16);

/**
 * The lines a rewrite took out of a task note (a summary that shortened a section: session-hooks/builtins.ts
 * assembleNote; a replace that left entries out: task-manager.ts updateNote), appended
 * word for word to NOTE_LEFT_OUT_FILE in the task's memory folder BEFORE the note that lacks them is written
 * (session-hooks/builtins.ts runTriage). A retry of the same rewrite (a missed compare-and-set) adds nothing twice.
 * Throws when the file cannot be written (a follower never writes it): the caller then leaves the note as it was.
 */
export async function keepNoteLinesLeftOut(taskId: string, lines: readonly string[], at: string = new Date().toISOString()): Promise<boolean> {
  if (!TASK_ID_RE.test(taskId)) throw new Error(`Invalid task id: ${taskId}`);
  // Only the primary holds memory folders (as for MEMORY.md): a follower keeps nothing, so it rewrites nothing.
  if (isFollower()) throw new Error('A task note\'s left-out lines are kept on the primary box');
  const kept = await appendLines(taskId, 'note', lines, at, moveIdOf(lines));
  if (kept) log.task.info('task note: lines a summary left out kept in the memory folder', { taskId, lines: lines.length, file: NOTE_LEFT_OUT_FILE });
  return kept;
}

/**
 * What a write to a task's note answers beside the task, so its writer knows: `note_left_out` names the
 * file once a rewrite has left lines of this note out (it exists). Nothing on a follower, which holds no folder.
 */
export async function noteLeftOutOf(taskId: string): Promise<{ note_left_out?: string }> {
  if (isFollower() || !TASK_ID_RE.test(taskId)) return {};
  try {
    await fsp.access(path.join(notesDirOf(taskId), NOTE_LEFT_OUT_FILE));
    return { note_left_out: NOTE_LEFT_OUT_FILE };
  } catch {
    return {};
  }
}

/** The change a writer asks: the new memory, or null for none. Its `ops` are kept when it names none. */
export type MemoryChange = (current: StoredMemory | undefined) => StoredMemory | null;

/**
 * One change to a node's memory under its file's lock, the row's old memory taken in first.
 * `shouldWrite`, checked under the lock, refuses the change (a completed task's memory is kept as
 * it was). Answers the memory after it, as a read now would (undefined for none).
 */
/**
 * The lines of `before` a change would take off disk: in neither its text, its `move_out` nor its `left_out`
 * (Walnut's own pointer lines aside). Empty for every writer that goes through fitAgentMemory. Pure.
 */
export function linesWithNoPlace(before: string | undefined, change: Pick<StoredMemory, 'text' | 'move_out' | 'left_out'>): string[] {
  if (!before?.trim()) return [];
  const there = new Set([...change.text.split('\n'), ...(change.move_out ?? []), ...(change.left_out ?? [])].map((l) => l.trim()));
  return before.split('\n').filter((l) => l.trim() && !isWalnutMemoryLine(l) && !there.has(l.trim()));
}

/**
 * Moves after every MEMORY.md write through changeNodeMemory (the agents' writes). A reader that
 * keeps the files' sizes between reads (host-slice.ts) keys on it and on each file's own stat, which
 * the other writers move too (a rollback, the memory folder's own moves, a sync): this count tells
 * two writes inside one tick of the file's time apart.
 */
let memoryWrites = 0;
export function nodeMemoryWriteGeneration(): number { return memoryWrites; }

/**
 * `masksOnly`: the masked store's own rewrite (memoryMaskedStore.write), which changes only how credentials are
 * masked: its old lines never go to LEFT_OUT_FILE, so a line it masks never lands there unmasked.
 */
export async function changeNodeMemory(taskId: string, change: MemoryChange, opts: { shouldWrite?: () => Promise<boolean>; masksOnly?: boolean } = {}): Promise<StoredMemory | undefined> {
  if (!TASK_ID_RE.test(taskId)) throw new Error(`Invalid task id: ${taskId}`);
  // Only the primary writes: a replica reads the file its sync brought.
  if (isFollower()) throw new Error('A task\'s MEMORY.md is written on the primary box');
  const file = memoryCopyOf(taskId);
  return withFileLock(file, async () => {
    const read = await readMemoryFileAt(file);
    const { takeLegacyMemory } = await import('./migrate.js');
    const base = read.format === 'none' ? undefined : read.memory;
    const taken = await takeLegacyMemory(taskId, base, read.format === 'copy');
    const current = taken ? taken.memory : base;
    const change1 = opts.shouldWrite && !(await opts.shouldWrite()) ? null : change(current);
    let asked: StoredMemory | null = change1;
    if (change1) {
      // Lines it moves out or leaves out are in their file before the file is written without them (never in neither).
      const { move_out: out, left_out: given, move_id: moveId, ...rest } = change1;
      // The guard: a line of the file this change has no place for (its writer built the text itself) goes to
      // LEFT_OUT_FILE with the rest, and the file names it. Never refused for it. Not the masked store's rewrite.
      const guarded = !opts.masksOnly && !!rest.text.trim();
      const missing = guarded ? linesWithNoPlace(current?.text, change1) : [];
      if (missing.length) {
        log.task.warn('agent memory: a write had no place for lines of the file; kept in the memory folder', { taskId, lines: missing.length, file: LEFT_OUT_FILE });
      }
      if (guarded) {
        // Walnut's own lines the file had, and the one naming LEFT_OUT_FILE once lines went there, stay in it, once each.
        rest.text = withWalnutLines(rest.text, [...(current?.text ?? '').split('\n').filter(isWalnutMemoryLine).map((l) => l.trim()), ...(missing.length ? [LEFT_OUT_POINTER] : [])]);
      }
      const leftOut = missing.length ? [...(given ?? []), ...missing] : given;
      const idOf = (lines: readonly string[]): string => (moveId ?? moveIdOf(lines)).replace(/[^A-Za-z0-9_.:-]/g, '_');
      if (leftOut?.length) {
        const id = idOf(leftOut);
        // A refused answer's lines are dated by the refusal: the file keeps the time of its last write.
        const leftAt = rest.refused && rest.refused.at > rest.at ? rest.refused.at : rest.at;
        const added = await appendLines(taskId, 'left', leftOut, leftAt, id);
        log.task.info('agent memory: lines a rewrite left out kept in the memory folder', { taskId, lines: leftOut.length, file: LEFT_OUT_FILE, chars: rest.text.length, moveId: id, ...(added ? {} : { alreadyThere: true }) });
      }
      if (out?.length) {
        const id = idOf(out);
        const added = await appendLines(taskId, 'moved', out, rest.at, id);
        log.task.info('agent memory: kept lines it had no room for moved to the memory folder', { taskId, lines: out.length, file: FROM_THE_USER_FILE, chars: rest.text.length, moveId: id, ...(added ? {} : { alreadyThere: true }) });
      }
      const moved = out?.length ? { at: rest.at, lines: (current?.moved?.lines ?? 0) + out.length } : rest.moved ?? current?.moved;
      asked = { ...rest, ...(moved ? { moved } : {}) };
    }
    const kept = asked && !asked.ops && current?.ops ? { ...asked, ops: current.ops } : asked;
    // The lines masked before they came (the self-report's) keep their originals for a better rule (credential-originals.ts);
    // the words an agent wrote stay as written.
    const next = kept && kept.text ? { ...kept, text: keepMasked({ kind: 'agent-memory', key: taskId, field: 'text' }, kept.text.trim(), 'upstream') } : kept;
    // Durable: the file is the memory's only copy.
    if (next && next.text.trim()) await writeTextFile(file, renderMemoryFile(next), { durable: true });
    else if (taken || read.format === 'copy') {
      if (current?.text.trim()) await writeTextFile(file, renderMemoryFile(current), { durable: true });
      else await fsp.rm(file, { force: true });
    }
    memoryWrites += 1;
    // Cleared from the row only once the file holds it.
    if (taken) await taken.clearRow();
    // The followers' copies of the task carry it (replicaRows): a round now.
    if (next || taken) void import('../replication/task-replica.js').then((m) => m.taskReplicaRoundNow()).catch(() => {});
    const after = await readMemoryFileAt(file);
    return after.format === 'none' ? undefined : after.memory;
  });
}

/**
 * The ids of the tasks whose memory folder exists where memoryCopyOf puts it, in either layout: `nodes/<id>/` by task
 * id, or the one tree's `memory/<id>/` and `projects/<project>/memory/<id>/` (unify/layout.ts). A folder a task left
 * behind (it moved project) is not its memory. Both layouts must be read: with only `nodes/` the one tree lists none, so
 * a new rule never redoes a memory, and every start's sweep forgets their kept originals (masked text stays masked).
 */
export async function nodeMemoryIds(opts: { strict?: boolean } = {}): Promise<string[]> {
  const root = artifactsDir();
  // `strict`: only a folder that is not there lists as empty; any other failure throws, so a caller that
  // would act on "no memories" (replicaRows) does not take a failed listing for it.
  const ls = (dir: string): Promise<string[]> => fsp.readdir(dir).catch((err: NodeJS.ErrnoException) => {
    if (opts.strict && err?.code !== 'ENOENT' && err?.code !== 'ENOTDIR') throw err;
    return [] as string[];
  });
  if (!artifactsByProject()) return (await ls(path.join(root, 'nodes'))).filter((id) => TASK_ID_RE.test(id));
  const dirs = [path.join(root, 'memory'), ...(await ls(path.join(root, TREE_PROJECTS_DIR))).map((p) => path.join(root, TREE_PROJECTS_DIR, p, 'memory'))];
  const ids = new Set<string>();
  for (const dir of dirs) {
    for (const id of await ls(dir)) {
      if (TASK_ID_RE.test(id) && path.join(dir, id, 'MEMORY.md') === memoryCopyOf(id)) ids.add(id);
    }
  }
  return [...ids];
}

/** The nodes' memories, for credential-originals.ts to redo when the rule changes. */
export const memoryMaskedStore: MaskedStore = {
  kind: 'agent-memory',
  fields: { text: 'upstream' },
  async *scan() {
    for (const id of await nodeMemoryIds()) {
      const read = await readMemoryFileAt(memoryCopyOf(id)).catch(() => ({ format: 'none' as const }));
      if (read.format === 'file' && read.memory.text) yield { key: id, field: 'text', live: read.memory.text.trim() };
    }
  },
  async write(key, _field, expected, next) {
    let wrote = false;
    await changeNodeMemory(key, (cur) => {
      if (!cur || cur.text.trim() !== expected) return null;
      wrote = true;
      return { ...cur, text: next };
    }, { masksOnly: true });
    return wrote;
  },
};

/** A node's memory, or undefined when it has none. */
export async function readNodeMemory(taskId: string): Promise<AgentMemory | undefined> {
  if (!TASK_ID_RE.test(taskId)) return undefined;
  if (isFollower()) {
    // A replica reads the memory its copy of the task carries (replicaRows), or a file a sync brought.
    const { getTask } = await import('../task-manager.js');
    const row = (await getTask(taskId).catch(() => null)) as { agent_memory?: AgentMemory } | null;
    if (row?.agent_memory?.text?.trim()) return row.agent_memory;
    const read = await readMemoryFileAt(memoryCopyOf(taskId)).catch(() => ({ format: 'none' as const }));
    return read.format === 'none' ? undefined : publicOf(read.memory);
  }
  const read = await readMemoryFileAt(memoryCopyOf(taskId));
  const { hasLegacyMemory } = await import('./migrate.js');
  const legacy = await hasLegacyMemory(taskId);
  if (!legacy && read.format === 'file') return publicOf(read.memory);
  if (!legacy && read.format === 'none') return undefined;
  // The row's old memory, or the release before's read copy: taken in once, then read as a file.
  return publicOf(await changeNodeMemory(taskId, () => null));
}

/** The row this task was last sent as (what a read that fails for a moment keeps, never "no memory"), or itself. */
export function lastReplicaRow<T extends object>(t: T): T {
  return (projected.get(t)?.row as T | undefined) ?? t;
}

/**
 * The task rows a follower's copy gets (replication/task-replica.ts): each row of a task with a
 * MEMORY.md carries it as `agent_memory`, as rows did before the file, so a replica (the companion,
 * a host while the Mac is away, one on an older release) reads it from its copy. Only the copy: the
 * primary's own rows never hold it. A row's object is kept while neither it nor its file changed,
 * so an unchanged round hashes nothing new.
 */
const projected = new WeakMap<object, { mtimeMs: number; size: number; row: object }>();
/** A file that is not there (as opposed to one that could not be read now). */
const gone = (err: unknown): boolean => (err as NodeJS.ErrnoException)?.code === 'ENOENT' || (err as NodeJS.ErrnoException)?.code === 'ENOTDIR';
export async function replicaRows<T extends { id: string }>(tasks: readonly T[]): Promise<readonly T[]> {
  // Both layouts (nodeMemoryIds): the folder by task id alone is empty in the one tree by project, and every
  // follower then read each MEMORY.md as empty while the leader was away (2026-12-09).
  let ids: Set<string>;
  try {
    ids = new Set(await nodeMemoryIds({ strict: true }));
  } catch {
    // The folders could not be listed now (too many open files, a disk error): each row as it was last sent.
    return tasks.map(lastReplicaRow);
  }
  if (!ids.size) return tasks;
  const out: T[] = [];
  for (const t of tasks) {
    if (!ids.has(t.id)) { out.push(t); continue; }
    try {
      // mtime and size: a copy that keeps the mtime (cp -p, rsync) still changes the size most times,
      // and a kept row object now lives across whole-store writes (task-manager.ts keptRowsOf).
      const { mtimeMs, size } = await fsp.stat(memoryCopyOf(t.id));
      const hit = projected.get(t);
      if (hit && hit.mtimeMs === mtimeMs && hit.size === size) { out.push(hit.row as T); continue; }
      const read = await readMemoryFileAt(memoryCopyOf(t.id));
      const memory = read.format === 'none' ? undefined : publicOf(read.memory);
      const row = memory ? { ...t, agent_memory: memory } : t;
      projected.set(t, { mtimeMs, size, row });
      out.push(row);
    } catch (err) {
      // Not there: no memory. Not readable now: the row as it was last sent, and nothing remembered, so the
      // next round reads again (it was kept as "no memory" until the file changed).
      out.push(gone(err) ? t : lastReplicaRow(t));
    }
  }
  return out;
}

/** The sizes each MEMORY.md had when last read, by file: read again only when its time or size moved. */
const sizesSeen = new Map<string, { mtimeMs: number; size: number; sizes: MemorySizes }>();

/** A MEMORY.md's size, and its writer's own and kept lines' shares (sessions/agent-memory-room.ts). */
export type MemorySizes = { chars: number; own: number; kept: number };

/**
 * The sizes of each task's MEMORY.md text, for a host's copy (host-slice.ts): a task without one, or one
 * that cannot be read now, is left out (the Mac checks at replay). A file is read only when it changed.
 */
export async function memorySizesOf(ids: readonly string[]): Promise<Map<string, MemorySizes>> {
  const out = new Map<string, MemorySizes>();
  const { agentMemorySizes } = await import('../sessions/agent-memory.js');
  await Promise.all(ids.map(async (id) => {
    if (!TASK_ID_RE.test(id)) return;
    const file = memoryCopyOf(id);
    try {
      const { mtimeMs, size } = await fsp.stat(file);
      const hit = sizesSeen.get(file);
      if (hit && hit.mtimeMs === mtimeMs && hit.size === size) { out.set(id, hit.sizes); return; }
      const read = await readMemoryFileAt(file);
      const sizes = agentMemorySizes(read.format === 'none' ? '' : read.memory.text.trim());
      sizesSeen.set(file, { mtimeMs, size, sizes });
      out.set(id, sizes);
    } catch { /* none, or not readable now */ }
  }));
  return out;
}

/** The op keys a memory already applied (offline-merge). */
export const appliedOps = (m: StoredMemory | undefined): readonly string[] => m?.ops ?? [];
export const withAppliedOp = (ops: readonly string[] | undefined, key: string): string[] => [...(ops ?? []).filter((k) => k !== key), key].slice(-OPS_KEPT);
