/**
 * A whole minute draws only the cards it changes (2026-12-28, the user's list of 42 cards: at each minute half of them or more
 * drew, the reply field in each with it, about a second of the page), and every card still says what a list drawn new at that
 * minute says: its age, its group, what is late, a snooze that ended (web/src/components/org/card-clock.tsx, card-late.tsx).
 *
 * The page is helpers/threads-pane-rig.ts, its clock turned by the cases. The other ways a card draws: thread-pane-one-card-draws.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { OrgThread } from '../../web/src/api/org-threads'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { flags, api, minute, NODE, NOW, at, OWNER, CROPS, cardsDrawn, listDraws, rig, ALL_OPEN, Pane, atRest, emit, replyOn, mountPane, mountNew, byTestId, cardOf, SWITCHES, applyApprovalEvent, makeTaskRowsForTests } from './helpers/threads-pane-rig'

const { clockRulesWorked } = await import('../../web/src/components/org/card-clock')

/** The same numbers at every run, 0 to 1. */
function numbers(seed: number): () => number {
  let s = seed
  return () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648 }
}
/** Thread n of a list as full as a busy node's: 20 to 60 messages over two days, each answered, 14 of 45 with a task, 11 changed within the hour. */
function fullThread(n: number, next: () => number, ago: (min: number) => string): OrgThread {
  const id = `th-garden${String(n).padStart(4, '0')}`, crop = CROPS[n % CROPS.length]
  const newest = n % 4 === 0 ? 2 + next() * 56 : 70 + next() * 1400
  const ages = Array.from({ length: 20 + Math.floor(next() * 41) }, () => newest + 1 + next() * (2880 - newest)).sort((a, b) => b - a)
  ages[ages.length - 1] = newest + 3
  const messages = ages.map((age, i) => {
    const last = i === ages.length - 1, answered = last ? newest : age - Math.min(1, age / 2)
    return { id: `tm-garden${n}x${i}`, at: ago(age), text: `Question ${i} on the ${crop} bed ${n}?`, via: 'chat', answer: { text: `Answer ${i} on the ${crop} bed ${n}.`, at: ago(answered), ...(last ? {} : { readAt: ago(answered / 2 + newest / 2) }) } }
  })
  return {
    id, title: `Water the ${crop} bed ${n}`, titled: true, state: n % 5 === 0 ? 'needs' : n % 5 === 1 ? 'working' : 'answered', createdAt: ago(2900), updatedAt: ago(newest),
    ...(n % 3 === 1 && n < 42 ? { tasks: [`task-bed-${String(n).padStart(4, '0')}`] } : {}), reply: `The ${crop} bed ${n} gets two litres a day.`, replyIs: 'reply', replyAt: ago(newest), messages,
  } as unknown as OrgThread
}

for (const [label, set] of SWITCHES) {
  describe(`the minute turns (${label})`, () => {
    beforeEach(() => set())

    // 2026-12-28, the user's own list after that: 21 and more of 42 cards still drew at each whole minute. Its threads hold
    // dozens of messages each, whose times pass some half hour nearly every minute, and tasks written all the time.
    describe('threads as full as his', () => {
      const MIN = 60_000, HOUR = 60
      const noon = (() => { const d = new Date(NOW); d.setHours(12, 0, 1, 0); return d.getTime() })()
      const ago = (min: number) => new Date(noon - min * MIN).toISOString()
      beforeEach(() => {
        vi.setSystemTime(noon)
        rig.clock = noon
        const next = numbers(7)
        // With every experiment on each card is several times the work to mount, and half of them say the same.
        api.list = Array.from({ length: flags.threads_light_card ? 23 : 45 }, (_, i) => fullThread(i + 1, next, ago))
        const row = (id: string) => ({ id, title: `Bed work ${id.slice(-4)}`, status: 'in_progress', phase: 'IN_PROGRESS', session_ids: [], updated_at: ago(next() * HOUR), user_status: { state: next() < 0.5 ? 'waiting' : 'working', at: ago(next() * HOUR) } })
        rig.store = makeTaskRowsForTests([{ ...row(NODE), ...OWNER }, ...(api.list as OrgThread[]).flatMap((t) => (t.tasks ?? []).map(row))] as never, false, null)
      })
      const turn = async (ms: number) => { rig.clock = noon + ms; vi.setSystemTime(rig.clock); await act(async () => { minute.at = rig.clock; for (const cb of [...minute.told]) cb(); rig.root!.render(createElement(Pane)) }); await atRest() }

      /** A card as drawn, less the ages that draw themselves. */
      const drawnAs = (id: string): string => {
        const copy = cardOf(id)?.cloneNode(true) as HTMLElement | undefined
        for (const el of copy?.querySelectorAll('[data-testid="org-thread-time"]') ?? []) el.textContent = ''
        return copy?.outerHTML ?? ''
      }
      const ageOf = (id: string) => byTestId(cardOf(id), 'org-thread-time')?.textContent ?? ''

      it('a minute draws a card only when what it says besides its age changed, and every age still moves', async () => {
        const first = await mountPane()
        expect(first.length).toBeGreaterThan(20)
        let ages = 0
        for (let m = 1; m <= 4; m++) {
          const was = new Map(first.map((id) => [id, [drawnAs(id), ageOf(id)] as const]))
          await turn(m * MIN)
          const drawn = cardsDrawn()
          expect(drawn.filter((id) => drawnAs(id) === was.get(id)?.[0]), `minute ${m}: cards drawn with nothing new on them`).toEqual([])
          expect(drawn.length, `minute ${m}: cards drawn`).toBeLessThanOrEqual(3)
          ages += first.filter((id) => ageOf(id) !== was.get(id)![1]).length
        }
        // Not green with a clock that stands still. (The lighter card's head says no age.)
        if (!flags.threads_light_card) expect(ages, 'ages that moved in four minutes').toBeGreaterThan(20)
      })

      /** What the page says of every card: its words, its group and its marks, in the order drawn. */
      const says = () => [...rig.host.querySelectorAll('[data-testid="org-thread"], [data-testid="org-thread-folded"]')].map((el) => [el.getAttribute('data-thread-id'), el.getAttribute('data-group'), el.getAttribute('data-snoozed'), el.textContent].join(' | '))
      /** Each time in turn: the list as it kept its cards says what a list drawn new at that time says. */
      const sameAsNew = async (mins: readonly number[]) => {
        await mountNew()
        for (const min of mins) {
          await turn(min * MIN)
          const kept = says()
          await mountNew()
          expect(kept, `${min} minutes on`).toEqual(says())
        }
      }

      /** Each limit the clock passes on a card, five and a half minutes from now: the thread, and the task it reads. */
      const LIMITS: Record<string, { over: Record<string, unknown>; task?: Record<string, unknown>; shows?: RegExp; /** The lighter card says it already before: only what a stale card says besides is wrong there. */ stands?: true }> = {
        'its snooze ends': { over: { state: 'needs', snoozed: { until: ago(-5.5), at: ago(1), by: 'human' } } },
        'it was closed a day ago': { over: { state: 'answered', closed: { at: ago(24 * HOUR - 5.5), by: 'human' } } },
        'its time in Pending triage ends': { over: { state: 'working', tasks: [], reply: undefined, replyAt: undefined, forNow: ago(24.5), messages: [{ id: 'tm-triage', at: ago(24.5), text: 'And the pots?', via: 'chat' }] } },
        'its reply is an hour late': { over: { state: 'working', tasks: [], reply: undefined, replyAt: undefined, updatedAt: ago(54.5), messages: [{ id: 'tm-late', at: ago(54.5), text: 'And the hoses?', via: 'chat' }] } },
        'its ask is quiet for a day': { over: { state: 'needs', tasks: [], updatedAt: ago(24.5 * HOUR - 5.5), messages: [{ id: 'tm-quiet', at: ago(24.5 * HOUR - 4.5), text: 'Which hose?', via: 'chat', answer: { text: 'The green one or the red one?', at: ago(24.5 * HOUR - 5.5) } }] } },
        'its task is due in less than a day': { over: { state: 'needs', tasks: ['task-bed-0004'], updatedAt: ago(8 * HOUR), messages: [{ id: 'tm-due', at: ago(8 * HOUR + 1), text: 'Which seeds?', via: 'chat', answer: { text: 'Beans or peas?', at: ago(8 * HOUR) } }] }, task: { id: 'task-bed-0004', due_date: ago(-(23.5 * HOUR + 5.5)) } },
        'the question it handed on is an hour late': { over: { state: 'working', tasks: ['task-bed-0004'], updatedAt: ago(54.5), messages: [{ id: 'tm-handed', at: ago(200), text: 'Who cuts the hedge?', via: 'chat', answer: { text: 'Asked the hedge task.', at: ago(199), interim: true, handedTo: ['task-bed-0004'] } }] }, task: { id: 'task-bed-0004', user_status: { state: 'waiting', at: ago(54.5) } } },
        'a message joined by its time alone is let go after a day': { over: { state: 'answered', replyAt: ago(25 * HOUR), updatedAt: ago(25 * HOUR), messages: [{ id: 'tm-first', at: ago(26 * HOUR), text: 'How deep a hole?', via: 'chat', answer: { text: 'A hand deep.', at: ago(25 * HOUR) } }, { id: 'tm-joined', at: ago(24 * HOUR - 5.5), text: 'And how wide a hole?', via: 'chat', joined: 'recent' }] }, shows: /And how wide a hole\?|Conversation \u00b7 2 messages/ },
        'such a message of a thread from a task below': { over: { state: 'answered', replyAt: ago(25 * HOUR), updatedAt: ago(25 * HOUR), owner: { task_id: 'task-bed-0004', title: 'Hedge work' }, messages: [{ id: 'tm-first', at: ago(26 * HOUR), text: 'How deep a hole?', via: 'chat', answer: { text: 'A hand deep.', at: ago(25 * HOUR) } }, { id: 'tm-joined', at: ago(24 * HOUR - 5.5), text: 'And how wide a hole?', via: 'chat', joined: 'recent' }] }, task: { id: 'task-bed-0004', parent_task_id: NODE }, shows: /And how wide a hole\?|Conversation \u00b7 2 messages/ },
        'the snooze of a thread from a task below ends': { over: { state: 'needs', owner: { task_id: 'task-bed-0004', title: 'Hedge work' }, snoozed: { until: ago(-5.5), at: ago(1), by: 'human' } }, task: { id: 'task-bed-0004', parent_task_id: NODE } },
        'such a message of a thread from a task below that holds its ask': { over: { state: 'needs', owner: { task_id: 'task-bed-0004', title: 'Hedge work' }, ask: 'Hazel or bamboo?', reply: 'Hazel or bamboo?', heldAsk: { id: 'ask-hedge', ask: 'Hazel or bamboo?', reply: 'The stakes are in.', was: 'answered' }, replyAt: ago(25 * HOUR), updatedAt: ago(25 * HOUR), messages: [{ id: 'tm-first', at: ago(26 * HOUR), text: 'How deep a hole?', via: 'chat', answer: { text: 'A hand deep.', at: ago(25 * HOUR) } }, { id: 'tm-joined', at: ago(24 * HOUR - 5.5), text: 'And how wide a hole?', via: 'chat', joined: 'recent' }] }, task: { id: 'task-bed-0004', parent_task_id: NODE }, stands: true },
      }
      const moved = (x: unknown, by: number): unknown => (typeof x === 'string' && /^\d{4}-\d\d-\d\dT/.test(x) ? new Date(Date.parse(x) + by * MIN).toISOString()
        : Array.isArray(x) ? x.map((y) => moved(y, by)) : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, moved(v, by)])) : x)
      /** `t` with the limit `what`, passing `by` minutes later than the table says, and with a task of its own. */
      const limited = (t: OrgThread, what: string, by = 0): OrgThread => {
        const { over, task } = LIMITS[what]!, n = t.id.slice(-4), id = `task-limit-${n}`
        if (task) rig.store!.latest = [...rig.store!.latest, { title: `Hedge work ${n}`, status: 'in_progress', phase: 'IN_PROGRESS', session_ids: [], ...(moved(task, by) as object), id } as never]
        // A row says `undefined` for what its card has none of: JSON drops such a key, and the full thread's own reply would stand there, unread.
        const none = Object.fromEntries(Object.entries(over).filter(([, v]) => v === undefined))
        return { ...t, ...none, ...JSON.parse(JSON.stringify(moved(over, by)).replaceAll('task-bed-0004', id).replace(/"id":"tm-(\w+)"/g, `"id":"tm-$1-${n}"`)) as object } as OrgThread
      }

      /** The first `n` of them with their last messages alone: a case about a limit mounts its list again and again. */
      const slim = (n: number): OrgThread[] => (api.list as OrgThread[]).slice(0, n).map((t) => ({ ...t, messages: t.messages.slice(-2) }) as OrgThread)

      it('each limit the clock passes on a card is on it in that minute, as on a list drawn new', async () => {
        rig.foldMemory = ALL_OPEN
        const what = Object.keys(LIMITS), of = slim(2 * what.length).filter((_, i) => i % 2 === 1)
        api.list = [...of.map((t, i) => limited(t, what[i]!)), ...slim(8).filter((_, i) => i % 2 === 0)]
        await mountPane()
        await turn(4 * MIN)
        const before = says()
        cardsDrawn()
        await turn(6 * MIN)
        const kept = says(), drawn = cardsDrawn()
        // Not green with a limit no card reads: each of these cards says something else after its own.
        const line = (list: string[], id: string) => list.find((x) => x.startsWith(id))?.replace(/\d+[mh] ago/g, '')
        expect(of.map((t, i) => ((line(before, t.id) && line(before, t.id) !== line(kept, t.id)) || (flags.threads_light_card && LIMITS[what[i]!]!.stands) ? '' : what[i])).filter(Boolean), 'limits that changed nothing on their card').toEqual([])
        for (const [i, w] of what.entries()) {
          const { shows } = LIMITS[w]!, id = of[i]!.id
          if (shows) expect([before, kept].map((list) => shows.test(line(list, id) ?? '')), `${w}: his message before it and after`).toEqual([false, true])
        }
        expect(drawn.filter((id) => !of.some((t) => t.id === id)), 'cards drawn with no limit passed').toEqual([])
        await mountNew()
        expect(kept).toEqual(says())
      })

      it('limits of every kind at times of every kind, details open: at each time the list says what one drawn new says', async () => {
        rig.foldMemory = ALL_OPEN
        const next = numbers(11), what = Object.keys(LIMITS)
        api.list = slim(10).map((t, i) => (i % 5 ? limited(t, what[i % what.length]!, Math.floor(next() * 60)) : t))
        await mountPane()
        for (const k of [...rig.host.querySelectorAll('[data-testid="org-thread-details-key"]')].slice(0, 4)) await act(async () => { (k as HTMLElement).click() })
        await sameAsNew([...Array.from({ length: 3 }, () => Math.floor(next() * 70)).sort((x, y) => x - y), 11 * HOUR, 26 * HOUR])
      })

      it('what the rules say of a card is worked out once a minute, however often the list draws in it', async () => {
        api.list = slim(20)
        const cards = (await mountPane()).length
        expect(cards).toBeGreaterThan(10)
        const worked: number[] = [], drawn: number[] = []
        for (const s of [60, 61, 62, 63, 120, 121, 122, 180, 181]) {
          const was = clockRulesWorked()
          listDraws()
          await turn(s * 1_000)
          drawn.push(listDraws())
          worked.push(clockRulesWorked() - was)
        }
        // Not green with a list that never drew.
        expect(Math.min(...drawn), 'draws of the list at each reading').toBeGreaterThan(0)
        const [first, ...rest] = worked
        // The first minute asks for the time each card was drawn at too; a card drawn since asks for its own.
        const all = `(${cards} cards, worked out at each reading: ${worked.join(', ')})`
        expect(first, `the first minute ${all}`).toBeLessThanOrEqual(2 * cards)
        expect([rest[3], rest[6]].filter((n) => n! > cards + 2), `each next minute: once a card ${all}`).toEqual([])
        expect([0, 1, 2, 4, 5, 7].map((k) => rest[k]), `again in the same minute ${all}`).toEqual([0, 0, 0, 0, 0, 0])
      })

      it('what is late on a card moves its age, on a lighter one whose answer waits behind its key too', async () => {
        const H = 60, asks = (n: number, at: string, text: string) => ({ id: `rp-0000000000a${n}`, name: `A${n}`, at, filedAt: at, kind: 'ask', text, from: 'answer', placed: true })
        const hinge = { id: 'tm-0000000000b1', at: ago(47 * H), text: 'Is the hinge on?', asks: 'Is the hinge on?', via: 'chat', req: 1, round: 'A' }
        /** His to decide before and after, so its card stays in its group and he sees the answer come. */
        const gateWith = (since: string, ...replies: Array<ReturnType<typeof asks>>) => ({ id: 'th-0000000000c1', title: 'Garden gate', titled: true, state: 'needs', createdAt: ago(47 * H), updatedAt: since, reply: replies.at(-1)!.text, replyIs: 'reply', replyAt: since, messages: [{ ...hinge, replies }] })
        const first = asks(1, ago(46 * H), 'The green one or the red one?'), gate = gateWith(first.at, first)
        api.list = [gate, ...slim(3)]
        rig.foldMemory = ALL_OPEN
        const proto = (window as unknown as { Element: { prototype: Record<string, unknown> } }).Element.prototype, { getClientRects, getBoundingClientRect } = proto
        const box = { x: 0, y: 0, top: 0, left: 0, right: 300, bottom: 200, width: 300, height: 200 }
        // He has the card in sight: the page in view, and its boxes somewhere.
        Object.assign(proto, { getClientRects: () => [box], getBoundingClientRect: () => box })
        Object.assign(window, { innerWidth: 300, innerHeight: 200 })
        Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
        try {
          await mountPane()
          const late = () => byTestId(cardOf(gate.id), 'org-thread-overdue')?.textContent ?? ''
          expect(late()).toContain('1d ago')
          await turn(10 * MIN)
          // The look that ships has no such key.
          if (flags.threads_light_card) {
            api.list = [gateWith(ago(-10), first, asks(2, ago(-10), 'Or the blue one?')), ...api.list.slice(1)]
            await emit('org-threads:changed', { taskId: NODE })
            await atRest()
            expect(cardOf(gate.id).textContent, 'its answer waits').toContain('1 new')
          }
          expect(late(), 'ten minutes on').toContain('1d ago')
          await turn(2 * H * MIN)
          if (flags.threads_light_card) expect(cardOf(gate.id).textContent, 'its answer still waits').toContain('1 new')
          expect(late(), 'two hours on').toContain('2d ago')
        } finally {
          Object.assign(proto, { getClientRects, getBoundingClientRect })
          Reflect.deleteProperty(document, 'visibilityState')
        }
      })

      it('an approval waits: another thread\'s update draws that thread\'s card and the one that shows the approval, no other', async () => {
        api.list = slim(16)
        const first = await mountPane()
        const [holds, target] = ['th-garden0004', 'th-garden0002']
        await act(async () => { applyApprovalEvent({ id: 'ap-hose', what: 'Open the main tap', digest: 'd', mode: 'click', requester: { host: 'shed', taskId: 'task-bed-0004' }, createdAt: ago(1), expiresAt: ago(-60), status: 'pending' } as never) })
        await atRest()
        expect(first).toContain(holds)
        expect(cardOf(holds).textContent).toContain('Open the main tap')
        cardsDrawn()
        replyOn(target, 'The bed is mulched and watered.')
        await emit('org-threads:changed', { taskId: NODE })
        await atRest()
        expect(cardsDrawn().filter((id) => id !== holds)).toEqual([target])
        // A newer thread takes the task that asks: the approval goes with it, off the card that showed it.
        api.list = (api.list as OrgThread[]).map((t) => (t.id === target ? { ...t, tasks: ['task-bed-0004'], updatedAt: new Date(Date.now() + 1_000).toISOString() } as OrgThread : t))
        await emit('org-threads:changed', { taskId: NODE })
        await atRest()
        expect(cardOf(holds).textContent).not.toContain('Open the main tap')
        expect(cardOf(target).textContent).toContain('Open the main tap')
      })
    })

    // The same day: each whole minute drew every card of the list, though most of them said "3h ago" before and after.
    describe('the clock moves and nothing else', () => {
      const MIN = 60_000
      const agesFor = (n: number): number => (n <= 3 ? n * 5 : n === 4 ? 23 * 60 + 58 : n === 5 ? 28 : n === 6 ? 179 : 195 + n * 60)
      /** Noon, so no minute of a case turns the day. */
      const noon = (() => { const d = new Date(NOW); d.setHours(12, 0, 1, 0); return d.getTime() })()
      beforeEach(() => {
        vi.setSystemTime(noon)
        rig.clock = noon
        const ago = (min: number) => new Date(noon - min * MIN).toISOString()
        api.list = (api.list as OrgThread[]).map((t) => {
          const age = agesFor(Number(t.id.slice(-4)))
          return { ...t, createdAt: ago(age + 3 * 1440), updatedAt: ago(age), replyAt: ago(age), messages: t.messages.map((m) => ({ ...m, at: ago(age + 2 * 1440), answer: { ...m.answer!, at: ago(age) } })) } as OrgThread
        })
      })
      const turn = async (ms: number) => { rig.clock = noon + ms; vi.setSystemTime(rig.clock); await act(async () => { minute.at = rig.clock; for (const cb of [...minute.told]) cb(); rig.root!.render(createElement(Pane)) }); await atRest() }

      it('a minute draws only the cards whose age it moves', async () => {
        const first = await mountPane()
        expect(first.length).toBeGreaterThan(20)
        const was = rig.host.textContent
        await turn(MIN)
        const drawn = cardsDrawn()
        expect(drawn.filter((id) => !['0001', '0002', '0003', '0005', '0006'].includes(id.slice(-4))), 'cards whose words the minute did not move').toEqual([])
        // Not green with a clock that stands still: an age draws itself (card-clock.tsx Ago), its card drawn or not. The lighter card's head says none, its lines do.
        expect(rig.host.textContent, 'the list says its new ages').not.toBe(was)
        if (!flags.threads_light_card) expect(['0002', '0003'].map((n) => byTestId(cardOf(`th-garden${n}`), 'org-thread-time')?.textContent), 'a card of the last hour says its new age').toEqual(['updated 11m ago', 'updated 16m ago'])
      })

      it('every card says what a list drawn new at that time says', async () => {
        // The limits too: a late reply (30 minutes, an hour), an ask gone quiet (a day and a half hour), the day's turn.
        api.list = api.list.slice(0, 12)
        await mountPane()
        for (const min of [1, 2, 3, 31, 62, 24 * 60, 24 * 60 + 40, 9 * 1440]) {
          await turn(min * MIN)
          const kept = rig.host.textContent
          await mountNew()
          expect(kept, `${min} minutes on`).toBe(rig.host.textContent)
        }
      })
    })
  })
}
