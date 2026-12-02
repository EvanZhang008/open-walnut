/**
 * The lease of the plugins a leader placed on this machine whose handover must never overlap (replica/plugin-backends.ts
 * loads them; plugins/backend-handover-gate.ts is the leader's side of the rule): once the leader has not been heard for
 * INSTALLED_PLUGIN_LEASE_MS, on whichever of the monotonic and wall clocks shows more, they stop here by themselves, since
 * the leader runs them elsewhere after its own wait. Heard again, one starts again only on the leader's word given now:
 *
 *   lease out ──► held stopped ──► leader heard again ──► placement ask ──► yes: loads at the next look
 *                                                                       ├─► no: stays stopped (asked again while named)
 *                                                                       └─► no such ask (an older leader): RELINK_SETTLE_MS
 *                                                                           after the first view taken since, as before,
 *                                                                           once a second "no such ask" came at least
 *                                                                           PLACEMENT_ASK_EVERY_MS after the first
 *
 * never from the spec the daemon kept from before the cut (the leader may run the plugin itself since), and never on a
 * timer while the leader can be asked. Nor in a process that has not asked: while the leader can be asked, each of them
 * the spec names is held until the leader said yes to it in this process, since the spec a server reads at its start (or
 * at its first view, which may come after its first look) may be from before a cut the leader has since acted on (review
 * rounds 1 and 2, finding 1). A yes is spent once the spec drops the plugin. The lease counts from the leader's last word
 * as the daemon's view says it, also in a server that starts while the leader is away (never from that start); with no
 * such word (the daemon itself started since: a machine restart) nothing the lease stops loads before the leader is heard
 * once.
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
  /**
   * The placement ask in flight, when each plugin was last asked about (monotonic), and whether this leader has no such ask:
   * decided only by a second answer saying so, asked at least PLACEMENT_ASK_EVERY_MS after the first with no other answer
   * between (`cannotSayAt`: when the first was asked), since a leader that has just started answers so too until its ask is
   * set up. It holds until the settle it starts lets the held plugins load (or the lease is out): the next hold asks again.
   */
  let asking: Promise<void> | null = null
  const askedAt = new Map<string, number>()
  let leaderCannotSay = false
  let cannotSayAt: number | null = null
  /** The ones the leader said it places here, in this process since the lease was last out, while the spec names them. */
  const said = new Set<string>()
  /** Looks that found the lease out: an answer asked before one of them is not the leader's word after the link came back. */
  let cuts = 0
  let ended = false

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
   * Ask the leader whether it places each of `ids` on this machine now, one round at a time and each at most every
   * PLACEMENT_ASK_EVERY_MS (one never asked is asked at once): a yes lets that one load at the next look; a no keeps it
   * stopped (the leader runs it itself, or another machine does, until a later pick or a try again names it here); no
   * answer asks again later.
   */
  function askLeader(ids: string[]): void {
    const now = clock()
    const due = ids.filter((id) => now - (askedAt.get(id) ?? -Infinity) >= PLACEMENT_ASK_EVERY_MS)
    if (asking || due.length === 0) return
    for (const id of due) askedAt.set(id, now)
    const at = cuts
    let moved = false
    asking = (async () => {
      for (const id of due) {
        const placed = await deps.askPlaced!(id)
        // The lease ran out again since the ask began: what the leader said then is not its word now.
        if (at !== cuts || ended) return
        if (placed === null) {
          cannotSayAt ??= now
          if (now - cannotSayAt < PLACEMENT_ASK_EVERY_MS) {
            deps.log('info', 'plugin backends: the leader has no placement ask yet (it may be starting); asked again later', { pluginId: id })
            return
          }
          leaderCannotSay = true
          moved = true
          deps.log('info', 'plugin backends: the leader cannot be asked where a plugin the lease stopped runs; its spec is waited for', { pluginId: id })
          return
        }
        cannotSayAt = null
        deps.log('info', placed ? 'plugin backends: the leader still places a plugin the lease stopped here; it starts again' : 'plugin backends: the leader no longer places a plugin the lease stopped here; it stays stopped', { pluginId: id })
        if (!placed) continue
        said.add(id)
        if (stopped.delete(id)) moved = true
      }
    })().catch((err) => {
      deps.log('info', 'plugin backends: the leader did not answer where a plugin the lease stopped runs; asked again later', { error: err instanceof Error ? err.message : String(err) })
    }).finally(() => { asking = null; if (moved && !ended) deps.look() })
  }

  return {
    async check({ named, stops }) {
      const out = leaseOut()
      if (out) {
        cuts += 1
        relinkedAt = null
        askedAt.clear()
        leaderCannotSay = false
        cannotSayAt = null
        said.clear()
      }
      // A yes is the leader's word on the placement the spec named then: named here again later, it is asked again.
      for (const id of said) if (!named.has(id)) said.delete(id)
      // Out, all it stops is held. Heard, while the leader can be asked, each the leader has not said yes to in this process
      // (a leader that cannot be asked settles them as after a relink; the settled ones count as its word).
      if (out || (deps.askPlaced && !leaderCannotSay)) {
        const hold = [...await stops()].filter((id) => out || !said.has(id))
        if (hold.length > 0 && stopped.size === 0) leasedAtView = deps.viewSeq?.() ?? 0
        for (const id of hold) stopped.add(id)
      }
      if (!out && stopped.size > 0) {
        if (deps.askPlaced && !leaderCannotSay) {
          // Only the leader's yes, asked now that it is heard again, starts one again (the spec named it before the cut too).
          if (deps.linked?.() ?? true) askLeader([...stopped].filter((id) => named.has(id)))
        } else if (!deps.viewSeq) stopped.clear()
        else if (deps.viewSeq() > leasedAtView) {
          relinkedAt ??= clock()
          if (clock() - relinkedAt >= RELINK_SETTLE_MS) {
            for (const id of stopped) said.add(id)
            stopped.clear()
            relinkedAt = null
            leaderCannotSay = false
            cannotSayAt = null
          }
        }
      }
      return out
    },
    allows: (id) => !stopped.has(id),
    stop() { ended = true },
  }
}
