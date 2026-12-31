/**
 * Whether the person is in a browser window now: the one question behind "never under their
 * eyes" (a tab put in front, a picture, a fold, a tidy, a close). Every reader asks here.
 *
 * Chrome and Firefox: `windows.get().focused`, which is false whenever the browser is not the
 * front app.
 *
 * Safari (seen in 27.3): `focused` names Safari's main window
 * whether or not Safari is the front app, and a window made with `focused: false`, behind the
 * others, is that window from then on (no other window has the flag then). By the flag alone,
 * Walnut's agent window would read as "the person is in it" from its first tab: no agent's tab
 * could be put in front there, a picture would not show the tab it was asked for, and a tidy
 * would not close its front tab. So in Safari the
 * window's front page says it (`document.hasFocus()`: true only in the key window of the front
 * app, with the focus in the page), and the flag counts only where no page can be asked:
 *   - Walnut's own page in front (agent-window.html: nothing to read or use): not in it;
 *   - a web page that has the focus: in it; one that says it has none: not in it. So a person
 *     in the agent window with the focus in the address bar reads as away (a tab they took over
 *     is still never switched: agent-window.ts frontInWindow), and in a window of their own
 *     nothing is switched or closed on this answer (agents act there only in a tab they hold);
 *   - a page that does not answer (still loading, an error page), or any other tab (a blank or
 *     start page the person may be typing an address into): what the flag says.
 */
import type { Tab } from './ext'
import { ext, isSafari } from './ext'
import { within } from './within'

/** How long the front page has to say whether it has the focus. */
export const FOCUS_ASK_MS = 1500

type Scripting = { executeScript(o: { target: { tabId: number; frameIds?: number[] }; func: () => unknown }): Promise<Array<{ result?: unknown }>> }

export interface PersonInApi {
  windows: { get(windowId: number): Promise<{ focused?: boolean }> }
  tabs?: {
    query?(q: { active?: boolean; windowId?: number }): Promise<Tab[]>
    sendMessage?(tabId: number, msg: unknown, o?: { frameId?: number }): Promise<unknown>
  }
  scripting?: Scripting
  runtime?: { getURL?(path: string): string }
}

/** `ask`, or undefined when it fails or takes longer than FOCUS_ASK_MS. */
const soon = <T>(ask: () => Promise<T> | T | undefined): Promise<T | undefined> => within(Promise.resolve().then(ask), FOCUS_ASK_MS, undefined)

/**
 * Whether a tab's top document has the focus, or undefined when it cannot be asked. The page's
 * own script first (content.ts `agent-check`); a page that has none yet (still loading: the
 * script comes at document idle) is asked through the scripting API.
 */
async function pageHasFocus(api: PersonInApi, tabId: number): Promise<boolean | undefined> {
  const said = await soon(() => api.tabs?.sendMessage?.(tabId, { type: 'agent-check' }, { frameId: 0 })) as { ok?: boolean; focus?: unknown } | undefined
  if (said?.ok === true && typeof said.focus === 'boolean') return said.focus
  const got = await within(Promise.resolve().then(() => api.scripting?.executeScript({ target: { tabId, frameIds: [0] }, func: () => document.hasFocus() })), FOCUS_ASK_MS, undefined)
  const r = Array.isArray(got) ? got[0]?.result : undefined
  return typeof r === 'boolean' ? r : undefined
}

export async function personIn(windowId: number | undefined, api: PersonInApi = ext as unknown as PersonInApi, safari = isSafari): Promise<boolean> {
  if (windowId === undefined) return false
  const w = await api.windows.get(windowId).catch(() => null)
  if (!w) return false
  const flag = w.focused === true
  if (!safari) return flag
  const front = (await Promise.resolve().then(() => api.tabs?.query?.({ active: true, windowId })).catch(() => undefined))?.[0]
  if (front?.id === undefined) return flag
  const url = front.url ?? ''
  const own = api.runtime?.getURL?.('') ?? ''
  if (own && url.startsWith(own)) return false
  if (!/^https?:\/\//i.test(url)) return flag
  return await pageHasFocus(api, front.id) ?? flag
}
