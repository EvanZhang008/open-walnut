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
 * A page waits for the person only so long (sign-in-late.ts; 2026-12-05, "the handed-over page
 * expired with no reminder"). Once a passkey's held request ran out, its card is replaced by one
 * that says so (`lapse`, the one reminder); their yes on that card is "ready": the ask ends as
 * ready, the task is woken to do the step again, and the tab goes to them the moment the page asks
 * (`readyTakeOver`), with no second card. And an answer of theirs that no call of the agent's read
 * (ready, Done) is told to the task (`tellUnheard`).
 *
 * A tab that went to the person and was left unfinished (their yes came from a phone, away from
 * that computer) gets one card saying where it waits (`remind`); its Approve brings the tab to the
 * front again, its Deny gives the tab back to the agent.
 *
 * It asks whatever the Approvals switch says: nothing here is an agent's step waiting for a yes,
 * it is a step only the person's hands can take (as a host's sign-in letter is).
 */
import { bus } from '../event-bus.js'
import { keptMap } from '../kept-asks.js'
import { log } from '../../logging/index.js'
import { siteKey } from '../vault/url-match.js'
import { homeWritesStopped } from '../../lib/leader-clocks.js'
import { askSignIn, endSignIn, endedAsks, getAsk, markDoneSaid, markHeard, markLapsed, markNotStill, markRung, markStill, markTaken, markUnrung, onSignInEnded, openAsk, openAsks, type SignInAsk } from './sign-in-ask.js'
import { endNote, grantReady, idleAsks, lapsedAsks, lateWords, readyNote, stillWords, taskSession, takeReady, tellTask } from './sign-in-late.js'
import { ownerChanged, tabOwner } from './hub.js'
import { givenDue, type GivenDeps } from './sign-in-given.js'
import type { ApprovalRequester, ApprovalView } from '../approvals/types.js'

interface Prompt {
  owner: string; device: string; tab: number; site?: string; kind?: 'passkey'; at: number; ended?: number
  /** The person took it up (Approve, Take over, Done): a ring they wanted. */
  took?: true
  /** The card that replaced a passkey's once its page stopped waiting: the one reminder of that ask. */
  late?: true
  /** The card that reminds them of a tab that went to them and waits, unfinished, at their computer. */
  still?: true
  /** The browser's name, for the words of the card that replaces this one. */
  browser?: string
  testRun?: string
}
/** The approvals asked for a sign-in, by approval id; kept across a restart, as the asks are (the store's name is from its first kind). */
const prompts = keptMap<Prompt>('browser-passkey-prompts')
/**
 * A tab that asks again and again rings the person this often at most; its ask still shows in the
 * Browser view. Only rings they did not take up count (denied, or ended with the tab): a task whose
 * sign-ins they answer rings for each.
 */
export const PROMPTS_PER_HOUR = 3
/** And one task, over all its tabs, this often (a tab closed and opened again is a new tab). */
export const OWNER_PROMPTS_PER_HOUR = 6
/** The tabs whose approval is being made right now (a moment each; nothing to keep across a restart). */
const ringing = new Set<string>()
const HOUR = 60 * 60_000
const DAY = 24 * HOUR

function sweep(now = Date.now()): void {
  for (const [id, p] of prompts) if (now - (p.ended ?? p.at) > (p.ended ? DAY : 31 * DAY)) prompts.delete(id)
}

const sameTab = (p: Prompt, o: { owner: string; device: string; tab: number }) => p.owner === o.owner && p.device === o.device && p.tab === o.tab

/** The agent's line as one plain line: a page it read can have written it, so nothing in it ends the quote or starts a line of its own. */
function oneLine(note: string): string {
  return note.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/["\u201c\u201d\u201e\u00ab\u00bb]/g, '\'').replace(/\s+/g, ' ').trim().slice(0, 300)
}

/**
 * The words the person reads on the approval. `site`: the tab's own address, never a name an agent
 * or a page gave. `note`: the agent's own line on what to sign in to, last and marked as its words.
 */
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
      `${where}. Sign in there, then ${done}.`,
      deny,
      ...(o.note && oneLine(o.note) ? [`The agent's own words, not Walnut's: "${oneLine(o.note)}"`] : []),
    ].join('\n'),
  }
}

export interface AskInput {
  owner: string
  device: string
  tab: number
  kind?: 'passkey'
  /** The tab's own address as its browser reads it: the only site the person's card names (none read, the card names none). */
  host?: string
  /** The site as the agent named it: on the task's Browser view and in the agent's answers only. */
  site?: string
  note?: string
  browser?: string
  requester: () => Promise<ApprovalRequester>
  testRun?: string
}

/**
 * The person is asked to sign in on this tab: its sign-in ask (made before this returns; an open
 * one there is the same ask) and the approval that rings them (once per ask). `rang` settles when
 * the approval is made (true, also when one already asks for it) or was not (false: too often, or
 * the store in trouble; the Browser view still asks, and the agent is told nobody was rung).
 */
export function askPerson(input: AskInput): { ask: SignInAsk; rang: Promise<boolean> } {
  sweep()
  const had = openAsk(input.device, input.tab, input.owner)
  // On the ask (the Browser view's words, the agent's answers): the site as the agent named it, as before; the card names the tab's own address.
  const site = input.site ?? input.host
  // The site a later step is compared with (its registrable name: a sign-in moves between its own hosts).
  const page = input.kind === 'passkey' && input.host ? siteKey(`https://${input.host}`)?.domain : undefined
  const ask = askSignIn({
    owner: input.owner, device: input.device, tab: input.tab,
    ...(input.kind ? { kind: input.kind } : {}), ...(site ? { site } : {}), ...(input.note ? { note: input.note } : {}), ...(page ? { page } : {}),
  })
  // Asked on a tab the person has already (they took it over before the agent asked): it waits on
  // them at that computer from now, as an ask whose tab went to them does.
  if (!ask.takenAt && deps?.driving(input)) markTaken(input.device, input.tab, input.owner)
  return { ask, rang: ring(input, ask, had?.id !== ask.id) }
}

/** `fresh`: the ask was made just now (none was open on the tab). */
async function ring(input: AskInput, ask: SignInAsk, fresh: boolean): Promise<boolean> {
  // The person has the tab in front of them (their Take over, or their "ready"): nothing to ring for.
  if (deps?.driving(input)) return false
  const open = [...prompts.values()].filter((p) => sameTab(p, input) && !p.ended)
  if (open.length) {
    // A card left by an ask that is gone (swept after its hour, with nothing to end it), or one that
    // asks for the wrong thing (the agent asked for a sign-in, and the page now asks for a passkey):
    // withdrawn, uncounted, and the person is asked for what the tab needs now.
    const stale = fresh || (ask.kind === 'passkey' && open.every((p) => p.kind !== 'passkey'))
    if (!stale) { markRung(ask.id); return true }
    withdraw(input, fresh ? 'The tab is past that step' : 'The page asks for your passkey now', true)
  }
  const now = Date.now()
  const unanswered = [...prompts.values()].filter((p) => !p.took && now - p.at < HOUR && p.owner === input.owner)
  if (unanswered.filter((p) => sameTab(p, input)).length >= PROMPTS_PER_HOUR || unanswered.length >= OWNER_PROMPTS_PER_HOUR) {
    log.web.info('browser sign-in ask: rang often enough, the Browser view still asks', { device: input.device, owner: input.owner, tab: input.tab, inTab: unanswered.filter((p) => sameTab(p, input)).length, ofTask: unanswered.length })
    // A card it had before (withdrawn above) is not there now.
    markUnrung(ask.id)
    return false
  }
  // A tab asking twice in a moment rings once.
  const slot = `${input.device}:${input.tab}:${input.owner}`
  if (ringing.has(slot)) return true
  ringing.add(slot)
  try {
    const requester = await input.requester()
    // The ask as it stands now (it ended while that was read: nothing to ring for; a passkey's ask
    // on a tab the agent asked for first is the passkey's).
    const cur = openAsk(input.device, input.tab, input.owner)
    if (!cur) return false
    ask = cur
    const words = signInWords({ kind: ask.kind, site: input.host, note: ask.note, taskTitle: requester.taskTitle, browser: input.browser })
    const made = await card(words, requester, input.testRun)
    const site = input.host
    prompts.set(made.approval.id, {
      owner: input.owner, device: input.device, tab: input.tab, at: Date.now(), ...(site ? { site } : {}), ...(ask.kind ? { kind: ask.kind } : {}),
      ...(input.browser ? { browser: input.browser } : {}), ...(input.testRun ? { testRun: input.testRun } : {}),
    })
    log.web.info('browser sign-in ask: the person is asked', { device: input.device, owner: input.owner, tab: input.tab, site, kind: ask.kind ?? 'sign-in', approvalId: made.approval.id })
    // The ask ended while the approval was made: withdrawn like any other.
    if (!openAsk(input.device, input.tab, input.owner)) { withdraw(input, 'The tab is past that step'); return false }
    markRung(ask.id, await cardOnly(requester.taskId))
    return true
  } catch (err) {
    // Too many asks open, or the store in trouble: the Browser view still asks.
    log.web.warn('browser sign-in ask: the approval was not made', { device: input.device, owner: input.owner, tab: input.tab, error: err instanceof Error ? err.message : String(err) })
    return false
  } finally {
    ringing.delete(slot)
  }
}

/** The one card a sign-in asks with (the first, and the one that replaces it once the page stopped waiting). */
async function card(words: { what: string; detail: string }, requester: ApprovalRequester, testRun: string | undefined) {
  const store = await import('../approvals/store.js')
  return store.createApproval({
    what: words.what, detail: words.detail, detailRole: 'summary',
    // A step only the person's hands can take, whatever the Approvals switch says: no "stop asking me".
    outsideSwitch: true,
    // Open until they answer; it is withdrawn when the ask ends another way.
    timeoutMs: HOUR, untilBack: true, requester, ...(testRun ? { testRun } : {}),
  })
}

/** Whether the card is all the person got: quiet mode (their Focus) holds the notification outside Walnut's window. */
async function cardOnly(taskId: string | undefined): Promise<boolean> {
  try {
    return await (await import('../push/quiet-hold.js')).quietHoldsPushNow({ taskId })
  } catch { return false }
}

/** `took`: the person took it up, or the card was replaced: not one of the rings the hourly limit counts. */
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
  /** The person's Take over, as the Browser view does it: false when the browser is away or too old. `from`: their yes on the card, or their "ready" a moment ago. */
  takeOver: (at: { owner: string; device: string; tab: number }, from: 'approval' | 'ready') => Promise<boolean>
  /** Whether the person has the tab now (they took it over). */
  driving: (at: { owner: string; device: string; tab: number }) => boolean
  /** The tab goes back to the agent (their no on the reminder of a tab left with them). */
  handBack: (at: { owner: string; device: string; tab: number }) => Promise<void>
  /** The browser takes the tab back for the agent unless the person used it since their passkey was given (sign-in-given.ts). */
  handBackIfQuiet: GivenDeps['handBackIfQuiet']
  /** Who asks, as a card names them: the task and its session. */
  requester: (owner: string) => Promise<ApprovalRequester>
}
let deps: RingDeps | undefined

/**
 * The page of a passkey's ask stopped waiting for the person: the agent's answers and the Browser
 * view say so from now, and the card that promised "Approve and the prompt shows" is replaced by
 * one that asks them to say when they are at the computer. Once per ask: the one reminder.
 */
async function lapse(a: SignInAsk, d: RingDeps): Promise<void> {
  markLapsed(a.id)
  ownerChanged(a.owner)
  const open = [...prompts.values()].filter((p) => sameTab(p, a) && !p.ended)
  // Never rung (it rang too often), or reminded already: the Browser view and the agent's answers say it.
  if (!open.length || open.some((p) => p.late)) return
  const first = open[0]
  withdraw(a, 'The page stopped waiting for your passkey', true)
  try {
    const requester = await d.requester(a.owner)
    // The page asked again, or the ask ended, while that was read: the next ask rings as any other.
    if (!openAsk(a.device, a.tab, a.owner)?.lapsed) return
    const made = await card(lateWords({ site: first.site, taskTitle: requester.taskTitle, browser: first.browser }), requester, first.testRun)
    const { ended: _ended, took: _took, still: _still, ...kept } = first
    prompts.set(made.approval.id, { ...kept, at: Date.now(), late: true, kind: 'passkey' })
    log.web.info('browser sign-in ask: the page stopped waiting, the person is asked to say when they are ready', { device: a.device, owner: a.owner, tab: a.tab, site: first.site, approvalId: made.approval.id })
    if (!openAsk(a.device, a.tab, a.owner)) { withdraw(a, 'The tab is past that step'); return }
    markRung(a.id, await cardOnly(requester.taskId))
  } catch (err) {
    // Its first card is gone and none replaced it: the agent is not told of a card that is not there.
    markUnrung(a.id)
    log.web.warn('browser sign-in ask: the reminder was not made', { device: a.device, owner: a.owner, tab: a.tab, error: err instanceof Error ? err.message : String(err) })
  }
}

/** Every passkey ask whose page stopped waiting by `now` is marked and its card replaced; the asks it found. */
export async function lapseDue(now = Date.now()): Promise<string[]> {
  const d = deps
  if (!d) return []
  const due = lapsedAsks(now, (a) => d.driving(a))
  await Promise.all(due.map((a) => lapse(a, d)))
  return due.map((a) => a.id)
}

/** The asks whose reminder is being made, or was tried since the tab went to them: one try per time (in memory; a restart tries once more). A reminder that was made is on the ask (`reminded`): never a second one. */
const reminding = new Map<string, number>()

/**
 * The tab went to the person and nothing was finished there (sign-in-late.ts): they may have said
 * yes far from that computer, or finished and not pressed Done. One card asks whether they
 * finished (its Approve is their Done); it is withdrawn with the ask. Not one of the rings the
 * hourly limit counts: it follows their own act, once per ask.
 */
async function remind(a: SignInAsk, d: RingDeps, now: number): Promise<void> {
  if (reminding.get(a.id) === a.takenAt) return
  reminding.set(a.id, a.takenAt ?? 0)
  const takenAt = a.takenAt
  // The site and browser as this ask's last card named them: the tab's own address, never the
  // agent's name for it. A card of an earlier ask on the tab counts only for the same site (the ask
  // made as the tab went to them after their "ready" has no card of its own).
  const cards = [...prompts.values()].filter((p) => sameTab(p, a)).sort((x, y) => y.at - x.at)
  const last = cards.find((p) => p.at >= a.at) ?? cards.find((p) => !!a.page && !!p.site && siteKey(`https://${p.site}`)?.domain === a.page)
  const site = last?.site ?? a.page
  // Done, or the tab went to them anew, meanwhile: this reminder is for a time that is over.
  const current = () => {
    const cur = openAsk(a.device, a.tab, a.owner)
    return !!cur && cur.id === a.id && cur.takenAt === takenAt && d.driving(a)
  }
  try {
    const requester = await d.requester(a.owner)
    if (!current()) return
    const made = await card(stillWords({ site, taskTitle: requester.taskTitle, browser: last?.browser, kind: a.kind, sinceMs: now - (takenAt ?? now) }), requester, last?.testRun)
    prompts.set(made.approval.id, {
      owner: a.owner, device: a.device, tab: a.tab, at: Date.now(), still: true, took: true,
      ...(site ? { site } : {}), ...(a.kind ? { kind: a.kind } : {}), ...(last?.browser ? { browser: last.browser } : {}), ...(last?.testRun ? { testRun: last.testRun } : {}),
    })
    log.web.info('browser sign-in ask: the tab is with the person and nothing was finished, they are reminded where it waits', { device: a.device, owner: a.owner, tab: a.tab, site, approvalId: made.approval.id, sinceSec: Math.round((now - (takenAt ?? now)) / 1000) })
    // (Their Take over while the card was made withdrew the tab's cards before this one was there.)
    if (!current() || !markStill(a.id, takenAt)) { withdraw(a, 'The tab is past that step', true); return }
    markRung(a.id, await cardOnly(requester.taskId))
    ownerChanged(a.owner)
  } catch (err) {
    log.web.warn('browser sign-in ask: the reminder of a tab left with the person was not made', { device: a.device, owner: a.owner, tab: a.tab, error: err instanceof Error ? err.message : String(err) })
  }
}

/** The asks whose tab is being given back after their Done on the reminder. */
const finishing = new Set<string>()

/**
 * Their Done, said on the reminder card: the agent gets the tab back, then the ask ends as done.
 * Never done while the tab is still theirs in the browser (the computer asleep, their yes from a
 * phone): the agent would be told the tab is its own, be refused there, and ask them again. Their
 * Done is kept on the ask instead, and given to the browser as soon as it answers (`doneDue`).
 */
async function finishDone(a: SignInAsk, d: RingDeps, first: boolean): Promise<boolean> {
  if (finishing.has(a.id)) return false
  finishing.add(a.id)
  try {
    if (d.driving(a)) {
      try {
        await d.handBack(a)
      } catch (err) {
        if (first) log.web.warn('browser sign-in ask: their Done on the reminder is kept, the browser did not take the tab back yet', { device: a.device, owner: a.owner, tab: a.tab, error: err instanceof Error ? err.message : String(err) })
        markDoneSaid(a.id)
        return false
      }
    }
    const cur = openAsk(a.device, a.tab, a.owner)
    if (!cur || cur.id !== a.id) return false
    if (!first) log.web.info('browser sign-in ask: the browser took the tab back, their Done on the reminder ends the ask', { device: a.device, owner: a.owner, tab: a.tab })
    return !!endSignIn(a.device, a.tab, 'done', a.owner)
  } finally {
    finishing.delete(a.id)
  }
}

/** Every Done said on a reminder that the browser did not take yet is tried again; the asks it ended. */
export async function doneDue(): Promise<string[]> {
  const d = deps
  if (!d) return []
  const due = openAsks().filter((a) => a.doneSaid)
  const ended = await Promise.all(due.map((a) => finishDone(a, d, false)))
  const ids = due.filter((_, i) => ended[i]).map((a) => a.id)
  for (const a of due.filter((_, i) => ended[i])) ownerChanged(a.owner)
  return ids
}

/** Every ask whose tab went to the person and was left unfinished by `now` gets its one reminder; the asks it found. */
export async function remindDue(now = Date.now()): Promise<string[]> {
  const d = deps
  if (!d) return []
  const due = idleAsks(now, (a) => d.driving(a))
  await Promise.all(due.map((a) => remind(a, d, now)))
  return due.map((a) => a.id)
}

/** Every tab left alone since its passkey was given goes back to the agent (sign-in-given.ts); the asks that ended. */
export async function givenDueNow(now = Date.now()): Promise<string[]> {
  return deps ? givenDue(deps, now) : []
}

/**
 * The page in this tab asks for a passkey within the minutes after the person said they are ready
 * (their yes on the late card): the tab goes to them now, as their Take over, with no card. The
 * ask is made first, so their Done ends it. Null: they did not say so, or the take-over failed
 * (the ask is then rung as any other).
 */
export async function readyTakeOver(input: AskInput): Promise<SignInAsk | null> {
  const d = deps
  // Only for the site their card named: a page of another site that asks in those minutes rings as any other.
  const page = input.host ? siteKey(`https://${input.host}`)?.domain : undefined
  if (!d || !takeReady(input.owner, input.device, page)) return null
  const site = input.site ?? input.host
  const ask = askSignIn({ owner: input.owner, device: input.device, tab: input.tab, kind: 'passkey', ...(site ? { site } : {}), ...(page ? { page } : {}) })
  const took = await d.takeOver(input, 'ready').catch((err) => {
    log.web.warn('browser sign-in ask: the ready take-over failed', { device: input.device, owner: input.owner, tab: input.tab, error: err instanceof Error ? err.message : String(err) })
    return false
  })
  log.web.info('browser sign-in ask: the person was ready, the tab went to them as the page asked', { device: input.device, owner: input.owner, tab: input.tab, took })
  if (!took) return null
  // A card still open for this tab (an earlier ask's) asks for what they now have.
  withdraw(input, 'You said you were ready: the tab is in front of you', true)
  ownerChanged(input.owner)
  return ask
}

/** How long after an ask ended the agent may still read it in an answer of its own before its task is told. */
export const TELL_AFTER_MS = 15_000
let tellAfter = TELL_AFTER_MS
/** After a restart, an unread end this recent still had its tell to come. */
const REARM_MS = 4 * TELL_AFTER_MS

/**
 * The person's answer reaches the task: an ask that ended with their answer (ready, Done, no:
 * sign-in-late.ts END_TOLD), which no call of the agent's read (it gave up waiting), is told to
 * the task's session, which wakes it. True when it was told now.
 */
export async function tellIfUnheard(id: string): Promise<boolean> {
  const ask = getAsk(id)
  const note = ask && !ask.heard && deps ? endNote(ask) : null
  if (!ask || !note || !deps) return false
  try {
    const told = await tellTask(await deps.requester(ask.owner), note.outcome, note.body, note.about)
    // Told once: a restart within its ten minutes does not tell it again.
    if (told) markHeard(id)
    return told
  } catch (err) {
    log.web.warn('browser sign-in ask: telling the task failed', { owner: ask.owner, error: err instanceof Error ? err.message : String(err) })
    return false
  }
}

function tellUnheard(ask: SignInAsk): void {
  if (!endNote(ask)) return
  const t = setTimeout(() => { void tellIfUnheard(ask.id) }, tellAfter)
  t.unref?.()
}

/** The person's answer on the approval: yes is their Take over, no ends the ask as stopped. */
export async function onSignInAnswer(a: Pick<ApprovalView, 'id' | 'status'>, deps: RingDeps): Promise<void> {
  const p = prompts.get(a.id)
  if (!p || p.ended || a.status === 'pending') return
  p.ended = Date.now()
  prompts.changed()
  if (a.status === 'denied') {
    // Their no on the reminder of a tab left with them: the agent gets the tab back first, then the
    // answer, so its next step there is not refused as theirs. (A browser that does not answer keeps
    // the tab theirs: the agent's step there says so, and their Done or Stop on the tab still works.)
    if (deps.driving(p) && openAsk(p.device, p.tab, p.owner)) {
      await deps.handBack(p).catch((err) => log.web.warn('browser sign-in ask: handing the tab back after their no failed', { device: p.device, owner: p.owner, tab: p.tab, error: err instanceof Error ? err.message : String(err) }))
    }
    if (endSignIn(p.device, p.tab, 'stopped', p.owner)) {
      ownerChanged(p.owner)
      // The ask's own end tells the agent (its waiting call, or its task: tellIfUnheard), in the
      // words of a sign-in: not a second time as "your approval request", which it never made.
      void import('../approvals/store.js').then((s) => s.noteAskerRead(a.id)).catch(() => undefined)
    }
    return
  }
  if (a.status !== 'approved') {
    // The reminder ran out unanswered: the agent is not told of a card that is gone.
    if (p.still) {
      const open = openAsk(p.device, p.tab, p.owner)
      if (open) { markNotStill(open.id); markUnrung(open.id); ownerChanged(p.owner) }
    }
    return
  }
  if (tabOwner(p.device, p.tab) !== p.owner) {
    log.web.info('browser sign-in ask: approved, but the tab is no longer the task\'s', { device: p.device, owner: p.owner, tab: p.tab })
    return
  }
  // Their yes on the reminder of a tab left with them is their Done: the agent gets the tab back,
  // then the answer (as for their no, above). Never a second take-over: 2026-12-13 they had finished,
  // pressed Approve, the tab came up again and a second reminder followed.
  if (p.still) {
    const waits = openAsk(p.device, p.tab, p.owner)
    const ended = waits ? await finishDone(waits, deps, true) : false
    log.web.info('browser sign-in ask: their yes on the reminder is their Done', { device: p.device, owner: p.owner, tab: p.tab, ended })
    ownerChanged(p.owner)
    void import('../approvals/store.js').then((s) => s.noteAskerRead(a.id)).catch(() => undefined)
    return
  }
  // The page stopped waiting before this yes (sign-in-late.ts): bringing the tab up now shows them a
  // dead page. Their yes is "ready": the task does the step again, and the tab goes to them as the
  // page asks. With no session of the task's to do that, the tab comes up as before.
  const open = openAsk(p.device, p.tab, p.owner)
  // (A passkey's ask swept after its hour is long past its page's few minutes.)
  // The site their yes is for: the one the card named. With none named, the tab comes up as before.
  const page = open?.page ?? (p.site ? siteKey(`https://${p.site}`)?.domain : undefined)
  // (A tab they have already is not asked again by the agent: their yes there brings it to the front, below.)
  const requester = page && !deps.driving(p) && (open ? open.lapsed : p.kind === 'passkey') ? await deps.requester(p.owner).catch(() => null) : null
  if (page && requester && await taskSession(requester).catch(() => null)) {
    grantReady(p.owner, p.device, page)
    p.took = true
    prompts.changed()
    // Its end reaches the agent's waiting call, or its task a moment later (tellUnheard); with the ask swept, the task is told here.
    if (!endSignIn(p.device, p.tab, 'ready', p.owner)) void tellTask(requester, 'ready', readyNote({ site: p.site }), `the person is ready for the passkey step${p.site ? ` (${p.site})` : ''}`)
    log.web.info('browser sign-in ask: approved after the page stopped waiting, the task does the step again', { device: p.device, owner: p.owner, tab: p.tab, askOpen: !!open })
    ownerChanged(p.owner)
    void import('../approvals/store.js').then((s) => s.noteAskerRead(a.id)).catch(() => undefined)
    return
  }
  // An ask swept since (the person came back after its hour): the same tab asks again, so their Done ends it.
  if (!open) askSignIn({ owner: p.owner, device: p.device, tab: p.tab, ...(p.kind ? { kind: p.kind } : {}), ...(p.site ? { site: p.site } : {}) })
  const took = await deps.takeOver(p, 'approval').catch((err) => {
    log.web.warn('browser sign-in ask: the take-over failed', { device: p.device, owner: p.owner, tab: p.tab, error: err instanceof Error ? err.message : String(err) })
    return false
  })
  // A ring they took up is not one the hourly limit counts.
  if (took) { p.took = true; prompts.changed() }
  log.web.info('browser sign-in ask: approved', { device: p.device, owner: p.owner, tab: p.tab, took })
  ownerChanged(p.owner)
  void import('../approvals/store.js').then((s) => s.noteAskerRead(a.id)).catch(() => undefined)
}

/** How often the open passkey asks are looked at for a page that stopped waiting. */
const LAPSE_CHECK_MS = 15_000

let started = false
/** Once, when a browser is here (routes/browser-view-v1.ts): the answers on the cards and the asks' ends are heard, and a page that stopped waiting is noticed. */
export function initSignInRing(d: RingDeps): void {
  deps = d
  if (started) return
  started = true
  onSignInEnded((ask) => {
    const why = ask.end?.why
    // Every ending leaves a row: a hand-off is walked in the log afterwards (a closed tab left none, 2026-12-14).
    log.web.info('browser sign-in ask: ended', { device: ask.device, owner: ask.owner, tab: ask.tab, why, ...(ask.site ? { site: ask.site } : {}), kind: ask.kind ?? 'sign-in', ...(ask.takenAt ? { takenSec: Math.round((Date.now() - ask.takenAt) / 1000) } : {}), ...(ask.auto ? { auto: true } : {}) })
    withdraw(ask, why === 'done' ? (ask.auto ? 'Your passkey was given, and the tab went back to the agent' : 'You signed in') : why === 'ready' ? 'You said you are ready' : why === 'stopped' ? 'You stopped the agent in that tab' : 'The tab is past that step', why === 'done' || why === 'ready')
    tellUnheard(ask)
    reminding.delete(ask.id)
  })
  // An answer of theirs from the moment before a restart, whose tell was still to come: told now.
  // (An older end was told, or read, before the restart; one kept by a version before `heard` too.)
  for (const ask of endedAsks()) if (!ask.heard && Date.now() - (ask.end?.at ?? 0) < REARM_MS) tellUnheard(ask)
  bus.subscribe('browser-sign-in-ring', (event) => {
    const a = (event.data as { approval?: ApprovalView } | undefined)?.approval
    if (a && prompts.has(a.id) && deps) void onSignInAnswer(a, deps)
  }, { global: true, interest: ['approval:changed'] })
  // (A leader switch's stop began: nothing more is written to the home.)
  const t = setInterval(() => {
    if (homeWritesStopped()) return
    void lapseDue().catch(() => undefined)
    void remindDue().catch(() => undefined)
    void doneDue().catch(() => undefined)
    void givenDueNow().catch(() => undefined)
  }, LAPSE_CHECK_MS)
  t.unref?.()
}

/** The asks rung so far are forgotten; what hears the answers stays. */
export function _resetSignInRingForTesting(): void {
  prompts.clear()
  ringing.clear()
  reminding.clear()
  finishing.clear()
}

/** Tests: what the ring reaches the browser and the task through; answers what it was. */
export function _setRingDepsForTesting(d: RingDeps | undefined): RingDeps | undefined {
  const was = deps
  deps = d
  return was
}

/** Tests: how soon an unread end is told to the task. */
export function _setTellAfterForTesting(ms = TELL_AFTER_MS): void {
  tellAfter = ms
}
