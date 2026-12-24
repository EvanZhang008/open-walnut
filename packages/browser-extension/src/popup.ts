/**
 * The toolbar popup: connect to Walnut, unlock, then the logins for the page you are on, a
 * search over the whole vault, copy, fill, and the password generator. Everything goes through
 * the background; a copied secret comes back only to be put on the clipboard by this page,
 * which has the person's click.
 */
import { ask, ext } from './ext'
import { setBusy, whileBusy } from './busy'
import { h, icon } from './dom'
import { errLine, hintLine, iconButton, popupIcon } from './popup-ui'
import { generatorView } from './popup-generator'
import { settingsView } from './popup-settings'
import { itemRow, type Item, type PopupCtx } from './popup-item'
import { findWalnut, rememberServer } from './popup-connect'
import { startClipboardPage } from './clipboard-page'
import { pageFillOn } from './settings'
import { currentView, followStorage, isCurrent, nextView, paint } from './popup-view'
import { cleanServerUrl } from './walnut-api'
import { siteForUnlock, unlockWords } from './unlock-words'
import { sendUnlock, unlockRefusal } from './unlock-send'
import { followTheme } from './panel-theme'

interface State { connected: boolean; unlocked: boolean; serverUrl?: string; device?: string }

const root = document.getElementById('root')!
/** Walnut no longer knows this extension (removed in Settings): it forgot the connection, so connect again. */
const DISCONNECTED = new Set(['not_connected', 'not_paired', 'token_refused'])
/** Walnut ended this browser's unlock: the lock screen, with its password field. */
const LOCKED = new Set(['vault_session_needed', 'vault_locked'])
const params = new URLSearchParams(location.search)
/** This view inside the side panel's Passwords tab (sidepanel.ts), for the page of one window. */
const embedded = params.get('embed') === 'panel'
/** A window of its own (the unlock window), which closes when its work is done. */
const inWindow = params.has('window') && !embedded
const panelWindow = embedded ? Number(params.get('window')) || undefined : undefined
// The side panel and a window of its own give the view their width; the toolbar popup is 360 px.
if (embedded || inWindow) document.documentElement.classList.add('wide')
// In the side panel the panel's own tab bar is the header: no second Walnut brand bar (ui.css).
if (embedded) document.documentElement.classList.add('in-panel')
const ctx: PopupCtx = { root, embedded, inWindow, panelWindow, back: () => void render() }
// Walnut's own theme, as the Ask frame last said it (panel-theme.ts); the clipboard page draws nothing.
if (!params.has('clipboard')) followTheme()
/**
 * The side panel's full Passwords view (panel-ask.ts, `view=1`): one bar of its own, Back to Ask,
 * the title and the tools in a single row, as the Tasks view's bar reads. Back is the panel's to do.
 */
const inView = embedded && params.get('view') === '1'
if (inView) document.documentElement.classList.add('in-view')
// Under the side bar (panel-rail.ts): the bar goes between the views, so the view's own Back has nothing to do.
if (inView && params.get('rail') === '1') document.documentElement.classList.add('in-rail')
const viewBack = (): HTMLElement => h('button', {
  class: 'back-btn', type: 'button', 'data-testid': 'panel-view-back',
  onclick: () => window.parent.postMessage({ walnut: 'panel-view', type: 'back' }, location.origin),
}, popupIcon('back'), h('span', {}, 'Ask'))

/**
 * The view's bar in a state that draws none of its own (locked, not connected, not set up, an
 * error): Back to Ask is there in every state (R1-2).
 */
const viewBar = (): HTMLElement => h('div', { class: 'top top-sub view-bar' }, viewBack(), h('h1', {}, openSettings ? 'Settings' : 'Passwords'))

/** Opened from the popup on Ask (its key popover's "Search all logins" or "Settings"): a Back to it. */
const fromAsk = params.get('from') === 'ask'
/** Opened on Settings (the key popover's Settings, the drawer's Settings row): its Back goes to Ask. */
const openSettings = params.get('open') === 'settings' && (inView || fromAsk)
const backToAsk = (): HTMLElement | null => fromAsk
  ? h('button', { class: 'back-btn', type: 'button', 'data-testid': 'popup-back-ask', onclick: () => { location.href = 'popup-ask.html' } }, popupIcon('back'), h('span', {}, 'Ask'))
  : null

/** This popup's window, known before any click: opening the side panel must not wait on anything. */
let windowId: number | undefined
// (The offscreen clipboard document, popup.html?clipboard=1, has no windows API.)
if (!params.has('clipboard')) void ext.windows.getCurrent().then((w) => { windowId = w.id }).catch(() => undefined)

/** Walnut in the side panel, about the page this window shows. */
function askButton(): HTMLElement | null {
  // Already in the side panel: its Ask tab is right there; opened from Ask, its Back goes there.
  if (embedded || fromAsk) return null
  const b = h('button', { class: 'btn', type: 'button', 'data-testid': 'popup-ask', title: 'A quick question about this page, in the side panel' }, 'Quick question')
  b.onclick = () => {
    if (ext.sidePanel && windowId !== undefined) void ext.sidePanel.open({ windowId }).catch(() => undefined)
    else if (ext.sidebarAction) void ext.sidebarAction.open().catch(() => undefined)
    // No side panel in this browser: the same page in a window of its own, beside this one.
    else if (windowId !== undefined) void ext.windows.create({ url: ext.runtime.getURL(`sidepanel.html?window=${windowId}`), type: 'popup', width: 420, height: 760 })
    if (!inWindow) window.close()
  }
  return b as HTMLElement
}

// ── not connected ──

function connectView(st: State): HTMLElement {
  const server = h('input', { class: 'input', id: 'server', value: st.serverUrl ?? 'http://localhost:3456', 'aria-label': 'Walnut address', spellcheck: 'false', autocomplete: 'url' }) as HTMLInputElement
  // Walnut is looked for at once; what the person types is never replaced.
  let typed = false
  const found = h('p', { class: 'found', 'data-testid': 'popup-found', role: 'status' }, 'Looking for Walnut on this computer…')
  // "Found Walnut at A" is about A: it shows only while A is the address in the field.
  let foundAt: string | null = null
  const matchFound = (): void => {
    let same = true
    if (foundAt) { try { same = cleanServerUrl(server.value) === new URL(foundAt).origin } catch { same = false } }
    found.style.visibility = same ? '' : 'hidden'
  }
  server.addEventListener('input', () => { typed = true; matchFound() })
  void findWalnut().then((at) => {
    if (!found.isConnected) return
    if (at) {
      if (!typed) server.value = at
      found.className = 'found ok'
      found.replaceChildren(popupIcon('check'), h('span', {}, `Found Walnut at ${new URL(at).host}`))
      foundAt = at
      matchFound()
    } else {
      found.className = 'found miss'
      found.textContent = 'No Walnut answered on this computer. Type the address you open Walnut at, such as https://walnut.example.com.'
      if (!typed && (document.activeElement === document.body || !document.activeElement)) { server.focus(); server.select() }
    }
  })
  const err = errLine()
  const go = h('button', { class: 'btn btn-primary btn-block', type: 'button', 'data-testid': 'popup-connect' }, 'Connect')
  go.onclick = () => void whileBusy(go, 'Connecting\u2026', async () => {
    const r = await ask({ type: 'start-connect', serverUrl: server.value })
    if (!r.ok) { err.textContent = r.error ?? ''; return }
    rememberServer(server.value)
    if (!inWindow) window.close()
  })
  const code = h('input', { class: 'input mono', id: 'code', placeholder: 'ABCD-EFGH', 'aria-label': 'Pairing code', autocomplete: 'off', spellcheck: 'false' })
  const useCode = h('button', { class: 'btn', type: 'button', style: 'margin-top:8px;width:100%' }, 'Connect with this code')
  useCode.onclick = () => void whileBusy(useCode, 'Connecting\u2026', async () => {
    const r = await ask({ type: 'pair-code', serverUrl: server.value, code: code.value })
    if (!r.ok) { err.textContent = r.error ?? ''; return }
    rememberServer(server.value)
    void render()
  })
  // Walnut first: asking about a page and agents in this browser; passwords come with it (R1-6).
  return h('div', { class: 'center' },
    h('span', { class: 'big-icon' }, icon('askBig')),
    h('h2', {}, 'Connect to Walnut'),
    h('p', {}, 'Ask a quick question about the page you are on, and let your Walnut agents work in this browser. Passwords from your vault fill here too. Walnut opens a page that connects this browser.'),
    h('label', { class: 'field-label', for: 'server', style: 'text-align:left' }, 'Walnut address'), server, found,
    h('div', { style: 'height:12px' }), go, err,
    h('details', { style: 'text-align:left' },
      h('summary', {}, 'Have a pairing code instead?'),
      h('p', { class: 'muted', style: 'font-size:12px;margin:8px 0' }, 'In Walnut: Settings, Devices, Connect a browser.'),
      code, useCode))
}

// ── locked ──

async function unlockView(st: State): Promise<HTMLElement> {
  const status = await ask<{ status: { setUp: boolean; waitMs: number; hasSecretKey: boolean; hint?: string } }>({ type: 'vault-status' })
  if (!status.ok && status.code && DISCONNECTED.has(status.code)) return connectView({ connected: false, unlocked: false, serverUrl: st.serverUrl })
  if (status.ok && !status.status.setUp) {
    return h('div', { class: 'center' },
      h('span', { class: 'big-icon' }, icon('keyBig')),
      h('h2', {}, 'Set up Passwords first'),
      h('p', {}, 'Your Walnut has no password vault yet. Make one in Walnut, then come back.'),
      h('button', { class: 'btn btn-primary btn-block', type: 'button', onclick: /* no-busy: opens Walnut in a tab and leaves */ () => void ask({ type: 'open-walnut' }) }, 'Open Walnut Passwords'),
      // Agents in this browser need no vault: their switch is in Settings.
      h('button', { class: 'btn btn-quiet', type: 'button', style: 'margin-top:10px;width:100%', onclick: () => void showSettings(st) }, 'Settings'),
      h('div', { style: 'margin-top:10px' }, askButton()))
  }
  const pw = h('input', { class: 'input', type: 'password', id: 'pw', autocomplete: 'current-password', 'aria-label': 'Master password', placeholder: 'Master password' })
  const sk = h('input', { class: 'input mono', id: 'sk', 'aria-label': 'Secret Key', placeholder: 'W1-XXXXXX-…', spellcheck: 'false', style: 'margin-top:8px' })
  const skWrap = h('div', { style: 'display:none;text-align:left' },
    h('label', { class: 'field-label', for: 'sk' }, 'The computer Walnut runs on does not hold your Secret Key: type it from your recovery kit.'), sk)
  const err = errLine(!status.ok ? status.error : undefined)
  const hint = hintLine(status.ok ? status.status.hint : undefined, 'popup')
  // The site the person is on, never the Walnut server (review R2-13).
  const words = unlockWords(await siteForUnlock(panelWindow, st.serverUrl))
  const go = h('button', { class: 'btn btn-primary btn-block', type: 'submit', 'data-testid': 'popup-unlock', style: 'margin-top:10px' }, 'Unlock')
  const form = h('form', { style: 'text-align:left' }, pw, hint.el, skWrap, go, err)
  form.onsubmit = (e) => {
    e.preventDefault()
    if (!pw.value) { pw.focus(); return }
    void whileBusy(go, 'Unlocking…', async () => {
      err.textContent = ''
      // Walnut checking another unlock: this one waits its turn, never an error meanwhile.
      const r = await sendUnlock(pw.value, sk.value.trim(), { onWait: () => setBusy(go, true, 'Checking…') })
      setBusy(go, false)
      if (r.ok) { if (inWindow) window.close(); else void render(); return }
      if (r.code && DISCONNECTED.has(r.code)) { void render(); return }
      if (r.code === 'secret_key_needed') { skWrap.style.display = ''; sk.focus() }
      else { pw.select() }
      if (r.code === 'wrong_password') hint.show()
      err.textContent = unlockRefusal(r)
    })
  }
  setTimeout(() => pw.focus(), 30)
  return h('div', {},
    fromAsk ? h('div', { class: 'top' }, backToAsk()) : null,
    h('div', { class: 'center', style: 'padding-bottom:6px' },
      h('span', { class: 'big-icon' }, icon('lockBig')),
      h('h2', {}, 'Passwords are locked'),
      h('p', { 'data-testid': 'popup-unlock-words' }, words)),
    h('div', { class: 'pane', style: 'padding-top:0' }, form,
      h('button', { class: 'btn btn-quiet', type: 'button', style: 'margin-top:10px;width:100%', onclick: () => void showSettings(st) }, 'Settings'),
      h('div', { style: 'margin-top:6px;text-align:center' }, askButton())))
}

// ── unlocked ──

async function vaultView(st: State): Promise<HTMLElement> {
  const site = await ask<{ site: string; items: Item[]; insecure?: number }>({ type: 'site-items', ...(panelWindow ? { windowId: panelWindow } : {}) })
  if (!site.ok && (site.code === 'vault_session_needed' || site.code === 'vault_locked')) return unlockView({ ...st, unlocked: false })
  if (!site.ok && site.code && DISCONNECTED.has(site.code)) return connectView({ connected: false, unlocked: false, serverUrl: st.serverUrl })
  const wallet = await ask<{ cards: Item[]; identities: Item[] }>({ type: 'wallet-items' })
  const pageFill = await pageFillOn()
  // In the side panel's Passwords view the box searches logins only: it says so.
  const searchLabel = inView ? 'Search logins' : 'Search Walnut'
  const q = h('input', { class: 'input', type: 'search', id: 'q', placeholder: searchLabel, 'aria-label': searchLabel, autocomplete: 'off' })
  const list = h('div', { class: 'pane', style: 'padding-top:4px' })
  const siteItems = site.ok ? site.items : []

  const showSite = () => {
    list.replaceChildren()
    if (site.site) {
      list.append(h('div', { class: 'section-label' }, `For ${site.site}`))
      if (siteItems.length) for (const it of siteItems) list.append(itemRow(it, true, ctx))
      else if (site.insecure) {
        // Saved for the https address: this plain http page does not get it, and the person is told why.
        list.append(h('div', { class: 'notice', 'data-testid': 'popup-insecure' }, icon('warn'),
          h('span', {}, `This page is not secure (http). Your ${site.insecure === 1 ? 'login is' : `${site.insecure} logins are`} saved for the https address of ${site.site}, so Walnut does not fill ${site.insecure === 1 ? 'it' : 'them'} here.`)))
      } else list.append(h('div', { class: 'empty' }, pageFill ? 'No saved login for this site. Sign in and Walnut offers to save it.' : 'No saved login for this site.'))
    } else {
      list.append(h('div', { class: 'empty' }, 'Search your vault, or open a site to see its logins here.'))
    }
    // Cards and identities fill the page's payment or address form.
    const cards = wallet.ok ? wallet.cards.slice(0, 3) : []
    const people = wallet.ok ? wallet.identities.slice(0, 3) : []
    if (cards.length) { list.append(h('div', { class: 'section-label' }, 'Cards')); for (const it of cards) list.append(itemRow(it, false, ctx)) }
    if (people.length) { list.append(h('div', { class: 'section-label' }, 'Identities')); for (const it of people) list.append(itemRow(it, false, ctx)) }
  }
  let seq = 0
  q.oninput = async () => {
    const text = q.value.trim()
    if (!text) { showSite(); return }
    const mine = ++seq
    const g = currentView()
    const r = await ask<{ items: Item[] }>({ type: 'search', q: text })
    if (mine !== seq || !isCurrent(g)) return
    if (!r.ok && r.code && LOCKED.has(r.code)) { void render(); return }
    list.replaceChildren(h('div', { class: 'section-label' }, 'Results'))
    if (!r.ok) { list.append(errLine(r.error)); return }
    if (!r.items.length) { list.append(h('div', { class: 'empty' }, `Nothing matches "${text}".`)); return }
    const here = new Set(siteItems.map((i) => i.id))
    for (const it of r.items) list.append(itemRow(it, here.has(it.id), ctx))
  }
  q.onkeydown = (e) => {
    if (e.key === 'Enter') (list.querySelector<HTMLElement>('.item'))?.click()
    if (e.key === 'ArrowDown') { e.preventDefault(); list.querySelector<HTMLElement>('.item')?.focus() }
  }
  list.onkeydown = (e) => {
    const rows = [...list.querySelectorAll<HTMLElement>('.item')]
    const i = rows.indexOf(document.activeElement as HTMLElement)
    if (e.key === 'ArrowDown' && i >= 0) { e.preventDefault(); rows[Math.min(rows.length - 1, i + 1)].focus() }
    if (e.key === 'ArrowUp' && i >= 0) { e.preventDefault(); (i === 0 ? q : rows[i - 1]).focus() }
  }
  showSite()
  setTimeout(() => q.focus(), 30)

  const lock = iconButton(icon('lock'), 'Lock passwords', /* no-busy: an icon key with no words; the view redraws locked as its answer */ async () => { nextView(); await ask({ type: 'lock' }); void render() }, { 'data-testid': 'popup-lock' })
  return h('div', {},
    h('div', { class: inView ? 'top top-sub view-bar' : 'top' }, inView ? viewBack() : backToAsk() ?? h('span', { class: 'logo' }, icon('key')), h('h1', {}, inView ? 'Passwords' : 'Walnut'),
      h('div', { class: 'top-tools' },
        iconButton(icon('dice'), 'Password generator', () => void generatorView(root, () => void render()), { 'data-testid': 'popup-generator' }),
        iconButton(popupIcon('gear'), 'Settings', () => void showSettings(st), { 'data-testid': 'popup-settings' }),
        lock)),
    h('div', { class: 'pane', style: 'padding-bottom:0' }, h('div', { class: 'search' }, icon('search'), q)),
    // Off in Settings (another password manager fills this browser): one quiet line says so.
    pageFill ? null : h('p', { class: 'quiet-line', 'data-testid': 'popup-pagefill-off' }, 'Filling on pages is off. ',
      h('button', { class: 'link-btn', type: 'button', 'data-testid': 'popup-pagefill-settings', onclick: () => void showSettings(st) }, 'Turn on in Settings.')),
    list,
    h('div', { class: 'foot' },
      askButton(),
      h('button', { class: 'btn', type: 'button', 'data-testid': 'popup-open-walnut', onclick: /* no-busy: opens Walnut in a tab and leaves */ () => void ask({ type: 'open-walnut' }) }, icon('out'), h('span', {}, 'Open Walnut'))))
}

function showSettings(st: State): Promise<void> {
  return settingsView(root, st, () => void render())
}

// ── start ──

async function render(): Promise<void> {
  const g = nextView()
  const st = await ask<State>({ type: 'state' })
  if (!isCurrent(g)) return
  // Opened on Settings (the key popover's Settings, the drawer's Settings row): Settings is this
  // page's home, every time it draws, with Back to Ask (its Back leaves this page). Drawn once
  // only, the watch on the vault or the page redrew it as the Passwords list (review R2-10).
  if (openSettings && st.ok && st.connected) {
    const toAsk = inView ? () => window.parent.postMessage({ walnut: 'panel-view', type: 'back' }, location.origin) : () => { location.href = 'popup-ask.html' }
    await settingsView(root, st, toAsk, 'Ask')
    root.dataset.connected = '1'
    return
  }
  let view: HTMLElement
  if (!st.ok) view = h('div', { class: 'center' }, errLine(st.error))
  else if (!st.connected) view = connectView(st)
  else if (!st.unlocked) view = await unlockView(st)
  else view = await vaultView(st)
  if (inView && !view.querySelector('[data-testid="panel-view-back"]')) view = h('div', {}, viewBar(), view)
  // What it holds, read from the view itself (an unlocked render may have drawn the lock screen).
  const shows = view.querySelector('#pw') ? 'locked' : st.ok && st.connected && st.unlocked && !view.querySelector('#server') ? 'unlocked' : 'neutral'
  if (!paint(root, view, g, shows, 'home')) return
  if (st.ok) root.dataset.connected = st.connected ? '1' : '0'
  // The list says when filling on pages is off (Settings): it follows that switch, turned in another window too.
  if (shows === 'unlocked') {
    followStorage(['settings'], g, (c) => {
      const was = (c.settings?.oldValue as { pageFill?: unknown } | undefined)?.pageFill
      const now = (c.settings?.newValue as { pageFill?: unknown } | undefined)?.pageFill
      if (was !== now) void render()
    })
  }
}

/**
 * An open popup or side panel follows the vault without a reload (R3-1, R3-2): a Lock all or a
 * Lock in another window replaces the list with the lock screen at once, and an unlock in a Walnut
 * window on this computer shows the list (the background shares it, bg-vault.ts liveState).
 */
function followVault(): void {
  let checking = false
  const check = async () => {
    if (checking || document.visibilityState !== 'visible' || !root.dataset.shows) return
    checking = true
    try {
      const st = await ask<State>({ type: 'vault-watch' })
      if (!st.ok) return
      // The view on show now, whichever path drew it (popup-view.ts), against Walnut's answer.
      const shows = root.dataset.shows
      const stale = st.connected !== (root.dataset.connected === '1')
        || (shows === 'unlocked' && !st.unlocked) || (shows === 'locked' && st.unlocked)
      if (!stale) return
      // Unlocked in another window while this one waits for the password: its work is done.
      if (inWindow && st.unlocked && shows === 'locked') { window.close(); return }
      await render()
    } finally { checking = false }
  }
  // About a second in the toolbar popup or a window of its own (review R3-6); inside the side panel
  // its page looks every second already, and a lock it finds reaches this view through storage.
  setInterval(() => void check(), embedded ? 3000 : 1000)
  document.addEventListener('visibilitychange', () => void check())
  window.addEventListener('focus', () => void check())
  // The background dropped or took an unlock (a refusal from Walnut on any request, an unlock, a
  // share): its mark in storage.session comes and goes with the token (walnut-api.ts).
  ext.storage.onChanged.addListener((changes, area) => {
    if (area !== 'session' || !('vaultSession' in changes)) return
    const c = changes.vaultSession
    if ((c.oldValue !== undefined) !== (c.newValue !== undefined)) void check()
  })
}

// popup.html?clipboard=1 is Chrome's offscreen document for the clipboard (bg-clipboard.ts), not a view.
if (params.has('clipboard')) startClipboardPage()
else { void render(); followVault() }

// Escape in the side panel's view (or opened from Ask) is its Back, whichever view shows (R1-2):
// the field's own Escape (clearing a search) comes first.
if ((inView || fromAsk) && !params.has('clipboard')) {
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.defaultPrevented) return
    const t = e.target
    if (t instanceof HTMLInputElement && t.value && t.type === 'search') return
    const back = root.querySelector<HTMLElement>('.back-btn')
    if (!back) return
    e.preventDefault()
    back.click()
  })
}

// In the side panel the view stays open while the person moves on: the list follows the page in
// its window (another tab, another address), unless they are typing in it. A view they went into
// (Settings, the generator, an item) stays theirs until they leave it, and Settings opened as the
// page's home has nothing of the page to follow (review R2-14).
if (embedded && panelWindow && !params.has('clipboard')) {
  let timer: ReturnType<typeof setTimeout> | undefined
  const follow = () => {
    clearTimeout(timer)
    timer = setTimeout(() => {
      if (openSettings || root.dataset.view !== 'home') return
      const typing = document.activeElement instanceof HTMLInputElement && document.activeElement.value !== ''
      if (!typing && document.visibilityState === 'visible') void render()
    }, 300)
  }
  ext.tabs.onActivated.addListener((info) => { if (info.windowId === panelWindow) follow() })
  ext.tabs.onUpdated.addListener((_id, change, tab) => { if (tab.windowId === panelWindow && tab.active && (change.url || change.status === 'complete')) follow() })
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') follow() })
}
