/**
 * A Request is one matter: his follow-ups, remarks and next questions are in the one going on, and a card line speaks of a Request
 * only for another matter or an older one (request-place.ts). Before it each new message was titled, and a card
 * held one Request for each. The whole turn's end is run (reply-card.ts applyReplyCards) on made-up garden talks.
 */
import fsp from 'node:fs/promises'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-request-one-matter'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { cardReadNow } from '../../../src/core/org/card-read-now.js'
import { holdCards } from '../../../src/core/org/reply-card-held.js'
import { applyReplyCards, resetHeldCards } from '../../../src/core/org/reply-card.js'
import { askHeldDecisions } from '../../../src/core/org/reply-held-decision.js'
import { drawnRequests } from '../../../src/core/org/request-groups.js'
import { requestNote } from '../../../src/core/org/request-place.js'
import { setRequestResponse } from '../../../src/core/org/request-response-switch.js'
import { titleOpened } from '../../../src/core/org/request-words-write.js'
import { followsOn } from '../../../src/core/org/thread-follows-joined.js'
import { postTitled } from '../../../src/core/org/thread-posts-titled.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import * as store from '../../../src/core/org/threads-store.js'
import { readTurnBlocks } from '../../../src/lib/card-turn-blocks.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

type Reply = { id?: string; n?: number; kind: string; text: string; noAnswer?: true; asks?: string; told?: true }
type Kept = OrgThread & { messages: Array<{ id: string; req?: number; asks?: string; sameAs?: string; replies?: Reply[] }> }
let n = 0, node = '', writer = '', id = '', clock = 0, lastEnd = ''
const START = Date.now() - 5 * 3600_000, START_AT = new Date(START).toISOString()
const tick = (): string => new Date(START + ++clock * 60_000).toISOString()

async function switches(on: boolean): Promise<void> {
  await updateConfig({ experimental: on ? LIVE_THREADS_FLAGS : {} } as never)
  setRequestResponse(on)
}
beforeEach(async () => {
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(WALNUT_HOME, { recursive: true })
  _resetThreadsBackendForTesting(true); _forgetNumberMarks(); resetHeldCards()
  await switches(true)
  node = writer = `writer-${++n}`; id = ''; clock = 0; lastEnd = tick()
})
afterAll(async () => {
  await switches(false); _resetThreadsBackendForTesting(undefined); closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

const kept = async (): Promise<Kept> => (await store.readThreads(node)).threads.find((t) => t.id === id)! as Kept
/** He writes on the card. */
async function he(text: string): Promise<string> {
  const m = await store.fileThreadMessage(node, { text, via: 'chat', at: tick(), ...(id ? { threadId: id } : {}) } as never)
  id ||= m.thread.id
  return m.message.id
}
/** The agent's turn ends with these blocks; `lines` are [words, attributes]. Answers what it is told. */
async function turn(...lines: Array<[string, string]>): Promise<string[]> {
  const reply = lines.map(([words, attrs]) => `<walnut-card open="${id}"/>\n${words}\n<walnut-card thread="${id}" ${attrs} latest="Pond: looked at"/>`).join('\n\n'), endedAt = tick()
  const res = await applyReplyCards({ task: { id: writer, title: 'Pond', threads_on: true } as never, sessionId: `sid-${n}`, reply, replies: [reply], endedAt, turn: { after: lastEnd, upTo: endedAt } as never })
  lastEnd = endedAt
  return [...res.refused, ...res.notes].map((r) => (r as { reason: string }).reason)
}
/** The card's Requests: what each is called, and his messages in it by their place. */
const requests = async (): Promise<Array<[string | undefined, number[]]>> => {
  const t = await kept(), at = new Map(t.messages.map((m, i) => [m.id, i + 1]))
  return drawnRequests(t as never).map((r) => [r.title, r.ids.flatMap((x) => (at.has(x) ? [at.get(x)!] : []))])
}
const waits = async (): Promise<number[]> => { const t = await kept(), open = status5Of(t as never, Date.now()).unanswered ?? []; return t.messages.flatMap((m, i) => (open.includes(m.id) ? [i + 1] : [])) }
const status = async () => status5Of(await kept() as never, Date.now()).thread
const NEW = (title: string) => `request="new" title="${title}" about="Why it is wanted"`

describe('his message', () => {
  it('is in the Request going on when the line says nothing of one', async () => {
    await he('Put up the net.'); await turn(['The net is in the shed.', `state="done" ${NEW('Put up the pond net')}`])
    for (const [ask, answer] of [['The black one.', 'It is the black one.'], ['How long does it take?', 'Two hours.'], ['Do you need pegs?', 'Eight more.']]) { await he(ask); await turn([answer, 'state="done"']) }
    expect(await requests()).toEqual([['Put up the pond net', [1, 2, 3, 4]]])
    expect(await waits()).toEqual([])
  })

  it('opens another with request="new", and the next one goes on there; request="#n" is an answer to that older message and moves none of his', async () => {
    await he('Why does the pump stop?'); await turn(['The timer.', `state="done" ${NEW('Find why the pump stops')}`])
    await he('And the heron?'); await turn(['A net helps.', `state="done" ${NEW('Keep the heron out')}`])
    await he('Is a net loud?'); await turn(['No.', 'state="done"'])
    const first = (await kept()).messages[0].req
    await turn(['A new timer came.', `state="done" request="#${first}"`])
    expect((await kept()).messages[0].replies!.map((r) => r.text)).toEqual(['The timer.', 'A new timer came.'])
    expect(await requests()).toEqual([['Find why the pump stops', [1]], ['Keep the heron out', [2, 3]]])
  })

  it('keeps the Request where its title grows', async () => {
    await he('A net for the big pond.'); await turn(['Found one.', `state="done" ${NEW('Find a net for the big pond')}`])
    const no = (await kept()).messages[0].req
    await he('And the small pond.'); await turn(['One net covers both.', `state="done" request="#${no}" title="Find a net for both ponds" about="Two ponds"`])
    // The words answer the one the line names; a line that names both answers both.
    expect([await requests(), await waits()]).toEqual([[['Find a net for both ponds', [1, 2]]], [2]])
  })

  it('waits for its own answer, also when it came after one in the same Request, and wip leaves the card at work', async () => {
    await he('A net for the pond.'); await turn(['Found one.', `state="done" ${NEW('Find a net')}`])
    await he('Does it hold snow?')
    expect(await waits()).toEqual([2])
    await turn(['It is six metres long; the maker answers on the snow later.', 'state="wip"'])
    expect(await status()).not.toBe('done')
    await he('Order it.')
    expect(await waits()).toContain(3)
  })

  it('with several sent at once, all are in the one Request, new or going on', async () => {
    await he('A net.'); await he('A black one.'); await turn(['Found one.', `state="done" ${NEW('Find a black net')}`])
    await he('How big?'); await he('In metres.'); await turn(['Eight by six.', 'state="done"'])
    expect(await requests()).toEqual([['Find a black net', [1, 2, 3, 4]]])
  })

  it('that asks two things goes with the line that opens a Request, and the other line answers in the older one', async () => {
    await he('A net.'); await turn(['Found one.', `state="done" ${NEW('Find a net')}`])
    const no = (await kept()).messages[0].req
    await he('Order it. And why do the lilies lean?')
    expect(await turn(['It is ordered.', `state="done" request="#${no}"`], ['They want more sun.', `state="done" ${NEW('Find why the lilies lean')}`])).toEqual([])
    expect(await requests()).toEqual([['Find a net', [1]], ['Find why the lilies lean', [2]]])
    expect((await kept()).messages.map((m) => (m.replies ?? []).map((r) => r.text))).toEqual([['Found one.', 'It is ordered.'], ['They want more sun.']])
  })

  it('two blocks, one plain and one with request="#n", are two answers, each in its Request, in either order', async () => {
    for (const older of [0, 1]) {
      id = ''
      await he('Why does the pump stop?'); await turn(['Looking at the timer.', `state="wip" ${NEW('Find why the pump stops')}`])
      await he('And the heron?'); await turn(['A net helps.', `state="done" ${NEW('Keep the heron out')}`])
      const no = (await kept()).messages[0].req, lines: Array<[string, string]> = [['The net is ordered.', 'state="done"'], ['The timer was set wrong.', `state="done" request="#${no}"`]]
      expect(await turn(...(older ? lines.reverse() : lines))).toEqual([])
      const t = await kept(), said = (words: string) => t.messages.flatMap((m, i) => (m.replies ?? []).some((r) => r.text === words) ? [i + 1] : [])
      expect([said('The timer was set wrong.'), said('The net is ordered.')], `older ${older}`).toEqual([[1], [2]])
    }
  })

  /** The words of each of his messages' answers, by his message's place; those that only tell how the work goes are none. */
  const said = async () => (await kept()).messages.map((m) => (m.replies ?? []).filter((r) => !r.told).map((r) => r.text))
  /** The pump, answered; the heron, answered and going on; then a follow-up on the heron. */
  const twoGoing = async (): Promise<string[]> => {
    await he('Why does the pump stop?'); await turn(['The timer.', `state="done" ${NEW('Find why the pump stops')}`])
    await he('And the heron?'); await turn(['A net helps.', `state="done" ${NEW('Keep the heron out')}`])
    await he('Does the net hold snow?')
    return (await kept()).messages.map((m) => m.id)
  }

  it('back on an older matter joins it by request="#n" where no other line takes it, and waits there until words name it', async () => {
    for (const [title, name] of [['', 'number'], ['', 'id'], [' title="Keep the pump going at night" about="It stops"', 'number']]) {
      id = ''
      await he('Why does the pump stop?'); await turn(['The timer.', `state="done" ${NEW('Find why the pump stops')}`])
      await he('And the heron?'); await turn(['A net helps.', `state="done" ${NEW('Keep the heron out')}`])
      await he('Did the pump run last night?')
      const pump = (await kept()).messages[0]
      expect(await turn(['Yes, all night.', `state="done" request="${name === 'id' ? pump.id : `#${pump.req}`}"${title}`])).toEqual([expect.stringContaining('waits for an answer')])
      expect([await requests(), await said(), await waits()], `${name}${title}`).toEqual([[[title ? 'Keep the pump going at night' : 'Find why the pump stops', [1, 3]], ['Keep the heron out', [2]]], [['The timer.', 'Yes, all night.'], ['A net helps.'], []], [3]])
      // What he writes next is in the Request he came back to.
      await he('And the night before?'); await turn(['Yes.', 'state="done"'])
      expect((await requests())[0][1]).toEqual([1, 3, 4])
    }
  })

  it('back on an older matter with a decision to make: it stands under the one named, also where the turn was held before its end', async () => {
    for (const held of [false, true]) {
      id = ''
      await twoGoing(); await turn(['Ten cm of it.', 'state="done"'])
      const no = (await kept()).messages[0].req
      await he('The pump again?')
      const attrs = `state="needs" ask="Which pump?" options="Big; Small" kind="user_own" why="His garden" request="#${no}"`
      if (held) {
        const reply = `<walnut-card open="${id}"/>\nTwo pumps fit.\n<walnut-card thread="${id}" ${attrs} latest="Pond: looked at"/>`, cards = readTurnBlocks([reply], cardReadNow()).reads.flatMap((r) => r.cards)
        holdCards(`sid-${n}`, cards, Date.now())
        await askHeldDecisions({ sid: `sid-${n}`, reply, waits: { taskId: writer, cards, prevEndedAt: lastEnd } as never })
      }
      await turn(['Two pumps fit.', attrs])
      const t = await kept(), asks = t.messages.flatMap((m, i) => (m.replies ?? []).flatMap((r) => (r.kind === 'ask' ? [i + 1] : [])))
      expect([asks, (await requests())[0][1], await waits()], `held ${held}`).toEqual([[1], [1, 4], [4]])
    }
  })

  it('back on an older matter with two sent at once: both join it, and wait', async () => {
    await twoGoing(); await turn(['Ten cm of it.', 'state="done"'])
    const no = (await kept()).messages[0].req
    await he('Did the pump run last night?'); await he('It was so quiet.'); await turn(['Yes, all night.', `state="done" request="#${no}"`])
    expect([(await requests())[0][1], await waits()]).toEqual([[1, 4, 5], [4, 5]])
  })

  it.each(['its id', 'its number'])('that waits is answered by a later line with request= and %s', async (by) => {
    const ids = await twoGoing()
    await turn(['I ask the maker.', 'state="wip" needs="nothing"'])
    expect([await requests(), await waits()]).toEqual([[['Find why the pump stops', [1]], ['Keep the heron out', [2, 3]]], [3]])
    const name = by === 'its id' ? ids[2] : `#${(await kept()).messages[2].req}`
    expect(await turn(['It holds snow, the maker says.', `state="done" request="${name}"`])).toEqual([])
    expect([await said(), await waits()]).toEqual([[['The timer.'], ['A net helps.'], ['It holds snow, the maker says.']], []])
  })

  it('that waits beside a later one in its Request: the line that names one of them answers that one', async () => {
    const ids = await twoGoing()
    await turn(['I ask the maker.', 'state="wip" needs="nothing"'])
    await he('And how long does it last?'); await turn(['I ask that too.', 'state="wip" needs="nothing"'])
    const before = await waits()
    await turn(['It holds snow.', `state="done" request="${ids[2]}"`])
    expect([before, (await said())[2], await waits()]).toEqual([[3, 4], ['It holds snow.'], [4]])
  })

  it('asked beside a late answer to the one before it waits on, and the agent is told', async () => {
    const ids = await twoGoing()
    await turn(['I ask the maker.', 'state="wip" needs="nothing"'])
    await he('And is it black?')
    const told = await turn(['It holds snow, the maker says.', `state="done" request="${ids[2]}"`])
    expect([(await said())[2], (await said())[3], await waits(), (await requests())[1]]).toEqual([['It holds snow, the maker says.'], [], [4], ['Keep the heron out', [2, 3, 4]]])
    expect(told.join('\n')).toContain((await kept()).messages[3].id)
  })

  it.each(['request, by id', 'request, by number', 'continues'])('left open before a new one: each is answered by the line that names it (%s), and the new one also by a plain line', async (by) => {
    const attr = (m: { id: string; req?: number }) => (by === 'continues' ? `continues="#${m.req}"` : `request="${by === 'request, by id' ? m.id : `#${m.req}`}"`)
    for (const [second, open] of [['none', [4]], ['named', []], ['plain', []]] as Array<[string, number[]]>) for (const first of [true, false]) {
      id = ''
      await twoGoing()
      await turn(['I ask the maker.', 'state="wip" needs="nothing"'])
      await he('And is it black?')
      const [, , snow, black] = (await kept()).messages, one: [string, string] = ['It holds snow.', `state="done" ${attr(snow)}`]
      const two: Array<[string, string]> = second === 'none' ? [] : [['It is black.', `state="done" ${second === 'named' ? attr(black) : ''}`]]
      await turn(...(first ? [one, ...two] : [...two, one]))
      expect([(await said()).slice(2), await waits(), (await requests())[1]], `${second} ${first}`).toEqual([[['It holds snow.'], two.map(([words]) => words)], open, ['Keep the heron out', [2, 3, 4]]])
    }
  })

  it.each(['request', 'continues'])('named by a line beside one for an older Request (%s): two answers, each once', async (by) => {
    for (const first of [true, false]) {
      id = ''
      await twoGoing()
      const [pump, , snow] = (await kept()).messages
      const its: [string, string] = ['It holds snow.', `state="done" ${by}="#${snow.req}"`], older: [string, string] = ['A new timer came.', `state="done" request="#${pump.req}"`]
      await turn(...(first ? [its, older] : [older, its]))
      expect([await said(), await waits()], `${first}`).toEqual([[['The timer.', 'A new timer came.'], ['A net helps.'], ['It holds snow.']], []])
    }
  })

  it('goes with the plain line where another line has news for an older Request, and waits on where the plain one only tells', async () => {
    for (const [plain, answers, open] of [[['It holds snow.', 'state="done"'], ['It holds snow.'], []], [['I am looking.', 'state="wip" needs="nothing"'], [], [3]]] as Array<[[string, string], string[], number[]]>) for (const first of [true, false]) {
      id = ''
      await twoGoing()
      const late: [string, string] = ['A new timer came.', `state="done" request="#${(await kept()).messages[0].req}"`]
      await turn(...(first ? [late, plain] : [plain, late]))
      expect([await said(), await waits(), (await requests())[1]], `${plain[0]} ${first}`).toEqual([[['The timer.', 'A new timer came.'], ['A net helps.'], answers], open, ['Keep the heron out', [2, 3]]])
    }
  })

  it('a correction beside words that only tell stays a correction with its own words', async () => {
    await twoGoing()
    await turn(['No: the fuse is old.', `state="done" replaces="#${(await kept()).messages[0].req}"`], ['I am looking.', 'state="wip" needs="nothing"'])
    expect((await said())[0]).toContain('No: the fuse is old.')
    expect(JSON.stringify(await said())).not.toContain('I am looking.')
    expect([(await kept()).messages[0].replies?.find((r) => r.text.startsWith('No:'))?.kind, await waits()]).toEqual(['answer', [3]])
  })

  it('a decision below the line that opens a Request is asked in that Request', async () => {
    await he('Why does the pump stop?'); await turn(['The timer.', `state="done" ${NEW('Find why the pump stops')}`])
    await he('Which net for the pond?')
    await turn(['The black net and the green net both fit.', `state="wip" ${NEW('Pick a net')}`], ['I recommend the black net.', 'state="needs" ask="Which net?" options="The black one; The green one" kind="user_own" why="It is his own pond."'])
    expect(await requests()).toEqual([['Find why the pump stops', [1]], ['Pick a net', [2]]])
    const t = await kept()
    expect(t.messages[0].replies).toHaveLength(1)
    expect(await status()).toBe('decide')
  })

  it('two plain lines on one card, the first with request="new": the title is for what he wrote', async () => {
    await he('Why does the pump stop?'); await turn(['The timer.', `state="done" ${NEW('Find why the pump stops')}`])
    await he('And the heron?'); await turn(['A net helps.', `state="done" ${NEW('Keep the heron out')}`], ['It is in the shed.', 'state="done"'])
    expect([await requests(), await waits()]).toEqual([[['Find why the pump stops', [1]], ['Keep the heron out', [2]]], []])
  })

  it('leaves an older message with no title where it was', async () => {
    await he('Hello there.'); await turn(['Hello.', 'state="done"'])
    await he('A net.'); await turn(['Found one.', `state="done" ${NEW('Find a net')}`])
    await he('How big?'); await turn(['Eight by six.', 'state="done"'])
    const t = await kept()
    expect(t.messages[0].sameAs).toBeUndefined()
    expect((await requests()).find((r) => r[0])).toEqual(['Find a net', [2, 3]])
  })

  it('is taken out of a Request the agent put it in by request="new" said later', async () => {
    await he('A net.'); await turn(['Found one.', `state="done" ${NEW('Find a net')}`])
    await he('The gate squeaks.'); await turn(['Oil helps.', 'state="done"'])
    lastEnd = new Date(Date.parse((await kept()).messages[1].at) - 1000).toISOString()
    await turn(['It is oiled.', `state="done" ${NEW('Stop the gate from squeaking')}`])
    expect(await requests()).toEqual([['Find a net', [1]], ['Stop the gate from squeaking', [2]]])
  })
})

describe('words of the agent\'s with no message of his in the turn', () => {
  it('open no Request with request="new", and his last one keeps its title', async () => {
    await he('A net.'); await turn(['Found one.', `state="done" ${NEW('Find a net')}`])
    expect((await turn(['The liner has a crack.', `state="done" ${NEW('Repair the crack in the liner')}`])).join()).toContain('he wrote nothing there in this turn')
    expect(await requests()).toEqual([['Find a net', [1]]])
  })

  it('go under the older Request they name', async () => {
    await he('Why is the water green?'); await turn(['A test is sent.', `state="wip" ${NEW('Find why the water is green')}`])
    await he('And cut the willow.'); await turn(['Two were asked.', `state="wip" ${NEW('Have the willow cut')}`])
    await turn(['Too much phosphate.', `state="done" request="#${(await kept()).messages[0].req}"`])
    expect((await kept()).messages.map((m) => (m.replies ?? []).at(-1)?.text)).toEqual(['Too much phosphate.', 'Two were asked.'])
    expect((await requests()).map((r) => r[1])).toEqual([[1], [2]])
  })
})

describe('a line of another task than the one that holds the card', () => {
  it('goes under the older message it names, and leaves his messages where they are', async () => {
    await he('Why does the pump stop?'); await turn(['The timer.', `state="done" ${NEW('Find why the pump stops')}`])
    await he('And the heron?'); await turn(['A net helps.', `state="done" ${NEW('Keep the heron out')}`])
    const no = (await kept()).messages[0].req
    await he('Is a net loud?')
    writer = `helper-${n}`
    await turn(['The timer is replaced.', `state="wip" request="#${no}"`])
    const t = await kept()
    expect(t.messages[0].replies?.map((r) => r.text)).toEqual(['The timer.', 'The timer is replaced.'])
    expect([t.messages[2].asks, t.messages[2].sameAs, await waits()]).toEqual([undefined, undefined, [3]])
  })
})

describe('the first post', () => {
  it('takes a title of its own, and what he writes with no other Request there is in it', async () => {
    const t = await store.openNodeThread(node, { title: 'Pond', text: 'The liner has a crack.', from: 'node', state: 'answered', request: { title: 'Repair the crack', about: 'Water is lost' } } as never, `task:${node}`)
    id = t.id
    expect(await requests()).toEqual([['Repair the crack', []]])
    await he('How wide is it?'); await turn(['Four metres.', 'state="done"'])
    expect(await requests()).toEqual([['Repair the crack', [1]]])
    await turn(['It is repaired.', `state="done" request="#${(await kept()).opener!.req}" title="Repair the liner"`])
    expect((await requests())[0][0]).toBe('Repair the liner')
  })
})

it('a thread opened for his chat gives its title to the messages it took', async () => {
  await he('The shed door does not close.'); await he('Since the rain.')
  await titleOpened(node, id, { title: 'Make the shed door close', about: 'It has not closed since the rain' })
  expect(await requests()).toEqual([['Make the shed door close', [1, 2]]])
})

it('the note names the Request going on and at most five others, the newest first', async () => {
  for (let i = 1; i <= 8; i++) { await he(`Matter ${i}.`); await turn([`Matter ${i} is over.`, `state="done" ${NEW(`Matter ${i}`)}`]) }
  const last = await he('One more word.'), t = await kept(), note = requestNote(t, t.messages.find((m) => m.id === last) as never)
  expect(note.now?.title).toBe('Matter 8')
  expect([note.others.map((r) => r.title), note.more]).toEqual([['Matter 7', 'Matter 6', 'Matter 5', 'Matter 4', 'Matter 3'], 2])
})

describe('the steps for older cards', () => {
  const read = (k: unknown) => k as OrgThread
  it('posts_titled gives a first post its title and changes nothing else; one with a title keeps it', () => {
    const kept = { id: 'th-1', title: 'Pond', opener: { id: 'rp-1', text: 'The liner has a crack.', at: START_AT }, messages: [] }
    const made = postTitled(kept, [{ title: 'Repair the liner', about: 'Water is lost' }])
    expect([made.done, made.made]).toEqual([1, { ...kept, opener: { ...kept.opener, asks: 'Repair the liner', asksAbout: 'Water is lost' } }])
    expect(postTitled(made.made, [{ title: 'Another' }])).toMatchObject({ done: 0, refused: [{ why: 'has_title' }] })
    expect(postTitled({ id: 'th-2', messages: [] }, [{ title: 'Another' }]).refused).toEqual([{ why: 'no_first_post' }])
  })

  it('follows_joined counts what is left with every link one Request, and leaves apart what would end a question that waits', async () => {
    await he('A net.'); await turn(['Found one.', `state="done" ${NEW('Find a net')}`])
    await he('How big?'); await turn(['Eight by six.', `state="done" ${NEW('Size of the net')}`])
    await he('How wide is it?'); await turn(['Four metres.', `state="done" ${NEW('Width of the net')}`])
    const t = await kept(), [a, b, c] = t.messages.map((m) => m.id)
    const old = { ...t, messages: t.messages.map((m) => (m.id === b ? { ...m, followsTo: a } : m.id === c ? { ...m, followsTo: b } : m)) }
    expect(followsOn(old as never, read as never, Date.now())).toEqual({ requests: 3, left: 1, pairs: [{ keep: a, join: b }, { keep: b, join: c }], would_end: [], refused: [] })
  })
})
