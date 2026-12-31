/**
 * A decision he answers while the turn that asked it still runs, and what that turn says after it (src/core/org/answered-in-turn.ts;
 * the words that stay once: turn-words-once-guard.test.ts). 2026-12-27, the review of that rule, each on files and in the database:
 *   - plain closing words with no card line are the reply to what he wrote on the card, as they are on any other turn;
 *   - the explanation said again word for word on a later line is no second message;
 *   - another question the turn asks on that card has the words written for it, never the explanation of the one he answered.
 * Invented garden data.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-answered-in-turn'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import type { Task } from '../../../src/core/types.js'
import { readCardTags } from '../../../src/lib/card-tag.js'
import { setAnswerBeforeAsk } from '../../../src/core/org/answer-before-ask-switch.js'
import { cardReadNow } from '../../../src/core/org/card-read-now.js'
import { applyReplyCards } from '../../../src/core/org/reply-card.js'
import { needsKey, needsPatch } from '../../../src/core/org/reply-card-decision.js'
import { clearHeld, holdCards, noteAskedEarly } from '../../../src/core/org/reply-card-held.js'
import { requestsOf } from '../../../src/core/org/thread-requests.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { fileThreadMessage, patchThread, readThreads } from '../../../src/core/org/threads-store.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'

const QUESTION = 'When should the leeks be sown?', WHY = 'Sow the leeks after the last frost, about two weeks in. Once you pick the bed, I sow them there.'
const MORE = 'The soil is still cold today.', PLAIN = 'Good, the open bed it is, I sow them on Monday.'
const ASK = 'Open bed or cold frame for the leeks?', NEXT = 'Who waters the leeks in the holidays?', NEXT_WHY = 'They need water twice a week. Once you pick, I write to them.'
const needs = (id: string, ask = ASK, options = 'Cold frame (recommended); Open bed') => `<walnut-card thread="${id}" state="needs" ask="${ask}" options="${options}" user_kind="user_own" user_kind_why="He picks it himself"/>`
const other = (id: string) => needs(id, NEXT, 'The neighbour (recommended); A timer')
const line = (id: string, state: string) => `<walnut-card thread="${id}" state="${state}" latest="The bed is set"/>`

describe.each([['files', false], ['the database', true]] as const)('on %s', (_name, onDb) => {
  let n = 0
  const flags = async (more: Record<string, boolean> = {}) => { await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS, threads_answer_before_ask: true, ...more } } as never); await refreshPromptInputs(); setAnswerBeforeAsk(true) }
  beforeEach(async () => {
    closeThreadsDb(); _resetThreadsBackendForTesting(onDb)
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(WALNUT_HOME, { recursive: true })
    await flags()
  })
  afterEach(async () => { clearHeld(); setAnswerBeforeAsk(false); closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

  /** He asks; the reply asks him a decision, stored while the turn goes on; he answers it (`his`), the turn reads that or not, says `after`, and ends. */
  async function turn(his: string | undefined, after: (id: string) => string[], read = true) {
    const node = `leeks-${n += 1}`, sid = `sid-${node}`, now = Date.now(), at = (ms: number) => new Date(now + ms).toISOString()
    const id = (await fileThreadMessage(node, { text: QUESTION, via: 'chat', at: at(-300_000) } as never)).thread.id
    const first = `${WHY}\n${needs(id)}`, c = readCardTags(first, cardReadNow(true)).cards[0]!
    holdCards(sid, []); noteAskedEarly(sid, id, needsKey(c), at(0))
    await patchThread(node, id, needsPatch((await readThreads(node)).threads.find((t) => t.id === id)!, c), `task:${node}`, { sid })
    const asked = Date.now()
    if (his) await fileThreadMessage(node, { text: his, via: 'follow-up', at: new Date(asked + 20).toISOString(), threadId: id, by: 'human' } as never)
    const replies = [first, ...after(id)], reply = replies.at(-1)!, endedAt = new Date(asked + (read ? 40 : 10)).toISOString()
    const task = { id: node, title: 'Kitchen garden', status: 'todo', phase: 'IN_PROGRESS', threads_on: true } as unknown as Task
    const out = await applyReplyCards({ task, sessionId: sid, reply, replies, endedAt, prevEndedAt: at(-360_000), turn: { after: at(-1_800_000), upTo: endedAt } })
    const file = await readThreads(node), t = file.threads.find((x) => x.id === id)!, all = file.threads.flatMap((x) => requestsOf(x).flatMap((r) => r.replies))
    return { t, all, out, said: all.map((r) => [r.kind, r.text, r.acted?.how ?? 'waits']), under: (text: string) => t.messages.find((m) => m.text === text)?.answer?.text }
  }

  // A pick is owed no reply (thread-answer-earlier.ts asksOwnAnswer), on any turn.
  it('he answers in his own words and the turn says its answer under <walnut-answer> with no card line: it is the reply to what he wrote', async () => {
    // With this one on, what he writes to a decision on its card is owed no reply either (threads-model.ts `chose`).
    await flags({ threads_choice_reads_box: false })
    const his = 'Neither, use the raised bed', { all, said, under } = await turn(his, () => [`<walnut-answer>\n${PLAIN}`])
    expect(under(his), JSON.stringify(said)).toBe(PLAIN)
    expect(all.filter((r) => r.text.includes(WHY)).map((r) => [r.kind, r.text, r.acted?.how])).toEqual([['ask', WHY, 'reply']])
    expect(under(QUESTION)).toBe(WHY)
  })

  it('plain words with no card line and no such mark are the chat\'s: his message waits, and the check at the turn\'s end asks for its line', async () => {
    await flags({ threads_choice_reads_box: false })
    const his = 'Neither, use the raised bed', { said, under } = await turn(his, () => [PLAIN])
    expect(under(his), JSON.stringify(said)).toBeUndefined()
  })

  it('he answers after the turn ended its words: plain words the turn wrote without reading him are no reply to him', async () => {
    await flags({ threads_choice_reads_box: false })
    const { said, under } = await turn('Neither, use the raised bed', () => [`<walnut-answer>\n${PLAIN}`], false)
    expect(under('Neither, use the raised bed'), JSON.stringify(said)).toBeUndefined()
  })

  const AGAIN: Record<string, (id: string) => string[]> = {
    'an update line': (id) => [`${WHY}\n\n${line(id, 'update')}`],
    'an answered line': (id) => [`${WHY}\n\n${line(id, 'answered')}`],
    'a working line': (id) => [`${WHY}\n\n${line(id, 'working')}`],
    'an update line, more words after it': (id) => [`${WHY}\n\n${line(id, 'update')}`, `${MORE}\n\n${line(id, 'update')}`],
  }
  it.each(Object.keys(AGAIN).flatMap((how) => [['Open bed', true], ['Open bed', false], ['Neither, use the raised bed', true]].map(([his, read]) => [how, his, read] as [string, string, boolean])))('the turn says the explanation again word for word on %s, he wrote "%s" (read: %s): it is there once, with his answer', async (how, his, read) => {
    const { t, all, said, under, out } = await turn(his, AGAIN[how]!, read)
    expect(all.filter((r) => r.text.includes(WHY)).map((r) => [r.kind, r.text, r.acted?.how]), JSON.stringify(said)).toEqual([['ask', WHY, his === 'Open bed' ? 'choice' : 'reply']])
    expect(all.filter((r) => r.text.includes(MORE)).map((r) => r.text)).toEqual(how.includes('more') ? [MORE] : [])
    expect(under(QUESTION)).toBe(how.includes('more') ? MORE : WHY)
    // Written before it read him, the line says nothing of where the card stands now.
    if (read) expect([t.latest, out.refused], 'the line still says where the card stands').toEqual(['The bed is set', []])
    expect(t.state).not.toBe('needs')
  })

  it.each(['update', 'working'])('the turn says the explanation again on a line that says %s while he has not answered: it is there once', async (state) => {
    const { t, all, said } = await turn(undefined, (id) => [`${WHY}\n\n${line(id, state)}`])
    expect(all.filter((r) => r.text.includes(WHY)).map((r) => [r.kind, r.text]), JSON.stringify(said)).toEqual([['ask', WHY]])
    expect([t.state, t.ask]).toEqual(['needs', ASK])
  })

  const OTHER: Record<string, [(id: string) => string[], string]> = {
    'with words of its own': [(id) => [`${NEXT_WHY}\n${other(id)}`], NEXT_WHY],
    'with words on a line before it': [(id) => [`${NEXT_WHY}\n\n${line(id, 'update')}`, other(id)], NEXT_WHY],
  }
  it.each(Object.keys(OTHER).flatMap((how) => ['Open bed', 'Neither, use the raised bed'].map((his) => [how, his] as const)))('the turn read his answer and asks another question on that card %s (he wrote "%s"): the first explanation stays with the first', async (how, his) => {
    const [after, words] = OTHER[how]!, { t, said, out } = await turn(his, after)
    expect(said.filter(([kind]) => kind === 'ask'), JSON.stringify([said, out.refused])).toEqual([['ask', WHY, his === 'Open bed' ? 'choice' : 'reply'], ['ask', words, 'waits']])
    expect([t.state, t.ask, t.reply]).toEqual(['needs', NEXT, words])
    expect(said.filter(([, text]) => text.includes(WHY))).toHaveLength(1)
  })

  it('the turn read his answer and asks another question with no words at all: the first explanation never stands under it', async () => {
    const { t, said, out } = await turn('Open bed', (id) => [other(id)])
    expect(said.filter(([, text]) => text.includes(WHY)), JSON.stringify([said, out.refused, t.state, t.ask, t.reply])).toEqual([['ask', WHY, 'choice']])
    expect([said.at(-1), t.state, t.ask, out.refused], 'it is asked all the same, and waits').toEqual([['ask', NEXT, 'waits'], 'needs', NEXT, []])
  })
})
