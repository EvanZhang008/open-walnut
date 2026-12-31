/**
 * What a conversation was given of each task its notices are about (src/core/sessions/notice-content-once.ts):
 * a second notice about the same turn of a parked task points at the words it has, or is no notice, and
 * nothing else is ever cut or dropped. A turn the task ran, or a message sent into it, makes the next
 * notice news whatever its words. Known only from a message that went, forgotten with a compaction, a
 * rewind or a row taken back.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { _resetNoticeContent, forgetNoticeContent, noticeContentOnce, turnMark } from '../../../src/core/sessions/notice-content-once.js'
import { noteTaskInput, resetTaskInputClockForTest } from '../../../src/core/sessions/task-input-clock.js'
import { createEnvelopeKit, type SubtaskNoticeInput, type SubtaskNoticeKind } from '../../../src/core/peers/envelope-kit.js'

const kit = createEnvelopeKit()
const SID = 'ab0104cd-1111-4111-8111-000000000104'
const UNTIL = '2026-12-31T18:00:00.000Z'
const LATER = '2026-12-31T20:00:00.000Z'
const WORDS = 'The seeds are ordered.'
const T0 = Date.parse('2026-12-31T10:00:00.000Z')
/** The mark of the turn whose last row was written `row` minutes in, for a notice queued `at` minutes in. */
const turn = (row: number, at = row) => turnMark(new Date(T0 + row * 60_000).toISOString(), T0 + at * 60_000)
type Rec = { lastCompactUuid?: string; lastCompactAt?: string; inPlaceRewinds?: never[] }

const build = (kind: SubtaskNoticeKind, over: Partial<SubtaskNoticeInput> = {}): string =>
  kit.buildSubtaskNotification({ child: { title: 'Plant the beds', taskId: 't-beds', sessionId: 'ab0105cd-0000' }, kind, waitUntil: UNTIL, turn: turn(1), ...over })
const park = (said?: string, over: Partial<SubtaskNoticeInput> = {}): string => build('waiting', { ...(said ? { lastMessage: { text: said } } : {}), ...over })
/** `text` as a session reads it: which turn it is of is Walnut's own. */
const read = (text: string): string => text.replace(/ turn="[^"]*"/g, '')
/** One message that carries `text`, delivered. */
function give(text: string, rec: Rec = {}): string {
  const once = noticeContentOnce(SID, rec, text)
  once.told(once.text)
  return once.text
}
beforeEach(() => { _resetNoticeContent(); resetTaskInputClockForTest() })

describe('a park\'s last message', () => {
  it('is quoted once; another notice about the same turn points at it, its state and commands kept', () => {
    const first = park(WORDS)
    expect(give(first)).toBe(read(first))
    const again = give(park(WORDS, { waitUntil: LATER, turn: turn(1, 2) }))
    expect(again).toContain(`set itself to WAITING (parked until ${LATER} or until something happens on it).`)
    expect(again).toContain('Its last message is the one you have: task_history {"id":"t-beds"}. A status notice')
    expect(again).not.toContain(WORDS)
    expect(again).not.toContain('quoted')
    expect(again).toContain('\n\nNext:\n')
  })

  it('new words are quoted whole, whatever was given before', () => {
    give(park(WORDS))
    const text = park('The seeds came; the third bed is planted.', { turn: turn(3) })
    expect(give(text)).toBe(read(text))
  })

  it('the same words of a newer turn are a new result: whole ("Done." twice is two results)', () => {
    give(park('Done.'))
    const text = park('Done.', { turn: turn(3) })
    expect(give(text)).toBe(read(text))
  })

  it('the same words after something was sent into the task are whole too', () => {
    give(park(WORDS))
    noteTaskInput('t-beds', T0 + 2 * 60_000)
    const text = park(WORDS, { waitUntil: LATER, turn: turn(1, 3) })
    expect(give(text)).toBe(read(text))
  })

  it('counts what a stop, an error or a completion of that turn quoted', () => {
    for (const kind of ['stopped', 'error', 'completed'] as const) {
      _resetNoticeContent()
      give(build(kind, { lastMessage: { text: WORDS } }))
      expect(give(park(WORDS)), kind).not.toContain(WORDS)
    }
  })

  it('cut at the notice\'s limit it is never taken for the same', () => {
    give(park(undefined, { lastMessage: { text: WORDS, clipped: true } }))
    const text = park(undefined, { lastMessage: { text: WORDS, clipped: true }, waitUntil: LATER })
    expect(give(text)).toBe(read(text))
  })

  it('the same words of another task are new, and so are they in another session', () => {
    give(park(WORDS))
    const other = park(WORDS, { child: { title: 'Sweep the path', taskId: 't-path' } })
    expect(give(other)).toBe(read(other))
    expect(noticeContentOnce('another-session', {}, park(WORDS)).text).toContain(WORDS)
  })
})

describe('the same park told again', () => {
  it('is not sent: nothing written and nothing sent into the task since', () => {
    for (const p of [park(), park(WORDS), park(undefined, { lastMessage: { text: '', ack: true }, waitingOn: 'the seed shop' })]) {
      _resetNoticeContent()
      expect(give(p)).toBe(read(p))
      expect(give(p)).toBe('')
    }
  })

  it('is sent once the task was written to, or wrote anything, with the same time and no words', () => {
    // A lead writes to the parked task; it does the work with tool calls and parks again as it was.
    give(park())
    const worked = park(undefined, { turn: turn(5) })
    expect(give(worked)).toBe(read(worked))
    noteTaskInput('t-beds', T0 + 6 * 60_000)
    const wrote = park(undefined, { turn: turn(5, 7) })
    expect(give(wrote)).toBe(read(wrote))
    expect(give(park(undefined, { turn: turn(5, 8) }))).toBe('')
  })

  it('is sent when the time, what it waits on or its status line changed', () => {
    const ack = { lastMessage: { text: '', ack: true } }
    give(park(undefined, { ...ack, waitingOn: 'the seed shop' }))
    for (const text of [
      park(undefined, { ...ack, waitingOn: 'the seed shop', waitUntil: LATER }),
      park(undefined, { ...ack, waitingOn: 'the weather', waitUntil: LATER }),
      park(undefined, { ...ack, waitingOn: 'the weather', waitUntil: LATER }).replace('\n</walnut-message>', '\n\nIts status now: Needs you.\n</walnut-message>'),
    ]) expect(give(text)).toBe(read(text))
  })

  it('is sent when it does not say which turn it is of', () => {
    const unsaid = park(WORDS, { turn: undefined })
    give(unsaid)
    expect(give(unsaid)).toBe(unsaid)
    expect(turnMark(undefined, T0)).toBeUndefined()
    expect(turnMark(new Date(T0).toISOString(), undefined)).toBeUndefined()
  })

  it('is sent after any other notice about the task: a stop in between makes the park news', () => {
    give(park())
    give(build('stopped', { lastMessage: { text: 'Half the beds are dug.' } }))
    expect(give(park())).toBe(read(park()))
  })

  it('is sent when its last message could not be read: it may hold new words', () => {
    for (const wordsUnread of ['timed_out', 'failed'] as const) {
      const text = park(undefined, { wordsUnread })
      give(text)
      expect(give(text)).toBe(read(text))
    }
  })

  it('goes from a message of several with no gap, and the rest stays byte for byte', () => {
    give(park())
    const [a, b] = [build('stopped', { child: { title: 'A', taskId: 't-a' } }), build('completed', { child: { title: 'B', taskId: 't-b' } })]
    expect(give(`${a}\n\n${park()}\n\n${b}`)).toBe(read(`${a}\n\n${b}`))
    expect(give(`${a}\n\n${park()}`)).toBe(read(a))
    expect(give(`${park()}\n\n${b}`)).toBe(read(b))
  })

  it('twice in one message goes once', () => {
    expect(give(`${park()}\n\n${park()}`)).toBe(read(park()))
  })
})

describe('never cut and never dropped', () => {
  const partial = build('completed', { lastMessage: { text: WORDS } }).replace('\n\nNext:', '\n\nPARTIAL: its result says these are not done:\n- the last bed\n\nNext:')
  it.each([
    ['a stop', build('stopped', { lastMessage: { text: WORDS } })],
    ['an error', build('error', { error: 'the pump broke', lastMessage: { text: WORDS } })],
    ['a block on the user', build('blocked', { blockedOn: 'Bash', lastMessage: { text: WORDS } })],
    ['a completion', build('completed', { lastMessage: { text: WORDS } })],
    ['a Partial result', partial],
    ['a request\'s fallback', kit.buildRequestNotification({ id: 'rq-9', preview: 'Which bed?' }, 'completed', { title: 'Plant the beds', taskId: 't-beds', phase: 'WAITING', lastMessage: { text: WORDS } })],
    ['another task\'s note', kit.buildPeerWrapper(WORDS, { title: 'Plant the beds', shortId: 'ab0105cd', host: 'local', taskId: 't-beds' })],
  ])('%s, given twice, reads the same twice', (_name, text) => {
    give(park(WORDS))
    expect(give(text)).toBe(read(text))
    expect(give(text)).toBe(read(text))
  })
})

describe('known only from what was read', () => {
  it('a message that never went, or that does not hold the notice, gives nothing', () => {
    noticeContentOnce(SID, {}, park(WORDS))
    expect(give(park(WORDS))).toContain(WORDS)
    _resetNoticeContent()
    noticeContentOnce(SID, {}, park(WORDS)).told('hello')
    expect(give(park(WORDS))).toContain(WORDS)
  })

  it.each<[string, Rec]>([['a compaction', { lastCompactUuid: 'c-1' }], ['a rewind', { inPlaceRewinds: [{} as never] }]])('%s: whole again', (_name, rec) => {
    give(park(WORDS))
    expect(give(park(WORDS), rec)).toBe(read(park(WORDS)))
  })

  it('a row taken back: whole again', () => {
    give(park(WORDS))
    forgetNoticeContent(SID)
    expect(give(park(WORDS))).toBe(read(park(WORDS)))
  })

  it('a session with no record: whole, and which turn it is of is still taken out', () => {
    give(park(WORDS))
    expect(noticeContentOnce(SID, null, park(WORDS)).text).toBe(read(park(WORDS)))
  })
})
