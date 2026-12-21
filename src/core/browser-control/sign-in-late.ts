/**
 * A hand-off that outlives its page. A page waits for the person only so long: its passkey request
 * is held a few minutes (the extension's HOLD_MS), a sign-in's challenge expires, and the agent's
 * own wait ends. 2026-12-05: the person's notification was held by their Focus, the page's request
 * ran out after 4 minutes, the agent gave up at 10, and the card still read "Approve: the passkey
 * prompt shows" an hour later; their Approve then, on their phone, brought an expired page up on a
 * computer and told the task nothing ("the handed-over page expired with no reminder").
 *
 * So, for the whole class (an ask whose page stopped waiting before the person answered):
 *   - the ask knows it: `lapsed`, once a passkey's held request ran out with the person not on the
 *     tab (`lapsedAsks`); the card is then replaced by one that says so and asks them to say when
 *     they are at the computer (sign-in-ring.ts), the one reminder they get;
 *   - their yes on that card ends the ask as `ready` and holds for READY_MS: the agent does the
 *     step again, and the tab goes to them the moment the page asks, with no second card
 *     (`grantReady` / `takeReady`, read by POST /browser/passkey);
 *   - their answer always reaches the task: an ask's end (ready, or Done) that no call of the
 *     agent's read within a moment is told to the task's session, which wakes it (`tellTask`);
 *   - the agent is told where the person was really asked (`whereAsked`): a card in Walnut only
 *     while quiet mode holds the notification, and the name of the button they press.
 *
 * And a tab that went to the person and was left there. Their yes on a card can come from their
 * phone, far from the computer the tab comes up on; nothing lapses then (the tab is theirs) and
 * nobody is there to press Done. So every way a tab goes to them (TAKEN_REMINDS) starts a clock:
 * with no Done after TAKEN_IDLE_MS they get one card, once per ask, asking whether they finished
 * there: its Approve is their Done (`stillWords`, sign-in-ring.ts `remind`); the agent is told they
 * may be away (`stillNote`), and the ask is kept for days, so their Done, whenever it comes, still
 * reaches the task. (2026-12-13, real use: they had finished and not pressed Done, twice; the first
 * card's Approve only brought the tab up again, and a second card followed: "why u keep asking".)
 */
import { log } from '../../logging/index.js'
import type { ApprovalRequester } from '../approvals/types.js'
import { askGoneSince, openAsk, openAsks, type SignInAsk, type SignInEnd } from './sign-in-ask.js'
import { BrowserError, tabOwner } from './hub.js'
import { siteKey } from '../vault/url-match.js'
import { AUTO_STEP, END_SAID, END_STEP, READY_MS, readyNote, siteOfAsk } from './sign-in-end-words.js'

/** How long the extension holds a page's passkey request (packages/browser-extension/src/agent-passkey-page.ts HOLD_MS; a test keeps the two equal). */
export const PASSKEY_HOLD_MS = 4 * 60_000
/** The request is let go in the page a moment before Walnut says so. */
const LAPSE_SLACK_MS = 10_000
export { READY_MS, readyNote }

/**
 * How long the page of each kind of ask waits for the person, or why nothing of Walnut's runs out
 * there. A new kind of ask is decided here (a test reads the kinds from sign-in-ask.ts).
 */
export const PAGE_WAITS: Record<NonNullable<SignInAsk['kind']> | 'sign-in', number | string> = {
  passkey: PASSKEY_HOLD_MS,
  'sign-in': 'the agent\'s own ask (a code to their phone, a QR scan): Walnut holds nothing of the page\'s, and the person signs in from whatever the page shows when they take the tab',
}

/**
 * Every way an ask ends: told to the task when no call of its agent's read it, or why not. The
 * person's answer never stays with Walnut alone (2026-12-05: their yes an hour later woke nobody).
 */
export const END_TOLD: Record<SignInEnd, true | string> = {
  done: true,
  ready: true,
  stopped: true,
  gone: 'not the person\'s answer: the tab closed, went to another site or to another task; the agent\'s own step that did it says so in its answer (goneByStepNote), and otherwise its next step in the tab',
}

/**
 * Every way a tab goes to the person (routes/browser-view-v1.ts takeOver `from`): whether a tab
 * left unfinished there gets the reminder, or why not. They can say yes from any device, so no way
 * is known to have them at that computer. A new way is decided here (a test reads the ways).
 */
export const TAKEN_REMINDS: Record<'view' | 'approval' | 'ready', true | string> = {
  view: true,
  approval: true,
  ready: true,
}

/** How long a tab is left with the person, nothing finished, before they are reminded where it waits. */
export const TAKEN_IDLE_MS = 5 * 60_000

/** The open asks whose tab went to the person this long ago, still theirs, never reminded of. */
export function idleAsks(now: number, driving: (a: SignInAsk) => boolean): SignInAsk[] {
  return openAsks().filter((a) => a.takenAt !== undefined && !a.still && !a.reminded && now - a.takenAt >= TAKEN_IDLE_MS && driving(a))
}

/** "about 5 minutes", "about 2 hours": how long ago, for a person. */
function ago(ms: number): string {
  const min = Math.max(1, Math.round(ms / 60_000))
  if (min < 90) return `${min} minute${min === 1 ? '' : 's'}`
  const h = Math.round(min / 60)
  return `${h} hour${h === 1 ? '' : 's'}`
}

/** How every reminder's title starts: the agent is told to name the card by it. */
export const STILL_STARTS = 'Finished '

/**
 * The card that asks the person whether they finished in a tab that went to them and was left with
 * no Done. Its Approve is their Done; a person who is not finished leaves the card and finishes at
 * that computer.
 */
export function stillWords(o: { site?: string; taskTitle?: string; browser?: string; kind?: 'passkey'; sinceMs: number }): { what: string; detail: string } {
  const who = o.taskTitle ? `"${o.taskTitle.slice(0, 60)}"` : 'a Walnut agent'
  const task = o.taskTitle ? `The task "${o.taskTitle}"` : 'A Walnut agent'
  const where = o.browser ? `in ${o.browser}` : 'in the browser on your computer'
  const step = o.kind === 'passkey'
    ? 'press the page\'s "Try again" if no passkey prompt shows, and use your passkey'
    : 'sign in on the page'
  return {
    what: `${STILL_STARTS}${o.kind === 'passkey' ? 'with your passkey' : 'signing in'} on ${o.site || 'a site'}? Approve, and ${who} carries on`.slice(0, 300),
    detail: [
      `${o.site ? `The ${o.site} tab` : 'A tab'} came up ${where} ${ago(o.sinceMs)} ago (you said yes, or took it over), and Done was not pressed there since. ${task} waits for it: the agent cannot use the tab while it is yours.`,
      'Approve when you are finished there: it is your Done. The task gets the tab back and carries on.',
      `Not finished? Leave this card, ${step} in that tab on that computer, then press Done on the tab's pill or Approve here. You are not reminded again.`,
      'Deny, and the task is told you did not sign in and gets the tab back.',
    ].join('\n'),
  }
}

/** What the agent hears while the tab is with the person, unfinished, after they were reminded. */
export function stillNote(a: Pick<SignInAsk, 'site' | 'kind' | 'takenAt' | 'quiet'>, now = Date.now()): string {
  const on = a.site ? ` on ${a.site}` : ''
  return `The tab went to the person ${ago(now - (a.takenAt ?? now))} ago${on} and they have not pressed Done: they may not be at that computer (a yes on Walnut's card can come from their phone), or they signed in and left the tab. `
    + `Walnut asked them once, with a card, whether they finished there${a.quiet ? ' (in Walnut only: their Focus or quiet mode holds the notification)' : ' (and a notification)'}: its Approve is their Done. `
    + 'Do not act in this tab (it is theirs until Done) and make no second request. Wait with request_sign_in and this request: it answers done when they press Done, however late (if you are not waiting then, Walnut tells this task).'
}

/** The open asks whose page stopped waiting (PAGE_WAITS: the held request of their kind ran out) with the person not on the tab. */
export function lapsedAsks(now: number, driving: (a: SignInAsk) => boolean): SignInAsk[] {
  return openAsks().filter((a) => {
    const wait = PAGE_WAITS[a.kind ?? 'sign-in']
    return typeof wait === 'number' && !a.lapsed && now - (a.heldAt ?? a.at) >= wait + LAPSE_SLACK_MS && !driving(a)
  })
}

/**
 * The person said they are ready, per task and browser: for which site, until when. The site is
 * the one their card named (its registrable name): a page of another site that asks for a passkey
 * in those minutes is not brought to them by it (a page can ask by itself), and does not use it up.
 * In memory: a restart forgets it, and the next ask rings them.
 */
const ready = new Map<string, { page: string; until: number }>()
const key = (owner: string, device: string) => `${owner}\n${device}`

export function grantReady(owner: string, device: string, page: string, now = Date.now()): void {
  ready.set(key(owner, device), { page, until: now + READY_MS })
}

/** Whether the person said they are ready for this task's next passkey step on this site; used once. */
export function takeReady(owner: string, device: string, page: string | undefined, now = Date.now()): boolean {
  const k = key(owner, device)
  const g = ready.get(k)
  if (!g) return false
  if (g.until <= now) {
    ready.delete(k)
    log.web.info('browser sign-in: the person\'s ready ran out before the task did the step again, so they are asked as for any passkey', { owner, device, site: g.page, lateBySec: Math.round((now - g.until) / 1000) })
    return false
  }
  if (!page || page !== g.page) return false
  ready.delete(k)
  return true
}

/** The card that replaces a passkey's card once the page stopped waiting. */
export function lateWords(o: { site?: string; taskTitle?: string; browser?: string }): { what: string; detail: string } {
  const site = o.site || 'a site'
  const who = o.taskTitle ? `"${o.taskTitle.slice(0, 60)}"` : 'a Walnut agent'
  const task = o.taskTitle ? `The task "${o.taskTitle}"` : 'A Walnut agent'
  return {
    what: `Ready to use your passkey on ${site} for ${who}?`.slice(0, 300),
    detail: [
      `${task} asked for your passkey on ${site} (Touch ID, a security key or your phone). The page waited ${Math.round(PASSKEY_HOLD_MS / 60_000)} minutes and stopped, so nothing you press there works now.`,
      `Approve when you are at the computer ${o.browser ? `with ${o.browser}` : 'that browser is on'}: the task asks the page again, and within a minute the tab comes up there with the passkey prompt. You are not asked a second time.`,
      'Deny, and the task is told you did not sign in.',
    ].join('\n'),
  }
}

/** Where the person was asked, as the agent is told it: never a notification that was not sent. */
export function whereAsked(a: { rung?: boolean; quiet?: boolean; driving?: boolean }): string {
  if (a.driving) return 'they have the tab in front of them in their browser now (they took it over), so nothing more is asked of them but to finish there and press Done'
  if (!a.rung) return 'Walnut asks them in this task\'s Browser view only (Take over); it sent them no card and no notification this time, so your line in the chat is how they hear of it'
  if (a.quiet) return 'Walnut asked them with a card in Walnut only (bottom left of its window, and under Needs you): their Focus or quiet mode is on, so no notification went to their phone or desktop, and your line in the chat is how they hear of it'
  return 'Walnut asked them already (a card in Walnut, bottom left of its window and under Needs you, and a notification on their devices)'
}

/** What ended an ask while a step of its owner's ran, as that step's answer says it. */
export const GONE_BY_STEP = {
  closed: 'the tab is closed',
  given_back: 'the tab went back to the person',
  left_site: 'the tab left the site that asked',
  ended: 'the tab is no longer held for it',
} as const

const agoOf = (ms: number) => (ms < 90_000 ? `${Math.max(1, Math.round(ms / 1000))} s` : `${Math.round(ms / 60_000)} min`)

/** What the ask asked of the person, in Walnut's own words (the site only as a host name). `had`: told of the past. */
function whatWasAsked(a: Pick<SignInAsk, 'kind' | 'site' | 'page'>, had: boolean): string {
  const site = siteOfAsk(a)
  const where = site ? ` on ${site}` : ''
  return a.kind === 'passkey'
    ? `the page${where} ${had ? 'had asked' : 'asked'} for a passkey (Touch ID, a security key or the person's phone), which only the person can give`
    : `the person ${had ? 'had been' : 'was'} asked to sign in${where} themselves`
}

/**
 * What a step of the agent's is told while the person has the tab for an open ask of the agent's:
 * why they have it and the ask to wait on. The browser's own refusal says only that they took the
 * tab over, which reads as their own doing. (2026-12-21: a page asked for a passkey again mid-run,
 * the person approved Walnut's card within 30 s, and the agent, told only "the person took this tab
 * over", wrote to them that no sign-in was asked and that they had taken the tab themselves.)
 */
export function drivingForAskNote(a: Pick<SignInAsk, 'id' | 'tab' | 'kind' | 'still' | 'doneSaid' | 'at' | 'heldAt' | 'site' | 'page'>, since: number, now = Date.now()): string {
  const askedAt = a.heldAt ?? a.at
  const asked = `${agoOf(now - askedAt)} ago ${whatWasAsked(a, false)}`
  // The browser says since when they have the tab: before the ask, they had it already and were not brought to it.
  const why = since < askedAt - 1000
    ? `The person has tab ${a.tab} since ${agoOf(now - since)} ago (they took it over themselves), and Walnut asks them something there: ${asked}.`
    : `The person has tab ${a.tab} because Walnut asked them to: ${asked}, and they took the tab over ${agoOf(now - since)} ago to do it (their Approve on Walnut's card, or Take over).`
  const wait = `request_sign_in on this tab with request "${a.id}" and wait_ms 25000, again until it answers done (as a command: walnut browser request-sign-in --tab ${a.tab} --request ${a.id})`
  if (a.doneSaid) return `${why} They said they are finished, and the browser has not taken the tab back yet: do not act in it for a moment, and read their Done with ${wait}.`
  return `${why} They have not said they are finished yet. Do not act in this tab until they hand it back: wait for their Done with ${wait}. `
    + `If you write to them, say which site asked and to ${howToAct({ driving: true, still: !!a.still })}.`
}

/**
 * A step the browser refused because the person has the tab (`person_driving`, with since when),
 * on a tab with an open ask of that owner's: the same refusal in the words above, with the ask to
 * wait on. Any other error, a tab with no ask, and the refusal for another tab of the window (no
 * `since`: agent-shot.ts) come back as they are. Both paths that send a step to the browser use it
 * (routes/browser-v1.ts: the act and the vault's fill).
 */
export function drivingForAsk(err: unknown, device: string, tab: number | undefined, owner: string): unknown {
  if (!(err instanceof BrowserError) || err.code !== 'person_driving' || tab === undefined || typeof err.extra.since !== 'string') return err
  const since = Date.parse(err.extra.since)
  const a = Number.isFinite(since) ? openAsk(device, tab, owner) : undefined
  if (!a) return err
  return new BrowserError(drivingForAskNote(a, since), err.status, err.code, { ...err.extra, request: a.id, ...(a.kind ? { kind: a.kind } : {}) })
}

/**
 * What happened, when an ask that was still open ended while a step of its owner's ran (the step
 * closed the tab, also by accepting its "Leave site?", or the tab is off the site that asked). Every
 * other step in the tab carries the hand-off (passkey-ask.ts); one that ends the ask cannot, and no
 * later step would say a person had been needed. (2026-12-20: a sign-in page asked for a security
 * key 0.6 s after the agent's read had answered, the agent's next step was close, and the person
 * had been rung for an ask that was gone 80 s later.) It says when the ask ended, not who ended it
 * (the person's Stop on the page ends it the same way), and where they were asked as it was: never
 * a notification that was not sent.
 */
export function goneByStepSaid(a: Pick<SignInAsk, 'tab' | 'kind' | 'rung' | 'quiet' | 'lapsed' | 'at' | 'heldAt' | 'site' | 'page'>, how: keyof typeof GONE_BY_STEP, now = Date.now()): string {
  const what = whatWasAsked(a, true)
  const asked = !a.rung ? 'Walnut had asked them in the task\'s Browser view only'
    : a.lapsed ? 'Walnut had asked them with a card in Walnut to say when they are ready (the page had stopped waiting)'
      : a.quiet ? 'Walnut had asked them with a card in Walnut only (their Focus or quiet mode held the notification)'
        : 'Walnut had asked them with a card in Walnut and a notification on their devices'
  return `A sign-in ask on tab ${a.tab} that was still open ended while this step ran (${GONE_BY_STEP[how]}): ${agoOf(now - (a.heldAt ?? a.at))} before, ${what}, and ${asked}. `
    + 'It ended before their Done, and the ask is taken back.'
}

/** That, and the step after it: the one every ask that ended without the person's answer has. */
export function goneByStepNote(a: Parameters<typeof goneByStepSaid>[0], how: keyof typeof GONE_BY_STEP, now = Date.now()): string {
  return `${goneByStepSaid(a, how, now)} ${END_STEP.gone}`
}

/** What a step's answer carries for it (ops/browser.ts gives the words as the answer's `next`, outside the page frame). */
export interface EndedByStep { why: keyof typeof GONE_BY_STEP; request: string; site?: string; kind?: 'passkey'; said: string; note: string }

/**
 * The ask of `owner` on the tab that ended `gone` since the step began, read after the step (so one
 * made while it ran counts). `closed`: the step itself closed the tab or gave it back; `url`: where
 * the tab is now.
 */
export function askEndedByStep(o: { device: string; tab: number; owner: string; since: number; closed?: 'closed' | 'given_back'; url?: unknown }): EndedByStep | null {
  const a = askGoneSince(o.device, o.tab, o.owner, o.since)
  if (!a) return null
  const at = typeof o.url === 'string' ? siteKey(o.url)?.domain : undefined
  const how = o.closed ?? (a.page && at && at !== a.page && tabOwner(o.device, o.tab) === o.owner ? 'left_site' : 'ended')
  const site = siteOfAsk(a)
  const said = goneByStepSaid(a, how)
  return { why: how, request: a.id, ...(site ? { site } : {}), ...(a.kind ? { kind: a.kind } : {}), said, note: `${said} ${END_STEP.gone}` }
}

/** What the agent tells the person to press, by the words on their screen. `lapsed`: the page stopped waiting for their passkey. */
export function howToAct(a: { rung?: boolean; driving?: boolean; lapsed?: boolean; still?: boolean }): string {
  if (a.driving && a.still) return `finish in the tab on the computer it is on, then press Done on the tab\'s pill or in this task\'s Browser view, or Approve on Walnut\'s card that starts "${STILL_STARTS.trim()}" (the same as Done)`
  if (a.driving) return 'finish in the tab that is in front of them, then press Done on the tab\'s pill or in this task\'s Browser view'
  const view = 'open this task\'s Browser view (the browser chip at the top of this task\'s chat) and press Take over'
  if (a.lapsed) {
    return a.rung
      ? 'press Approve on Walnut\'s card that starts "Ready to use your passkey" when they are at their computer (bottom left of Walnut there, or in Walnut on their phone)'
      : `${view}, then press the page\'s "Try again"`
  }
  return a.rung
    ? 'press Approve on Walnut\'s card that starts "Take over" (bottom left of Walnut on their computer, or in Walnut on their phone); never send them to look for a button named Take over'
    : view
}

/** What the agent hears while a passkey's ask is lapsed. `rung`: the card that asks them to say when they are ready is there. */
export function lapsedNote(site: string | undefined, a: { rung?: boolean } = { rung: true }): string {
  const at = site ? ` (${site})` : ''
  const head = `This page${at} asked for a passkey, and its request ran out: the person did not take the tab within ${Math.round(PASSKEY_HOLD_MS / 60_000)} minutes, so pressing Touch ID now does nothing, and the page may have expired. Do not tell them to press Touch ID. `
  if (!a.rung) return `${head}Walnut sent them no card for it this time, so your line in the chat is how they hear of it: tell them to ${howToAct({ lapsed: true })}, and wait with request_sign_in and this request for their Done.`
  return `${head}Walnut replaced their card with one that asks them to say when they are at their computer (its Approve). Do not act in this tab meanwhile. `
    + 'Wait with request_sign_in and this request: it answers "ready" when they say so (if you are not waiting then, Walnut tells this task). '
    + 'Then do the step that asks for the passkey again (reload the page, or its "Try again"): Walnut brings the tab to them the moment the page asks, with no second card.'
}

/** What the task hears when the person finished a sign-in nobody was waiting on. */
export function doneNote(a: Pick<SignInAsk, 'id' | 'site' | 'tab' | 'auto'>): string {
  const said = `${END_SAID.done(a)} No call of yours was waiting on that sign-in (request ${a.id}), so Walnut tells you here.`
  return a.auto ? `${said} ${AUTO_STEP}` : `${said} Take a snapshot to see where the page is now, then carry on with the step that needed it.`
}

/** The session of the task's that can be told (the one that asked, else its live one); none for a closed task. */
export async function taskSession(requester: ApprovalRequester): Promise<{ sessionId: string; taskId?: string } | null> {
  const { targetSession } = await import('../approvals/tell-asker.js')
  return targetSession({ requester })
}

/** What the task hears when the person ended a sign-in ask without signing in, and nobody was waiting on it. */
export function stoppedNote(a: Pick<SignInAsk, 'id' | 'site' | 'tab'>): string {
  return `${END_SAID.stopped(a)} No call of yours was waiting on it (request ${a.id}), so Walnut tells you here. ${END_STEP.stopped}`
}

/** What the task is told of an ask that ended unread; null for an end that is not told (END_TOLD). */
export function endNote(a: SignInAsk): { outcome: 'ready' | 'done' | 'stopped'; body: string; about: string } | null {
  const why = a.end?.why
  if (!why || END_TOLD[why] !== true) return null
  const at = a.site ? ` (${a.site})` : ''
  if (why === 'ready') return { outcome: 'ready', body: readyNote({ site: a.site ?? a.page }), about: `the person is ready for the passkey step${at}` }
  if (why === 'done') return { outcome: 'done', body: doneNote(a), about: `the person is finished${at}` }
  return { outcome: 'stopped', body: stoppedNote(a), about: `the person did not sign in${at}` }
}

/** The notice's outcome for each answer of the person's: each starts a turn (sessions/wake-policy.ts NOTICE_WAKES). */
export const SIGN_IN_OUTCOME = { ready: 'sign_in_ready', done: 'sign_in_done', stopped: 'sign_in_stopped' } as const

/** Tell the task's session (it wakes when idle). False when it has no open session to tell. */
export async function tellTask(requester: ApprovalRequester, outcome: 'ready' | 'done' | 'stopped', body: string, about: string): Promise<boolean> {
  try {
    const target = await taskSession(requester)
    if (!target) {
      log.web.info('browser sign-in: no open session of the task to tell', { taskId: requester.taskId, outcome })
      return false
    }
    const { buildWalnutMessage } = await import('../peers/walnut-message-tag.js')
    const { sendMessageToSession } = await import('../session-message-queue.js')
    const text = buildWalnutMessage({ kind: 'notification', attrs: { from: 'Walnut: browser', outcome: SIGN_IN_OUTCOME[outcome], note: about }, body })
    await sendMessageToSession(target.sessionId, text, { source: 'walnut-notify', ...(target.taskId ? { taskId: target.taskId } : {}), endsWait: true })
    log.web.info('browser sign-in: the task was told', { sessionId: target.sessionId, taskId: target.taskId, outcome })
    return true
  } catch (err) {
    log.web.warn('browser sign-in: telling the task failed', { taskId: requester.taskId, outcome, error: err instanceof Error ? err.message : String(err) })
    return false
  }
}

export function _resetSignInLateForTesting(): void {
  ready.clear()
}
