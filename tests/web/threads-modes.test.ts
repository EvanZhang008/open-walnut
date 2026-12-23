/**
 * The three Threads modes of the + menu's Threads row (experiment threads_modes; 2026-11-30, the
 * user: "off ... on hybrid ... thread only mode"): the web reads Threads only by the server's own
 * rule (src/core/org/keeps-threads.ts threadsOnlyFor), and the bottom box of Threads only files every
 * message by subject, naming no thread (threads-only-sends.ts; tests/web/thread-send-explicit-guard.test.ts).
 */
import { describe, it, expect, vi } from 'vitest'
vi.mock('@/api/client', () => ({ apiPatch: vi.fn() }))
import { keepsThreads, threadsOnlyFor } from '../../src/core/org/keeps-threads.js'
import { threadsModeOf } from '../../web/src/components/sessions/session-threads-model.js'
import { dropOnlySend, filedUnder, noteOnlySend, onlySendsForTest, leftAsChat, type OnlySend } from '../../web/src/components/sessions/threads-only-sends.js'
import { MERGED_SHOWN_MS, TRIAGE_LABEL, ackAwaitsPlace, awaitsTriage, inPendingTriage, noteInTriage, resetTriageMemoryForTest, triageMergeEnds } from '../../web/src/components/org/thread-triage.js'
import fs from 'node:fs'
import { threadBadge } from '../../web/src/components/org/thread-badge.js'
import { FOLDED_GROUPS, FOR_HIM_GROUPS } from '../../src/core/org/thread-groups.js'

describe('threads mode', () => {
  it('the web and the server agree on Threads only, for every switch and experiment value', () => {
    for (const org_role of [undefined, 'router', 'main', 'lead'] as const) for (const threads_on of [undefined, true, false] as const)
      for (const threads_only of [undefined, true, false] as const) for (const every of [false, true]) for (const modes of [false, true]) {
        const task = { org_role, threads_on, threads_only } as never
        const label = JSON.stringify({ org_role, threads_on, threads_only, every, modes })
        expect(threadsModeOf(task, every, modes) === 'only', label).toBe(threadsOnlyFor(task, modes, every))
        expect(threadsModeOf(task, every, modes) === 'off', label).toBe(!keepsThreads(task, every, modes))
      }
  })

  it('reads off, on and only; with the experiment off, Threads only reads as On', () => {
    expect(threadsModeOf({ threads_on: false } as never, false, true)).toBe('off')
    expect(threadsModeOf({ threads_on: true } as never, false, true)).toBe('on')
    expect(threadsModeOf({ threads_on: true, threads_only: true } as never, false, true)).toBe('only')
    expect(threadsModeOf({ threads_on: true, threads_only: true } as never, false, false)).toBe('on')
    // Threads only without Threads is off: off always wins.
    expect(threadsModeOf({ threads_on: false, threads_only: true } as never, false, true)).toBe('off')
  })

  it('Main and a lead read On by default, and Off or Only once he set it, only under the experiment', () => {
    expect(threadsModeOf({ org_role: 'main' } as never, false, true)).toBe('on')
    expect(threadsModeOf({ org_role: 'lead', threads_on: false } as never, false, true)).toBe('off')
    expect(threadsModeOf({ org_role: 'lead', threads_on: false } as never, false, false)).toBe('on')
    expect(threadsModeOf({ org_role: 'main', threads_on: true, threads_only: true } as never, false, true)).toBe('only')
  })
})

describe('the bottom box of Threads only', () => {
  it('finds the thread a send was filed under by its words, not an older same message', () => {
    const at = Date.parse('2026-11-30T10:00:00Z')
    const send: OnlySend = { id: 1, sessionId: 's', text: 'Is the hotel  refundable?', at, from: null, known: new Set() }
    const old = { id: 'th-old', messages: [{ text: 'Is the hotel refundable?', at: '2026-11-29T10:00:00Z' }] }
    const now = { id: 'th-now', messages: [{ text: 'Is the hotel refundable?', at: '2026-11-30T10:00:01Z' }] }
    expect(filedUnder(send, [old])).toBeNull()
    expect(filedUnder(send, [old, now])?.id).toBe('th-now')
  })

  it('a thread his send opened is found even when Walnut changed its words on the way', () => {
    const at = Date.parse('2026-12-01T10:00:00Z')
    const send: OnlySend = { id: 2, sessionId: 's', text: 'Book the car', at, from: null, known: new Set(['th-had']) }
    const had = { id: 'th-had', messages: [{ text: 'Flights', at: '2026-12-01T10:00:01Z' }] }
    const opened = { id: 'th-new', messages: [{ text: '[quote] Book the car', at: '2026-12-01T10:00:00.400Z', via: 'chat' }] }
    expect(filedUnder(send, [had])).toBeNull()
    expect(filedUnder(send, [had, opened])?.id).toBe('th-new')
  })

  it('a second send never takes the first one\'s new thread, nor one a mail or the node opened', () => {
    const at = Date.parse('2026-12-01T10:00:00Z')
    const first = { id: 'th-a', messages: [{ text: 'Book the car', at: '2026-12-01T10:00:00.200Z', via: 'chat' }] }
    const second: OnlySend = { id: 3, sessionId: 's', text: 'Also a booster seat', at: at + 1000, from: null, known: new Set() }
    expect(filedUnder(second, [first])).toBeNull()
    const mail = { id: 'th-m', messages: [{ text: 'Also a booster seat', at: '2026-12-01T10:00:02Z', via: 'mail' }] }
    expect(filedUnder({ ...second, text: 'booster' }, [mail])).toBeNull()
    const node = { id: 'th-n', opener: { text: 'x' }, messages: [{ text: 'Also a booster seat now', at: '2026-12-01T10:00:02Z', via: 'chat' }] }
    expect(filedUnder(second, [node])).toBeNull()
  })

  it('its card stays however long the filing takes: only a threads read that left after the server took it ends it', () => {
    expect(leftAsChat({}, 1e9), 'not taken yet: no read ends it').toBe(false)
    expect(leftAsChat({ takenAt: 500 }, null), 'no read drawn').toBe(false)
    expect(leftAsChat({ takenAt: 500 }, 400), 'a read from before it was taken').toBe(false)
    expect(leftAsChat({ takenAt: 500 }, 501)).toBe(true)
    // No clock and no unmount ends it.
    for (const f of ['ThreadsOnlyView.tsx', 'threads-only-sends.ts']) expect(fs.readFileSync(`web/src/components/sessions/${f}`, 'utf8'), f).not.toMatch(/setTimeout|setInterval|Date\.now\(\)/)
  })

  it('a send the server did not take leaves no card: its words are back in the box', async () => {
    noteOnlySend({ sessionId: 's', text: 'Sow the peas', at: 0, from: null, known: new Set() }, Promise.resolve(false))
    noteOnlySend({ sessionId: 's', text: 'Prune the vine', at: 0, from: null, known: new Set() }, Promise.resolve(true))
    expect(onlySendsForTest().map((s) => [s.text, s.takenAt])).toEqual([['Sow the peas', undefined], ['Prune the vine', undefined]])
    await new Promise((r) => setTimeout(r, 0))
    expect(onlySendsForTest().map((s) => [s.text, typeof s.takenAt])).toEqual([['Prune the vine', 'number']])
    for (const s of onlySendsForTest()) dropOnlySend(s.id)
  })
})

describe('Pending triage (2026-12-01, the user: "put it first in pending triage not in working")', () => {
  const now = Date.parse('2026-12-01T10:00:00Z')
  const base = { id: 'th-a', title: 'Book the car', state: 'new', messages: [{ id: 'tm-1', text: 'Book the car', at: '2026-12-01T09:59:00Z', via: 'chat' }], createdAt: '2026-12-01T09:59:00Z', updatedAt: '2026-12-01T09:59:00Z' }
  it('a thread his message opened and the agent has not placed waits in Pending triage, its card saying so', () => {
    const t = { ...base, forNow: '2026-12-01T09:59:00Z' }
    expect(awaitsTriage(t, now)).toBe(true)
    expect(threadBadge(t as never, false, now).label).toBe(TRIAGE_LABEL)
  })
  it('placed, decided, closed or stale, it is in its own group again', () => {
    expect(awaitsTriage(base, now)).toBe(false)
    expect(threadBadge(base as never, false, now).label).toBe('Working')
    expect(awaitsTriage({ ...base, forNow: '2026-12-01T09:59:00Z', state: 'needs' }, now)).toBe(false)
    expect(awaitsTriage({ ...base, forNow: '2026-12-01T09:59:00Z', closed: { at: '2026-12-01T09:59:30Z' } }, now)).toBe(false)
    // Answered by the agent: the turn placed it, even before the mark's clearing arrives.
    expect(awaitsTriage({ ...base, forNow: '2026-12-01T09:59:00Z', messages: [{ ...base.messages[0], answer: { text: 'Done', at: '2026-12-01T09:59:30Z' } }] }, now)).toBe(false)
    // The agent wrote its card mid-turn (thread_update reply): placed, while its long turn still runs.
    expect(awaitsTriage({ ...base, forNow: '2026-12-01T09:59:00Z', replyAt: '2026-12-01T09:59:20Z' }, now)).toBe(false)
    // A mark no turn end cleared (a daemon that died) does not hold it there for ever.
    expect(awaitsTriage({ ...base, forNow: '2026-12-01T09:00:00Z' }, now)).toBe(false)
  })
  it('one his chat message opened and the agent joined to another stays a minute, as its merged record', () => {
    // The record the merge leaves keeps no message (mergedRecord): his words are in the target now.
    const merged = { id: 'th-a', createdAt: base.createdAt, closed: { at: '2026-12-01T09:59:40Z' }, mergedInto: { id: 'th-b', at: '2026-12-01T09:59:40Z' } }
    const into = { id: 'th-b', messages: [{ at: '2026-12-01T09:50:00Z', via: 'chat' }, { at: '2026-12-01T09:59:00Z', via: 'chat' }] }
    expect(triageMergeEnds(merged, [merged, into])).toBe(Date.parse('2026-12-01T09:59:40Z') + MERGED_SHOWN_MS)
    // Not one the node opened, nor one no chat message of his opened, nor an old thread merged long after it was placed.
    expect(triageMergeEnds({ ...merged, opener: { text: 'x' } }, [into])).toBeNull()
    expect(triageMergeEnds(merged, [{ ...into, messages: [{ at: '2026-12-01T09:59:00Z', via: 'follow-up' }] }])).toBeNull()
    expect(triageMergeEnds({ ...merged, createdAt: '2026-11-30T09:00:00Z' }, [into])).toBeNull()
    expect(triageMergeEnds(base, [into])).toBeNull()
  })
  it('a merged record stays in Pending triage only for a thread the page drew there', () => {
    resetTriageMemoryForTest()
    const merged = { id: 'th-a', state: 'new', messages: [], createdAt: base.createdAt, closed: { at: '2026-12-01T09:59:40Z' }, mergedInto: { id: 'th-b', at: '2026-12-01T09:59:40Z' } }
    const into = { id: 'th-b', messages: [{ at: base.createdAt, via: 'chat' }] }
    // He split it out himself and the agent merged it back (a split thread's createdAt is its message's
    // time, so the record reads the same): never drawn in triage, so not now either.
    expect(inPendingTriage(merged, [merged, into], now)).toBe(false)
    noteInTriage(['th-a'], now - 30_000)
    expect(inPendingTriage(merged, [merged, into], now)).toBe(true)
    resetTriageMemoryForTest()
  })
  it('his Acknowledge the AI has not placed yet waits in Pending triage, then leaves once placed', () => {
    const acked = { ...base, state: 'pending', ackedAt: '2026-12-01T09:59:30Z' }
    expect(ackAwaitsPlace(acked, now)).toBe(true)
    expect(inPendingTriage(acked, [acked], now)).toBe(true)
    // Placed by the node (or by Walnut's fallback): its group again.
    expect(inPendingTriage({ ...acked, ackPlaced: { to: 'waiting', at: '2026-12-01T09:59:50Z', by: 'node' } } as never, [], now)).toBe(false)
    // Nobody placed it for longer than a mark lives (a node or daemon down): back to its quiet group.
    expect(ackAwaitsPlace(acked, Date.parse('2026-12-01T11:00:00Z'))).toBe(false)
    // A task below's thread, or one asked in a task, is that task's to place.
    expect(ackAwaitsPlace({ ...acked, owner: { task: 't' } })).toBe(false)
    expect(ackAwaitsPlace({ ...acked, askedIn: { task: 't' } })).toBe(false)
  })
  it('Pending triage is folded at first, its click kept, and his unfiled message stands above the fold', () => {
    // The list's folds live in one hook (useThreadListFolds.ts) since 2026-12-06.
    const view = fs.readFileSync(`${process.cwd()}/web/src/components/org/useThreadListFolds.ts`, 'utf8')
    // 2026-12-02, the user: "this need ot auto collpes also".
    expect(view).toMatch(/usePageView\('org', 'threads\.showTriage', false, isBoolean\)/)
    expect(view).toMatch(/keptGroup\('triage', keptTriage\)/)
    const group = fs.readFileSync(`${process.cwd()}/web/src/components/org/ThreadTriageGroup.tsx`, 'utf8')
    // His message before Walnut filed it is never inside the fold (2026-12-01: "it shoud immediately show up"),
    // unless every group folds (threads_fold_by_state): then a send opens the fold for the visit
    // (tests/web/thread-group-folds.test.ts).
    expect(group).toMatch(/const pendingList = pending && <ul[^>]*data-show="triage-pending"/)
    expect(group).toMatch(/\{!inside && pendingList\}\s*\{\(inside \? total : count\) > 0 &&/)
    expect(group).toMatch(/\{open && count > 0 && <ul/)
  })
  it('both layouts draw Pending triage after the cards for him and before In progress', () => {
    // 2026-12-03, the user: "should be after the need before inprogress".
    const at = (src: string, re: RegExp) => { const m = re.exec(src); expect(m, String(re)).not.toBeNull(); return m!.index }
    const threads = fs.readFileSync(`${process.cwd()}/web/src/components/org/OrgThreads.tsx`, 'utf8')
    const render = threads.slice(at(threads, /<ThreadLayersContext\.Provider value=/))
    // Both layouts get the one Pending triage OrgThreads makes.
    expect(threads.match(/<ThreadTriageGroup\b/g)?.length).toBe(1)
    expect(render).toMatch(/<OrgThreadsByState triage=\{triageGroup\}/)
    expect(render).toMatch(/<OrgThreadsFlat [^\n]*triage=\{triageGroup\}/)
    // The flat list (OrgThreadsFlat.tsx): his open cards (Needs you, then the results), Pending triage,
    // then the folds; with every group folding (threads_fold_by_state, 2026-12-06), Pending triage last.
    const flat = fs.readFileSync(`${process.cwd()}/web/src/components/org/OrgThreadsFlat.tsx`, 'utf8')
    expect(at(flat, /data-show="open"/)).toBeLessThan(at(flat, /\{foldsOn \? watching : triage\}/))
    expect(at(flat, /\{foldsOn \? watching : triage\}/)).toBeLessThan(at(flat, /data-testid="org-threads-snoozed"/))
    expect(at(flat, /data-testid="org-threads-closed"/)).toBeLessThan(at(flat, /\{foldsOn && triage\}/))
    // The grouped view draws it itself, between the groups for him and the folded ones (In progress
    // first); with every group folding, in FOLD_ORDER, last (tests/web/thread-group-folds.test.ts).
    const grouped = fs.readFileSync(`${process.cwd()}/web/src/components/org/OrgThreadsByState.tsx`, 'utf8')
    expect(grouped).toMatch(/\{FOR_HIM_GROUPS\.map\(\(g\) => section\(g\)\)\}\s*\{triage\}\s*\{FOLDED_GROUPS\.map\(\(g\) => section\(g\)\)\}/)
    expect(grouped).toMatch(/foldsOn \? FOLD_ORDER\.map\(/)
    expect(FOR_HIM_GROUPS).toEqual(['needs', 'read'])
    expect(FOLDED_GROUPS[0]).toBe('working')
    // Sending brings his card into view where it stands, never the top of the list.
    const only = fs.readFileSync(`${process.cwd()}/web/src/components/sessions/ThreadsOnlyView.tsx`, 'utf8')
    expect(only).not.toMatch(/scrollTo\?\.\(\{ top: 0 \}\)/)
    expect(only).toMatch(/if \(card\) jumpTo\(card, \{ block: 'nearest' \}\)/)
  })
  it('the Threads view keeps the threads of Pending triage out of every other group', () => {
    const src = fs.readFileSync(`${process.cwd()}/web/src/components/org/OrgThreads.tsx`, 'utf8')
    expect(src).toMatch(/<ThreadTriageGroup\b/)
    // The lists are made by useThreadLists.ts: the ones in progress leave Pending triage's out.
    const lists = fs.readFileSync(`${process.cwd()}/web/src/components/org/useThreadLists.ts`, 'utf8')
    expect(lists).toMatch(/hidden: order\([^\n]*!inTriage\.has\(t\)/)
    expect(src).toMatch(/groupThreads\(\(all \?\? \[\]\)\.filter\(\(t\) => !triageIds\.has\(t\.id\)\)/)
    // A card brought into view opens its fold for this visit only, never his kept choice (the folds' hook).
    const folds = fs.readFileSync(`${process.cwd()}/web/src/components/org/useThreadListFolds.ts`, 'utf8')
    for (const f of [src, folds]) expect(f).not.toMatch(/setKept\w*\(true\)|setDoneOpen\(true\)|\.set\(true\)/)
    expect(folds).toMatch(/if \(keep \|\| !open\) setDoneOpen\(open\)/)
    expect(folds).toMatch(/if \(groupMemory && \(keep \|\| !open\)\) groupMemory\.set\(g, open\)/)
  })
})

