/**
 * What a node holds on its Threads, told to its own AI (src/core/org/threads-held.ts, hint
 * `threads-held` in hint-registry.ts): the inventory's text and caps, the hint's schedule (at
 * session start and after a compaction whole, from then on only what changed: on the next message for a
 * change made by someone else, never twice in a row, else 10 messages later; never with no open thread), and
 * thread_create's answer listing the other open threads.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import {
  BENEATH_HEAD, CREATED_LINES_MAX, HELD_TLDRS_BYTES, HELD_TLDRS_MAX, NO_DESCRIPTION, NO_TLDR, changedByOthers, createdAnswer, foreignChanges, heldChangedSince, heldIdentity, heldKeyOf, heldStateOf, threadsHeldChangeText, threadsHeldText,
  type HeldRow, type ThreadsHeldState,
} from '../../../src/core/org/threads-held.js'
import { choiceOptions } from '../../helpers/choice-card.js'
import { effectiveHints, findHint } from '../../../src/core/hints/hint-registry.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'
import { describeCall } from '../../../src/core/org/thread-label-check.js'
import { advanceHintState, planHints } from '../../../src/core/hints/hint-send.js'
import type { SessionHintState } from '../../../src/core/types.js'

const NODE = 'node-1'
const ME = `task:${NODE}` as const
const NOW = Date.parse('2026-11-29T12:00:00Z')
const at = (min: number) => new Date(NOW - min * 60_000).toISOString()
const hex = (n: number) => n.toString(16).padStart(12, '0')
/** A thread his question opened, with the node's `replies` on it. */
const asked = (n: number, replies: unknown[] = []) => ({ opener: undefined, messages: [{ id: `tm-${hex(n)}`, text: 'When do I prune the larch?', at: at(50), via: 'chat', req: n, round: 'A', replies }] as never })
/** A thread that waits on his decision, with its choices, as the store keeps one. */
const DECIDE: Partial<OrgThread> = { state: 'needs', ask: 'Which hedge?', options: choiceOptions('Larch', 'Oak') }
// The clock at NOW: a list told at NOW or minutes before it is not four hours old.
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW) })
afterEach(() => { vi.useRealTimers() })

function thread(n: number, over: Partial<OrgThread> = {}): OrgThread {
  return {
    id: `th-${hex(n)}`, title: `Garden row ${n}`, state: 'answered', messages: [], createdAt: at(100 + n), updatedAt: at(n),
    opener: { text: 'x', at: at(100 + n), from: 'node', by: ME }, ...over,
  } as OrgThread
}
const below = (n: number, state: OrgThread['state'] = 'needs') => ({ ...thread(n, state === 'needs' ? DECIDE : { state }), owner: { task_id: 'sub-task-1', title: 'Fence repair' } })
/** What an own row with no TL;DR and no description carries after its title. */
const MARKS = `: ${NO_TLDR} ${NO_DESCRIPTION}`
/** A first post of the node's he has not read counts as a reply does (unread-here.ts). */
const UNREAD = ' [1 unread by him]'
const UNREAD_MARKS = `: ${NO_TLDR}${UNREAD} ${NO_DESCRIPTION}`

/** The head of the WIP group: with what a WIP card reads as to him. */
const WIP = 'WIP (he reads it as "wait for it": go on with each, or say it done or snoozed):'

describe('the inventory text', () => {
  it('counts, then groups the open threads by the status his page shows, newest first, a task below marked', () => {
    const s = heldStateOf(NODE, [
      // A first post of the node's he has not read is his to read, so the two with nothing for him start with his question.
      thread(1, DECIDE), thread(2), thread(3, { state: 'working', ...asked(3) }), thread(4, { state: 'pending', ...asked(4) }),
      thread(5, { closed: { how: 'acked', at: at(60), by: 'human' } }), thread(6, { closed: { how: 'acked', at: at(3000), by: 'human' } }),
    ], [below(7)], NOW)
    const text = threadsHeldText(s)!
    expect(text.split('\n')[0]).toBe('Your 5 open threads by the status his page shows (thread_get reads one): 3 Needs you, 1 WIP, 1 Snoozed (1 held by other tasks, each marked with its task: write there only a result or a decision; progress: its tldr (thread_update)); '
      + '1 closed in the last 24 hours. Check a new subject against them.'
      + ' The line after each title of yours is its TL;DR: rewrite any that no longer says what it is and where it stands now, giving no cause the replies did not give.'
      + ' 4 of yours have no TL;DR: write each now in your own words, never a reply\'s sentence nor a cause no reply gave, thread_update {"id":"<id>","tldr":"<what it is and where it stands>"}.')
    expect(text.split('\n').slice(1)).toEqual([
      'Needs you:',
      `- ${thread(1).id} "Garden row 1"${UNREAD_MARKS}`,
      `- ${thread(7).id} "Garden row 7"${UNREAD} (task "Fence repair" sub-task-1)`,
      `- ${thread(2).id} "Garden row 2"${UNREAD_MARKS}`,
      WIP,
      `- ${thread(3).id} "Garden row 3"${MARKS}`,
      'Snoozed:',
      `- ${thread(4).id} "Garden row 4"${MARKS}`,
      // The label ask after the list (thread-label-check.ts): each of the four is marked.
      `4 of yours to fix now (each marked [fix: ...]): 4 with no description: ${describeCall()}.`,
    ])
    // No description, no summary: the node fetches those itself.
    expect(text.split('\n').slice(1).join('\n')).not.toContain('reply')
  })

  /**
   * A thread the user has not acknowledged is not "answered", whatever the node's own state says: the node repeats
   * the list's word to the user, so the list must say what the user's page says, by the page's judge.
   */
  it('a thread the node called answered stands by what the user read of it, and one a task holds by who works', () => {
    const said = (n: number, acted: boolean) => asked(n, [{ id: `rp-${hex(n)}`, name: 'A1', kind: 'answer', from: 'summary', text: 'In late winter.', at: at(40), filedAt: at(40), by: ME, ...(acted ? { acted: { how: 'ack', at: at(30) } } : {}) }])
    const threads = [
      thread(1, said(1, false)),
      thread(2, said(2, true)),
      thread(3, { ...said(3, true), state: 'working', tasks: ['sub-task-1'] }),
    ]
    const groups = (s: ThreadsHeldState) => threadsHeldText(s)!.split('\n').slice(1).filter((l) => !/ of yours to fix /.test(l)).map((l) => /^- (th-\w+)/.exec(l)?.[1] ?? l)
    const now = heldStateOf(NODE, threads, [], NOW)
    expect(groups(now)).toEqual(['Needs you:', thread(1).id, WIP, thread(3).id, 'Done (still open):', thread(2).id])
    expect(threadsHeldText(now)!).not.toMatch(/answered/i)
    // The same threads, judged as the page judges them, whoever works.
    for (const t of threads) expect(now.own.find((r) => r.id === t.id)!.status).toBe(status5Of(t, NOW).thread)
  })

  it('a node with no open thread hears nothing', () => {
    const s = heldStateOf(NODE, [thread(1, { closed: { how: 'acked', at: at(5), by: 'human' } })], [], NOW)
    expect(threadsHeldText(s)).toBeNull()
    expect(heldIdentity(s, undefined, undefined)).toBeNull()
  })

  it('names the open threads of tasks below after its own, those changed last first, every one, and never as a reason for a note', () => {
    const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `th-${hex(500 + i)}`, title: `Shed shelf ${i}`, updatedAt: at(i), latest: 'Sawing', task: { id: 'sub-task-2', title: 'Shelves' } }))
    const own = heldStateOf(NODE, [thread(1, DECIDE), thread(2)], [below(7)], NOW), text = threadsHeldText({ ...own, beneath: rows(2) })!, lines = text.split('\n')
    expect(lines.slice(0, 5)).toEqual(threadsHeldText(own)!.split('\n').slice(0, 5))
    expect(lines.slice(lines.indexOf(BENEATH_HEAD), lines.indexOf(BENEATH_HEAD) + 4)).toEqual([BENEATH_HEAD, '"Shelves" sub-task-2:', `- ${rows(1)[0]!.id} "Shed shelf 0": Sawing`, `- ${rows(2)[1]!.id} "Shed shelf 1": Sawing`])
    // Many of them: every one is named, the first rows with their one line too.
    const many = threadsHeldText({ ...own, beneath: rows(40) })!, shown = many.split('\n').filter((l) => l.startsWith('- '))
    expect(shown).toHaveLength(43)
    for (const r of rows(40)) expect(many).toContain(`- ${r.id} "${r.title}"`)
    expect(shown.filter((l) => l.includes('": Sawing'))).toHaveLength(HELD_TLDRS_MAX - 3)
    expect(many).not.toContain('more: thread_list')
    // However many, and in a script of three bytes a character: none is left out, for none left out would ever be told.
    const long = rows(400).map((r, i) => ({ ...r, title: `${'\u82b1\u56ed\u91cc\u7684\u6728\u68da'.repeat(4)} ${i}`, task: { id: `sub-task-${i % 9}`, title: `Shelves ${i % 9}` } }))
    const huge = threadsHeldText({ ...own, beneath: long })!
    for (const r of long) expect(huge).toContain(r.id)
    // A task is named once, over its threads.
    for (let i = 0; i < 9; i++) expect(huge.split(`"Shelves ${i}" sub-task-${i}:`)).toHaveLength(2)
    // One opened there makes no note of its own; the next note names it, once.
    const key = heldIdentity(own, undefined, undefined)!, more = { ...own, beneath: rows(1) }
    expect(heldIdentity(more, key, 5, at(1))).toBe(key)
    expect(threadsHeldChangeText(more, key, at(1))).toContain(`${BENEATH_HEAD}\n"Shelves" sub-task-2:\n- ${rows(1)[0]!.id} "Shed shelf 0"`)
    expect(threadsHeldChangeText(more, heldKeyOf(more), at(1))).toBe('')
    // Closed there: the next note says it is open no more. One that waited on him and does no more is open still.
    expect(threadsHeldChangeText(own, heldKeyOf(more), at(1))).toMatch(new RegExp(`thread_get says which\\): ${rows(1)[0]!.id}\\.$`))
    const waits = { ...rows(1)[0]!, status: 'decide' as const }, told = heldKeyOf({ ...own, below: [...own.below, waits] })
    expect(threadsHeldChangeText(more, told, at(1))).not.toContain('Open no more')
    // A node that holds none itself hears of them.
    const none = { ...heldStateOf(NODE, [], [], NOW), beneath: rows(1) }
    expect(threadsHeldText(none)).toContain(rows(1)[0]!.id)
    expect(heldIdentity(none, undefined, undefined)).not.toBeNull()
  })

  it('names every open thread; long titles leave the one lines less room, never a title', () => {
    const many = Array.from({ length: 60 }, (_, i) => thread(i + 1, { latest: 'Dug over, the string is up', title: `A rather long garden subject title number ${i + 1} that runs past sixty characters easily` }))
    const text = threadsHeldText(heldStateOf(NODE, many, [], NOW))!
    const lines = text.split('\n').filter((l) => l.startsWith('- '))
    for (const t of many) expect(text).toContain(t.id)
    expect(lines).toHaveLength(60)
    // 60 long titles pass the room of the one lines by themselves: none carries one.
    expect(Buffer.byteLength(text, 'utf8')).toBeGreaterThan(HELD_TLDRS_BYTES)
    expect(text).not.toContain('": Dug over')
    expect(text).toContain('60 of yours to fix now')
    // Titles are cut to 60 characters.
    expect(lines.every((l) => l.length < 3 + 15 + 66 + UNREAD_MARKS.length)).toBe(true)
    // The largest text (the measured cap) and a typical one, for the hint's byte budget.
    const typical = threadsHeldText(heldStateOf(NODE, [thread(1, DECIDE), thread(2, asked(2)), thread(3), thread(4, { state: 'working', ...asked(4) }), thread(5, { state: 'working', ...asked(5) }), thread(6, { state: 'pending', ...asked(6) })], [], NOW))!
    // Three groups with their heads (WIP's says what he reads in it) and two unread counts: 1,268.
    expect(Buffer.byteLength(typical, 'utf8')).toBeLessThan(1_300)
  })
})

describe('who changed the set', () => {
  const told = (s: ThreadsHeldState) => ({ own: new Set(s.own.map((r) => r.id)), below: new Set(s.below.map((r) => r.id)) })
  const base = heldStateOf(NODE, [thread(1), thread(2)], [below(7)], NOW)

  it('its own open, close and merge are no news; another writer\'s are', () => {
    const was = told(base)
    expect(changedByOthers(was, base)).toBe(false)
    // It opened one itself.
    expect(changedByOthers(was, heldStateOf(NODE, [thread(1), thread(2), thread(3)], [below(7)], NOW))).toBe(false)
    // Walnut opened one (his message filed as a new thread, a letter).
    expect(changedByOthers(was, heldStateOf(NODE, [thread(1), thread(2), thread(3, { opener: { text: 'x', at: at(1), from: 'mail', by: 'human' } })], [below(7)], NOW))).toBe(true)
    // It closed one itself; he closed one.
    expect(changedByOthers(was, heldStateOf(NODE, [thread(1), thread(2, { closed: { how: 'dropped', at: at(1), by: ME } })], [below(7)], NOW))).toBe(false)
    expect(changedByOthers(was, heldStateOf(NODE, [thread(1), thread(2, { closed: { how: 'acked', at: at(1), by: 'human' } })], [below(7)], NOW))).toBe(true)
    // A merge it made; one Walnut made, whoever wrote the kept card last (review 2026-11-29: the target's last writer was read as the merger).
    const merged = (by: OrgThread['by'], last: OrgThread['by']) => heldStateOf(NODE, [thread(1, { was: [thread(2).id], wasBy: { [thread(2).id]: { by: by!, at: at(1) } }, by: last })], [below(7)], NOW)
    expect(changedByOthers(was, merged(ME, ME))).toBe(false)
    expect(changedByOthers(was, merged('agent', 'agent'))).toBe(true)
    expect(changedByOthers(was, merged('agent', ME))).toBe(true)
    expect(changedByOthers(was, merged(ME, 'human'))).toBe(false)
    // An older merge with no merger on record reads as someone else's.
    expect(changedByOthers(was, heldStateOf(NODE, [thread(1, { was: [thread(2).id], by: ME })], [below(7)], NOW))).toBe(true)
    // A task below opened or closed one that shows here.
    expect(changedByOthers(was, heldStateOf(NODE, [thread(1), thread(2)], [below(7), below(8)], NOW))).toBe(true)
    expect(changedByOthers(was, heldStateOf(NODE, [thread(1), thread(2)], [], NOW))).toBe(true)
  })

  it('a card it opened after the list that he then closed is news (review 2026-11-29)', () => {
    const toldAt = at(30)
    const was = told(base)
    const closedByHim = heldStateOf(NODE, [thread(1), thread(2), thread(3, { closed: { how: 'acked', at: at(10), by: 'human' } })], [below(7)], NOW)
    expect(changedByOthers(was, closedByHim, toldAt)).toBe(true)
    expect(foreignChanges(was, closedByHim, toldAt)).toEqual({ added: [], removed: [thread(3).id], back: new Set() })
    // Closed by itself, or before the list: no news.
    expect(changedByOthers(was, heldStateOf(NODE, [thread(1), thread(2), thread(3, { closed: { how: 'dropped', at: at(10), by: ME } })], [below(7)], NOW), toldAt)).toBe(false)
    expect(changedByOthers(was, heldStateOf(NODE, [thread(1), thread(2), thread(3, { closed: { how: 'acked', at: at(40), by: 'human' } })], [below(7)], NOW), toldAt)).toBe(false)
    // Merged away by Walnut after the list.
    const away = heldStateOf(NODE, [thread(1, { was: [thread(3).id], wasBy: { [thread(3).id]: { by: 'agent', at: at(5) } } }), thread(2)], [below(7)], NOW)
    expect(foreignChanges(was, away, toldAt).removed).toEqual([thread(3).id])
    // Its open ids are as they were told, so the identity names the one that went: it compares as
    // changed once, and the same state told again says nothing (review 2026-11-30).
    const toldHash = heldIdentity(base, undefined, undefined)!
    const moved = heldIdentity(closedByHim, toldHash, 10, toldAt)!
    expect(moved).not.toBe(toldHash)
    expect(moved.endsWith(`|~${thread(3).id}`)).toBe(true)
    expect(heldIdentity(closedByHim, moved, 10, at(5))).toBe(moved)
  })

  it('one that was closed and is open again is news, once, whoever opened it first and whether or not the last list still named it', () => {
    const again = heldStateOf(NODE, [thread(1), thread(2, { reopenedByHim: at(10) })], [below(7)], NOW)
    const without = heldIdentity(heldStateOf(NODE, [thread(1)], [below(7)], NOW), undefined, undefined)!, named = heldIdentity(base, undefined, undefined)!
    for (const toldHash of [without, named]) {
      expect(heldChangedSince(again, toldHash, at(30))).toBe(true)
      expect(threadsHeldChangeText(again, toldHash, at(30))).toContain(`"Garden row 2": ${NO_TLDR} (closed before, open again)`)
      const now = heldIdentity(again, toldHash, 10, at(30))!
      expect(now).not.toBe(toldHash)
      expect([heldChangedSince(again, now, at(5)), heldIdentity(again, now, 10, at(5))]).toEqual([false, now])
    }
    // News for him opened it: the same. The node did so itself: no news to it.
    expect(heldChangedSince(heldStateOf(NODE, [thread(1), thread(2, { openedAgain: { at: at(10), was: { how: 'acked', at: at(20), by: 'human' } } })], [below(7)], NOW), without, at(30))).toBe(true)
    expect(heldChangedSince(heldStateOf(NODE, [thread(1), thread(2)], [below(7)], NOW), without, at(30))).toBe(false)
  })
})

describe('the hint\'s schedule', () => {
  type Rec = { claudeSessionId: string; hintState?: SessionHintState; lastCompactUuid?: string }
  const send = (rec: Rec, s: ThreadsHeldState) => {
    const plan = planHints({ hints: effectiveHints(null).filter((h) => h.kind === 'threads-held'), target: { sessionId: rec.claudeSessionId, role: 'lead' }, record: rec, config: null, threadsHeld: s })
    rec.hintState = advanceHintState(rec.hintState, rec, plan.told, { now: Date.now() })
    lastText = plan.carried[0]?.text ?? null
    return plan.carried.length ? plan.reasons['threads-held'] : null
  }
  let lastText: string | null = null

  it('is registered on for Main, the leads and a task with Threads on, every 10 messages', () => {
    const h = findHint(null, 'threads-held')!
    expect(h).toMatchObject({ enabled: true, everyTurns: 10, placement: 'after' })
    expect(h.triggers).toEqual(['session_start', 'after_compaction', 'every_n_turns', 'on_change'])
    expect(h.triggers).not.toContain('every_turn')
  })

  /** One with its whole label, so the list asks for nothing. */
  const whole = (n: number, over: Partial<OrgThread> = {}) => thread(n, { latest: 'Dug over', description: 'One row of the garden', ...over })

  it('is whole at the start, then 10 messages later only what says something else, and nothing when nothing does', () => {
    const rec: Rec = { claudeSessionId: 's-held-1' }
    let threads = [whole(1), whole(2), whole(3)]
    const sent = Array.from({ length: 14 }, (_, i) => {
      // The node opens one of its own: no news to it.
      if (i === 4) threads = [...threads, whole(104)]
      return send(rec, heldStateOf(NODE, threads, [], NOW))
    })
    expect(sent.map((r) => r?.join() ?? '')).toEqual(['session_start', ...Array(13).fill('')])
    // One is renamed, one read by him: those two rows, once.
    threads = threads.map((t) => (t.id === thread(2).id ? { ...t, title: 'Garden rows by the wall' } : t))
    expect(send(rec, heldStateOf(NODE, threads, [], NOW))).toEqual(['every_n_turns'])
    expect(lastText).toBe(`Your list of open threads changed since you last read it (4 on it now; thread_list reads them all):\nNew or changed on it:\n- ${thread(2).id} [Needs you] "Garden rows by the wall": Dug over${UNREAD}`)
    for (let i = 0; i < 12; i++) expect(send(rec, heldStateOf(NODE, threads, [], NOW))).toBeNull()
  })

  it('what the list asks for comes back every 10 messages, with the rows it is about', () => {
    const rec: Rec = { claudeSessionId: 's-held-8' }
    const s = heldStateOf(NODE, [whole(1), thread(2)], [], NOW)
    const sent = Array.from({ length: 21 }, () => { const r = send(rec, s); return r ? lastText! : null })
    expect(sent.map((t, i) => (t ? i : -1)).filter((i) => i >= 0)).toEqual([0, 10, 20])
    expect(sent[10]).toContain(`Your 2 open threads (thread_list reads them all):\n- ${thread(2).id} [Needs you] "Garden row 2"${UNREAD_MARKS}\n1 of yours to fix now (each marked [fix: ...])`)
    expect(sent[10]).not.toContain(thread(1).id)
  })

  it('a list told before every title was in it is told whole once', () => {
    const rec: Rec = { claudeSessionId: 's-held-9', hintState: { sends: 5, told: { 'threads-held': { send: 1, hash: `held:${thread(1).id}|`, at: at(5) } } } }
    const s = heldStateOf(NODE, [whole(1)], [], NOW)
    expect(send(rec, s)).toEqual(['on_change'])
    expect(lastText).toBe(threadsHeldText(s))
    expect(send(rec, s)).toBeNull()
  })

  it('a change by someone else goes out on the next message, never on two in a row', () => {
    const rec: Rec = { claudeSessionId: 's-held-2' }
    expect(send(rec, heldStateOf(NODE, [thread(1)], [], NOW))).toEqual(['session_start'])
    // A task below opened one that shows here, right after the list: not on this message...
    expect(send(rec, heldStateOf(NODE, [thread(1)], [below(7)], NOW))).toBeNull()
    // ...on the next.
    expect(send(rec, heldStateOf(NODE, [thread(1)], [below(7)], NOW))).toEqual(['on_change'])
    // Only what changed (2026-12-23: the whole 2 KB list went out 8 times in 90 minutes for a row or two each).
    expect(lastText).toBe([
      'Your list of open threads changed since you last read it (2 on it now; thread_list reads them all):',
      'New or changed on it:',
      `- ${thread(7).id} [Needs you] "Garden row 7"${UNREAD} (task "Fence repair" sub-task-1)`,
    ].join('\n'))
    // Another one right after: not twice in a row.
    expect(send(rec, heldStateOf(NODE, [thread(1)], [below(7), below(8)], NOW))).toBeNull()
    expect(send(rec, heldStateOf(NODE, [thread(1)], [below(7), below(8)], NOW))).toEqual(['on_change'])
    expect(lastText).toContain(`- ${thread(8).id} [Needs you] "Garden row 8"`)
    expect(lastText).not.toContain(thread(7).id)
    // One that left: named by its id.
    expect(send(rec, heldStateOf(NODE, [thread(1)], [below(8)], NOW))).toBeNull()
    expect(send(rec, heldStateOf(NODE, [thread(1)], [below(8)], NOW))).toEqual(['on_change'])
    expect(lastText).toBe(`Your list of open threads changed since you last read it (2 on it now; thread_list reads them all):\nOpen no more, or on no task of yours (thread_get says which): ${thread(7).id}.`)
    Object.assign(rec, { hintState: undefined })
    expect(send(rec, heldStateOf(NODE, [thread(1)], [below(8)], NOW))).toEqual(['session_start'])
    send(rec, heldStateOf(NODE, [thread(1)], [below(7), below(8)], NOW))
    expect(send(rec, heldStateOf(NODE, [thread(1)], [below(7), below(8)], NOW))).toEqual(['on_change'])
    // Nothing changed since: quiet.
    expect(send(rec, heldStateOf(NODE, [thread(1)], [below(7), below(8)], NOW))).toBeNull()
  })

  it('told that he closed one, the node hears when he opens it again with no message', () => {
    const rec: Rec = { claudeSessionId: 's-held-back' }
    const now = () => new Date().toISOString(), say = (over: Partial<OrgThread>) => send(rec, heldStateOf(NODE, [thread(1), thread(2, over)], [], Date.now()))
    expect(say({})).toEqual(['session_start'])
    vi.advanceTimersByTime(60_000); const closed = { closed: { how: 'acked' as const, at: now(), by: 'human' as const } }
    expect([say(closed), say(closed)]).toEqual([null, ['on_change']])
    expect(lastText).toContain(`Open no more, or on no task of yours (thread_get says which): ${thread(2).id}.`)
    vi.advanceTimersByTime(60_000); const back = { reopenedByHim: now() }
    vi.advanceTimersByTime(1_000)
    expect([say(back), say(back)]).toEqual([null, ['on_change']])
    expect(lastText).toContain(`"Garden row 2": ${NO_TLDR} (closed before, open again)`)
    vi.advanceTimersByTime(1_000)
    expect([say(back), say(back)]).toEqual([null, null])
  })

  it('a fork\'s compaction tells the session itself nothing: the next note is what changed since its own last one', () => {
    const rec: Rec & { lastCompactAt?: string } = { claudeSessionId: 's-held-6', lastCompactUuid: 'c0', lastCompactAt: at(600) }
    const state = (n: number) => heldStateOf(NODE, [whole(1)], Array.from({ length: n }, (_, k) => below(40 + k)), NOW)
    send(rec, state(1))
    vi.setSystemTime(NOW + 10 * 60_000)
    const hook = planHints({ hints: effectiveHints(null).filter((h) => h.kind === 'threads-held'), target: { sessionId: rec.claudeSessionId, role: 'lead' }, record: rec, config: null, afterCompaction: true, threadsHeld: state(2) })
    rec.hintState = advanceHintState(rec.hintState, rec, hook.told, { now: Date.now() - 45_000, byHook: true, count: false })
    send(rec, state(2)); send(rec, state(2))
    expect(lastText).toContain('Your list of open threads changed')
    expect(lastText).toContain(thread(41).id)
    // 40 new at once: the list, not a note of 40 rows.
    send(rec, state(42)); send(rec, state(42)); send(rec, state(42))
    expect(lastText === null || /^Your 43 open threads by the status/.test(lastText)).toBe(true)
  })

  it('a thread that moved to a task below is new on the list, never off it', () => {
    const rec: Rec = { claudeSessionId: 's-held-7' }
    send(rec, heldStateOf(NODE, [thread(1), thread(2)], [], NOW))
    const moved = heldStateOf(NODE, [thread(1)], [{ ...thread(2, DECIDE), owner: { task_id: 'sub-task-1', title: 'Fence repair' } }], NOW)
    send(rec, moved)
    expect(send(rec, moved)).toEqual(['on_change'])
    expect(lastText).toContain(`- ${thread(2).id} [Needs you]`)
    expect(lastText).not.toContain('Open no more')
  })

  it('never on a node with no open thread', () => {
    const rec: Rec = { claudeSessionId: 's-held-3' }
    for (let i = 0; i < 12; i++) expect(send(rec, heldStateOf(NODE, [], [], NOW))).toBeNull()
  })

  it('after a compaction it is stated whatever it was told', () => {
    const rec: Rec = { claudeSessionId: 's-held-4' }
    send(rec, heldStateOf(NODE, [thread(1)], [], NOW))
    const plan = planHints({ hints: effectiveHints(null), target: { sessionId: rec.claudeSessionId, role: 'lead' }, record: rec, config: null, afterCompaction: true, threadsHeld: heldStateOf(NODE, [thread(1)], [], NOW) })
    expect(plan.carried.find((c) => c.kind === 'threads-held')?.text).toContain(thread(1).id)
  })
})

describe('thread_create\'s answer', () => {
  const row = (n: number, over: Partial<HeldRow> = {}): HeldRow => ({ id: `th-${hex(n)}`, title: `Garden row ${n}`, status: 'read', updatedAt: at(n), ...over })

  it('lists the other open threads newest first, a named task\'s marked, and how to join one', () => {
    const r = createdAnswer(row(1).id, [row(1), row(3, { status: 'decide' }), row(2, { task: { id: 'sub-task-1', title: 'Fence repair' } })])!
    expect(r.open_threads).toEqual([
      `${row(2).id} [Needs you] "Garden row 2" on task sub-task-1`,
      `${row(3).id} [Needs you] "Garden row 3"`,
    ])
    expect(r.same_matter).toBe(`If the new thread is the same matter as one of these open threads, join them: thread_update {"id":"${row(1).id}","merge_into":"<that id>","left_open":"..."}.`)
    // A session that writes card lines is named the call too: a line's merge= merges nothing.
    expect(createdAnswer(row(1).id, [row(2)])!.same_matter).not.toContain('<walnut-card')
  })

  it('caps its lines and says how many more; none when it holds no other', () => {
    const rows = Array.from({ length: 40 }, (_, i) => row(i + 2, { title: `A long garden subject title number ${i} that runs past sixty characters for sure` }))
    const r = createdAnswer(row(1).id, rows)!
    expect(r.open_threads.length).toBeLessThanOrEqual(CREATED_LINES_MAX + 1)
    expect(r.open_threads.at(-1)).toMatch(/^and \d+ more: thread_list$/)
    expect(createdAnswer(row(1).id, [row(1)])).toBeNull()
  })
})
