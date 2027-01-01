/**
 * Several questions wait on one card and he answers them one after another: each keeps his pick where it asked him, through the
 * server's answer to every press and through what the agent says then, in every order. Two ways it was lost (2027-01-01): the
 * question he answered last, drawn in its Request, was taken for the one in the decision's box of the greyed card, which that
 * card does not draw; and once the agent answered, one he had answered before became the box's question again. Invented
 * garden data.
 */
import { describe, expect, it } from 'vitest'
import type { OrgThread } from '../../web/src/api/org-threads'
import { NO_STAYS, stayChose, type AckStays } from '../../web/src/components/org/ack-stay'
import { drawStays, settleStays } from '../../web/src/components/org/ack-stay-draw'
import { asAsked, askedAs, besideBox, gaveTo, heldAsAsked, isBoxless } from '../../web/src/components/org/kept-question'
import { pickPlaceOn, withRepicks } from '../../web/src/components/org/pick-change'
import { seatRows, seatsIn, type Seated } from '../../web/src/components/org/question-seats'

const at = (min: number) => `2026-01-05T10:${String(min).padStart(2, '0')}:00.000Z`
const QS = ['bark', 'dig', 'feed'] as const
type Q = (typeof QS)[number]
type Row = Record<string, unknown> & { askId?: string; acted?: object }
const put = (id: Q, min: number): Row => ({ id: `rp-${id}`, name: `r-${id}`, kind: 'ask', at: at(min), text: `About ${id}`, ask: `What of ${id}?`, askId: id, options: [{ label: 'Yes' }, { label: 'No' }] })
/** The thread as the server has it at `min`: the newest question that waits is its own, the others it keeps open. It goes on naming its own once he answered it. */
function served(min: number, asked: readonly Q[], picked: ReadonlySet<Q>, says: number, keeps: boolean): OrgThread {
  // Once the agent said something else the thread waits on none as its own: each that is left is kept open.
  const left = asked.filter((q) => !picked.has(q)), own = keeps && says ? undefined : left.at(-1), last = [...picked].at(-1)
  const replies = asked.map((q, i) => ({ ...put(q, i + 1), ...(picked.has(q) ? { acted: { how: 'choice', pick: { label: 'No' }, at: at(min) } } : q === own ? {} : { keptOpen: at(i + 1), undecided: true }) }))
  const news = Array.from({ length: says }, (_, i) => ({ id: `rp-says-${i}`, name: `s${i}`, kind: 'update', at: at(20 + i), text: `Row ${i} is done.` }))
  return {
    id: 'th-1', title: 'The rose bed', createdAt: at(0), updatedAt: at(min), state: own ? 'needs' : 'working', reply: says ? `Row ${says - 1} is done.` : 'The bed is weeded.', replyAt: says ? at(20 + says - 1) : at(1),
    askId: own ?? last,
    ...(own ? { ask: `What of ${own}?`, needsAt: at(asked.indexOf(own) + 1), options: [{ id: '1', label: 'Yes' }, { id: '2', label: 'No' }] } : {}),
    messages: [{ id: 'm1', at: at(0), text: 'How is the bed?', replies: [...replies, ...news] }],
  } as unknown as OrgThread
}
const orders = <T,>(of: readonly T[]): T[][] => (of.length ? of.flatMap((x) => orders(of.filter((y) => y !== x)).map((rest) => [x, ...rest])) : [[]])

describe('three questions he answers one after another', () => {
  for (const pace of ['the agent answers each before the next', 'the agent answers after the last'] as const) for (const live of [true, false]) for (const keeps of [true, false]) {
    it(`each keeps his pick: ${pace}, ${live ? 'the questions come as he looks' : 'the card drawn with all three'}, ${keeps ? 'the ones left kept open by what it says' : 'it asks on'}`, () => {
      const lost: string[] = []
      for (const order of orders(QS)) {
        let min = 10, says = 0, m: AckStays = NO_STAYS, seats: ReadonlyMap<string, Seated> = new Map(), rows: OrgThread[] = [], boxed: Q | undefined
        const picked = new Set<Q>()
        const reads = (asked: readonly Q[]) => {
          const row = served(++min, asked, picked, says, keeps)
          rows = seatRows([row], seats)!
          seats = new Map([['/th-1', { row, drawn: rows[0]!, seats: seatsIn(rows[0]!, seats.get('/th-1')?.seats) }]])
          m = settleStays(m, rows, new Set(['th-1']), true)
        }
        const look = (when: string) => {
          const d = drawStays(rows, m)![0]!, beside = besideBox(d, true).map(({ r }) => r)
          for (const q of picked) {
            const r = beside.find((x) => x.askId === q)
            if (!(r ? gaveTo(d, r)?.acted?.pick?.label === 'No' : q === boxed)) lost.push(`${order.join(', ')}: ${q} ${when}${r ? ', asks again' : ', not in its place'}`)
          }
        }
        for (let n = live ? 1 : QS.length; n <= QS.length; n++) reads(QS.slice(0, n))
        for (const q of order) {
          const row = heldAsAsked(drawStays(rows, m)![0]!)
          if (!isBoxless(row) && asAsked(row).askId === q) boxed = q
          m = stayChose(m, row, Date.parse(at(min)), 'Chose No', picked.size + 1 < QS.length, 'No')
          picked.add(q)
          reads(QS); look(`as he picks ${q}`)
          if (pace.startsWith('the agent answers each')) { says++; reads(QS); look(`once the agent answers on ${q}`) }
        }
        for (let i = 0; i < 3; i++) { says++; reads(QS); look(`once the agent said ${i + 1} more`) }
      }
      expect([...new Set(lost)]).toEqual([])
    })
  }
})

// By conversation draws a card greyed whole by a pick as it stood at that press, where a list draws it as the thread is now.
describe('another option of each question is his to press while the agent has written nothing since', () => {
  for (const order of orders(QS)) it(`in a list and by conversation alike: ${order.join(', ')}`, () => {
    let min = 10, m: AckStays = NO_STAYS, seats: ReadonlyMap<string, Seated> = new Map(), rows: OrgThread[] = []
    const picked = new Map<Q, number>()
    const reads = () => {
      const t = served(++min, QS, new Set(picked.keys()), 0, false), [his] = t.messages as unknown as Array<{ replies: Row[] }>
      for (const x of his!.replies) if (picked.has(x.askId as Q)) x.acted = { ...x.acted, at: at(picked.get(x.askId as Q)!) }
      const row = { ...t, messages: [...t.messages, ...[...picked].map(([q, when]) => ({ id: `his-${q}`, at: at(when), text: 'No', answers: { ask_id: q } }))] } as unknown as OrgThread
      rows = seatRows([row], seats)!
      seats = new Map([['/th-1', { row, drawn: rows[0]!, seats: seatsIn(rows[0]!, seats.get('/th-1')?.seats) }]])
      m = settleStays(m, rows, new Set(['th-1']), true)
    }
    reads()
    for (const q of order) {
      const row = heldAsAsked(drawStays(rows, m)![0]!)
      m = stayChose(m, row, Date.parse(at(min)), 'Chose No', picked.size + 1 < QS.length, 'No')
      picked.set(q, min)
      reads()
    }
    const list = drawStays(rows, m)![0]!, conversation = withRepicks(m.stays.get('th-1')!.row, list)
    expect(m.stays.get('th-1')!.whole).toBe(true)
    for (const [where, t] of [['in a list', list], ['by conversation', conversation]] as const) for (const q of QS) {
      const box = { re: 'm1', replies: [`r-${q}`] }
      expect(pickPlaceOn(t, askedAs(t, put(q, QS.indexOf(q) + 1) as never, 'm1')), `${q} ${where}`).toEqual(box)
      const beside = besideBox(t, true).find(({ r }) => r.askId === q)
      if (beside) expect(gaveTo(t, beside.r)?.acted?.pick?.label, `his pick on ${q} ${where}`).toBe('No')
    }
  })
})
