/**
 * The Requests a thread is served with (src/core/org/requests-served.ts, experiment threads_request_response): the grouping
 * and the names the web's card draws by, sent to the phone. Made-up garden data.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { requestsField, servedRequests } from '../../../src/core/org/requests-served.js'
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
