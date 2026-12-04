/**
 * The pill's Walnut button (content.ts): the person's own click goes back to the task that holds
 * the tab, in the Walnut they use.
 *
 * 1. A Walnut tab already open in this browser (this window's first): it comes forward and goes to
 *    the task through its `#open-link=` fragment, a hash change, so the page is not reloaded and a
 *    message being typed there stays.
 * 2. No such tab, and the server runs on this machine (a loopback address): the server brings the
 *    Mac app forward on the task when the machine has it (open-walnut-app.ts).
 * 3. Otherwise a new tab of Walnut on the task, in the person's window (never Walnut's agent window).
 */

import { ext, type ExtApi, type Tab } from './ext'
import { call, connection, DEFAULT_SERVER } from './walnut-api'
import { revealForPerson } from './agent-window'
import { agentTabs, agentWindowId } from './agent-shared'
import { buildOpenTargetLink, holderPath } from '../../../src/core/open-target-link'
import { isLoopbackUrl } from '../../../src/core/service-url'

export interface HolderDeps {
  api?: Pick<ExtApi, 'tabs' | 'windows'>
  server?: () => Promise<string | undefined>
  openApp?: (to: string) => Promise<boolean>
  agentWindow?: () => Promise<number | undefined>
  held?: (tabId: number) => Promise<boolean>
}

const appOpened = async (to: string): Promise<boolean> => {
  const r = await call<{ opened?: unknown }>('POST', '/browser/open-app', { to }, { noSession: true, timeoutMs: 12_000 }).catch(() => undefined)
  return r?.opened === true
}

/** Where the click went: an open Walnut tab, the Mac app, or a new tab. */
export type HolderOpened = 'tab' | 'app' | 'new-tab'

export async function openHolder(tab: Tab, owner: string | undefined, deps: HolderDeps = {}): Promise<HolderOpened> {
  const api = deps.api ?? ext
  const server = (await (deps.server ?? (async () => (await connection())?.serverUrl))()) ?? DEFAULT_SERVER
  const origin = new URL(server).origin
  const to = holderPath(owner)
  const agentWin = await (deps.agentWindow ?? agentWindowId)()
  const held = deps.held ?? (async (id: number) => !!(await agentTabs.get(id)))
  const all = await api.tabs.query({}).catch(() => [] as Tab[])
  // The person's own Walnut tabs: never this tab, nor one an agent holds or Walnut's agent window shows.
  const onWalnut: Tab[] = []
  for (const t of all) {
    let ours = false
    try { ours = new URL(t.url ?? '').origin === origin } catch { /* not a page */ }
    if (ours && t.id !== undefined && t.id !== tab.id && t.windowId !== agentWin && !(await held(t.id))) onWalnut.push(t)
  }
  const there = onWalnut.find((t) => t.windowId === tab.windowId) ?? onWalnut[0]
  if (there?.id !== undefined) {
    try {
      const base = (there.url ?? origin).split('#')[0]
      await api.tabs.update(there.id, { url: `${base}#open-link=${encodeURIComponent(buildOpenTargetLink(to))}` })
      await revealForPerson(api, there, 'walnut-tab')
      return 'tab'
    } catch { /* gone meanwhile: a new tab below */ }
  }
  if (isLoopbackUrl(server) && await (deps.openApp ?? appOpened)(to).catch(() => false)) return 'app'
  const url = `${origin}${to}`
  // Never in Walnut's agent window (it is the agents'): a window of the person's, else a new one.
  const window = tab.windowId !== agentWin ? tab.windowId : all.find((t) => t.windowId !== undefined && t.windowId !== agentWin)?.windowId
  if (window === undefined) {
    await api.windows.create({ url, focused: true })
    return 'new-tab'
  }
  // Made in the background, then brought up the one way a person's click brings a tab up.
  const made = await api.tabs.create({ url, windowId: window, active: false })
  await revealForPerson(api, made, 'walnut-tab')
  return 'new-tab'
}
