/**
 * When a transfer's files leave a host's transfers folder (`transfersDir`, workspace.ts).
 *
 * A task move (task-work.ts, `xf-<id>` for the switch `es-<id>`) packs each piece of the work into
 * `<n>/pack` on the old host and copies it to `<n>/pack` on the new one:
 *   - old host: every pack is a copy of files that are still there, and the new host's copy was checked by
 *     its sha256, so all of them go once the move is done;
 *   - new host: a piece its Walnut server set up (`applied`: the commit, the changes and the files checked out)
 *     needs its pack no more; one it could not set up is what the new session sets up from, so it stays.
 * A move that failed or was cut short keeps everything: the next run, or a person, may read it.
 * 2026-12-26: moves never dropped theirs, so finished ones held 1 GB on one machine for a week, and a
 * remote host, which no prune ever visited, held 3 GB from two months.
 *
 * What a release missed (a link that dropped, a restart) the sweep finds by the task's own record of the
 * move, on every connected host. This machine's folders older than a week go as before, except what may be
 * the only copy or still be read: a move under way, a piece its session still has to set up, a subagent run
 * in the ledger, and the engine's records (`claude/`, engine-records.ts) unless another place holds them.
 * On another host nothing goes by age: files no task's record names (a failed move, one whose task moved
 * again before the sweep) and the carried records stay there.
 */
import path from 'node:path';
import { log } from '../../logging/index.js';
import { interruptedByShutdown } from '../server-stopping.js';
import { removeTree } from '../../utils/remove-tree.js';
import type { EngineSwitchState, Task } from '../types.js';
import { LOCAL_HOST, normalizeHost } from './planner.js';
import { NOT_SET_UP } from './task-work.js';
import { TRANSFER_ENTRY, transfersDir } from './workspace.js';

const KEEP_TRANSFER_FILES_MS = 7 * 24 * 3600_000;
const MOVE_ENTRY = /^xf-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const PIECE = /^\d+$/;

/** Where a move's files stand on one host. */
export type MoveFiles =
  /** The move runs, waits, or was cut by a restart: nothing goes. */
  | 'moving'
  /** Every pack here is a copy nothing reads. */
  | 'settled'
  /** The new session still has, or may have, a piece to set up from here. */
  | 'waiting';

/**
 * The move's files on the machine known by `names` (one machine can have two aliases, and then one folder), by the
 * task's record of it; undefined when the record says nothing: the move failed, or another host's.
 */
export function moveFilesOn(sw: EngineSwitchState, task: Pick<Task, 'phase' | 'completed_at'>, names: ReadonlySet<string>, now = Date.now()): MoveFiles | undefined {
  if (!sw.move) return undefined;
  if (sw.state === 'pending' || sw.state === 'switching') return 'moving';
  if (sw.state !== 'done') return undefined;
  // The new host first: when both names are one machine, its rule is the one that keeps.
  if (!names.has(normalizeHost(sw.to.host))) return sw.from_host !== undefined && names.has(normalizeHost(sw.from_host)) ? 'settled' : undefined;
  // No lines at all: a boot finished the record of a move a restart cut (engine-switch-watch.ts), which does not know.
  if (sw.moved && !sw.moved.some((line) => line.includes(NOT_SET_UP))) return 'settled';
  // A week after its task is complete nothing sets the piece up any more.
  return task.phase === 'COMPLETE' && now - Date.parse(task.completed_at ?? '') >= KEEP_TRANSFER_FILES_MS ? 'settled' : 'waiting';
}

/** Every alias of the machine `host` names, itself included. */
async function namesOf(host: string): Promise<Set<string>> {
  const { getConfig } = await import('../config-manager.js');
  const { sameDaemonAliases } = await import('../hosts/daemon-twins.js');
  return new Set([host, ...await sameDaemonAliases(host, await getConfig())]);
}

/** A folder's entries: null when it could not be read or is not there. */
async function entriesOf(host: string, dir: string): Promise<string[] | null> {
  if (host === LOCAL_HOST) {
    const fsp = await import('node:fs/promises');
    return fsp.readdir(dir).catch(() => null);
  }
  const { DaemonFileReader } = await import('../daemon-file-reader.js');
  return new DaemonFileReader(host).listDirStrict(dir).catch(() => null);
}

/**
 * Remove a move's packs (`<n>`) on `host`, but not those named in `keep`. Its other files stay (`claude/`, the
 * engine's records), and so does the folder's age, which the week below counts. Answers how many went.
 */
export async function releasePieces(host: string, moveId: string, keep: readonly string[] = []): Promise<number> {
  if (!MOVE_ENTRY.test(moveId)) return 0;
  const dir = `${transfersDir(host)}/${moveId}`;
  const names = await entriesOf(host, dir);
  const go = (names ?? []).filter((n) => PIECE.test(n) && !keep.includes(n));
  if (go.length === 0) return 0;
  if (host === LOCAL_HOST) {
    const fsp = await import('node:fs/promises');
    const { atime, mtime } = await fsp.stat(dir);
    for (const n of go) await removeTree(path.join(dir, n));
    if (go.length === names!.length) await fsp.rmdir(dir);
    else await fsp.utimes(dir, atime, mtime);
  } else {
    const { DaemonFileReader } = await import('../daemon-file-reader.js');
    const reader = new DaemonFileReader(host);
    if (go.length === names!.length) await reader.removePath(dir, true, 60_000);
    else for (const n of go) await reader.removePath(`${dir}/${n}`, true, 60_000);
  }
  return go.length;
}

/**
 * The move is done (its new session holds the task): its packs leave both hosts. `waiting`: the pieces the new
 * session sets up itself, by number. Best effort: what stays is the sweep's (pruneTransfers).
 */
export async function releaseMove(move: { moveId: string; sourceHost: string; targetHost: string; waiting: readonly string[] }): Promise<void> {
  for (const host of [move.sourceHost, move.targetHost]) {
    try {
      const target = host === move.targetHost;
      // Two aliases of one machine share the folder: only the new host's rule holds there.
      if (!target && (await namesOf(host)).has(move.targetHost)) continue;
      const keep = target ? move.waiting : [];
      const removed = await releasePieces(host, move.moveId, keep);
      if (removed) log.session.info('task move: its packs left the host', { moveId: move.moveId, host, removed, kept: keep.length });
    } catch (err) {
      if (interruptedByShutdown(err)) return;
      log.session.info('task move: its packs stay on the host until the next sweep', { moveId: move.moveId, host, error: err instanceof Error ? err.message : String(err) });
    }
  }
}

async function movesOn(host: string): Promise<Map<string, MoveFiles>> {
  const { taskStoreSnapshot } = await import('../task-manager.js');
  const names = await namesOf(host);
  const moves = new Map<string, MoveFiles>();
  for (const t of await taskStoreSnapshot()) {
    const files = t.engine_switch && moveFilesOn(t.engine_switch, t, names);
    if (files) moves.set(`xf-${t.engine_switch!.id.replace(/^es-/, '')}`, files);
  }
  return moves;
}

/** One round over this machine's transfers folder and the packs of finished moves on every other connected host. */
export async function pruneTransfers(): Promise<number> {
  let removed = await pruneLocalTransfers();
  const { IS_EPHEMERAL } = await import('../../constants.js');
  if (IS_EPHEMERAL) return removed;
  const { listConnectedDaemonsByHost } = await import('../../providers/daemon-connection.js');
  for (const host of listConnectedDaemonsByHost().keys()) {
    if (host === LOCAL_HOST) continue;
    const settled = [...await movesOn(host)].filter(([, files]) => files === 'settled').map(([name]) => name);
    const here = settled.length ? new Set(await entriesOf(host, transfersDir(host)) ?? []) : new Set<string>();
    for (const name of settled) {
      if (here.has(name) && await releasePieces(host, name).catch(() => 0)) removed++;
    }
  }
  return removed;
}

/** How long one round may start asking hosts whether they hold a carried conversation; what it did not reach waits for the next. */
const ASK_MS = 60_000;

/**
 * This machine's transfers folder (rules above). A private transcript stage (an `.attempt` inside) stays until
 * someone decides about it. `hereOnly` (a low disk's round) asks no other host, so the carried records stay.
 * Answers how many folders lost files.
 */
export async function pruneLocalTransfers(opts: { hereOnly?: boolean } = {}): Promise<number> {
  const now = Date.now();
  const askBy = opts.hereOnly ? 0 : now + ASK_MS;
  const fsp = await import('node:fs/promises');
  const dir = transfersDir(LOCAL_HOST);
  const names = (await fsp.readdir(dir).catch(() => [] as string[])).filter((n) => TRANSFER_ENTRY.test(n));
  if (names.length === 0) return 0;
  // Unreadable tasks: this throws, and nothing goes on a guess.
  const moves = await movesOn(LOCAL_HOST);
  const { listLeftRuns } = await import('../subagents/left-runs.js');
  const runs = new Set(listLeftRuns().flatMap((r) => r.dirs.map((d) => path.posix.basename(d.dir))));
  let removed = 0;
  for (const name of names) {
    const files = moves.get(name);
    if (runs.has(name) || files === 'moving') continue;
    const at = path.join(dir, name);
    const stat = await fsp.stat(at).catch(() => null);
    if (!stat) continue;
    if (await fsp.lstat(path.join(at, '.attempt')).then(() => true, (e: NodeJS.ErrnoException) => e.code !== 'ENOENT')) continue;
    let gone = files === 'settled' ? await releasePieces(LOCAL_HOST, name).catch(() => 0) : 0;
    if (now - stat.mtimeMs >= KEEP_TRANSFER_FILES_MS && files !== 'waiting') gone += await removeOld(at, name, askBy).catch(() => 0);
    if (gone) removed++;
  }
  return removed;
}

/** A week-old folder goes whole, or all but the engine's records in it that no other place is seen to hold. Throws when it cannot tell: then it stays. */
async function removeOld(at: string, name: string, askBy: number): Promise<number> {
  const fsp = await import('node:fs/promises');
  const { carriedRecordsHeld } = await import('./records-held.js');
  const records = path.join(at, 'claude');
  const all = await fsp.readdir(records).catch((e: NodeJS.ErrnoException) => { if (e.code === 'ENOENT') return [] as string[]; throw e; });
  const held = all.length ? await carriedRecordsHeld(records, askBy) : new Set<string>();
  const left = all.filter((n) => !held.has(n));
  if (left.length) for (const n of held) await removeTree(path.join(records, n));
  if (left.length === 0) return removeTree(at).then(() => 1);
  // Its age stays, or the next round would count a week from now.
  const { atime, mtime } = await fsp.stat(at);
  let gone = 0;
  for (const n of await fsp.readdir(at)) {
    if (n === 'claude') continue;
    await removeTree(path.join(at, n));
    gone++;
  }
  await fsp.utimes(at, atime, mtime);
  if (gone) log.session.info('transfers prune: records that may be the only copy stay', { folder: name, kept: left.length });
  return gone;
}
