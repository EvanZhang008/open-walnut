/**
 * A passkey request in a tab an agent holds waits for the person (agent-passkey-page.ts says why).
 * Here: putting the watch into the tab's pages (before each step, and as each page starts
 * loading), turning it off when the tab is let go or the person takes it, and letting the held
 * requests go to the browser as the person takes the tab over. The page's ask is answered in
 * agent-takeover.ts (pagePasskey).
 */
import { more } from './agent-api'
import { ext, isFirefox } from './ext'
import { WATCH_NOTE, inBridge, inPage, offInPage } from './agent-passkey-page'
import { call } from './walnut-api'

/** While the tab is an agent's: until a take-over or the agent lets it go. */
const AGENTS_TAB = Number.MAX_SAFE_INTEGER
/** How long the page gets: a page held by a dialog or a busy script never holds the step. */
const PATCH_MS = 1500
/**
 * The tab's note is left only where an early script reads it: the manifest's early script is the
 * Chrome build's alone (scripts/build-extension.mjs), so elsewhere no page gets a key nobody reads.
 */
const NOTE: [string] | [] = isFirefox ? [] : [WATCH_NOTE]

/**
 * The watch goes in as a page starts loading or as the agent opens the tab, for this task; with
 * none, before a step.
 */
export type WatchFrom = { at: 'load' | 'open'; owner: string }

/** Since when this worker puts the watch into each tab's pages (until the tab is let go or taken). */
const watching = new Map<number, number>()

/**
 * The page's scripts had begun before the watch was in: a passkey it asked for in that moment was
 * not held, and nothing shows it. Walnut keeps the record (POST /browser/passkey-watch). `owner`,
 * `url`: as the browser has them; Walnut may not have read the answer of the tab's `open` yet.
 * `unheld`: no "could have": the hold was in and a request went to the browser unheld, `ms` after
 * the document's first bytes.
 */
async function tellLate(tabId: number, from: WatchFrom | undefined, ms: number, unheld: boolean): Promise<void> {
  const url = await ext.tabs.get(tabId).then((t) => t?.url, () => undefined)
  await call('POST', '/browser/passkey-watch', { tab: tabId, late: true, at: from?.at ?? 'step', ms, ...(unheld ? { unheld: true } : {}), ...(from ? { owner: from.owner } : {}), ...(url ? { url } : {}) }, { noSession: true, quiet: true, timeoutMs: 5000 })
}

/**
 * The tab's pages (every frame) ask the extension before a passkey request, from now until they
 * load again. The top frame also gets the tab's note (WATCH_NOTE): the next page of this origin in
 * this tab holds from before its own scripts (page-open-early.ts), and this watch then takes that
 * hold over.
 */
export async function watchPasskeys(tabId: number, from?: WatchFrom): Promise<boolean> {
  const s = more.scripting
  if (!s) return false
  const since = watching.get(tabId) ?? Date.now()
  watching.set(tabId, since)
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const both = async () => {
      // The relay first: a page's request never asks before it can be heard.
      const relay = await s.executeScript({ target: { tabId, allFrames: true }, func: inBridge, injectImmediately: true }).then((rs) => rs.some((r) => r.frameId === 0 && r.result === true), () => false)
      if (!relay) return false
      const top = await s.executeScript({ target: { tabId, allFrames: true }, world: 'MAIN', func: inPage, args: [AGENTS_TAB, ...NOTE] as [number, string?], injectImmediately: true }).then((rs) => rs.find((r) => r.frameId === 0)?.result, () => false)
      const late = typeof top === 'object' && top !== null ? Number((top as { lateMs?: unknown }).lateMs) : undefined
      // The hold was in and a request still went to the browser unheld: told whenever it happens.
      const unheld = typeof top === 'object' && top !== null && (top as { unheld?: unknown }).unheld === true
      // Told for a load or an open. Before a step, only for a document that began while the tab
      // was watched already (the watch of its load missed it): a page that was there before the
      // agent had the tab says nothing.
      if (late !== undefined && (from || unheld || Date.now() - late > since)) void tellLate(tabId, from, late, unheld).catch(() => undefined)
      return top === true || late !== undefined
    }
    return await Promise.race([both(), new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), PATCH_MS) })])
  } finally {
    clearTimeout(timer)
  }
}

/** The tab is no agent's now, or the person has it: its pages' passkey requests are the browser's own again. Pages without the watch are left alone. */
export async function passkeysOff(tabId: number): Promise<void> {
  watching.delete(tabId)
  let timer: ReturnType<typeof setTimeout> | undefined
  // The tab's note for the early hold goes with the watch: the next page of this origin here is the person's.
  const told = more.scripting?.executeScript({ target: { tabId, allFrames: true }, world: 'MAIN', func: offInPage, args: NOTE }).catch(() => undefined)
  // A page held by a dialog or a busy script never holds a take-over or a release.
  await Promise.race([told, new Promise((r) => { timer = setTimeout(r, PATCH_MS) })]).finally(() => clearTimeout(timer))
}

/** The person has the tab in front of them now: every passkey request held in it goes to the browser, whose prompt shows. */
export function releasePasskeys(tabId: number): void {
  void Promise.resolve().then(() => ext.tabs.sendMessage(tabId, { type: 'agent-passkey-go' })).catch(() => undefined)
}
