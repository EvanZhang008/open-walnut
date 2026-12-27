/**
 * Guard: the Threads rules every task with Threads on, and Main and every lead, carry on every call stay
 * short (thread-rules.ts threadsRules). What the reader or the store refuses in words that name the fix
 * is in those refusals; this test fails when the block grows past its cap, when it loses a rule only it
 * carries, or when a refusal it relies on stops teaching the fix. Invented garden data.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { THREADS_RULE_FORMS, withSaid } from '../../../src/core/sessions/session-context.js'
import { AGENT_OPENS_TAG_RULE, CARD_READ_SWAPS, LINE_FACTS, REQUEST_RULE, SAID_AT, SAID_RULE, SAY_ONCE, withCardRead } from '../../../src/core/org/thread-rules.js'
import { setCardFull } from '../../../src/core/org/card-full-switch.js'
import { setRequestResponse } from '../../../src/core/org/request-response-switch.js'
import { setThreadsRequests } from '../../../src/core/org/thread-requests-switch.js'
import { withNodeCloses } from '../../../src/core/org/thread-node-close.js'
import { CARD_STOP_LINES } from '../../../src/core/org/reply-card-stop.js'
import { LINE_TOLD_TEXTS } from '../../../src/core/org/reply-card-told.js'
import { CARD_OPEN_FORM, readCardTags } from '../../../src/lib/card-tag.js'
import { userKindVerdict } from '../../../src/core/org/user-kind.js'
import { setOneMatter } from '../../../src/core/org/thread-one-matter.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setThreadsKept } from '../../../src/core/org/threads-kept.js'
import { keeperPrompts } from './thread-rule-places.js'
import { getOp } from '../../../src/ops/index.js'
import { userAwayText } from '../../../src/core/hints/hint-registry.js'

const bytes = (s: string) => Buffer.byteLength(s, 'utf8')
const FORMS = Object.entries(THREADS_RULE_FORMS)
const keepers = () => keeperPrompts().filter((k) => k.keeps)

/**
 * Measured 2026-12-25 as built (every switch-gated sentence out, the card-read sentences in), plus 20.
 * 2026-12-11 (the user: "do not put what is not needed into the context"): cut to what a session needs on
 * every turn; each sentence that left is said where the session meets it.
 */
// 2026-12-27: + 25 for the one sentence that says his chat words answer a decision (76 bytes, 52 taken out beside it): only the session can tell an answer from a question back.
const CAPS: Record<string, number> = { task: 2_995, 'task, Threads only': 3_325, org: 2_900, 'org, Brief off': 2_883 }
/** The two gated sentences: what a reply is to an earlier request, and what his newest message asks. */
const SAID_MAX = 221
// 2026-12-25: + 161 for request=, title= and about= in place of asks= (the user wants each Request titled by the agent, and titled again as it changes).
const REQUEST_MAX = 591

afterEach(() => { setOneMatter(false); setReplyIsCard(false); setReplyTag(false); setThreadsKept(false); setThreadsRequests(false); setRequestResponse(false); setCardFull(false) })

describe('the Threads rules stay short', () => {
  it('each form is within its cap', () => {
    expect(FORMS.map(([name]) => name)).toEqual(Object.keys(CAPS))
    const over = FORMS.filter(([name, text]) => bytes(text) > CAPS[name]).map(([name, text]) => `${name}: ${bytes(text)} > ${CAPS[name]}`)
    expect(over, 'the block grew: say it in a refusal Walnut sends when it is needed, or cut words, before raising a cap').toEqual([])
  })

  it('keeps what only it says: whose thread, the line and its states, a decision, the proof, the quiet reply', () => {
    for (const [name, text] of FORMS) {
      for (const words of [
        AGENT_OPENS_TAG_RULE, SAY_ONCE, LINE_FACTS,
        // 2026-12-24: one matter, one card: the other card's void ask is taken back without words, handed work is its task's.
        'on one card: thread_update adds no words, only ends asks his words void elsewhere (outdated=why, close_why, new ask; not a done line); handed tasks write it.',
        `Open each thread's words with ${CARD_OPEN_FORM}, end them with its line (hidden; they draw its card); every line carries latest`,
        '<walnut-card thread="th-..." state="done" latest="..."/>', 'Use only a thread id Walnut gave you.', 'proof\'s path or URL',
        'Never tell him what you did to a thread', 'Write each line bare.', 'state="done" words="<his words, exactly>"',
      ]) expect(text, `${name}: ${words}`).toContain(words)
      expect(text, name).toMatch(/no state: needs="you" options="Larch; Oak" \(1 to 5, your pick first\) kind="<its user_kind>" why="<what makes it that kind>"/)
      // 2026-12-24: a thread's own state read back to him as its status ("answered") told him it was over. Said once, with its why.
      expect(text.split('its status only in his page\'s words: they count what he read').length, name).toBe(2)
      // 2026-11-30 replay: a rule worded "show a line only in backticks" made sessions wrap their real lines in them.
      for (const not of ['backticks', 'no longer apply', 'summary=']) expect(text, `${name}: ${not}`).not.toContain(not)
    }
    expect(THREADS_RULE_FORMS.task).toContain('Hand his ask on with its thread (thread on task_create, task_send, task_start)')
    expect(THREADS_RULE_FORMS.org).toContain('Hand his ask on with its thread')
    expect(THREADS_RULE_FORMS['task, Threads only']).toContain('gives each thread\'s words in its two lines')
  })

  /**
   * 2026-12-11: what left the block, still said where the session meets it. One place per update and the proof
   * never only in a letter ride the letter op; what needs him while he is away is the user-away hint's own words;
   * when to open a thread is thread_create's own description.
   */
  it('what left the block is said where the session meets it', () => {
    const letter = getOp('human_inbox_send')!.description
    // Any task with Threads on, not only Main and the leads: a decision on a thread is its needs line.
    expect(letter).toMatch(/One place per update: any task that keeps Threads[\s\S]*never also a letter; a decision on it is its needs line/)
    expect(letter).toContain('never only in a letter')
    expect(userAwayText(60 * 60_000)).toMatch(/is on none of his threads[^.]*goes to his inbox \(a decision as action_required\)/)
    expect(getOp('thread_create')!.description).toMatch(/must act on or asked to follow[^:]*never as a progress feed/)
    for (const [name, text] of FORMS) {
      for (const gone of ['One place per update', 'A merge line goes alone.', 'Walnut sends back', 'at most 60 width units', 'Open a thread yourself']) expect(text, `${name}: ${gone}`).not.toContain(gone)
    }
  })

  /**
   * The card read (threads_card_full, card-full.ts) catches a card written past him: while it is on, the card
   * rules leave that sentence to it; off, it is said.
   */
  it('the card-read sentences leave only while the card read is on', () => {
    const said = 'Write to him as "you"'
    for (const [name, text] of FORMS) {
      const on = withCardRead(text, true)
      expect(text, name).toContain(said)
      expect(on, name).not.toContain(said)
      expect(withCardRead(text, false), name).toBe(text)
      // Each swap applies once, and nothing else moves.
      const cut = CARD_READ_SWAPS.reduce((n, [was, now]) => n + (text.includes(was) ? bytes(was) - bytes(now) : 0), 0)
      expect(bytes(text) - bytes(on), name).toBe(cut)
      // The card read sees the card, never the chat: only this sentence says a thing once (2026-12-23), so it stays.
      expect(on, name).toContain('Say a thing once, in a reply')
      expect(on, name).toContain('Answers, decisions read alone (the proof')
    }
    // Through the prompt: the switch read as the prompt reads it.
    for (const k of keepers()) expect(k.text, k.name).toContain(said)
    setCardFull(true)
    for (const k of keepers()) expect(k.text, k.name).not.toContain(said)
  })

  it('a decision line written as the block shows it is one Walnut reads', () => {
    const line = '<walnut-card thread="th-aaaaaaaaaaaa" state="needs" ask="Which tree for the corner?" summary="Larch grows fast; Oak lives longer. I pick Larch." options="Larch; Oak" kind="choice" why="his garden, his taste"/>'
    expect(readCardTags(`Pick one.\n${line}`)).toMatchObject({ errors: [], cards: [{ state: 'needs', options: ['Larch', 'Oak'] }] })
  })
})

/**
 * What a reply is to an earlier request (thread-rules.ts SAID_RULE) and threads_request_response (REQUEST_RULE), put in by
 * session-context.ts withSaid at SAID_AT, only while the contract is in force (the reply as the card,
 * numbered requests on): each sentence once, right after the states, and no other byte.
 */
describe('the agent\'s word on its reply: its sentences, only while the contract is in force', () => {
  const inForce = () => { setOneMatter(true); setReplyTag(true); setThreadsKept(true); setReplyIsCard(true); setThreadsRequests(true) }

  it('the marker is once in each form, and nothing is said while the contract is not in force', () => {
    for (const [name, text] of FORMS) expect(text.split(SAID_AT).length - 1, name).toBe(1)
    const unsaid = () => { for (const [name, text] of FORMS) expect(withSaid(text), name).toBe(text) }
    unsaid()
    // Numbered requests on, the reply not the card.
    setThreadsRequests(true); setRequestResponse(true)
    unsaid()
    // In force for the reader, numbered requests off: nothing to number, nothing taught.
    inForce(); setThreadsRequests(false)
    unsaid()
  })

  it('in force: each sentence once right after the states, and no other byte, the node\'s own close on or off', () => {
    expect(bytes(SAID_RULE)).toBeLessThanOrEqual(SAID_MAX)
    expect(bytes(REQUEST_RULE)).toBeLessThanOrEqual(REQUEST_MAX)
    inForce()
    for (const [name, text] of FORMS) {
      for (const closes of [false, true]) {
        const base = withNodeCloses(text, closes)
        setRequestResponse(false)
        const on = withSaid(base)
        expect(on, name).toContain(`${LINE_FACTS}${SAID_RULE}`)
        expect(on.split(SAID_RULE).length, name).toBe(2)
        expect(on.replace(SAID_RULE, ''), name).toBe(base)
        setRequestResponse(true)
        expect(withSaid(base), name).toBe(on.replace(SAID_RULE, () => SAID_RULE + REQUEST_RULE))
      }
    }
    for (const k of keepers()) for (const words of [SAID_RULE, REQUEST_RULE, LINE_FACTS]) expect(k.text.split(words).length, k.name).toBe(2)
    setReplyIsCard(false)
    for (const k of keepers()) for (const words of [SAID_RULE, REQUEST_RULE]) expect(k.text, k.name).not.toContain(words)
  })

  it('says each new word the way the reader takes it: continues and replaces by number, from the note', () => {
    expect(SAID_RULE).toContain('continues="#57"')
    expect(SAID_RULE).toContain('replaces="#57"')
    expect(SAID_AT.endsWith(' ')).toBe(true)
    const line = '<walnut-card thread="th-aaaaaaaaaaaa" state="wip" needs="you" latest="Bed 3 planted" continues="#57"/>'
    expect(readCardTags(`Bed 3 planted.\n${line}`, { reply: true, said: true })).toMatchObject({ errors: [], cards: [{ state: 'working', update: true, continues: [57] }] })
    expect(readCardTags(`Plant 15 cm, not 10.\n<walnut-card thread="th-aaaaaaaaaaaa" state="answered" latest="15 cm" replaces="#57"/>`, { reply: true, said: true }).errors).toEqual([])
  })

  it('every attribute the request sentence shows is one the reader takes', () => {
    const read = (v: string) => readCardTags(`15 cm.\n<walnut-card thread="th-aaaaaaaaaaaa" state="answered" latest="15 cm" ${v}/>`, { reply: true, said: true, request: true })
    for (const [, v] of REQUEST_RULE.matchAll(/((?:same|follows|title|about)="[^"]*")/g)) expect(read(v!).errors, v).toEqual([])
  })
})

describe('what left the block is taught by the refusal that fires', () => {
  const read = (lines: string[]) => readCardTags(['Done.', ...lines].join('\n')).errors.join(' | ')
  it('two lines of one thread, at most six, at the reply\'s end, a quote as &quot;, a merge alone', () => {
    const a = '<walnut-card thread="th-aaaaaaaaaaaa" state="answered"/>'
    expect(read([a, a])).toMatch(/2 card lines name th-aaaaaaaaaaaa: the first was read, the later one was not/)
    expect(read(Array.from({ length: 7 }, (_, i) => `<walnut-card thread="th-aaaaaaaaaa0${i}" state="answered"/>`))).toMatch(/at most 6 card lines/)
    expect(readCardTags(`${a}\nOne.\nTwo.\nThree.\nFour.`).errors.join(' ')).toMatch(/not among the reply's last lines: move it to the end/)
    expect(read(['<walnut-card thread="th-aaaaaaaaaaaa" state="answered" summary="he said "yes" today"/>'])).toMatch(/a quote inside a value is &quot;/)
    expect(read(['<walnut-card thread="th-aaaaaaaaaaaa" merge="th-bbbbbbbbbbbb" state="working"/>'])).toMatch(/merge goes alone/)
    // What goes back carries the line's form with the reason.
    expect(CARD_STOP_LINES.unread('x')).toContain('<walnut-card thread="th-..." state="done"/>')
  })

  it('a decision\'s kind, why and options, and a merge\'s words, are named as the line\'s attributes', () => {
    const kind = userKindVerdict({ user_kind: 'choice' })
    expect(kind.ok).toBe(false)
    expect(LINE_TOLD_TEXTS.needs('th-aaaaaaaaaaaa', kind.ok ? '' : kind.message)).toContain('kind="..." and user_kind_why is why="..."')
    expect(LINE_TOLD_TEXTS.needs('th-aaaaaaaaaaaa', 'options takes 1 to 5')).toContain('options="first; second", 1 to 5, the one you recommend first')
    expect(LINE_TOLD_TEXTS.merge('th-aaaaaaaaaaaa', 'merging into it takes user_words')).toContain('words="..."')
  })

  it('a line with no id Walnut gave is dropped, saying where ids come from', () => {
    expect(LINE_TOLD_TEXTS.unnamed('none')).toMatch(/whose id you were given, in the note on his message/)
  })
})
