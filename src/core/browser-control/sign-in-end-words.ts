/**
 * What an agent is told when a sign-in ask ends (sign-in-ask.ts `SignInEnd`), in one place for
 * every reader: the waiting `request_sign_in` call (routes/browser-v1.ts sends `endWords` as the
 * answer's `note`; the browser op gives it as its `next`, and the CLI prints it, both outside the
 * page frame) and the notice to a task whose agent was not waiting (sign-in-late.ts doneNote,
 * stoppedNote, readyNote).
 *
 * Pure strings and no store, so a test or the op reads it without loading the asks.
 *
 * These are Walnut's own words and an agent acts on them, so nothing a page wrote goes into what
 * `endWords` builds: no address, no title, and a site only when it is a plain host name.
 * (2026-12-14: a tab closed 25 s after the person took it answered a bare "ok  tab N"; the agent
 * could not tell that from Done and signed in again in a new tab. The first fix put the words in a
 * field the page frame wraps as untrusted, where an agent is told not to act on them.)
 */
import type { SignInEnd } from './sign-in-ask.js'

/**
 * How long the person's "ready" holds: the task's next passkey step on that site in that browser
 * goes straight to them. Long enough for a task that was busy when it was told, and for the steps
 * of a sign-in before its passkey.
 */
export const READY_MS = 10 * 60_000

/** The tab and the site of the ask that ended. `auto`: the tab went back by itself after their passkey was given (sign-in-given.ts), with no Done of theirs. */
export interface EndedAsk { tab?: number; site?: string; auto?: boolean }

const on = (a: EndedAsk) => (a.site ? ` on ${a.site}` : '')
const tabOf = (a: EndedAsk) => (typeof a.tab === 'number' ? `tab ${a.tab}` : 'the tab')

/**
 * What happened, for each way an ask ends. `gone` is every end that is not the person's answer
 * (hub.ts ends a tab's holding for each of these): the tab closed; Stop on the pill in the page,
 * which takes the tab from the agent with no word to Walnut; the tab moved off the site whose
 * passkey was asked (passkey-ask.ts); the tab went to another task; the browser disconnected or
 * agents were turned off. `stopped` is their Deny on Walnut's card or Stop in Walnut's Browser view.
 */
export const END_SAID: Record<SignInEnd, (a: EndedAsk) => string> = {
  done: (a) => (a.auto
    ? `Walnut took ${tabOf(a)} back for you by itself: the person gave their passkey${on(a)} and did nothing in the tab after it. They did not press Done, so whether the sign-in went through is for you to see: the tab is yours again.`
    : `The person said they are finished${on(a)} and gave ${tabOf(a)} back (Done on the tab, or Approve on Walnut's reminder): the tab is yours again.`),
  ready: (a) => `The person said they are ready now, after the page had stopped waiting for their passkey${on(a)}.`,
  stopped: (a) => `The person ended the sign-in ask${on(a)} without signing in (Deny on Walnut's card, or Stop in Walnut's Browser view): ${tabOf(a)} was not handed back as signed in.`,
  gone: (a) => `The sign-in ask${on(a)} is over with no answer from the person: before their Done, ${tabOf(a)} was closed, taken back by them with Stop on the page, moved off the site that asked, `
    + 'given to another task, or its browser left Walnut (disconnected, or agents turned off). Whether they signed in is not known.',
}

/** The step after it. Without their Done the agent never signs in again by itself: a second code or prompt would reach them. */
export const END_STEP: Record<SignInEnd, string> = {
  done: 'Take a snapshot to see where the page is now, then go on.',
  ready: 'Do the step that asks for the passkey again now, in that tab or a new one (reload the page, open it again, or its "Try again"): '
    + `for the next ${Math.round(READY_MS / 60_000)} minutes Walnut brings that tab to them the moment a page of that site asks, with no second card, and the passkey prompt shows. `
    + 'Then wait for their Done with request_sign_in on that tab (a new request: the old one is over, do not wait on it again). Do it now, before anything else: they are waiting at their computer.',
  stopped: 'Do not ask again for the same step, and do not start the sign-in again by yourself, in this tab or a new one: ask them in the chat what they want. tabs says whether the tab is still yours.',
  gone: 'Do not start the sign-in again by yourself, in this tab or a new one, since a second code or prompt would reach them: tell them in the chat what you saw and ask what they want. '
    + 'tabs says whether the tab is still yours.',
}

/** The step after a tab that went back by itself (`EndedAsk.auto`): nobody said the sign-in is finished. */
export const AUTO_STEP = 'Take a snapshot to see whether the page is past the sign-in. If it is, go on. If it still asks for something of theirs (a code, another check), '
  + 'ask them with request_sign_in on this tab (a new request: this one is over).'

/** The step after an ask that ended `why`. */
export function endStep(why: SignInEnd, a: EndedAsk): string {
  return why === 'done' && a.auto ? AUTO_STEP : END_STEP[why]
}

/** What the agent hears when the person said they are ready (`device`: where they said so, when the notice names it). */
export function readyNote(o: { site?: string; device?: string }): string {
  const said = o.device ? END_SAID.ready(o).replace('ready now,', () => `ready now (Approve on ${o.device}),`) : END_SAID.ready(o)
  return `${said} ${END_STEP.ready}`
}

/** The endings that are the person's yes: the agent goes on. Every other one, a new one too, is not a sign-in. */
export function endedWithTheirYes(why: unknown): boolean {
  return why === 'done' || why === 'ready'
}

/** A host name (the tab's own address, as the browser gave it): the only form of a site these words carry. */
const HOST = /^[a-z0-9](?:[a-z0-9.-]{0,98}[a-z0-9])?$/i
const WORD = /^[a-z][a-z0-9_]{0,29}$/

/** The site, when it is a plain host name: the only form Walnut's own words outside a page frame carry. */
export function plainSite(site: unknown): string | undefined {
  return typeof site === 'string' && HOST.test(site) ? site : undefined
}

/** The site of an ask as Walnut's own words name it: the agent's name for it when that is a host name, else the tab's own. */
export function siteOfAsk(a: { site?: string; page?: string }): string | undefined {
  return plainSite(a.site) ?? plainSite(a.page)
}

/**
 * The words for an ask that ended `why`, for the call that reads the end: what happened, then the
 * step. An ending this version does not know (an ask kept by a newer one, after going back a
 * version) is told as not a sign-in, never thrown on.
 */
export function endWords(why: unknown, a: EndedAsk & { page?: string }): string {
  const site = siteOfAsk(a)
  const ask: EndedAsk = { ...(typeof a.tab === 'number' ? { tab: a.tab } : {}), ...(site ? { site } : {}), ...(a.auto === true ? { auto: true } : {}) }
  if (typeof why === 'string' && Object.hasOwn(END_SAID, why)) return `${END_SAID[why as SignInEnd](ask)} ${endStep(why as SignInEnd, ask)}`
  return `The sign-in ask${on(ask)} ended${typeof why === 'string' && WORD.test(why) ? ` (${why})` : ''} without the person's Done, in a way this version of Walnut does not know: ${tabOf(ask)} was not handed back as signed in. ${END_STEP.gone}`
}
