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
 * The signal: the stopping server, as the first awaited step of its stop and before any daemon link closes, sends
 * `leader.stopping` on each link whose daemon advertises LEADER_STOP_NOTICE_CAPABILITY (an older
 * daemon is never sent it; a follower's or a host replica's own link sends none). The server sends it
 * only for a planned restart (a deploy, an update: the reasons of planned-restart.ts and
 * self-update), never for a quit or a shutdown, whose calls wait at most the short grace below
 * (src/core/leader/stop-notice.ts). The daemon takes it only from a server socket bound to a Walnut
 * (the leader's), and then:
 *   - takes no new call to that server run (its stop would cut it short), for at most the window;
 *   - marks that Walnut's leader as restarting, from the notice and again when the link drops;
 *   - holds a call whose answer here means "it needs the leader" (needsLeaderAnswer: nothing ran)
 *     while the mark is fresh and no leader of its Walnut takes calls, and sends it again once one
 *     does, within the call's own time and the window. When none comes back in time, the call goes
 *     as it does today and that answer is the caller's.
 * A leader whose link drops without the notice while it was taking calls is marked too, for a short
 * grace (LEADER_DROP_GRACE_MS): its calls wait that long for it to come back, then get today's answer.
 * 2026-12-06: at a deploy every `transport: net` link from the server to its hosts closed 1 to 10 ms
 * after the stop's signal (the stop of the daemon run in the server's process ends the host network
 * program those links ride on, net-core.ts), so the notice, then sent unawaited beside that stop,
 * reached a host only when its link happened to outlive it. One host got none for 21 hours of deploys (each sent, by the server's own log, 1 to
 * 10 ms before every link closed), and three calls on two hosts made in such restarts came back
 * `needs_leader`.
 * A restart nobody announced (a crash, a kill, a launcher's restart) is the same gap. The cost: when
 * the leader really went away, a call made within the grace of its drop that needs it waits out the
 * rest of the grace before its answer (a quit too: the notice is only for a restart). A link that
 * closes while the gateway would not have relayed to its leader sets no mark, and the answer is
 * today's, at once: a leader silent already (the Mac asleep with its socket open, gatewayTargetFor),
 * one still taking this host's journal over, one quiet beside a linked follower, one never bound.
 * A grace mark is not handed to the next daemon (leaderLinksText): a daemon that restarts within the
 * grace holds nothing for it, where the window from its start would be three times the grace.
 *
 * The notice itself is the stop's first awaited step now and waits for each daemon's answer
 * (src/core/leader/stop-notice.ts), so a planned restart is held for the whole window; the grace stays
 * for every stop that sends none (a crash, a kill, a quit) and for a notice that still does not arrive.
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

/**
 * How long a call may wait for a leader whose link dropped with no notice while it took calls: a
 * deploy's restart is down 7 to 10 s, then dials in and binds within a few more.
 */
export const LEADER_DROP_GRACE_MS = 30_000

/**
 * The grace, or a test's own (`WALNUT_LEADER_DROP_GRACE_MS`; 0 turns it off: a drop with no notice
 * is answered at once), never longer than the window.
 */
export function leaderDropGraceMs(raw: string | undefined, windowMs: number): number {
  const n = raw === undefined || raw.trim() === '' ? NaN : Number(raw)
  return Math.min(Number.isFinite(n) && n >= 0 ? Math.floor(n) : LEADER_DROP_GRACE_MS, windowMs)
}

/**
 * How long its Walnut's calls are held after a leader's link closed; null to hold nothing.
 * `saidStops`: its server sent the notice (the window). `tookCalls`: the gateway would have relayed
 * to this Walnut's leader until this close (bound, heard from, not stopping), so the close is what
 * ended it (the grace). `leaderTakes`: a leader of it takes calls still (another link, the next run).
 */
export function linkDropHoldMs(o: { saidStops: boolean; tookCalls: boolean; leaderTakes: boolean; windowMs: number; graceMs: number }): number | null {
  if (o.leaderTakes) return null
  if (o.saidStops) return o.windowMs
  return o.tookCalls && o.graceMs > 0 ? o.graceMs : null
}

/**
 * Whether the stopping leader's notice goes on a link (daemon-connection.ts noticeLeaderStopping): one
 * that is up, pushes leader state and whose daemon takes it, never a daemon in the server's own process.
 * That daemon ends with the server: a call it held from the notice on would die with it.
 */
export function stopNoticeGoesOn(o: { connected: boolean; pushesNoLeaderState: boolean; takesNotice: boolean; inProcess: boolean }): boolean {
  return o.connected && !o.pushesNoLeaderState && o.takesNotice && !o.inProcess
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
 * it takes calls now (it answered, or the call would have gone to it). The hold ends by the mark's
 * own end (`markUntil`: a drop with no notice is held for the grace only), else by the window from
 * the mark, and early enough that a relay still has `minRelayMs` of the call's time.
 */
export function restartHoldUntil(o: {
  answer: AnswerShape; never: boolean; backupLeads: boolean; leaderTakes: boolean; markAt: number | undefined
  now: number; deadline: number; windowMs: number; minRelayMs: number; markUntil?: number
}): number | null {
  if (o.never || o.backupLeads || o.leaderTakes || o.markAt === undefined || !needsLeaderAnswer(o.answer)) return null
  const until = Math.min(o.markUntil ?? o.markAt + o.windowMs, o.deadline - o.minRelayMs)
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
 * The Walnuts whose leader said it stops or dropped while it took calls, by when (the notice, and
 * again its link's drop) and until when its calls are held, each named as its server socket was bound.
 * `sameWalnut` compares two names of one Walnut (gateway-identity-core.ts). Bounded: one entry per
 * Walnut, pruned once its hold ended.
 */
export function createLeaderStopMarks(o: { windowMs: () => number; sameWalnut: (a: string | undefined, b: string | undefined) => boolean }) {
  // `whole`: held for the window by a notice or the last daemon's links, never only for a grace.
  const marks: Array<{ walnut: string; at: number; until: number; whole: boolean }> = []
  /** The announced ones whose time is over with no leader back since: only words read them (announcedOver). */
  const over: string[] = []
  const notOver = (walnut: string) => { for (let i = over.length - 1; i >= 0; i--) if (o.sameWalnut(over[i], walnut)) over.splice(i, 1) }
  const prune = (now: number) => {
    for (let i = marks.length - 1; i >= 0; i--) {
      if (now < marks[i].until) continue
      if (marks[i].whole) { notOver(marks[i].walnut); over.push(marks[i].walnut) }
      marks.splice(i, 1)
    }
  }
  return {
    /**
     * `walnut`'s leader said it stops, or its link dropped: its calls are held for `holdMs` from `at`
     * (the window when left out). A later, shorter note never cuts a hold already running.
     */
    note(walnut: string, at: number, holdMs: number = o.windowMs()): void {
      prune(at)
      const hit = marks.find((m) => o.sameWalnut(m.walnut, walnut))
      const whole = holdMs >= o.windowMs()
      if (hit) { hit.at = Math.max(hit.at, at); hit.until = Math.max(hit.until, at + holdMs); hit.whole ||= whole }
      else marks.push({ walnut, at, until: at + holdMs, whole })
    },
    /** A leader of `walnut` takes calls again (leaderTakesCalls, its handover over too): its next drop is judged on its own. */
    clear(walnut: string): void {
      notOver(walnut)
      for (let i = marks.length - 1; i >= 0; i--) if (o.sameWalnut(marks[i].walnut, walnut)) marks.splice(i, 1)
    },
    /** When the leader of the call's Walnut (`home`) last said it stops, while that is within the window. */
    latest(home: string | undefined, now: number): number | undefined {
      prune(now)
      if (!home) return undefined
      return marks.find((m) => o.sameWalnut(m.walnut, home))?.at
    },
    /** Until when the calls of `home`'s Walnut are held, while a mark of it runs. */
    until(home: string | undefined, now: number): number | undefined {
      prune(now)
      if (!home) return undefined
      return marks.find((m) => o.sameWalnut(m.walnut, home))?.until
    },
    /**
     * Until when the run of `home`'s leader that was announced is waited for (a notice, or this daemon's own
     * restart under a linked leader); undefined: none was. A drop nobody announced is no such word.
     */
    announcedUntil(home: string | undefined, now: number): number | undefined {
      prune(now)
      const m = home ? marks.find((x) => x.whole && o.sameWalnut(x.walnut, home)) : undefined
      return m?.until
    },
    /** The leader of `home`'s Walnut announced a restart, its time is over, and none took calls since. */
    announcedOver(home: string | undefined, now: number): boolean {
      prune(now)
      return !!home && !marks.some((m) => m.whole && o.sameWalnut(m.walnut, home)) && over.some((w) => o.sameWalnut(w, home))
    },
    /**
     * The Walnuts marked for the window now (a stopping daemon hands them on: leaderLinksText). One
     * marked only for a grace is left out: the next daemon would hold it for the whole window.
     */
    walnuts(now: number): string[] {
      prune(now)
      return marks.filter((m) => m.whole).map((m) => m.walnut)
    },
    size: () => marks.length,
  }
}
