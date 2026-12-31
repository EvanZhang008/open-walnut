/**
 * The tab goes back to the agent by itself once the person's passkey is given (experiment
 * `passkey_given_hands_back`).
 *
 * A tab that went to the person for a passkey waits on their Done. In real use (2026-12-21, two
 * hand-offs of one task) they gave the passkey within 8 s of getting the tab and never pressed
 * Done: the first cost 5 minutes until the reminder, the second left the agent waiting for hours.
 *
 * For a passkey Walnut keeps, Walnut knows the moment it is given: the extension's own window
 * signs with it and hands the answer to the page (bg-passkey.ts), and tells Walnut when that tab
 * is an agent's tab the person has (`passkeyGiven`, POST /browser/passkey-given). For a sign-in
 * on the tab's open passkey ask, from then:
 *
 *   - left alone for GIVEN_QUIET_MS, the tab goes back to the agent and the ask ends as done, with
 *     words that say nobody pressed Done (sign-in-end-words.ts `auto`), so the agent looks at the
 *     page before it carries on;
 *   - a key, a click or a scroll of theirs in the tab after the passkey (the extension counts
 *     them, agent-takeover.ts `personInput`) means they are doing more there themselves: the tab
 *     stays theirs for this time, with their Done and the one reminder as before.
 *
 * The browser decides "left alone" itself, on its own clock, at the moment it is asked
 * (`view_handback {if_quiet}`): nothing of theirs is cut off between Walnut's look and the act.
 * Not covered: a passkey the browser itself gives (Touch ID, a security key, a phone), whose
 * answer no extension sees; a new passkey being made; and a sign-in the agent asked for itself
 * (`request_sign_in`), where a passkey may be one step of several.
 */
import { log } from '../../logging/index.js'
import { experimentalEnabled } from '../experimental.js'
import { endSignIn, markAuto, markGiven, markKept, openAsk, openAsks, type SignInAsk } from './sign-in-ask.js'
import { ownerChanged } from './hub.js'

/** How long the tab is left alone after the passkey before it goes back: longer than a site's redirect after a sign-in, short beside the reminder's five minutes. */
export const GIVEN_QUIET_MS = 20_000
let quietMs = GIVEN_QUIET_MS

type At = { owner: string; device: string; tab: number }

export interface GivenDeps {
  /** Whether the person has the tab now. */
  driving: (at: At) => boolean
  /**
   * The browser takes the tab back for the agent unless the person used it since their passkey:
   * `back` it did, `used` they did (it stays theirs), `not_theirs` the tab was not with them.
   */
  handBackIfQuiet: (at: At) => Promise<'back' | 'used' | 'not_theirs'>
}

async function handsBackOn(): Promise<boolean> {
  const { getConfig } = await import('../config-manager.js')
  return experimentalEnabled((await getConfig({ view: true })).experimental, 'passkey_given_hands_back')
}

/**
 * The extension: a passkey Walnut keeps was just given to the page in this tab, which the person
 * has. `noted`: the tab has an open passkey ask that went to them. `handsBack`: Walnut takes the
 * tab back for it once they leave it alone (the extension then tells their input in the tab):
 * only for a sign-in, with the experiment on. A new passkey being made is left to their Done: a
 * site often shows more after it (recovery codes, a name for the key) that is theirs to read.
 */
export async function passkeyGiven(device: string, tab: number, owner: string, op: 'create' | 'get', now = Date.now()): Promise<{ noted: boolean; handsBack: boolean }> {
  const open = openAsk(device, tab, owner)
  const noted = !!open && open.kind === 'passkey' && open.takenAt !== undefined
  const handsBack = noted && op === 'get' && await handsBackOn()
  const a = handsBack ? markGiven(device, tab, owner, now) : undefined
  log.web.info('browser sign-in ask: a passkey Walnut keeps was given in the tab', {
    device, owner, tab, op, noted, handsBack: !!a, ...(open?.site ? { site: open.site } : {}), ...(open?.takenAt !== undefined ? { takenSec: Math.round((now - open.takenAt) / 1000) } : {}),
  })
  return { noted, handsBack: !!a }
}

/** How long a tab is left alone after its passkey, as set now. */
export const givenQuietMs = (): number => quietMs

/** The open asks whose passkey was given this long ago, in a tab still with the person and not known to be in use by them. */
export function givenAsks(now: number, driving: (a: SignInAsk) => boolean): SignInAsk[] {
  return openAsks().filter((a) => a.givenAt !== undefined && !a.kept && !a.doneSaid && now - a.givenAt >= quietMs && driving(a))
}

/** The asks whose tab is being asked back right now: one try at a time. */
const giving = new Set<string>()
/** The asks whose last try got no answer from the browser: it may have taken the tab back all the same. */
const unanswered = new Set<string>()

/**
 * Every tab left alone since its passkey was given goes back to the agent; the asks that ended. A
 * browser that does not answer is asked again at the next look (said once). When it then says the
 * person does not have the tab, the try that got no answer took it back: the ask ends the same way.
 */
export async function givenDue(d: GivenDeps, now = Date.now()): Promise<string[]> {
  const due = givenAsks(now, (a) => d.driving(a)).filter((a) => !giving.has(a.id))
  if (!due.length || !(await handsBackOn())) return []
  const ended: string[] = []
  await Promise.all(due.map(async (a) => {
    giving.add(a.id)
    try {
      const how = await d.handBackIfQuiet(a)
      const cur = openAsk(a.device, a.tab, a.owner)
      // Done or Stop meanwhile: that is the answer, not this.
      if (!cur || cur.id !== a.id) { unanswered.delete(a.id); return }
      const sinceSec = Math.round((Date.now() - (a.givenAt ?? now)) / 1000)
      if (how === 'used') {
        unanswered.delete(a.id)
        markKept(a.id)
        log.web.info('browser sign-in ask: the person used the tab after their passkey was given, it stays theirs until their Done', { device: a.device, owner: a.owner, tab: a.tab, sinceSec })
        return
      }
      // Not with them, and no try of Walnut's before it: nothing was taken back here (the tab's own report settles the ask).
      if (how === 'not_theirs' && !unanswered.has(a.id)) return
      unanswered.delete(a.id)
      markAuto(a.id)
      if (endSignIn(a.device, a.tab, 'done', a.owner)) {
        ended.push(a.id)
        log.web.info('browser sign-in ask: the passkey was given and the tab left alone, it went back to the agent by itself', { device: a.device, owner: a.owner, tab: a.tab, sinceSec })
        ownerChanged(a.owner)
      }
    } catch (err) {
      if (!unanswered.has(a.id)) log.web.warn('browser sign-in ask: the tab was not taken back after the passkey was given, tried again at each look', { device: a.device, owner: a.owner, tab: a.tab, error: err instanceof Error ? err.message : String(err) })
      unanswered.add(a.id)
    } finally {
      giving.delete(a.id)
    }
  }))
  return ended
}

export function _setGivenQuietForTesting(ms = GIVEN_QUIET_MS): void {
  quietMs = ms
  giving.clear()
  unanswered.clear()
}
