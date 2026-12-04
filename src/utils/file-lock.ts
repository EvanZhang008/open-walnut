/**
 * Cross-process file locking using mkdir (POSIX-atomic).
 *
 * Two variants:
 * - `withFileLockSync` — for synchronous hook processes (on-stop, on-compact)
 * - `withFileLock`     — for async server modules (task-manager, session-tracker)
 *
 * For Walnut's own stores. A file a person edits (a repo file, a note) is locked with
 * `withUserFileLock` (user-file-lock.ts), which keeps the lock under WALNUT_HOME/locks.
 *
 * The lock is a directory at `${filePath}.lock`. Making it starts a claim; who holds it is
 * decided by one atomic step: renaming a prepared directory to `owner` inside it (a rename
 * onto a directory that already has content fails), so exactly one claim wins. The winner's
 * token (`<pid>-<random>`) is the name of the one entry inside `owner`.
 *
 * A lock whose holder process died is taken over IN PLACE: a waiter claims
 * `owner-<dead token>` the same way, so the holder is found by following that chain from
 * `owner`. Nobody but the holder ever removes the directory. A waiter acting on what it read a
 * moment ago can therefore at worst add an entry no chain leads to; it can never delete a lock
 * that another live process just took. (2026-10-05: removing a lock that had "vanished", and
 * every waiter removing a lock left by a dead pid, let two processes hold it at once, and two
 * writers of auth.json lost device records.)
 *
 * Older builds: their locks (a `pid` file and no `owner`) are honoured while that pid lives,
 * and taken over when it is dead or, with no readable pid, once older than STALE_AGE_MS. A
 * holder also writes its pid to `pid`, so an older build sees it alive and waits. A `pid` file
 * written before this boot (PREBOOT_MARGIN_MS before it) holds nothing whatever lives under that
 * pid now: 2026-11-04 review 5, a power loss left a shell's lock (daemon-update-shell.ts), and the
 * process that got its pid after the boot held every `walnut daemon` off.
 *
 * Never deleted: anything at the lock path that is not a lock (a `Gemfile.lock` file, a symlink,
 * a folder holding any name this protocol does not make) makes the lock throw instead. An empty
 * folder is what a locker killed right after mkdir leaves, so it is taken over once stale.
 *
 * A process that exits while it takes or holds a lock gives it back on 'exit' (see
 * releaseHeldLocksSync): its finally never runs when fn calls process.exit.
 *
 * A lock its holder gave up without taking it off the path (the store's folder was renamed away
 * during the hold, or was reached through a link that went, so the release found nothing of its
 * own at the path: nothing at all, or the next holder's lock, which it leaves) stays where the
 * folder went, under a live pid, so it never reads as stale. The holder
 * remembers such a token (see `stranded`) and takes that lock over when it meets it again.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { gated } from './write-gate.js';

const STALE_AGE_MS = 30_000;  // Age-based fallback: an unclaimed lock older than 30s is stale
const TIMEOUT_MS = 10_000;    // Give up (throw) after 10s
const POLL_MS = 15;           // Poll interval
const OWNER = 'owner';
const PID = 'pid';
const FINDER = '.DS_Store';   // macOS Finder's metadata file, dropped into any folder it shows
const MAX_CHAIN = 64;         // Each link needs a holder that died holding it; real chains are 0-1 long
const TOKEN_SRC = '\\d+-[0-9a-f]{12}';
const TOKEN = new RegExp(`^${TOKEN_SRC}$`);
// Every name a lock dir holds: an older build's pid file, the owner and its takeover links, a
// claim being prepared, and Finder's metadata file.
const LOCK_ENTRY = new RegExp(`^(${PID}|${OWNER}|${OWNER}-${TOKEN_SRC}|\\.claim-${TOKEN_SRC}|\\.DS_Store)$`);
const NO_TOKEN = '\0none';    // `entry` reply: a file where the folder should be (never a lock)
const PREBOOT_MARGIN_MS = 10 * 60_000; // A clock set forward soon after the boot (daemon-update-shell.ts PREBOOT_MARGIN_SECONDS)

/** The lock was not had within the wait; `fn` never ran. */
export class FileLockTimeoutError extends Error {
  constructor(lock: string, waitMs: number) {
    super(`File lock timeout after ${waitMs}ms: ${lock}`);
    this.name = 'FileLockTimeoutError';
  }
}

function lockDir(filePath: string): string {
  return filePath + '.lock';
}

/** Check if a PID is alive via kill(pid, 0). EPERM: it exists, it is just not ours. */
/** When this boot began, on the wall clock. */
function bootTimeMs(): number {
  return Date.now() - os.uptime() * 1000;
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

// ── The protocol, written once ──
//
// A generator of filesystem steps; a sync driver and an async driver run the same steps, so the
// two variants cannot drift apart.

type Step =
  | { kind: 'mkdir'; path: string }                                 // → 'ok' | 'EEXIST'
  | { kind: 'claim'; lock: string; entry: string; token: string }   // → 'ok' | 'EEXIST' | 'ENOENT' | 'EAGAIN' | Error
  | { kind: 'entry'; path: string }                                 // → the token inside, null (none) or NO_TOKEN
  | { kind: 'list'; path: string }                                  // → names, null (gone) or 'ENOTDIR'
  | { kind: 'pid'; path: string }                                   // → pid, or 0 when unreadable
  | { kind: 'mtime'; path: string }                                 // → mtimeMs, or null when gone
  | { kind: 'type'; path: string }                                  // → 'dir' | 'file' | 'other' | null
  | { kind: 'present'; path: string }                               // → 'yes' | 'no' | 'unknown' (lstat: needs no fd)
  | { kind: 'rmdir'; path: string }                                 // → null (an empty folder only)
  | { kind: 'remove'; path: string };                               // → null (recursive)
type Reply = string | number | string[] | null | Error;
type Outcome = 'acquired' | 'wait' | 'retry';
/** `entry`: what a waiter claims to replace this holder. `at`: the entry the holder's token sits in. */
interface Holder { entry: string; at: string; token: string | null; pid: number; mtimeMs: number }

/** Who holds the lock now, and the entry a waiter claims to replace them. null: no lock. */
function* findHolder(lock: string): Generator<Step, Holder | 'foreign' | null, Reply> {
  let token = (yield { kind: 'entry', path: path.join(lock, OWNER) }) as string | null;
  if (token === NO_TOKEN) return 'foreign';
  if (token === null) {
    // Unclaimed: just made (its maker is about to claim it), from an older build, or abandoned.
    const names = (yield { kind: 'list', path: lock }) as string[] | 'ENOTDIR' | null;
    if (names === null) return null;
    if (names === 'ENOTDIR' || !names.every((name) => LOCK_ENTRY.test(name))) return 'foreign';
    const pid = names.includes(PID) ? (yield { kind: 'pid', path: path.join(lock, PID) }) as number : 0;
    // Its mtime too: one written before this boot is a dead holder's, whoever has the pid now.
    if (pid > 0) return { entry: OWNER, at: OWNER, token: null, pid, mtimeMs: ((yield { kind: 'mtime', path: path.join(lock, PID) }) as number | null) ?? 0 };
    const mtimeMs = (yield { kind: 'mtime', path: lock }) as number | null;
    return mtimeMs === null ? null : { entry: OWNER, at: OWNER, token: null, pid: 0, mtimeMs };
  }
  let at = OWNER;
  for (let i = 0; i < MAX_CHAIN; i++) {
    const link = `${OWNER}-${token}`;
    const next = (yield { kind: 'entry', path: path.join(lock, link) }) as string | null;
    if (next === NO_TOKEN) return 'foreign';
    if (next === null) break;
    at = link;
    token = next;
  }
  return { entry: `${OWNER}-${token}`, at, token, pid: parseInt(token, 10) || 0, mtimeMs: 0 };
}

function isStale(holder: Holder): boolean {
  if (holder.pid > 0) return !isPidAlive(holder.pid) || (holder.token === null && holder.mtimeMs > 0 && holder.mtimeMs < bootTimeMs() - PREBOOT_MARGIN_MS);
  return Date.now() - holder.mtimeMs > STALE_AGE_MS;
}

/**
 * One attempt to take the lock. It never removes anything but the empty dir it just made, and
 * flags `mine.made` while that dir is its own and not claimed yet (for the exit release).
 */
function* attempt(lock: string, token: string, mine: { made: boolean; entry?: string }): Generator<Step, Outcome, Reply> {
  if ((yield { kind: 'mkdir', path: lock }) === 'ok') {
    mine.made = true;
    const claimed = yield { kind: 'claim', lock, entry: OWNER, token };
    if (claimed instanceof Error || claimed === 'EAGAIN') {
      // Our claim on the dir we just made failed and the dir is still here (a path too long for
      // the claim, a dir made unwritable by a umask, an error we do not know): take it back off
      // the path, or every later caller waits on an unclaimed dir until it is 30s old.
      yield { kind: 'rmdir', path: lock };
      if (claimed instanceof Error) throw claimed;
      return 'retry';
    }
    // EEXIST: a waiter that found the previous lock stale claimed this one first. It is theirs.
    if (claimed !== 'ok') return claimed === 'EEXIST' ? 'wait' : 'retry';
    // That waiter may also have held our dir and released it since: our claim then landed in its grave.
    mine.entry = OWNER;
    return (yield* landed(lock, token)) ? 'acquired' : 'retry';
  }
  const holder = yield* findHolder(lock);
  // Vanished: its holder released it. Make it again; removing "it" could remove a newer lock.
  if (!holder) return 'retry';
  if (holder === 'foreign') throw new Error(`File lock path is taken by something else: ${lock}`);
  // Ours already: a claim that reported failure but landed (a lost reply on a network share).
  if (holder.token === token) { mine.entry = holder.at; return 'acquired'; }
  // A lock this process gave up and could not take off the path (see `stranded`) is nobody's:
  // taken over like a dead holder's.
  const givenUp = holder.token !== null && stranded.has(holder.token);
  if (!isStale(holder) && !givenUp) return 'wait';
  const claimed = yield { kind: 'claim', lock, entry: holder.entry, token };
  if (claimed instanceof Error) throw claimed;
  if (claimed !== 'ok') return claimed === 'EEXIST' ? 'wait' : 'retry';
  mine.entry = holder.entry;
  if (holder.entry === OWNER) return (yield* landed(lock, token)) ? 'acquired' : 'retry';
  // `owner-<dead token>` only joins the chain of the lock that token held. If that lock was
  // released and made again since we read it, our entry sits on no chain: check before holding.
  return (yield* holds(lock, token)) ? 'acquired' : 'wait';
}

/**
 * Whether the lock on the path now names `token` as its holder. A claim that succeeded proves
 * nothing until the path says so: its rename looked the lock up by path, and its holder may have
 * moved the lock to its grave just after, then emptied `owner/`, which a rename may replace. The
 * claim then lands in the grave (2026-12-02, a loaded machine: the claimer held nothing, and its
 * "release" later moved the next holder's lock off the path; two holders at once).
 */
function* holds(lock: string, token: string): Generator<Step, boolean, Reply> {
  const now = yield* findHolder(lock);
  return now !== null && now !== 'foreign' && now.token === token;
}

/**
 * Whether a claim on `owner` that succeeded landed on the path: `owner/<token>` is there (see holds
 * for how it can land in a grave instead). Read with lstat, which needs no file descriptor: the
 * claim needed none either, so running out of descriptors (EMFILE) cannot make a claim that landed
 * read as one that did not, and leave it on the path under a live pid for every later locker to
 * wait on (2026-12-03 review). A look that fails for another reason trusts the claim, as before.
 */
function* landed(lock: string, token: string): Generator<Step, boolean, Reply> {
  return (yield { kind: 'present', path: path.join(lock, OWNER, token) }) !== 'no';
}

/**
 * Whether the lock on the path is `token`'s to give back. A release takes a lock off its path by that
 * path, and the lock there need not be the one this call took: the store's folder may have been
 * renamed away during the hold (the lock went with it) and made again, with the next holder's lock
 * now at the path. Moving that one would let a third locker in beside its holder (2026-12-04,
 * review). `entry` is where this call's claim landed (`owner`, or `owner-<token>` of the holder it
 * took over): its token is there only in the lock it took. One lstat, which needs no file
 * descriptor, so running out of them cannot make a held lock read as someone else's and leave it
 * on the path; a look that could not tell trusts the hold, as `landed` does. Every call that
 * acquired has its entry (attempt sets it on each path that returns 'acquired').
 */
function* ownsPath(lock: string, token: string, entry: string): Generator<Step, boolean, Reply> {
  return (yield { kind: 'present', path: path.join(lock, entry, token) }) !== 'no';
}

/** An lstat's failure: the entry is not there (ENOENT, ENOTDIR), or the look could not tell. */
function presence(err: unknown): 'no' | 'unknown' {
  const code = errCode(err);
  return code === 'ENOENT' || code === 'ENOTDIR' ? 'no' : 'unknown';
}

/** True only for a real folder holding nothing but what a lock of this protocol holds. */
function* isLockTree(dir: string): Generator<Step, boolean, Reply> {
  if ((yield { kind: 'type', path: dir }) !== 'dir') return false;
  const names = yield { kind: 'list', path: dir };
  if (!Array.isArray(names)) return false;
  for (const name of names) {
    if (!LOCK_ENTRY.test(name)) return false;
    const entry = path.join(dir, name);
    const type = yield { kind: 'type', path: entry };
    if (name === PID || name === FINDER) {
      if (type !== 'file') return false;
      continue;
    }
    // owner, owner-<token>, .claim-<token>: nothing inside but empty token-named folders.
    if (type !== 'dir') return false;
    const inner = yield { kind: 'list', path: entry };
    if (!Array.isArray(inner)) return false;
    for (const t of inner) {
      if (!TOKEN.test(t) || (yield { kind: 'type', path: path.join(entry, t) }) !== 'dir') return false;
      const deep = yield { kind: 'list', path: path.join(entry, t) };
      if (!Array.isArray(deep) || deep.length > 0) return false;
    }
  }
  return true;
}

/**
 * Remove released locks a process died while removing (`<lock>.<token>.lock` of a dead pid),
 * so they do not pile up beside the store. Only a folder that is provably one of ours goes.
 */
function* sweepGraves(lock: string): Generator<Step, void, Reply> {
  const parent = path.dirname(lock);
  const prefix = `${path.basename(lock)}.`;
  const names = yield { kind: 'list', path: parent };
  if (!Array.isArray(names)) return;
  for (const name of names) {
    if (!name.startsWith(prefix) || !name.endsWith('.lock')) continue;
    const token = name.slice(prefix.length, -'.lock'.length);
    if (!TOKEN.test(token) || isPidAlive(parseInt(token, 10))) continue;
    const grave = path.join(parent, name);
    if (yield* isLockTree(grave)) yield { kind: 'remove', path: grave };
  }
}

function newToken(): string {
  return `${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
}

function errCode(err: unknown): string {
  return (err as NodeJS.ErrnoException).code ?? 'EUNKNOWN';
}

/** Claim errors that waiting cannot cure: a path too long, no permission, a full disk. */
const CLAIM_NEVER = new Set(['ENAMETOOLONG', 'EACCES', 'EPERM', 'EROFS', 'ENOSPC', 'EDQUOT', 'EMLINK', 'ELOOP']);

/**
 * A rename onto `entry` fails when it exists (it always has content), so one claim wins.
 * ENOENT/ENOTDIR/EINVAL: the lock left its path meanwhile, look again (macOS answers EINVAL
 * for an entry made in a folder that is being removed, which is how an older build releases).
 * An error in CLAIM_NEVER fails now. Any other error is tried again ('EAGAIN'), within the
 * timeout and backing off: an error we do not know is no proof that the lock can never be had.
 */
function claimResult(err: unknown, lock: string): 'EEXIST' | 'ENOENT' | 'EAGAIN' | Error {
  const code = errCode(err);
  if (code === 'EEXIST' || code === 'ENOTEMPTY' || code === 'EBUSY') return 'EEXIST';
  if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'EINVAL') return 'ENOENT';
  if (!CLAIM_NEVER.has(code)) return 'EAGAIN';
  return Object.assign(new Error(`File lock cannot be claimed (${code}): ${lock}`), { code, cause: err });
}

/**
 * The token a holder folder names. Hidden names (a Finder .DS_Store) are not holders. A folder
 * naming none is read as no holder: a release empties `owner/` in its grave, and a waiter that
 * opened the folder just before the rename reads it empty.
 */
function entryOf(names: string[]): string | null {
  return names.filter((name) => TOKEN.test(name)).sort()[0] ?? null;
}

function typeOf(st: fs.Stats): 'dir' | 'file' | 'other' {
  return st.isSymbolicLink() ? 'other' : st.isDirectory() ? 'dir' : st.isFile() ? 'file' : 'other';
}

function prepFor(lock: string, token: string): string {
  return path.join(lock, `.claim-${token}`);
}

/** A released lock's new name: unique, and still ending in `.lock` so sync and backups skip it. */
function graveFor(lock: string, token: string): string {
  return `${lock}.${token}.lock`;
}

// ── Locks given back when the process exits ──
//
// fn calling process.exit (a hook, a server stopping mid-write) skips the finally. The lock then
// names a dead token, which waiters here take over at once, but two shapes still held others up:
// a dir made and not claimed yet (unclaimed, so judged by age: 30s), and for an older build a
// lock with no pid written (2026-10-08: a dead server's notifications.json lock cost the next
// boot its recovery write, twice). The 'exit' hook gives back what is provably this process's.

interface Taking { lock: string; token: string; made: boolean; entry?: string }
const taking = new Set<Taking>();
let exitHookInstalled = false;

function track(lock: string, token: string): Taking {
  const t: Taking = { lock, token, made: false };
  taking.add(t);
  if (!exitHookInstalled) {
    exitHookInstalled = true;
    process.on('exit', releaseHeldLocksSync);
  }
  return t;
}

/**
 * Give back every lock this process is taking or holds (sync, for process 'exit'): our claim
 * folder, the empty dir we made for a claim not made yet, and a lock whose holder is our token.
 * Not one another live process has stamped its pid into: some other build believes it holds it.
 * A lock given back here is not released again by the call that took it.
 */
export function releaseHeldLocksSync(): void {
  for (const t of [...taking]) {
    taking.delete(t);
    try {
      fs.rmSync(prepFor(t.lock, t.token), { recursive: true, force: true });
      const holder = runSync(findHolder(t.lock));
      if (holder !== null && holder !== 'foreign' && holder.token === t.token) {
        const pid = runStepSync({ kind: 'pid', path: path.join(t.lock, PID) }) as number;
        if (!(pid > 0 && pid !== process.pid && isPidAlive(pid))) releaseSync(t.lock, t.token, holder.at);
      } else if (t.made) {
        fs.rmdirSync(t.lock); // fails when not empty: a claim landed in it, theirs
      }
    } catch { /* exiting: what is left is judged by the next waiter */ }
  }
}

// ── Locks this process could not give back ──
//
// A release that finds no lock of its own at its path (none at all, or the next holder's: ownsPath)
// cannot tell "already gone" from "the path no longer leads to it" (the store's folder renamed away
// while the lock was held, a link to it removed). In the second case the lock is still in that
// folder under this live pid, and once the folder is reached again every locker waits on it for as
// long as this process lives (2026-12-03: a test that cut a witness by renaming its folder hung
// this way, one run in seven on a loaded machine). Only the
// holder knows the token was given up, so it keeps the token here and `attempt` takes such a lock
// over. Another process still waits until this one meets the lock again or exits; so does this one
// once the token is no longer among the last STRANDED_MAX it gave up, and another copy of this
// module in the process (a worker thread) always does: a token a copy does not know is waited for.
//
// A token stays in after its lock was taken over: a chain ends in it again only through a leftover
// (the new holder's release removed in place, part way), which is then taken over too.
//
// A token goes in only once its call is over AND nothing of that call still acts on the lock:
// after `fn` returned and the release's own removal settled (a waiter here that took the lock over
// while that removal ran would have its claim removed with it, and hold nothing), or when the call
// gives up before `fn` ever ran (a takeover claim that landed but could not be read back, then a
// timeout: the path names this token under a live pid).
const STRANDED_MAX = 256;
const stranded = new Set<string>();

function strand(token: string): void {
  stranded.add(token);
  if (stranded.size > STRANDED_MAX) stranded.delete(stranded.values().next().value as string);
}

// ── Synchronous (for hooks) ──

const sleeper = new Int32Array(new SharedArrayBuffer(4));

/** Sleep without spinning the CPU (nothing ever notifies `sleeper`, so this always times out). */
function sleepSync(ms: number): void {
  Atomics.wait(sleeper, 0, 0, ms);
}

function mkdirSyncTolerant(dir: string): void {
  try { fs.mkdirSync(dir); } catch (err) { if (errCode(err) !== 'EEXIST') throw err; }
}

function runStepSync(step: Step): Reply {
  switch (step.kind) {
    case 'mkdir':
      try { fs.mkdirSync(step.path); return 'ok'; } catch (err) {
        if (errCode(err) !== 'EEXIST') throw err;
        return 'EEXIST';
      }
    case 'claim': {
      const prep = prepFor(step.lock, step.token);
      try {
        mkdirSyncTolerant(prep);
        mkdirSyncTolerant(path.join(prep, step.token));
        fs.renameSync(prep, path.join(step.lock, step.entry));
        return 'ok';
      } catch (err) {
        try { fs.rmSync(prep, { recursive: true, force: true }); } catch { /* gone with its lock */ }
        return claimResult(err, step.lock);
      }
    }
    case 'entry':
      try { return entryOf(fs.readdirSync(step.path)); } catch (err) {
        return errCode(err) === 'ENOTDIR' ? NO_TOKEN : null;
      }
    case 'list':
      try { return fs.readdirSync(step.path); } catch (err) {
        if (errCode(err) !== 'ENOENT') return errCode(err) === 'ENOTDIR' ? 'ENOTDIR' : null;
        // Gone (maybe made again since: look again), or a symlink pointing nowhere (never a lock).
        try { return fs.lstatSync(step.path).isSymbolicLink() ? 'ENOTDIR' : null; } catch { return null; }
      }
    case 'pid':
      try { return parseInt(fs.readFileSync(step.path, 'utf-8').trim(), 10) || 0; } catch { return 0; }
    case 'mtime':
      try { return fs.statSync(step.path).mtimeMs; } catch { return null; }
    case 'type':
      try { return typeOf(fs.lstatSync(step.path)); } catch { return null; }
    case 'present':
      try { fs.lstatSync(step.path); return 'yes'; } catch (err) { return presence(err); }
    case 'rmdir':
      try { fs.rmdirSync(step.path); } catch { /* not empty: someone else's now */ }
      return null;
    case 'remove':
      try { fs.rmSync(step.path, { recursive: true, force: true }); } catch { /* next sweep */ }
      return null;
  }
}

function runSync<T>(gen: Generator<Step, T, Reply>): T {
  let next = gen.next();
  while (!next.done) next = gen.next(runStepSync(next.value));
  return next.value;
}

/** Name the holder for older builds, which only know the pid file (best effort). */
function stampSync(lock: string): void {
  try { fs.writeFileSync(path.join(lock, PID), String(process.pid)); } catch { /* best effort */ }
}

/**
 * Take the lock off its path in one rename, so an entry landing meanwhile cannot strand it. Only
 * its own (ownsPath): a lock of someone else at the path stays, and this token is given up.
 */
function releaseSync(lock: string, token: string, entry: string): void {
  if (!runSync(ownsPath(lock, token, entry))) { strand(token); return; }
  const grave = graveFor(lock, token);
  try {
    fs.renameSync(lock, grave);
  } catch (err) {
    // ENOENT: already gone, and anything at the path now is someone else's.
    if (errCode(err) !== 'ENOENT') {
      try { fs.rmSync(lock, { recursive: true, force: true }); } catch { /* ignore */ }
    }
    strand(token);
    return;
  }
  try {
    // The usual shape is `owner/<token>` plus the pid file; anything else (a takeover, an entry
    // that landed late) goes through the recursive remove.
    fs.rmdirSync(path.join(grave, OWNER, token));
    fs.rmdirSync(path.join(grave, OWNER));
    fs.unlinkSync(path.join(grave, PID));
    fs.rmdirSync(grave);
  } catch {
    removeGraveSync(grave);
  }
}

/**
 * A claim that looked the lock up just before its release moved it can still land in the grave
 * (see holds) while it is removed, so a remove can come up short: remove again until it is gone.
 * Once gone it stays gone (a removed folder takes no entry, and its name is this release's own).
 * A grave still there after the tries stays until a later release's sweep finds this pid gone: it
 * is off the lock's path, so no locker waits on it.
 */
const GRAVE_TRIES = 5;

function removeGraveSync(grave: string): void {
  for (let i = 0; i < GRAVE_TRIES; i++) {
    try { fs.rmSync(grave, { recursive: true, force: true }); } catch { /* an entry landed meanwhile */ }
    try { fs.lstatSync(grave); } catch { return; }
  }
}

/**
 * Acquire a file lock synchronously, run fn, release.
 * Polls with a blocking sleep (no spinning), acceptable for short-lived hook processes.
 * Throws FileLockTimeoutError if the lock cannot be acquired within TIMEOUT_MS.
 */
export function withFileLockSync<T>(filePath: string, fn: () => T): T {
  const lock = lockDir(filePath);
  const token = newToken();
  const deadline = Date.now() + TIMEOUT_MS;

  // Ensure parent directory exists (lock dir sits next to the data file)
  fs.mkdirSync(path.dirname(lock), { recursive: true });

  const mine = track(lock, token);
  let retries = 0;
  try {
    for (;;) {
      let outcome: Outcome;
      try { outcome = runSync(attempt(lock, token, mine)); } finally { mine.made = false; }
      if (!taking.has(mine)) { // given back at exit meanwhile: this call takes nothing more
        if (outcome === 'acquired') releaseSync(lock, token, mine.entry!);
        throw new Error(`File lock given back at exit: ${lock}`);
      }
      if (outcome === 'acquired') break;
      if (Date.now() > deadline) {
        throw new FileLockTimeoutError(lock, TIMEOUT_MS);
      }
      // A lock that vanished is made again at once, but only once in a row: a path that keeps
      // vanishing backs off like a held lock instead of running hot until the timeout.
      if (outcome === 'wait') retries = 0;
      else if (retries++ === 0) continue;
      sleepSync(POLL_MS);
    }
  } catch (err) {
    taking.delete(mine);
    strand(token); // `fn` never ran: whatever of this token is on the path holds nothing
    throw err;
  }
  stampSync(lock);

  try {
    return fn();
  } finally {
    if (taking.delete(mine)) {
      releaseSync(lock, token, mine.entry!);
      try { runSync(sweepGraves(lock)); } catch { /* housekeeping only */ }
    }
  }
}

// ── Asynchronous (for server modules) ──

async function mkdirTolerant(dir: string): Promise<void> {
  try { await fsp.mkdir(dir); } catch (err) { if (errCode(err) !== 'EEXIST') throw err; }
}

async function runStep(step: Step): Promise<Reply> {
  switch (step.kind) {
    case 'mkdir':
      try { await fsp.mkdir(step.path); return 'ok'; } catch (err) {
        if (errCode(err) !== 'EEXIST') throw err;
        return 'EEXIST';
      }
    case 'claim': {
      const prep = prepFor(step.lock, step.token);
      try {
        await mkdirTolerant(prep);
        await mkdirTolerant(path.join(prep, step.token));
        await fsp.rename(prep, path.join(step.lock, step.entry));
        return 'ok';
      } catch (err) {
        await fsp.rm(prep, { recursive: true, force: true }).catch(() => { /* gone with its lock */ });
        return claimResult(err, step.lock);
      }
    }
    case 'entry':
      try { return entryOf(await fsp.readdir(step.path)); } catch (err) {
        return errCode(err) === 'ENOTDIR' ? NO_TOKEN : null;
      }
    case 'list':
      try { return await fsp.readdir(step.path); } catch (err) {
        if (errCode(err) !== 'ENOENT') return errCode(err) === 'ENOTDIR' ? 'ENOTDIR' : null;
        // Gone (maybe made again since: look again), or a symlink pointing nowhere (never a lock).
        try { return (await fsp.lstat(step.path)).isSymbolicLink() ? 'ENOTDIR' : null; } catch { return null; }
      }
    case 'pid':
      try { return parseInt((await fsp.readFile(step.path, 'utf-8')).trim(), 10) || 0; } catch { return 0; }
    case 'mtime':
      try { return (await fsp.stat(step.path)).mtimeMs; } catch { return null; }
    case 'type':
      try { return typeOf(await fsp.lstat(step.path)); } catch { return null; }
    case 'present':
      try { await fsp.lstat(step.path); return 'yes'; } catch (err) { return presence(err); }
    case 'rmdir':
      await fsp.rmdir(step.path).catch(() => { /* not empty: someone else's now */ });
      return null;
    case 'remove':
      await fsp.rm(step.path, { recursive: true, force: true }).catch(() => { /* next sweep */ });
      return null;
  }
}

async function run<T>(gen: Generator<Step, T, Reply>): Promise<T> {
  let next = gen.next();
  while (!next.done) next = gen.next(await runStep(next.value));
  return next.value;
}

async function stamp(lock: string): Promise<void> {
  await fsp.writeFile(path.join(lock, PID), String(process.pid)).catch(() => { /* best effort */ });
}

async function release(lock: string, token: string, entry: string): Promise<void> {
  if (!(await run(ownsPath(lock, token, entry)))) { strand(token); return; } // releaseSync says why
  const grave = graveFor(lock, token);
  try {
    await fsp.rename(lock, grave);
  } catch (err) {
    if (errCode(err) !== 'ENOENT') await fsp.rm(lock, { recursive: true, force: true }).catch(() => { /* ignore */ });
    strand(token); // only now: see `stranded`
    return;
  }
  try {
    await fsp.rmdir(path.join(grave, OWNER, token));
    await fsp.rmdir(path.join(grave, OWNER));
    await fsp.unlink(path.join(grave, PID));
    await fsp.rmdir(grave);
  } catch {
    await removeGrave(grave);
  }
}

/** removeGraveSync, for the async variant. */
async function removeGrave(grave: string): Promise<void> {
  for (let i = 0; i < GRAVE_TRIES; i++) {
    await fsp.rm(grave, { recursive: true, force: true }).catch(() => { /* an entry landed meanwhile */ });
    try { await fsp.lstat(grave); } catch { return; }
  }
}

/**
 * Acquire a file lock asynchronously, run fn, release.
 * Uses setTimeout polling — non-blocking for the event loop.
 * Throws FileLockTimeoutError if the lock cannot be acquired within `timeoutMs` (default
 * TIMEOUT_MS). A caller that can come back later passes a short one rather than wait on a holder
 * that may be waiting on it. At least one attempt is always made, however short the wait.
 */
export function withFileLock<T>(
  filePath: string,
  fn: () => Promise<T>,
  opts: { timeoutMs?: number } = {},
): Promise<T> {
  // The standby copy's write gate (write-gate.ts): off, this calls straight through.
  return gated(() => withFileLockNow(filePath, fn, opts));
}

async function withFileLockNow<T>(
  filePath: string,
  fn: () => Promise<T>,
  opts: { timeoutMs?: number },
): Promise<T> {
  const lock = lockDir(filePath);
  const token = newToken();
  const waitMs = opts.timeoutMs ?? TIMEOUT_MS;
  const deadline = Date.now() + waitMs;

  // Ensure parent directory exists
  await fsp.mkdir(path.dirname(lock), { recursive: true });

  const mine = track(lock, token);
  let retries = 0;
  try {
    for (;;) {
      let outcome: Outcome;
      try { outcome = await run(attempt(lock, token, mine)); } finally { mine.made = false; }
      if (!taking.has(mine)) { // given back at exit meanwhile: this call takes nothing more
        if (outcome === 'acquired') await release(lock, token, mine.entry!);
        throw new Error(`File lock given back at exit: ${lock}`);
      }
      if (outcome === 'acquired') break;
      if (Date.now() > deadline) {
        throw new FileLockTimeoutError(lock, waitMs);
      }
      // Same back-off as the sync variant: only the first retry in a row goes straight back.
      if (outcome === 'wait') retries = 0;
      else if (retries++ === 0) continue;
      await new Promise(resolve => setTimeout(resolve, POLL_MS));
    }
  } catch (err) {
    taking.delete(mine);
    strand(token); // `fn` never ran: whatever of this token is on the path holds nothing
    throw err;
  }
  await stamp(lock);

  try {
    return await fn();
  } finally {
    if (taking.delete(mine)) {
      await release(lock, token, mine.entry!);
      await run(sweepGraves(lock)).catch(() => { /* housekeeping only */ });
    }
  }
}
