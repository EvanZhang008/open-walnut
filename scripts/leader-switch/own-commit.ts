/**
 * When the new leader's commit stood, as its own server process wrote it, and the checks that order an event
 * against it. The commit is the new leader's first may-act line naming a record above the handover (records.ts
 * appendMayAct: the permit runtime's note() takes the record it holds into its status and writes that line in one
 * synchronous step, so that line comes before anything that reads the status can see the commit: the commit gate,
 * doors.ts SwitchCommitGate, among them).
 *
 * Never the target job's step times: the job sees the commit only at its next look at the witnesses (every 250 ms)
 * and writes `start-target` after the service role, so its time comes after the commit, by an amount the load sets.
 * Read as the commit, it made a mint right after the commit look like one before it (2026-11-30, load 40: minted
 * 15 ms before the job's `start-target`), and it made a commit look later than it was, which can hide a commit that
 * stood before the old leader's server ended.
 */
import type { MayActLine } from '../../src/core/leader/switch/records.js'
import type { LogLine } from './rehearsal.js'

export const MINT_LINE = /^bridge: machine token minted$/
export const CONFIRM_LINE = /^bridge: the leader switch's commit is confirmed; minting the machine tokens it held back$/

/** `machine`'s first may-act line naming a record above `handover`: its commit, at its own process's time. */
export function ownCommit(mayAct: MayActLine[], machine: string, handover: number): MayActLine | undefined {
  return mayAct.find((l) => l.machine === machine && typeof l.record === 'number' && l.record > handover)
}

export interface Order {
  ok: boolean
  why: string
  /** The new leader's commit (ownCommit), its own time. */
  commitAt?: number
  mintAt?: number
}

/**
 * Did the new leader mint a host's machine token only after its own commit stood? From its may-act lines and its
 * server log lines about this host's token, in the order the process wrote them (the gate's release, then the mint):
 * one process, one clock.
 */
export function mintAfterOwnCommit(o: { machine: string; handover: number; mayAct: MayActLine[]; log: LogLine[] }): Order {
  const commit = ownCommit(o.mayAct, o.machine, o.handover)
  const mintIx = o.log.findIndex((l) => MINT_LINE.test(String(l.message)))
  const confirmIx = o.log.findIndex((l) => CONFIRM_LINE.test(String(l.message)))
  const mintAt = mintIx >= 0 ? Date.parse(o.log[mintIx]!.time) : undefined
  const commitAt = commit?.t
  if (mintIx < 0) return { ok: false, why: 'no mint', commitAt }
  if (!commit) return { ok: false, why: `minted ${o.log[mintIx]!.time}, but ${o.machine} noted no record above handover ${o.handover}`, mintAt }
  const said = `commit (record ${commit.record}) ${commit.at}; minted ${o.log[mintIx]!.time}`
  if (confirmIx < 0 || confirmIx > mintIx) return { ok: false, why: `${said}: the mint was not released by the commit gate (no "commit is confirmed" before it)`, commitAt, mintAt }
  if (mintAt! < commit.t) return { ok: false, why: `${said}: the mint came before the commit`, commitAt, mintAt }
  return { ok: true, why: `${said}, ${mintAt! - commit.t} ms after, released by the commit gate`, commitAt, mintAt }
}

/**
 * Did the new leader's commit stand only after the old leader's server process was gone? `goneSeenAt`: when the
 * rehearsal saw that pid gone, at or after its real end (it looks every 50 ms), so a commit at or after it stood after
 * the end; a commit in between reads as before it (a false failure, never a false pass). Both times on one clock:
 * the caller's world runs both servers on this computer (the Mac shape is rehearsal (a)'s only). On two machines
 * this cannot be told from times; there the order both sides see is the witnesses' (the final mark before the
 * record that commits), and that does not say the old server's process had ended.
 */
export function commitAfterServerGone(o: { machine: string; handover: number; mayAct: MayActLine[]; goneSeenAt: number | null; oneClock: boolean }): Order {
  const commit = ownCommit(o.mayAct, o.machine, o.handover)
  if (!o.oneClock) return { ok: false, why: 'the two servers run on two machines: their clocks cannot order the old server\'s end against the commit', commitAt: commit?.t }
  if (o.goneSeenAt === null) return { ok: false, why: 'the old leader\'s server was never seen gone', commitAt: commit?.t }
  const gone = new Date(o.goneSeenAt).toISOString()
  if (!commit) return { ok: false, why: `${o.machine} noted no record above handover ${o.handover}; old server gone ${gone}` }
  const said = `old server seen gone ${gone}; commit (record ${commit.record}) ${commit.at}`
  if (commit.t < o.goneSeenAt) return { ok: false, why: `${said}: the commit stood ${o.goneSeenAt - commit.t} ms before the old server was seen gone`, commitAt: commit.t }
  return { ok: true, why: `${said}, ${commit.t - o.goneSeenAt} ms after`, commitAt: commit.t }
}
