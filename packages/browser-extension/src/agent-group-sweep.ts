/**
 * Task groups never pile up (2026-11-29, the user: "can we make sure the tag is cleaned after used?
 * have some kind of ttl? ... or if not even opened let's close them clean them"). Chrome keeps every
 * tab group as a saved group once its window closes or its last tab is closed while still grouped,
 * and an extension cannot reach a saved group that is no longer open (chrome.tabGroups sees only
 * open groups). So a group must end while it is still open: its tabs leave it first.
 *
 * Once a minute (the agent alarm) and when the background starts, every open group Walnut made is
 * checked:
 *   - `walnut-<task>` (agent-groups.ts): once no agent has held any of its tabs for SWEEP_GRACE_MS
 *     (a reload's holdings come back first, agent-keep.ts), it ends: every tab leaves the group,
 *     and stays open. The tabs close on their own clocks: a task's tabs when the task is done or
 *     leaves them unused (browser-tab-tidy.ts on the server), a tab the extension opened that no
 *     agent holds after LEFT_MS (agent-tidy.ts), each out of its group first (tab-close.ts). This
 *     sweep ends the groups those leave behind (a browser restart, an extension reload, a window
 *     given up, a tab the person took), and never closes a tab itself.
 *   - `Walnut` in orange: the groups of the browser relay retired on 2026-11-17. Ungrouped only:
 *     the relay put the person's own tabs in them too, so none is closed.
 * Never a group the person made: only these two titles.
 */
import { ext, type Tab } from './ext'
import { inGroupChain, isRelayGroup, isTaskGroup } from './agent-groups'
import { agentTabs } from './agent-shared'
import { keptReady } from './agent-keep'

/** A group with no held tab this long ends (long enough for a reload to bring its holdings back). */
export const SWEEP_GRACE_MS = 2 * 60_000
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
  /** Whether an agent holds the tab now. */
  held: (tabId: number) => Promise<boolean>
}

export interface SweepResult { ended: number[]; ungrouped: number[]; refused: number[] }

export async function sweepGroups(api: SweepApi, deps: SweepDeps, now = Date.now()): Promise<SweepResult> {
  const out: SweepResult = { ended: [], ungrouped: [], refused: [] }
  if (!api.tabGroups || !api.tabs.ungroup) return out
  const groups = await api.tabGroups.query({}).catch(() => [] as Group[])
  const kept = ((await api.storage.session.get(FREE_KEY).catch(() => ({} as Record<string, unknown>)))[FREE_KEY] ?? {}) as Record<string, number>
  const free: Record<string, number> = {}
  for (const g of groups) {
    const relay = isRelayGroup(g)
    if (!relay && !isTaskGroup(g)) continue
    const members = (await api.tabs.query({ groupId: g.id }).catch(() => [] as GTab[])).filter((t) => t.id !== undefined && t.groupId === g.id)
    if (!members.length) continue
    if (!relay) {
      let anyHeld = false
      for (const t of members) if (await deps.held(t.id!)) { anyHeld = true; break }
      if (anyHeld) continue
      const since = kept[String(g.id)] ?? now
      if (now - since < SWEEP_GRACE_MS) { free[String(g.id)] = since; continue }
    }
    out.ended.push(g.id)
    // One tab at a time: one refusal (the person dragging a tab) never keeps the others in it.
    for (const t of members) (await api.tabs.ungroup(t.id!).then(() => true, () => false) ? out.ungrouped : out.refused).push(t.id!)
  }
  // Only the groups still waiting keep a clock: one that ended, closed or was held again is forgotten.
  await api.storage.session.set({ [FREE_KEY]: free }).catch(() => undefined)
  return out
}

/** One sweep of this browser (the agent alarm, and the background's start), in the line of group changes. */
export async function sweepTaskGroups(now = Date.now()): Promise<SweepResult> {
  await keptReady()
  return inGroupChain(() => sweepGroups(ext as unknown as SweepApi, { held: async (tabId) => !!(await agentTabs.get(tabId)) }, now), { ended: [], ungrouped: [], refused: [] })
}
