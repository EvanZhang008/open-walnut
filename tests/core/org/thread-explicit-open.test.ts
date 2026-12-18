/**
 * threads_explicit_open (src/core/org/thread-explicit-open.ts): the pure parts of a thread opened for
 * his chat by one call, the rule and the note it changes, and the open-thread list with each one line.
 */
import { describe, it, expect, afterEach } from 'vitest'
import { chatOpenRefusal, openForChat, takenByOpen } from '../../../src/core/org/thread-explicit-open.js'
import { applyDescription, latestFollowsState } from '../../../src/core/org/thread-latest-write.js'
import { THREAD_DESCRIPTION_MAX } from '../../../src/core/org/threads-model-facts.js'
import { setAgentFiles, setChatFirst, setExplicitOpen, explicitOpenNow } from '../../../src/core/org/thread-agent-files-switch.js'
import { AGENT_FILES_TAG_RULE, AGENT_OPENS_MARK, AGENT_OPENS_TAG_RULE, ONE_MATTER_TAG_RULE } from '../../../src/core/org/thread-rules.js'
import { withAgentFiles } from '../../../src/core/sessions/session-context.js'
import { heldIdentity, heldStateOf, threadsHeldDelta, threadsHeldText } from '../../../src/core/org/threads-held.js'
import { MIGRATION_NOTES, MIGRATION_NOTE_MAX_BYTES } from '../../../src/core/sessions/migration-notes.js'
import { effectiveHints } from '../../../src/core/hints/hint-registry.js'
import { advanceHintState, planHints } from '../../../src/core/hints/hint-send.js'
import { threadQuestionOf } from '../../../src/core/sessions/status-thread-question.js'
import type { SessionHintState } from '../../../src/core/types.js'
import { setReply, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { threadRead, threadRow } from '../../../src/ops/org-answer-shapes.js'

const SID = 'sess-a'
const at = (m: number) => `2026-12-18T10:${String(m).padStart(2, '0')}:00.000Z`
const msg = (id: string, m: number, sid = SID) => ({ id, key: `qm-${id}`, text: `words ${id}`, at: at(m), via: 'chat', sid })
const provisional = (id: string, m: number, sid = SID): OrgThread => ({
  id, title: `words ${id}`, state: 'new', messages: [msg(`tm-${id.slice(3)}`, m, sid)], createdAt: at(m), updatedAt: at(m), forNow: at(m), chatOnly: at(m),
} as unknown as OrgThread)
const input = { title: 'Compost', tldr: 'Turn it weekly.', description: 'How often to turn the heap.' }
const fresh = (): OrgThread => ({ id: 'th-f00d00', title: 'x', state: 'working', messages: [], createdAt: at(9), updatedAt: at(9) } as unknown as OrgThread)

function on(explicit: boolean) { setAgentFiles(true); setChatFirst(true); setExplicitOpen(explicit) }
afterEach(() => { setAgentFiles(false); setChatFirst(false); setExplicitOpen(false) })

describe('which of his messages a create takes', () => {
  it('only his chat-only messages to the calling session, read already, still chat as a turn end reads it, oldest first', () => {
    const threads = [
      provisional('th-bbbb01', 2), provisional('th-aaaa01', 1), provisional('th-cccc01', 3, 'sess-other'),
      { ...provisional('th-dddd01', 4), chatOnly: undefined } as OrgThread,
      provisional('th-eeee01', 5),
      { ...provisional('th-ffff01', 6), apart: { reason: 'own subject', at: at(6), by: 'task:t', from: [] } } as unknown as OrgThread,
      provisional('th-abab01', 7), { ...provisional('th-acac01', 8), branchOf: { id: 'th-abab01' } } as unknown as OrgThread,
    ]
    // th-eeee01's row still waits in the queue; th-abab01 has a thread hung under it.
    expect(takenByOpen(threads, SID, new Set(['qm-tm-eeee01'])).map((t) => t.id)).toEqual(['th-aaaa01', 'th-bbbb01'])
  })
  it('none when the queue cannot be read', () => {
    expect(takenByOpen([provisional('th-aaaa01', 1)], SID, 'all')).toEqual([])
  })
})

describe('the open', () => {
  it('makes the taken thread the new one and takes its marks off; another of the turn is left for the turn end', () => {
    const file = { taskId: 'task-1', threads: [provisional('th-aaaa01', 1), provisional('th-bbbb01', 2)] } as unknown as ThreadsFile
    const { file: next, out } = openForChat(file, input, 'th-aaaa01', 'task:task-1', at(5), fresh)
    expect(next.threads).toHaveLength(2)
    expect(out.thread).toMatchObject({ id: 'th-aaaa01', title: 'Compost', titled: true, state: 'working', latest: 'Turn it weekly.', description: 'How often to turn the heap.' })
    expect(out.thread.chatOpenedBy, 'the node is the one that made it a thread').toBe('task:task-1')
    expect(out.thread.forNow).toBeUndefined()
    expect(out.thread.chatOnly).toBeUndefined()
    expect(out.took.map((m) => m.id)).toEqual(['tm-aaaa01'])
    expect(next.threads.find((t) => t.id === 'th-bbbb01')!.chatOnly).toBeTruthy()
  })
  it('opens a fresh thread when none is taken', () => {
    const { file: next, out } = openForChat({ taskId: 'task-1', threads: [] } as unknown as ThreadsFile, input, undefined, 'task:task-1', at(5), fresh)
    expect(next.threads.map((t) => t.id)).toEqual(['th-f00d00'])
    expect(out.took).toEqual([])
    expect(out.thread.latest).toBe('Turn it weekly.')
  })
  it('refuses a create missing a field, naming it', () => {
    expect(chatOpenRefusal({ title: 'Compost', tldr: ' ' })).toContain('needs tldr, description')
    expect(chatOpenRefusal(input)).toBeNull()
  })
  it('cuts a description to its cap and clears it on ""', () => {
    const t = { description: 'old' } as OrgThread
    applyDescription(t, 'x'.repeat(THREAD_DESCRIPTION_MAX + 50))
    expect(t.description!.length).toBe(THREAD_DESCRIPTION_MAX)
    applyDescription(t, undefined)
    expect(t.description).toBeDefined()
    applyDescription(t, '')
    expect(t.description).toBeUndefined()
  })
})

describe('the one line', () => {
  it('new words of the reply keep the TL;DR, with no time older than theirs; off, they take it off as before', () => {
    on(true)
    const t = { latest: 'Turn it weekly.', latest_at: at(1) } as OrgThread
    setReply(t, 'Every week or two.', 'task:task-1', undefined)
    expect(t.latest).toBe('Turn it weekly.')
    expect(t.latest_at).toBeUndefined()
    // A state move after it that gives no line keeps it too (thread-latest-write.ts latestFollowsState).
    const before = { taskId: 't', threads: [{ ...t, id: 'th-aaaa01', state: 'answered' }] } as unknown as ThreadsFile
    const moved = { taskId: 't', threads: [{ ...t, id: 'th-aaaa01', state: 'working' }] } as unknown as ThreadsFile
    expect(latestFollowsState(before, moved).threads[0]!.latest).toBe('Turn it weekly.')
    on(false)
    expect(latestFollowsState(before, moved).threads[0]!.latest).toBeUndefined()
    const u = { latest: 'Turn it weekly.', latest_at: at(1) } as OrgThread
    setReply(u, 'Every week or two.', 'task:task-1', undefined)
    expect(u.latest).toBeUndefined()
  })
})

describe('the rule and the note', () => {
  it('in force only with chat first in force', () => {
    setExplicitOpen(true)
    expect(explicitOpenNow()).toBe(false)
    on(true)
    expect(explicitOpenNow()).toBe(true)
  })
  it('the card rule says thread_create with the switch on, the offered id with it off', () => {
    on(true)
    const text = withAgentFiles(`x ${ONE_MATTER_TAG_RULE} y`)
    expect(text).toContain(AGENT_OPENS_TAG_RULE)
    expect(text).not.toContain('offered id')
    on(false)
    expect(withAgentFiles(`x ${ONE_MATTER_TAG_RULE} y`)).toContain(AGENT_FILES_TAG_RULE)
  })
  it('a running session is told once, within the note cap, and the old note gives way', () => {
    const note = MIGRATION_NOTES.find((n) => n.id === 'threads_explicit_open')!
    expect(note.rule).toBe(AGENT_OPENS_MARK)
    expect(Buffer.byteLength(note.text)).toBeLessThanOrEqual(MIGRATION_NOTE_MAX_BYTES)
    on(true)
    expect(note.inForce()).toBe(true)
    expect(MIGRATION_NOTES.find((n) => n.id === 'threads_chat_first')!.inForce()).toBe(false)
    on(false)
    expect(note.inForce()).toBe(false)
    expect(MIGRATION_NOTES.find((n) => n.id === 'threads_chat_first')!.inForce()).toBe(true)
  })
})

describe('the open-thread list', () => {
  const threads = [
    { id: 'th-aaaa01', title: 'Compost', state: 'working', messages: [], createdAt: at(1), updatedAt: at(2), latest: 'Turn it weekly.' },
    { id: 'th-bbbb01', title: 'Mulch', state: 'answered', messages: [], createdAt: at(1), updatedAt: at(3) },
  ] as unknown as OrgThread[]
  it('each line carries its one line with the switch on, and not off', () => {
    const s = heldStateOf('task-1', threads, [], Date.parse(at(10)))
    expect(threadsHeldText(s, true)).toContain('- th-aaaa01 "Compost": Turn it weekly.')
    // One with no line yet: the list says so, and its head asks the node to write it (his #213: maintained like a task).
    expect(threadsHeldText(s, true)).toContain('- th-bbbb01 "Mulch": (no TL;DR yet)')
    expect(threadsHeldText(s, true)).toContain('1 of yours has no TL;DR: write each now in your own words, never a reply\'s sentence nor a cause no reply gave, thread_update {"id":"<id>","tldr":')
    expect(threadsHeldText(s, false)).not.toContain('Turn it weekly.')
    expect(threadsHeldText(s, false)).not.toContain('TL;DR')
  })
  it('his chat held while the turn runs is no row and no news; a thread the node made of his chat is no news to it', () => {
    const adopted = { ...provisional('th-cccc01', 4), chatOnly: undefined, forNow: undefined, title: 'Kitchen scraps', latest: 'Eggshells are fine.', chatOpenedBy: 'task:task-1' } as OrgThread
    const told = heldStateOf('task-1', threads, [], Date.parse(at(10)), false, (t) => !!t.chatOnly)
    const toldKey = heldIdentity(told, undefined, undefined)!
    const now = heldStateOf('task-1', [...threads, provisional('th-dddd01', 5), adopted], [], Date.parse(at(11)), false, (t) => !!t.chatOnly)
    expect(now.own.map((r) => r.id)).not.toContain('th-dddd01')
    expect(threadsHeldText(now, true)).not.toContain('th-dddd01')
    expect(heldIdentity(now, toldKey, 5, at(10)), 'nothing changed through someone else').toBe(toldKey)
    // The switch off: the list as before, the held chat a row of it.
    expect(heldStateOf('task-1', [...threads, provisional('th-dddd01', 5)], [], Date.parse(at(11)), false, () => false).own.map((r) => r.id)).toContain('th-dddd01')
  })
  it('a change through someone else names each new thread with its one line', () => {
    const told = heldStateOf('task-1', threads, [], Date.parse(at(10)), false, (t) => !!t.chatOnly)
    const toldKey = heldIdentity(told, undefined, undefined)!
    const byHim = { id: 'th-eeee02', title: 'Leaves', state: 'new', messages: [], opener: { text: 'x', at: at(11), from: 'task', by: 'task:other' }, createdAt: at(11), updatedAt: at(11), latest: 'Rake them into the heap.' } as unknown as OrgThread
    const now = heldStateOf('task-1', [...threads, byHim], [], Date.parse(at(12)), false, (t) => !!t.chatOnly)
    expect(threadsHeldDelta(now, toldKey, at(10), true)).toContain('+ th-eeee02 "Leaves": Rake them into the heap.')
    expect(threadsHeldDelta(now, toldKey, at(10), false)).not.toContain('Rake them')
  })
})

describe('the whole list, again on a change', () => {
  type Rec = { claudeSessionId: string; hintState?: SessionHintState }
  const ME = 'task:node-1'
  const t = (n: number, over: Partial<OrgThread> = {}) => ({ id: `th-${String(n).padStart(12, '0')}`, title: `Bed ${n}`, state: 'answered', messages: [], createdAt: at(1), updatedAt: at(n), latest: `Bed ${n} is dug.`, opener: { text: 'x', at: at(1), from: 'node', by: ME }, ...over } as unknown as OrgThread)
  const send = (rec: Rec, threads: OrgThread[]) => {
    const plan = planHints({ hints: effectiveHints(null).filter((h) => h.kind === 'threads-held'), target: { sessionId: rec.claudeSessionId, role: 'lead' }, record: rec as never, config: null, threadsHeld: heldStateOf('node-1', threads, [], Date.parse(at(30))) })
    rec.hintState = advanceHintState(rec.hintState, rec as never, plan.told, { now: Date.parse(at(30)) })
    return plan.carried[0]?.text ?? null
  }
  it('a change through someone else sends the whole list with each one line, so the next 10 count from a whole one', () => {
    on(true)
    const rec: Rec = { claudeSessionId: 's-explicit-held' }
    expect(send(rec, [t(1)])).toMatch(/^Your 1 open threads/)
    send(rec, [t(1)])
    const byOther = t(2, { opener: { text: 'y', at: at(2), from: 'task', by: 'task:other' } })
    const text = send(rec, [t(1), byOther])!
    expect(text).toMatch(/^Your 2 open threads/)
    expect(text).toContain('"Bed 2": Bed 2 is dug.')
    on(false)
    const old: Rec = { claudeSessionId: 's-old-held' }
    send(old, [t(1)]); send(old, [t(1)])
    expect(send(old, [t(1), byOther])).toMatch(/^Your open threads changed through someone else/)
  })
})

describe('the status question opens no thread', () => {
  it('asks for no new subject with the switch on, and does with it off', () => {
    const mem = { carded: new Set<string>(), dropped: new Set<string>(), last: new Map<string, number>() }
    const file = { taskId: 't', threads: [] } as unknown as ThreadsFile
    on(true)
    expect(threadQuestionOf(file, {}, mem).block).not.toContain('FOR_USER_THREAD_NEW')
    on(false)
    expect(threadQuestionOf(file, {}, mem).block).toContain('FOR_USER_THREAD_NEW')
  })
})

describe('the node reads each thread\'s one line', () => {
  it('thread_list and thread_get name it, null when there is none, and thread_get the description', () => {
    const t = { id: 'th-aaaa01', title: 'Compost', state: 'working', messages: [], latest: 'Turn it weekly.', description: 'How often to turn the heap.' } as unknown as OrgThread
    expect(threadRow(t).tldr).toBe('Turn it weekly.')
    expect(threadRow({ ...t, latest: undefined }).tldr).toBeNull()
    expect(threadRead(t)).toMatchObject({ tldr: 'Turn it weekly.', description: 'How often to turn the heap.' })
    expect(threadRead({ ...t, latest: undefined }).tldr).toBeNull()
  })
})
