/**
 * The readback check's hold of a relay marked "not checked", and a source that cannot be read now
 * (src/lib/readback-kinds.ts SOURCE_REFUSED, REASON_COMES_FIRST, SOURCE_NAMED; claim() of src/providers/readback-guard-hook.ts),
 * run for real through the hook's own commands.
 *
 * 2026-12-15: a lead passed on a price a subagent had found, said it had not checked it, was held, went to read the
 * shop's site, got a 429, and was held again: the hold took a reason only right after "not checked" in the same
 * sentence, and a status code was no reason. Four holds in one evening, with the user in a hurry. The class: a
 * session that says what it passes on is not checked, and says the source cannot be read now, goes: the reason may
 * stand after the mark, before it when the mark follows as what came of it, or in the next sentence when it is that
 * a named source refused the read. What is held stays held: no reason, a reason that is the relayed words' own, look
 * commands used up.
 *
 * Class guard: every entry of SOURCE_REFUSED, every connective of REASON_COMES_FIRST and every noun of SOURCE_NAMED
 * has a sentence here that passes, and the same sentence without it is held. Every example is made up.
 */
import { describe, it, expect, afterAll, afterEach } from 'vitest'
import { SHELLS, removeReadbackRoot, session, listEntries } from './readback-session.js'
import { SOURCE_REFUSED, REASON_FIRST_EN, REASON_FIRST_ZH, SOURCE_NOUNS_EN, SOURCE_NOUNS_ZH } from '../../src/lib/readback-kinds.js'

// Every hook run is a spawnSync: a macrotask between tests lets the worker answer vitest (readback-guard-hook.test.ts).
afterEach(() => new Promise<void>((done) => setImmediate(done)))
afterAll(removeReadbackRoot)

const NOTE = '<walnut-message kind="peer-note" from="Bakery helper">the helper is back</walnut-message>'
const HELD = /says it did not check what it passes on/
/** The reply a turn a notice started ends on: held (its reason) or let go (undefined). */
const afterNote = (text: string): string | undefined => {
  const s = session()
  s.ask(NOTE)
  return s.stop(text)?.reason
}

/** A relay marked not checked, with no reason: held. Chinese: "that it opens on Sunday is what the subagent found, I did not check". */
const RELAY = 'The helper says the shop opens on Sunday; I did not check'
const RELAY_ZH = '\u5468\u65e5\u5f00\u95e8\u662f\u5b50\u4ee3\u7406\u67e5\u5230\u7684\uff0c\u6211\u6ca1\u6838\u5bf9'

/**
 * Why the source cannot be read, one per entry. Chinese: "the site answered 429", "the site is rate limited", "the
 * site timed out", "the site's request was stopped / blocked / refused", "the site refuses access", "the site cannot be
 * visited", "cannot get into the site", "the page does not load", "the site wants a sign-in", "the site shows a
 * captcha", "the site does not open", "cannot read the page", "cannot get the page", "cannot connect to the site",
 * "cannot see the page", "cannot pull the page", "the site cannot be looked up" (twice), "the site is offline", "the site is not
 * online", "I have no permission".
 */
const REFUSED: string[] = [
  'the site returned 429', 'the site rate limited the request', 'too many requests on the site', 'the page is forbidden', 'the site timed out',
  'a timeout on the site', 'the page is blocked', 'the site shows a captcha', 'the page is behind a paywall', 'the site shows a login wall',
  'the page did not load', 'the site refused the request', 'the site is offline', 'the site is not reachable', 'the site is unreachable',
  'there is no access to the site', 'there is no permission for the page', 'I could not open the page',
  '\u5b98\u7f51\u56de 429', '\u5b98\u7f51\u9650\u6d41\u4e86', '\u5b98\u7f51\u8d85\u65f6', '\u5b98\u7f51\u8bf7\u6c42\u88ab\u62e6', '\u5b98\u7f51\u8bf7\u6c42\u88ab\u6321', '\u5b98\u7f51\u8bf7\u6c42\u88ab\u62d2', '\u5b98\u7f51\u62d2\u7edd\u8bbf\u95ee', '\u5b98\u7f51\u8bbf\u95ee\u4e0d\u4e86', '\u5b98\u7f51\u8fdb\u4e0d\u53bb', '\u9875\u9762\u52a0\u8f7d\u4e0d\u51fa\u6765',
  '\u5b98\u7f51\u8981\u767b\u5f55', '\u5b98\u7f51\u5f39\u9a8c\u8bc1\u7801', '\u5b98\u7f51\u6253\u4e0d\u5f00', '\u9875\u9762\u8bfb\u4e0d\u5230', '\u9875\u9762\u62ff\u4e0d\u5230', '\u5b98\u7f51\u8fde\u4e0d\u4e0a', '\u9875\u9762\u770b\u4e0d\u5230', '\u9875\u9762\u62c9\u4e0d\u5230', '\u5b98\u7f51\u67e5\u4e0d\u4e86', '\u5b98\u7f51\u67e5\u4e0d\u5230',
  '\u5b98\u7f51\u79bb\u7ebf', '\u5b98\u7f51\u4e0d\u5728\u7ebf', '\u6211\u6ca1\u6709\u6743\u9650',
]
const isZh = (t: string) => /[^\x00-\x7f]/.test(t)
/** The reason after the mark, in its sentence; and as a sentence of its own after it. */
const after = (why: string) => (isZh(why) ? `${RELAY_ZH}\uff1a${why}\u3002` : `${RELAY}: ${why}.`)
const next = (why: string) => (isZh(why) ? `${RELAY_ZH}\u3002${why}\u3002` : `${RELAY}. ${why[0]!.toUpperCase()}${why.slice(1)}.`)

describe('readback check: a relay marked not checked, with a source that cannot be read now (class guard)', () => {
  it('every entry of SOURCE_REFUSED has a reason here that passes after the mark and as the next sentence, and is held without it', () => {
    const low = REFUSED.map((t) => t.toLowerCase())
    for (const e of listEntries(SOURCE_REFUSED)) {
      const why = low.find((t) => e.test(t))
      expect(why, String(e)).toBeDefined()
      expect(afterNote(after(why!)), after(why!)).toBeUndefined()
      expect(afterNote(next(why!)), next(why!)).toBeUndefined()
      const without = why!.replace(e, ' it ')
      expect(afterNote(after(without)), `${String(e)}: ${after(without)}`).toMatch(HELD)
      expect(afterNote(next(without)), `${String(e)}: ${next(without)}`).toMatch(HELD)
    }
  })

  it('every reason here passes after the mark and as the next sentence at a report op', () => {
    for (const why of REFUSED) {
      for (const text of [after(why), next(why)]) {
        const p = session()
        p.ask(NOTE)
        expect(p.pre('mcp__walnut__task_send', { to: 'Main', text })?.permissionDecision, text).toBeUndefined()
      }
    }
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
    // Without the connective the words before the mark are the relayed ones' own.
    expect(afterNote('The helper says the shop opens on Sunday; the site returned 429; I did not check.')).toMatch(HELD)
    expect(afterNote('\u5468\u65e5\u5f00\u95e8\u662f\u5b50\u4ee3\u7406\u67e5\u5230\u7684\uff0c\u5b98\u7f51\u56de 429\uff0c\u6211\u6ca1\u6838\u5bf9\u3002')).toMatch(HELD)
    expect(afterNote('The lead says the deploy failed because the disk is full; not verified.')).toMatch(HELD)
  })

  it('the next sentence counts with every noun of SOURCE_NAMED, and with the session failing to', () => {
    for (const n of SOURCE_NOUNS_EN) {
      const text = `${RELAY}. The ${n} returned 429.`
      expect(afterNote(text), text).toBeUndefined()
    }
    // "<noun> answered 429"
    for (const n of SOURCE_NOUNS_ZH) {
      const text = `${RELAY_ZH}\u3002${n}\u56de 429\u3002`
      expect(afterNote(text), text).toBeUndefined()
    }
    expect(afterNote(`${RELAY}. I could not get past the captcha.`)).toBeUndefined()
    // "I cannot open it: rate limited"
    expect(afterNote(`${RELAY_ZH}\u3002\u6211\u6253\u4e0d\u5f00\uff0c\u9650\u6d41\u4e86\u3002`)).toBeUndefined()
  })

  it('what is no reason stays held', () => {
    for (const text of [
      `${RELAY}.`, `${RELAY_ZH}\u3002`,
      // The next sentence passes more of the relay on, or tells of the thing, or holds a number that is no status code.
      `${RELAY}. The helper also says the site returned 429 all day.`,
      `${RELAY}. It failed because the oven broke.`,
      `${RELAY}. It serves 500 people a day.`,
      `${RELAY}. The shop is two streets away.`,
      // Refused words with no source named may tell of the thing. Chinese: "the deploy was stopped", "it answered 429".
      `${RELAY}. The order was blocked.`,
      `${RELAY}. It returned 429.`,
      `${RELAY}. I think the order was refused.`,
      `${RELAY_ZH}\u3002\u90e8\u7f72\u88ab\u62e6\u4e86\u3002`,
      `${RELAY_ZH}\u3002\u5b83\u56de 429\u3002`,
      // Two sentences on: no reason of this mark.
      `${RELAY}. The shop is two streets away. The site returned 429.`,
      // Look commands this turn used up are none, before or after.
      `${RELAY}: my look commands this turn are used up.`,
      'The helper says the shop opens on Sunday; my look commands this turn are used up, so I did not check.',
    ]) expect(afterNote(text), text).toMatch(HELD)
  })

  it('the hold says where the reason may stand', () => {
    expect(afterNote(`${RELAY}.`)).toContain('or say why it cannot be checked now, in that sentence or the next (the site answered 429, the page needs a sign-in;')
  })

  it('the made-up twin of the real evening: a price a subagent found, the shop\'s site answers 429', () => {
    // The price with its source named, not checked, and why: nothing is held, at the turn end or at a report op.
    for (const text of [
      'The cake is $59: the subagent reported that price. I did not check it. The shop\'s site returned 429.',
      'The subagent reported $59 for the cake; the shop\'s site returned 429, so I have not checked it.',
      // "the cake is 59 dollars, that is what the subagent found, I did not check: the shop site answers 429 and does not open"
      '\u86cb\u7cd5 59 \u7f8e\u5143\uff0c\u662f\u5b50\u4ee3\u7406\u67e5\u7684\uff0c\u6211\u6ca1\u6838\u5bf9\uff1a\u5b98\u7f51\u56de 429\uff0c\u6253\u4e0d\u5f00\u3002',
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
    expect(run(`${RELAY}. It serves 500 people a day.`)).toMatch(HELD)
  })
})
