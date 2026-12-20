/**
 * A page in an agent's tab asks for a passkey (WebAuthn: Touch ID, a security key, the person's
 * phone). Only the person can give one, and the browser puts its prompt on the tab that asked: in
 * a tab behind their window nothing showed in front of them (a new passkey is refused at once, a
 * sign-in's dialog is unopened or behind their window), while the task told them to press Touch ID
 * (2026-12-03, the user: "I didn't get any prompt to do touch id").
 *
 * The extension holds such a request and tells Walnut (packages/browser-extension/src/
 * agent-passkey-page.ts, POST /browser/passkey). Here that becomes, with no step of the agent's:
 *   - the person is asked as for any sign-in of theirs (sign-in-ring.ts `askPerson`, `kind:
 *     'passkey'`): the task's Browser view asks over the picture, and one approval rings them
 *     wherever Walnut is open. Approve is their Take over: the tab comes up in their browser, the
 *     held request goes to it, and its passkey prompt shows;
 *   - `hand_off` on every answer of the agent's in that tab while the ask is open, so it waits for
 *     them instead of trying again or telling them to press a sensor that shows nothing. Its note
 *     is Walnut's own instruction: the browser op gives it as the answer's `next` and the `walnut
 *     browser` command prints it, both outside the page frame (2026-12-20: the command printed
 *     only the page, so an agent driving by it was never told). A step of the agent's that
 *     ends the ask (a close, a leave to another site) says so in its own answer (`ended_ask`,
 *     sign-in-late.ts goneByStepNote).
 */
import { siteKey } from '../vault/url-match.js'
import { endSignIn, openAsk, type SignInAsk } from './sign-in-ask.js'
import { askPerson, type AskInput } from './sign-in-ring.js'
import { ownerChanged } from './hub.js'
import { howToAct, lapsedNote, PASSKEY_HOLD_MS, whereAsked } from './sign-in-late.js'
import { siteOfAsk } from './sign-in-end-words.js'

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

/**
 * What the agent is told on every answer in that tab while the ask is open: where the person was
 * really asked (a card only while their Focus holds the notification), the button they press by its
 * name, and, once the page stopped waiting, that the step is done again on their "ready".
 */
export function passkeyNote(site: string | undefined, a: { rung?: boolean; quiet?: boolean; lapsed?: boolean } = { rung: true }): string {
  if (a.lapsed) return lapsedNote(site, a)
  const at = site ? ` (${site})` : ''
  const minutes = Math.round(PASSKEY_HOLD_MS / 60_000)
  return `This page${at} asks for a passkey (Touch ID, a security key or the person's phone). Only the person can give it, and the browser shows that prompt only in a tab in front of them: nothing has shown to them yet, so do not tell them to press Touch ID now. `
    + `${whereAsked(a)}. Walnut holds the page's request for ${minutes} minutes: the prompt shows the moment they take the tab over. After that the page stops waiting, Walnut asks them to say when they are ready, and you do the step again then. `
    + `Do not click the page's "Try again" and do not act in this tab meanwhile. Tell them in one line which site needs their passkey and to ${howToAct(a)}, then wait for them.`
}

/**
 * The page in this tab asked for a passkey while the person was not looking at it. `host`: the
 * tab's own address as its browser reads it, never a name the page gave.
 */
export function askPasskey(input: Omit<AskInput, 'kind' | 'site' | 'note'>): { ask: SignInAsk; rang: Promise<boolean> } {
  return askPerson({ ...input, kind: 'passkey' })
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
  // The note is read outside the page frame (ops/browser.ts): it names the site only as a plain host name.
  const named = siteOfAsk(a)
  return { why: 'passkey_needs_person', site: a.site ?? a.page ?? '', note: passkeyNote(named, { rung: a.rung === true, quiet: a.quiet === true, lapsed: !!a.lapsed }), next: 'request_sign_in', request: a.id }
}
