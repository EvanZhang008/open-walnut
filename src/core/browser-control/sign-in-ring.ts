/**
 * Every sign-in the person must take with their own hands rings them. The tab is an agent's, in a
 * window behind theirs, so the ask on the task's Browser view alone reaches nobody who is not
 * looking at that task (2026-12-03, the user, after a task told him to press Touch ID: "I didn't
 * get any prompt to do touch id"; the same for a code to his phone or a QR scan, a step asked of
 * him with nothing in front of him).
 *
 * `askPerson` is the one way an ask is made: the tab's sign-in ask (sign-in-ask.ts: the Browser
 * view asks over the picture, with Take over) and one approval, the prompt the person gets
 * everywhere Walnut is open (the card, the system notification, the phone). Approve is their Take
 * over: the tab comes up in their browser. Deny ends the ask as stopped. The approval is withdrawn
 * when the ask ends another way (they took the tab over in the Browser view, Done, Stop, the tab
 * closed or went on). Two kinds ask: an agent's `request_sign_in` (routes/browser-v1.ts), and a
 * page's passkey request, which Walnut hears by itself (passkey-ask.ts).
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

interface Prompt { owner: string; device: string; tab: number; site?: string; kind?: 'passkey'; at: number; ended?: number; /** The person took it up (Approve, Take over, Done): a ring they wanted. */ took?: true }
/** The approvals asked for a sign-in, by approval id; kept across a restart, as the asks are (the store's name is from its first kind). */
const prompts = keptMap<Prompt>('browser-passkey-prompts')
/**
 * A tab that asks again and again rings the person this often at most; its ask still shows in the
 * Browser view. Only rings they did not take up count (denied, or ended with the tab): a task whose
 * sign-ins they answer rings for each.
 */
export const PROMPTS_PER_HOUR = 3
/** The tabs whose approval is being made right now (a moment each; nothing to keep across a restart). */
const ringing = new Set<string>()
const HOUR = 60 * 60_000
const DAY = 24 * HOUR

function sweep(now = Date.now()): void {
  for (const [id, p] of prompts) if (now - (p.ended ?? p.at) > (p.ended ? DAY : 31 * DAY)) prompts.delete(id)
}

const sameTab = (p: Prompt, o: { owner: string; device: string; tab: number }) => p.owner === o.owner && p.device === o.device && p.tab === o.tab

/** The words the person reads on the approval. `note`: the agent's own line on what to sign in to. */
export function signInWords(o: { kind?: 'passkey'; site?: string; note?: string; taskTitle?: string; browser?: string }): { what: string; detail: string } {
  const site = o.site || 'a site'
  const who = o.taskTitle ? `"${o.taskTitle.slice(0, 60)}"` : 'a Walnut agent'
  const task = o.taskTitle ? `The task "${o.taskTitle}"` : 'A Walnut agent'
  const tab = o.site ? `the ${o.site} tab` : 'a tab'
  const where = `Approve at the computer ${o.browser ? `with ${o.browser}` : 'that browser is on'}: the tab comes up there`
  const done = 'press Done on the tab\'s pill or in the task\'s Browser view'
  const deny = 'Deny, and the task is told you did not sign in.'
  if (o.kind === 'passkey') {
    return {
      what: `Take over ${tab} to use your passkey for ${who}`.slice(0, 300),
      detail: [
        `${task} is at a step on ${site} that asks for your passkey (Touch ID, a security key or your phone). Only you can give it, and the browser shows that prompt only in a tab in front of you, so nothing has shown yet.`,
        `${where} and the passkey prompt shows. If the page shows an error instead, press its "Try again". When you are signed in, ${done}.`,
        deny,
      ].join('\n'),
    }
  }
  return {
    what: `Take over ${tab} to sign in for ${who}`.slice(0, 300),
    detail: [
      `${task} needs you to sign in on ${site} yourself, a step only you can take (a code to your phone, a QR scan, a check). The page is in a tab of the agent's, behind your window.`,
      ...(o.note ? [`The agent says: "${o.note.slice(0, 300)}"`] : []),
      `${where}. Sign in there, then ${done}.`,
      deny,
    ].join('\n'),
  }
}

export interface AskInput {
  owner: string
  device: string
  tab: number
  kind?: 'passkey'
  /** The tab's own address as its browser reads it: the site the person is told, never a name from a page. */
  host?: string
  /** The site as the agent named it, shown on the task's Browser view when the tab's address is not known. */
  site?: string
  note?: string
  browser?: string
  requester: () => Promise<ApprovalRequester>
  testRun?: string
}

/**
 * The person is asked to sign in on this tab: its sign-in ask (made before this returns; an open
 * one there is the same ask) and the approval that rings them (once per ask). `rang` settles when
 * the approval is made, or was not.
 */
export function askPerson(input: AskInput): { ask: SignInAsk; rang: Promise<void> } {
  sweep()
  // On the ask (the Browser view's words, the agent's answers): the site as the agent named it, as before; the card names the tab's own address.
  const site = input.site ?? input.host
  // The site a later step is compared with (its registrable name: a sign-in moves between its own hosts).
  const page = input.kind === 'passkey' && input.host ? siteKey(`https://${input.host}`)?.domain : undefined
  const ask = askSignIn({
    owner: input.owner, device: input.device, tab: input.tab,
    ...(input.kind ? { kind: input.kind } : {}), ...(site ? { site } : {}), ...(input.note ? { note: input.note } : {}), ...(page ? { page } : {}),
  })
  return { ask, rang: ring(input, ask) }
}

async function ring(input: AskInput, ask: SignInAsk): Promise<void> {
  const mine = [...prompts.values()].filter((p) => sameTab(p, input))
  if (mine.some((p) => !p.ended)) return
  if (mine.filter((p) => !p.took && Date.now() - p.at < HOUR).length >= PROMPTS_PER_HOUR) {
    log.web.info('browser sign-in ask: rang this tab often enough, the Browser view still asks', { device: input.device, owner: input.owner, tab: input.tab })
    return
  }
  // A tab asking twice in a moment rings once.
  const slot = `${input.device}:${input.tab}:${input.owner}`
  if (ringing.has(slot)) return
  ringing.add(slot)
  try {
    const store = await import('../approvals/store.js')
    const requester = await input.requester()
    // The ask ended while that was read (they took the tab over): nothing to ring for.
    if (!openAsk(input.device, input.tab, input.owner)) return
    // What they read is the ask as it stands (a passkey's ask on a tab the agent asked for first is the passkey's).
    const words = signInWords({ kind: ask.kind, site: input.host ?? ask.site, note: ask.note, taskTitle: requester.taskTitle, browser: input.browser })
    const made = await store.createApproval({
      what: words.what, detail: words.detail, detailRole: 'summary',
      // A step only the person's hands can take, whatever the Approvals switch says: no "stop asking me".
      outsideSwitch: true,
      // Open until they answer; it is withdrawn when the ask ends another way.
      timeoutMs: HOUR, untilBack: true, requester, ...(input.testRun ? { testRun: input.testRun } : {}),
    })
    const site = input.host ?? ask.site
    prompts.set(made.approval.id, { owner: input.owner, device: input.device, tab: input.tab, at: Date.now(), ...(site ? { site } : {}), ...(ask.kind ? { kind: ask.kind } : {}) })
    log.web.info('browser sign-in ask: the person is asked', { device: input.device, owner: input.owner, tab: input.tab, site, kind: ask.kind ?? 'sign-in', approvalId: made.approval.id })
    // The ask ended while the approval was made: withdrawn like any other.
    if (!openAsk(input.device, input.tab, input.owner)) withdraw(input, 'The tab is past that step')
  } catch (err) {
    // Too many asks open, or the store in trouble: the Browser view still asks.
    log.web.warn('browser sign-in ask: the approval was not made', { device: input.device, owner: input.owner, tab: input.tab, error: err instanceof Error ? err.message : String(err) })
  } finally {
    ringing.delete(slot)
  }
}

function withdraw(o: { owner: string; device: string; tab: number }, reason: string, took = false): void {
  for (const [id, p] of prompts) {
    if (p.ended || !sameTab(p, o)) continue
    p.ended = Date.now()
    if (took) p.took = true
    prompts.changed()
    void import('../approvals/store.js').then((s) => s.cancelInternal(id, reason)).catch((err) => log.web.warn('browser sign-in ask: withdrawing its approval failed', { approvalId: id, error: String(err) }))
  }
}

/** The person took the tab over in the Browser view: the approval that asked for the same is moot. */
export function signInTaken(device: string, tab: number, owner: string): void {
  withdraw({ owner, device, tab }, 'You took the tab over', true)
}

export interface RingDeps {
  /** The person's Take over, as the Browser view does it: false when the browser is away or too old. */
  takeOver: (at: { owner: string; device: string; tab: number }) => Promise<boolean>
}

/** The person's answer on the approval: yes is their Take over, no ends the ask as stopped. */
export async function onSignInAnswer(a: Pick<ApprovalView, 'id' | 'status'>, deps: RingDeps): Promise<void> {
  const p = prompts.get(a.id)
  if (!p || p.ended || a.status === 'pending') return
  p.ended = Date.now()
  prompts.changed()
  if (a.status === 'denied') {
    if (endSignIn(p.device, p.tab, 'stopped', p.owner)) ownerChanged(p.owner)
    return
  }
  if (a.status !== 'approved') return
  p.took = true
  prompts.changed()
  if (tabOwner(p.device, p.tab) !== p.owner) {
    log.web.info('browser sign-in ask: approved, but the tab is no longer the task\'s', { device: p.device, owner: p.owner, tab: p.tab })
    return
  }
  // An ask swept since (the person came back after its hour): the same tab asks again, so their Done ends it.
  if (!openAsk(p.device, p.tab, p.owner)) askSignIn({ owner: p.owner, device: p.device, tab: p.tab, ...(p.kind ? { kind: p.kind } : {}), ...(p.site ? { site: p.site } : {}) })
  const took = await deps.takeOver(p).catch((err) => {
    log.web.warn('browser sign-in ask: the take-over failed', { device: p.device, owner: p.owner, tab: p.tab, error: err instanceof Error ? err.message : String(err) })
    return false
  })
  log.web.info('browser sign-in ask: approved', { device: p.device, owner: p.owner, tab: p.tab, took })
  ownerChanged(p.owner)
  void import('../approvals/store.js').then((s) => s.noteAskerRead(a.id)).catch(() => undefined)
}

let started = false
/** Once, when a browser is here (routes/browser-view-v1.ts): the approvals' answers and the asks' ends are heard. */
export function initSignInRing(deps: RingDeps): void {
  if (started) return
  started = true
  onSignInEnded((ask) => {
    withdraw(ask, ask.end?.why === 'done' ? 'You signed in' : ask.end?.why === 'stopped' ? 'You stopped the agent in that tab' : 'The tab is past that step', ask.end?.why === 'done')
  })
  bus.subscribe('browser-sign-in-ring', (event) => {
    const a = (event.data as { approval?: ApprovalView } | undefined)?.approval
    if (a && prompts.has(a.id)) void onSignInAnswer(a, deps)
  }, { global: true, interest: ['approval:changed'] })
}

/** The asks rung so far are forgotten; what hears the answers stays. */
export function _resetSignInRingForTesting(): void {
  prompts.clear()
  ringing.clear()
}
