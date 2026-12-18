/**
 * threads_explicit_open (src/core/org/thread-explicit-open.ts): the pure parts of a thread opened for
 * his chat by one call, the rule and the note it changes, and the open-thread list with each one line.
 */
import { describe, it, expect, afterEach } from 'vitest'
import { applyDescription, chatOpenRefusal, openForChat, takenByOpen, THREAD_DESCRIPTION_MAX } from '../../../src/core/org/thread-explicit-open.js'
import { setAgentFiles, setChatFirst, setExplicitOpen, explicitOpenNow } from '../../../src/core/org/thread-agent-files-switch.js'
import { AGENT_FILES_TAG_RULE, AGENT_OPENS_MARK, AGENT_OPENS_TAG_RULE, ONE_MATTER_TAG_RULE } from '../../../src/core/org/thread-rules.js'
import { withAgentFiles } from '../../../src/core/sessions/session-context.js'
import { heldStateOf, threadsHeldText } from '../../../src/core/org/threads-held.js'
import { MIGRATION_NOTES, MIGRATION_NOTE_MAX_BYTES } from '../../../src/core/sessions/migration-notes.js'
import type { OrgThread, ThreadsFile } from '../../../src/core/org/threads-model.js'

const SID = 'sess-a'
const at = (m: number) => `2026-12-18T10:${String(m).padStart(2, '0')}:00.000Z`
const msg = (id: string, m: number, sid = SID) => ({ id, text: `words ${id}`, at: at(m), via: 'chat', sid })
const provisional = (id: string, m: number, sid = SID): OrgThread => ({
  id, title: `words ${id}`, state: 'new', messages: [msg(`tm-${id.slice(3)}`, m, sid)], createdAt: at(m), updatedAt: at(m), forNow: at(m), chatOnly: at(m),
} as unknown as OrgThread)
const input = { title: 'Compost', tldr: 'Turn it weekly.', description: 'How often to turn the heap.' }
const fresh = (): OrgThread => ({ id: 'th-f00d00', title: 'x', state: 'working', messages: [], createdAt: at(9), updatedAt: at(9) } as unknown as OrgThread)

function on(explicit: boolean) { setAgentFiles(true); setChatFirst(true); setExplicitOpen(explicit) }
afterEach(() => { setAgentFiles(false); setChatFirst(false); setExplicitOpen(false) })

describe('which of his messages a create takes', () => {
  it('only his chat-only messages to the calling session, not still queued, oldest first', () => {
    const threads = [provisional('th-bbbb01', 2), provisional('th-aaaa01', 1), provisional('th-cccc01', 3, 'sess-other'), { ...provisional('th-dddd01', 4), chatOnly: undefined } as OrgThread, provisional('th-eeee01', 5)]
    expect(takenByOpen(threads, SID, new Set(['th-eeee01'])).map((t) => t.id)).toEqual(['th-aaaa01', 'th-bbbb01'])
  })
  it('none when the queue cannot be read', () => {
    expect(takenByOpen([provisional('th-aaaa01', 1)], SID, 'all')).toEqual([])
  })
})

describe('the open', () => {
  const merge = (file: ThreadsFile, from: string, into: string) => {
    const moved = file.threads.find((t) => t.id === from)!
    return { file: { ...file, threads: file.threads.filter((t) => t.id !== from).map((t) => (t.id === into ? { ...t, messages: [...t.messages, ...moved.messages] } : t)) } }
  }
  it('makes the oldest taken thread the new one, joins the rest, and takes the marks off', () => {
    const file = { taskId: 'task-1', threads: [provisional('th-aaaa01', 1), provisional('th-bbbb01', 2)] } as unknown as ThreadsFile
    const { file: next, out } = openForChat(file, input, ['th-aaaa01', 'th-bbbb01'], 'task:task-1', at(5), fresh, merge)
    expect(next.threads).toHaveLength(1)
    expect(out.thread).toMatchObject({ id: 'th-aaaa01', title: 'Compost', titled: true, state: 'working', latest: 'Turn it weekly.', description: 'How often to turn the heap.' })
    expect(out.thread.forNow).toBeUndefined()
    expect(out.thread.chatOnly).toBeUndefined()
    expect(out.took.map((m) => m.id)).toEqual(['tm-aaaa01', 'tm-bbbb01'])
  })
  it('opens a fresh thread when none is taken', () => {
    const { file: next, out } = openForChat({ taskId: 'task-1', threads: [] } as unknown as ThreadsFile, input, [], 'task:task-1', at(5), fresh, merge)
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
    expect(threadsHeldText(s, true)).toContain('- th-bbbb01 "Mulch"\n')
    expect(threadsHeldText(s, false)).not.toContain('Turn it weekly.')
  })
})
