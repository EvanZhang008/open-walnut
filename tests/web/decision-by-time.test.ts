/**
 * A decision is placed like any other message, also on a card an agent opened with a decision: whoever opened the card and
 * whatever came of the decision, it stands in a Request, in its place by
 * time among all that was said there, and the Requests stand by the time of their first message. No exception.
 *
 * The cards and the page that draws them: decision-by-time.cases.ts. The two ways of Time: time-every-message.test.ts.
 */
import { describe, expect, it } from 'vitest'
import { AFTER, answered, asks, at, BENCH, clock, DID, draw, drawsOther, flags, GATE, go, he, host, id, isAsk, lost, mark, messageStatus, minutes, MIXED, NODE, openAll, opened, OPENS, read, says, SHAPES, statusItemsOf, store, thanks, THEN, twoAsked, watched, type Row } from './decision-by-time.cases'

/** The card's boxes in order: the Request each is, and the minute of every thing said in it, as it stands. The line over Requests he is through with is no box. */
const stands = (of = '[data-testid="org-thread-boxes"] > ol:not([data-testid="org-thread-handled-list"]) > li:not([data-testid="org-request-fold"])') => [...host.querySelectorAll(of)].map((li) => {
  // The name of an open line says again what stands under it. What he typed in a question's own field stands in that field till the card is drawn anew: it is that question's.
  const own = li.cloneNode(true) as Element
  for (const key of [...own.querySelectorAll('[data-testid="org-request-read"][aria-expanded="true"], [data-testid="org-thread-decision-answer"]')]) key.remove()
  const said = (e: Element) => minutes(e.textContent ?? '').filter((m, i, all) => m !== all[i - 1]), all = said(own), text = own.textContent ?? ''
  // What he handled on both sides of a decision is one line, over it (RequestCard.tsx handledRuns): opened, what is in it is by time, and so is the rest.
  const lines = [...own.querySelectorAll('.org-request-fold')].map((e) => { const its = said(e); e.remove(); return its })
  return { request: li.getAttribute('data-request'), n: li.getAttribute('data-n'), said: all, rows: [said(own), ...lines], text }
})
/** What breaks the rule on the card as it is drawn; none: []. `times`: every line on it is open, so each says when; `waits`: a decision waits on it. */
function breaks(times: boolean, waits = false): string[] {
  const out: string[] = [], boxes = stands(), now = Date.now()
  const options = [...host.querySelectorAll('[data-testid="org-answer-option"]')]
  for (const o of options) if (!o.closest('[data-request]')) { out.push('the decision is in no Request'); break }
  for (const b of [...boxes, ...stands('[data-testid="org-thread-handled-list"] > li')]) {
    if (!b.request) out.push(`a box in no Request: ${b.said}`)
    if (b.rows.some((row) => row.some((m, i) => i > 0 && m < row[i - 1]!))) out.push(`out of order in a Request: ${b.said}`)
    if (times) for (const m of new Set(b.said)) if (!b.text.includes(clock(at(m), now))) out.push(`no time for w${m}`)
  }
  const all = boxes.map((b) => b.text).join('\n')
  for (const q of ['Which bench goes, w10?', 'Which gate goes, w20?']) if (all.split(q).length > 2) out.push(`said ${all.split(q).length - 1} times: ${q}`)
  if (waits && !host.querySelector('[data-request] [data-kind="decision"] :is(textarea, [data-testid="org-answer-option"])')) out.push('the decision has no field')
  const first = boxes.filter((b) => b.said.length).map((b) => Math.min(...b.said))
  if (times && first.some((m, i) => i > 0 && m < first[i - 1]!)) out.push(`the Requests out of order: ${boxes.map((b) => `[${b.said}]`).join(' ')}`)
  return out
}

/** The minutes said in the open in each Request, no line of what he handled among them: what such a line says of him is not his words. */
const inSight = (): Set<number> => new Set([...host.querySelectorAll('[data-testid="org-thread-boxes"] [data-request]:not([data-folded])')].flatMap((li) => {
  const own = li.cloneNode(true) as Element
  for (const line of [...own.querySelectorAll('[data-testid="org-request-read"]')]) line.remove()
  return minutes(own.textContent ?? '')
}))
/**
 * His own words fold with what he handled, but where the message right after them, in their Request, is one he has not read: it answers them
 * (request-stands.ts). Asked with every line open; `seen`: what stood in the open before.
 */
function hidden(t: Row, seen: ReadonlySet<number>): string[] {
  const his = new Set((t.messages as Array<{ text: string }>).flatMap((m) => minutes(m.text)))
  const open = new Set(statusItemsOf(t as never).filter((x) => messageStatus(x.item, Date.now()) === 'read' && !(x as { reply?: { r: { ask?: string } } }).reply?.r.ask).flatMap((x) => { const r = (x as { reply?: { r: { text: string; ask?: string } } }).reply?.r; return minutes(`${r?.text ?? ''} ${r?.ask ?? ''}`) }))
  return stands().flatMap(({ said }) => { const by = [...new Set(said)].sort((a, b) => a - b); return by.filter((m, i) => his.has(m) && !seen.has(m) && open.has(by[i + 1]!)) }).map((m) => `his words in a line, beside what he has not handled: w${m}`)
}


// A part of the shapes once, each in one of the four ways in turn. BYTIME=1: all of them, in all four ways, those beside other words under the first post in one way each.
const WAYS = [['the card', 'loaded'], ['the lighter card', 'kept open'], ['the card', 'kept open'], ['the lighter card', 'loaded']] as const
for (const [w, [look, open]] of WAYS.entries()) describe(`${look}, ${open}`, () => {
  it.each(SHAPES.filter(([opens], i) => (MIXED.includes(opens) ? (!!process.env.BYTIME || i % 11 === 0) && (i + Math.floor(i / 12)) % 4 === w : !!process.env.BYTIME || i % 2 === Math.floor(i / 8) % 2 && ((i >> 1) + (i >> 3)) % 4 === w)))('%s; %s; %s', async (opens, then, after) => {
    if (look === 'the lighter card') flags.threads_light_card = true
    if (open === 'kept open') await watched(opens, then, after)
    else { await OPENS[opens]!(); await THEN[then]!(opens); await AFTER[after]!(); go(60); await draw(await read()) }
    const waits = (then === 'it waits' || then === 'he put it off') && (after === 'nothing' || after === 'a reply'), shut = breaks(false, waits), name = `${look}, ${open}; ${opens}; ${then}; ${after}`
    if (process.env.BYTIME_HTML?.split('|').includes(name)) console.log(`HTML\t${name}\t${host.innerHTML.replace(/\n/g, ' ')}\nJSON\t${JSON.stringify(await read())}`)
    const t = await read(), gone = lost(t, false)
    const before = stands().map((b) => `${b.request ? '' : 'OUT'}[${b.said}]`).join(' '), seen = inSight()
    await openAll()
    if (process.env.BYTIME_HTML?.split('|').includes(name)) console.log(`OPEN\t${name}\t${host.innerHTML.replace(/\n/g, ' ')}`)
    const broken = [...new Set([...shut, ...gone, ...breaks(true, waits), ...lost(t, true), ...(open === 'loaded' ? hidden(t, seen) : [])])]
    if (process.env.BYTIME) console.log(`SHAPE\t${look}, ${open}\t${opens}\t${then}\t${after}\t${before}\t${stands().map((b) => `${b.request ? '' : 'OUT'}[${b.said}]`).join(' ')}\t${JSON.stringify(broken)}`)
    expect(broken).toEqual([])
  })
})

// With two open decisions, each in a Request of its own, answering one leaves the other in its own Request, also when the card is loaded again.
describe.each(['the card', 'the lighter card'] as const)('%s, two Requests with an open decision each', (look) => {
  it.each([null, ...DID])('he answered: %s', async (did) => {
    if (look === 'the lighter card') flags.threads_light_card = true
    await twoAsked(did)
    const home = (q: string) => [...host.querySelectorAll('[data-request]')].filter((r) => (r.textContent ?? '').includes(q)).map((r) => r.getAttribute('data-n'))
    go(60)
    const t = await read()
    await draw(t)
    if (process.env.BYTIME) console.log(`TWO\t${look}\t${did}\t${stands().map((b) => `[${b.said}]`).join(' ')}\t${home(BENCH)}\t${home(GATE)}\t${JSON.stringify(t)}`)
    const open = t.messages.flatMap((m: any) => (m.replies ?? []).filter((r: any) => isAsk(r) && !r.acted).map((r: any) => r.ask as string))
    const waits = [...host.querySelectorAll('[data-request]')].flatMap((r) => (r.querySelector('[data-testid="org-answer-option"]:not([disabled])') ? [[r.getAttribute('data-n'), [BENCH, GATE].find((q) => (r.textContent ?? '').includes(q))]] : []))
    const shut = [...breaks(false), ...lost(t, false)]
    if (process.env.BYTIME) console.log(`HT\t${look}\t${did}\t${host.innerHTML.replace(/\n/g, ' ')}`)
    await openAll()
    if (process.env.BYTIME) console.log(`TWO-OPEN\t${look}\t${did}\t${stands().map((b) => `${b.request}[${b.said}]`).join(' ')}\t${home(BENCH)}\t${home(GATE)}`)
    expect([...new Set([...shut, ...breaks(true), ...lost(t, true)])]).toEqual([])
    expect(waits).toEqual(open.map((q) => [q === BENCH ? '1' : '2', q]))
    expect([home(BENCH), home(GATE)]).toEqual([['1'], ['2']])
  })
})

// The user's own words fold with what is handled, except where the message right beside them is not handled yet: an unread reply needs the words it answers.
describe.each(['the card', 'the lighter card'] as const)('%s, his typed answer beside the reply to it', (look) => {
  const HIS = 'Ask the neighbour first, w20.', REPLY = 'The path is swept, w30.'
  /** How often his words, the reply and the question stand in the open, no line of what he handled among them. */
  const inOpen = () => {
    const own = host.querySelector('[data-testid="org-thread-boxes"]')!.cloneNode(true) as Element
    // A lighter card with nothing else on it opens its top line by itself: what stands in that is handled.
    for (const line of [...own.querySelectorAll('[data-testid="org-request-read"], [data-testid="org-thread-handled-list"]')]) line.remove()
    return [HIS, REPLY, 'Which bench goes, w10?'].map((words) => (own.textContent ?? '').split(words).length - 1)
  }
  it('stands while the reply is unread, the question in its line; read as he looks, nothing moves; the next drawing folds it', async () => {
    if (look === 'the lighter card') flags.threads_light_card = true
    await he(1, 'The path'); await asks(10); await answered('', HIS); await says(30)
    go(60)
    await draw(await read())
    expect(inOpen(), 'unread, loaded anew').toEqual([1, 1, 0])
    expect(drawsOther(id), 'a new drawing is the same one').toBe(false)
    const under = (await read()).messages.find((m: any) => (m.replies ?? []).some((r: any) => r.text === REPLY))!.id
    await store.patchThread(NODE, id, { ack_answer: under, ack_answer_at: at(30) } as never, 'human')
    await draw(await read(), false)
    expect(inOpen(), 'read as he looks').toEqual([1, 1, 0])
    expect(drawsOther(id), 'a new drawing folds it').toBe(true)
    await draw(await read())
    expect(inOpen()[0], 'read, loaded anew').toBe(0)
  })
})

// A message of thanks, marked by an agent as asking nothing, stays in the Request before it: it heads none of its own and does not go to the one after it.
const post = async () => { await opened(1, { text: 'I walked the garden, w1.', state: 'answered' }) }
/** The minutes said in each Request, by its number, every line on it open. */
const SAID: Record<string, { make: () => Promise<void>; is: Array<[string | null, number[]]> }> = {
  'after an answered Request': { make: async () => { await he(1, 'The path'); await says(5); await thanks(8) }, is: [['1', [1, 5, 8]]] },
  'between two Requests': { make: async () => { await he(1, 'The path'); await says(5); await thanks(8); await he(12, 'The gate'); await says(13) }, is: [['1', [1, 5, 8]], ['2', [12, 13]]] },
  'twice': { make: async () => { await he(1, 'The path'); await says(5); await thanks(8); await thanks(9); await he(12, 'The gate'); await says(13) }, is: [['1', [1, 5, 8, 9]], ['2', [12, 13]]] },
  'first of all': { make: async () => { await thanks(1); await he(5, 'The path'); await says(7) }, is: [['1', [1, 5, 7]]] },
  'after the first post of an agent': { make: async () => { await post(); await thanks(8); await he(12, 'The gate'); await says(13) }, is: [['1', [1, 8]], ['2', [12, 13]]] },
  'on the first post, after a Request': { make: async () => { await post(); await he(5, 'The gate'); await says(7); await thanks(8, 'opener') }, is: [['1', [1, 8]], ['2', [5, 7]]] },
  'after the reply to a decision he answered': { make: async () => { await he(1, 'The path'); await asks(10); await answered('', 'Ask the neighbour first, w20.'); await says(30); await thanks(35); await he(40, 'The shed'); await says(42) }, is: [['1', [1, 10, 20, 30, 35]], ['2', [40, 42]]] },
  'with an answer under it': { make: async () => { await he(1, 'The path'); await says(5); await thanks(8); await says(9); await he(12, 'The gate'); await says(13) }, is: [['1', [1, 5, 8, 9]], ['2', [12, 13]]] },
}
describe.each(['the card', 'the lighter card'] as const)('%s, his thanks that asks nothing', (look) => {
  it.each(Object.keys(SAID))('%s', async (name) => {
    if (look === 'the lighter card') flags.threads_light_card = true
    await SAID[name]!.make()
    go(60)
    await draw(await read())
    const order = () => stands().map((b) => b.said).join(' | '), was = order()
    await mark()
    await draw(await read(), false)
    expect(order(), 'marked as he looks: nothing moves').toBe(was)
    const t = await read()
    await draw(t)
    const seen = inSight(), shut = [...breaks(false), ...lost(t, false)]
    await openAll()
    expect([...new Set([...shut, ...breaks(true), ...lost(t, true), ...hidden(t, seen)])]).toEqual([])
    // One he is through with is at the card's foot.
    const rows = [...stands(), ...stands('[data-testid="org-thread-handled-list"] > li')].map((b) => [b.n, [...new Set(b.said)].sort((x, y) => x - y)] as const)
    expect(rows.sort((a, b) => a[1][0]! - b[1][0]!)).toEqual(SAID[name]!.is)
  })
})

/**
 * A reply under a decision that waits must not move the choices, also on a narrow screen. If the first sentence of the decision stood under the card's title
 * and the reply gave it back to the decision, its words would take one more row and push the choices down. So the words over the choices stay as they are.
 */
describe('a reply under a decision that waits leaves the words over his choices as they are', () => {
  const FIRST = 'The old one stands in the way of the path.', WHICH = 'Which one goes?'
  const DECISION = { state: 'needs', options: [{ id: 'a', label: 'The old one' }, { id: 'b', label: 'The green one' }], user_kind: 'user_own', user_kind_why: 'Only the user decides about the bench' }
  const SAID: Record<string, object> = {
    'its text alone': { text: `${FIRST} ${WHICH}` },
    'a text and a question': { text: `${FIRST} It is rotten too.`, ask: WHICH },
    'a text that is its question': { text: `${FIRST} ${WHICH}`, ask: `${FIRST} ${WHICH}` },
  }
  const REPLY: Record<string, object> = { 'with no line of its own': {}, 'with a line of its own': { latest: 'The path is clean.' } }
  const words = (of: string) => [...host.querySelectorAll(of)].map((e) => `${e.className}: ${e.textContent!.trim()}`)
  const box = () => words('[data-kind="decision"] :is(.org-thread-decision-question, .org-thread-decision-words)'), line = () => words('.org-thread-tldr:not(.is-empty)')
  for (const [said, first] of Object.entries(SAID)) for (const [kind, more] of Object.entries(REPLY)) it(`${said}, a reply ${kind}`, async () => {
    await opened(10, { ...DECISION, ...first })
    await draw(await read())
    const was = { box: box(), line: line() }
    expect(was.box.length + was.line.length, 'the decision is said').toBeGreaterThan(0)
    go(12); await store.patchThread(NODE, id, { state: 'answered', reply: 'The path is swept meanwhile.', ...more } as never, `task:${NODE}`)
    await draw(await read(), false)
    expect(host.textContent).toContain('The path is swept meanwhile.')
    expect(box(), 'over his choices').toEqual(was.box)
    // A line under the title that says nothing of the decision may come: its room was there, empty.
    if (was.line.length) expect(line(), 'under the title').toEqual(was.line)
    // Drawn anew, all of the decision is on the card, and nothing of it twice.
    await draw(await read())
    expect(host.textContent!.split(FIRST).length - 1, 'said once').toBe(1)
  })
})
