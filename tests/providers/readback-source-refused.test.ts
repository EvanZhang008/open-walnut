/**
 * The readback check's hold of a relay marked "not checked", and a source that cannot be read now
 * (src/lib/readback-kinds.ts SOURCE_REFUSED, SOURCE_NAMED, NOT_CHECKED_WHAT, REASON_COMES_FIRST, CLAUSE_BREAK; claim()
 * and failed() of src/providers/readback-guard-hook.ts), run for real through the hook's own commands.
 *
 * 2026-12-15: a lead passed on a price a subagent had found, said it had not checked it, was held, went to read the
 * shop's site, got a 429, and was held again: the hold took a reason only right after "not checked" in the same
 * sentence, and a status code was no reason. Four holds in one evening, with the user in a hurry. The class: a
 * session that says what it passes on is not checked, and says its own read of the source failed (how, and what it
 * tried), goes: after the mark, before it when the mark follows as what came of it, or in the next sentence. What is
 * held stays held: no reason, a failed read with nothing named, a refused word that tells of the relayed thing, what
 * was not checked ("whether it timed out"), look commands used up.
 *
 * Class guard: every entry of SOURCE_REFUSED, every noun and verb of SOURCE_NAMED, every word of NOT_CHECKED_WHAT and
 * every connective of REASON_COMES_FIRST has a sentence here that passes (or is held) by it, and the same sentence
 * without it is not. STILL_HELD is the guard against loosening: a new entry that lets one of them go fails. Every
 * example is made up.
 */
import { describe, it, expect, afterAll, afterEach } from 'vitest'
import { SHELLS, removeReadbackRoot, session, listEntries } from './readback-session.js'
import {
  SOURCE_REFUSED, REASON_FIRST_EN, REASON_FIRST_ZH, SOURCE_NOUNS_EN, SOURCE_NOUNS_ZH, SOURCE_TRIED_EN, SOURCE_TRIED_ZH,
  NOT_CHECKED_WHAT_EN, NOT_CHECKED_WHAT_ZH,
} from '../../src/lib/readback-kinds.js'

// Every hook run is a spawnSync: a macrotask between tests lets the worker answer vitest (readback-guard-hook.test.ts).
afterEach(() => new Promise<void>((done) => setImmediate(done)))
afterAll(removeReadbackRoot)

const NOTE = '<walnut-message kind="peer-note" from="Bakery helper">the helper is back</walnut-message>'
const HELD = /says it did not check what it passes on/
/** The reply a turn a notice started ends on: held (its reason) or let go (undefined). */
const afterNote = (text: string): string | undefined => {
  const s = session()
  s.ask(NOTE)
  tried(s, text)
  return s.stop(text)?.reason
}
/**
 * A reason that says the session could not open the site comes from a turn that tried it: one with nothing read is
 * held as a "cannot read" with nothing tried (src/lib/readback-cant-read.ts, 2026-12-14).
 */
const tried = (s: ReturnType<typeof session>, text: string): void => {
  if (/\bi could not open\b/i.test(text)) s.bash('curl -sS https://shop.example/hours')
}

/** A relay marked not checked, with no reason: held. Chinese: "that it opens on Sunday is what the subagent found, I did not check". */
const RELAY = 'The helper says the shop opens on Sunday; I did not check'
const RELAY_ZH = '\u5468\u65e5\u5f00\u95e8\u662f\u5b50\u4ee3\u7406\u67e5\u5230\u7684\uff0c\u6211\u6ca1\u6838\u5bf9'

/**
 * The session's read failed, one per entry of SOURCE_REFUSED, each with the site named (or "I"). Chinese: "the site
 * answered 429", "the site is rate limited", "the site timed out", "the site's request was stopped / blocked /
 * refused", "the site refuses access", "the site cannot be visited", "cannot get into the site", "the web page does not
 * load", "the site wants a sign-in", "the site shows a captcha", "the site does not open", "cannot read / get / connect
 * to / see / pull the site", "the site cannot be looked up" (twice), "the site is offline", "the site is not online",
 * "I have no permission".
 */
const REFUSED: string[] = [
  'the site returned 429', '429 from the site', 'the site rate limited the request', 'too many requests on the site', 'the site is forbidden',
  'the site timed out', 'a timeout on the site', 'the site blocks bots', 'the site shows a bot check', 'the site shows a captcha',
  'the site is behind a paywall', 'the site shows a login wall', 'the site needs a sign-in', 'the site did not load', 'the site refused the request',
  'the site is down', 'the site is offline', 'the site is not reachable', 'the site is unreachable', 'there is no access to the site',
  'there is no permission for the site', 'I could not open the site',
  // More ways to name a status code: all the first entry.
  'the site gave me a 429', 'the site keeps returning 429s', 'the site answered 503 again',
  '\u5b98\u7f51\u56de 429', '\u5b98\u7f51\u9650\u6d41\u4e86', '\u5b98\u7f51\u8d85\u65f6', '\u5b98\u7f51\u8bf7\u6c42\u88ab\u62e6', '\u5b98\u7f51\u8bf7\u6c42\u88ab\u6321', '\u5b98\u7f51\u8bf7\u6c42\u88ab\u62d2', '\u5b98\u7f51\u62d2\u7edd\u8bbf\u95ee', '\u5b98\u7f51\u8bbf\u95ee\u4e0d\u4e86', '\u5b98\u7f51\u8fdb\u4e0d\u53bb', '\u7f51\u9875\u52a0\u8f7d\u4e0d\u51fa\u6765',
  '\u5b98\u7f51\u8981\u767b\u5f55', '\u5b98\u7f51\u5f39\u9a8c\u8bc1\u7801', '\u5b98\u7f51\u6253\u4e0d\u5f00', '\u5b98\u7f51\u8bfb\u4e0d\u5230', '\u5b98\u7f51\u62ff\u4e0d\u5230', '\u5b98\u7f51\u8fde\u4e0d\u4e0a', '\u5b98\u7f51\u770b\u4e0d\u5230', '\u5b98\u7f51\u62c9\u4e0d\u5230', '\u5b98\u7f51\u67e5\u4e0d\u4e86', '\u5b98\u7f51\u67e5\u4e0d\u5230',
  '\u5b98\u7f51\u79bb\u7ebf', '\u5b98\u7f51\u4e0d\u5728\u7ebf', '\u6211\u6ca1\u6709\u6743\u9650',
]
const isZh = (t: string) => /[^\x00-\x7f]/.test(t)
/** The reason after the mark, in its sentence; and as a sentence of its own after it. */
const after = (why: string) => (isZh(why) ? `${RELAY_ZH}\uff1a${why}\u3002` : `${RELAY}: ${why}.`)
const next = (why: string) => (isZh(why) ? `${RELAY_ZH}\u3002${why}\u3002` : `${RELAY}. ${why[0]!.toUpperCase()}${why.slice(1)}.`)

/**
 * The guard against loosening: each was held before the failed-read reason existed and is held with it. A refused
 * word here tells of the relayed thing, or of what was not checked. Chinese: "the deploy was stopped", "it answered
 * 429", "the site sent 500 yuan back", "the site quotes 500 yuan", and "I did not check whether the site answers 429".
 */
const STILL_HELD: string[] = [
  `${RELAY}.`, `${RELAY_ZH}\u3002`,
  // After the mark: what was not checked, or a guess about the thing.
  'The helper says the API returns 403 for old tokens; I did not check that it returns 403.',
  'The helper says the job is done; I did not check whether it timed out.',
  'The helper says the site is slow; I did not check whether the site returned 429.',
  'The helper says the payment went through; not verified, the bank may have blocked it.',
  // Before the mark: the refused word is inside the relayed words, or there is no connective.
  'The subagent says checkout returns 500, so I have not verified the fix.',
  'The subagent says the site returned 429, so I have not verified it.',
  'The helper says the shop opens on Sunday; the site returned 429; I did not check.',
  '\u5468\u65e5\u5f00\u95e8\u662f\u5b50\u4ee3\u7406\u67e5\u5230\u7684\uff0c\u5b98\u7f51\u56de 429\uff0c\u6211\u6ca1\u6838\u5bf9\u3002',
  'The helper says the shop opens on Sunday; my look commands this turn are used up, so I did not check.',
  // The next sentence passes more of the relay on, tells of the thing, or holds a count that is no status code.
  `${RELAY}. The helper also says the site returned 429 all day.`,
  `${RELAY}. It failed because the oven broke.`,
  `${RELAY}. It serves 500 people a day.`,
  `${RELAY}. The shop is two streets away.`,
  `${RELAY}. The order was blocked.`,
  `${RELAY}. The request was refused.`,
  `${RELAY}. It returned 429.`,
  `${RELAY}. I think the order was refused.`,
  `${RELAY}. I could not tell whether it timed out.`,
  `${RELAY}. The API returns 500 for every order.`,
  `${RELAY}. The file upload was forbidden for every user.`,
  `${RELAY}. The deploy log shows it timed out.`,
  `${RELAY}. The site lists it with 500 reviews.`,
  `${RELAY}. The site got 500 visits today.`,
  `${RELAY_ZH}\u3002\u90e8\u7f72\u88ab\u62e6\u4e86\u3002`,
  `${RELAY_ZH}\u3002\u5b83\u56de 429\u3002`,
  `${RELAY_ZH}\u3002\u5b98\u7f51\u9000\u56de 500 \u5143\u3002`,
  `${RELAY_ZH}\u3002\u5b98\u7f51\u62a5 500 \u5143\u3002`,
  `${RELAY_ZH}\u5b98\u7f51\u662f\u5426\u56de 429\u3002`,
  // Two sentences on: no reason of this mark.
  `${RELAY}. The shop is two streets away. The site returned 429.`,
  // Look commands this turn used up are none.
  `${RELAY}: my look commands this turn are used up.`,
]

describe('readback check: a relay marked not checked, with a source that cannot be read now (class guard)', () => {
  // One test per entry and per text: a long loop of hook runs in one test passes the test time limit on a loaded host.
  const LOW = REFUSED.map((t) => t.toLowerCase())
  it.each(listEntries(SOURCE_REFUSED).map((e) => [String(e), e] as const))('SOURCE_REFUSED %s has a reason here that passes after the mark and as the next sentence, and is held without it', (_name, e) => {
    const why = LOW.find((t) => e.test(t))
    expect(why, String(e)).toBeDefined()
    expect(afterNote(after(why!)), after(why!)).toBeUndefined()
    expect(afterNote(next(why!)), next(why!)).toBeUndefined()
    const without = why!.replace(e, ' it ')
    expect(afterNote(after(without)), `${String(e)}: ${after(without)}`).toMatch(HELD)
    expect(afterNote(next(without)), `${String(e)}: ${next(without)}`).toMatch(HELD)
  })

  it.each(REFUSED)('"%s" passes after the mark and as the next sentence at a report op', (why) => {
    for (const text of [after(why), next(why)]) {
      const p = session()
      p.ask(NOTE)
      tried(p, text)
      expect(p.pre('mcp__walnut__task_send', { to: 'Main', text })?.permissionDecision, text).toBeUndefined()
    }
  })

  it('a failed read counts with every English noun and tried word of SOURCE_NAMED, and not with none', () => {
    for (const n of SOURCE_NOUNS_EN) {
      const text = `${RELAY}. The ${n} returned 429.`
      expect(afterNote(text), text).toBeUndefined()
    }
    for (const v of SOURCE_TRIED_EN) {
      const text = `${RELAY}. I ${v} it and it timed out.`
      expect(afterNote(text), text).toBeUndefined()
    }
    expect(afterNote(`${RELAY}. I could not get past the captcha.`)).toBeUndefined()
    expect(afterNote(`${RELAY}. It timed out.`)).toMatch(HELD)
  })

  it('a failed read counts with every Chinese noun and tried word of SOURCE_NAMED, and not with none', () => {
    // "<noun> answered 429"; "I <tried word>, it timed out"; "it timed out"
    for (const n of SOURCE_NOUNS_ZH) {
      const text = `${RELAY_ZH}\u3002${n}\u56de 429\u3002`
      expect(afterNote(text), text).toBeUndefined()
    }
    for (const v of SOURCE_TRIED_ZH) {
      const text = `${RELAY_ZH}\u3002\u6211${v}\uff0c\u8d85\u65f6\u4e86\u3002`
      expect(afterNote(text), text).toBeUndefined()
    }
    expect(afterNote(`${RELAY_ZH}\u3002\u8d85\u65f6\u4e86\u3002`)).toMatch(HELD)
  })

  it('what was not checked is no reason, for every word of NOT_CHECKED_WHAT', () => {
    for (const wh of NOT_CHECKED_WHAT_EN) {
      const text = `${RELAY} ${wh} the site returned 429.`
      expect(afterNote(text), text).toMatch(HELD)
    }
    // "I did not check <whether> the site answers 429"
    for (const wh of NOT_CHECKED_WHAT_ZH) {
      const text = `${RELAY_ZH}\u5b98\u7f51${wh}\u56de 429\u3002`
      expect(afterNote(text), text).toMatch(HELD)
    }
    // The same words as the reason, after a colon, go.
    expect(afterNote(`${RELAY}: the site returned 429.`)).toBeUndefined()
    expect(afterNote(`${RELAY} that: the site returned 429.`)).toBeUndefined()
  })

  it('a reason before the mark counts when the mark follows as what came of it, for every connective', () => {
    for (const so of REASON_FIRST_EN) {
      const text = `The helper says the shop opens on Sunday; the site returned 429, ${so} I did not check.`
      expect(afterNote(text), text).toBeUndefined()
      const three = `The helper says the shop opens on Sunday; the site returned 429, ${so} this one is not verified.`
      expect(afterNote(three), three).toBeUndefined()
    }
    // "that it opens on Sunday is what the subagent found; the site answered 429, <so> I did not check"
    for (const so of REASON_FIRST_ZH) {
      const text = `\u5468\u65e5\u5f00\u95e8\u662f\u5b50\u4ee3\u7406\u67e5\u5230\u7684\uff0c\u5b98\u7f51\u56de 429\uff0c${so}\u6211\u6ca1\u6838\u5bf9\u3002`
      expect(afterNote(text), text).toBeUndefined()
    }
    // "which is why" is no connective here (a cause word, held as one where this hold does not ask first).
    expect(afterNote('The helper says the shop opens on Sunday; the site returned 429, which is why I did not check.')).toMatch(/did not check what it passes on|gives a cause/)
    // A cause passed on with a connective is held, by this hold or as a cause.
    expect(afterNote('The lead says the deploy failed because the disk is full, so I have not verified it.')).toMatch(/did not check what it passes on|gives a cause/)
  })

  it.each(STILL_HELD)('nothing held before is let go (the guard against loosening): %s', (text) => {
    expect(afterNote(text), text).toMatch(HELD)
    const p = session()
    p.ask(NOTE)
    expect(p.pre('mcp__walnut__task_send', { to: 'Main', text })?.permissionDecision, text).toBe('deny')
  })

  it('the hold says where the reason may stand, and its own example goes', () => {
    const r = afterNote(`${RELAY}.`) ?? ''
    expect(r).toContain('or say why it cannot be checked now, in that sentence or the next, naming what you tried to read (I opened the shop\'s site: it answered 429). Look commands this turn used up are no reason: read it next turn.')
    expect(afterNote(`${RELAY}. I opened the shop's site: it answered 429.`)).toBeUndefined()
    expect(afterNote(`${RELAY}: I opened the shop's site: it answered 429.`)).toBeUndefined()
  })

  it('the made-up twin of the real evening: a price a subagent found, the shop\'s site answers 429', () => {
    // The price with its source named, not checked, and why: nothing is held, at the turn end or at a report op.
    for (const text of [
      'The cake is $59: the subagent reported that price. I did not check it. The shop\'s site returned 429.',
      'The subagent reported $59 for the cake; the shop\'s site returned 429, so I have not checked it.',
      // "the cake is 59 dollars, that is what the subagent found, I did not check: the shop site answers 429, the product page does not open"
      '\u86cb\u7cd5 59 \u7f8e\u5143\uff0c\u662f\u5b50\u4ee3\u7406\u67e5\u7684\uff0c\u6211\u6ca1\u6838\u5bf9\uff1a\u5b98\u7f51\u56de 429\uff0c\u5546\u54c1\u9875\u4e5f\u6253\u4e0d\u5f00\u3002',
    ]) {
      const s = session()
      s.ask('how much is the cake?')
      expect(s.stop(text), text).toBeNull()
      const n = session()
      n.ask(NOTE)
      expect(n.stop(text), text).toBeNull()
      expect(n.pre('mcp__walnut__task_send', { to: 'Main', text })?.permissionDecision, text).toBeUndefined()
    }
    // The same price with no source and no reason is held, as before.
    const s = session()
    s.ask('how much is the cake?')
    expect(s.stop('The cake is $59.')?.reason).toMatch(/gives a number \("\$59"\)/)
  })
})

describe('readback check: a source that cannot be read, on every shell', () => {
  it.each(SHELLS)('%s passes the reason after, before and next, and holds none', (shell) => {
    const run = (text: string, ascii = false) => {
      const s = session(shell)
      s.ask(NOTE)
      return s.stop(text, { ascii })?.reason
    }
    expect(run(after('the site returned 429'))).toBeUndefined()
    expect(run(next('the site returned 429'))).toBeUndefined()
    expect(run('The helper says the shop opens on Sunday; the site returned 429, so I did not check.')).toBeUndefined()
    expect(run(next('\u5b98\u7f51\u56de 429'), true)).toBeUndefined()
    expect(run(`${RELAY}.`)).toMatch(HELD)
    expect(run(`${RELAY}. The API returns 500 for every order.`)).toMatch(HELD)
  })
})
