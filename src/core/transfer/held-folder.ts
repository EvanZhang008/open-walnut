/**
 * A folder a move never copies whole, because it holds far more than one task's work: a home folder,
 * a system or temp folder, Walnut's own data (nothing of it rides, see isWalnutDataFolder), and any
 * folder the packs are written under (`~/.open-walnut-transfers` lies in every home, so a pack of the
 * home would pack itself). A task whose session ran in one still moves: it continues in its task
 * directory on the target, with the files its session's record says it wrote there.
 *
 *   lookAtFolder   what the session's folder is, asked before anything is packed. The folder is judged
 *                  here first: asking a home folder's daemon for a pack was refused, so no task that
 *                  ran in one could move.
 *   ownOf          what of it, or of any other folder outside the task directory, is this task's, by the session's record of what it changed:
 *                    loose files            → one piece of just those files
 *                    a checkout inside it   → that repository with only those files' changes, its own
 *                                             branch, and its commits no remote has, as a shared
 *                                             checkout the session ran in
 *                    under a home's dot     → stays, named (`~/.ssh`, `~/.claude`: this machine's own, kept
 *                    folder                   in git or not), but for a plugin's or a worktree of Walnut's.
 *                                             A dot file anywhere else (`.gitignore`, `.github/`) is work
 *                    outside it             → stays, named, unless it is asked for apart
 *                  Everything else stays and is never read.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { SessionRecord } from '../types.js';
import { ownGroups } from './own-files.js';
import { TransferCommandError } from './transfer-errors.js';
import { interruptedByShutdown } from '../server-stopping.js';
import { WALNUT_HOME } from '../../constants.js';
import { clause } from '../../utils/format.js';
import { LOCAL_HOST } from './planner.js';
import type { PackMeta, PackOptions, PackReply } from './daemon-transfer-client.js';
import type { Stay } from '../../providers/transfer-stays-core.js';

type Client = typeof import('./daemon-transfer-client.js');

const bare = (dir: string) => dir.replace(/\/+$/, '').replace(/^\/private(?=\/(?:tmp|var|etc)(?:\/|$))/, '') || '/';

/**
 * A home folder, the folder above the homes, the root or the machine's temp folder: everyone's, whatever it
 * is kept in. macOS names /tmp, /var and /etc by their real path, under /private; its per-user temp folder
 * is /var/folders/<a>/<b>/T.
 */
function homeOrTemp(dir: string): boolean {
  const d = bare(dir);
  return /^\/(?:|home|Users|root|tmp|var|local|local\/home|var\/tmp|var\/folders(?:\/[^/]+){0,3})$/.test(d)
    || /^\/(?:home|Users|local\/home)\/[^/]+$/.test(d);
}

/** As a plain folder, a system folder too (/etc, /opt, /var/log). A repository checked out at one (/workspace, /srv) is a checkout. */
const systemFolder = (dir: string): boolean => homeOrTemp(dir) || /^\/(?:var\/)?[^/]+$/.test(bare(dir));

const under = (child: string, parent: string): string | null => {
  const rel = path.posix.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.posix.isAbsolute(rel)) ? rel : null;
};

/**
 * Walnut's data folder itself. Nothing of it rides and nothing of it is cleared, whoever wrote it: the
 * data stays with the machine that holds it, and a session reads and writes it through Walnut's tools. A
 * repository under it (a plugin's) is a checkout like any other.
 */
export function isWalnutDataFolder(dir: string, host: string): boolean {
  const d = dir.replace(/\/+$/, '');
  return /\/\.open-walnut$/.test(d) || (host === LOCAL_HOST && !!d && DATA_FOLDER_PATHS.includes(d));
}

const inWalnutData = (dir: string, host: string): boolean =>
  /\/\.open-walnut(\/|$)/.test(dir) || (host === LOCAL_HOST && DATA_FOLDER_PATHS.some((d) => under(dir, d) !== null));

/** This machine's data folder as it is named, and as its real path when it is a link (a session's folder may be recorded by either). Read once: it is asked per file. */
const DATA_FOLDER_PATHS: readonly string[] = ((named) => (fs.existsSync(named) ? [named, fs.realpathSync(named)] : [named]))(WALNUT_HOME.replace(/\/+$/, ''));

/** Why a folder is never copied whole: everyone on the machine works in it, or it is Walnut's own data (of which nothing rides at all). */
export type Held = 'shared' | 'data';

/**
 * What a session's folder was to the move of its work: held, or `plain`, any other folder outside the task directory.
 * Of a plain one others' files and scheduled tasks stay, but its memory comes (a copy: theirs stays as it was), as a
 * repository's does. A home's memory is about everything done on that machine, so it stays.
 */
export type LeftFolder = Held | 'plain';

/** The answer by the path alone, for a folder nothing looked at. */
export function heldByPath(dir: string, host: string): Held | null {
  return isWalnutDataFolder(dir, host) ? 'data' : homeOrTemp(dir) ? 'shared' : null;
}

/** `root` is the folder's real path: a home is often a link (/home to /local/home), and a session's files are named by either. */
export type FolderLook =
  | { kind: 'held'; root: string; held: Held }
  /** Any other plain folder: others may work in it too, so of it a move takes only what `ownOf` answers. */
  | { kind: 'plain'; root: string }
  | { kind: 'git'; root: string; meta: PackMeta };

/** The real path of `dir` on `host`; as it is when the host cannot say (an answer, never a lost link). */
export async function realOn(client: Client, host: string, dir: string): Promise<string> {
  try { return await client.realpathOn(host, dir); } catch (err) {
    if (err instanceof TransferCommandError) return dir;
    throw err;
  }
}

/** What the folder at `cwd` on `host` is, never its commits. `outDir` is where the look's own meta.json goes. */
export async function lookAtFolder(client: Client, host: string, cwd: string, outDir: string, look: Pick<PackOptions, 'whole' | 'look'> = {}): Promise<FolderLook> {
  const real = await realOn(client, host, cwd);
  const plain = (root: string): FolderLook => {
    const held: Held | null = inWalnutData(root, host) ? 'data' : systemFolder(root) ? 'shared' : null;
    return held ? { kind: 'held', root, held } : { kind: 'plain', root };
  };
  // Judged by its name first: a home folder's daemon of an older version refuses even this look.
  const named = heldByPath(real, host) ?? heldByPath(cwd, host);
  if (named) return { kind: 'held', root: real, held: named };
  // noBundle, and noFullBundle for an older daemon that ignores it.
  const { meta } = await client.packWorkspace(host, { cwd, outDir, paths: [], noBundle: true, noFullBundle: true, ...look });
  const above = heldByPath(meta.root, host);
  // A folder inside a home that is kept in git is a folder of its own, not a checkout of the home.
  if (above === 'shared' && meta.relCwd) return plain(path.posix.join(meta.root, meta.relCwd));
  if (above || meta.holdsTransfers) return { kind: 'held', root: meta.root, held: above ?? 'shared' };
  return meta.kind === 'git' ? { kind: 'git', root: meta.root, meta } : plain(meta.root);
}

export interface OwnOf {
  /** What it wrote is unknown: `again`, its record could not be read now; `never`, there is none. */
  unread?: 'again' | 'never';
  /** The loose files' pack. */
  loose?: { pack: PackReply; own: { count: number; sample: string[] } };
  /** No loose file rides: why each stayed (a key, too large). */
  looseStays?: Stay[];
  /** The loose files the record names, relative to the folder, whether or not they ride. */
  named: string[];
  /** `clear`: the old copy may be cleared after the move; never one a machine runs from (a plugin's). `at`: where in the folder it is. */
  checkouts: Array<{ root: string; at: string; pack: PackReply; clear: boolean }>;
  /** Plain words: what of the task's own stayed, and why. */
  stayed: string[];
  /** Plain words on what rode. */
  notes: string[];
}

export interface OwnOfOptions {
  client: Client; host: string; session: SessionRecord;
  /** The held folder (lookAtFolder), and the session's name for it (a home is often a link). */
  root: string; cwd: string;
  /** The home on `host`, as its daemon names it (`~`). */
  home: string;
  /** The task directory: what lies in it rides as the task's work already. */
  taskDir?: string | null;
  maxBytes: number;
  outDir(): string;
  /** What another piece already carries, or was already asked about. */
  covered?: (dir: string) => boolean;
  /** Options every pack here gets ('task-move-whole-v1'). */
  packWith?: Pick<PackOptions, 'whole' | 'look' | 'maxUntrackedBytes'>;
  /** What it wrote outside `root` is asked for on its own (root `/`), so it is not named as left. */
  outsideIsAskedApart?: boolean;
  /** Pack a checkout's own files on a commit the target holds (target-base.ts). */
  packCheckout(meta: PackMeta, opts: Omit<PackOptions, 'outDir'>): Promise<PackReply>;
}

/** The most paths one pack takes (transfer-pack-core.ts relList). */
const MAX_FILES = 5000;

const some = (names: readonly string[]) => `${names.slice(0, 5).join(', ')}${names.length > 5 ? `, and ${names.length - 5} more` : ''}`;
const files = (n: number) => `${n} file${n === 1 ? '' : 's'}`;

export async function ownOf(o: OwnOfOptions): Promise<OwnOf> {
  const out: OwnOf = { named: [], checkouts: [], stayed: [], notes: [] };
  const known = await ownGroups(o.session, o.host);
  if (!known || known.noRecord) {
    const where = o.root === '/' ? 'in other folders of the old host' : `in ${o.root}`;
    out.unread = known ? 'never' : 'again';
    out.stayed.push(known ? `No record says which files this task wrote ${where}: any it wrote there stayed on the old host. Copy from there what it needs.`
      : `Which files this task wrote ${where} could not be read: any it wrote there stayed on the old host.`);
    return out;
  }
  const { groups } = known;
  const taskDirs = o.taskDir ? [o.taskDir, await realOn(o.client, o.host, o.taskDir)] : [];
  const inTaskDir = (p: string) => taskDirs.some((d) => under(p, d) !== null);
  const within = (p: string) => under(p, o.root) ?? under(p, o.cwd);
  const home = bare(await realOn(o.client, o.host, o.home));
  /** Under a dot folder or file of a home (or of the root): that machine's own settings. */
  const machines = (p: string): boolean => {
    // A session that worked in one (a skill in `~/.claude/skills/x`) wrote its work there.
    if (o.root !== '/' && settingsOf(o.root) && within(p) !== null) return false;
    return settingsOf(p);
  };
  const settingsOf = (p: string): boolean => {
    const parts = p.split('/');
    // An older server on the source packs a key like any file, so nothing with a dot in its way is asked of
    // it; nor is it where the home is unknown.
    if (!o.packWith?.whole || home.startsWith('~')) return (within(p) ?? '').split('/').some((x) => x.startsWith('.'));
    const first = parts.findIndex((x) => x.startsWith('.'));
    const above = parts.slice(0, first).join('/') || '/';
    return first >= 0 && (above === home || homeOrTemp(above));
  };
  const loose: string[] = [];
  const settings: string[] = [];
  const outside: string[] = [];
  const failed = (what: string, err: unknown) => {
    // Only the host's own answer about this one is a reason to leave it: a lost link ends the move.
    if (!(err instanceof TransferCommandError)) throw err;
    out.stayed.push(`${what} stayed on the old host: ${err.code === 'not_found' ? 'the folder is gone' : clause(err.message)}.`);
  };
  for (const g of groups) {
    // By its real path: a session often names its files through the link (`~`) and its folder without it.
    const real = await realOn(o.client, o.host, g.root);
    const root = within(g.root) === null ? real : g.root;
    if (inTaskDir(root) || o.covered?.(g.root) || o.covered?.(real)) continue;
    const rel = within(root);
    if (rel === null) { outside.push(...g.paths.map((p) => path.posix.join(g.root, p))); continue; }
    // A link with a plain name may lead to a dot folder.
    const dotted = machines(path.posix.join(o.root, rel)) || machines(real);
    const asLoose = () => { for (const p of g.paths) if (!inTaskDir(path.posix.join(root, p))) (dotted ? settings : loose).push(path.posix.join(rel, p)); };
    // A repository under a dot folder is that machine's live settings (`~/.claude`, `~/.config/x`), unless
    // Walnut keeps it there: a plugin's, or a task's worktree.
    if (rel === '' || isWalnutDataFolder(root, o.host) || (dotted && !/(^|\/)\.open-walnut(-worktrees)?\/./.test(rel))) { asLoose(); continue; }
    try {
      const look = (paths: string[]) => o.client.packWorkspace(o.host, { cwd: g.root, outDir: o.outDir(), paths, noBundle: true, noFullBundle: true, ...o.packWith });
      const { meta } = await look([]);
      if (meta.kind !== 'git') { asLoose(); continue; }
      const paths = [...g.paths, ...g.renamedFrom];
      // Its uncommitted files, its commits no remote has, or a branch of its own past the default one, as for a checkout the session ran in.
      const mine = meta.branchAhead ? null : (await look(paths)).meta;
      if (mine && !mine.dirty && !mine.unpushed?.own) {
        // An older server on the source does not count them, only that HEAD is nowhere else.
        const n = mine.unpushed?.all ?? (mine.headOnRemote ? 0 : null);
        const others = n === 0 ? '' : ` ${n === null ? 'It has commits' : `${n} commit${n === 1 ? '' : 's'} there`} no remote has${n === null ? '' : `, none of them to a file of this task`}.`;
        out.stayed.push(`${meta.root}: nothing this task changed there is uncommitted, and it is on its default branch (${meta.branch ?? 'detached'}); the checkout stayed on the old host.${others}`);
        continue;
      }
      const theirs = mine?.unpushed?.own ? mine.unpushed.all - mine.unpushed.own : 0;
      if (theirs) out.notes.push(`${meta.root}: ${theirs} of its commits no remote has ${theirs === 1 ? 'is' : 'are'} to files this task's record does not name; ${theirs === 1 ? 'it' : 'they'} came too, as one history.`);
      out.checkouts.push({ root: meta.root, at: rel, clear: !dotted, pack: await o.packCheckout(meta, { cwd: g.root, paths, ownBefore: await g.before() }) });
    } catch (err) { if (interruptedByShutdown(err)) throw err; failed(`${files(g.paths.length)} this task changed in ${g.root}`, err); }
  }
  const stays = (rel: string) => { const p = path.posix.join(o.root, rel); return machines(p) || inWalnutData(p, o.host); };
  const mine = [...new Set(loose)];
  out.named = mine;
  settings.push(...mine.filter(stays));
  const take = mine.filter((p) => !stays(p));
  if (take.length) {
    const what = `${files(take.length)} this task wrote in ${o.root} (${some(take)})`;
    if (!(await o.client.hostCanPackOwn(o.host))) out.stayed.push(`${what} stayed on the old host: its Walnut server is too old to pack only those (it updates by itself).`);
    else {
      try {
        const pack = await o.client.packWorkspace(o.host, { cwd: o.root, outDir: o.outDir(), asDir: true, paths: take.slice(0, MAX_FILES), maxTarBytes: o.maxBytes, ...o.packWith });
        const own = pack.meta.own ?? [];
        // A key and one past the cap are named by the pack itself; an older server names neither.
        const not = pack.meta.gone ? [...pack.meta.gone, ...take.slice(MAX_FILES)] : take.filter((p) => !own.includes(p) && !pack.meta.stays?.some((s) => s.sample.includes(p)));
        if (pack.meta.tooLarge) out.stayed.push(`${what} stayed on the old host: together they are over ${o.maxBytes / 1024 ** 2} MB.`);
        else {
          if (own.length) out.loose = { pack, own: { count: own.length, sample: own.slice(0, 5) } };
          else if (pack.meta.stays?.length) out.looseStays = pack.meta.stays;
          if (not.length) out.stayed.push(`${files(not.length)} this task changed in ${o.root} did not ride (${some(not)}): gone since, a link or a folder${take.length > MAX_FILES ? `, or past the ${MAX_FILES} files a move takes` : ''}.`);
        }
      } catch (err) { if (interruptedByShutdown(err)) throw err; failed(what, err); }
    }
  }
  if (settings.length) out.stayed.push(`${files(settings.length)} this task changed under dot folders of ${o.root} (${some(settings)}) stayed on the old host: such folders hold that machine's own settings and Walnut's data.`);
  if (outside.length && !o.outsideIsAskedApart) out.stayed.push(`${files(outside.length)} this task changed outside ${o.root} (${some(outside)}) stayed on the old host.`);
  return out;
}
