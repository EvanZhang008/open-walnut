/**
 * A passkey request in a tab an agent holds waits for the person (agent-passkey-page.ts says why).
 * Here: putting the watch into the tab's pages (before each step, and as each page starts
 * loading), turning it off when the tab is let go or the person takes it, and letting the held
 * requests go to the browser as the person takes the tab over. The page's ask is answered in
 * agent-takeover.ts (pagePasskey).
 */
import { more } from './agent-api'
import { ext } from './ext'
import { inBridge, inPage } from './agent-passkey-page'

/** While the tab is an agent's: until a take-over or the agent lets it go. */
const AGENTS_TAB = Number.MAX_SAFE_INTEGER
/** How long the page gets: a page held by a dialog or a busy script never holds the step. */
const PATCH_MS = 1500

/** The tab's pages (every frame) ask the extension before a passkey request, from now until they load again. */
export async function watchPasskeys(tabId: number): Promise<boolean> {
  const s = more.scripting
  if (!s) return false
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const both = async () => {
      // The relay first: a page's request never asks before it can be heard.
      const relay = await s.executeScript({ target: { tabId, allFrames: true }, func: inBridge, injectImmediately: true }).then((rs) => rs.some((r) => r.frameId === 0 && r.result === true), () => false)
      if (!relay) return false
      return s.executeScript({ target: { tabId, allFrames: true }, world: 'MAIN', func: inPage, args: [AGENTS_TAB] as [number], injectImmediately: true }).then((rs) => rs.some((r) => r.frameId === 0 && r.result === true), () => false)
    }
    return await Promise.race([both(), new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), PATCH_MS) })])
  } finally {
    clearTimeout(timer)
  }
}

/** The tab is no agent's now, or the person has it: its pages' passkey requests are the browser's own again. Pages without the watch are left alone. */
export async function passkeysOff(tabId: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const told = more.scripting?.executeScript({
    target: { tabId, allFrames: true }, world: 'MAIN', args: [0] as [number],
    func: (u: number) => { const w = window as unknown as Record<symbol, unknown>; if (w[Symbol.for('walnut.passkey-watch')]) w[Symbol.for('walnut.passkey-live')] = u },
  }).catch(() => undefined)
  // A page held by a dialog or a busy script never holds a take-over or a release.
  await Promise.race([told, new Promise((r) => { timer = setTimeout(r, PATCH_MS) })]).finally(() => clearTimeout(timer))
}

/** The person has the tab in front of them now: every passkey request held in it goes to the browser, whose prompt shows. */
export function releasePasskeys(tabId: number): void {
  void Promise.resolve().then(() => ext.tabs.sendMessage(tabId, { type: 'agent-passkey-go' })).catch(() => undefined)
}
