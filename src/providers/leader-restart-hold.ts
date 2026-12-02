/**
 * A `walnut` call that needs the leader while the leader restarts (a deploy) is held on this host
 * and sent to the leader's next run, never answered "this needs your Mac" ('leader-stop-notice-v1').
 * Self-contained, no imports at runtime: the daemon twin (daemon-standalone.ts) and the server
 * (daemon-connection.ts) both use it.
 *
 * 2026-11-30: the Mac's server restarts at every deploy (every 20 to 40 minutes). For the ~10 s of
 * each restart a remote host's daemon had no leader link, so a session's call that needs the Mac
 * (host_exec to the Mac, task_update, trigger_create, ...) went to this host's own Walnut server or
 * the daemon's own away answer and came back `needs_leader` marked final: 14 failed calls in 48 h,
 * every one at a restart. The daemon could not tell a restart from the Mac going away: the stopping
 * server closed its link with a bare close (daemon-connection.ts disconnect), and the daemon's close
 * handler reads no code (daemon-standalone.ts handleDisconnect).
 *
 * The signal: the stopping server, at the entry of its stop and before any daemon link closes, sends
 * `leader.stopping` on each link whose daemon advertises LEADER_STOP_NOTICE_CAPABILITY (an older
 * daemon is never sent it; a follower's or a host replica's own link sends none). The server sends it
 * only for a planned restart (a deploy, an update: the reasons of planned-restart.ts and
 * self-update), never for a quit or a shutdown, whose calls are answered at once as before
 * (src/core/leader/stop-notice.ts). The daemon takes it only from a server socket bound to a Walnut
 * (the leader's), and then:
 *   - takes no new call to that server run (its stop would cut it short), for at most the window;
 *   - marks that Walnut's leader as restarting, from the notice and again when the link drops;
 *   - holds a call whose answer here means "it needs the leader" (needsLeaderAnswer: nothing ran)
 *     while the mark is fresh and no leader of its Walnut takes calls, and sends it again once one
 *     does, within the call's own time and the window. When none comes back in time, the call goes
 *     as it does today and that answer is the caller's.
 * A leader that drops without the notice (the Mac asleep, the network gone, an older server) sets no
 * mark: the answer is today's, at once.
 *
 * The daemon's own restart (its update) is the same gap from the other side: the leader was linked,
 * and the new daemon has no link until the leader dials in again, seconds later. The stopping daemon
 * writes which Walnuts' leaders took calls through it (leaderLinksText), and the next one, starting
 * within the window, marks each of them at its start (leaderLinksAtStart): their calls are held as
 * after a notice. A first start, or a daemon whose leader was away already, holds nothing. The
 * window runs from the new daemon's start, after it adopted its sessions, not from the file's time: from
 * the old daemon's stop to the window's end is at most about twice the window.
 * 2026-12-02: clouddev's daemon updated itself at 02:18:00Z, the leader dialed in at 02:18:41Z, and
 * the calls of those 34 s came back `needs_leader` at once.
 *
 * Only the answers that ran nothing are held: a read this host answers from its copy, a write it
 * journals, a message it delivers, are answered at once as before, so a stop for good (the app quit)
 * delays nothing that works without the Mac.
 */

export const LEADER_STOP_NOTICE_CAPABILITY = 'leader-stop-notice-v1'
/** The daemon command the stopping server sends. */
export const LEADER_STOPPING_COMMAND = 'leader.stopping'

/** How long after a leader said it stops a call may wait for its next run (a deploy's restart takes 9 to 15 s). */
export const LEADER_RESTART_HOLD_MS = 90_000
/** A held call looks again this often (a handover ending raises no event), besides each server's hello. */
export const LEADER_RESTART_LOOK_MS = 1_000

/** The window, or a test's shorter one (`WALNUT_LEADER_RESTART_HOLD_MS`, at least 500 ms). */
export function leaderRestartHoldMs(raw: string | undefined): number {
  const n = Number(raw)
  return Number.isFinite(n) && n >= 500 ? Math.min(Math.floor(n), LEADER_RESTART_HOLD_MS) : LEADER_RESTART_HOLD_MS
}

interface AnswerShape { ok: boolean; error?: { code?: string; api?: unknown; detail?: unknown } }

/**
 * The answer says the call needs the leader and nothing of it ran: `needs_leader` (the daemon's own
 * away answer, or this host's Walnut server's refusal, its API's too), or `hub_unreachable` with no
 * server (nothing was sent). Not the host's service starting (`service_starting`: the client asks
 * again itself), not a daemon stopping (`stopping`), never an answer that may have run (`hub_timeout`).
 */
export function needsLeaderAnswer(resp: AnswerShape): boolean {
  if (resp.ok || !resp.error) return false
  const e = resp.error
  const detail = e.detail && typeof e.detail === 'object' ? e.detail as { why?: unknown; stopping?: unknown } : undefined
  const api = e.api && typeof e.api === 'object' ? (e.api as { code?: unknown }).code : undefined
  if (e.code === 'needs_leader' || api === 'needs_leader') return detail?.why !== 'service_starting'
  return e.code === 'hub_unreachable' && detail?.stopping !== true
}

/**
 * Whether a call answered `answer` is held for the leader's next run, and until when; null to pass
 * the answer on (today's behavior). `markAt`: when its Walnut's leader last said it stops (undefined:
 * it did not, or a leader of it took calls since). `never`: its client chose not to wait (`waitMs: 0`).
 * `backupLeads`: the companion leads that Walnut (its own rules answer). `leaderTakes`: a leader of
 * it takes calls now (it answered, or the call would have gone to it). The hold ends by the window
 * from the mark, and early enough that a relay still has `minRelayMs` of the call's time.
 */
export function restartHoldUntil(o: {
  answer: AnswerShape; never: boolean; backupLeads: boolean; leaderTakes: boolean; markAt: number | undefined
  now: number; deadline: number; windowMs: number; minRelayMs: number
}): number | null {
  if (o.never || o.backupLeads || o.leaderTakes || o.markAt === undefined || !needsLeaderAnswer(o.answer)) return null
  const until = Math.min(o.markAt + o.windowMs, o.deadline - o.minRelayMs)
  return until > o.now ? until : null
}

/**
 * A leader of the call's Walnut takes calls now: a server socket the gateway would relay to, and no
 * handover of this host's journal it is still taking (until then the host's own rules answer, so a
 * call that needs the leader still waits for it).
 */
export function leaderTakesCalls(o: { target: boolean; pendingHandover: boolean }): boolean {
  return o.target && !o.pendingHandover
}

/**
 * A held call, looked at again: `go` once a leader of its Walnut takes calls, or the companion leads
 * that Walnut (the gateway's rules send it there), and it is routed afresh; `over` once its hold ran
 * out (it goes as it does today, holding no more); else `wait`.
 */
export function heldCallStep(o: { leaderTakes: boolean; backupLeads: boolean; now: number; until: number }): 'go' | 'wait' | 'over' {
  if (o.leaderTakes || o.backupLeads) return 'go'
  return o.now >= o.until ? 'over' : 'wait'
}

/** The file a stopping daemon leaves for the next one: the Walnuts whose leaders took calls through it. */
export const LEADER_LINKS_FILE_NAME = 'leader-links.json'

/** What the stopping daemon writes: when, and the Walnuts whose leader took calls through it then. */
export function leaderLinksText(at: number, walnuts: string[]): string {
  return JSON.stringify({ v: 1, at, walnuts: [...new Set(walnuts)].slice(0, 64) })
}

/**
 * The Walnuts the next daemon holds calls for at its start: those of a file written within the
 * window (a stop's drain and the start take seconds); none for a missing, old or unreadable one.
 */
export function leaderLinksAtStart(text: string | null, now: number, windowMs: number): string[] {
  if (!text) return []
  try {
    const f = JSON.parse(text) as { v?: unknown; at?: unknown; walnuts?: unknown }
    if (f.v !== 1 || typeof f.at !== 'number' || !Array.isArray(f.walnuts)) return []
    if (f.at > now + 5_000 || now - f.at >= windowMs) return []
    return f.walnuts.filter((w): w is string => typeof w === 'string' && w.length > 0).slice(0, 64)
  } catch { return [] }
}

/**
 * The Walnuts whose leader said it stops, by when (the notice, and again its link's drop), each named
 * as its server socket was bound. `sameWalnut` compares two names of one Walnut
 * (gateway-identity-core.ts). Bounded: one entry per Walnut, pruned by age.
 */
export function createLeaderStopMarks(o: { windowMs: () => number; sameWalnut: (a: string | undefined, b: string | undefined) => boolean }) {
  const marks: Array<{ walnut: string; at: number }> = []
  const prune = (now: number) => {
    for (let i = marks.length - 1; i >= 0; i--) if (now - marks[i].at >= o.windowMs()) marks.splice(i, 1)
  }
  return {
    /** `walnut`'s leader said it stops, or its link dropped after it did. */
    note(walnut: string, at: number): void {
      prune(at)
      const hit = marks.find((m) => o.sameWalnut(m.walnut, walnut))
      if (hit) hit.at = Math.max(hit.at, at)
      else marks.push({ walnut, at })
    },
    /** A leader of `walnut` takes calls again (leaderTakesCalls, its handover over too): its next drop is judged on its own. */
    clear(walnut: string): void {
      for (let i = marks.length - 1; i >= 0; i--) if (o.sameWalnut(marks[i].walnut, walnut)) marks.splice(i, 1)
    },
    /** When the leader of the call's Walnut (`home`) last said it stops, while that is within the window. */
    latest(home: string | undefined, now: number): number | undefined {
      prune(now)
      if (!home) return undefined
      return marks.find((m) => o.sameWalnut(m.walnut, home))?.at
    },
    /** The Walnuts marked now (a stopping daemon hands them on: leaderLinksText). */
    walnuts(now: number): string[] {
      prune(now)
      return marks.map((m) => m.walnut)
    },
    size: () => marks.length,
  }
}
