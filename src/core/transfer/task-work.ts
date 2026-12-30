/**
 * What a task works in on its host, and moving exactly that to another host
 * (2026-10-31, the user: "can u move transfer all non ios to clouddev?"). A task's
 * session often runs in a SHARED checkout full of other agents' uncommitted files,
 * while the task's own work is a clone under its task directory; packing the
 * session's folder carried the wrong workspace and none of the task's commits.
 *
 * The work of a task on a host is:
 *   - every git repository inside its task directory that holds something no remote
 *     has (commits, uncommitted or untracked files), whole: the task made it;
 *   - the task directory's loose files (drafts, plans, notes), without its repositories;
 *   - the session's folder when it lies outside the task directory: only the files the
 *     session itself changed there ride (Changed tab's list, session-changes.ts), never
 *     another writer's; when that list cannot be read, only the committed state. A home folder
 *     or another folder never copied whole gives only the files the session wrote (held-folder.ts).
 * Each piece is packed on the source host (transfer-pack-core.ts), copied (workspace.ts
 * copyPack) and set up under the task directory on the target host by the target's own
 * daemon (`transfer.apply`). A piece the target could not set up becomes steps for the
 * new session (workspaceInstructions). A target daemon without 'task-move-v1' gets the
 * session folder's plain pack and those steps, as task_transfer did.
 */
import path from 'node:path';
import { thisMachine } from '../own-machine.js';
import { log } from '../../logging/index.js';
import type { SessionRecord, Task } from '../types.js';
import { LOCAL_HOST } from './planner.js';
import { copyPack, transfersDir, workspaceInstructions, type MovedWorkspace } from './workspace.js';
import type { PackedFile, PackMeta, PackReply, ScanReply } from './daemon-transfer-client.js';
import { readHostProfile, repoKey } from '../hosts/host-profile.js';
import { interruptedByShutdown } from '../server-stopping.js';
import { MOVE_MIN_FREE_BYTES } from './move-room.js';
import { copyNow, earlierPiece } from './move-resume.js';
import { packAgainstTarget, setUpFrom } from './target-base.js';
import { ownFiles } from './own-files.js';
import { lookAtFolder, ownOf, type Held } from './held-folder.js';
import type { WorkPiece, MovedPiece } from './carry-types.js';
export type { WorkPiece, MovedPiece } from './carry-types.js';

export interface MovedWork {
  /** The session's folder on the target. */
  cwd: string;
  targetTaskDir: string;
  pieces: MovedPiece[];
  /** Repositories left behind because they hold nothing a remote lacks. */
  cleanRepos: Array<{ source: string; url?: string }>;
  /** Plain words for the outcome and the new session: what moved and what did not. */
  summary: string[];
  /** Why the session's folder did not ride whole when it never does (held-folder.ts), else null. */
  held: Held | null;
  /** The `ownRoots` folder that rode whole (the session ran inside it), when one did. */
  ownRootMoved?: string;
  /** A shared checkout's own files that rode: cleared from it once the move is done (clearMovedCopies). */
  clearable: Array<{ root: string; files: PackedFile[]; backupFrom: string; leftUntracked?: number }>;
  /** The task directory's repositories as they left the source host: a move back returns each into its copy while it is unchanged. */
  leftCopies: LeftCopy[];
  /** The transfer files of the pieces the new session sets up itself, by their folder's number: they outlive the move (pack-cleanup.ts). */
  waiting: string[];
}

/** A repository the move left on its source host, as it was packed (its HEAD and workPrint). */
export interface LeftCopy { path: string; head: string; print?: string }

/** In a piece's line (Task.engine_switch.moved) when the target did not set it up; pack-cleanup.ts reads it there. */
export const NOT_SET_UP = 'NOT set up yet';

export class TaskWorkError extends Error {
  constructor(message: string, readonly status: number, readonly code: string) {
    super(message);
    this.name = 'TaskWorkError';
  }
}

const MAX_LOOSE_BYTES = 200 * 1024 * 1024;

/** Two remote URLs of one repository (ssh and https spellings, `.git`, credentials). */
export function sameRepoUrl(a: string | undefined, b: string | undefined): boolean {
  const norm = (u: string | undefined): string => {
    if (!u) return '';
    let s = u.trim().toLowerCase().replace(/^[a-z+]+:\/\//, '').replace(/^[^@/]+@/, '').replace(/\.git$/, '').replace(/\/+$/, '');
    // scp-like `host:owner/repo`
    s = s.replace(/^([^/:]+):(?!\d)/, '$1/');
    return s;
  };
  const x = norm(a);
  return !!x && x === norm(b);
}

/** The URL another host clones this repository from: the deep upstream, else the first remote that is not a local folder. */
export function cloneUrlOf(meta: PackMeta): string | undefined {
  if (meta.upstreamUrl) return meta.upstreamUrl;
  return meta.remotes?.find((r) => !/^(\/|~\/|file:\/\/)/.test(r.url))?.url;
}

function inside(child: string, parent: string): boolean {
  const rel = path.posix.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.posix.isAbsolute(rel));
}


/**
 * Names under the target task dir. A piece's top folder never reuses a name the target
 * already holds (a move back finds its old copies there) or another piece took; the
 * repositories of one source task dir keep their layout (`repos/a`, `repos/b` share
 * one top folder, renamed together).
 */
export function targetNamer(existing: Iterable<string>): (want: string, layout?: boolean) => string {
  const used = new Set(existing);
  const tops = new Map<string, string>();
  return (want, layout = false) => {
    const [top, ...rest] = (want || 'workspace').split('/');
    let mapped = layout ? tops.get(top) : undefined;
    if (!mapped) {
      mapped = top;
      for (let i = 2; used.has(mapped); i++) mapped = `${top}-${i}`;
      used.add(mapped);
      if (layout) tops.set(top, mapped);
    }
    return [mapped, ...rest].join('/');
  };
}

/** `into`: the target folder (under its task directory) this repository left on a move away, tried first. */
interface Packed { piece: WorkPiece; pack: PackReply; into?: string }

/** What moveTaskWork is asked to move. */
export interface MoveTaskWorkOptions {
  task: Pick<Task, 'id' | 'title'>; session: SessionRecord; sourceHost: string; targetHost: string; moveId: string;
  /** What an earlier move away from `targetHost` left there (the session's record keeps it): a copy unchanged since takes its work back. */
  leftOnTarget?: readonly LeftCopy[];
  /** Pieces an earlier run of this same move set up before a server stop cut it short
   *  (sessions/engine-switch-restart.ts), and pieces it was setting up then (`inDoubt`): each is
   *  kept, or has this run's pack set up in it, never made again beside it (move-resume.ts). */
  done?: readonly MovedPiece[];
  inDoubt?: ReadonlyArray<{ kind: string; source: string; dest: string }>;
  /** Told right before the target is asked to set a piece up, when it refused, and once it did, so a
   *  run cut short leaves a record of what is set up and what is in doubt. */
  onApplying?: (piece: { kind: string; source: string; dest: string }) => void;
  onRefused?: (dest: string) => void;
  onApplied?: (piece: MovedPiece) => void;
  /** Folders outside the task directory that are all the task's own (its isolated workspace, core/workspaces):
   *  the session's folder inside one rides whole, as a repository of the task directory does, never as a shared checkout. */
  ownRoots?: readonly string[];
  /** The target's free disk is not asked: the asker went ahead over it, or an earlier run of this move passed it
   *  and has used some of it since. */
  anyRoom?: boolean;
}

/**
 * Pack, copy and set up a task's own work from `sourceHost` onto `targetHost`, under
 * the task directory there. `moveId` names the transfer files on both hosts. A link to
 * either host that drops meanwhile is waited for (link-wait.ts), and the step goes on.
 */
export async function moveTaskWork(opts: MoveTaskWorkOptions): Promise<MovedWork> {
  const { withLinkWait, MOVE_LINK_WAIT_MS } = await import('./link-wait.js');
  return withLinkWait(MOVE_LINK_WAIT_MS, () => moveWork(opts));
}

/** A move's first step on `host`, waiting out a link that is down for a while (link-wait.ts overDroppedLink). */
export async function firstStepOn<T>(host: string, step: () => Promise<T>): Promise<T> {
  const { overDroppedLink, FIRST_STEP_LINK_WAIT_MS } = await import('./link-wait.js');
  const { TransferServerStoppingError } = await import('./daemon-transfer-client.js');
  return overDroppedLink(host, FIRST_STEP_LINK_WAIT_MS, step, {
    stopping: () => new TransferServerStoppingError(host),
    away: () => new TaskWorkError(`${host === LOCAL_HOST ? thisMachine() : host} could not be reached for ${Math.round(FIRST_STEP_LINK_WAIT_MS / 60_000)} minutes`, 502, 'host_unreachable'),
  });
}

/**
 * The packed work's size against the target's free disk, before a byte is copied: the check before the move
 * (move-check.ts) cannot know the size. The archives land there and are unpacked beside themselves, a
 * compressed one larger than it was. A disk that could not be read refuses nothing.
 */
async function refuseNoRoom(client: Pick<typeof import('./daemon-transfer-client.js'), 'probeHostLoad'>, host: string, dir: string, bytes: number): Promise<void> {
  const load = await client.probeHostLoad(host, { path: dir }).catch((err: unknown) => {
    if (interruptedByShutdown(err)) throw err;
    return null;
  });
  const need = bytes * 3 + MOVE_MIN_FREE_BYTES;
  if (typeof load?.diskFreeBytes !== 'number' || load.diskFreeBytes >= need) return;
  const gb = (n: number) => `${(n / 1024 ** 3).toFixed(1)} GB`;
  throw new TaskWorkError(`${host === LOCAL_HOST ? thisMachine() : host} has ${gb(load.diskFreeBytes)} of free disk and setting the work up there needs about ${gb(need)}: nothing was copied`, 409, 'disk_full');
}

async function moveWork(opts: MoveTaskWorkOptions): Promise<MovedWork> {
  const { task, session, sourceHost, targetHost, moveId } = opts;
  const client = await import('./daemon-transfer-client.js');
  const { taskDirForHost, ensureTaskDirOnHost } = await import('../sessions/task-dir-place.js');
  if (!(await client.hostCanMove(sourceHost))) {
    throw new TaskWorkError(`The Walnut server on ${sourceHost === LOCAL_HOST ? thisMachine() : sourceHost} is too old to move a task's own work; it updates on its next session start`, 409, 'daemon_upgrade_required');
  }
  const made = await firstStepOn(targetHost, () => ensureTaskDirOnHost(task.id, targetHost));
  if ('error' in made) throw new TaskWorkError(`The task directory could not be made on ${targetHost}: ${made.error}`, made.status, 'target_task_dir');
  const targetTaskDir = made.path;
  const targetMoves = await client.hostCanMove(targetHost);
  const sourceTaskDir = await taskDirForHost(task.id, sourceHost);
  const cwd = (session.cwd ?? '').replace(/\/+$/, '');
  if (!cwd && !sourceTaskDir) throw new TaskWorkError('The task has no folder and no task directory to move', 400, 'no_source_cwd');

  const scan: ScanReply | null = sourceTaskDir ? await client.scanWorkDir(sourceHost, sourceTaskDir) : null;
  // A name the target's task directory already holds (a move back finds its old copies there) is never reused.
  const { DaemonFileReader } = await import('../daemon-file-reader.js');
  // A listing that fails is no answer: a name thought free could hold an older copy.
  const existing = await new DaemonFileReader(targetHost).listDirStrict(targetTaskDir).catch((err: unknown) => {
    throw new TaskWorkError(`The task directory on ${targetHost} could not be read: ${err instanceof Error ? err.message : String(err)}`, 502, 'target_task_dir');
  });
  const nameFor = targetNamer(existing);
  // A move back finds the copies the work left there: a repository returns into its own copy
  // when nothing changed in it since ('task-move-into-v1'), not into a second folder beside it.
  const present = new Set(existing);
  const canInto = targetMoves && await client.hostCanMoveInto(targetHost).catch(() => false);
  const packed: Packed[] = [];
  const cleanRepos: MovedWork['cleanRepos'] = [];
  const outDir = (n: number) => `${transfersDir(sourceHost)}/${moveId}/${n}/pack`;
  let n = 0;
  const profile = await readHostProfile(targetHost).catch(() => null);
  // A repository's pack bundles only the commits the copies it may be set up from on the target
  // lack (target-base.ts); a look at what it is (meta only) names those copies by its URL.
  const sourceBase = targetMoves && await client.hostHasMoveBase(sourceHost).catch(() => false);
  const against = (roots: Array<string | undefined>) => ({ client, sourceHost, targetHost, roots: targetMoves ? roots : [], againDir: () => outDir(n++) });
  const rootsOf = (meta: PackMeta, intoDest?: string) => meta.kind === 'git' && meta.head && !meta.headOnRemote ? setUpFrom({ root: meta.root, url: cloneUrlOf(meta) }, profile, intoDest) : [];
  for (const repo of scan?.repos ?? []) {
    const want = repo.rel || path.posix.basename(repo.root);
    const intoDest = canInto && present.has(want.split('/')[0]!) ? `${targetTaskDir}/${want}` : undefined;
    const look = sourceBase ? await client.packWorkspace(sourceHost, { cwd: repo.root, outDir: outDir(n++), paths: [], noBundle: true, noFullBundle: true }) : null;
    const pack = await packAgainstTarget(against(look ? rootsOf(look.meta, intoDest) : []), { cwd: repo.root, outDir: outDir(n++) });
    const m = pack.meta;
    const own = !!m.dirty || (!!m.head && !m.headOnRemote) || !!m.noCommits || !cloneUrlOf(m);
    // The session's own folder always goes: it is where the work continues.
    if (!own && !(cwd && inside(cwd, repo.root))) {
      cleanRepos.push({ source: repo.root, ...(cloneUrlOf(m) ? { url: cloneUrlOf(m) } : {}) });
      continue;
    }
    packed.push({
      piece: { kind: 'repo', source: repo.root, rel: nameFor(want, true) }, pack,
      ...(canInto && present.has(want.split('/')[0]!) && m.kind === 'git' && !m.noCommits ? { into: want } : {}),
    });
  }

  // The session's folder outside the task directory: a checkout others may share.
  let cwdPiece: Packed | undefined = packed.find((p) => cwd && inside(cwd, p.piece.source));
  // Where in its repository the session ran, kept when it continues in another copy of it.
  let relCwd = cwdPiece && cwd ? path.posix.relative(cwdPiece.piece.source, cwd) : '';
  const notes: string[] = [];
  let held: Held | null = null;
  const clearable: MovedWork['clearable'] = [];
  const noteClearable = (root: string, pack: PackReply): void => {
    if (pack.meta.limited?.files?.length) clearable.push({ root, files: pack.meta.limited.files, backupFrom: pack.outDir, leftUntracked: pack.meta.untracked?.skippedCount ?? 0 });
  };
  const ownRoot = cwd ? opts.ownRoots?.map((r) => r.replace(/\/+$/, '')).find((r) => r && inside(cwd, r)) : undefined;
  if (!cwdPiece && ownRoot && !(sourceTaskDir && inside(cwd, sourceTaskDir))) {
    // The task's isolated workspace: its commits, changes and untracked files are all the task's.
    const look = sourceBase ? await client.packWorkspace(sourceHost, { cwd: ownRoot, outDir: outDir(n++), paths: [], noBundle: true, noFullBundle: true }) : null;
    const pack = await packAgainstTarget(against(look ? rootsOf(look.meta) : []), { cwd: ownRoot, outDir: outDir(n++) });
    cwdPiece = { piece: { kind: 'repo', source: ownRoot, rel: nameFor(path.posix.basename(ownRoot)) }, pack };
    relCwd = path.posix.relative(ownRoot, cwd);
    notes.push(`${ownRoot}: the task's isolated workspace; it moved whole, and the task no longer runs in it (it stays on ${sourceHost === LOCAL_HOST ? thisMachine() : sourceHost} as it was).`);
    packed.push(cwdPiece);
  }
  if (!cwdPiece && cwd && !(sourceTaskDir && inside(cwd, sourceTaskDir))) {
    const probe = await lookAtFolder(client, sourceHost, cwd, outDir(n++));
    held = probe.kind === 'held' ? probe.held : null;
    if (probe.kind === 'git') {
      relCwd = probe.meta.relCwd ?? '';
      const root = probe.meta.root;
      const same = packed.find((p) => p.pack.meta.kind === 'git' && (sameRepoUrl(cloneUrlOf(p.pack.meta), cloneUrlOf(probe.meta))
        || p.pack.meta.remotes?.some((r) => r.url.replace(/\/+$/, '') === root)));
      const mine = await ownFiles(session, root, sourceHost, relCwd ? cwd.slice(0, -relCwd.length) : cwd);
      const own = mine?.paths ?? [];
      // Files changed there that the session's edit tools did not write: by command, or another session's.
      const lim = probe.meta.limited;
      const others = lim ? lim.leftOutTracked + lim.leftOutUntracked : 0;
      const sample = lim?.leftOut.length ? ` (${lim.leftOut.slice(0, 3).join(', ')}${others > 3 ? ', ...' : ''})` : '';
      // A branch of its own there, ahead of the checkout's default one: its commits are the task's.
      const branch = probe.meta.branchAhead;
      if (!mine && others > 0) {
        throw new TaskWorkError(`Which files the session changed in ${root} could not be read in time, and ${others} file${others === 1 ? '' : 's'} changed there${sample}: nothing moved, so none of it is lost. Try the move again`, 503, 'changes_unread');
      }
      if (same && !own.length && !branch) cwdPiece = same; // The task directory's clone of it: the session continues there.
      else if (!own.length && !branch) {
        // A shared checkout's commits and branch are shared state, never this task's (2026-11-12: a
        // move shipped 2,240 commits of the shared main): with no file of its own there, nothing rides.
        const known = setUpFrom({ root, url: cloneUrlOf(probe.meta) }, profile)[0];
        const left = others ? `; the ${others} file${others === 1 ? '' : 's'} changed there${sample} stayed: a change made by a command or by another session does not ride` : '';
        notes.push(`${root}: a shared checkout; ${mine ? 'the session changed no file there with its edit tools' : 'which files the session changed there could not be read, and none changed there'}${left}. Nothing of it was copied (its commits are shared, never the task's). The session continues in the task directory${known ? `; ${known} is ${targetHost === LOCAL_HOST ? thisMachine() : targetHost}'s own checkout of it` : ''}.`);
      } else {
        // The files this session changed there and its own branch's commits, on a commit the
        // target holds: a bundle of just what the target's copy lacks.
        const pack = await packAgainstTarget(against(rootsOf(probe.meta)), { cwd, outDir: outDir(n++), paths: own, ...(mine ? { ownBefore: mine.before } : {}) });
        cwdPiece = { piece: { kind: 'checkout', source: root, rel: nameFor(path.posix.basename(root)) }, pack };
        noteClearable(root, pack);
        if (branch) notes.push(`${root}: the session's branch ${probe.meta.branch} rode with its ${branch.ahead} commit${branch.ahead === 1 ? '' : 's'} past ${branch.of}.`);
        packed.push(cwdPiece);
      }
    } else if (probe.kind === 'held' && probe.held === 'data') {
      notes.push(`${probe.root}: Walnut's data folder; nothing of it was copied and nothing in it changed. The session reads and writes what is in it through Walnut's tools (memory_read, note_read, task_get, ...).`);
    } else if (probe.kind === 'held') {
      const own = await ownOf({
        client, host: sourceHost, session, root: probe.root, cwd, taskDir: sourceTaskDir, maxBytes: MAX_LOOSE_BYTES, outDir: () => outDir(n++),
        packCheckout: (meta, o) => packAgainstTarget(against(rootsOf(meta)), { ...o, outDir: outDir(n++) }),
      });
      if (own.loose) packed.push({ piece: { kind: 'files', source: probe.root, rel: nameFor(`${path.posix.basename(probe.root) || 'root'}-files`), own: own.loose.own }, pack: own.loose.pack });
      for (const c of own.checkouts) {
        packed.push({ piece: { kind: 'checkout', source: c.root, rel: nameFor(path.posix.basename(c.root)) }, pack: c.pack });
        if (c.clear) noteClearable(c.root, c.pack);
      }
      notes.push(`${probe.root}: not copied (a home, system or temp folder, or one that holds Walnut's data)${own.loose || own.checkouts.length ? ', only what this task\'s record says it wrote there' : '; its record names no file it wrote there that could ride'}. Every other file there stayed. The session continues in the task directory.`, ...own.stayed);
    } else {
      // A plain folder outside the task directory (notes, a scratch dir): it moves whole, up to the size cap.
      const pack = await client.packWorkspace(sourceHost, { cwd, outDir: outDir(n++), asDir: true, maxTarBytes: MAX_LOOSE_BYTES });
      if (pack.meta.tooLarge) {
        notes.push(`${probe.root}: not copied, over ${MAX_LOOSE_BYTES / 1024 ** 2} MB; the session continues in the task directory.`);
      } else {
        cwdPiece = { piece: { kind: 'files', source: probe.root, rel: nameFor(path.posix.basename(probe.root)) }, pack };
        packed.push(cwdPiece);
      }
    }
  }

  // The task directory's own files, without its repositories (they rode above).
  if (sourceTaskDir && scan && scan.loose.count > 0) {
    if (scan.loose.bytes > MAX_LOOSE_BYTES) {
      log.session.info('task move: the task directory\'s loose files are too large to move', { taskId: task.id, bytes: scan.loose.bytes });
      notes.push(`${sourceTaskDir}: its loose files (${Math.round(scan.loose.bytes / 1024 ** 2)} MB) are over ${MAX_LOOSE_BYTES / 1024 ** 2} MB and stayed on the old host.`);
    } else {
      const pack = await client.packWorkspace(sourceHost, {
        cwd: sourceTaskDir, outDir: outDir(n++), asDir: true, exclude: scan.repos.map((r) => r.rel).filter(Boolean), maxTarBytes: MAX_LOOSE_BYTES,
      });
      packed.push({ piece: { kind: 'files', source: sourceTaskDir, rel: '' }, pack });
    }
  }

  const pieces: MovedPiece[] = [];
  const setUp = (piece: MovedPiece): void => { pieces.push(piece); if (piece.applied) opts.onApplied?.(piece); };
  // The target is asked to set a piece up: until it answers, a server stop leaves it in doubt.
  const apply = async (piece: MovedPiece, args: Parameters<typeof client.applyPack>[1]) => {
    opts.onApplying?.({ kind: piece.kind, source: piece.source, dest: args.dest });
    try {
      return await client.applyPack(targetHost, args);
    } catch (err) {
      // A refusal is an answer (nothing was set up there): only a stop's cut leaves it in doubt.
      if (!interruptedByShutdown(err)) opts.onRefused?.(args.dest);
      throw err;
    }
  };
  if (!opts.anyRoom) await refuseNoRoom(client, targetHost, targetTaskDir, packed.reduce((n, p) => n + p.pack.files.reduce((m, f) => m + f.size, 0), 0));
  for (const [i, p] of packed.entries()) {
    // What a run this server's stop cut short left of this piece (move-resume.ts).
    const earlier = earlierPiece({ done: opts.done, inDoubt: opts.inDoubt, piece: p.piece, meta: p.pack.meta, targetTaskDir, present });
    if (earlier?.kind === 'keep') {
      setUp(earlier.piece);
      log.session.info('task move: a piece an interrupted run already set up is kept', { taskId: task.id, dest: earlier.piece.dest });
      continue;
    }
    const dest = earlier?.kind === 'unpack' ? earlier.dest : p.piece.rel ? `${targetTaskDir}/${p.piece.rel}` : targetTaskDir;
    const bundleDir = `${transfersDir(targetHost)}/${moveId}/${i}/pack`;
    const moved: MovedWorkspace = await copyPack(p.pack, { sourceHost, targetHost, bundleDir });
    const m = p.pack.meta;
    const url = m.kind === 'git' ? cloneUrlOf(m) : undefined;
    const knownPath = m.kind === 'git' ? profile?.observed.repoPaths[repoKey(url, path.posix.basename(m.root))]?.path : undefined;
    const base: MovedPiece = {
      kind: p.piece.kind, source: p.piece.source, dest, applied: false, bytes: moved.bytes, ...(p.piece.own ? { own: p.piece.own } : {}),
      ...(m.kind === 'git' ? { branch: m.branch ?? null, head: m.head ?? null, changes: moved.files.includes('changes.patch'), untracked: moved.files.includes('untracked.tgz') ? m.untracked?.count ?? 0 : 0 } : {}),
      ...(m.print ? { print: m.print } : {}),
      ...(m.ahead ? { commits: m.ahead } : {}),
      ...(m.limited && (m.limited.leftOutTracked + m.limited.leftOutUntracked) > 0
        ? { leftOut: { count: m.limited.leftOutTracked + m.limited.leftOutUntracked, sample: m.limited.leftOut } } : {}),
    };
    // Into an existing copy: one the cut run made (as it holds it now), else one a move away left (as it left it).
    const leftDest = p.into ? `${targetTaskDir}/${p.into}` : undefined;
    const left = leftDest ? opts.leftOnTarget?.find((l) => l.path.replace(/\/+$/, '') === leftDest) : undefined;
    const leftExpect = left?.print ? { head: left.head, print: left.print } : undefined;
    let into: { dest: string; expect?: { head: string; print: string } } | null = leftDest ? { dest: leftDest, expect: leftExpect } : null;
    if (earlier?.kind === 'into') {
      const now = canInto ? await copyNow(client, targetHost, earlier.dest, `${transfersDir(targetHost)}/${moveId}/${i}/probe`) : undefined;
      // A copy a move away left, whose set-up's answer the stop cut off: this move's own only once it
      // holds the packed commit (else the target refused it, and it is still the user's as it was).
      const usersStill = !earlier.confirmed && !!left && earlier.dest === leftDest && !(now && now.head === m.head);
      into = usersStill ? { dest: earlier.dest, expect: leftExpect } : now ? { dest: earlier.dest, expect: now } : null;
    }
    if (targetMoves && into) {
      const intoDest = into.dest;
      try {
        const done = await apply(base, {
          dest: intoDest, bundleDir, into: true, ...(url ? { url } : {}), ...(into.expect ? { expect: into.expect } : {}),
        });
        setUp({ ...base, dest: intoDest, applied: true, ...(earlier ? {} : { into: true }), head: done.head ?? base.head, ...(done.setAside ? { setAside: true } : {}) });
        log.session.info(earlier ? 'task move: this run\'s pack is set up in the copy an interrupted run made' : 'task move: a repository returned into the copy it left', { taskId: task.id, dest: intoDest });
        continue;
      } catch (err) {
        // Cut off by this server's stop: whether it took is unknown (in doubt), never a refusal.
        if (interruptedByShutdown(err)) throw err;
        const why = err instanceof Error ? err.message.replace(/^transfer\.apply failed: /, '') : String(err);
        base.intoRefused = { dest: intoDest, why };
        log.session.info('task move: the copy the work left changed since; the work goes to a new folder', { taskId: task.id, dest: intoDest, newDest: dest, why });
      }
    }
    if (targetMoves) {
      try {
        const done = await apply(base, {
          dest, bundleDir, ...(knownPath && knownPath !== dest ? { cloneFrom: knownPath } : {}), ...(url ? { url } : {}),
        });
        setUp({ ...base, applied: true, head: done.head ?? base.head });
        continue;
      } catch (err) {
        if (interruptedByShutdown(err)) throw err;
        base.error = err instanceof Error ? err.message.replace(/^transfer\.apply failed: /, '') : String(err);
        // The target's daemon removed what its own apply made; nothing else is touched here.
        log.session.warn('task move: the target could not set a piece up; the new session will', { taskId: task.id, dest, error: base.error });
      }
    }
    base.steps = workspaceInstructions(moved, { repoRoot: knownPath && !targetMoves ? knownPath : dest, known: !!knownPath && !targetMoves });
    setUp(base);
  }

  const cwdOnTarget = (() => {
    if (!cwdPiece) return targetTaskDir;
    const piece = pieces[packed.indexOf(cwdPiece)];
    // A piece the target could not set up has no folder there (a failed apply removes
    // what it made): the session starts in the task directory and its steps name the dest.
    if (!piece || !piece.applied) return targetTaskDir;
    return relCwd && !relCwd.startsWith('..') ? `${piece.dest}/${relCwd}` : piece.dest;
  })();
  return {
    cwd: cwdOnTarget, targetTaskDir, pieces, cleanRepos, held, summary: [...describeMovedWork(pieces, cleanRepos), ...notes],
    ...(ownRoot && cwdPiece?.piece.source === ownRoot ? { ownRootMoved: ownRoot } : {}),
    // Only a whole move clears anything: every piece set up on the target.
    clearable: pieces.every((p) => p.applied) ? clearable : [],
    waiting: pieces.flatMap((p, i) => (p.applied ? [] : [String(i)])),
    leftCopies: packed.filter((p) => p.piece.kind === 'repo' && p.pack.meta.kind === 'git' && p.pack.meta.head)
      .map((p) => ({ path: p.piece.source, head: p.pack.meta.head!, ...(p.pack.meta.print ? { print: p.pack.meta.print } : {}) })),
  };
}

/**
 * After a move is done (its new session started), the files it carried away from a shared
 * checkout on the old host are backed up under the task's directory there and cleared, so
 * a later landing in that checkout does not meet them as another writer's edits (2026-10-31:
 * three such sets were cleared by hand in one day). Each file is cleared only while it still
 * holds what was packed; one a writer changed since stays and is named. One line per checkout.
 */
export async function clearMovedCopies(work: Pick<MovedWork, 'clearable'>, opts: { taskId: string; sourceHost: string; targetHost: string }): Promise<string[]> {
  if (work.clearable.length === 0) return [];
  const client = await import('./daemon-transfer-client.js');
  const lines: string[] = [];
  const { taskDirForHost } = await import('../sessions/task-dir-place.js');
  const taskDir = await taskDirForHost(opts.taskId, opts.sourceHost).catch(() => null);
  const can = await client.hostCanClear(opts.sourceHost).catch(() => false);
  const day = new Date().toISOString().slice(0, 10);
  const to = opts.targetHost === LOCAL_HOST ? 'this-mac' : opts.targetHost.replace(/[^\w.-]+/g, '_');
  for (const c of work.clearable) {
    const names = c.files.map((f) => f.path);
    const list = `${names.slice(0, 5).join(', ')}${names.length > 5 ? ', …' : ''}`;
    if (!can || !taskDir) {
      lines.push(`Still in ${c.root} on the old host: ${names.length} file${names.length === 1 ? '' : 's'} this task changed (${list}); ${!taskDir ? 'its task directory there is unknown' : 'that host\'s Walnut server cannot clear them yet'}, so they were left as they are.`);
      continue;
    }
    try {
      let backupTo = '';
      let res: Awaited<ReturnType<typeof client.clearMovedFiles>> | null = null;
      for (let i = 1; i <= 5 && !res; i++) {
        backupTo = `${taskDir}/moved-out/${day}-${path.posix.basename(c.root)}-to-${to}${i > 1 ? `-${i}` : ''}`;
        res = await client.clearMovedFiles(opts.sourceHost, { root: c.root, files: c.files, backupFrom: c.backupFrom, backupTo }).catch((err: unknown) => {
          if ((err as { code?: string }).code === 'dest_not_empty') return null;
          throw err;
        });
      }
      if (!res) throw new Error('no free backup folder');
      if (res.cleared.length) lines.push(`Cleared from ${c.root} on the old host: ${res.cleared.length} file${res.cleared.length === 1 ? '' : 's'} this task changed, backed up in ${res.backup} (README.txt says how to put them back).`);
      if (c.leftUntracked) lines.push(`  Left in ${c.root}: ${c.leftUntracked} new file${c.leftUntracked === 1 ? '' : 's'} over the copy's size cap (they did not move).`);
      if (res.kept.length) {
        lines.push(`  Left in ${c.root}: ${res.kept.map((k) => `${k.path} (${k.reason})`).slice(0, 5).join(', ')}${res.kept.length > 5 ? ', …' : ''}.`);
      }
    } catch (err) {
      // This server is stopping: the files stay in the checkout, and nobody is told they were cleared.
      if (interruptedByShutdown(err)) throw err;
      log.session.warn('task move: the moved files could not be cleared from the shared checkout', { taskId: opts.taskId, root: c.root, error: err instanceof Error ? err.message : String(err) });
      lines.push(`Still in ${c.root} on the old host: ${names.length} file${names.length === 1 ? '' : 's'} this task changed (${list}); clearing them failed (${err instanceof Error ? err.message : String(err)}).`);
    }
  }
  return lines;
}

/** One line per piece, plain words, for the outcome and the new session's first message. */
export function describeMovedWork(pieces: readonly MovedPiece[], cleanRepos: MovedWork['cleanRepos']): string[] {
  const lines: string[] = [];
  for (const p of pieces) {
    const what: string[] = [];
    if (p.own) what.push(`only the ${p.own.count} file${p.own.count === 1 ? '' : 's'} this task wrote there (${p.own.sample.join(', ')}${p.own.count > p.own.sample.length ? ', …' : ''})`);
    else if (p.kind === 'files') what.push('its files');
    else {
      what.push(`branch ${p.branch ?? '(detached)'}${p.head ? ` at ${p.head.slice(0, 12)}` : ''}`);
      if (p.commits) what.push(`${p.commits} commit${p.commits === 1 ? '' : 's'} no remote has`);
      if (p.changes) what.push('uncommitted changes');
      if (p.untracked) what.push(`${p.untracked} untracked file${p.untracked === 1 ? '' : 's'}`);
    }
    const from = p.kind === 'checkout' ? `${p.source} (a shared checkout: only this task's own files)` : p.source;
    lines.push(`${from} -> ${p.dest}${p.into ? ' (back in the folder it left there)' : ''}: ${what.join(', ')}${p.applied ? '' : `; ${NOT_SET_UP} (${p.error ?? 'the target host\'s Walnut server cannot'}), the new session does it`}.`);
    if (p.setAside) lines.push(`  The uncommitted files ${p.dest} still held from when the work left are kept in a git stash there (git stash list).`);
    if (p.intoRefused) lines.push(`  ${p.intoRefused.dest} stayed as it was (${p.intoRefused.why}); this work is in ${p.dest}.`);
    if (p.leftOut) {
      const sample = `${p.leftOut.sample.slice(0, 5).join(', ')}${p.leftOut.count > 5 ? ', …' : ''}`;
      lines.push(`  Left on the old host: ${p.leftOut.count} changed file${p.leftOut.count === 1 ? '' : 's'} in ${p.source} that this task's edit tools did not write (${sample}).`);
    }
  }
  for (const r of cleanRepos) lines.push(`${r.source}: not copied, nothing in it a remote lacks${r.url ? ` (clone ${r.url} when needed)` : ''}.`);
  return lines;
}
