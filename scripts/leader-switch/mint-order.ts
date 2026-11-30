/**
 * Did the new leader mint a host's machine token only after its own commit stood? Judged from what the new
 * leader's server process itself wrote, in its own order: its may-act log (records.ts appendMayAct: the permit
 * runtime's note() takes the record it holds into its status and writes that line in one synchronous step, so the
 * first line naming a record above the handover comes before the commit gate (doors.ts SwitchCommitGate, which
 * reads that status) can open) and
 * its server log (the gate's "commit is confirmed" line, then the mint). One process, one clock.
 *
 * Not the target job's own step times: the job sees the commit only at its next look at the witnesses (every
 * 250 ms) and writes its `start-target` step after the service role, so its time comes after the commit, by an
 * amount the load sets. Compared against it, a mint right after the commit read as before it (2026-11-30, load 40:
 * minted 15 ms before the job's `start-target`, its commit already standing).
 */
import type { MayActLine } from '../../src/core/leader/switch/records.js'
import type { LogLine } from './rehearsal.js'

export const MINT_LINE = /^bridge: machine token minted$/
export const CONFIRM_LINE = /^bridge: the leader switch's commit is confirmed; minting the machine tokens it held back$/

export interface MintOrder {
  ok: boolean
  why: string
  /** The new leader's first may-act line naming a record above the handover (its commit), its own time. */
  commitAt?: number
  mintAt?: number
}

/**
 * `mayAct`: the new leader's may-act lines; `log`: its server log lines about this host's token, in the order the
 * process wrote them; `machine`: the new leader; `handover`: the switch's handover record.
 */
export function mintAfterOwnCommit(o: { machine: string; handover: number; mayAct: MayActLine[]; log: LogLine[] }): MintOrder {
  const commit = o.mayAct.find((l) => l.machine === o.machine && typeof l.record === 'number' && l.record > o.handover)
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
