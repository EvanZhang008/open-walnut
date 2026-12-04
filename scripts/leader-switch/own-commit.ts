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

/** The server log's line when the commit gate first lets an act go in that process (doors.ts SWITCH_COMMIT_GATE_OPEN_LINE). */
export const STOOD_LINE = /^leader switch: the commit gate is open; acts that can cut a host's link may go$/

/**
 * Did the new leader mint a host's machine token only after its own commit stood? From its may-act lines and its
 * server log's lines (the gate's and every host's bridge lines), in the order the process wrote them: one process,
 * one clock.
 *
 * The commit gate (moved-home.ts switchCommitGate) latches once the commit stood, and every mint asks it
 * (cloud-bridge-config.ts mintMachineToken: assertLinkCutDoor). It says once, at the first ask it lets go and before
 * that act, that it is open (STOOD_LINE: the commit stood, or the job marked the switch led first); its release of the mints it held (CONFIRM_LINE) names only the hosts it held back, so a host whose push
 * came after the gate opened is minted under the same open gate with no release line naming it (2026-11-30, a
 * false red: H minted after a release that named only machine-a). A mint is let go by the gate when either line,
 * of any host, comes before it; one with neither before it fails.
 */
export function mintAfterOwnCommit(o: { machine: string; host: string; handover: number; mayAct: MayActLine[]; log: LogLine[] }): Order {
  const commit = ownCommit(o.mayAct, o.machine, o.handover)
  const mintIx = o.log.findIndex((l) => l.hostAlias === o.host && MINT_LINE.test(String(l.message)))
  const opened = mintIx >= 0 ? o.log.slice(0, mintIx).find((l) => STOOD_LINE.test(String(l.message)) || CONFIRM_LINE.test(String(l.message))) : undefined
  const mintAt = mintIx >= 0 ? Date.parse(o.log[mintIx]!.time) : undefined
  const commitAt = commit?.t
  if (mintIx < 0) return { ok: false, why: `no mint for ${o.host}`, commitAt }
  if (!commit) return { ok: false, why: `minted ${o.log[mintIx]!.time}, but ${o.machine} noted no record above handover ${o.handover}`, mintAt }
  const said = `commit (record ${commit.record}) ${commit.at}; minted ${o.log[mintIx]!.time}`
  if (!opened) return { ok: false, why: `${said}: the commit gate had not said it opened before this mint`, commitAt, mintAt }
  if (mintAt! < commit.t) return { ok: false, why: `${said}: the mint came before the commit`, commitAt, mintAt }
  const gate = STOOD_LINE.test(String(opened.message)) ? `the gate opened ${opened.time} (${String(opened.how ?? '')})` : `the gate released ${JSON.stringify(opened.hosts ?? [])} ${opened.time}`
  return { ok: true, why: `${said}, ${mintAt! - commit.t} ms after; ${gate}`, commitAt, mintAt }
}

/**
 * Did the new leader's commit stand only after the old leader's server process was gone? `goneSeenAt`: when the
 * rehearsal saw that pid gone, at or after its real end (it looks every 50 ms), so a commit at or after it stood after
 * the end; a commit in between reads as before it (a false failure, never a false pass). Both times on one clock:
 * the caller's world runs both servers on this computer (`oneClock`). On two machines (the Mac shape with B on
 * another machine, rehearsal (b)) the commit is the new leader's own clock and the end is this computer's: `clock` is
 * the new leader's machine's clock minus this computer's and the bound that covers it (clocks.ts clockGap), and the
 * commit counts as after the end only when it is after it by more than that bound; a gap inside the bound says so
 * and fails (the order cannot be told), never passes. Without `clock` the two cannot be ordered at all.
 */
export function commitAfterServerGone(o: { machine: string; handover: number; mayAct: MayActLine[]; goneSeenAt: number | null; oneClock: boolean; clock?: { offsetMs: number; boundMs: number; said: string } }): Order {
  const commit = ownCommit(o.mayAct, o.machine, o.handover)
  if (!o.oneClock && !o.clock) return { ok: false, why: 'the two servers run on two machines: their clocks cannot order the old server\'s end against the commit', commitAt: commit?.t }
  if (o.goneSeenAt === null) return { ok: false, why: 'the old leader\'s server was never seen gone', commitAt: commit?.t }
  const gone = new Date(o.goneSeenAt).toISOString()
  if (!commit) return { ok: false, why: `${o.machine} noted no record above handover ${o.handover}; old server gone ${gone}` }
  const said = `old server seen gone ${gone}; commit (record ${commit.record}) ${commit.at}`
  if (!o.oneClock) {
    if (!Number.isFinite(o.clock!.offsetMs) || !Number.isFinite(o.clock!.boundMs)) return { ok: false, why: `${said}: the other machine's clock was not read (offset ${o.clock!.offsetMs}, bound ${o.clock!.boundMs})`, commitAt: commit.t }
    // The commit on this computer's clock (the offset is the other machine's clock minus ours), against the bound.
    const gap = commit.t - o.clock!.offsetMs - o.goneSeenAt
    if (gap <= o.clock!.boundMs) return { ok: false, why: `${said}: the commit stood ${gap.toFixed(1)} ms after the old server was seen gone on this computer's clock, within the clocks' bound of ${o.clock!.boundMs.toFixed(1)} ms: the order cannot be told (${o.clock!.said})`, commitAt: commit.t }
    return { ok: true, why: `${said}, ${gap.toFixed(1)} ms after on this computer's clock (bound ${o.clock!.boundMs.toFixed(1)} ms; ${o.clock!.said})`, commitAt: commit.t }
  }
  if (commit.t < o.goneSeenAt) return { ok: false, why: `${said}: the commit stood ${o.goneSeenAt - commit.t} ms before the old server was seen gone`, commitAt: commit.t }
  return { ok: true, why: `${said}, ${commit.t - o.goneSeenAt} ms after`, commitAt: commit.t }
}
