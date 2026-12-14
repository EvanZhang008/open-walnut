/**
 * What runs in an agent's page for a passkey (agent-passkey.ts injects both, in every frame, before
 * each step and as each page starts loading). Each function is self-contained: it is sent to the
 * page as its source, so nothing outside it is reached.
 *
 * A passkey, a security key or a phone's key (WebAuthn) is given by the person's own hands, and the
 * browser puts its prompt on the tab that asked, in that tab's own window. In an agent's tab behind
 * the person's window nothing shows in front of them: Chromium refuses a new passkey at once ("the
 * page does not have focus": its delegate asks for a visible tab), and a sign-in's dialog stays
 * unopened while the tab is hidden or opens in the window behind theirs (2026-12-03, the user, after
 * a task told him to press Touch ID: "I didn't get any prompt to do touch id"). So in a tab an agent holds, a page's
 * passkey request first asks the extension (agent-passkey.ts pagePasskey). In front of the person
 * already: it goes to the browser at once. Else it is held, Walnut asks the person (the task's
 * Browser view and a notification), and it goes to the browser the moment they take the tab over,
 * so the prompt shows as the tab comes up. Held at most HOLD_MS, then the browser's own answer.
 *
 * Proxies over the browser's functions, which print as the browser's own do (a page that prints
 * them, as a bot check does, reads the same words). A tab the agent let go, or one the person has,
 * is left alone (`live`).
 *
 * The page's event says only that it asks (get or create): a page can fire that event itself, so
 * nothing the person reads comes from it. The site named to them is the tab's own address, which
 * the background reads from the browser (agent-takeover.ts pagePasskey).
 */

/**
 * Every kind of request a page makes through navigator.credentials, and what an agent's tab does
 * with it. `handed`: held for the person (above). `left`: the browser's own, untouched, with why.
 * tests/core/browser-control/extension-agent-passkey.test.ts fails on a kind the browser's own
 * types name that is not decided here.
 */
export const CREDENTIAL_KINDS = {
  publicKey: 'handed',
  // Offered in the page's own sign-in field as the person types: no prompt of its own, on any page load.
  'publicKey:conditional': 'left: the passive offer in a sign-in field, made on page load',
  'publicKey:silent': 'left: asks for no prompt at all',
  password: 'left: a saved password, which fill_login gives',
  federated: 'left: the old account chooser, no key of the person',
  identity: 'left: a site\'s "sign in with" offer, made on page load on many sites',
  otp: 'left: a texted code, read on a phone only',
  digital: 'left: a wallet document, not a sign-in',
  mediation: 'left: how to ask, not a kind',
  signal: 'left: the page\'s own way to give up',
} as const

/** The longest a request waits for the person: a site's sign-in challenge is seldom good for longer. */
export const HOLD_MS = 4 * 60_000

/**
 * The tab's own note, in its session storage for the site, that the watch was in a page of that
 * site in this tab: a tab's session storage is the tab's alone and stays through a reload and a
 * move between the site's pages. The early script (page-open-early.ts, before the page's own
 * scripts) reads it, so the next page of that site in an agent's tab holds a passkey request from
 * its first moment, with no race against the watch that comes in after the load began. It is taken
 * out as it is read and written again by the watch when that lands, so a tab no watch comes to
 * (the person's own from then on, or a copy of the tab) has it for one page at most.
 */
export const WATCH_NOTE = 'walnut.agent-passkey-watch'

/**
 * Runs in the page's world. `until`: until when the tab is an agent's (0: let go, or the person has it).
 * `lateMs`: the watch is in, put in after the page's own scripts had begun, this long after the
 * document's first bytes arrived, when it could first run a script (said once, as it goes in; the
 * time the request itself took is left out: real use, 2026-12-10, read 0.8 to 1.5 s with it in): a request the page made before that went to the
 * browser unheard, and nothing else can tell (agent-passkey.ts tells Walnut, which keeps the record).
 *
 * `note`: the name of the tab's note (WATCH_NOTE), written by the watch in the top frame.
 * `early`: called by the early script, before the page's own scripts, in every page of the
 * person's browser: with no fresh note in the top frame it only reads the note and does nothing
 * else (no function is replaced, nothing is added to the page). With one, the same hold goes in
 * for EARLY_MS: a request waits for the relay, which the watch brings right after (it asks again
 * as the relay arrives), and goes to the browser untouched when none comes within ACK_MS.
 */
export function inPage(until: number, note?: string, early?: boolean): boolean | { lateMs: number } {
  const mark = Symbol.for('walnut.passkey-watch')
  const live = Symbol.for('walnut.passkey-live')
  const again = Symbol.for('walnut.passkey-top')
  const unheard = Symbol.for('walnut.passkey-unheard')
  const w = window as unknown as Record<symbol, unknown>
  /** A note older than this is not followed: the tab has been someone else's or idle since. */
  const NOTE_MS = 30 * 60_000
  /** How long the early hold stands by itself: the watch, which makes it the tab's, lands well within it. */
  const EARLY_MS = 3000
  let top = false
  try { top = window.top === window } catch { /* a frame that may not read its top is not the top */ }
  if (early) {
    if (!top || !note || w[mark]) return false
    let at = 0
    try { at = Number(sessionStorage.getItem(note)) } catch { return false }
    if (!at) return false
    try { sessionStorage.removeItem(note) } catch { return false }
    if (!(Date.now() - at < NOTE_MS)) return false
    until = Date.now() + EARLY_MS
  } else if (top && note) {
    try { if (until > Date.now()) sessionStorage.setItem(note, String(Date.now())); else sessionStorage.removeItem(note) } catch { /* a page with no storage of its own has no note */ }
  }
  const howLate = () => {
    let first = 0
    try { first = (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined)?.responseStart ?? 0 } catch { /* an old page clock: counted from the navigation's start */ }
    return { lateMs: Math.max(0, Math.round(performance.now() - first)) }
  }
  if (w[mark]) {
    w[live] = until
    // The early hold was here and a request it took heard no relay in time: that one went to the browser unheld.
    if (w[unheard] === true && until > 0) { w[unheard] = false; return howLate() }
    return true
  }
  const cc = navigator.credentials as (CredentialsContainer & Record<string, unknown>) | undefined
  if (!cc || typeof cc.get !== 'function' || typeof cc.create !== 'function') return false
  Object.defineProperty(w, mark, { value: true })
  Object.defineProperty(w, live, { value: until, writable: true })
  Object.defineProperty(w, unheard, { value: false, writable: true })
  const isLive = () => Date.now() <= Number(w[live] ?? 0)
  const doc = document
  /** No word from the relay this soon: the extension is gone (reloaded, removed), the browser decides. */
  const ACK_MS = 1500
  let seq = 0
  /** Resolves when the browser may be asked; true when the person just took the tab for it. */
  const ask = (op: string, signal: AbortSignal | undefined) => new Promise<boolean>((resolve) => {
    const id = `${Date.now().toString(36)}.${++seq}.${Math.random().toString(36).slice(2)}`
    let held: ReturnType<typeof setTimeout> | undefined
    const done = (taken: boolean) => {
      doc.removeEventListener('walnut-agent-passkey-state', onState)
      signal?.removeEventListener('abort', onAbort)
      clearTimeout(ack); clearTimeout(held)
      resolve(taken)
    }
    const onAbort = () => done(false)
    const say = () => doc.dispatchEvent(new CustomEvent('walnut-agent-passkey', { detail: JSON.stringify({ id, op }) }))
    const onState = (e: Event) => {
      let d: { id?: string; all?: boolean; go?: boolean; taken?: boolean; hold?: boolean; ms?: number; relay?: boolean } = {}
      try { d = JSON.parse(String((e as CustomEvent).detail)) } catch { return }
      // The relay is here only now (the early hold took this request before it): asked again, so it hears.
      if (d.relay) { say(); return }
      if (d.id !== id && !d.all) return
      if (d.go) { done(d.taken === true); return }
      // Heard, then held: each word says how long from now.
      if (d.hold) { clearTimeout(ack); clearTimeout(held); held = setTimeout(() => done(false), Math.max(0, Number(d.ms) || 0)) }
    }
    const ack = setTimeout(() => { w[unheard] = true; done(false) }, ACK_MS)
    doc.addEventListener('walnut-agent-passkey-state', onState)
    signal?.addEventListener('abort', onAbort)
    say()
  })
  /** The tab just came up for the person: the browser takes the request once the page has the focus (at most a second). */
  const inFront = () => new Promise<void>((resolve) => {
    if (doc.visibilityState === 'visible' && doc.hasFocus()) { resolve(); return }
    const go = () => { clearTimeout(t); window.removeEventListener('focus', go); resolve() }
    const t = setTimeout(go, 1000)
    window.addEventListener('focus', go)
  })
  /** The wrapper the page reaches now, by name: one put under another later (below) leaves the request to the one on top. */
  const onTop: Record<string, unknown> = {}
  /**
   * Wraps what the page finds now. Again (`walnut.passkey-top`) when another script of the
   * extension put its own function there after this one: Walnut's passkeys (passkey-page.ts) are
   * asked after the person has the tab, as when the watch comes in after them.
   */
  const wrap = () => {
    for (const name of ['get', 'create'] as const) {
      // Where the page finds it: on navigator.credentials itself when something put it there, else on its prototype.
      const home = Object.prototype.hasOwnProperty.call(cc, name) ? cc : Object.getPrototypeOf(cc) as Record<string, unknown>
      const d = Object.getOwnPropertyDescriptor(home, name)
      if (!d || typeof d.value !== 'function' || d.value === onTop[name]) continue
      const own = d.value as (...a: unknown[]) => Promise<unknown>
      // Printed by its own toString (`fn.toString()`, `String(fn)`, in a template) it reads as the
      // browser's function does; any other function printed through it prints as itself. What is
      // left: Function.prototype.toString.call(fn) prints a Proxy, native code with no name.
      const printed = Function.prototype.toString.call(own)
      const print: typeof Function.prototype.toString = new Proxy(Function.prototype.toString, {
        apply: (target, self, args) => (self === wrapped ? printed : Reflect.apply(target, self, args)),
      })
      const wrapped: (...a: unknown[]) => Promise<unknown> = new Proxy(own, {
        get(target, key, self) { return key === 'toString' ? print : Reflect.get(target, key, self) },
        apply(target, self, args) {
          const o = args[0] as { publicKey?: unknown; mediation?: unknown; signal?: AbortSignal } | undefined
          const pk = o && typeof o === 'object' ? o.publicKey : undefined
          if (wrapped !== onTop[name] || !isLive() || !pk || typeof pk !== 'object' || o?.mediation === 'conditional' || o?.mediation === 'silent' || o?.signal?.aborted) return Reflect.apply(target, self, args)
          return ask(name, o?.signal)
            .then((taken) => (taken ? inFront() : undefined))
            .then(() => Reflect.apply(target, self, args))
        },
      })
      try { Object.defineProperty(home, name, { ...d, value: wrapped }); onTop[name] = wrapped } catch { /* a page that froze it keeps the browser's own */ }
    }
  }
  wrap()
  Object.defineProperty(w, again, { value: wrap })
  const late = doc.readyState === 'interactive' || doc.readyState === 'complete' || (doc.scripts ? doc.scripts.length > 0 : false)
  if (!late) return true
  return howLate()
}

/** Runs in the extension's own world in the page: the page's ask to the background, and its answer back. */
export function inBridge(): boolean {
  const g = globalThis as unknown as Record<string, unknown>
  if (g.__walnutAgentPasskey) return true
  g.__walnutAgentPasskey = true
  const rt = (globalThis as unknown as { chrome: { runtime: { sendMessage(m: unknown): Promise<unknown>; onMessage: { addListener(f: (m: unknown) => void): void } } } }).chrome.runtime
  const tell = (st: unknown) => document.dispatchEvent(new CustomEvent('walnut-agent-passkey-state', { detail: JSON.stringify(st) }))
  const onAsk = (e: Event) => {
    let d: { id?: unknown; op?: unknown } = {}
    try { d = JSON.parse(String((e as CustomEvent).detail)) } catch { return }
    if (typeof d.id !== 'string' || (d.op !== 'get' && d.op !== 'create')) return
    const id = d.id
    let asked: Promise<unknown>
    // The extension reloaded or went (this relay's link is dead): silent from now on, and the page,
    // hearing nothing, asks the browser itself.
    try { asked = rt.sendMessage({ type: 'agent-passkey', id, op: d.op }) } catch { document.removeEventListener('walnut-agent-passkey', onAsk); g.__walnutAgentPasskey = false; tell({ id, go: true }); return }
    // Heard: the page waits for the background's word (it asks Walnut first), not for ACK_MS.
    tell({ id, hold: true, ms: 10_000 })
    asked.then((r) => {
      const a = r as { hold?: boolean; ms?: number } | undefined
      if (a?.hold) tell({ id, hold: true, ms: a.ms })
      else tell({ id, go: true })
    }, () => tell({ id, go: true }))
  }
  document.addEventListener('walnut-agent-passkey', onAsk)
  // A request the early hold took before this relay was here (inPage, `early`) is asked again now.
  tell({ relay: true })
  rt.onMessage.addListener((m) => {
    // The person took the tab over, or came to it themselves (agent-takeover.ts): every request held here goes to the browser now.
    if ((m as { type?: string } | undefined)?.type === 'agent-passkey-go') tell({ all: true, go: true, taken: true })
  })
  return true
}
