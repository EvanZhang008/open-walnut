/**
 * What of a task's work rides to another host, packed on the host that holds it, and what stays, with
 * the reason (task-work.ts carries out what this decides).
 *
 * The rule: everything that is the task's own rides or is named (`stays`, `notes`), nothing is left
 * without a word. The task's own is
 *   - every repository in its task directory, whole, with the repositories inside it (submodules, clones
 *     git does not track), its other branches and its stashes; one that holds nothing a remote lacks is
 *     set up again from its remote;
 *   - the task directory's other files;
 *   - its isolated workspace (`ownRoots`), whole, whether or not the session ran in it;
 *   - of a checkout others may share: only the files the session itself changed there and its own
 *     branch, never another writer's (2026-11-12: a move shipped 2,240 commits of a shared main);
 *   - of any other folder outside those (notes, ~/projects, a home, a temp folder), which others may work in
 *     too: only the files the session wrote there (held-folder.ts), whoever else's are beside them;
 *   - what the session wrote anywhere else: those files, from wherever they are.
 * A key or a sign-in never rides (lib/secret-names.ts).
 *
 * `look` decides the same and packs nothing: what a move would carry, before it is asked for.
 */
import path from 'node:path';
import { thisMachine } from '../own-machine.js';
import { log } from '../../logging/index.js';
import type { SessionRecord } from '../types.js';
import { LOCAL_HOST } from './planner.js';
import { transfersDir } from './workspace.js';
import type { PackedFile, PackMeta, PackOptions, PackReply, ScanReply } from './daemon-transfer-client.js';
import { readHostProfile } from '../hosts/host-profile.js';
import { interruptedByShutdown } from '../server-stopping.js';
import { packAgainstTarget, setUpFrom } from './target-base.js';
import { ownFiles } from './own-files.js';
import { lookAtFolder, ownOf, realOn, type LeftFolder, type OwnOf } from './held-folder.js';
import { count, describeStays, FETCH_OWN, OTHERS_WHY, packFiles, type FileStays, type MoveFiles } from './move-files.js';
import type { LeftCopy, WorkPiece } from './carry-types.js';
import { cloneUrlOf, sameRepoUrl, TaskWorkError } from './work-words.js';

type Client = typeof import('./daemon-transfer-client.js');

/** Files of one piece together: the task directory's loose files, those of a folder others share, a repository's untracked files. */
export const MAX_PIECE_BYTES = 200 * 1024 * 1024;
/** Repositories inside others that ride in one move, and clean ones cloned again: past these they are named. */
const MAX_INNER = 40;
const MAX_CLEAN = 10;

export interface Packed {
  piece: WorkPiece; pack: PackReply;
  /** The folder on the target this repository left on a move away, tried first; `left`: how it left it. */
  into?: string; left?: LeftCopy;
  /** A repository inside another piece: it goes to `at` in that piece's folder, once that one is set up. */
  parent?: Packed; at?: string; submodule?: true;
  /** Nothing in it a remote lacks: set up from the remote, and only named when that does not work. */
  clean?: true;
}

/** A repository with nothing of the task's in it a remote lacks: not copied. `stays`: what git ignores in it. */
export interface CleanRepo { source: string; url?: string; why?: string; stays?: PackMeta['stays'] }

export interface WorkPlan {
  packed: Packed[];
  /** The piece the session's folder is in, and where in it. */
  cwdPiece?: Packed; relCwd: string;
  /** The session goes on in this folder of the target, its own checkout of the shared one it ran in. */
  cwdInPlace?: string;
  cleanRepos: CleanRepo[];
  /** Plain words beside the pieces' own lines. */
  notes: string[];
  stays: FileStays[];
  held: LeftFolder | null;
  clearable: Array<{ root: string; files: PackedFile[]; backupFrom: string; leftUntracked?: number }>;
  ownRootsMoved: string[];
  /** A free name under the target's task directory (targetNamer). */
  nameFor: (want: string, layout?: boolean) => string;
}

export interface PlanWorkOptions {
  client: Client; session: SessionRecord; sourceHost: string; targetHost: string; moveId: string;
  sourceTaskDir: string | null; targetTaskDir: string;
  /** What the target's task directory holds: a name there is never reused. */
  existing: readonly string[];
  /** The target sets packs up itself, and into a copy that is there. */
  targetMoves: boolean; canInto: boolean;
  leftOnTarget?: readonly LeftCopy[];
  ownRoots?: readonly string[];
  /** Decide only: nothing is packed and nothing is written on either host. */
  look?: boolean;
  /** The task runs on already and its work comes beside it (fetch-left-work.ts): only what is the task's own is
   *  packed, and nothing is set up just for a session to go on in. */
  apart?: boolean;
  /** Folders of the task directory (relative to it) the asker keeps on the old host. */
  leave?: readonly string[];
  /** The task works across all the user keeps (Main, an ask): what it wrote outside its task directory is as often
   *  their data as its own work, and nothing here can tell which, so it stays. Its folder may be either by now. */
  elsewhereStays?: boolean;
}

/** What stayed of a folder nothing rode from, as a pack's own answer. */
const staysOnly = (root: string, stays: NonNullable<PackMeta['stays']>): PackMeta => ({ kind: 'dir', root, relCwd: '', createdAt: '', tooLarge: true, stays });

export const trimDir = (p: string): string => p.replace(/\/+$/, '');
export const hostLabel = (h: string): string => (h === LOCAL_HOST ? thisMachine() : h);

export function inside(child: string, parent: string): boolean {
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

export async function planWork(o: PlanWorkOptions): Promise<WorkPlan> {
  const { client, session, sourceHost, targetHost, moveId, sourceTaskDir, targetTaskDir, targetMoves, canInto, look, apart } = o;
  const cwd = trimDir(session.cwd ?? '');
  const nameFor = targetNamer(o.existing);
  const plan: WorkPlan = { packed: [], relCwd: '', cleanRepos: [], notes: [], stays: [], held: null, clearable: [], ownRootsMoved: [], nameFor };
  const { packed, notes } = plan;
  const present = new Set(o.existing);
  const profile = await readHostProfile(targetHost).catch(() => null);
  const outDir = (n: number) => `${transfersDir(sourceHost)}/${moveId}/${n}/pack`;
  let n = 0;
  // An older Walnut server on the source packs as it always did: it names nothing it leaves.
  const whole = await client.hostPacksWhole(sourceHost).catch(() => false);
  const wholly: Pick<PackOptions, 'whole' | 'look' | 'maxUntrackedBytes'> = whole ? { whole: true, maxUntrackedBytes: MAX_PIECE_BYTES, ...(look ? { look: true } : {}) } : {};
  const targetWhole = targetMoves && await client.hostPacksWhole(targetHost).catch(() => false);
  // A pack names its folder by the real path; the record of where a copy went may name it through a link.
  const lefts: Array<LeftCopy & { real?: string }> = [];
  for (const l of canInto ? o.leftOnTarget ?? [] : []) lefts.push({ ...l, ...(l.now ? { real: trimDir(await realOn(client, sourceHost, l.now)) } : {}) });
  // A repository's pack bundles only the commits the copies it may be set up from on the target
  // lack (target-base.ts); a look at what it is (meta only) names those copies by its URL.
  const sourceBase = !look && targetMoves && await client.hostHasMoveBase(sourceHost).catch(() => false);
  const against = (roots: Array<string | undefined>) => ({ client, sourceHost, targetHost, roots: targetMoves && !look ? roots : [], againDir: () => outDir(n++) });
  const rootsOf = (meta: PackMeta, intoDest?: string) => meta.kind === 'git' && meta.head && !meta.headOnRemote ? setUpFrom({ root: meta.root, url: cloneUrlOf(meta) }, profile, intoDest) : [];
  /** What it is only, never its commits: noBundle, and noFullBundle for an older daemon that ignores it. */
  const probe = (dir: string, extra: Partial<PackOptions> = {}) => client.packWorkspace(sourceHost, { cwd: dir, outDir: outDir(n++), paths: [], noBundle: true, noFullBundle: true, ...extra });
  const packRepo = async (root: string, intoDest?: string): Promise<PackReply> => {
    const base = sourceBase ? await probe(root) : null;
    const pack = await packAgainstTarget(against(base ? rootsOf(base.meta, intoDest) : []), { cwd: root, outDir: outDir(n++), ...wholly });
    const refs = pack.meta.refs;
    if (!refs || targetWhole) return pack;
    // Its server would leave them out without a word.
    const names = [...refs.branches.map((b) => `branch ${b.name}`), ...refs.stashes.map((x) => `stash "${x.message}"`)];
    const { refs: _dropped, ...meta } = pack.meta;
    return { ...pack, meta: { ...meta, stays: [...(meta.stays ?? []), { why: 'failed', count: names.length, sample: names.slice(0, 8), note: `the Walnut server on ${hostLabel(targetHost)} is too old to set them up` }] } };
  };
  const noteClearable = (root: string, pack: PackReply): void => {
    if (pack.meta.limited?.files?.length) plan.clearable.push({ root, files: pack.meta.limited.files, backupFrom: pack.outDir, leftUntracked: pack.meta.untracked?.skippedCount ?? 0 });
  };
  /** Words for the new session, and the same as a record of what stayed. */
  const stayed = (words: string, code: FileStays['code'], source: string, why: string): void => { notes.push(words); plan.stays.push({ code, words: source, names: [source], why }); };

  let inner = 0;
  let clean = 0;
  /** The repositories a pack found inside its folder, each as a piece of its own (`into`: under the parent's folder there). */
  const takeInner = async (from: Packed, take: (root: string, at: string, submodule?: true) => Promise<unknown>): Promise<void> => {
    for (const i of from.pack.meta.inner ?? []) {
      const root = path.posix.join(from.pack.meta.root, i.path);
      if (++inner <= MAX_INNER) await take(root, i.path, i.submodule);
      else stayed(`${root}: a repository inside, not copied: at most ${MAX_INNER} ride in one move.`, 'large', root, 'too many repositories inside');
    }
    // An older daemon only counts them.
    if (!from.pack.meta.inner && from.pack.meta.untracked?.nestedRepos?.length) {
      const names = from.pack.meta.untracked.nestedRepos;
      stayed(`${from.piece.source}: the repositories inside it stayed on the old host: ${names.slice(0, 5).join(', ')}.`, 'failed', from.piece.source, 'its Walnut server is too old to pack them');
    }
  };
  const takeInside = (parent: Packed) => async (root: string, at: string, submodule?: true): Promise<void> => {
    const pack = await packRepo(root);
    const p: Packed = { piece: { kind: 'repo', source: root, rel: `${parent.piece.rel}/${at}` }, pack, parent, at, ...(submodule ? { submodule } : {}), ...leftCopy(root) };
    packed.push(p);
    await takeInner(p, takeInside(p));
  };
  const leftCopy = (root: string, want?: string): { into?: string; left?: LeftCopy } => {
    if (!canInto) return {};
    const left = lefts.find((l) => (l.now ? trimDir(l.now) === root || l.real === root : want !== undefined && trimDir(l.path) === `${targetTaskDir}/${want}`));
    if (left) return { into: trimDir(left.path), left };
    return want !== undefined && present.has(want.split('/')[0]!) ? { into: `${targetTaskDir}/${want}` } : {};
  };
  /** A repository (or folder) that is all the task's. */
  const takeRepo = async (root: string, want: string, layout: boolean): Promise<Packed | null> => {
    const back = leftCopy(root, layout ? want : undefined);
    const pack = await packRepo(root, back.into);
    const m = pack.meta;
    const url = cloneUrlOf(m);
    const nothingOwn = m.kind === 'git' && !m.dirty && !!m.head && !!m.headOnRemote && !!url && !m.refs && !m.inner?.length;
    // The session's own folder always goes: it is where the work continues.
    const isClean = nothingOwn && (apart || !(cwd && inside(cwd, root)));
    if (isClean && (apart || !targetMoves || !whole || ++clean > MAX_CLEAN)) { plan.cleanRepos.push({ source: root, url, ...(m.stays?.length ? { stays: m.stays } : {}) }); return null; }
    const p: Packed = { piece: { kind: 'repo', source: root, rel: nameFor(want, layout) }, pack, ...(m.kind === 'git' && !m.noCommits ? back : {}), ...(isClean ? { clean: true as const } : {}) };
    packed.push(p);
    await takeInner(p, takeInside(p));
    return p;
  };

  const leave = sourceTaskDir ? o.leave ?? [] : [];
  const kept = (rel: string) => leave.some((l) => inside(rel || '.', l));
  const scanned: ScanReply | null = sourceTaskDir ? await client.scanWorkDir(sourceHost, sourceTaskDir) : null;
  // A repository rides whole, so a folder inside one cannot be left: refused, never copied and called left.
  const notInside = (rel: string): void => {
    const l = leave.find((x) => inside(x, rel || '.') && !inside(rel || '.', x));
    if (l) throw new TaskWorkError(`${l} is inside the repository ${rel || sourceTaskDir}, which moves whole: name the repository itself, or move without leaving ${l}`, 409, 'leave_in_repository');
  };
  for (const r of scanned?.repos ?? []) notInside(r.rel);
  if (leave.length) {
    const { DaemonFileReader } = await import('../daemon-file-reader.js');
    const reader = new DaemonFileReader(sourceHost);
    for (const l of leave) {
      const names = await reader.listDirStrict(path.posix.dirname(`${sourceTaskDir}/${l}`)).catch((err: unknown) => {
        // Only the host's own answer says it is not there; a link that dropped is waited for as anywhere in a move.
        if (err instanceof Error && err.message.startsWith('could not list')) return null;
        throw err;
      });
      if (!names?.includes(path.posix.basename(l))) throw new TaskWorkError(`${sourceTaskDir} has no ${l} to leave there: nothing was moved`, 409, 'leave_not_there');
    }
  }
  const scan = scanned && leave.length ? { ...scanned, repos: scanned.repos.filter((r) => !kept(r.rel)) } : scanned;
  if (leave.length) stayed(`${sourceTaskDir}: ${leave.join(', ')} stayed on ${hostLabel(sourceHost)}, as the move was asked to; nothing there changed. Read them on that host.`, 'folder', leave.map((l) => `${sourceTaskDir}/${l}`).join(', '), 'the move was asked to leave them');
  for (const repo of scan?.repos ?? []) await takeRepo(repo.root, repo.rel || path.posix.basename(repo.root), true);

  // The session's folder outside the task directory: a checkout others may share.
  let cwdPiece = packed.filter((p) => cwd && inside(cwd, p.piece.source)).at(-1);
  // Where in its repository the session ran, kept when it continues in another copy of it.
  plan.relCwd = cwdPiece && cwd ? path.posix.relative(cwdPiece.piece.source, cwd) : '';
  const inTaskDir = !!sourceTaskDir && inside(cwd, sourceTaskDir);
  /** Folders whose whole content is dealt with, and checkouts of which only their own files are (one inside them is not). */
  const covered = new Set<string>();
  const coveredItself = new Set<string>();

  for (const root of (o.ownRoots ?? []).map(trimDir).filter(Boolean)) {
    if ((sourceTaskDir && inside(root, sourceTaskDir)) || packed.some((p) => inside(root, p.piece.source))) continue;
    // The task's isolated workspace: its commits, changes and untracked files are all the task's.
    const holdsCwd = !!cwd && inside(cwd, root);
    try {
      const p = await takeRepo(root, path.posix.basename(root), false);
      if (!p) continue;
      plan.ownRootsMoved.push(root);
      notes.push(`${root}: the task's isolated workspace; it moved whole, and the task no longer runs in it (it stays on ${hostLabel(sourceHost)} as it was).`);
      if (holdsCwd && !cwdPiece) { cwdPiece = p; plan.relCwd = path.posix.relative(root, cwd); }
    } catch (err) {
      // Not the folder the session ran in: a workspace that is gone never stops the move.
      if (holdsCwd || interruptedByShutdown(err) || !(err instanceof client.TransferCommandError)) throw err;
      stayed(`${root}: the task's isolated workspace could not be packed (${err.message}); it stayed on ${hostLabel(sourceHost)}.`, 'failed', root, err.message);
    }
  }

  /**
   * Of a folder others may work in, what the session's record says it wrote. `rel`: the name its loose files' folder gets.
   * `beside`: the session goes on in that folder, so the repositories in it keep their places there. `named`: what of it is dealt with, relative.
   */
  const takeOwnOf = async (root: string, from: string, elsewhere: boolean, rel: string, beside = false): Promise<{ some: boolean; loose?: Packed; named: string[]; unread?: OwnOf['unread'] }> => {
    const own = await ownOf({
      client, host: sourceHost, session, root, cwd: from, home: path.posix.dirname(transfersDir(sourceHost)), taskDir: sourceTaskDir, maxBytes: MAX_PIECE_BYTES, outDir: () => outDir(n++),
      covered: elsewhere ? (p) => coveredItself.has(p) || packed.some((x) => x.piece.kind === 'checkout' && x.piece.source === p)
        || [...covered, ...packed.filter((x) => x.piece.kind !== 'checkout' && !x.piece.own).map((x) => x.piece.source), ...plan.cleanRepos.map((r) => r.source)].some((c) => inside(p, c)) : undefined,
      packWith: wholly, outsideIsAskedApart: whole,
      packCheckout: (meta, opts) => packAgainstTarget(against(rootsOf(meta)), { ...opts, outDir: outDir(n++), ...wholly }),
    });
    // Of a home nobody expects a copy; a folder of its own is the work, and would arrive empty.
    if (own.unread === 'again' && beside) {
      throw new TaskWorkError(`Which files the session wrote in ${root} could not be read in time, and only those move from a folder others may work in: nothing moved, so none of them is lost. Try the move again`, 503, 'changes_unread');
    }
    const loose: Packed | undefined = own.loose && { piece: { kind: 'files', source: root, rel: nameFor(rel), own: own.loose.own }, pack: own.loose.pack };
    if (loose) packed.push(loose);
    // The outer of two goes first and holds the other: set up after it, it would find its folder taken.
    const placed: Array<{ at: string; p: Packed }> = beside && loose ? [{ at: '', p: loose }] : [];
    for (const c of placed.length ? [...own.checkouts].sort((a, b) => a.at.length - b.at.length) : own.checkouts) {
      const around = placed.filter((x) => c.at && inside(c.at, x.at)).at(-1);
      const at = around ? { parent: around.p, at: path.posix.relative(around.at, c.at) } : {};
      const p: Packed = { piece: { kind: 'checkout', source: c.root, rel: around ? `${around.p.piece.rel}/${at.at}` : nameFor(path.posix.basename(c.root)) }, pack: c.pack, ...at };
      packed.push(p);
      if (around) placed.push({ at: c.at, p });
      // A checkout the session only reached into keeps its files: the copy is the task's.
      if (!elsewhere && c.clear) noteClearable(c.root, c.pack);
    }
    if (own.looseStays) {
      plan.stays.push(...packFiles(root, staysOnly(root, own.looseStays)).stays);
      notes.push([`${root}: of the files this task wrote there, none could ride.`, ...describeStays({ stays: own.looseStays })].join('\n'));
    }
    notes.push(...own.notes);
    for (const s of own.stayed) stayed(s, 'folder', s, 'not carried');
    return { some: !!loose || own.checkouts.length > 0, named: [...own.named, ...own.checkouts.map((c) => c.at)], ...(own.unread ? { unread: own.unread } : {}), ...(loose ? { loose } : {}) };
  };

  if (!cwdPiece && cwd && !inTaskDir) {
    const at = await lookAtFolder(client, sourceHost, cwd, outDir(n++), wholly);
    // Which of the folder's own records come (its memory) or stay with it (its scheduled tasks) goes by this (engine-records.ts).
    plan.held = at.kind === 'held' ? at.held : at.kind === 'plain' ? 'plain' : null;
    if (at.kind === 'git') for (const p of [at.root, at.meta.relCwd ? cwd.slice(0, -at.meta.relCwd.length) : cwd]) coveredItself.add(trimDir(p));
    else for (const p of [at.root, cwd]) covered.add(p);
    if (at.kind === 'git') cwdPiece = await takeShared(at.meta);
    else if (at.kind === 'held' && at.held === 'data') {
      notes.push(`${at.root}: Walnut's data folder; nothing of it was copied and nothing in it changed. The session reads and writes what is in it through Walnut's tools (memory_read, note_read, task_get, ...).`);
    } else {
      // A home is everyone's by its nature; any other folder may be: another task's files lie beside this one's,
      // and nothing but the record tells them apart.
      const base = path.posix.basename(at.root) || 'root';
      const own = await takeOwnOf(at.root, cwd, false, at.kind === 'held' ? `${base}-files` : base, at.kind === 'plain');
      // The files keep their places under it, so the session goes on beside them; of a home, in the task directory.
      if (at.kind === 'plain' && own.loose) { cwdPiece = own.loose; plan.relCwd = ''; }
      const [what, why] = at.kind === 'held'
        ? ['a home, system or temp folder, or one that holds Walnut\'s data', 'a home, system or temp folder is never copied']
        : ['a folder outside the task directory, where others may work too', 'others may work there too, so only the files this task is known to have written move'];
      const left = at.kind === 'plain' ? await othersIn(at.root, own.named) : '';
      stayed(`${at.root}: not copied (${what})${own.some ? ', only what this task\'s record says it wrote there' : own.unread ? '' : '; its record names no file it wrote there that could ride'}. Every other file there stayed${left && `, among them ${left}`}. ${FETCH_OWN} The session continues in ${cwdPiece ? 'the folder with its files' : 'the task directory'}.`, 'folder', at.root, why);
    }
  }

  /** Names of what else a folder holds, for the session to know a script's output by. */
  async function othersIn(root: string, mine: string[]): Promise<string> {
    let seen: ScanReply;
    // Only names: without them the move is as whole as with them.
    try { seen = await client.scanWorkDir(sourceHost, root); } catch (err) { if (interruptedByShutdown(err)) throw err; return ''; }
    const known = new Set(mine);
    const names = [...seen.loose.sample, ...seen.repos.map((r) => `${r.rel}/`)].filter((p) => !known.has(p.replace(/\/$/, '')));
    return `${names.slice(0, 5).join(', ')}${names.length > 5 ? ', ...' : ''}`;
  }

  /** The checkout the session ran in, others may share it. */
  async function takeShared(meta: PackMeta): Promise<Packed | undefined> {
    plan.relCwd = meta.relCwd ?? '';
    const root = meta.root;
    const url = cloneUrlOf(meta);
    const same = packed.find((p) => p.pack.meta.kind === 'git' && !p.parent && (sameRepoUrl(cloneUrlOf(p.pack.meta), url)
      || p.pack.meta.remotes?.some((r) => trimDir(r.url) === root)));
    const mine = await ownFiles(session, root, sourceHost, plan.relCwd ? cwd.slice(0, -plan.relCwd.length) : cwd);
    const own = [...(mine?.paths ?? [])];
    const lim = meta.limited;
    const others = lim ? lim.leftOutTracked + lim.leftOutUntracked : 0;
    const sample = lim?.leftOut.length ? ` (${lim.leftOut.slice(0, 3).join(', ')}${others > 3 ? ', ...' : ''})` : '';
    // What changed there and the session's record does not name (a script's output, or another writer's) is
    // named and never carried: nothing can tell whose it is. The new session knows what its commands made.
    // A branch of its own there, ahead of the checkout's default one: its commits are the task's.
    const branch = meta.branchAhead;
    if (!mine && others > 0) {
      throw new TaskWorkError(`Which files the session changed in ${root} could not be read in time, and ${count(others, 'file')} changed there${sample}: nothing moved, so none of it is lost. Try the move again`, 503, 'changes_unread');
    }
    const nameOthers = () => { if (others) plan.stays.push({ code: 'others', words: `${root}${sample}`, names: lim!.leftOut.slice(0, 8), count: others, why: OTHERS_WHY }); };
    if (same && !own.length && !branch) {
      // The task directory's clone of it: the session continues there.
      nameOthers();
      if (others) notes.push(`${root}: a shared checkout, not copied; the ${count(others, 'file')} changed there${sample} stayed: the session's record does not name ${others === 1 ? 'it' : 'them'}. ${FETCH_OWN}`);
      return same;
    }
    if (own.length || branch) {
      // The files this session changed there and its own branch's commits, on a commit the
      // target holds: a bundle of just what the target's copy lacks.
      const pack = await packAgainstTarget(against(rootsOf(meta)), { cwd, outDir: outDir(n++), paths: own, ...(mine ? { ownBefore: mine.before } : {}), ...wholly });
      const p: Packed = { piece: { kind: 'checkout', source: root, rel: nameFor(path.posix.basename(root)) }, pack };
      noteClearable(root, pack);
      if (branch) notes.push(`${root}: the session's branch ${meta.branch} rode with its ${count(branch.ahead, 'commit')} past ${branch.of}.`);
      packed.push(p);
      return p;
    }
    // A shared checkout's commits and branch are shared state, never this task's: with no file of its own
    // there, nothing rides, and the session goes on in a checkout of the same repository on the new host.
    const left = others ? `; the ${count(others, 'file')} changed there${sample} stayed: the session's record does not name ${others === 1 ? 'it' : 'them'}, so another may have written ${others === 1 ? 'it' : 'them'}; if a command of this task did, copy ${others === 1 ? 'it' : 'what it made'} from there` : '';
    const said = `${root}: a shared checkout; ${mine?.noRecord ? 'no record says which files the session changed there' : mine ? 'the session\'s record names no file it changed there' : 'which files the session changed there could not be read, and none changed there'}${left}. Nothing of it was copied (its commits are shared, never the task's).`;
    nameOthers();
    if (apart) { notes.push(said); return undefined; }
    // Without an address only its folder's name would say so, and any other repository may have that.
    const known = url ? setUpFrom({ root, url }, profile)[0] : undefined;
    const there = known ? await checkoutThere(known, url) : null;
    if (there) {
      plan.cwdInPlace = there.folder;
      notes.push(`${said} The session continues in ${there.folder}, ${hostLabel(targetHost)}'s own checkout of it${there.at ? ` (${there.at})` : ''}: others may work there too.`);
      return undefined;
    }
    // None there: a copy of its own, at the newest commit a remote has.
    const pub = whole && targetMoves && url ? await probe(cwd, { published: true, ...wholly }) : null;
    if (pub?.meta.headOnRemote) {
      const p: Packed = { piece: { kind: 'checkout', source: root, rel: nameFor(path.posix.basename(root)) }, pack: { ...pub, meta: { ...pub.meta, limited: undefined } }, clean: true };
      packed.push(p);
      notes.push(`${said} The session continues in a new clone of it${pub.meta.unpublished ? `, at the newest commit its remote has (${count(pub.meta.unpublished, 'commit')} of the shared checkout ${pub.meta.unpublished === 1 ? 'is' : 'are'} on no remote and stayed)` : ''}.`);
      return p;
    }
    notes.push(`${said} The session continues in the task directory${known ? `; ${known} is ${hostLabel(targetHost)}'s own checkout of it` : ''}.`);
    return undefined;
  }

  /** The target's checkout at `dir`, when it is still one of this repository there (only looked at, nothing written). */
  async function checkoutThere(dir: string, url: string | undefined): Promise<{ folder: string; at?: string } | null> {
    try {
      if (!(await client.hostPacksWhole(targetHost))) return null;
      const { meta } = await client.packWorkspace(targetHost, { cwd: dir, outDir: `${transfersDir(targetHost)}/${moveId}/look`, paths: [], noBundle: true, whole: true, look: true });
      // Another repository's checkout by now: its remotes are other hosts' addresses and none is this one's.
      const remotes = (meta.remotes ?? []).map((r) => r.url).filter((u) => !/^(\/|~\/|file:\/\/)/.test(u));
      if (meta.kind !== 'git' || (url && remotes.length && !remotes.some((r) => sameRepoUrl(r, url)) && !sameRepoUrl(cloneUrlOf(meta), url))) return null;
      const deeper = plan.relCwd ? path.posix.join(dir, plan.relCwd) : dir;
      const { DaemonFileReader } = await import('../daemon-file-reader.js');
      const folder = deeper === dir ? dir : await new DaemonFileReader(targetHost).listDirStrict(deeper).then(() => deeper, () => dir);
      return { folder, ...(meta.head ? { at: `${meta.branch ?? 'detached'} at ${meta.head.slice(0, 12)}` } : {}) };
    } catch (err) {
      if (interruptedByShutdown(err)) throw err;
      log.session.info('task move: the target\'s own checkout could not be looked at', { host: targetHost, dir, error: err instanceof Error ? err.message : String(err) });
      return null;
    }
  }

  // The task directory's own files, without its repositories (they rode above; one that is a repository itself rode whole).
  if (sourceTaskDir && scan?.exists !== false && scan && !scan.repos.some((r) => !r.rel) && (whole || scan.loose.count > 0)) {
    if (!whole && scan.loose.bytes > MAX_PIECE_BYTES) {
      notes.push(`${sourceTaskDir}: its loose files (${Math.round(scan.loose.bytes / 1024 ** 2)} MB) are over ${MAX_PIECE_BYTES / 1024 ** 2} MB and stayed on the old host.`);
    } else {
      const pack = await client.packWorkspace(sourceHost, {
        cwd: sourceTaskDir, outDir: outDir(n++), asDir: true, exclude: [...scan.repos.map((r) => r.rel).filter(Boolean), ...leave], maxTarBytes: MAX_PIECE_BYTES, ...wholly,
      });
      const p: Packed = { piece: { kind: 'files', source: sourceTaskDir, rel: '' }, pack };
      if (pack.meta.tooLarge) stayed(`${sourceTaskDir}: its loose files are over ${MAX_PIECE_BYTES / 1024 ** 2} MB and stayed on the old host.`, 'large', sourceTaskDir, 'past the size limit');
      else if (pack.meta.folder?.count !== 0) packed.push(p);
      else if (pack.meta.stays?.length) { notes.push(`${sourceTaskDir}: nothing of its own files moved.`, ...describeStays(pack.meta)); plan.stays.push(...packFiles(sourceTaskDir, pack.meta).stays); }
      // Deeper than the scan looks.
      await takeInner(p, async (root, at) => { if (kept(at)) return; notInside(at); await takeRepo(root, at, true); });
      if (!cwdPiece && cwd && inTaskDir) {
        cwdPiece = packed.filter((x) => x !== p && inside(cwd, x.piece.source)).at(-1) ?? (packed.includes(p) ? p : undefined);
        if (cwdPiece) plan.relCwd = path.posix.relative(cwdPiece.piece.source, cwd);
      }
    }
  }
  // What the session wrote in none of these: another checkout, a script in a temp folder.
  // One with no session yet (move-unstarted.ts) wrote nothing.
  if (plan.held === 'data' || o.elsewhereStays) stayed(`Files this session wrote outside its task directory and Walnut's data folder stayed on ${hostLabel(sourceHost)}. Read them on that host.`, 'folder', 'files it wrote elsewhere', 'they may be the user\'s own data');
  else if (whole && session.claudeSessionId) await takeOwnOf('/', '/', true, 'files-elsewhere');
  plan.cwdPiece = cwdPiece;
  return plan;
}

/** The plan's files as records: what goes and what stays. */
export function planFiles(plan: Pick<WorkPlan, 'packed' | 'cleanRepos' | 'stays'>): MoveFiles {
  const all = plan.packed.map((p) => packFiles(p.piece.source, p.pack.meta));
  return {
    goes: all.flatMap((f) => f.goes),
    stays: [...all.flatMap((f) => f.stays), ...plan.stays,
      ...plan.cleanRepos.flatMap((r) => (r.stays ? packFiles(r.source, staysOnly(r.source, r.stays)).stays : [])),
      ...plan.cleanRepos.map((r): FileStays => ({ code: 'folder', words: r.source, names: [r.source], why: r.why ?? 'nothing in it a remote lacks', ...(r.url ? { again: true as const } : {}) }))],
  };
}
