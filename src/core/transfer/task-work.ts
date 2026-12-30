/**
 * What a task works in on its host, and moving exactly that to another host.
 * A task's session often runs in a SHARED checkout full of other agents' uncommitted files,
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
import { livesInDataFolder } from '../sessions/folder-record.js';
import { log } from '../../logging/index.js';
import type { SessionRecord, Task } from '../types.js';
import { LOCAL_HOST } from './planner.js';
import { copyPack, transfersDir, workspaceInstructions, type MovedWorkspace } from './workspace.js';
import type { PackedFile } from './daemon-transfer-client.js';
import { readHostProfile, repoKey } from '../hosts/host-profile.js';
import { interruptedByShutdown } from '../server-stopping.js';
import { MOVE_MIN_FREE_BYTES } from './move-room.js';
import { copyNow, earlierPiece } from './move-resume.js';
import { planFiles, planWork, targetNamer, type CleanRepo, type Packed } from './work-plan.js';
import { describeStays, FETCH_OWN, type MoveFiles } from './move-files.js';
import { cloneUrlOf, TaskWorkError } from './work-words.js';
import type { LeftFolder } from './held-folder.js';
import type { LeftCopy, MovedPiece } from './carry-types.js';
export { TaskWorkError, cloneUrlOf, sameRepoUrl } from './work-words.js';
export { targetNamer } from './work-plan.js';
export type { LeftCopy } from './carry-types.js';
export type { WorkPiece, MovedPiece } from './carry-types.js';

export interface MovedWork {
  /** The session's folder on the target. */
  cwd: string;
  targetTaskDir: string;
  /** The folder every piece went under: the task directory, or `under`'s new one in it. */
  base: string;
  pieces: MovedPiece[];
  /** Repositories not set up there; they hold nothing a remote lacks. */
  cleanRepos: CleanRepo[];
  /** Plain words for the outcome and the new session: what moved and what did not. */
  summary: string[];
  /** Why the session's folder did not ride whole when it never does (held-folder.ts), else null. */
  held: LeftFolder | null;
  /** The `ownRoots` folders that rode. */
  ownRootsMoved: string[];
  /** What went and what stayed, as records (Task.engine_switch.files). */
  files: MoveFiles;
  /** A shared checkout's own files that rode: cleared from it once the move is done (clearMovedCopies). */
  clearable: Array<{ root: string; files: PackedFile[]; backupFrom: string; leftUntracked?: number }>;
  /** The task directory's repositories as they left the source host: a move back returns each into its copy while it is unchanged. */
  leftCopies: LeftCopy[];
  /** The transfer files of the pieces the new session sets up itself, by their folder's number: they outlive the move (pack-cleanup.ts). */
  waiting: string[];
}

/** How long the clean repositories of one move may take to clone again, together. */
const CLEAN_CLONES_MS = 5 * 60_000;
const MAX_STAYED_NAMES = 500;

/** In a piece's line (Task.engine_switch.moved) when the target did not set it up; pack-cleanup.ts reads it there. */
export const NOT_SET_UP = 'NOT set up yet';

/** What moveTaskWork is asked to move. */
export interface MoveTaskWorkOptions {
  task: Pick<Task, 'id' | 'title' | 'org_role' | 'walnut_agent'>; session: SessionRecord; sourceHost: string; targetHost: string; moveId: string;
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
  /** A new folder of the target's task directory that holds every piece, so none meets what is there now
   *  (fetch-left-work.ts); its name gets a number when it is taken. Unset: the task directory itself. */
  under?: string;
  /** Told the folder the pieces go under before anything is made there. */
  onBase?: (dir: string) => void;
  /** Folders of the task directory (relative to it) the asker keeps on the old host. */
  leave?: readonly string[];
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

  // A name the target's task directory already holds (a move back finds its old copies there) is never reused.
  const { DaemonFileReader } = await import('../daemon-file-reader.js');
  // A listing that fails is no answer: a name thought free could hold an older copy.
  const existing = await new DaemonFileReader(targetHost).listDirStrict(targetTaskDir).catch((err: unknown) => {
    throw new TaskWorkError(`The task directory on ${targetHost} could not be read: ${err instanceof Error ? err.message : String(err)}`, 502, 'target_task_dir');
  });
  // Everything in one folder of its own: names in it are free, and no piece returns into a copy outside it.
  const destBase = opts.under ? `${targetTaskDir}/${targetNamer(existing)(opts.under)}` : targetTaskDir;
  opts.onBase?.(destBase);
  // A move back finds the copies the work left there: a repository returns into its own copy
  // when nothing changed in it since ('task-move-into-v1'), not into a second folder beside it.
  const present = new Set(existing);
  const canInto = targetMoves && !opts.under && await client.hostCanMoveInto(targetHost).catch(() => false);
  const plan = await planWork({
    client, session, sourceHost, targetHost, moveId, sourceTaskDir, targetTaskDir, existing: opts.under ? [] : existing, targetMoves, canInto,
    ...(opts.leftOnTarget ? { leftOnTarget: opts.leftOnTarget } : {}), ...(opts.ownRoots ? { ownRoots: opts.ownRoots } : {}), ...(opts.under ? { apart: true } : {}),
    ...(opts.leave?.length ? { leave: opts.leave } : {}), ...(livesInDataFolder(task) ? { elsewhereStays: true } : {}),
  });
  const { packed, cwdPiece, relCwd, notes, cleanRepos } = plan;
  const profile = await readHostProfile(targetHost).catch(() => null);

  /** Each packed piece as it was set up, in order; null: a clean repository that could not be cloned again (named in cleanRepos). */
  const results = new Map<Packed, MovedPiece | null>();
  const pieces: MovedPiece[] = [];
  const setUp = (p: Packed, piece: MovedPiece): void => { results.set(p, piece); pieces.push(piece); if (piece.applied) opts.onApplied?.(piece); };
  // Repositories set up again from a remote only: they never hold a move up for long (their own time, not the others').
  let cleanLeft = CLEAN_CLONES_MS;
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
    const inner = p.parent && p.at ? { in: results.get(p.parent), at: p.at } : undefined;
    // What a run this server's stop cut short left of this piece (move-resume.ts).
    const earlier = earlierPiece({ done: opts.done, inDoubt: opts.inDoubt, piece: p.piece, meta: p.pack.meta, targetTaskDir, present });
    if (earlier?.kind === 'keep') {
      setUp(p, earlier.piece);
      log.session.info('task move: a piece an interrupted run already set up is kept', { taskId: task.id, dest: earlier.piece.dest });
      continue;
    }
    // One inside another goes where that one was set up, whatever its folder is called there.
    let dest = earlier?.kind === 'unpack' ? earlier.dest : inner?.in ? `${inner.in.dest}/${inner.at}` : p.piece.rel ? `${destBase}/${p.piece.rel}` : destBase;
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
      ...(m.stays?.length ? { stays: m.stays } : {}), ...(m.sharedRefs ? { sharedRefs: m.sharedRefs } : {}),
    };
    // Into an existing copy: one the cut run made (as it holds it now), else one a move away left (as it left it).
    // One inside another belongs in that one: its old copy serves only where the one around it returned as well.
    const back = !inner || !!inner.in?.into || p.into === dest;
    const leftDest = back ? p.into : undefined;
    const left = back ? p.left : undefined;
    const leftExpect = left?.print ? { head: left.head, print: left.print, ...(left.stayed?.length ? { stayed: left.stayed } : {}) } : undefined;
    let into: { dest: string; expect?: { head: string; print: string; stayed?: string[] } } | null = leftDest ? { dest: leftDest, expect: leftExpect } : null;
    if (earlier?.kind === 'into') {
      const now = canInto ? await copyNow(client, targetHost, earlier.dest, `${transfersDir(targetHost)}/${moveId}/${i}/probe`) : undefined;
      // A copy a move away left, whose set-up's answer the stop cut off: this move's own only once it
      // holds the packed commit (else the target refused it, and it is still the user's as it was).
      const usersStill = !earlier.confirmed && !!left && earlier.dest === leftDest && !(now && now.head === m.head);
      into = usersStill ? { dest: earlier.dest, expect: leftExpect } : now ? { dest: earlier.dest, expect: now } : null;
    }
    // Its repository is not there yet: set up now, it would only stand in that one's way.
    const waits = !!inner && !inner.in?.applied;
    if (waits) base.error = 'the repository around it is not set up yet';
    if (targetMoves && into && !waits) {
      const intoDest = into.dest;
      try {
        const done = await apply(base, {
          dest: intoDest, bundleDir, into: true, ...(url ? { url } : {}), ...(into.expect ? { expect: into.expect } : {}),
        });
        setUp(p, { ...base, dest: intoDest, applied: true, ...(earlier ? {} : { into: true }), head: done.head ?? base.head, ...(done.setAside ? { setAside: true } : {}), ...(done.refs ? { refs: done.refs } : {}) });
        log.session.info(earlier ? 'task move: this run\'s pack is set up in the copy an interrupted run made' : 'task move: a repository returned into the copy it left', { taskId: task.id, dest: intoDest });
        continue;
      } catch (err) {
        // Cut off by this server's stop: whether it took is unknown (in doubt), never a refusal.
        if (interruptedByShutdown(err)) throw err;
        const why = err instanceof Error ? err.message.replace(/^transfer\.apply failed: /, '') : String(err);
        base.intoRefused = { dest: intoDest, why };
        // `dest_changed`: a repository is there, with something of its own since. Anything else: there is none to go on in.
        if (p.clean && (err as { code?: string }).code === 'dest_changed') {
          // Nothing of the task's is in it: the copy there serves as it is.
          results.set(p, null);
          cleanRepos.push({ source: p.piece.source, ...(url ? { url } : {}), ...(m.stays?.length ? { stays: m.stays } : {}), why: `${intoDest} there stays as it is (${why})` });
          continue;
        }
        // Its own place in the repository around it is taken by that copy.
        if (inner) base.dest = dest = `${targetTaskDir}/${plan.nameFor(p.piece.rel.split('/').join('-'))}`;
        log.session.info('task move: the copy the work left changed since; the work goes to a new folder', { taskId: task.id, dest: intoDest, newDest: dest, why });
      }
    }
    if (targetMoves && !waits) {
      const from = Date.now();
      try {
        const done = await apply(base, {
          dest, bundleDir, ...(knownPath && knownPath !== dest ? { cloneFrom: knownPath } : {}), ...(url ? { url } : {}), ...(p.submodule ? { submodule: true } : {}),
          ...(p.clean ? { cloneTimeoutMs: Math.max(1000, cleanLeft) } : {}),
        });
        setUp(p, { ...base, applied: true, head: done.head ?? base.head, ...(done.refs ? { refs: done.refs } : {}) });
        continue;
      } catch (err) {
        if (interruptedByShutdown(err)) throw err;
        if (p.clean) {
          results.set(p, null);
          cleanRepos.push({ source: p.piece.source, ...(url ? { url } : {}), ...(m.stays?.length ? { stays: m.stays } : {}), why: `it could not be cloned again there (${err instanceof Error ? err.message.replace(/^transfer\.apply failed: /, '') : String(err)})` });
          continue;
        }
        base.error = err instanceof Error ? err.message.replace(/^transfer\.apply failed: /, '') : String(err);
        // The target's daemon removed what its own apply made; nothing else is touched here.
        log.session.warn('task move: the target could not set a piece up; the new session will', { taskId: task.id, dest, error: base.error });
      } finally {
        if (p.clean) cleanLeft -= Date.now() - from;
      }
    }
    base.steps = workspaceInstructions(moved, { repoRoot: knownPath && !targetMoves ? knownPath : dest, known: !!knownPath && !targetMoves });
    setUp(p, base);
  }

  const cwdOnTarget = await (async () => {
    if (plan.cwdInPlace) return plan.cwdInPlace;
    const piece = cwdPiece ? results.get(cwdPiece) : undefined;
    // A piece the target could not set up has no folder there (a failed apply removes
    // what it made): the session starts in the task directory and its steps name the dest.
    if (!piece || !piece.applied) return targetTaskDir;
    if (!relCwd || relCwd.startsWith('..')) return piece.dest;
    const deeper = `${piece.dest}/${relCwd}`;
    // The folder may not have come: made again by a build, or only in commits a new clone lacks.
    return new DaemonFileReader(targetHost).listDirStrict(deeper).then(() => deeper, () => piece.dest);
  })();
  const index = (piece: Packed) => String(packed.indexOf(piece));
  return {
    cwd: cwdOnTarget, targetTaskDir, base: destBase, pieces, cleanRepos, held: plan.held, summary: [...describeMovedWork(pieces, cleanRepos), ...notes],
    files: planFiles({ packed: packed.filter((p) => results.get(p)), cleanRepos, stays: plan.stays }),
    ownRootsMoved: plan.ownRootsMoved,
    // Only a whole move clears anything: every piece set up on the target.
    clearable: pieces.every((p) => p.applied) ? plan.clearable : [],
    waiting: packed.flatMap((p) => (results.get(p) && !results.get(p)!.applied ? [index(p)] : [])),
    leftCopies: packed.flatMap((p): LeftCopy[] => {
      const m = p.pack.meta;
      const at = results.get(p);
      if (p.piece.kind !== 'repo' || m.kind !== 'git' || !m.head) return [];
      // Too many files stayed to keep by name: a return then goes to a folder of its own.
      const known = (m.stayedFiles?.length ?? 0) <= MAX_STAYED_NAMES;
      return [{ path: p.piece.source, head: m.head, ...(m.print && known ? { print: m.print } : {}), ...(at?.applied ? { to: at.dest } : {}), ...(m.stayedFiles?.length && known ? { stayed: m.stayedFiles } : {}) }];
    }),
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
    lines.push(...describeStays(p, p.refs));
    if (p.intoRefused) lines.push(`  ${p.intoRefused.dest} stayed as it was (${p.intoRefused.why}); this work is in ${p.dest}.`);
    if (p.leftOut) {
      const sample = `${p.leftOut.sample.slice(0, 5).join(', ')}${p.leftOut.count > 5 ? ', …' : ''}`;
      lines.push(`  Left on the old host: ${p.leftOut.count} changed file${p.leftOut.count === 1 ? '' : 's'} in ${p.source} that this task's record does not name (${sample}). ${FETCH_OWN}`);
    }
  }
  for (const r of cleanRepos) lines.push(`${r.source}: not copied, nothing in it a remote lacks${r.why ? `; ${r.why}` : ''}${r.url ? ` (clone ${r.url} when needed)` : ''}.`, ...describeStays({ stays: r.stays }));
  return lines;
}
