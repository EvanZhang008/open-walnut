/**
 * Guard: the Threads rules every task with Threads on, and Main and every lead, carry on every call stay
 * short (thread-rules.ts threadsRules). What the reader or the store refuses in words that name the fix
 * is in those refusals; this test fails when the block grows past its cap, when it loses a rule only it
 * carries, or when a refusal it relies on stops teaching the fix. Invented garden data.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { THREADS_RULE_FORMS, withSaid } from '../../../src/core/sessions/session-context.js'
import { AGENT_OPENS_TAG_RULE, LINE_FACTS, REACT_RULE, REQUEST_RULE, SAID_AT, SAID_RULE, SAY_ONCE } from '../../../src/core/org/thread-rules.js'
import { setRequestResponse } from '../../../src/core/org/request-response-switch.js'
import { setMessageReactions } from '../../../src/core/org/message-reactions-switch.js'
import { withNodeCloses } from '../../../src/core/org/thread-node-close.js'
import { CARD_STOP_LINES } from '../../../src/core/org/reply-card-stop.js'
import { LINE_TOLD_TEXTS } from '../../../src/core/org/reply-card-told.js'
import { CARD_OPEN_FORM, readCardTags } from '../../../src/lib/card-tag.js'
import { userKindVerdict } from '../../../src/core/org/user-kind.js'
import { keeperPrompts } from './thread-rule-places.js'
import { getOp } from '../../../src/ops/index.js'
import { userAwayText } from '../../../src/core/hints/hint-registry.js'

const bytes = (s: string) => Buffer.byteLength(s, 'utf8')
const FORMS = Object.entries(THREADS_RULE_FORMS)
const keepers = () => keeperPrompts().filter((k) => k.keeps)

/**
 * Measured as built (every switch-gated sentence out, the card-read sentences in), plus 20.
 * Context holds only what is needed: the block has what a session needs on every turn; any other
 * sentence is said where the session meets it.
 */
// Includes the one sentence that says chat words answer a decision: only the session can tell an answer from a question back.
const CAPS: Record<string, number> = { task: 2_995, 'task, Threads only': 3_325, org: 2_900, 'org, Brief off': 2_883 }
/** The two gated sentences: what a reply is to an earlier request, and what his newest message asks. */
const SAID_MAX = 221
// Covers request=, title= and about=: the agent titles each Request, and titles it again as it changes, so the title stays accurate.
// And whom the words answer: one number answers that message alone, both numbers both.
const REQUEST_MAX = 645
/** With message_reactions: an emoji on his message in place of words that only say "received". */
const REACT_MAX = 274

afterEach(() => { setRequestResponse(false); setMessageReactions(false) })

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
        // One matter, one card: the other card's void ask is taken back without words, handed work is its task's.
        'on one card: thread_update only makes 3 or more unread replies one (covers) or ends asks his words void elsewhere (outdated=why, close_why, new ask; not a done line); handed tasks write it.',
        `Open each thread's words with ${CARD_OPEN_FORM}, end them with its line (hidden; they draw its card); every line carries latest`,
        '<walnut-card thread="th-..." state="done" latest="..."/>', 'Use only a thread id Walnut gave you.', 'proof\'s path or URL',
        'Never tell him what you did to a thread', 'Write each line bare.', 'state="done" words="<his words, exactly>"',
      ]) expect(text, `${name}: ${words}`).toContain(words)
      expect(text, name).toMatch(/no state: needs="you" ask="<question>" options="Larch; Oak" \(1 to 5, your pick first\) kind="<user_kind>" why="<why that kind>"/)
      // A thread's own state given as its status ("answered") can read as if the matter is over. Said once, with its why.
      expect(text.split('its status only in his page\'s words: they count what he read').length, name).toBe(2)
      // A rule worded "show a line only in backticks" can make sessions wrap their real lines in them.
      for (const not of ['backticks', 'no longer apply', 'summary=']) expect(text, `${name}: ${not}`).not.toContain(not)
    }
    expect(THREADS_RULE_FORMS.task).toContain('Hand his ask on with its thread (thread on task_create, task_send, task_start)')
    expect(THREADS_RULE_FORMS.org).toContain('Hand his ask on with its thread')
    expect(THREADS_RULE_FORMS['task, Threads only']).toContain('gives each thread\'s words in its two lines')
  })

  /**
   * What the block leaves out is said where the session meets it. One place per update and the proof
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

  it('says a thing once, and that a decision is read alone', () => {
    for (const [name, text] of FORMS) {
      // Only this sentence says a thing once, so it stays.
      expect(text, name).toContain('Say a thing once, in a reply')
      expect(text, name).toContain('Answers, decisions read alone (what each thing named is, the proof')
      // Named in the prompt, never judged after: a second model used to read each card for these two.
      expect(text, name).toContain('Write to him as "you", others by role.')
    }
  })

  it('a decision line written as the block shows it is one Walnut reads', () => {
    const line = '<walnut-card thread="th-aaaaaaaaaaaa" state="needs" ask="Which tree for the corner?" summary="Larch grows fast; Oak lives longer. I pick Larch." options="Larch; Oak" kind="choice" why="his garden, his taste"/>'
    expect(readCardTags(`Pick one.\n${line}`)).toMatchObject({ errors: [], cards: [{ state: 'needs', options: ['Larch', 'Oak'] }] })
  })
})

/**
 * What a reply is to an earlier request (thread-rules.ts SAID_RULE) and threads_request_response (REQUEST_RULE), put in by
 * session-context.ts withSaid at SAID_AT: each sentence once, right after the states, and no other byte.
 */
describe('the agent\'s word on its reply: its sentences', () => {
  it('the marker is once in each form', () => {
    for (const [name, text] of FORMS) expect(text.split(SAID_AT).length - 1, name).toBe(1)
  })

  it('each sentence once right after the states, and no other byte, the node\'s own close on or off', () => {
    expect(bytes(SAID_RULE)).toBeLessThanOrEqual(SAID_MAX)
    expect(bytes(REQUEST_RULE)).toBeLessThanOrEqual(REQUEST_MAX)
    expect(bytes(REACT_RULE)).toBeLessThanOrEqual(REACT_MAX)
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
        setMessageReactions(true)
        expect(withSaid(base), name).toBe(on.replace(SAID_RULE, () => SAID_RULE + REQUEST_RULE + REACT_RULE))
        setMessageReactions(false)
      }
    }
    for (const k of keepers()) for (const words of [SAID_RULE, REQUEST_RULE, LINE_FACTS]) expect(k.text.split(words).length, k.name).toBe(2)
  })

  it('says each new word the way the reader takes it: continues and replaces by number, from the note', () => {
    // An ordinary answer names no message of his: only a correction does (card-tag.ts).
    for (const rule of [SAID_RULE, REQUEST_RULE]) expect(rule).not.toContain('continues=')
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
    // A merge with more beside it is read as the merge alone, and that is told once.
    expect(readCardTags('Done.\n<walnut-card thread="th-aaaaaaaaaaaa" merge="th-bbbbbbbbbbbb" state="working"/>').left?.map((x) => x.error)).toEqual([expect.stringMatching(/state beside a merge: it goes alone/)])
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
