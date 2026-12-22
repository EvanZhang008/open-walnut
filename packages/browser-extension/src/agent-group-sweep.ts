/**
 * Task groups never pile up (2026-11-29, the user: "can we make sure the tag is cleaned after used?
 * have some kind of ttl? ... or if not even opened let's close them clean them"). Chrome keeps every
 * tab group as a saved group once its window closes or its last tab is closed while still grouped,
 * and an extension cannot reach a saved group that is no longer open (chrome.tabGroups sees only
 * open groups). So a group must end while it is still open: its tabs leave it first.
 *
 * Twice a minute (the agent alarm) and when the background starts, every open group Walnut made is
 * checked:
 *   - `walnut-<task>` (agent-groups.ts): once no agent has held any of its tabs for SWEEP_GRACE_MS
 *     (a reload's holdings come back first, agent-keep.ts), it ends: every tab leaves the group,
 *     and stays open. The tabs close on their own clocks: a task's tabs when the task is done or
 *     leaves them unused (browser-tab-tidy.ts on the server), a tab the extension opened that no
 *     agent holds after LEFT_MS (agent-tidy.ts), each out of its group first (tab-close.ts). This
 *     sweep ends the groups those leave behind (a browser restart, an extension reload, a window
 *     given up, a tab the person took), and never closes a tab itself.
 *   - a `walnut-<task>` group whose tabs are still held but quiet: no step of any of their tasks for
 *     QUIET_END_MS, none running now and none watched (2026-11-30: a sign-in tab handed to the
 *     person sat held in its group for an hour and was closed there, so Chrome kept the group). It
 *     ends the same way; a tab the person handed over from a window of theirs goes back where it
 *     was (agent-groups-person.ts). The task's next step in a tab the sweep took out puts it back
 *     in its group (regroupQuietTab); a tab the person dragged out stays where they put it.
 *   - `Walnut` in orange: the groups of the browser relay retired on 2026-11-17. Ungrouped only:
 *     the relay put the person's own tabs in them too, so none is closed.
 * Never a group the person made: only these two titles.
 */
import { ext, type Tab } from './ext'
import { groupBusy, inGroupChain, isRelayGroup, isTaskGroup, lastTaskStep, type GroupApi } from './agent-groups'
import { restorePersonTabNow } from './agent-groups-person'
import { agentTabs, groupHeldTab } from './agent-shared'
import { keptReady } from './agent-keep'

/** A group with no held tab this long ends (long enough for a reload to bring its holdings back). */
export const SWEEP_GRACE_MS = 2 * 60_000
/** A group whose held tabs no agent used this long ends too (a task waiting on the person, a stalled one). */
export const QUIET_END_MS = 2 * 60_000
/** When each open task group was first seen with no held tab: storage.session, so a background that slept between alarms keeps the clock. */
const FREE_KEY = 'agentGroupFree'

type GTab = Tab & { groupId?: number }
export interface Group { id: number; title?: string; color?: string; windowId: number }

export interface SweepApi {
  tabs: {
    query(o: { groupId?: number }): Promise<GTab[]>
    ungroup?(tabIds: number | number[]): Promise<void>
  }
  tabGroups?: { query(o: Record<string, never>): Promise<Group[]> }
  windows?: { get(windowId: number): Promise<{ focused?: boolean }> }
  storage: { session: { get(k: string): Promise<Record<string, unknown>>; set(o: Record<string, unknown>): Promise<void> } }
}

export interface SweepDeps {
  /** The task that holds the tab now, if any. */
  holder: (tabId: number) => Promise<string | undefined>
  /** Whether a command of the task runs now, or the person watches its tab. */
  busy: (owner: string) => boolean
  /** When the task last took a step, as this background saw it (a step whose write has not landed yet). */
  lastStep: (owner: string) => number | undefined
  /** A tab the person handed over: back where it was; `none`: it has no such place (only ungrouped). */
  restore: (tabId: number) => Promise<'restored' | 'none' | 'refused'>
}

export interface SweepResult { ended: number[]; ungrouped: number[]; refused: number[] }

export async function sweepGroups(api: SweepApi, deps: SweepDeps, now = Date.now()): Promise<SweepResult> {
  const out: SweepResult = { ended: [], ungrouped: [], refused: [] }
  if (!api.tabGroups || !api.tabs.ungroup) return out
  const groups = await api.tabGroups.query({}).catch(() => [] as Group[])
  const kept = ((await api.storage.session.get(FREE_KEY).catch(() => ({} as Record<string, unknown>)))[FREE_KEY] ?? {}) as Record<string, number>
  const free: Record<string, number> = {}
  const used = ((await api.storage.session.get('agentGroupUsed').catch(() => ({} as Record<string, unknown>))).agentGroupUsed ?? {}) as Record<string, number>
  // Written by noteGroupUse (agent-groups.ts GROUP_USED_KEY) after every step of a task's.
  let usedChanged = false
  const quietOut: Record<string, string> = {}
  for (const g of groups) {
    const relay = isRelayGroup(g)
    if (!relay && !isTaskGroup(g)) continue
    const members = (await api.tabs.query({ groupId: g.id }).catch(() => [] as GTab[])).filter((t) => t.id !== undefined && t.groupId === g.id)
    if (!members.length) continue
    if (!relay) {
      const owners = new Set<string>()
      for (const t of members) { const o = await deps.holder(t.id!); if (o) owners.add(o) }
      if (owners.size) {
        // Held: it ends only once every task holding it has been quiet for QUIET_END_MS.
        let quiet = true
        for (const o of owners) {
          if (deps.busy(o)) { quiet = false; continue }
          // Never seen used (a background that started after the last step): its clock starts now.
          const seen = [used[o], deps.lastStep(o)].filter((x): x is number => typeof x === 'number')
          if (!seen.length) { used[o] = now; usedChanged = true; quiet = false; continue }
          const step = Math.max(...seen)
          if (now - step < QUIET_END_MS) quiet = false
        }
        if (!quiet) continue
      } else {
        const since = kept[String(g.id)] ?? now
        if (now - since < SWEEP_GRACE_MS) { free[String(g.id)] = since; continue }
      }
    }
    out.ended.push(g.id)
    // One tab at a time: one refusal (the person dragging a tab) never keeps the others in it.
    for (const t of members) {
      const back = relay ? 'none' : await deps.restore(t.id!).catch(() => 'none' as const)
      if (back === 'refused') { out.refused.push(t.id!); continue }
      const ok = back === 'restored' || await api.tabs.ungroup(t.id!).then(() => true, () => false)
      ;(ok ? out.ungrouped : out.refused).push(t.id!)
      // A held tab of the agent window the sweep took out: the task's next step puts it back (regroupQuietTab).
      if (ok && !relay && back === 'none') { const o = await deps.holder(t.id!); if (o) quietOut[String(t.id)] = o }
    }
  }
  if (usedChanged) {
    // Merged with what is there now: a step's write (noteTaskStep) is never lost to this one.
    const fresh = ((await api.storage.session.get('agentGroupUsed').catch(() => ({} as Record<string, unknown>))).agentGroupUsed ?? {}) as Record<string, number>
    const merged = { ...fresh }
    for (const [o, at] of Object.entries(used)) if (!(o in fresh)) merged[o] = at
    await api.storage.session.set({ agentGroupUsed: merged }).catch(() => undefined)
  }
  if (Object.keys(quietOut).length) {
    const was = ((await api.storage.session.get('agentGroupQuiet').catch(() => ({} as Record<string, unknown>))).agentGroupQuiet ?? {}) as Record<string, string>
    await api.storage.session.set({ agentGroupQuiet: { ...was, ...quietOut } }).catch(() => undefined)
  }
  // Only the groups still waiting keep a clock: one that ended, closed or was held again is forgotten.
  await api.storage.session.set({ [FREE_KEY]: free }).catch(() => undefined)
  return out
}

/** One sweep of this browser (the agent alarm, and the background's start), in the line of group changes. */
export async function sweepTaskGroups(now = Date.now()): Promise<SweepResult> {
  await keptReady()
  const deps: SweepDeps = {
    holder: async (tabId) => (await agentTabs.get(tabId))?.owner,
    busy: groupBusy,
    lastStep: lastTaskStep,
    restore: (tabId) => restorePersonTabNow(ext as unknown as GroupApi, tabId),
  }
  return inGroupChain(() => sweepGroups(ext as unknown as SweepApi, deps, now), { ended: [], ungrouped: [], refused: [] })
}


/**
 * After a step in a tab the sweep took out of its group while its task was quiet: back in its
 * group (once; a tab the person dragged out was never in the list, so it stays where they put it).
 */
export async function regroupQuietTab(tabId: number): Promise<void> {
  const k = String(tabId)
  // In the line of group changes, so a sweep's write of the list (it runs there) never brings an entry back.
  const owner = await inGroupChain(async () => {
    const was = ((await ext.storage.session.get('agentGroupQuiet').catch(() => ({} as Record<string, unknown>))).agentGroupQuiet ?? {}) as Record<string, string>
    if (!(k in was)) return undefined
    const { [k]: o, ...rest } = was
    await ext.storage.session.set({ agentGroupQuiet: rest })
    return o
  }, undefined)
  if (owner === undefined) return
  const rec = await agentTabs.get(tabId)
  if (rec?.owner === owner) await groupHeldTab(tabId, rec)
}
