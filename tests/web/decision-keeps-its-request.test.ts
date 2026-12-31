/**
 * A decision stands in the Request its own question is stored in, whatever else on the card he answers and in whatever order.
 *
 * Three cards, each with a titled Request and a decision, joined into one. The thread names one question as its own (`askId`), also once
 * that is answered: read by that name, a question it keeps open beside it went into the Request of the answered one. Here the real store
 * makes the card, for both orders of the merges and every order of the picks, with the agent's answers at once or after the last pick by turns, and in two of them with answers he types;
 * the real page draws it in each view and both looks, kept open and just loaded. Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { draw, drawnIn, flags, go, host, NODE, openAll, press, status5Of, store, type Row, type Way } from './decision-by-time.cases'
import { decisionUnder } from '../../web/src/components/org/thread-card-boxes-model'

const { prepareThreadCapture } = await import('../../src/core/org/thread-capture.js')
const { writeRequestWords } = await import('../../src/core/org/request-words-write.js')

const CARDS = [
  { card: 'The bean poles', his: 'How do the poles stand', title: 'Set the bean poles', says: 'Nine of ten poles stand.', ask: 'Which can waters the poles?', options: ['The tin one', 'The long one'] },
  { card: 'The last pole', his: 'And what of the last pole', title: 'Mend the last pole', says: 'The last pole is split.', ask: 'Reed or willow for the last pole?', options: ['Reed', 'Willow'] },
  { card: 'The plums', his: 'And the plums, how do they hang', title: 'Thin the plums', says: 'The plums hang thick this year.', ask: 'Which day do we thin the plums?', options: ['Monday', 'Friday'] },
] as const
type Held = { id: string; replies?: Array<{ id: string; name: string; ask?: string; askId?: string; acted?: unknown }> }
const WAYS: readonly Way[] = ['the List', 'By thread', 'By conversation']
const ORDERS = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]] as const
const ANSWERS = ['the agent answers each at once', 'the agent answers after the last pick', 'he types each answer and the agent answers it at once'] as const

let min = 0
const by = () => `task:${NODE}` as const, later = () => go(++min), now = () => new Date().toISOString()
const said = async (id: string, message: string, more: object = {}) => {
  await (await prepareThreadCapture({ task: { id: NODE, threads_on: true } as never, message, inChat: true, threadId: id, key: `qm-${NODE}-${min}`, ...more } as never))!.commit({ told: false } as never)
  return (await store.readThreads(NODE)).threads.find((t) => t.id === id)!.messages.at(-1)!.id
}
const row = async (id: string): Promise<Row> => { const t = (await store.readThreads(NODE)).threads.find((x) => x.id === id)!; return structuredClone({ ...t, status5: status5Of(t as never, Date.now()) }) as never }

/** One card of the three, and the rows it is served as: joined, then after each pick and each answer to one. `pick`: the option pressed before that row. */
interface Step { what: string; row: Row; min: number; pick?: string }
async function made(merges: readonly number[], picks: readonly number[], how: typeof ANSWERS[number]): Promise<{ steps: Step[]; homes: Map<string, string> }> {
  min = 0; later()
  const ids: string[] = []
  for (const c of CARDS) {
    const { id } = await store.openNodeThread(NODE, { title: c.card, text: `${c.card} came up.`, from: 'node', state: 'working' } as never, by()); ids.push(id); later()
    const m = await said(id, c.his); later()
    await store.setThreadAnswers(NODE, new Map([[m, { text: c.says, at: now() }]]) as never, { said: [{ thread: id, kind: 'answer', text: c.says }] } as never)
    await writeRequestWords(NODE, [{ thread: id, state: 'answered', request: 'new', requestTitle: c.title, requestAbout: 'What he wants to know' }] as never, () => true); later()
    await store.patchThread(NODE, id, { state: 'needs', ask: c.ask, reply: `About it: ${c.ask}`, options: c.options.map((label) => ({ label })), user_kind: 'user_own', user_kind_why: 'It is his own garden' } as never, by()); later()
  }
  const id = ids[0]!, steps: Step[] = [], step = async (what: string, pick?: string) => { steps.push({ what, row: await row(id), min, ...(pick ? { pick } : {}) }); later() }
  for (const n of merges) { await store.mergeThread(NODE, ids[n]!, id, by(), { sameDecision: true } as never); later() }
  await step('joined')
  const asked = (steps[0]!.row.messages as unknown as Held[]).flatMap((m) => (m.replies ?? []).flatMap((r) => (r.ask ? [{ m, r }] : [])))
  const answer = async (m: string, label: string) => { await store.setThreadAnswers(NODE, new Map([[m, { text: `Noted: ${label}.`, at: now() }]]) as never); await step(`${label} answered`) }
  const waits: Array<[string, string]> = []
  for (const n of picks) {
    const c = CARDS[n]!, label = c.options[1], { m, r } = asked.find((x) => x.r.ask === c.ask)!
    const typed = how === ANSWERS[2]
    const his = await said(id, typed ? 'Do what you did last year' : label, { box: { re: m.id, replies: [r.name] }, ...(typed ? {} : { press: { ask: r.askId!, pick: label } }) })
    await step(typed ? `words typed to ${c.title}` : `${label} picked`, typed ? undefined : label)
    if (how !== ANSWERS[1]) await answer(his, label); else waits.push([his, label])
  }
  for (const w of waits) await answer(...w)
  return { steps, homes: new Map(asked.map(({ m, r }) => [r.ask!, m.id])) }
}
const open = (t: Row, ask: string): boolean => (t.messages as unknown as Held[]).some((m) => m.replies?.some((r) => r.ask === ask && !r.acted))
/** Each choice drawn, with the Request it is in. */
const drawn = () => [...host.querySelectorAll<HTMLElement>('[data-testid="org-answer-option"]')].map((o) => ({ label: CARDS.flatMap((c) => c.options).find((x) => o.textContent!.includes(x))!, home: o.closest('li[data-request]')?.getAttribute('data-request') ?? 'no Request' }))
/** What stands elsewhere than its question is stored, and what waits for him and stands nowhere. */
function wrong(t: Row, homes: ReadonlyMap<string, string>): string[] {
  const all = drawn()
  return CARDS.flatMap((c) => {
    const at = new Set(all.filter((x) => (c.options as readonly string[]).includes(x.label)).map((x) => x.home)), home = homes.get(c.ask)!
    return [...[...at].filter((x) => x !== home).map((x) => `"${c.title}" asks in ${[...homes].find(([, m]) => m === x)?.[0] ?? x}`), ...(open(t, c.ask) && !at.size ? [`"${c.title}" asks nowhere`] : [])]
  })
}

describe.each([[[1, 2], 0], [[2, 1], 1]] as const)('joined in the order %j', (merges, turn) => {
  it.each([...ORDERS.filter((_, i) => i % 2 === turn).map((picks, i) => [picks, ANSWERS[i % 2]!] as const), ...(turn ? [] : [ORDERS[0], ORDERS[4]].map((picks) => [picks, ANSWERS[2]] as const))])('picked in the order %j, %s: each decision stays in its Request', async (picks, how) => {
    const { steps, homes } = await made(merges, picks, how), bad: string[] = []
    expect(new Set(homes.values()).size).toBe(3)
    for (const s of steps) for (const c of CARDS) if (open(s.row, c.ask)) {
      const { askId } = (s.row.messages as unknown as Held[]).flatMap((m) => m.replies ?? []).find((r) => r.ask === c.ask)!
      // What he types under the one the card draws first is filed in that one's Request.
      if (!CARDS.some((x) => x !== c && open(s.row, x.ask)) && decisionUnder(s.row, s.row) !== homes.get(c.ask)) bad.push(`${s.what}: his words on ${askId} go elsewhere`)
    }
    for (const light of [false, true]) for (const way of WAYS) {
      flags.threads_light_card = light; drawnIn(way)
      for (const kept of [true, false]) for (const s of steps) {
        go(s.min)
        if (kept && s.pick) { const key = [...host.querySelectorAll('[data-testid="org-answer-option"]')].find((o) => o.textContent!.includes(s.pick!) && !o.hasAttribute('disabled')); if (key) await press(key); else bad.push(`${way}: no key for ${s.pick}`) }
        await draw(s.row, !kept || s === steps[0])
        const got = wrong(s.row, homes)
        if (got.length) bad.push(`${way}${light ? ', light' : ''}, ${kept ? 'kept' : 'fresh'}, ${s.what}: ${got.join('; ')}`)
      }
    }
    expect(bad).toEqual([])
  }, 120_000)
})
