/**
 * The Requests a thread is served with (src/core/org/requests-served.ts, experiment threads_request_response): the grouping
 * and the names the web's card draws by, sent to the phone. Made-up garden data.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { requestsField, servedRequests } from '../../../src/core/org/requests-served.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'
import { setRequestResponse } from '../../../src/core/org/request-response-switch.js'
import type { RequestThread } from '../../../src/core/org/thread-requests.js'
import { _resetThreadsDeltaForTesting, deltaAnswer } from '../../../src/web/routes/threads-delta-answer.js'
import { knownAnswerText } from '../../../src/web/routes/threads-known-digest.js'
import { requestHeads } from '../../../web/src/components/org/request-runs'

const at = (n: number): string => `2026-12-20T1${n}:00:00.000Z`
/** One message of his, request #n, with its answer under it. */
const his = (n: number, more: object = {}) => ({
  id: `tm-00000${n}`, at: at(n), text: `his words ${n}`, req: n,
  replies: [{ id: `rp-00000${n}`, at: at(n), text: `Answer ${n}.`, kind: 'answer' }], ...more,
})
const thread = (...messages: object[]): RequestThread => ({ id: 'th-000001', title: 'Beds', state: 'answered', openedAt: at(0), updatedAt: at(9), messages }) as unknown as RequestThread
/** A decision of the agent's, and a card with a first post of its own. */
const ask = { id: 'rp-0000a1', name: 'A1', from: 'ask', at: at(2), filedAt: at(2), text: 'The bed is dry.', kind: 'ask', ask: 'Water it today?', askId: 'ak-1' }
const opened = (post: object, ...messages: object[]) => ({ ...thread(...messages), opener: { id: 'op-1', text: 'I looked at the bed.', at: at(0), from: 'node', by: 'task:a', req: 1, replies: [], ...post } }) as unknown as RequestThread

beforeEach(() => { setRequestResponse(true) })

// Every decision is in a Request, including one an agent raised on a card of its own (2026-12-28).
describe('the first post of a thread', () => {
  const FIRST = { title: 'Beds', first: true }

  it('is a Request called what the card is called, with no message of his there', () => {
    expect(servedRequests(opened({ replies: [ask] }))).toEqual([{ ids: ['opener', 'op-1'], ...FIRST }])
    expect(requestsField(opened({}))).toEqual({ requests: [{ ids: ['opener', 'op-1'], ...FIRST }] })
  })

  it('comes before his, which keep their titles and go on from its number', () => {
    const t = opened({ replies: [ask] }, his(3, { asks: 'The gate' }), his(4, { asks: 'The path' }))
    expect(servedRequests(t).map((r) => [r.ids[0], r.title])).toEqual([['opener', 'Beds'], ['tm-000003', 'The gate'], ['tm-000004', 'The path']])
    expect([...new Set(requestHeads(t as never).values())].map((h) => [h.id, h.n, h.title, h.first])).toEqual([['opener', 1, undefined, true], ['tm-000003', 2, 'The gate', undefined], ['tm-000004', 3, 'The path', undefined]])
  })

  it.each([
    ['in its box', { re: 'opener' }], ['on a reply kept under it', { replyTo: { id: 'rp-0000a1' } }], ['as his answer to a question kept there', { answers: { ask_id: 'ak-1' } }], ['as his thanks there', { reactsTo: { req: 1 }, re: 'opener', req: undefined }],
  ])('holds what he typed %s, until an agent makes a Request of it', (_where, typed) => {
    expect(servedRequests(opened({ replies: [ask] }, his(3, typed)))).toEqual([{ ids: ['opener', 'op-1', 'tm-000003'], ...FIRST }])
    if (!('reactsTo' in typed)) expect(servedRequests(opened({ replies: [ask] }, his(3, { ...typed, asks: 'The hose' }))).map((r) => r.ids)).toEqual([['opener', 'op-1'], ['tm-000003']])
  })

  it('does not hold his words of another matter, which have no title yet', () => {
    const t = opened({ replies: [ask] }, his(3))
    expect(servedRequests(t).map((r) => r.ids)).toEqual([['opener', 'op-1']])
    expect(requestHeads(t as never).get('tm-000003')?.n).toBe(0)
  })

  it('is there where it only says the name of the card too, and none where the thread has none', () => {
    expect(servedRequests(opened({ text: 'Beds' }))).toEqual([{ ids: ['opener', 'op-1'], ...FIRST }])
    expect(requestsField(thread(his(3)))).toEqual({})
  })

  it('stays the same with the question answered and everything read', () => {
    const over = opened({ replies: [{ ...ask, acted: { how: 'choice', at: at(4) } }] }, his(3, { asks: 'The gate' }))
    expect(servedRequests(over)).toEqual(servedRequests(opened({ replies: [ask] }, his(3, { asks: 'The gate' }))))
  })
})

describe('a Request an agent titled with no message of his in it', () => {
  const said = (n: number, more: object = {}) => ({ id: `rp-0000b${n}`, name: `A${n}`, kind: 'update', from: 'summary', text: `Bed ${n} is dug.`, at: at(n), filedAt: at(n), noAnswer: true, ...more })
  const heads = (t: RequestThread) => [...new Set(requestHeads(t as never).values())].map((h) => [h.n, h.title, h.first])

  it('a first post with a title of its own is called that, and no longer what the card is', () => {
    const t = opened({ asks: 'Pick a bed', asksAbout: 'Two are free, by the wall and by the pond', replies: [ask] }, his(3, { asks: 'The gate' }))
    expect(servedRequests(t)).toEqual([{ ids: ['opener', 'op-1', 'description'], title: 'Pick a bed', about: 'Two are free, by the wall and by the pond' }, { ids: ['tm-000003'], title: 'The gate' }])
    expect(heads(t)).toEqual([[1, 'Pick a bed', true], [2, 'The gate', undefined]])
  })

  it('a message that opens one is a Request by its time, with the later ones of it and what he types there', () => {
    const t = thread(
      his(1, { asks: 'The gate', replies: [said(2, { asks: 'Frost in the beds', asksAbout: 'Two nights below zero' }), said(3), said(4, { replyTo: { thread: 'th-000001', id: 'rp-0000b2' } })] }),
      his(5, { re: 'tm-000001', reReplies: ['A2'] }), his(6, { asks: 'The path' }),
    )
    expect(servedRequests(t)).toEqual([
      { ids: ['tm-000001'], title: 'The gate' }, { ids: ['rp-0000b2', 'rp-0000b4', 'tm-000005'], title: 'Frost in the beds', about: 'Two nights below zero' }, { ids: ['tm-000006'], title: 'The path' },
    ])
    expect(heads(t).map(([n, title]) => [n, title])).toEqual([[1, 'The gate'], [2, 'Frost in the beds'], [3, 'The path']])
  })

  it('it is one on a card with no title of his, and under a first post, whose own it leaves', () => {
    const bare = thread(his(1, { replies: [said(2, { asks: 'Frost in the beds' })] }))
    expect(requestsField(bare)).toEqual({ requests: [{ ids: ['rp-0000b2'], title: 'Frost in the beds' }] })
    const t = opened({ replies: [ask, said(4, { noAnswer: undefined, asks: 'Frost in the beds' })] }, his(5, { replyTo: { thread: 'th-000001', id: 'rp-0000b4' } }))
    expect(servedRequests(t).map((r) => [r.ids, r.title])).toEqual([[['opener', 'op-1'], 'Beds'], [['rp-0000b4', 'tm-000005'], 'Frost in the beds']])
  })

  it('an answer to him keeps its place, whatever title it has', () => {
    expect(servedRequests(thread(his(1, { asks: 'The gate', replies: [said(2, { noAnswer: undefined, asks: 'Frost' })] })))).toEqual([{ ids: ['tm-000001'], title: 'The gate' }])
  })
})

describe('what is served', () => {
  it('two messages of one Request are one row, in the order he sent them, with its title and the line about it', () => {
    const t = thread(his(1, { asks: 'Depth of the bulbs', asksAbout: 'How deep they go in clay' }), his(2), his(3, { sameAs: 'tm-000001' }))
    expect(servedRequests(t)).toEqual([{ ids: ['tm-000001', 'tm-000003'], title: 'Depth of the bulbs', about: 'How deep they go in clay' }])
  })

  it('a title only a later message has names the whole Request', () => {
    expect(servedRequests(thread(his(1), his(2, { sameAs: 'tm-000001', asks: ' Depth in pots ' })))).toEqual([{ ids: ['tm-000001', 'tm-000002'], title: 'Depth in pots' }])
  })

  it('leaves out a line that is the title itself, and no other', () => {
    const about = (asksAbout: string) => servedRequests(thread(his(1, { asks: 'Move the roses', asksAbout })))[0]
    expect(about('Move the roses')).not.toHaveProperty('about')
    expect(about('Move the roses?')).toHaveProperty('about', 'Move the roses?')
    expect(about('To the sunny side, before the frost')).toHaveProperty('about', 'To the sunny side, before the frost')
  })

  it('is absent where no agent titled any, and with the switch off', () => {
    expect(requestsField(thread(his(1), his(2)))).toEqual({})
    expect(requestsField(thread(his(1, { asks: '  ' })))).toEqual({})
    expect(requestsField({ id: 'th-1', messages: 3 })).toEqual({})
    const t = thread(his(1, { asks: 'Move the roses' }))
    expect(requestsField(t)).toEqual({ requests: [{ ids: ['tm-000001'], title: 'Move the roses' }] })
    setRequestResponse(false)
    expect(requestsField(t)).toEqual({})
  })

  it('says of each message what the card on the web says', () => {
    const t = thread(his(1, { replies: [] }), his(2, { asks: 'Water in summer', asksAbout: 'Twice a week or daily' }), his(3), his(4, { sameAs: 'tm-000002' }), his(5, { asks: 'Prune', asksAbout: 'Prune' }))
    const web = [...requestHeads(t as never)].filter(([, h]) => h.title).map(([id, h]) => [id, h.title, h.about])
    const phone = servedRequests(t).flatMap((r) => r.ids.map((id) => [id, r.title, r.about]))
    expect(phone.length).toBe(4)
    expect([...phone].sort()).toEqual([...web].sort())
  })
})

describe('a title that changed is another answer', () => {
  const body = (title: string) => {
    const t = thread(his(1, { asks: title }))
    return { task_id: 'n1', threads: [{ ...t, ...requestsField(t) }, { ...thread(his(2)), id: 'th-000002' }] }
  }

  it('to a client that holds the answer before it: the one thread comes, with its new title', () => {
    _resetThreadsDeltaForTesting()
    const first = deltaAnswer(body('Move the roses'), '') as { digest: string }
    expect(deltaAnswer(body('Move the roses'), first.digest)).toEqual({ unchanged: true, digest: first.digest })
    const next = deltaAnswer(body('Move the roses in spring'), first.digest) as unknown as { threads: Array<{ id: string; requests: unknown }> }
    expect(next.threads.map((t) => [t.id, t.requests])).toEqual([['th-000001', [{ ids: ['tm-000001'], title: 'Move the roses in spring' }]]])
  })

  it('and to one that reads whole answers', () => {
    const held = JSON.parse(knownAnswerText(JSON.stringify(body('Move the roses')), '')) as { digest: string }
    expect(knownAnswerText(JSON.stringify(body('Move the roses')), held.digest)).toContain('"unchanged":true')
    expect(knownAnswerText(JSON.stringify(body('Prune the roses')), held.digest)).toContain('"title":"Prune the roses"')
  })
})

describe('where each Request stands, on a card that keeps its Requests', () => {
  const NOW = Date.parse('2026-12-21T08:00:00.000Z')
  const read = { acted: { how: 'ack', by: 'human', at: at(9) } }
  /** His message in Request `in`, the agent's answer under it read by him or not, or no answer. */
  const mine = (n: number, inReq: string, answer: 'read' | 'unread' | 'none', more: object = {}) => his(n, {
    in: inReq, replies: answer === 'none' ? [] : [{ id: `rp-00000${n}`, name: 'A1', from: 'answer', at: at(n), filedAt: at(n), text: `Answer ${n}.`, kind: 'answer', in: inReq, ...(answer === 'read' ? read : {}) }], ...more,
  })
  const rec = (id: string, n: number, said: 'wip' | 'done' | 'snoozed', more: object = {}) => ({ id, n, said, ...more })
  const kept = (reqs: object[], ...messages: object[]) => ({ ...thread(...messages), reqs }) as unknown as RequestThread
  const served = (t: RequestThread) => requestsField(t, status5Of(t as never, NOW), NOW)
  const facts = (t: RequestThread) => { const f = served(t); return [...(f.requests ?? []), ...(f.requests_untitled ?? [])].map((r) => [r.ids[0], r.says, r.at_work, r.unread, r.choices]) }

  it('a Request whose message of his waits is at work, whatever its record said', () => {
    const t = kept([rec('tm-000001', 1, 'done'), rec('tm-000002', 2, 'done')], mine(1, 'tm-000001', 'read', { asks: 'The gate' }), mine(2, 'tm-000002', 'none', { asks: 'The path' }))
    expect(facts(t)).toEqual([['tm-000001', 'done', false, 0, 0], ['tm-000002', 'wip', true, 0, 0]])
  })

  it('says what is there to read, and that the agent said it is at work', () => {
    const t = kept([rec('tm-000001', 1, 'wip'), rec('tm-000002', 2, 'done')], mine(1, 'tm-000001', 'read', { asks: 'The gate' }), mine(2, 'tm-000002', 'unread', { asks: 'The path' }))
    expect(facts(t)).toEqual([['tm-000001', 'wip', true, 0, 0], ['tm-000002', 'read', false, 1, 0]])
  })

  it('a decision that waits counts where it was asked', () => {
    const t = { ...kept([rec('tm-000001', 1, 'done'), rec('tm-000002', 2, 'done')], mine(1, 'tm-000001', 'read', { asks: 'The gate' }), his(2, { in: 'tm-000002', asks: 'The path', replies: [{ ...ask, in: 'tm-000002' }] })), state: 'needs', askId: 'ak-1' } as unknown as RequestThread
    expect(facts(t)).toEqual([['tm-000001', 'done', false, 0, 0], ['tm-000002', 'decide', false, 0, 1]])
  })

  it('one nobody titled is served apart, with the same facts, and the tasks it went to', () => {
    const t = kept([rec('tm-000001', 1, 'done'), rec('tm-000002', 2, 'wip', { with: ['t-9'] })], mine(1, 'tm-000001', 'read', { asks: 'The gate' }), mine(2, 'tm-000002', 'read'))
    expect(served(t)).toEqual({
      requests: [{ ids: ['tm-000001'], title: 'The gate', id: 'tm-000001', n: 1, says: 'done', unread: 0, choices: 0, at_work: false }],
      requests_untitled: [{ ids: ['tm-000002'], id: 'tm-000002', n: 2, says: 'wip', unread: 0, choices: 0, at_work: true, with: ['t-9'] }],
    })
  })

  it('his question the agent wrote other words after is never served as handled: it stays out of the fold, its Request at work; answered by name, it folds', async () => {
    const { withResultSince } = await import('../../../src/core/org/still-waits.js')
    const base = kept([rec('tm-000001', 1, 'done'), rec('tm-000002', 2, 'done')], mine(1, 'tm-000001', 'read', { asks: 'The gate' }), mine(2, 'tm-000002', 'none', { asks: 'The path' }))
    // Other words of the agent's since, about something else: the card's summary.
    const asked = { ...base, state: 'working', reply: 'The hinges are oiled.', replyAt: at(5) } as unknown as RequestThread
    const s = status5Of(asked as never, NOW)
    expect([s.unanswered, s.messages['tm-000002'], s.boxes['tm-000002']]).toEqual([['tm-000002'], undefined, undefined])
    expect(withResultSince(asked as never).messages.find((m) => m.id === 'tm-000002')).toMatchObject({ node_wrote_since: true })
    expect(facts(asked)).toEqual([['tm-000001', 'done', false, 0, 0], ['tm-000002', 'wip', true, 0, 0]])
    // Answered in its own Request: handled, and the Request done once he read it.
    const answered = { ...asked, messages: [asked.messages[0], mine(2, 'tm-000002', 'read', { asks: 'The path' })] } as unknown as RequestThread
    const after = status5Of(answered as never, NOW)
    expect([after.unanswered, after.messages['tm-000002']]).toEqual([undefined, 'acknowledged'])
    expect(facts(answered)).toEqual([['tm-000001', 'done', false, 0, 0], ['tm-000002', 'done', false, 0, 0]])
  })

  it('a choice of his, or words he typed in the decision\'s field, the agent has not acted on yet: that Request is at work', () => {
    const asked = { id: 'rp-0000a1', name: 'A1', from: 'ask', at: at(2), filedAt: at(2), text: 'Larch or oak?', kind: 'ask', ask: 'Larch or oak?', askId: 'ak-1', options: ['Larch', 'Oak'], in: 'tm-000001', acted: { at: at(3), how: 'choice' } }
    const card = (his: object) => ({ ...kept([rec('tm-000001', 1, 'done'), rec('tm-000002', 2, 'done')], mine(1, 'tm-000001', 'read', { asks: 'The frame', replies: [asked] }), mine(2, 'tm-000002', 'read', { asks: 'The path' }), { id: 'tm-000009', at: at(3), via: 'follow-up', readsNothing: true, in: 'tm-000001', ...his }), state: 'working' }) as unknown as RequestThread
    // His pick acts on the Request (reactsTo); words typed in the field are a message of his in it, as the store files them.
    for (const his of [{ text: 'Oak', answers: { ask_id: 'ak-1' }, picked: true, reactsTo: { req: 1 } }, { text: 'Neither, I look in the shed.', chose: true, notLive: true, req: 1, round: 'B' }]) {
      expect(facts(card(his)), JSON.stringify(his)).toEqual([['tm-000001', 'wip', true, 0, 0], ['tm-000002', 'done', false, 0, 0]])
    }
  })

  it('a closed card is done in each, and a card stored before the records says none of it', () => {
    const t = kept([rec('tm-000001', 1, 'wip')], mine(1, 'tm-000001', 'none', { asks: 'The gate' }))
    expect(facts({ ...t, closed: { how: 'done', at: at(9), by: 'human' } } as never)).toEqual([['tm-000001', 'done', false, 0, 0]])
    const { reqs: _none, ...before } = t as unknown as { reqs: unknown }
    expect(served(before as never)).toEqual({ requests: [{ ids: ['tm-000001'], title: 'The gate' }] })
  })
})
