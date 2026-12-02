/**
 * The lease of the plugins a leader placed on this machine whose handover must never overlap (replica/plugin-backends.ts
 * loads them; plugins/backend-handover-gate.ts is the leader's side of the rule): once the leader has not been heard for
 * INSTALLED_PLUGIN_LEASE_MS, on whichever of the monotonic and wall clocks shows more, they stop here by themselves, since
 * the leader runs them elsewhere after its own wait. Heard again, one starts again only on the leader's word given now:
 *
 *   lease out ──► held stopped ──► leader heard again ──► placement ask ──► yes: loads at the next look
 *                                                                       ├─► no: stays stopped (asked again while named)
 *                                                                       └─► no such ask (an older leader): RELINK_SETTLE_MS
 *                                                                           after the first view taken since, as before
 *
 * never from the spec the daemon kept from before the cut (the leader may run the plugin itself since), and never on a
 * timer while the leader can be asked. A process's first look holds them the same way and asks: a server that starts
 * again after the heal finds the leader heard just now and a spec from before the cut (review round 1, finding 1). The lease counts from the leader's last word as the daemon's view says it, also
 * in a server that starts while the leader is away (never from that start); with no such word (the daemon itself started
 * since: a machine restart) nothing the lease stops loads before the leader is heard once.
 */
import { INSTALLED_PLUGIN_LEASE_MS, PLACEMENT_ASK_EVERY_MS, RELINK_SETTLE_MS } from '../lib/plugin-backend-names.js'

export interface PluginLeaseDeps {
  /** Whether the leader was heard lately (replica/leader-lease.ts heard). Absent: always heard. */
  linked?(): boolean
  /** The wall time (ms) the leader last spoke, by the daemon's view (replica/leader-lease.ts heardAt). Absent: the look's time. */
  heardAt?(): number | null
  /** The placement ask (HostPluginBackendsDeps.askPlaced). */
  askPlaced?(pluginId: string): Promise<boolean | null>
  /** Views taken while the leader was heard, ever (HostPluginBackendsDeps.viewSeq): the settle rule of a leader that cannot be asked. */
  viewSeq?(): number
  clock(): number
  wall(): number
  log(level: 'info' | 'warn', msg: string, data?: Record<string, unknown>): void
  /** Look again (an answer let a plugin start). */
  look(): void
}

export interface PluginLease {
  /**
   * One look: whether the lease is out now. Out, `stops` (what the lease stops here: the plugins the person installed and
   * the ones the spec names leased) are held stopped; heard again, the leader is asked about those of them `named` names.
   */
  check(o: { named: ReadonlySet<string>; stops(): Promise<ReadonlySet<string>> }): Promise<boolean>
  /** Whether `id` may load now (the lease does not hold it stopped). */
  allows(id: string): boolean
  stop(): void
}

export function createPluginLease(deps: PluginLeaseDeps): PluginLease {
  const { clock, wall } = deps
  /** When the leader last spoke, on both clocks; null while this process has neither heard it nor read when it last spoke. */
  let heardAt: { mono: number; wall: number } | null = null
  /** The ones the lease stopped, kept while the link stays down (a look must not load them again). */
  const stopped = new Set<string>()
  /** The view count when the lease stopped them: a spec taken after that is the leader's current word (an older leader). */
  let leasedAtView = 0
  /** When the leader was first heard again after a lease stopped plugins (the settle runs from it: a leader that cannot be asked). */
  let relinkedAt: number | null = null
  /** The placement ask in flight, when the last one began (monotonic), and whether this relink's leader has no such ask. */
  let asking: Promise<void> | null = null
  let askedAt = -Infinity
  let leaderCannotSay = false
  /** Looks that found the lease out: an answer asked before one of them is not the leader's word after the link came back. */
  let cuts = 0
  let ended = false
  /**
   * No look yet in this process. A server that starts (again) loads from the spec its daemon kept, which may be from before
   * a cut the leader has since acted on, even when the daemon heard the leader just now: so it asks before it loads one.
   */
  let fresh = true

  /** Whether the link to the leader has been down for the lease, on whichever clock shows more. */
  function leaseOut(): boolean {
    const said = deps.heardAt?.() ?? null
    if (deps.linked?.() ?? true) {
      // From the leader's real last word when the view says it (never later than now); else from this look.
      const lastWall = said !== null && said <= wall() ? said : wall()
      const candidate = { mono: clock() - (wall() - lastWall), wall: lastWall }
      if (!heardAt || candidate.wall >= heardAt.wall || deps.heardAt === undefined) heardAt = candidate
      return false
    }
    // Not heard now: from the leader's last word as the daemon's view says it, also in a process that never heard it
    // itself (a server that starts while the leader is away), never from this process's own start.
    if (said !== null && said <= wall() && (!heardAt || said > heardAt.wall)) heardAt = { mono: clock() - (wall() - said), wall: said }
    // Neither heard nor read: nothing the lease stops loads before the leader is heard once.
    if (!heardAt) return true
    return Math.max(clock() - heardAt.mono, wall() - heardAt.wall) > INSTALLED_PLUGIN_LEASE_MS
  }

  /**
   * Ask the leader whether it places each of `ids` on this machine now, one round at a time and at most every
   * PLACEMENT_ASK_EVERY_MS: a yes lets that one load at the next look; a no keeps it stopped (the leader runs it itself,
   * or another machine does, until a later pick or a try again names it here); no answer asks again later.
   */
  function askLeader(ids: string[]): void {
    if (asking || ids.length === 0 || clock() - askedAt < PLACEMENT_ASK_EVERY_MS) return
    askedAt = clock()
    const at = cuts
    let moved = false
    asking = (async () => {
      for (const id of ids) {
        const placed = await deps.askPlaced!(id)
        // The lease ran out again since the ask began: what the leader said then is not its word now.
        if (at !== cuts || ended) return
        if (placed === null) {
          leaderCannotSay = true
          moved = true
          deps.log('info', 'plugin backends: the leader cannot be asked where a plugin the lease stopped runs; its spec is waited for', { pluginId: id })
          return
        }
        deps.log('info', placed ? 'plugin backends: the leader still places a plugin the lease stopped here; it starts again' : 'plugin backends: the leader no longer places a plugin the lease stopped here; it stays stopped', { pluginId: id })
        if (placed && stopped.delete(id)) moved = true
      }
    })().catch((err) => {
      deps.log('info', 'plugin backends: the leader did not answer where a plugin the lease stopped runs; asked again later', { error: err instanceof Error ? err.message : String(err) })
    }).finally(() => { asking = null; if (moved && !ended) deps.look() })
  }

  return {
    async check({ named, stops }) {
      const out = leaseOut()
      // The first look of a process holds what the lease stops as a lease that ran out would, wherever the ask is wired (a
      // leader that cannot be asked then settles as after a relink).
      const first = fresh && !!deps.askPlaced
      fresh = false
      if (out || first) {
        if (out) {
          cuts += 1
          relinkedAt = null
          askedAt = -Infinity
          leaderCannotSay = false
        }
        if (stopped.size === 0) leasedAtView = deps.viewSeq?.() ?? 0
        for (const id of await stops()) stopped.add(id)
      }
      if (!out && stopped.size > 0) {
        if (deps.askPlaced && !leaderCannotSay) {
          // Only the leader's yes, asked now that it is heard again, starts one again (the spec named it before the cut too).
          if (deps.linked?.() ?? true) askLeader([...stopped].filter((id) => named.has(id)))
        } else if (!deps.viewSeq) stopped.clear()
        else if (deps.viewSeq() > leasedAtView) {
          relinkedAt ??= clock()
          if (clock() - relinkedAt >= RELINK_SETTLE_MS) { stopped.clear(); relinkedAt = null }
        }
      }
      return out
    },
    allows: (id) => !stopped.has(id),
    stop() { ended = true },
  }
}
