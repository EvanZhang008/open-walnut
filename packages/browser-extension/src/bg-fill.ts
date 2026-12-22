/**
 * Sending what was picked into the page: a login, a one-time code, a card or an address, only
 * to the top page and frames on its site (login-pick.ts frameOnSite: its registrable domain, its scheme), each
 * told its own origin, which it checks against its own (content.ts fillsHere); and what follows a
 * login fill: the item is marked used, remembered for its code page, and its one-time code is
 * copied (a Settings switch, on by default, as Bitwarden does).
 */
import { ext } from './ext'
import { api } from './walnut-api'
import type { VaultItem } from '../../../src/core/vault/types'
import { getSettings } from './settings'
import { copyText } from './bg-clipboard'
import { originOf, stores } from './bg-vault'
import { frameOnSite } from './login-pick'
import { matchItem } from '../../../src/core/vault/url-match'
import { reachPage, sleep } from './page-reach'

/**
 * The tab's frames with a login form, as their scripts told it. None known: a tab older than the
 * extension has no page script yet, so it is put in; and a script that was there all along told of
 * its form once, before the background's memory was cleared or in a message that was lost, so every
 * frame says it again. Their word comes a little later: waited for.
 */
async function loginFrames(tabId: number): Promise<Record<string, { origin: string; url?: string }>> {
  const known = async () => (await stores.frames.get(tabId)) ?? {}
  let all = await known()
  if (Object.keys(all).length || !(await reachPage(tabId, false)).ok) return all
  void Promise.resolve(ext.tabs.sendMessage(tabId, { type: 'report-login' })).catch(() => undefined)
  for (let i = 0; i < 10 && !Object.keys(all).length; i++) { await sleep(200); all = await known() }
  return all
}

/**
 * Send a login to fill: to `frameId` alone (the menu's frame, whose page is `expected`, matched
 * against that page by the caller), else to the tab's frames that registered a login form, top
 * frame first (then `expected` is the top page, the one the login was matched against). Without a
 * frame named, a frame of another origin gets the login only when the item's own sites take that
 * frame's page too (`urls`, matchItem: tier 1): matched for the top page, a login saved for one
 * host never goes into a frame of a sibling host. No `urls` (an agent's fill_login): only the top
 * page's own origin. The tab is read again right before, and every frame checks the origin it is
 * told against its own.
 */
export async function fillFrames(tabId: number, frameId: number | undefined, creds: { username?: string; password?: string; totp?: string }, mode: 'login' | 'totp', expected: string, urls?: readonly string[]): Promise<boolean> {
  const tab = await ext.tabs.get(tabId).catch(() => undefined)
  const top = tab?.url ?? ''
  const fill = { type: 'fill', mode, ...creds }
  if (frameId !== undefined) {
    // The menu's frame: the page it opened on must still be on the tab's site.
    if (!frameOnSite(expected, top)) return false
    const r = await ext.tabs.sendMessage(tabId, { ...fill, origin: originOf(expected) }, { frameId }).catch(() => null)
    return r?.filled === true
  }
  const origin = originOf(top)
  if (!origin || origin !== originOf(expected)) return false
  const targets = Object.entries(await loginFrames(tabId))
    .filter(([, f]) => f.origin === origin || (!!urls && !!f.url && frameOnSite(f.url, top) && !!matchItem(urls, f.url)))
    .map(([id, f]) => ({ id: Number(id), origin: f.origin }))
    .sort((a, b) => a.id - b.id)
  for (const t of targets) {
    const r = await ext.tabs.sendMessage(tabId, { ...fill, origin: t.origin }, { frameId: t.id }).catch(() => null)
    if (r?.filled) return true
  }
  return false
}

/**
 * Why a fill the person asked for in the popup filled nothing. In Safari an update of the extension
 * (each update of the Mac app) cuts it off from every page already open (page-reach.ts): only a new
 * load of the page mends that, and the page may hold what the person typed, so they are asked.
 */
export async function whyNotFilled(tabId: number, noForm: string): Promise<string> {
  const r = await reachPage(tabId, false, { deadlineMs: 3000 })
  // (A page only busy may hold what the person typed: no word of a reload.)
  return !r.ok && r.why === 'no_script' && !r.busy ? 'Walnut cannot reach this page. Reload the page, then fill again.' : noForm
}

/** Where a tab's sign-in is: the top page (no frame named), unless it has no login form and a frame on its site has one. */
export async function signInFrame(tabId: number, top: string): Promise<{ frameId?: number; page: string }> {
  const all = await loginFrames(tabId)
  if (all['0']) return { page: top }
  const framed = Object.entries(all)
    .map(([id, f]) => ({ id: Number(id), url: f.url ?? '' }))
    .filter((f) => f.id !== 0 && f.url && frameOnSite(f.url, top))
    .sort((a, b) => a.id - b.id)[0]
  return framed ? { frameId: framed.id, page: framed.url } : { page: top }
}

/** A card or address into the menu's frame (or the top frame), whose page is `expected`, on the tab's site. */
export async function fillWalletFrame(tabId: number, frameId: number, values: Record<string, string>, kind: string, expected: string): Promise<boolean> {
  const tab = await ext.tabs.get(tabId).catch(() => undefined)
  if (!frameOnSite(expected, tab?.url ?? '')) return false
  const send = () => ext.tabs.sendMessage(tabId, { type: 'fill-wallet', origin: originOf(expected), kind, values }, { frameId }).catch(() => null)
  // No answer at all: a tab older than the extension has no page script yet. Put it in, and ask once more.
  const r = await send() ?? ((await reachPage(tabId, false)).ok ? await send() : null)
  return r?.filled === true
}

/** The menu or save bar is still on screen as Walnut drew it (content.ts tampered()); else it is closed. */
export async function stillShown(tabId: number, frameId: number, which: 'menu' | 'bar'): Promise<boolean> {
  const r = await ext.tabs.sendMessage(tabId, { type: 'check-shown', which }, { frameId }).catch(() => null)
  return r?.ok === true
}
export const COVERED = { ok: false, error: 'Something on the page covers Walnut, so it did nothing.' }

export function credsOf(item: VaultItem): { username?: string; password?: string } {
  return { ...(item.username ? { username: item.username } : {}), ...(item.password ? { password: item.password } : {}) }
}

export async function toastIn(tabId: number, frameId: number, text: string): Promise<void> {
  await ext.tabs.sendMessage(tabId, { type: 'toast', text }, { frameId }).catch(() => undefined)
}

/**
 * A login was filled on a tab. `code` comes back when its code should be copied but the
 * background has no clipboard here (no offscreen document): the page that asked, which has the
 * person's click, copies it then.
 */
export async function afterLoginFill(tabId: number, frameId: number | undefined, item: VaultItem, url: string): Promise<{ code?: string }> {
  void api.used(item.id)
  await stores.lastLogin.set(tabId, { itemId: item.id, url, hasTotp: !!item.totp, at: Date.now() })
  if (!item.totp || !(await getSettings()).copyTotp) return {}
  const code = await api.totp(item.id).then((t) => t.code, () => '')
  if (!code) return {}
  if (await copyText(code)) { await toastIn(tabId, frameId ?? 0, 'Code copied'); return {} }
  return { code }
}

/** Open the popup to unlock; where the browser refuses (no user gesture left), a small window. */
export async function openUnlock(): Promise<void> {
  try {
    if (ext.action.openPopup) {
      // The toolbar popup opens on Ask (popup-ask.html); asked to unlock from a page, it opens on
      // the vault popup's unlock screen, and the next click on the toolbar button is on Ask again.
      await ext.action.setPopup?.({ popup: 'popup.html' })
      try { await ext.action.openPopup() } finally { await ext.action.setPopup?.({ popup: 'popup-ask.html' })?.catch(() => undefined) }
      return
    }
  } catch { /* falls through */ }
  await ext.windows.create({ url: ext.runtime.getURL('popup.html?window=1'), type: 'popup', width: 380, height: 560, focused: true })
}
