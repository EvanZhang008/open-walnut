/**
 * Who keeps the WP4 copies, and what a kind turned off by the host's choice
 * leaves behind (docs/plan/walnut-replica-servers-impl.md, section 4 and WP4).
 *
 *   keepsCopies(kind)  the full replica program on a host (D13's per-host
 *                      opt-in, server-role.ts isHostReplicaProgram) keeps every
 *                      kind but COMPANION_ONLY_KINDS, unless its spec says it
 *                      keeps none (keepsNoCopy);
 *                      the companion keeps COMPANION_COPY_KINDS
 *                      (docs/plan/walnut-companion-unified-replica.md, stage 2).
 *                      The plain host server (the default program and the
 *                      daemon's crash-loop fallback) and the leader answer every
 *                      step of these kinds `404 unknown_kind`, as before WP4.
 *   copyPath(live)     where a follower writes the file it keeps: the live path
 *                      on a host replica (a data dir that holds nothing else);
 *                      on the companion the same relative path under
 *                      `cache/replica/home/`, because the box's live files are its
 *                      own (its sessions, config, cron engine, git sync).
 *   off markers        the leader's `purge` step (a kind the host's Settings row
 *                      turned off) removes that kind's store and leaves
 *                      `cache/replica/<kind>.json` as `{v:1, off:true}`: no copy
 *                      state, and the kind's reads go to the Mac while it answers and
 *                      answer `needs_leader {why:'not_kept_here'}` while it is away
 *                      (copyKindOff, assertCopyKept). The next manifest round (the
 *                      kind turned on again) overwrites the marker.
 */

import fsp from 'node:fs/promises'
import path from 'node:path'
import { WALNUT_HOME } from '../../../constants.js'
import { followerKind, isHostReplicaProgram } from '../../server-role.js'
import { writeCopyFile, type Refusal } from '../kind-follower.js'
import { NeedsLeaderError } from '../needs-leader.js'

/**
 * The kinds the companion keeps (stage 2a, 2b, 2c, 3c, 3e, 4d). Each has a box read that answers
 * from the copy while the Mac is away; a kind joins when its reader does. `threads`: those of the tasks
 * that run on the companion's own machine and no other's (host-private.ts namesOfTarget), for the
 * sessions there (leader/backup-gateway.ts BOX_THREAD_READS); a phone or a browser still reads none here.
 */
export const COMPANION_COPY_KINDS: ReadonlySet<string> = new Set([
  'requests', 'routines', 'prefs', 'personas', 'boards', 'config', 'inbox', 'inbox-bodies', 'sessions',
  'conversations', 'conversation-bodies', 'model-catalogs', 'stt-vocab', 'notifications', 'push-targets', 'open-asks', 'threads'])

/**
 * Kinds only the companion keeps: a host replica, which keeps every other kind, never takes one,
 * and the leader never sends one to a host target (copy-kind.ts keepsCopiesTarget). `push-targets`
 * holds the phones' push tokens, a send capability for each phone: only a box that may ring them
 * (the companion, with a key of its own) holds them (kinds/push-targets.ts). `open-asks` holds the
 * asks that wait for the person, of every host: only the box he uses meanwhile (kinds/open-asks.ts).
 */
export const COMPANION_ONLY_KINDS: ReadonlySet<string> = new Set(['push-targets', 'open-asks'])

/**
 * The follower spec's word that this host's Walnut service keeps no copy of the leader's data
 * (host-server/manager.ts writes it for a host too small for one, or turned off): the leader sends
 * it no copies, its reads take the slice (replica/slice-source.ts), and every other read while the
 * leader is away answers `needs_leader {why:'no_copy'}` (replica/copyless-reads.ts).
 */
export const COPIES_ENV = 'WALNUT_COPIES'

/** This host replica keeps no copy at all (its spec said WALNUT_COPIES=none). */
export function keepsNoCopy(): boolean {
  return process.env[COPIES_ENV] === 'none' && isHostReplicaProgram()
}

/** This server keeps copies (no kind), or the copy of `kind`. */
export function keepsCopies(kind?: string): boolean {
  if (keepsNoCopy()) return false
  if (isHostReplicaProgram()) return kind === undefined || !COMPANION_ONLY_KINDS.has(kind)
  if (followerKind() !== 'companion') return false
  return kind === undefined || COMPANION_COPY_KINDS.has(kind)
}

/** The file a follower keeps for `live` (a path under WALNUT_HOME): see the header. */
export function copyPath(live: string): string {
  if (followerKind() !== 'companion') return live
  const rel = path.relative(WALNUT_HOME, live)
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new Error(`copyPath: ${live} is not under the data dir`)
  return path.join(WALNUT_HOME, 'cache', 'replica', 'home', rel)
}

/**
 * Where a read of `live` looks on this server: on the companion, its copy of
 * `kind` once it holds one; anywhere else, and before the first round, `live`
 * (on a host replica the copy IS the live file).
 */
export async function copyReadPath(kind: string, live: string): Promise<string> {
  if (followerKind() !== 'companion' || !COMPANION_COPY_KINDS.has(kind)) return live
  return (await copyKindHeld(kind)) ? copyPath(live) : live
}

/** Every copy kind's refusal: where no copy is kept `404 unknown_kind`, else the leader's own refusal. */
export async function copyRefusal(): Promise<Refusal> {
  if (!keepsCopies()) return { status: 404, error: 'unknown_kind' }
  return (await import('../task-replica-store.js')).leaderRefusal()
}

/** A copy kind's state file (cache/replica/<kind>.json). */
export function copyStateFile(kind: string): string {
  return path.join(WALNUT_HOME, 'cache', 'replica', `${kind}.json`)
}

/** The kind's store is gone by the host's choice: no copy state, an off marker. */
export async function markCopyOff(kind: string, now = Date.now()): Promise<void> {
  await writeCopyFile(copyStateFile(kind), { v: 1, off: true, at: now })
}

/**
 * What each kind's state file says (off, and when its held copy's rows were the leader's),
 * kept in memory and read again only when the file was written since: a state file may be
 * megabytes (every row's hash), and these are asked on every read the box answers from a
 * copy. A stat (inode, size, mtime) tells a new write, whoever wrote it.
 */
const stateMemo = new Map<string, { sig: string; off: boolean; asOf: number | null }>()

async function stateOf(kind: string): Promise<{ off: boolean; asOf: number | null }> {
  const file = copyStateFile(kind)
  let sig: string
  try {
    const st = await fsp.stat(file)
    sig = `${st.ino}:${st.size}:${st.mtimeMs}`
  } catch {
    stateMemo.delete(kind)
    return { off: false, asOf: null }
  }
  const hit = stateMemo.get(kind)
  if (hit && hit.sig === sig) return hit
  type Raw = { v?: unknown; off?: unknown; hashes?: unknown; asOf?: unknown } | null
  let raw: Raw
  try { raw = JSON.parse(await fsp.readFile(file, 'utf8')) as Raw } catch { raw = null }
  const off = raw?.off === true
  const asOf = raw?.v === 1 && !off && !!raw.hashes && typeof raw.hashes === 'object' ? Number(raw.asOf) || 0 : null
  const next = { sig, off, asOf }
  stateMemo.set(kind, next)
  return next
}

/** True when the host's choice turned `kind` off here (its last purge, no round since). */
export async function copyKindOff(kind: string): Promise<boolean> {
  return (await stateOf(kind)).off
}

/**
 * True when this host holds a copy of `kind`: a round wrote its state (an empty
 * copy of an empty store counts), and the host's choice did not turn it off.
 * A read of a kind with no copy answers needs_leader {why:'kind_not_copied'},
 * never an empty list or the defaults as if they were the user's.
 */
export async function copyKindHeld(kind: string): Promise<boolean> {
  return (await copyKindAsOf(kind)) !== null
}

/** When the leader's rows of a held copy were read (ms; 0 when not recorded), or null when none is held. */
export async function copyKindAsOf(kind: string): Promise<number | null> {
  return (await stateOf(kind)).asOf
}

/** The header a box read answered from a copy carries: when the copy's rows were the leader's. */
export const COPY_AS_OF_HEADER = 'x-walnut-copy-as-of'


/** The why of a read that finds no copy of its kind here. */
export const KIND_NOT_COPIED = 'kind_not_copied'

/** The why of a read of what the user keeps from this replica (a kind off, a note left out). */
export const NOT_KEPT_HERE = 'not_kept_here'

/**
 * A copy kind the user turned off for this replica is the Mac's: never read from the copy
 * or from this server's own disk (docs/plan/walnut-companion-unified-replica.md, 4f).
 * Throws NeedsLeaderError('not_kept_here') when `kind` is off here; nothing otherwise
 * (kept, or never turned off: each reader keeps its own fallback for an older Mac).
 */
export async function assertCopyKept(kind: string): Promise<void> {
  if (!keepsCopies(kind)) return
  if (await copyKindOff(kind)) throw new NeedsLeaderError(NOT_KEPT_HERE, 'This is kept only on your Mac.')
}
