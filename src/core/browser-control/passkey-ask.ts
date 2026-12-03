/**
 * A page in an agent's tab asks for a passkey (WebAuthn: Touch ID, a security key, the person's
 * phone). Only the person can give one, and the browser puts its prompt on the tab that asked: in
 * a tab behind their window nothing showed in front of them (a new passkey is refused at once, a
 * sign-in's dialog is unopened or behind their window), while the task told them to press Touch ID
 * (2026-12-03, the user: "I didn't get any prompt to do touch id").
 *
 * The extension holds such a request and tells Walnut (packages/browser-extension/src/
 * agent-passkey-page.ts, POST /browser/passkey). Here that becomes, with no step of the agent's:
 *   - the tab's sign-in ask (sign-in-ask.ts, `kind: 'passkey'`), so the task's Browser view asks
 *     the person over the picture, with Take over;
 *   - one approval, the prompt the person gets everywhere Walnut is open (the card, the system
 *     notification, the phone). Approve is their Take over: the tab comes up in their browser, the
 *     held request goes to it, and its passkey prompt shows. Deny ends the ask as stopped;
 *   - `hand_off` on every answer of the agent's in that tab while the ask is open, so it waits for
 *     them instead of trying again or telling them to press a sensor that shows nothing.
 * The approval is withdrawn when the ask ends any other way (they took the tab over in the Browser
 * view, Done, Stop, the tab closed or went to another site).
 *
 * It asks whatever the Approvals switch says: nothing here is an agent's step waiting for a yes,
 * it is a step only the person's hands can take (as a host's sign-in letter is).
 */
import { bus } from '../event-bus.js'
import { keptMap } from '../kept-asks.js'
import { log } from '../../logging/index.js'
import { siteKey } from '../vault/url-match.js'
import { askSignIn, endSignIn, onSignInEnded, openAsk, type SignInAsk } from './sign-in-ask.js'
import { ownerChanged, tabOwner } from './hub.js'
import type { ApprovalRequester, ApprovalView } from '../approvals/types.js'

/** What an act's answer carries while the tab waits for the person's passkey (ops/browser.ts reads it). */
export interface PasskeyHandOff {
  why: 'passkey_needs_person'
  site: string
  note: string
  next: 'request_sign_in'
  /** The ask Walnut already made: request_sign_in with this request waits for it. */
  request: string
}

/** Every reason an act's answer hands a sign-in to the person, each with the file that makes it. */
export const HAND_OFFS = {
  google_refused_browser: 'sign-in-refusal.ts',
  passkey_needs_person: 'passkey-ask.ts',
} as const

interface Prompt { owner: string; device: string; tab: number; site?: string; at: number; ended?: number }
/** The approvals asked for a passkey, by approval id; kept across a restart, as the asks are. */
const prompts = keptMap<Prompt>('browser-passkey-prompts')
/** A tab's page that asks again and again rings the person this often at most; its ask still shows in the Browser view. */
export const PROMPTS_PER_HOUR = 3
/** The tabs whose approval is being made right now (a moment each; nothing to keep across a restart). */
const ringing = new Set<string>()
const HOUR = 60 * 60_000
const DAY = 24 * HOUR

function sweep(now = Date.now()): void {
  for (const [id, p] of prompts) if (now - (p.ended ?? p.at) > (p.ended ? DAY : 31 * DAY)) prompts.delete(id)
}

const sameTab = (p: Prompt, o: { owner: string; device: string; tab: number }) => p.owner === o.owner && p.device === o.device && p.tab === o.tab

/** The words the person reads on the approval. */
export function passkeyWords(o: { site?: string; taskTitle?: string; browser?: string }): { what: string; detail: string } {
  const site = o.site || 'a site'
  const who = o.taskTitle ? `"${o.taskTitle.slice(0, 60)}"` : 'a Walnut agent'
  return {
    what: `Take over ${o.site ? `the ${o.site} tab` : 'a tab'} to use your passkey for ${who}`.slice(0, 300),
    detail: [
      `${o.taskTitle ? `The task "${o.taskTitle}"` : 'A Walnut agent'} is at a step on ${site} that asks for your passkey (Touch ID, a security key or your phone). Only you can give it, and the browser shows that prompt only in a tab in front of you, so nothing has shown yet.`,
      `Approve at the computer ${o.browser ? `with ${o.browser}` : 'that browser is on'}: the tab comes up there and the passkey prompt shows. If the page shows an error instead, press its "Try again". When you are signed in, press Done on the tab's pill or in the task's Browser view.`,
      'Deny, and the task is told you did not sign in.',
    ].join('\n'),
  }
}

/** What the agent is told on every answer in that tab while the ask is open. */
export function passkeyNote(site: string | undefined): string {
  const at = site ? ` (${site})` : ''
  return `This page${at} asks for a passkey (Touch ID, a security key or the person's phone). Only the person can give it, and the browser shows that prompt only in a tab in front of them: nothing has shown to them yet, so do not tell them to press Touch ID now. `
    + 'Walnut has asked them already (a notification, and Take over in this task\'s Browser view) and holds the page\'s request for a few minutes: the prompt shows the moment they take the tab over, and later than that they press the page\'s own "Try again" once they have the tab. '
    + 'Do not click the page\'s "Try again" and do not act in this tab meanwhile. Tell them in one line which site needs their passkey and that Take over brings the prompt up, then wait for them.'
}

/**
 * The page in this tab asked for a passkey while the person was not looking at it: its sign-in ask
 * (made before this returns), and the approval that rings them (once per ask; a page that asks
 * again finds both). `host`: the tab's own address as its browser reads it, never a name the page
 * gave. `rang` settles when the approval is made, or was not.
 */
export function askPasskey(input: { owner: string; device: string; tab: number; host?: string; browser?: string; requester: () => Promise<ApprovalRequester>; testRun?: string }): { ask: SignInAsk; rang: Promise<void> } {
  sweep()
  const site = input.host
  // The site a later step is compared with (its registrable name: a sign-in moves between its own hosts).
  const page = site ? siteKey(`https://${site}`)?.domain : undefined
  const ask = askSignIn({ owner: input.owner, device: input.device, tab: input.tab, kind: 'passkey', ...(site ? { site } : {}), ...(page ? { page } : {}) })
  return { ask, rang: ring(input, site) }
}

async function ring(input: { owner: string; device: string; tab: number; browser?: string; requester: () => Promise<ApprovalRequester>; testRun?: string }, site: string | undefined): Promise<void> {
  const mine = [...prompts.values()].filter((p) => sameTab(p, input))
  if (mine.some((p) => !p.ended)) return
  if (mine.filter((p) => Date.now() - p.at < HOUR).length >= PROMPTS_PER_HOUR) {
    log.web.info('browser passkey ask: rang this tab often enough, the Browser view still asks', { device: input.device, owner: input.owner, tab: input.tab })
    return
  }
  // A page asking twice in a moment rings once.
  const slot = `${input.device}:${input.tab}:${input.owner}`
  if (ringing.has(slot)) return
  ringing.add(slot)
  try {
    const store = await import('../approvals/store.js')
    const requester = await input.requester()
    // The ask ended while that was read (they took the tab over): nothing to ring for.
    if (!openAsk(input.device, input.tab, input.owner)) return
    const words = passkeyWords({ site, taskTitle: requester.taskTitle, browser: input.browser })
    const made = await store.createApproval({
      what: words.what, detail: words.detail, detailRole: 'summary',
      // A step only the person's hands can take, whatever the Approvals switch says: no "stop asking me".
      outsideSwitch: true,
      // Open until they answer; it is withdrawn when the ask ends another way.
      timeoutMs: HOUR, untilBack: true, requester, ...(input.testRun ? { testRun: input.testRun } : {}),
    })
    prompts.set(made.approval.id, { owner: input.owner, device: input.device, tab: input.tab, at: Date.now(), ...(site ? { site } : {}) })
    log.web.info('browser passkey ask: the person is asked', { device: input.device, owner: input.owner, tab: input.tab, site, approvalId: made.approval.id })
    // The ask ended while the approval was made: withdrawn like any other.
    if (!openAsk(input.device, input.tab, input.owner)) withdraw(input, 'The tab is past that step')
  } catch (err) {
    // Too many asks open, or the store in trouble: the Browser view still asks.
    log.web.warn('browser passkey ask: the approval was not made', { device: input.device, owner: input.owner, tab: input.tab, error: err instanceof Error ? err.message : String(err) })
  } finally {
    ringing.delete(slot)
  }
}

/**
 * The hand-off an act's answer carries: the tab's open passkey ask. A tab that went to another
 * site since is past that step, so its ask ends here (and its approval with it).
 */
export function passkeyHandOffOf(device: string, tab: number, owner: string, url?: unknown): PasskeyHandOff | null {
  const a = openAsk(device, tab, owner)
  if (!a || a.kind !== 'passkey') return null
  const now = typeof url === 'string' ? siteKey(url)?.domain : undefined
  if (a.page && now && now !== a.page) {
    endSignIn(device, tab, 'gone', owner)
    ownerChanged(owner)
    return null
  }
  return { why: 'passkey_needs_person', site: a.site ?? a.page ?? '', note: passkeyNote(a.site ?? a.page), next: 'request_sign_in', request: a.id }
}

function withdraw(o: { owner: string; device: string; tab: number }, reason: string): void {
  for (const [id, p] of prompts) {
    if (p.ended || !sameTab(p, o)) continue
    p.ended = Date.now()
    prompts.changed()
    void import('../approvals/store.js').then((s) => s.cancelInternal(id, reason)).catch((err) => log.web.warn('browser passkey ask: withdrawing its approval failed', { approvalId: id, error: String(err) }))
  }
}

/** The person took the tab over in the Browser view: the approval that asked for the same is moot. */
export function passkeyTaken(device: string, tab: number, owner: string): void {
  withdraw({ owner, device, tab }, 'You took the tab over')
}

export interface PasskeyDeps {
  /** The person's Take over, as the Browser view does it: false when the browser is away or too old. */
  takeOver: (at: { owner: string; device: string; tab: number }) => Promise<boolean>
}

/** The person's answer on the approval: yes is their Take over, no ends the ask as stopped. */
export async function onPasskeyAnswer(a: Pick<ApprovalView, 'id' | 'status'>, deps: PasskeyDeps): Promise<void> {
  const p = prompts.get(a.id)
  if (!p || p.ended || a.status === 'pending') return
  p.ended = Date.now()
  prompts.changed()
  if (a.status === 'denied') {
    if (endSignIn(p.device, p.tab, 'stopped', p.owner)) ownerChanged(p.owner)
    return
  }
  if (a.status !== 'approved') return
  if (tabOwner(p.device, p.tab) !== p.owner) {
    log.web.info('browser passkey ask: approved, but the tab is no longer the task\'s', { device: p.device, owner: p.owner, tab: p.tab })
    return
  }
  // An ask swept since (the person came back after its hour): the same tab asks again, so their Done ends it.
  if (!openAsk(p.device, p.tab, p.owner)) askSignIn({ owner: p.owner, device: p.device, tab: p.tab, kind: 'passkey', ...(p.site ? { site: p.site } : {}) })
  const took = await deps.takeOver(p).catch((err) => {
    log.web.warn('browser passkey ask: the take-over failed', { device: p.device, owner: p.owner, tab: p.tab, error: err instanceof Error ? err.message : String(err) })
    return false
  })
  log.web.info('browser passkey ask: approved', { device: p.device, owner: p.owner, tab: p.tab, took })
  ownerChanged(p.owner)
  void import('../approvals/store.js').then((s) => s.noteAskerRead(a.id)).catch(() => undefined)
}

let started = false
/** Once, when a browser is here (routes/browser-v1.ts): the approvals' answers and the asks' ends are heard. */
export function initPasskeyAsks(deps: PasskeyDeps): void {
  if (started) return
  started = true
  onSignInEnded((ask) => {
    if (ask.kind !== 'passkey') return
    withdraw(ask, ask.end?.why === 'done' ? 'You signed in' : ask.end?.why === 'stopped' ? 'You stopped the agent in that tab' : 'The tab is past that step')
  })
  bus.subscribe('browser-passkey-asks', (event) => {
    const a = (event.data as { approval?: ApprovalView } | undefined)?.approval
    if (a && prompts.has(a.id)) void onPasskeyAnswer(a, deps)
  }, { global: true, interest: ['approval:changed'] })
}

/** The asks made so far are forgotten; what hears the answers stays. */
export function _resetPasskeyAsksForTesting(): void {
  prompts.clear()
  ringing.clear()
}
