/**
 * His messages in no Request get one by the agent's own word: thread_update `request` with `messages` (request-call.ts), and the note on
 * his next message names them once (request-loose.ts). A card with a title over a few of its messages showed the rest in boxes that said
 * only "Message". Made-up garden talks; the whole turn's end is run where a turn places something.
 */
import fsp from 'node:fs/promises'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-request-messages-placed'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { applyReplyCards, resetHeldCards } from '../../../src/core/org/reply-card.js'
import { writeWithinThread } from '../../../src/core/org/request-apart.js'
import { checkRequestCalls, requestCallOf, requestDone, tryRequestCalls, withRequestCalls, writeRequestCalls } from '../../../src/core/org/request-call.js'
import { drawnRequests } from '../../../src/core/org/request-groups.js'
import { resetLooseTold } from '../../../src/core/org/request-loose.js'
import { setRequestResponse } from '../../../src/core/org/request-response-switch.js'
import { prepareThreadCapture, threadHintText } from '../../../src/core/org/thread-capture.js'
import { chatLeftLine } from '../../../src/core/org/thread-chat-first.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import * as store from '../../../src/core/org/threads-store.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'
import { withoutRequests } from '../../helpers/without-requests.js'

let n = 0, node = '', id = '', clock = 0, lastEnd = ''
const START = Date.now() - 5 * 3600_000
const tick = (): string => new Date(START + ++clock * 60_000).toISOString()

beforeEach(async () => {
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(WALNUT_HOME, { recursive: true })
  _resetThreadsBackendForTesting(true); _forgetNumberMarks(); resetHeldCards(); resetLooseTold()
  await updateConfig({ experimental: LIVE_THREADS_FLAGS } as never); setRequestResponse(true)
  node = `placer-${++n}`; id = ''; clock = 0; lastEnd = tick()
})
afterAll(async () => {
  setRequestResponse(false); _resetThreadsBackendForTesting(undefined); closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

type His = { id: string; req?: number; sameAs?: string }
const kept = async (): Promise<OrgThread & { messages: His[] }> => (await store.readThreads(node)).threads.find((t) => t.id === id)! as never
async function he(text: string): Promise<void> {
  const m = await store.fileThreadMessage(node, { text, via: 'chat', at: tick(), ...(id ? { threadId: id } : {}) } as never)
  id ||= m.thread.id
}
async function turn(words: string, attrs = 'state="done"'): Promise<void> {
  const reply = `<walnut-card open="${id}"/>\n${words}\n<walnut-card thread="${id}" ${attrs} latest="Pond: looked at"/>`, endedAt = tick()
  await applyReplyCards({ task: { id: node, title: 'Pond', threads_on: true } as never, sessionId: `sid-${n}`, reply, replies: [reply], endedAt, turn: { after: lastEnd, upTo: endedAt } as never })
  lastEnd = endedAt
}
/** Each Request by its title, and his messages in it by their place on the card; those in none are under undefined. */
const requests = (t: OrgThread): Array<[string | undefined, number[]]> => {
  const at = new Map(t.messages.map((m, i) => [m.id, i + 1]))
  return drawnRequests(t as never).map((r) => [r.title, r.ids.flatMap((x) => (at.has(x) ? [at.get(x)!] : []))])
}
/** All of the card but where his messages stand and what the Requests are called. */
// What places a message in a Request is left out, the records of the Requests (`reqs`, `in`) too.
const rest = (t: OrgThread) => withoutRequests({ ...t, updatedAt: 0, messages: t.messages.map((m) => ({ ...m, sameAs: 0, asksAgain: 0, apartFrom: 0, asks: 0, asksAbout: 0 })) })
const counts = (t: OrgThread) => { const { thread, unanswered, ...more } = status5Of(t as never, Date.now()); return { thread, unanswered, unread: (more as { unread?: unknown }).unread } }
const no = async (place: number): Promise<string> => `#${(await kept()).messages[place - 1]!.req}`
const place = async (...calls: object[]) => writeRequestCalls(node, id, requestCallOf(calls)!)

/** Four older messages in no Request, each answered, the last one with an answer he has not read. */
async function looseCard(): Promise<void> {
  for (const [ask, answer] of [['Where do the tulips go?', 'By the gate.'], ['How deep?', 'Three times the bulb.'], ['Is the hose mended?', 'It drips still.'], ['Which clamp?', 'The 20 mm one.']]) { await he(ask!); await turn(answer!) }
}

describe('a card with no titled Request', () => {
  it('keeps his message loose, and the note on it asks for a title', async () => {
    await looseCard()
    expect(requests(await kept())).toEqual([[undefined, [1]], [undefined, [2]], [undefined, [3]], [undefined, [4]]])
    const c = await prepareThreadCapture({ task: { id: node, threads_on: true }, message: 'And the fence?', inChat: true, threadId: id, key: `qm-${n}` } as never)
    // The line of a thread with no title of its own asks for both titles at once.
    expect(threadHintText(c!.hint)).toContain('request="new"')
    await store.patchThread(node, id, { title: 'The beds' } as never, `task:${node}` as never)
    const named = await prepareThreadCapture({ task: { id: node, threads_on: true }, message: 'And the gate?', inChat: true, threadId: id, key: `qm-${n}-2` } as never)
    expect(threadHintText(named!.hint)).toContain('No Request there yet: add request="new"')
  })
})

describe('messages placed by a call', () => {
  it('several go in a new Request, others in it later; words, answers, marks, decisions and what waits stay as they were', async () => {
    await looseCard()
    await he('Order the clamp.')
    const was = await kept()
    await place({ title: 'Plant the tulips', about: 'Where and how deep', messages: [await no(1), await no(2)] }, { title: 'Mend the hose', messages: [was.messages[2]!.id, await no(4)] })
    const now = await kept()
    expect(requests(now)).toEqual([['Plant the tulips', [1, 2]], ['Mend the hose', [3, 4]], [undefined, [5]]])
    await place({ in: await no(3), messages: [await no(5)] })
    expect(requests(await kept())).toEqual([['Plant the tulips', [1, 2]], ['Mend the hose', [3, 4, 5]]])
    expect(rest(await kept())).toEqual(rest(was))
    expect(counts(await kept())).toEqual(counts(was))
    expect(counts(was).unanswered).toHaveLength(1)
  })

  it('is counted first with nothing written: loose, Requests, to read and unanswered, before and after', async () => {
    await looseCard(); await he('Order the clamp.')
    const was = await kept(), count = await tryRequestCalls(node, id, requestCallOf([{ title: 'Plant the tulips', messages: [await no(1), await no(2)] }])!)
    expect(await kept()).toEqual(was)
    expect(count.before).toMatchObject({ loose: 5, requests: 0, unanswered: 1 })
    expect(count.after).toEqual({ ...count.before, loose: 3, requests: 1 })
    expect(count.before.to_read).toBeGreaterThan(0)
  })

  it('an earlier message goes in a Request that a later one opened, and the order by time stays', async () => {
    await looseCard()
    await place({ in: await no(4), title: 'Mend the hose', messages: [await no(3)] })
    expect(requests(await kept())).toContainEqual(['Mend the hose', [3, 4]])
  })

  it('of lines sent one after the other, the one named alone opens a Request of its own', async () => {
    await he('Rake the path.'); await he('Buy seed for the lawn.')
    // Two chat messages joined to one card keep a number each; two typed on the card before an answer share one, and are one.
    await store.writeThreadsFor(node, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => ({ ...t, messages: t.messages.map((m, i) => ({ ...m, req: i + 1 })) })) }, out: null }) as never)
    await place({ title: 'Rake the path', messages: [await no(1)] }, { title: 'Buy lawn seed', messages: [await no(2)] })
    expect(requests(await kept())).toEqual([['Rake the path', [1]], ['Buy lawn seed', [2]]])
  })

  it('two lines he sent before anything came back share one number, and both go where it is placed', async () => {
    await he('Where do the tulips go?'); await turn('By the gate.', 'state="done" request="new" title="Plant the tulips" about="Where"')
    await he('The hose drips.'); await he('Which clamp fits it?'); await turn('The 20 mm one.')
    const was = await kept()
    expect(was.messages[1]!.req).toBe(was.messages[2]!.req)
    expect(requests(was)).toEqual([['Plant the tulips', [1, 2, 3]]])
    await place({ title: 'Mend the hose', messages: [await no(2)] })
    expect(requests(await kept())).toEqual([['Plant the tulips', [1]], ['Mend the hose', [2, 3]]])
    expect(rest(await kept())).toEqual(rest(was))
  })

  it('an agent puts back what it placed, a number of two lines by its number, and his take-out frees both lines', async () => {
    await he('Where do the tulips go?'); await turn('By the gate.', 'state="done" request="new" title="Plant the tulips" about="Where"')
    await he('The hose drips.'); await he('Which clamp fits it?'); await turn('The 20 mm one.')
    const was = await kept(), [, a, b] = was.messages
    await place({ title: 'Mend the hose', messages: [await no(2)] })
    expect(requests(await kept())).toEqual([['Plant the tulips', [1]], ['Mend the hose', [2, 3]]])
    // The Request the agent opened is headed by two lines of one number: naming the number names both.
    await place({ in: await no(1), messages: [await no(2)] })
    expect(requests(await kept())).toEqual([['Plant the tulips', [1, 2, 3]]])
    // His take-out frees every line of the number, keeps the title an agent gave them, and "back" joins them again.
    await writeWithinThread(node, id, b!.id, 'apart')
    expect(requests(await kept())).toEqual([['Plant the tulips', [1]], ['Mend the hose', [2, 3]]])
    expect((await kept()).messages.filter((m) => m.sameAs)).toEqual([])
    await expect(place({ in: await no(1), messages: [await no(2)] })).rejects.toThrow(/he put it himself/)
    await writeWithinThread(node, id, a!.id, 'back')
    expect(requests(await kept())).toEqual([['Plant the tulips', [1, 2, 3]]])
    expect(rest(await kept())).toEqual(rest(was))
  })

  it('one Walnut put in the Request going on goes to one of its own, or to another, and back by a call', async () => {
    await he('Where do the tulips go?'); await turn('By the gate.', 'state="done" request="new" title="Plant the tulips" about="Where"')
    await he('Is the hose mended?'); await turn('It drips still.')
    const was = await kept()
    expect(requests(was)).toEqual([['Plant the tulips', [1, 2]]])
    await place({ title: 'Mend the hose', messages: [await no(2)] })
    expect(requests(await kept())).toEqual([['Plant the tulips', [1]], ['Mend the hose', [2]]])
    expect(rest(await kept())).toEqual(rest(was))
    await place({ in: await no(1), messages: [await no(2)] })
    expect(requests(await kept())).toEqual([['Plant the tulips', [1, 2]]])
  })

  it('taken out again by him, one placed is where it was', async () => {
    await looseCard()
    await place({ title: 'Plant the tulips', messages: [await no(1), await no(2)] })
    await writeWithinThread(node, id, (await kept()).messages[1]!.id, 'apart')
    expect(requests(await kept())).toEqual([['Plant the tulips', [1]], [undefined, [2]], [undefined, [3]], [undefined, [4]]])
    await expect(place({ in: await no(1), messages: [await no(2)] })).rejects.toThrow(/he put it himself/)
  })

  it('"back" does nothing where what it was taken out of has since been put under it', async () => {
    await looseCard()
    await place({ title: 'Plant the tulips', messages: [await no(1), await no(2)] })
    const b = (await kept()).messages[1]!.id
    await writeWithinThread(node, id, b, 'apart')
    await place({ in: await no(2), title: 'Mend the hose', messages: [await no(1)] })
    const was = await kept()
    expect(requests(was)).toContainEqual(['Mend the hose', [1, 2]])
    await writeWithinThread(node, id, b, 'back')
    expect(await kept()).toEqual(was)
  })

  it('a call of which nothing can be done writes nothing and says the call that works; of several, what can be is done', async () => {
    await looseCard()
    const was = await kept(), t = was as OrgThread, [a, b] = [await no(1), await no(2)]
    const asked = (...calls: object[]) => () => withRequestCalls(t, requestCallOf(calls)!)
    expect(asked({ in: a, messages: [b] })).toThrow(/in no Request yet/)
    expect(asked({ messages: [a] })).toThrow(/given no title/)
    expect(asked({ title: 'Plant the tulips', messages: ['tulips'] })).toThrow(/messages are numbers of his/)
    expect(asked({ title: 'Plant the tulips', messages: [] })).toThrow(/names 0 messages/)
    expect(asked({ title: 'Plant the tulips', messages: ['#9999'] })).toThrow(/no message of his/)
    await expect(place({ title: 'Plant the tulips', messages: ['#9998'] }, { title: 'Other', messages: ['#9999'] })).rejects.toThrow(/#9998 is no message of his.*#9999 is no message of his/)
    expect(await kept()).toEqual(was)
    const calls = requestCallOf([{ title: 'Plant the tulips', messages: [a, '#9999'] }, { title: 'Other', messages: [a] }])!, done = await checkRequestCalls(node, id, calls)
    expect(requestDone(calls, done)).toEqual([expect.stringMatching(/^#\d+ is in a Request of its own, titled "Plant the tulips"\. Not placed: #9999 is no message of his/), expect.stringMatching(/^Not done: #\d+ is given two places\.$/)])
    await place({ title: 'Plant the tulips', messages: [a, '#9999'] }, { title: 'Other', messages: [a] })
    expect(requests(await kept())[0]).toEqual(['Plant the tulips', [1]])
    expect(requestDone(requestCallOf([{ title: 'Plant the tulips', messages: ['#1', '#2'] }, { in: '#7', messages: ['#3'] }])!)).toEqual(['#1, #2 are in a Request of their own, titled "Plant the tulips".', '#3 is in the Request of #7.'])
  })
})

describe('the note on his next message', () => {
  const note = async (text: string, told = true): Promise<string> => {
    const c = await prepareThreadCapture({ task: { id: node, threads_on: true }, message: text, inChat: true, threadId: id, key: `qm-${n}-${text}` } as never)
    if (told) await c!.commit({ told: true })
    return threadHintText(c!.hint)
  }
  it('names the loose ones once, at most five, with the call that places them, and again when the list is another', async () => {
    await looseCard(); await he('A bench?'); await turn('Oak.'); await he('A lamp?'); await turn('Solar.')
    const first = await note('Any news?')
    expect(first).toContain(`In no Request there: ${await no(1)} "Where do the tulips go?"`)
    expect(first).toContain('and 1 more. Place them: thread_update {"id":')
    expect(first).not.toContain('A lamp?')
    expect(await note('Still there?')).not.toContain('In no Request there')
    await turn('Yes.')
    await place({ title: 'Plant the tulips', messages: [await no(1), await no(2)] })
    const next = await note('Go on.')
    expect(next).toContain('In no Request there')
    expect(next.slice(next.indexOf('In no Request there'))).not.toContain('tulips go?')
  })
  it('says nothing where none is loose, nor of a message the turn has not answered yet', async () => {
    await he('Where do the tulips go?'); await turn('By the gate.', 'state="done" request="new" title="Plant the tulips" about="Where"')
    expect(await note('How deep?')).not.toContain('In no Request there')
    expect(await note('Which colour?')).not.toContain('In no Request there')
  })
})

describe('what a turn\'s end placed by itself', () => {
  const said = [{ req: 12, id: 'tm-12', text: 'Mend the hose', request: { no: 7, title: 'Plant the tulips' } }]
  it('is told with the Request and the calls that put it right, where the turn held more than one message and no line named it', () => {
    expect(chatLeftLine([], new Map([['th-beds', said]]), true)).toBe('- Put on th-beds: #12 "Mend the hose" in Request #7 "Plant the tulips". No line of yours named it. Another matter: thread_update {"id":"th-beds","request":{"title":"...","messages":["#12"]}}, or on another card: thread_split {"id":"th-beds","message":"tm-12","merge_into":"th-..."}.')
    expect(chatLeftLine([], new Map([['th-beds', said]]))).not.toContain('Another matter')
    expect(chatLeftLine([], new Map([['th-beds', said.map((m) => ({ ...m, named: true as const }))]]), true)).not.toContain('Another matter')
  })
})
