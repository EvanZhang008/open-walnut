/**
 * An agent's holding outside the agent window that no agent used for IDLE_MS is let go where it is
 * (2026-12-15, the user: "why the walnut show in every page, it shodl be in a group tag or specific
 * page htatar e monotor right?"). Walnut's own tidy (browser-tab-tidy.ts) runs only while this
 * browser answers the server, and keeps a task's tabs while it reads Needs you: a task's tab left
 * in a window that became the person's then wore the agent's pill for a day, and the tabs he opened
 * from it with it (agent-opened.ts now adopts only during a step).
 *
 *   - Only outside the agent window: what is in it is Walnut's tidy's (and this extension's, agent-tidy.ts).
 *   - Never the person's own tab (handed or taken), nor one they drive (Take over), nor one a step runs in.
 *   - Let go as the page's Stop does: the tab stays open where it is, only the holding and its pill go.
 *   - Only in a normal window: an agent's popup window (minimized, agent-popups.ts) is no window
 *     of the person's, and its tab stays held for Walnut's tidy to close.
 *   - A holding from before `usedAt` was kept (an older extension, a reload) starts its clock when first seen.
 *
 * It also lets go a task's tab the server keeps for a task that reads Needs you, once it sits
 * unused in the person's window: a page left for them stays open there, without the agent's pill.
 */
import { ext } from './ext'
import { agentTabs, agentWindowId, mark, personsTab, stepLive, usedNow, type AgentTab } from './agent-shared'
import { forgetAgentMade } from './agent-tidy'
import { stopRecording } from './agent-net'

export const IDLE_MS = 30 * 60_000

/** Not in use: no live step, not the person's own tab or one they drive, unused for IDLE_MS. */
const idle = (id: number, rec: AgentTab, now: number) =>
  !personsTab(rec) && rec.driving === undefined && !stepLive(id, now) && rec.usedAt !== undefined && now - Math.max(rec.usedAt, usedNow(id)) >= IDLE_MS

/** What goes with a holding let go here: its pill and its recording; the tab is the person's now, never tidied away. */
async function letIdleGo(tabId: number): Promise<void> {
  await mark(tabId, false); await forgetAgentMade(tabId); await stopRecording(tabId)
}

/** One pass (the agent alarm, twice a minute): the tabs let go. */
export async function releaseIdle(release: (tabId: number) => Promise<void> = letIdleGo, now = Date.now()): Promise<number[]> {
  let win: number | undefined
  // Not known which window is the agent's (a read failed): no pass, never one that takes the agent window's tabs.
  try { win = await agentWindowId() } catch { return [] }
  // No agent window known (none yet, or Chrome could not read it just now: ownAgentWindow says none then): no pass either.
  if (win === undefined) return []
  const out: number[] = []
  for (const id of await agentTabs.keys()) {
    const rec = await agentTabs.get(id)
    if (!rec) continue
    if (rec.usedAt === undefined) { await agentTabs.update(id, (r) => (r.usedAt === undefined ? { ...r, usedAt: now } : r)); continue }
    if (!idle(id, rec, now)) continue
    const tab = await ext.tabs.get(id).catch(() => null)
    if (!tab || tab.windowId === undefined || tab.windowId === win) continue
    const w = await ext.windows.get(tab.windowId).catch(() => null) as { type?: string } | null
    if (!w || (w.type !== undefined && w.type !== 'normal')) continue
    // Decided again inside the write: a step that began meanwhile, or a new holding, keeps it.
    if (!(await agentTabs.deleteIf(id, (cur) => cur.grant === rec.grant && idle(id, cur, now)))) continue
    await release(id).catch(() => undefined)
    out.push(id)
  }
  return out
}
