/**
 * threads_explicit_open: the open-thread list is due every 10 messages or HELD_WAKE_MS after the last
 * one, counted from that list, never from the last word (2026-12-18, his design page); a node that sends
 * nothing in that time is woken once with a note that carries it (src/core/org/threads-held-wake.ts).
 * Each row says how many replies on it he has not read. Off: as before. Made-up garden data.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import { HELD_WAKE_MS, NO_DESCRIPTION, heldChangedSince, heldIdentity, heldStateOf, threadsHeldText } from '../../../src/core/org/threads-held.js'
import { heldWakeDue, heldWakeMessage } from '../../../src/core/org/threads-held-wake.js'
import { setAgentFiles, setChatFirst, setExplicitOpen } from '../../../src/core/org/thread-agent-files-switch.js'
import type { SessionHintState } from '../../../src/core/types.js'
import { setReadsNothingRead } from '../../../src/core/org/thread-view.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'

const NODE = 'node-garden'
const NOW = Date.parse('2026-12-18T12:00:00Z')
const ago = (ms: number) => new Date(NOW - ms).toISOString()
const thread = (n: number, over: Partial<OrgThread> = {}): OrgThread => ({
  id: `th-0a1d0000000${n}`, title: `Seed tray ${n}`, state: 'working', messages: [], createdAt: ago(9e6), updatedAt: ago(60_000), latest: `Seed tray ${n}: watered, waits on sprouts`, ...over,
}) as OrgThread
const hints = (toldAgoMs: number): Pick<{ hintState: SessionHintState }, 'hintState'> => ({ hintState: { sends: 12, told: { 'threads-held': { send: 11, hash: 'x', at: ago(toldAgoMs) } } } })
function on(x: boolean) { setAgentFiles(true); setChatFirst(true); setExplicitOpen(x) }
afterEach(() => { setAgentFiles(false); setChatFirst(false); setExplicitOpen(false) })

describe('the open-thread list four hours on', () => {
  const s = () => heldStateOf(NODE, [thread(1), thread(2)], [], NOW)
  it('is due on any message once the list it was told is four hours old, one message after it too', () => {
    on(true)
    const told = heldIdentity(s(), undefined, undefined)!
    expect(heldIdentity(s(), told, 1, ago(60_000), NOW)).toBe(told)
    expect(heldIdentity(s(), told, 1, ago(HELD_WAKE_MS), NOW)).not.toBe(told)
    on(false)
    expect(heldIdentity(s(), told, 1, ago(HELD_WAKE_MS), NOW)).toBe(told)
  })
  it('a session told it four hours ago is due a wake, once per four hours; a newer list or none is not', () => {
    on(true)
    expect(heldWakeDue(hints(HELD_WAKE_MS), NODE, NOW, new Map())).toBe(true)
    expect(heldWakeDue(hints(HELD_WAKE_MS), NODE, NOW, new Map([[NODE, NOW - 60_000]]))).toBe(false)
    expect(heldWakeDue(hints(HELD_WAKE_MS - 60_000), NODE, NOW, new Map())).toBe(false)
    expect(heldWakeDue({ hintState: { sends: 0, told: {} } }, NODE, NOW, new Map())).toBe(false)
    // No message after the list: it holds that list already, never woken (2026-12-19: 193 wakes of 108 mostly idle nodes in six hours).
    const quiet = hints(HELD_WAKE_MS * 100); quiet.hintState.sends = 11
    expect(heldWakeDue(quiet, NODE, NOW, new Map())).toBe(false)
    on(false)
    expect(heldWakeDue(hints(HELD_WAKE_MS), NODE, NOW, new Map())).toBe(false)
  })
  it('wakes only for a list changed through someone else since it was told; an unreadable told hash never wakes', () => {
    on(true)
    const told = heldIdentity(s(), undefined, undefined)!
    expect(heldChangedSince(s(), told, ago(HELD_WAKE_MS))).toBe(false)
    expect(heldChangedSince(heldStateOf(NODE, [thread(1), thread(2), thread(3)], [], NOW), told, ago(HELD_WAKE_MS))).toBe(true)
    expect(heldChangedSince(s(), 'x', ago(HELD_WAKE_MS))).toBe(false)
  })
  it('the note says how long and asks only for what changed', () => {
    const m = heldWakeMessage(4)
    expect(m).toContain('4 hours since your last list of open threads')
    expect(m).toContain('thread_update')
  })
  it('each row says how many replies on it he has not read', () => {
    on(true); setReplyIsCard(true); setReplyTag(true); setReadsNothingRead(() => true)
    const reply = (id: string, min: number) => ({ id, text: `how are the seedlings at ${min}?`, via: 'chat', readsNothing: true, at: ago(min * 60_000), answer: { text: `${min} sprouted.`, at: ago(min * 60_000 - 30_000), part: true } })
    const withUnread = thread(3, { state: 'answered', messages: [reply('tm-0a1d00000001', 9), reply('tm-0a1d00000002', 5)] as never })
    const text = threadsHeldText(heldStateOf(NODE, [withUnread], [], NOW))!
    setReplyIsCard(false); setReplyTag(false); setReadsNothingRead(() => false)
    expect(text).toContain('th-0a1d00000003 "Seed tray 3": Seed tray 3: watered, waits on sprouts [2 unread by him]')
  })
})

describe('a thread with no description', () => {
  it('its row says so and a line of the list asks for each; one with a description, a task below\'s, or the switch off says nothing', () => {
    on(true)
    const below = { ...thread(5), owner: { task_id: 'task-shed', title: 'Shed' } }
    const text = threadsHeldText(heldStateOf(NODE, [thread(1), thread(2, { description: 'Trays by the south window, watered daily.' })], [below], NOW))!
    expect(text).toContain(`th-0a1d00000001 "Seed tray 1": Seed tray 1: watered, waits on sprouts ${NO_DESCRIPTION}`)
    expect(text).toContain(`1 of yours have no description (marked ${NO_DESCRIPTION}): write each now`)
    expect(text).toContain('thread_update {"id":"<id>","description":"<')
    const row = (id: string) => text.split('\n').find((l) => l.startsWith(`- ${id} `))!
    expect(row('th-0a1d00000002')).toBeTruthy()
    expect(row('th-0a1d00000002')).not.toContain(NO_DESCRIPTION)
    expect(row('th-0a1d00000005')).toContain('task-shed')
    expect(row('th-0a1d00000005')).not.toContain(NO_DESCRIPTION)
    // Blank words are no description.
    expect(threadsHeldText(heldStateOf(NODE, [thread(3, { description: '  ' })], [], NOW))).toContain(NO_DESCRIPTION)
    const described = threadsHeldText(heldStateOf(NODE, [thread(2, { description: 'Trays by the south window.' })], [], NOW))!
    expect(described).not.toContain('no description')
    on(false)
    expect(threadsHeldText(heldStateOf(NODE, [thread(1)], [], NOW)) ?? '').not.toContain(NO_DESCRIPTION)
  })
})

describe('the pass that wakes a node', () => {
  it('wakes a due node once; leaves one the user stopped, one in a turn, one with no open thread; stops after a wake carried no list', async () => {
    vi.resetModules()
    const sessions: Record<string, Array<Record<string, unknown>>> = {}
    const sent: string[] = []
    const heldOpen = new Set(['n-due', 'n-stopped', 'n-turn', 'n-listless'])
    vi.doMock('../../../src/core/config-manager.js', () => ({ getConfig: async () => ({}) }))
    vi.doMock('../../../src/core/session-tracker.js', () => ({ getSessionsForTask: async (id: string) => sessions[id] ?? [] }))
    vi.doMock('../../../src/core/routines/session-target.js', () => ({ pickDeliverySession: (s: unknown[]) => s[0] }))
    vi.doMock('../../../src/core/org/thread-recheck.js', () => ({
      personStopped: (s: { stoppedByHim?: boolean }) => !!s.stoppedByHim,
      inTurnNow: async (s: { inTurn?: boolean }) => !!s.inTurn,
      sendThreadNote: async (sid: string) => {
        sent.push(sid)
        // A send that carries the list moves its told time (hint-send.ts advanceHintState); the listless one does not.
        for (const list of Object.values(sessions)) for (const r of list) if (r.claudeSessionId === sid && sid !== 's-listless') r.hintState = { sends: 13, told: { 'threads-held': { send: 13, hash: 'y', at: new Date(NOW).toISOString() } } }
      },
    }))
    // n-same's list is as it was told: nothing changed through someone else, so it is not woken.
    heldOpen.add('n-same')
    vi.doMock('../../../src/core/org/threads-held.js', async (orig) => ({ ...(await orig<typeof import('../../../src/core/org/threads-held.js')>()), threadsHeldFor: async (t: { id: string }) => (heldOpen.has(t.id) ? { node: t.id, own: [{ id: 'th-0a1d000000aa', title: 'Seed tray', state: 'working', updatedAt: ago(1) }], below: [], closedDay: 0, openedBy: t.id === 'n-same' ? { 'th-0a1d000000aa': `task:${t.id}` } : {}, endedBy: {}, endedAt: {} } : null) }))
    const sw = await import('../../../src/core/org/thread-agent-files-switch.js')
    sw.setAgentFiles(true); sw.setChatFirst(true); sw.setExplicitOpen(true)
    const wake = await import('../../../src/core/org/threads-held-wake.js')
    const four = { ...hints(HELD_WAKE_MS).hintState, told: { 'threads-held': { send: 11, hash: 'held:|', at: ago(HELD_WAKE_MS) } } }
    for (const [id, more] of [['n-due', {}], ['n-stopped', { stoppedByHim: true }], ['n-turn', { inTurn: true }], ['n-none', {}], ['n-listless', {}], ['n-same', {}]] as const) {
      sessions[id] = [{ claudeSessionId: id.replace('n-', 's-'), hintState: structuredClone(four), ...more }]
    }
    const nodes = Object.keys(sessions).map((id) => ({ id })) as never
    expect((await wake.runHeldWake(nodes, NOW)).sort()).toEqual(['n-due', 'n-listless'])
    expect(sent.sort()).toEqual(['s-due', 's-listless'])
    // Next pass: the woken one was told the list now; the listless one is not woken again.
    expect(await wake.runHeldWake(nodes, NOW + 60_000)).toEqual([])
    // Four hours on with no message since the list: the woken one holds it and is not woken again.
    expect(await wake.runHeldWake(nodes, NOW + HELD_WAKE_MS + 60_000)).toEqual([])
    sw.setAgentFiles(false); sw.setChatFirst(false); sw.setExplicitOpen(false)
    vi.doUnmock('../../../src/core/config-manager.js'); vi.doUnmock('../../../src/core/session-tracker.js'); vi.doUnmock('../../../src/core/routines/session-target.js'); vi.doUnmock('../../../src/core/org/thread-recheck.js'); vi.doUnmock('../../../src/core/org/threads-held.js')
  })
})
