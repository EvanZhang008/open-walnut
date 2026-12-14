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
 * The tab's own note, in its session storage for the origin, that the watch was in a page of that
 * origin in this tab moments ago: a tab's session storage is the tab's alone and stays through a
 * reload and a move between the origin's pages. The early script (page-open-early.ts, before the
 * page's own scripts) reads it, so the next page of that origin in an agent's tab holds a passkey
 * request from its first moment, with no race against the watch that comes in after the load began.
 *
 * It is taken out as it is read and written again by the watch when that lands, and it is followed
 * for two minutes only (NOTE_MS in `inPage`): the watch writes it again right before every step of
 * the agent's (agent.ts beforeStep), so a reload or a move the agent makes finds it seconds old.
 * Another origin's storage cannot be reached to clear it, and a copy of the tab (a duplicate, a
 * popup that keeps its opener, a restored session) takes the storage with it: there, within those
 * two minutes, the first page of the origin gets the hold for one page, and a request no watch
 * takes over goes to the browser untouched after ACK_MS.
 *
 * The name says nothing of who wrote it: a site's own script can read its session storage.
 * Written only where an early script reads it (agent-passkey.ts: the Chrome build).
 */
export const WATCH_NOTE = 'passkey-step-at'

/**
 * Runs in the page's world. `until`: until when the tab is an agent's (0: let go, or the person has it).
 * `lateMs`: the watch is in, put in after the page's own scripts had begun, this long after the
 * document's first bytes arrived, when it could first run a script (said once, as it goes in; the
 * time the request itself took is left out: real use, 2026-12-10, read 0.8 to 1.5 s with it in): a request the page made before that went to the
 * browser unheard, and nothing else can tell (agent-passkey.ts tells Walnut, which keeps the record).
 * With `unheld`: the hold was in and a request still went to the browser unheld (no relay heard it
 * in time, or the early hold's own time was over before the watch came); `lateMs` is then when the
 * page made that request (the last such one), counted the same way.
 *
 * `note`: the name of the tab's note (WATCH_NOTE), written by the watch in the top frame.
 * `early`: called by the early script, before the page's own scripts, in every page of the
 * person's browser: with no fresh note in the top frame it only reads the note and does nothing
 * else (no function is replaced, nothing is added to the page). With one, the same hold goes in
 * for EARLY_MS: a request waits for the relay, which the watch brings right after (it asks again
 * as the relay arrives), and goes to the browser untouched when none comes within ACK_MS.
 */
export function inPage(until: number, note?: string, early?: boolean): boolean | { lateMs: number; unheld?: true } {
  const mark = Symbol.for('walnut.passkey-watch')
  const live = Symbol.for('walnut.passkey-live')
  const again = Symbol.for('walnut.passkey-top')
  const unheard = Symbol.for('walnut.passkey-unheard')
  /** The early hold stands by itself: no watch has taken it over yet. */
  const alone = Symbol.for('walnut.passkey-early')
  const w = window as unknown as Record<symbol, unknown>
  /**
   * A note older than this is not followed. The watch writes it again right before every step of
   * the agent's (agent.ts beforeStep), so the agent's own reload finds it seconds old; a tab the
   * person took, or a copy of the tab, is past it two minutes after the agent's last step.
   */
  const NOTE_MS = 2 * 60_000
  /** How long the early hold stands by itself: the watch, which makes it the tab's, lands well within it. */
  const EARLY_MS = 3000
  let top = false
  try { top = window.top === window } catch { /* a frame that may not read its top is not the top */ }
  if (early) {
    if (!top || !note || w[mark]) return false
    let written: string | null = null
    try { written = sessionStorage.getItem(note) } catch { return false }
    if (written === null) return false
    try { sessionStorage.removeItem(note) } catch { return false }
    // A time to come, or no time at all, is not the watch's note: taken out, and nothing else.
    const age = Date.now() - Number(written)
    if (!(age >= 0 && age < NOTE_MS)) return false
    until = Date.now() + EARLY_MS
  } else if (top && note && until > Date.now()) {
    try { sessionStorage.setItem(note, String(Date.now())) } catch { /* a page with no storage of its own has no note */ }
  }
  /** Since the document's first bytes arrived. */
  const sinceFirst = () => {
    let first = 0
    try { first = (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined)?.responseStart ?? 0 } catch { /* an old page clock: counted from the navigation's start */ }
    return Math.max(0, Math.round(performance.now() - first))
  }
  if (w[mark]) {
    w[live] = until
    if (until <= 0) return true
    // The watch has the hold from here (the early one stood by itself until now).
    w[alone] = false
    // On top again: a function another script put on navigator.credentials since the hold went in
    // (another extension's passkeys, a site's own stand-in) would see the request first and could
    // answer it in the hidden tab. Nothing happens when the hold is on top already.
    const onTopAgain = w[again]
    if (typeof onTopAgain === 'function') (onTopAgain as () => void)()
    // A request went to the browser unheld while the hold was in: said once, with when the page made it.
    const missed = w[unheard]
    if (typeof missed === 'number') { w[unheard] = false; return { lateMs: missed, unheld: true } }
    return true
  }
  const cc = navigator.credentials as (CredentialsContainer & Record<string, unknown>) | undefined
  if (!cc || typeof cc.get !== 'function' || typeof cc.create !== 'function') return false
  Object.defineProperty(w, mark, { value: true })
  Object.defineProperty(w, live, { value: until, writable: true })
  Object.defineProperty(w, unheard, { value: false, writable: true })
  Object.defineProperty(w, alone, { value: early === true, writable: true })
  const isLive = () => Date.now() <= Number(w[live] ?? 0)
  const doc = document
  /** No word from the relay this soon: the extension is gone (reloaded, removed), the browser decides. */
  const ACK_MS = 1500
  let seq = 0
  /** Resolves when the browser may be asked; true when the person just took the tab for it. */
  const ask = (op: string, signal: AbortSignal | undefined) => new Promise<boolean>((resolve) => {
    const id = `${Date.now().toString(36)}.${++seq}.${Math.random().toString(36).slice(2)}`
    const made = sinceFirst()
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
      // (One that an earlier relay heard already is asked again too, after the extension started
      // anew: Walnut keeps one ask for a tab, sign-in-ring.ts askPerson, so no second card comes.)
      if (d.relay) { say(); return }
      if (d.id !== id && !d.all) return
      if (d.go) { done(d.taken === true); return }
      // Heard, then held: each word says how long from now.
      if (d.hold) { clearTimeout(ack); clearTimeout(held); held = setTimeout(() => done(false), Math.max(0, Number(d.ms) || 0)) }
    }
    // Unheard: this request goes to the browser unheld, and the next watch says so (with when it was made).
    const ack = setTimeout(() => { w[unheard] = made; done(false) }, ACK_MS)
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
   * Wraps what the page finds now. Again (`walnut.passkey-top`) when another script put its own
   * function there after this one: Walnut's passkeys (passkey-page.ts, which calls it as it goes
   * in, so a request of the page's first script meets the hold first) and, as the watch lands,
   * whatever else is there by then. The one asked last is asked after the person has the tab.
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
          if (wrapped !== onTop[name] || !pk || typeof pk !== 'object' || o?.mediation === 'conditional' || o?.mediation === 'silent' || o?.signal?.aborted) return Reflect.apply(target, self, args)
          if (!isLive()) {
            // The early hold's own time is over and no watch took it over: this one goes to the
            // browser unheld, and the watch says so as it lands.
            if (w[alone] === true) w[unheard] = sinceFirst()
            return Reflect.apply(target, self, args)
          }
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
  return { lateMs: sinceFirst() }
}

/**
 * Runs in the page's world when the tab is no agent's now, or the person has it: the hold stands
 * aside (a page without the watch is left alone), and in the top frame the tab's note goes, so the
 * next page of this origin here is the person's from its first moment.
 */
export function offInPage(note?: string): void {
  const w = window as unknown as Record<symbol, unknown>
  if (w[Symbol.for('walnut.passkey-watch')]) {
    w[Symbol.for('walnut.passkey-live')] = 0
    // The person's own from here: a request made now is no miss of an early hold.
    w[Symbol.for('walnut.passkey-early')] = false
  }
  if (!note) return
  try { if (window.top === window) sessionStorage.removeItem(note) } catch { /* a page with no storage of its own has no note */ }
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
