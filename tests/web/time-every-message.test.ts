/**
 * The two ways of Time lose nothing the store holds: a decision is handled like any other message, so one he answered, and what was said
 * after it, stands in its Request By conversation and By thread as it does in the List, on the page or behind a line that opens. The
 * case it guards: a card holds two Requests with a decision each, the second is answered, and the page is loaded again. By conversation
 * must still show the answered one, or a line that opens it.
 *
 * The cards of decision-by-time.test.ts, some of them in each view and look. TIMEALL=1: all of them, in all, loaded; TIMEALL=kept: the same,
 * open in front of him from the start, but for a letter and a Board choice: one he has just answered stands as he pressed it, in the List too.
 */
import { describe, expect, it } from 'vitest'
import { AFTER, DID, draw, drawnIn, flags, go, host, lost, minutes, MIXED, openAll, OPENS, press, read, SHAPES, THEN, twoAsked, watched, type Row, type Way } from './decision-by-time.cases'

const VIEWS = (['By conversation', 'By thread'] as const).flatMap((view) => (['the card', 'the lighter card'] as const).map((look) => [view, look] as const))
const seenIn = (view: Way, look: string): void => { drawnIn(view); if (look === 'the lighter card') flags.threads_light_card = true }
const flat = (x: string) => x.replace(/\s+/g, '')
const all = (q: string, on: Element = host) => [...on.querySelectorAll(q)]
/** By conversation, the Requests and the minutes that stand in more than one item: each message is in one Request, and each Request is one item. */
function twice(): string[] {
  const at = new Map<string, number>()
  for (const item of all('[data-testid="thread-time-item"]')) for (const x of new Set([...all('[data-request]', item).map((r) => `Request ${r.getAttribute('data-n') ?? r.getAttribute('data-request')}`), ...all('[data-testid="org-thread-boxes"]', item).flatMap((b) => minutes(b.textContent ?? '').map((m) => `w${m}`))])) at.set(x, (at.get(x) ?? 0) + 1)
  return [...at].filter(([, k]) => k > 1).map(([x, k]) => `in ${k} items: ${x}`)
}
/** What the store holds of `t`, his words or the agent's, that is not on the page as it is drawn, or once every line on it is open. */
async function nowhere(t: Row): Promise<string[]> {
  // A card he put aside is whole under its own line, which says so.
  if (t.snoozed) for (const line of all('[data-testid="thread-time-rest-wait"][aria-expanded="false"]')) await press(line)
  const shut = [...lost(t, false), ...twice()]
  await openAll()
  const page = flat(host.textContent ?? '')
  return [...new Set([...shut, ...lost(t, true), ...twice(), ...t.messages.filter((m) => !page.includes(flat(m.text))).map((m) => `his words: ${m.text}`)])]
}

for (const [view, look] of VIEWS) describe(`${view}, ${look}, two Requests with a decision each`, () => {
  // By thread is the List's own card: a few of them.
  it.each([null, ...DID].filter((_did, i) => view === 'By conversation' || !!process.env.TIMEALL || i % 5 === 0).map((did) => [did?.join(', ') ?? 'none', did] as const))('he answered: %s', async (_name, did) => {
    seenIn(view, look)
    await twoAsked(did)
    go(60)
    const t = await read()
    await draw(t)
    expect(await nowhere(t)).toEqual([])
  })
})

const ALL = process.env.TIMEALL, SOME = SHAPES.filter(([opens]) => ALL !== 'kept' || !['a letter', 'a Board choice'].includes(opens))
const PLAIN = SOME.filter(([opens]) => !MIXED.includes(opens)), BESIDE = SOME.filter(([opens]) => MIXED.includes(opens))
for (const [w, [view, look]] of VIEWS.entries()) describe(`${view}, ${look}`, () => {
  it.each([...PLAIN.filter((_x, i) => !!ALL || (i + (i >> 2)) % 24 === w * 6), ...BESIDE.filter((_x, i) => (ALL ? i % 4 === w : i % 120 === w * 30))].map((x, i) => [...x, ALL ? ALL === 'kept' : i % 3 === 2 && !['a letter', 'a Board choice'].includes(x[0])] as const))('%s; %s; %s; open as he answered: %s', async (opens, then, after, kept) => {
    seenIn(view, look)
    if (kept) await watched(opens, then, after)
    else { await OPENS[opens]!(); await THEN[then]!(opens); await AFTER[after]!(); go(60); await draw(await read()) }
    const t = await read()
    // On the card of before, one he put aside whole is in the List alone (thread-time-model.ts inTime).
    if (t.snoozed && view === 'By conversation' && look === 'the card') expect(all('[data-testid="thread-time-item"]')).toEqual([])
    else expect(await nowhere(t)).toEqual([])
  })
})
