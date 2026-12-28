/**
 * The words and the one press of Organize on the Threads page (web/src/components/org/thread-organize-model.ts
 * and thread-organize-run.ts), pure. A press changes no card: it asks the agents that keep them, so
 * every word here says whom it asks, whom it asked and whom it could not reach, never what became of a card.
 * Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import type { OrganizeResult, OrganizeSent } from '../../web/src/api/org-organize'
import {
  ASKED_BEFORE_WORDS, COMPACT_OFF_LINE, NAMES_SHOWN, NOTHING_WORDS, UNCOUNTED_WORDS, UNREACHED_NOTE,
  askSaid, askToWords, confirmRows, confirmSendWords, countOf, emptyPromptWords, menuRows, mergesHeadWords, mergesRowWords,
  notAskedWords, notDeliveredWords, nothingAtAll, previewWords, promptOwnerWords, runAllWords, uncounted,
} from '../../web/src/components/org/thread-organize-model'
import { canRetry, reduceRun, runBusy, runSaid, type OrganizeRun, type RunEvent } from '../../web/src/components/org/thread-organize-run'

const AT = '2026-12-14T09:00:00.000Z'
const IDS = ['compact', 'close', 'merge', 'stale'] as const
const NAMES = { compact: 'Combine replies', close: 'Close what is over', merge: 'Merge one subject', stale: 'Refresh stale cards' }
const ACTIONS = IDS.map((id) => ({ id, name: NAMES[id], line: `The ${id} line.`, never: [], prompt: '', default: '', overridden: false }))
const c = (agents: number, cards: number, unreached = 0) => ({ agents, cards, unreached })
const MANY = { compact: c(1, 2), close: c(3, 12), merge: c(2, 9), stale: c(3, 7), all: c(4, 21) }
const NONE = { compact: c(0, 0), close: c(0, 0), merge: c(0, 0), stale: c(0, 0), all: c(0, 0) }
const asked = (title: string, cards = 2) => ({ task: `task-${title}`, title, session: `session-${title}`, cards })
const sent = (over: Partial<OrganizeSent> = {}): OrganizeSent => ({ agents: 0, cards: 0, unreached: [], sent: [], failed: [], at: AT, ...over })

describe('what a row says', () => {
  it('whom a press would ask, one and many, or that it is nobody', () => {
    expect(previewWords('compact', MANY)).toBe('1 agent · 2 cards')
    expect(previewWords('all', MANY)).toBe('4 agents · 21 cards')
    expect(previewWords('close', NONE)).toBeNull()
    expect([countOf(1, 'card', 'cards'), countOf(0, 'card', 'cards')]).toEqual(['1 card', '0 cards'])
    expect(menuRows(ACTIONS, MANY).map((r) => [r.id, r.name, r.count, r.nothing, r.promptLabel])).toEqual([
      ['compact', 'Combine replies', '1 agent · 2 cards', false, 'View prompt: Combine replies'],
      ['close', 'Close what is over', '3 agents · 12 cards', false, 'View prompt: Close what is over'],
      ['merge', 'Merge one subject', '2 agents · 9 cards', false, 'View prompt: Merge one subject'],
      ['stale', 'Refresh stale cards', '3 agents · 7 cards', false, 'View prompt: Refresh stale cards'],
    ])
  })

  it('nobody to ask: nothing to do, or the cards whose agent is not running', () => {
    const rows = menuRows(ACTIONS, { ...NONE, stale: c(0, 0, 2) })
    expect(rows.map((r) => [r.count, r.nothing])).toEqual([[NOTHING_WORDS, true], [NOTHING_WORDS, true], [NOTHING_WORDS, true], ['2 cards: agent not running', true]])
    expect([nothingAtAll(NONE), nothingAtAll(MANY)]).toEqual([true, false])
  })

  it('Compact switched off: its row says so whatever was counted, in place of its line', () => {
    const [row, ...rest] = menuRows(ACTIONS, MANY, { compactOff: true })
    expect([row!.count, row!.line, row!.nothing]).toEqual(['Compact is off', COMPACT_OFF_LINE, true])
    expect(rest.some((r) => r.nothing)).toBe(false)
  })

  it('a count cut short is not "nothing": it can be pressed, and the confirm says it was not finished', () => {
    const cut = { ...NONE, partial: true, close: c(3, 12) }
    expect(menuRows(ACTIONS, cut).map((r) => [r.count, r.nothing, r.uncounted])).toEqual([[UNCOUNTED_WORDS, false, true], ['3 agents · 12 cards', false, undefined], [UNCOUNTED_WORDS, false, true], [UNCOUNTED_WORDS, false, true]])
    expect(nothingAtAll(cut)).toBe(false)
    expect(uncounted('compact', cut, { compactOff: true })).toBe(false)
    expect(confirmSendWords('merge', cut)).toBe('This sends one message to the agents that keep the cards (how many could not be counted in time). Once sent it cannot be taken back.')
  })

  it('"Run all four…" and the merges', () => {
    expect(runAllWords(4)).toBe('Run all four…')
    expect([mergesRowWords(null), mergesRowWords([]), mergesRowWords([1, 2])]).toEqual([null, null, '2 merged'])
    expect([mergesHeadWords(0), mergesHeadWords(1), mergesHeadWords(3)]).toEqual(['Merges', '1 merge', '3 merges'])
  })
})

describe('the confirm', () => {
  it('one message to each agent, about how many, and that nothing takes it back', () => {
    expect(confirmSendWords('all', MANY)).toBe('This sends one message to about 4 agents, on 21 cards. Once sent it cannot be taken back.')
    expect(confirmSendWords('compact', MANY)).toBe('This sends one message to about 1 agent, on 2 cards. Once sent it cannot be taken back.')
    // Asked by a press of the last hour: not "nothing to do".
    expect(menuRows(ACTIONS, { ...MANY, close: { ...c(0, 0), asked: 3 } }).find((r) => r.id === 'close')).toMatchObject({ count: 'Asked within the hour', nothing: true })
    expect(confirmRows(ACTIONS, { ...MANY, close: c(0, 0) }, { compactOff: true }).map((r) => r.words)).toEqual(['Compact is off', NOTHING_WORDS, '2 agents · 9 cards', '3 agents · 7 cards'])
  })

  it('names who it goes to and whose cards it leaves out, the rest counted', () => {
    const who = { agents: [{ title: 'Garden lead', cards: 2 }, { title: ' ', cards: 1 }], more: 3, unreached: [{ title: 'Pond', cards: 1, why: 'no_session' as const }, { title: 'Shed', cards: 4, why: 'stopped' as const }], moreUnreached: 1 }
    expect(askToWords(who)).toBe('Goes to: Garden lead (2 cards), an untitled task (1 card), and 3 more.')
    expect(notAskedWords(who)).toBe('Not asked: Pond (no session), Shed (session stopped), and 1 more.')
    expect([askToWords(undefined), notAskedWords({ agents: [], unreached: [] })]).toEqual([null, null])
  })
})

describe('what a press did', () => {
  it('whom it asked and about how many cards, never what became of them', () => {
    const said = askSaid(sent({ agents: 2, cards: 3, sent: [asked('Pond', 1), asked('Shed', 2)] }))
    expect(said.words).toBe('Asked 2 agents about 3 cards')
    expect(said.details[0]).toBe('Asked: Pond (1 card), Shed (2 cards)')
    expect(JSON.stringify(said)).not.toMatch(/\b(closed|merged|combined \d)/i)
  })

  it('names at most a few tasks and counts the rest', () => {
    const many = Array.from({ length: NAMES_SHOWN + 2 }, (_, i) => ({ task: `t${i}`, title: `Plot ${i}`, cards: 1, why: 'stopped' as const }))
    expect(askSaid(sent({ unreached: many })).details).toEqual([`Could not reach: ${Array.from({ length: NAMES_SHOWN }, (_, i) => `Plot ${i} (session stopped)`).join(', ')}, and 2 more`, UNREACHED_NOTE])
  })

  it('a press sent before is said as not sent again; cards another press asked are said as left out, with whose', () => {
    expect(askSaid(sent({ already: true, sent: [asked('Pond')] })).words).toBe('Already asked 1 agent: not sent again')
    const other = askSaid(sent({ already: true, askedBefore: 3, askedBy: [{ node: 'n', title: 'Garden lead', cards: 3 }] }))
    expect(other).toEqual({ words: ASKED_BEFORE_WORDS, details: ['3 cards left out: asked within the hour by Garden lead'] })
  })

  it('a delivery not confirmed is said as that, never as sent', () => {
    const said = askSaid(sent({ already: true, unsure: [asked('Pond')] }))
    expect(said.words).toBe('Asked 1 agent, delivery not confirmed: not sent again')
    expect(said.details).toEqual(['Asked, delivery not confirmed: Pond'])
  })

  it('nobody asked, not delivered, and Compact off are each their own words', () => {
    expect(askSaid(sent()).words).toBe('Nobody was asked')
    const failed = sent({ failed: [{ task: 't', title: 'Pond', error: 'x' }] })
    expect(askSaid(failed).words).toBe('The message was not delivered')
    expect(notDeliveredWords(failed)).toBe('Not delivered to: Pond')
    expect(notDeliveredWords(sent())).toBeNull()
    expect(askSaid({ off: 'threads_compact' })).toEqual({ words: 'Nobody was asked: Compact is off', details: [COMPACT_OFF_LINE] })
  })
})

describe('the prompt\'s words', () => {
  it('whose it is, and why an emptied field cannot be saved', () => {
    expect(promptOwnerWords({ overridden: false }, () => '')).toBe('This is Walnut’s default.')
    expect(promptOwnerWords({ overridden: true, at: AT }, () => 'Monday')).toBe('This is your own version, saved Monday.')
    expect(promptOwnerWords({ overridden: true }, () => '')).toBe('This is your own version.')
    expect(emptyPromptWords(true)).toBe('Empty: use Reset to default.')
  })
})

describe('one press, from the key to its result', () => {
  const START: RunEvent = { type: 'start', run: 'organize-1', ask: 'all', name: 'Run all four' }
  const walk = (events: RunEvent[], from: OrganizeRun | null = null) => events.reduce(reduceRun, from)
  const done = (result: OrganizeResult, run = 'organize-1'): RunEvent => ({ type: 'done', run, result })
  const OK = sent({ agents: 1, cards: 2, sent: [asked('Pond')] })

  it('asking, then what it did, with a check mark only when nobody was left out', () => {
    const on = walk([START])!
    expect([runBusy(on), runSaid(on)]).toEqual([true, { words: 'Asking the agents', note: 'Run all four', details: [] }])
    const ok = walk([START, done(OK)])!
    expect([ok.phase, runSaid(ok).words, runSaid(ok).note, runSaid(ok).whole, canRetry(ok)]).toEqual(['done', 'Asked 1 agent about 2 cards', 'Run all four', true, false])
    const some = walk([START, done(sent({ sent: [asked('Pond')], failed: [{ task: 't', title: 'Shed', error: 'x' }] }))])!
    expect([runSaid(some).whole, canRetry(some)]).toEqual([undefined, true])
  })

  it('while one is on its way no second starts, it cannot be closed, and an answer of another press changes nothing', () => {
    const on = walk([START])!
    expect(reduceRun(on, { ...START, run: 'organize-2' } as RunEvent)).toBe(on)
    expect(reduceRun(on, { type: 'close' })).toBe(on)
    expect(reduceRun(on, done(OK, 'organize-0'))).toBe(on)
    expect(reduceRun(on, { type: 'failed', run: 'organize-0', why: 'x' })).toBe(on)
  })

  it('a failure keeps the id for its Retry; a new press takes its place; a result that went whole has no Retry', () => {
    const failed = walk([START, { type: 'failed', run: 'organize-1', why: 'No answer.' }])!
    expect([failed.phase, failed.why, runSaid(failed).words]).toEqual(['failed', 'No answer.', 'The message did not go'])
    const again = reduceRun(failed, { type: 'retry' })!
    expect([again.phase, again.run, again.why]).toEqual(['running', 'organize-1', undefined])
    expect(reduceRun(failed, { ...START, run: 'organize-2' } as RunEvent)).toMatchObject({ run: 'organize-2', phase: 'running' })
    const ok = walk([START, done(OK)])!
    expect(reduceRun(ok, { type: 'retry' })).toBe(ok)
    expect(reduceRun(ok, { type: 'close' })).toBeNull()
  })

  it('the merges open under a result, or alone', () => {
    const alone = walk([{ type: 'merges' }])!
    expect([alone.merges, runSaid(alone)]).toEqual([true, { words: 'Merges', note: '', details: [] }])
    expect(walk([START, done(OK), { type: 'merges' }])).toMatchObject({ merges: true, run: 'organize-1', phase: 'done' })
  })
})
