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
 * Runs in the page's world. `until`: until when the tab is an agent's (0: let go, or the person has it).
 * `lateMs`: the watch is in, put in after the page's own scripts had begun, this long after the
 * document's first bytes arrived, when it could first run a script (said once, as it goes in; the
 * time the request itself took is left out: real use, 2026-12-10, read 0.8 to 1.5 s with it in): a request the page made before that went to the
 * browser unheard, and nothing else can tell (agent-passkey.ts tells Walnut, which keeps the record).
 */
export function inPage(until: number): boolean | { lateMs: number } {
  const mark = Symbol.for('walnut.passkey-watch')
  const live = Symbol.for('walnut.passkey-live')
  const w = window as unknown as Record<symbol, unknown>
  if (w[mark]) { w[live] = until; return true }
  const cc = navigator.credentials as (CredentialsContainer & Record<string, unknown>) | undefined
  if (!cc || typeof cc.get !== 'function' || typeof cc.create !== 'function') return false
  Object.defineProperty(w, mark, { value: true })
  Object.defineProperty(w, live, { value: until, writable: true })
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
    const onState = (e: Event) => {
      let d: { id?: string; all?: boolean; go?: boolean; taken?: boolean; hold?: boolean; ms?: number } = {}
      try { d = JSON.parse(String((e as CustomEvent).detail)) } catch { return }
      if (d.id !== id && !d.all) return
      if (d.go) { done(d.taken === true); return }
      // Heard, then held: each word says how long from now.
      if (d.hold) { clearTimeout(ack); clearTimeout(held); held = setTimeout(() => done(false), Math.max(0, Number(d.ms) || 0)) }
    }
    const ack = setTimeout(() => done(false), ACK_MS)
    doc.addEventListener('walnut-agent-passkey-state', onState)
    signal?.addEventListener('abort', onAbort)
    doc.dispatchEvent(new CustomEvent('walnut-agent-passkey', { detail: JSON.stringify({ id, op }) }))
  })
  /** The tab just came up for the person: the browser takes the request once the page has the focus (at most a second). */
  const inFront = () => new Promise<void>((resolve) => {
    if (doc.visibilityState === 'visible' && doc.hasFocus()) { resolve(); return }
    const go = () => { clearTimeout(t); window.removeEventListener('focus', go); resolve() }
    const t = setTimeout(go, 1000)
    window.addEventListener('focus', go)
  })
  for (const name of ['get', 'create'] as const) {
    // Where the page finds it: on navigator.credentials itself when something put it there, else on its prototype.
    const home = Object.prototype.hasOwnProperty.call(cc, name) ? cc : Object.getPrototypeOf(cc) as Record<string, unknown>
    const d = Object.getOwnPropertyDescriptor(home, name)
    if (!d || typeof d.value !== 'function') continue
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
        if (!isLive() || !pk || typeof pk !== 'object' || o?.mediation === 'conditional' || o?.mediation === 'silent' || o?.signal?.aborted) return Reflect.apply(target, self, args)
        return ask(name, o?.signal)
          .then((taken) => (taken ? inFront() : undefined))
          .then(() => Reflect.apply(target, self, args))
      },
    })
    try { Object.defineProperty(home, name, { ...d, value: wrapped }) } catch { /* a page that froze it keeps the browser's own */ }
  }
  const late = doc.readyState === 'interactive' || doc.readyState === 'complete' || (doc.scripts ? doc.scripts.length > 0 : false)
  if (!late) return true
  let first = 0
  try { first = (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined)?.responseStart ?? 0 } catch { /* an old page clock: counted from the navigation's start */ }
  return { lateMs: Math.max(0, Math.round(performance.now() - first)) }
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
  rt.onMessage.addListener((m) => {
    // The person took the tab over, or came to it themselves (agent-takeover.ts): every request held here goes to the browser now.
    if ((m as { type?: string } | undefined)?.type === 'agent-passkey-go') tell({ all: true, go: true, taken: true })
  })
  return true
}
