/**
 * One thread's update draws that thread's card, never the other cards of the Threads pane
 * (2026-12-16: typing lagged in a full-screen panel whose Threads pane held about 60 threads).
 * Measured: every reply an agent filed on ONE thread drew all 49 cards of the
 * pane in one commit (2,420 components, long tasks of 200 to 550 ms), and keys typed meanwhile
 * stalled. Each read built new objects for unchanged threads, and the list handed every card a
 * new clock, a new list, a new state and a new fold place on every update.
 *
 * Mounted with real React on a DOM: the pane's list (OrgThreads, place chat-pane, beside the chat)
 * over the node's store (useOrgThreads), 36 made-up threads, with the switches off and with every
 * experiment on. Then one thread's update arrives the way the page learns of it, and the cards
 * drawn are counted by thread (render-count.ts countRenderOf 'ThreadCard'). Invented garden data.
 */
import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import type { OrgThread } from '../../web/src/api/org-threads'
import { EXPERIMENTAL_FEATURES } from '../../src/core/experimental'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { flags, api, NODE, at, OWNER, counts, cardsDrawn, listDraws, rig, Pane, atRest, emit, through, replyOn, mountPane, taskOf, byTestId, cardOf, fire, typeIn, SWITCHES, exchangesWorkedOut, makeTaskRowsForTests, OrgThreads, useOrgThreads, realApi } from './helpers/threads-pane-rig'

/**
 * Every way the page learns of one thread's change. The events are the hook's own (each useEvent
 * of useOrgThreads.ts, read from its source below); the rest are his actions on the card and the
 * node's own task replaced by a status write (its thread counts move with every reply).
 */
const WAYS: Record<string, (target: string) => Promise<void>> = {
  'org-threads:changed': async (t) => { replyOn(t, 'The bed is mulched and watered.'); await emit('org-threads:changed', { taskId: NODE }) },
  'org-threads:queued': async (t) => { await emit('org-threads:queued', { taskId: NODE, queued: { [t]: { 'sess-garden-1': [`tm-garden${t.slice(-4)}`] } } }) },
  'task:updated': async (t) => { replyOn(t, 'The trellis is tied.'); await emit('task:updated', { task: { id: taskOf(t), title: 'Tie the trellis', status: 'in_progress' } }) },
  'task:completed': async (t) => { replyOn(t, 'The compost is turned.'); await emit('task:completed', { task: { id: taskOf(t), title: 'Turn the compost' } }) },
  'task:deleted': async (t) => { replyOn(t, 'The old pots are gone.'); await emit('task:deleted', { taskId: taskOf(t) }) },
  '_ws:reconnected': async (t) => { replyOn(t, 'Seedlings are hardened off.'); await emit('_ws:reconnected', {}) },
  'a status write of the node\'s own task': async (t) => {
    replyOn(t, 'Slug traps are set.')
    rig.owner = { ...rig.owner, updated_at: new Date().toISOString(), user_status: { threads: { needs: 13, answered: 34 } } }
    await emit('org-threads:changed', { taskId: NODE })
    await act(async () => { rig.root!.render(createElement(Pane)) })
  },
  'his Acknowledge': async (t) => {
    const card = cardOf(t)
    const ack = [...card.querySelectorAll('button[data-testid]')].find((b) => /ack/i.test(b.getAttribute('data-testid')!) && !/undo/i.test(b.getAttribute('data-testid')!))
    expect(ack, 'the card has an Acknowledge').toBeTruthy()
    await fire(ack!, 'click')
  },
  'his Snooze': (t) => through(() => rig.state!.update(t, { snooze: new Date(Date.now() + 86_400_000).toISOString() })),
  // His Follow up as the page hears it once it went (useLeaveCard.ts words: state.heard). The send itself
  // cannot be pressed in this DOM (the chat input's editor takes no typed words here: its Send never
  // went, so a press-only case drew nothing and proved nothing); the browser specs press it for real.
  'his Follow up heard': async (t) => {
    await act(async () => { rig.state!.heard(t, undefined, 'Use the rain barrel first.') })
  },
  'the first character typed in a card\'s field': async (t) => {
    // The lighter card's field opens from its key (threads_light_card).
    const opens = byTestId(cardOf(t), 'org-thread-reply-key')
    if (opens) await act(async () => { opens.click() })
    const field = byTestId(cardOf(t), 'org-thread-follow-input') ?? byTestId(cardOf(t), 'org-thread-box-follow-input')
    expect(field, 'the card has a Follow up field').toBeTruthy()
    const input = (field!.matches('textarea, input, [contenteditable]') ? field : field!.querySelector('textarea, input, [contenteditable]')) as HTMLElement
    await typeIn(input, 'W')
  },
}

/** The ways that change no thread: the card's own field draws, the card itself need not; the queue's list draws no card with nothing being written (below). */
const KEYS_ONLY = new Set(['the first character typed in a card\'s field', 'org-threads:queued'])

describe('a card keeps what it drew only by rules that cover it', () => {
  it('every prop of ThreadItem has its rule (thread-item-same.ts ITEM_PROPS), and the list hands its cards the memoized item', async () => {
    const src = fs.readFileSync(path.join(__dirname, '../../web/src/components/org/OrgThreads.tsx'), 'utf8')
    const sig = /export function ThreadItem\(\{([^}]*)\}/.exec(src)![1]!
    const props = sig.split(',').map((x) => x.split(/[=:]/)[0]!.trim()).filter(Boolean).sort()
    const { ITEM_PROPS } = await import('../../web/src/components/org/thread-item-same')
    expect(Object.keys(ITEM_PROPS).sort()).toEqual(props)
    // The list's cards: the memoized item, handed the cards' state (cards-state.ts), never the list's own.
    const list = src.slice(src.indexOf('function OrgThreadsCards('))
    expect(list).toMatch(/<ListThreadItem key=\{t\.id\}[^>]*state=\{cardsState\}/)
    expect(list).not.toMatch(/<ThreadItem /)
  })

  it('a card reads the whole list only where its rule looks (follows, its parent line, its approvals)', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../web/src/components/org/OrgThreads.tsx'), 'utf8')
    const body = src.slice(src.indexOf('function ThreadCard('), src.indexOf('function ThreadSoon('))
    // Comments and the words of strings left out: each line that names the list itself.
    const code = body.split('\n').map((l) => l.replace(/\{\/\*.*?\*\/\}/g, '').replace(/\/\/.*$/, '').replace(/(['`"]).*?\1/g, ''))
    const reads = code.filter((l) => /(?<![\w.])all(?![\w:])/.test(l)).map((l) => l.trim().slice(0, 70))
    // Its signature, then exactly the readers below, the parent line's rule asked three times (whether the card has one, the line, and the menu of the lighter card): a new one needs its rule in thread-item-same.ts.
    expect(reads.length, reads.join(' | ')).toBe(7)
    // The lighter card's details, which hold that same parent line.
    expect(body).toMatch(/<LightDetails [^>]*all=\{all\}/)
    expect(body).toMatch(/all\.find\(\(x\) => x\.id === t\.follows\)/)
    expect(body).toMatch(/useParentLine\(t, all\)/)
    expect(body).toMatch(/useParentTool\(t, all, owner\?\.id\)/)
    expect(body).toMatch(/<ThreadParentLine t=\{t\} all=\{all\}/)
    expect(body).toMatch(/<ThreadApprovals t=\{t\} all=\{all\}/)
  })
})

describe('a node whose first read has not come', () => {
  it('lists null (not read yet, never an empty list) until the read comes, then draws each card once', async () => {
    let open!: () => void
    api.hold = new Promise<void>((r) => { open = r })
    await act(async () => { rig.root!.render(createElement(Pane)) })
    await atRest(10, 3)
    expect(rig.state!.threads, 'no list before the first read').toBeNull()
    expect(rig.host.querySelector('[data-testid="org-thread"]')).toBeNull()
    expect(cardsDrawn()).toEqual([])
    await act(async () => { open() })
    await atRest()
    expect(rig.state!.threads!.length).toBe(api.list.length)
    const c = counts()
    const draws = Object.entries(c).filter(([k]) => k.startsWith('ThreadCard@'))
    expect(draws.length, 'the pane draws most of its cards').toBeGreaterThan(20)
    expect(draws.filter(([, n]) => n !== 1), 'cards drawn more than once by the first read').toEqual([])
    cardsDrawn()
    // A read after it with nothing changed keeps the list, so no card draws again.
    const before = rig.state!.threads
    await emit('_ws:reconnected', {})
    await atRest()
    expect(rig.state!.threads).toBe(before)
    expect(cardsDrawn()).toEqual([])
  })
})

describe('the ways an update arrives are enumerated from the hook', () => {
  it('every event useOrgThreads listens to has its way above', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../web/src/components/org/useOrgThreads.ts'), 'utf8')
    const events = [...src.matchAll(/useEvent\('([^']+)'/g)].map((m) => m[1]!)
    expect(events.length).toBeGreaterThan(4)
    expect(events.filter((e) => !(e in WAYS))).toEqual([])
  })
})

/** Two questions of his on one thread, the queue of its session, and the words that session writes. */
const asks = (() => {
  const A = 'th-garden0007', SID = 'sess-garden-1', FIRST = 'tm-garden-q1', SECOND = 'tm-garden-q2'
  const queue = (...ids: string[]) => emit('org-threads:queued', { taskId: NODE, queued: ids.length ? { [A]: { [SID]: ids } } : {} })
  /** Two questions of his on thread A with no answer yet, the pane at rest beside the stream of its session, on `panes` surfaces. */
  async function mountAsked(panes = 1) {
    const { CardStreamContext, LiveStore } = await import('../../web/src/components/org/card-stream')
    const ask = (id: string, minute: number, text: string) => ({ id, at: at(minute), text, via: 'chat' })
    api.list = (api.list as OrgThread[]).map((t) => (t.id === A ? { ...t, state: 'working', messages: [ask(FIRST, 9, 'How deep is the mulch?'), ask(SECOND, 8, 'And the path beside it?')] } as OrgThread : t))
    const store = new LiveStore(), stream = { sid: SID, store }
    await act(async () => { rig.root!.render(createElement(CardStreamContext.Provider, { value: stream }, ...Array.from({ length: panes }, (_, key) => createElement('div', { key, 'data-pane': key }, createElement(Pane))))) })
    await atRest()
    const write = (words: string) => act(async () => { store.put(new Map([[A, { thread: A, words, writing: true }]])) })
    return { write, begin: () => store.begin(Date.now()) }
  }
  /** The entries of A that hold the words being written, by the message each is of. */
  const wordsAt = (pane = 0) => [...rig.host.querySelectorAll(`[data-pane="${pane}"] [data-thread-id="${A}"] [data-testid="org-thread-live"]`)].map((w) => w.closest('[data-testid="org-thread-entry"]')?.getAttribute('data-entry') ?? 'no entry')
  return { A, SID, FIRST, SECOND, queue, mountAsked, wordsAt }
})()

for (const [label, set] of SWITCHES) {
  describe(`one thread's update draws only its card (${label})`, () => {
    beforeEach(() => set())

    for (const [way, run] of Object.entries(WAYS)) {
      it(`${way}: its card alone, never another card`, async () => {
        const first = await mountPane()
        expect(first.length, 'the pane draws most of its cards').toBeGreaterThan(20)
        // An answered thread, so every action has its control.
        const target = first.find((id) => Number(id.slice(-4)) % 5 === 2)!
        await run(target)
        await atRest()
        const drawn = cardsDrawn()
        expect(drawn.filter((id) => id !== target), `other cards drawn, of ${first.length}`).toEqual([])
        // Not green by drawing nothing: a change of its thread draws its card (a key typed draws only the field).
        if (!KEYS_ONLY.has(way)) expect(drawn.includes(target) || !cardOf(target), 'its own card drew (or left, threads_leave_at_once)').toBe(true)
      })
    }

    it('a card that reads another thread shows that thread\'s change at once (its follow line, its parent line)', async () => {
      const list = api.list as Array<Record<string, unknown>>
      const parent = list[2]!.id as string
      list[6] = { ...list[6], follows: parent }
      list[7] = { ...list[7], branchOf: { id: parent, by: 'agent', at: at(50) } }
      await mountPane()
      const [asker, child] = [list[6]!.id as string, list[7]!.id as string]
      api.list = (api.list as OrgThread[]).map((t) => (t.id === parent ? { ...t, title: 'Net the strawberry rows', updatedAt: new Date().toISOString() } as OrgThread : t))
      await emit('org-threads:changed', { taskId: NODE })
      await atRest()
      // On a lighter card both are behind its latest line.
      for (const id of [asker, child]) { const more = byTestId(cardOf(id), 'org-thread-details-key'); if (more) await act(async () => { more.click() }) }
      expect(cardOf(asker).textContent).toContain('Follow-up to \u201cNet the strawberry rows\u201d')
      if (flags.threads_layers) expect(byTestId(cardOf(child), 'org-thread-parent-line')?.textContent).toContain('Net the strawberry rows')
    })

    it('the search\'s layer over the list draws only the changed thread\'s cards too (threads-found.tsx)', async () => {
      const slot = document.createElement('div')
      document.body.appendChild(slot)
      const hits = (api.list as OrgThread[]).filter((t) => Number(t.id.slice(-4)) % 5 === 2).slice(0, 6)
      rig.found = { slot, rows: hits.map((t) => ({ node: NODE, threadId: t.id, title: t.title, closed: false })), query: 'water' }
      await mountPane()
      expect(slot.querySelectorAll('[data-testid="threads-found-hit"]').length, 'the layer draws its hits').toBe(hits.length)
      const target = hits[2]!.id
      replyOn(target, 'The bed is mulched and watered.')
      await emit('org-threads:changed', { taskId: NODE })
      await atRest()
      expect(cardsDrawn(), 'only the changed thread\'s cards drew, in the list and in the layer').toEqual([target])
      const foundCard = slot.querySelector(`[data-found-thread="${target}"] [data-testid="org-thread"]`)
      expect(foundCard?.textContent).toContain('The bed is mulched and watered.')
    })

    it('a turn end draws no card: the node\'s count of written turn ends moves, comes and goes, and only a thread that changed draws', async () => {
      const { _resetThreadsDeltaForTesting } = await import('../../src/web/routes/threads-delta-answer.js')
      const counted = (n: number | undefined) => {
        const cards_read = { 'sess-garden-1': n }
        api.list = (api.list as Array<Record<string, unknown>>).map(({ cards_read: _was, ...t }) => (n === undefined ? t : { ...t, cards_read }))
      }
      const read = async (change: () => void): Promise<string[]> => {
        const calls = api.calls, answers = api.sent.length
        change()
        cardsDrawn()
        await emit('org-threads:changed', { taskId: NODE, kind: 'cards-read' })
        // The answer first, then what it draws: on a busy host it came after the wait, and the one before it was read as this one.
        await vi.waitFor(() => expect(api.sent.length).toBeGreaterThan(answers), { timeout: 15_000 })
        await atRest(40, 4)
        expect(api.calls - calls, 'the node was read').toBe(1)
        return cardsDrawn()
      }
      const [A, B] = ['th-garden0007', 'th-garden0012']
      ;(await realApi()).forgetHeldThreads()
      api.server = true
      counted(1)
      await mountPane()
      const drew: Record<string, string[]> = {}
      drew['only the count moved'] = await read(() => counted(2))
      expect(api.sent.at(-1), 'told once, for all').toMatchObject({ threads: [], each: { cards_read: { 'sess-garden-1': 2 } } })
      drew['the count moved and A changed'] = await read(() => { replyOn(A, 'The bed is mulched.'); counted(3) })
      // The server restarts: its count starts over, and it knows no answer it gave, so it sends the whole list.
      drew['a whole list, the count gone'] = await read(() => { _resetThreadsDeltaForTesting(); counted(undefined) })
      expect(api.sent.at(-1)!.base).toBeUndefined()
      expect(api.sent.at(-1)!.threads).toHaveLength(api.list.length)
      // The first turn end after it: every thread comes again, for the count it now carries.
      drew['every thread again, with the count'] = await read(() => counted(1))
      expect(api.sent.at(-1)!.order).toHaveLength(api.list.length)
      expect(api.sent.at(-1)!.threads).toHaveLength(api.list.length)
      drew['a whole list, the count gone and B changed'] = await read(() => { _resetThreadsDeltaForTesting(); counted(undefined); replyOn(B, 'The canes are up.') })
      drew['every thread again, with the count, and A changed'] = await read(() => { counted(1); replyOn(A, 'The mulch is thicker.') })
      expect(Object.fromEntries(Object.entries(drew).map(([way, ids]) => [way, ids.length > 3 ? `${ids.length} cards` : ids]))).toEqual({
        'only the count moved': [], 'the count moved and A changed': [A], 'a whole list, the count gone': [],
        'every thread again, with the count': [], 'a whole list, the count gone and B changed': [B], 'every thread again, with the count, and A changed': [A],
      })
    })

    it('the words a turn wrote give way to the stored card when the list takes the turn\'s count: in the render that brings its answer, and alone when it brings none', async () => {
      const A = 'th-garden0007', sid = 'sess-garden-1'
      const { CardStreamContext, LiveStore, useLiveFor } = await import('../../web/src/components/org/card-stream')
      const counted = (n: number) => { const cards_read = { [sid]: n }; api.list = (api.list as OrgThread[]).map((t) => ({ ...t, cards_read }) as OrgThread) }
      const store = new LiveStore(), stream = { sid, store }
      const seen: string[] = []
      function Live({ t }: { t: OrgThread }) { seen.push(`${useLiveFor(t) ? 'the words' : 'the stored card'}, ${t.reply}`); return null }
      function Node() {
        const t = useOrgThreads(NODE, true).threads?.find((x) => x.id === A)
        return createElement(CardStreamContext.Provider, { value: stream }, t ? createElement(Live, { t }) : null)
      }
      const turn = async () => {
        store.begin(Date.now())
        await act(async () => { store.put(new Map([[A, { thread: A, words: 'Mulched', writing: true }]])) })
        await act(async () => { store.put(new Map([[A, { thread: A, words: 'Mulched', writing: false }]])) })
        seen.length = 0
      }
      const read = async () => { await emit('org-threads:changed', { taskId: NODE, kind: 'cards-read' }); await atRest(20, 3) }
      ;(await realApi()).forgetHeldThreads()
      api.server = true
      counted(1)
      await act(async () => { rig.root!.render(createElement(Node)) })
      await atRest(20, 3)
      const was = (api.list as OrgThread[]).find((t) => t.id === A)!.reply
      expect(seen.at(-1)).toBe(`the stored card, ${was}`)
      // The turn answers this thread: its answer and the count come in one list.
      await turn()
      replyOn(A, 'The bed is mulched.')
      counted(2)
      await read()
      expect(seen.at(-1)).toBe('the stored card, The bed is mulched.')
      expect(seen, 'never the old stored card in between').not.toContain(`the stored card, ${was}`)
      // The next turn gives this thread nothing: only the count comes, and its row is the same object.
      await turn()
      await read()
      expect(seen, 'the turn\'s lines are not written yet').toEqual([])
      counted(3)
      await read()
      expect(seen).toEqual(['the stored card, The bed is mulched.'])
    })

    describe('his messages in the session\'s queue (org-threads:queued)', () => {
      const { A, SID, FIRST, SECOND, queue, mountAsked, wordsAt } = asks

      it('nothing being written: a message that joins the queue and leaves it draws nothing, and neither does the read after it', async () => {
        await mountAsked()
        const rows = rig.state!.threads
        cardsDrawn(); listDraws()
        for (const k of Object.keys(counts())) delete counts()[k]
        await queue(SECOND)
        await queue(FIRST, SECOND)
        await queue()
        expect(counts(), 'every part of the page that counts its draws').toEqual({})
        expect(rig.state!.threads, 'the node\'s rows').toBe(rows)
        // The server's own list says the same of the queue: the field alone makes no row new.
        api.list = (api.list as OrgThread[]).map((t) => (t.id === A ? { ...t, queued: { [SID]: [SECOND] } } as OrgThread : t))
        await emit('org-threads:changed', { taskId: NODE })
        await atRest()
        expect(cardsDrawn()).toEqual([])
        expect(rig.state!.threads).toBe(rows)
      })

      // Words are written on a card only where the reply is the card (threads_reply_is_card), which is off as the switches ship.
      it.runIf(label === 'every experiment on')('words being written stand in the box of the message the turn answers, and move with the queue, in that card alone, on every surface', async () => {
        const { write, begin } = await mountAsked(2)
        // The queue moved while nothing was written: the first words already know it.
        await queue(SECOND)
        begin()
        await write('Five centimetres')
        await atRest()
        expect([wordsAt(0), wordsAt(1)]).toEqual([[FIRST], [FIRST]])
        cardsDrawn()
        await queue(FIRST)
        expect([wordsAt(0), wordsAt(1)], 'at once, with no read').toEqual([[SECOND], [SECOND]])
        expect(cardsDrawn()).toEqual([A])
        // The same list again moves nothing.
        await queue(FIRST)
        expect(cardsDrawn()).toEqual([])
        await queue(SECOND)
        expect([wordsAt(0), wordsAt(1)]).toEqual([[FIRST], [FIRST]])
      })
    })

    it.runIf(label === 'every experiment on')('his Acknowledge still out as the queue empties and the first answer is stored: the words being written stay in the box they are in', async () => {
      const { A, FIRST, SECOND, queue, wordsAt } = asks
      const { write, begin } = await asks.mountAsked()
      let answer!: () => void
      await queue(SECOND)
      begin()
      await write('Five centimetres')
      await atRest()
      expect(wordsAt()).toEqual([FIRST])
      api.patchOut = new Promise<void>((r) => { answer = r })
      const ack = [...cardOf(A).querySelectorAll('button[data-testid]')].find((b) => /ack/i.test(b.getAttribute('data-testid')!) && !/undo/i.test(b.getAttribute('data-testid')!))
      expect(ack, 'the update has an Acknowledge').toBeTruthy()
      const asked = api.patches.length
      await fire(ack!, 'click')
      await atRest(20, 3)
      expect(api.patches.length - asked, 'the press is out').toBe(1)
      expect(wordsAt()).toEqual([FIRST])
      await queue()
      expect(wordsAt(), 'the queue emptied').toEqual([FIRST])
      api.list = (api.list as OrgThread[]).map((t) => (t.id === A ? { ...t, messages: t.messages.map((m) => (m.id === FIRST ? { ...m, answer: { text: 'Five.', at: at(5), part: true } } : m)) } as OrgThread : t))
      await emit('org-threads:changed', { taskId: NODE })
      await atRest(20, 3)
      expect(wordsAt(), 'its answer is stored').toEqual([FIRST])
      answer()
      await atRest()
      expect(wordsAt(), 'the press answered').toEqual([FIRST])
    })

    it('a pushed change shows on its card at once', async () => {
      const first = await mountPane()
      const target = first[3]!
      replyOn(target, 'The bed is mulched and watered.')
      await emit('org-threads:changed', { taskId: NODE })
      await atRest()
      expect(cardsDrawn()).toContain(target)
      expect(rig.host.textContent).toContain('The bed is mulched and watered.')
    })

    it('a read that brings one thread changed and every other thread equal: unchanged threads keep their objects', async () => {
      await mountPane()
      const before = rig.state!.threads!
      const target = before[5]!.id
      replyOn(target, 'Netting is up over the peas.')
      await emit('org-threads:changed', { taskId: NODE })
      await atRest()
      const after = rig.state!.threads!
      expect(after.filter((t) => t.id !== target).every((t) => before.includes(t))).toBe(true)
      expect(after.find((t) => t.id === target)).not.toBe(before.find((t) => t.id === target))
    })

    // 2026-12-28: one press drew the list 4 to 6 times, and each draw read every message of all its threads again
    // for the groups, the counts and the sweep, though one thread had changed or none.
    it('a draw of the list works out the threads that changed, no other', async () => {
      flags.threads_light_card = false // the lighter bar's count (useLightBar.ts) reads a copy of every row: its own work
      const first = await mountPane()
      const target = first.find((id) => Number(id.slice(-4)) % 5 === 2)!
      let was = exchangesWorkedOut()
      replyOn(target, 'Now three litres a day.')
      await emit('org-threads:changed', { taskId: NODE })
      await atRest()
      expect(cardsDrawn(), 'the update came').toContain(target)
      // Its row, and the few cuts of it its own card makes for its boxes.
      expect.soft(exchangesWorkedOut() - was, `threads read again, of ${first.length}`).toBeLessThan(10)
      // The list's clock a second on: the list draws, with no thread new.
      was = exchangesWorkedOut()
      listDraws()
      rig.clock = Date.now()
      await act(async () => { rig.root!.render(createElement(Pane)) })
      await atRest()
      expect(listDraws(), 'the list drew').toBeGreaterThan(0)
      expect(exchangesWorkedOut() - was, 'a draw with nothing new').toBe(0)
    })

    // 2026-12-28: after each press of his the page writes the node's own task (its status counts its threads), and so does
    // every turn of its agent. Each such write drew the whole list for cards that all stayed as they were.
    it('a status write of the node\'s own task draws no list', async () => {
      await mountPane()
      listDraws()
      rig.owner = { ...OWNER, updated_at: new Date().toISOString(), user_status: { state: 'waiting', now: 'Reading', threads: { needs: 12, answered: 35 } } }
      await act(async () => { rig.root!.render(createElement(Pane)) })
      await atRest()
      expect(listDraws(), 'the status alone').toBe(0)
      // Not green by never drawing: its name is on the cards.
      rig.owner = { ...rig.owner, title: 'Kitchen garden' }
      await act(async () => { rig.root!.render(createElement(Pane)) })
      await atRest()
      expect(listDraws(), 'its title').toBeGreaterThan(0)
    })

    // 2026-12-28, 42 cards of long answers: agents at work write their own tasks many times a minute, and
    // each such write drew every card and the reply field in it, about half a second of the page each time.
    describe('a task is written and no thread is', () => {
      const row = (id: string, over: Record<string, unknown> = {}) => ({ id, title: `Bed work ${id.slice(-4)}`, status: 'in_progress', phase: 'IN_PROGRESS', session_ids: [], user_status: { state: 'waiting', at: at(30) }, ...over })
      const write = async (id: string, over: Record<string, unknown>) => {
        await act(async () => { rig.store!.latest = rig.store!.latest.map((t) => (t.id === id ? { ...t, ...over } as never : t)); for (const l of [...rig.store!.listeners]) l() })
        await atRest()
      }
      beforeEach(async () => {
        // The task each thread is with, the node's own, and one no thread is with; every reply says which task wrote it.
        api.list = (api.list as OrgThread[]).map((t) => ({ ...t, reply_by: NODE }) as OrgThread)
        rig.store = makeTaskRowsForTests([row(NODE, OWNER), row('task-elsewhere-1'), ...(api.list as OrgThread[]).map((t) => row(taskOf(t.id)))] as never, false, null)
      })

      const TASK_WRITES: Record<string, { write: () => Promise<void>; of: (first: string[]) => string[] }> = {
        'a status line of the task one thread is with': { write: () => write('task-bed-0003', { updated_at: at(0), user_status: { state: 'waiting', now: 'Measuring the bed', at: at(0) } }), of: () => ['th-garden0003'] },
        'the task one thread is with starts to work': { write: () => write('task-bed-0003', { user_status: { state: 'working', now: 'Digging', at: at(0) } }), of: () => ['th-garden0003'] },
        'a task no thread is with starts to work': { write: () => write('task-elsewhere-1', { user_status: { state: 'working', now: 'Elsewhere', at: at(0) } }), of: () => [] },
        'a status line of the node\'s own task': { write: () => write(NODE, { updated_at: at(0), last_session_update: at(0), user_status: { state: 'waiting', now: 'Reading', at: at(0), threads: { needs: 3, answered: 9 } } }), of: () => [] },
      }
      // The cards say the node's name, so they draw; the field in each says nothing of it (chat/steady-props.ts). Its phase, which no
      // card says of the node, draws none of them since 2026-12-31 (thread-owner-reads.test.ts), so that is no longer the write here.
      it('the node\'s own task changes its title: the cards draw, and no reply field in them', async () => {
        await mountPane()
        expect(rig.host.querySelectorAll('textarea').length, 'fields on the page').toBeGreaterThan(2)
        delete counts().ChatInput
        await act(async () => { rig.store!.latest = rig.store!.latest.map((t) => (t.id === NODE ? { ...t, title: 'Kitchen garden' } as never : t)); for (const l of [...rig.store!.listeners]) l() })
        await atRest()
        expect(counts().ChatInput ?? 0).toBe(0)
        expect(cardsDrawn().length, 'not green by drawing nothing').toBeGreaterThan(20)
      })
      for (const [what, { write: go, of }] of Object.entries(TASK_WRITES)) {
        it(`${what}: no card but its own draws`, async () => {
          const first = await mountPane()
          expect(first.length).toBeGreaterThan(20)
          await go()
          const own = of(first)
          const drawn = cardsDrawn()
          expect(drawn.filter((id) => !own.includes(id)), 'other cards drawn').toEqual([])
          // Not green by drawing nothing: its own card says the new status.
          expect(drawn, 'its own card drew').toEqual(own)
        })
      }

      it('a status line of the node\'s own task, named by every thread, draws no list', async () => {
        await mountPane()
        listDraws()
        await write(NODE, { updated_at: at(0), user_status: { state: 'waiting', now: 'Reading', at: at(0), threads: { needs: 3, answered: 9 } } })
        expect(listDraws()).toBe(0)
      })

      it('the node itself starts to work: only a card whose thread is with tasks draws', async () => {
        api.list = (api.list as OrgThread[]).map((t) => (t.id === 'th-garden0006' ? t : { ...t, tasks: [] } as OrgThread))
        expect((await mountPane()).length).toBeGreaterThan(20)
        await write(NODE, { user_status: { state: 'working', now: 'Digging', at: at(0) } })
        // Not green by drawing nothing: with the lookup on, the card that is with tasks says the node works.
        expect(cardsDrawn(), 'only the card with tasks drew').toEqual(flags.threads_working_by_task ? ['th-garden0006'] : [])
      })

      it('the node an answer handed his question to starts and stops: the card says so with no other update', async () => {
        for (const f of EXPERIMENTAL_FEATURES) flags[f.id] = true // the layout that draws the row on this card
        // A lead, whose own work backs none of its threads: no other rule draws the card.
        rig.owner = { ...OWNER, org_role: 'lead' }
        rig.store!.latest = rig.store!.latest.map((t) => (t.id === NODE ? { ...t, org_role: 'lead' } as never : t))
        api.list = (api.list as OrgThread[]).map((t) => (t.id === 'th-garden0006' ? { ...t, state: 'working', messages: t.messages.map((m) => ({ ...m, answer: { ...m.answer!, interim: true, handedTo: [NODE] } })) } as OrgThread : t))
        await mountPane()
        // An answer he has read is in the line of what he handled, and the row of whom it was handed to with it.
        const shut = () => cardOf('th-garden0006').querySelector<HTMLElement>('[data-testid="org-thread-handled"][aria-expanded="false"], [data-testid="org-request-read"][aria-expanded="false"], [data-testid="org-request-fold"][aria-expanded="false"]')
        for (let key = shut(), i = 0; key && i < 4; key = shut(), i++) await fire(key, 'click')
        const handed = () => cardOf('th-garden0006').querySelector('[data-testid="org-thread-entry-handed"]')!.textContent
        expect(handed()).toContain('not running now')
        await write(NODE, { user_status: { state: 'working', now: 'Digging', at: at(0) } })
        expect(handed()).not.toContain('not running now')
        await write(NODE, { user_status: { state: 'waiting', at: at(0) } })
        expect(handed()).toContain('not running now')
      })
    })
  })
}
