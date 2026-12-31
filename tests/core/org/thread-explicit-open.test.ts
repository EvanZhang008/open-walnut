/**
 * A thread opened for a chat by one call (src/core/org/thread-explicit-open.ts, on for everyone with
 * Threads; formerly the experiment threads_explicit_open): its pure parts, the list of open
 * threads a first call answers on a node that holds any, the rule and the note, and the open-thread
 * list with each one line.
 */
import { choiceOptions } from '../../helpers/choice-card.js'
import { describe, it, expect } from 'vitest'
import { chatAttachedWords, chatChoiceLines, chatChoiceWords, chatOpenChoices, chatOpenRefusal, chatOpenedWords, chatTakes, openForChat, separateReasonGiven, takenByOpen } from '../../../src/core/org/thread-explicit-open.js'
import { requestNumbers } from '../../../src/lib/card-said-places.js'
import fs from 'node:fs'
import path from 'node:path'
import { applyDescription } from '../../../src/core/org/thread-latest-write.js'
import { THREAD_DESCRIPTION_MAX } from '../../../src/core/org/threads-model-facts.js'
import { AGENT_OPENS_MARK, AGENT_OPENS_TAG_RULE } from '../../../src/core/org/thread-rules.js'
import { THREADS_RULE_FORMS } from '../../../src/core/sessions/session-context.js'
import { heldIdentity, heldStateOf, threadsHeldText } from '../../../src/core/org/threads-held.js'
import { MIGRATION_NOTES, MIGRATION_NOTE_MAX_BYTES } from '../../../src/core/sessions/migration-notes.js'
import { effectiveHints } from '../../../src/core/hints/hint-registry.js'
import { advanceHintState, planHints } from '../../../src/core/hints/hint-send.js'
import { threadQuestionOf } from '../../../src/core/sessions/status-thread-question.js'
import type { SessionHintState } from '../../../src/core/types.js'
import { mergeThreads, setReply, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { threadRead, threadRow } from '../../../src/ops/org-answer-shapes.js'

const SID = 'sess-a'
const at = (m: number) => `2026-12-18T10:${String(m).padStart(2, '0')}:00.000Z`
const msg = (id: string, m: number, sid = SID) => ({ id, key: `qm-${id}`, text: `words ${id}`, at: at(m), via: 'chat', sid })
const provisional = (id: string, m: number, sid = SID): OrgThread => ({
  id, title: `words ${id}`, state: 'new', messages: [msg(`tm-${id.slice(3)}`, m, sid)], createdAt: at(m), updatedAt: at(m), forNow: at(m), chatOnly: at(m),
} as unknown as OrgThread)
const input = { title: 'Compost', tldr: 'Turn it weekly.', description: 'How often to turn the heap.' }
const fresh = (): OrgThread => ({ id: 'th-f00d00', title: 'x', state: 'working', messages: [], createdAt: at(9), updatedAt: at(9) } as unknown as OrgThread)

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
    // Counted as the node's open for his chat too (thread-benchmark-rules.ts), holding a message of his or none.
    expect(out.thread.chatOpenedBy).toBe('task:task-1')
  })
  it('opened apart from the open threads it was shown: its reason is kept as the node\'s word', () => {
    const { out } = openForChat({ taskId: 'task-1', threads: [] } as unknown as ThreadsFile, { ...input, apart: { reason: ' Mulch is not compost. ', from: ['th-aaaa01'] } }, undefined, 'task:task-1', at(5), fresh)
    expect(out.thread.apart).toEqual({ reason: 'Mulch is not compost.', at: at(5), by: 'task:task-1', from: ['th-aaaa01'] })
    expect(openForChat({ taskId: 'task-1', threads: [] } as unknown as ThreadsFile, input, undefined, 'task:task-1', at(5), fresh).out.thread.apart).toBeUndefined()
  })
  // Review 2026-12-20 C10: the reason is the node's word that it is another matter (as a line's apart=):
  // Walnut's joins and placements leave it alone, and the node's own merge still joins it.
  it('kept apart by its reason, it still merges by the node\'s own merge', () => {
    const other = { ...fresh(), id: 'th-aaaa02', title: 'Mulch', state: 'answered', messages: [msg('tm-aaaa02', 1)] } as unknown as OrgThread
    const opened = openForChat({ taskId: 'task-1', threads: [other] } as unknown as ThreadsFile, { ...input, apart: { reason: 'Compost is not the mulch.', from: [other.id] } }, undefined, 'task:task-1', at(5), fresh)
    const id = opened.out.thread.id
    const r = mergeThreads(opened.file, id, other.id, 'task:task-1', at(6))
    expect(r.file.threads.find((t) => t.id === id)?.mergedInto?.id).toBe(other.id)
  })
  it('needs only a title: tldr and description are optional (2026-12-21)', () => {
    expect(chatOpenRefusal({ title: 'Compost', tldr: ' ' })).toBeNull()
    expect(chatOpenRefusal({ title: 'Compost' })).toBeNull()
    expect(chatOpenRefusal({ title: ' ', tldr: 'Turn it weekly.' })).toContain('needs a title')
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
  it('new words of the reply keep the TL;DR, with no time older than theirs', () => {
    const t = { latest: 'Turn it weekly.', latest_at: at(1) } as OrgThread
    setReply(t, 'Every week or two.', 'task:task-1', undefined)
    expect(t.latest).toBe('Turn it weekly.')
    expect(t.latest_at).toBeUndefined()
  })
})

describe('the rule and the note', () => {
  it('the card rule says thread_create, and its receipt\'s list of the other open threads', () => {
    for (const [name, text] of Object.entries(THREADS_RULE_FORMS)) {
      expect(text, name).toContain(AGENT_OPENS_TAG_RULE)
      expect(text, name).not.toContain('offered id')
    }
    // Its receipt lists the other open threads, so the rule does not say it.
    expect(AGENT_OPENS_TAG_RULE).not.toContain('lists your other open threads')
    expect(AGENT_OPENS_TAG_RULE).not.toContain('call it again')
  })
  it('a running session is told once, within the note cap; the chat-first note is gone', () => {
    const note = MIGRATION_NOTES.find((n) => n.id === 'threads_explicit_open')!
    expect(note.rule).toBe(AGENT_OPENS_MARK)
    expect(Buffer.byteLength(note.text)).toBeLessThanOrEqual(MIGRATION_NOTE_MAX_BYTES)
    expect(note.text).toContain('it opens at once')
    expect(note.flags).toEqual(['threads'])
    expect(MIGRATION_NOTES.find((n) => n.id === 'threads_chat_first')).toBeUndefined()
  })
})

describe('the open-thread list', () => {
  const threads = [
    { id: 'th-aaaa01', title: 'Compost', state: 'working', messages: [], createdAt: at(1), updatedAt: at(2), latest: 'Turn it weekly.' },
    { id: 'th-bbbb01', title: 'Mulch', state: 'answered', messages: [], createdAt: at(1), updatedAt: at(3) },
  ] as unknown as OrgThread[]
  it('each line carries its one line', () => {
    const s = heldStateOf('task-1', threads, [], Date.parse(at(10)))
    expect(threadsHeldText(s)).toContain('- th-aaaa01 "Compost": Turn it weekly.')
    // One with no line yet: the list says so, and its head asks the node to write it, since a thread is maintained like a task.
    expect(threadsHeldText(s)).toContain('- th-bbbb01 "Mulch": (no TL;DR yet)')
    expect(threadsHeldText(s)).toContain('1 of yours has no TL;DR: write each now in your own words, never a reply\'s sentence nor a cause no reply gave, thread_update {"id":"<id>","tldr":')
  })
  it('a user chat held while the turn runs is no row and no news; a thread the node made of that chat is no news to it', () => {
    const adopted = { ...provisional('th-cccc01', 4), chatOnly: undefined, forNow: undefined, title: 'Kitchen scraps', latest: 'Eggshells are fine.', chatOpenedBy: 'task:task-1' } as OrgThread
    const told = heldStateOf('task-1', threads, [], Date.parse(at(10)), false, (t) => !!t.chatOnly)
    const toldKey = heldIdentity(told, undefined, undefined)!
    const now = heldStateOf('task-1', [...threads, provisional('th-dddd01', 5), adopted], [], Date.parse(at(11)), false, (t) => !!t.chatOnly)
    expect(now.own.map((r) => r.id)).not.toContain('th-dddd01')
    expect(threadsHeldText(now)).not.toContain('th-dddd01')
    expect(heldIdentity(now, toldKey, 5, at(10), Date.parse(at(11))), 'nothing changed through someone else').toBe(toldKey)
  })
})

describe('the whole list, again on a change', () => {
  type Rec = { claudeSessionId: string; hintState?: SessionHintState }
  const ME = 'task:node-1'
  const t = (n: number, over: Partial<OrgThread> = {}) => ({ id: `th-${String(n).padStart(12, '0')}`, title: `Bed ${n}`, state: 'answered', messages: [], createdAt: at(1), updatedAt: at(n), latest: `Bed ${n} is dug.`, opener: { text: 'x', at: at(1), from: 'node', by: ME }, ...over } as unknown as OrgThread)
  const send = (rec: Rec, threads: OrgThread[]) => {
    const plan = planHints({ hints: effectiveHints(null).filter((h) => h.kind === 'threads-held'), target: { sessionId: rec.claudeSessionId, role: 'lead' }, record: rec as never, config: null, threadsHeld: heldStateOf('node-1', threads, [], Date.parse(at(30))) })
    rec.hintState = advanceHintState(rec.hintState, rec as never, plan.told, { now: Date.now() })
    return plan.carried[0]?.text ?? null
  }
  it('a change through someone else sends that row alone, with its one line', () => {
    const rec: Rec = { claudeSessionId: 's-explicit-held' }
    expect(send(rec, [t(1)])).toMatch(/^Your 1 open threads/)
    send(rec, [t(1)])
    const byOther = t(2, { opener: { text: 'y', at: at(2), from: 'task', by: 'task:other' } })
    const text = send(rec, [t(1), byOther])!
    expect(text).toMatch(/^Your list of open threads changed since you last read it \(2 on it now/)
    expect(text).toContain('"Bed 2": Bed 2 is dug.')
    expect(text).not.toContain('"Bed 1"')
  })
})

describe('the status question opens no thread', () => {
  it('asks for no new subject', () => {
    const mem = { carded: new Set<string>(), dropped: new Set<string>(), last: new Map<string, number>() }
    const file = { taskId: 't', threads: [] } as unknown as ThreadsFile
    expect(threadQuestionOf(file, {}, mem).block).not.toContain('FOR_USER_THREAD_NEW')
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

describe('a chat open on a node with open threads lists them first', () => {
  const open = (n: number, over: Partial<OrgThread> = {}) => ({
    id: `th-${String(n).padStart(6, '0')}`, title: `Bed ${n}`, state: 'working', createdAt: at(1), updatedAt: at(n % 60), latest: `Bed ${n} is dug.`,
    messages: [{ id: `tm-${String(n).padStart(12, '0')}`, text: `Dig bed ${n}.`, at: at(1), via: 'chat', req: n, round: 'A', replies: [] }], ...over,
  } as unknown as OrgThread)
  it('every open thread is a choice, newest first; closed, moved, merged and his held chat are none', () => {
    const threads = [
      open(1), open(3), open(2, { closed: { how: 'acked', at: at(2), by: 'human' } } as Partial<OrgThread>),
      open(4, { movedTo: { task: 'orchard', title: 'Orchard', at: at(4) } } as Partial<OrgThread>),
      open(5, { mergedInto: { id: 'th-000001', title: 'Bed 1', at: at(5), by: 'task:t' } } as Partial<OrgThread>),
      provisional('th-aaaa01', 6),
    ]
    expect(chatOpenChoices(threads).map((t) => t.id)).toEqual(['th-000003', 'th-000001'])
  })
  it('one compact line each: id, the status his page shows, title and TL;DR, and no cap of rows', () => {
    const many = Array.from({ length: 61 }, (_, i) => open(i + 1))
    const lines = chatChoiceLines(chatOpenChoices(many))
    expect(lines).toHaveLength(61)
    expect(lines).toContain('th-000007 [WIP] "Bed 7": Bed 7 is dug.')
    expect(chatChoiceLines([open(8, { latest: undefined, title: 'A very long title about the north beds and their compost heaps by the fence' })])[0]).toMatch(/^th-000008 \[WIP\] "A very long title[^"]*\u2026"$/)
    // 61 threads with full-size ids, titles and TL;DRs still fit thread_create's answer (8,000 characters: src/ops/org-threads.ts).
    const full = Array.from({ length: 61 }, (_, i) => open(i + 1, { id: `th-${i.toString(16).padStart(12, 'a')}`, state: 'answered', title: 'Which compost suits the raised tomato beds by the fence', latest: 'Turned weekly since the first frost; the north heap still needs more leaves.' } as Partial<OrgThread>))
    expect(JSON.stringify(chatChoiceLines(full)).length).toBeLessThan(7_500)
  })
  // Review 2026-12-20 C17: the CLI counts the answer in UTF-8 bytes (8,000), where a character of Chinese is 3.
  it('80 open threads with Chinese titles fit the CLI\'s 8,000 bytes, and every one is named', () => {
    const han = '\u82b1\u56ed\u91cc\u7684\u756a\u8304\u5e8a\u9700\u8981\u591a\u5c11\u5806\u80a5\u548c\u6c34'
    const many = Array.from({ length: 84 }, (_, i) => open(i + 1, { id: `th-${i.toString(16).padStart(12, 'b')}`, title: han.repeat(3), latest: han.repeat(4) } as Partial<OrgThread>))
    const lines = chatChoiceLines(many)
    const bytes = Buffer.byteLength(JSON.stringify(lines), 'utf8')
    expect(bytes).toBeLessThan(8_000)
    const named = lines.join('\n')
    for (const t of many) expect(named, t.id).toContain(t.id)
    expect(lines.at(-1)).toMatch(/^and \d+ more open, by id/)
    // A short list is whole lines only.
    expect(chatChoiceLines(many.slice(0, 3)).every((l) => !l.startsWith('and '))).toBe(true)
  })
  // A card waiting on a decision takes no chat by `into`, since the chat would bury the open question; the list says so.
  it('a card waiting on a decision is marked as no place for into', () => {
    const [line] = chatChoiceLines([open(9, { state: 'needs', title: 'Pick a mulch', ask: 'Which mulch?', options: choiceOptions('Straw', 'Bark') } as Partial<OrgThread>)])
    expect(line).toBe('th-000009 [Needs you] (his decision waits: not for into) "Pick a mulch": Bed 9 is dug.')
  })
  it('the receipt\'s words name the merge, never a call again; any reason given is kept as apart', () => {
    expect(chatChoiceWords(2, 'th-000042')).toContain('thread_update {"id":"th-000042","merge_into":"<its id>"}')
    expect(chatChoiceWords(1, 'th-000042')).toContain('1 other open thread ')
    expect(chatChoiceWords(2, 'th-000042')).not.toMatch(/again|separate_reason/)
    expect(separateReasonGiven('new matter')).toBe(true)
    expect(separateReasonGiven(' short ')).toBe(true)
    expect(separateReasonGiven('  ')).toBe(false)
    expect(separateReasonGiven(undefined)).toBe(false)
  })
  it('the words after his messages went on an open thread name them and the thread', () => {
    const words = chatAttachedWords({ id: 'th-000001', title: 'Bed 1' }, [{ id: 'tm-1', req: 4, text: 'and the north bed', at: at(1), via: 'chat' } as never])
    expect(words).toContain('Put his #4 on thread th-000001 "Bed 1"')
    expect(chatAttachedWords({ id: 'th-000001', title: 'Bed 1' }, [])).toContain('Nothing of his this turn to put on thread th-000001')
  })
})

// One turn can hold several messages. If a create took only the oldest one, a thread meant for the last message
// would get the wrong one, and it would need one create per held message to reach it. So a create takes every
// message still held this turn, or exactly those it names, and says which.
describe('which of his held messages a chat open takes', () => {
  const numbered = (id: string, m: number, req: number): OrgThread => {
    const t = provisional(id, m)
    return { ...t, messages: t.messages.map((x) => ({ ...x, req })) } as OrgThread
  }
  const held = [numbered('th-cccc20', 20, 20), numbered('th-cccc21', 21, 21), numbered('th-cccc22', 22, 22)]
  const card = { ...fresh(), id: 'th-cccc19', title: 'Compost', messages: [{ ...msg('tm-cccc19', 19), req: 19 }] } as unknown as OrgThread
  const threads = [card, ...held]
  it('named none: every one held, oldest first', () => {
    const r = chatTakes(threads, held)
    expect('takes' in r && r.takes.map((t) => t.id)).toEqual(['th-cccc20', 'th-cccc21', 'th-cccc22'])
  })
  it('named: exactly those, the rest left held', () => {
    const r = chatTakes(threads, held, [22])
    expect('takes' in r && r.takes.map((t) => t.id)).toEqual(['th-cccc22'])
    expect('left' in r && r.left.map((t) => t.id)).toEqual(['th-cccc20', 'th-cccc21'])
  })
  it('a number not held this turn, or on a thread already, is refused and takes nothing', () => {
    expect(chatTakes(threads, held, [22, 23])).toEqual({ refusal: '#23 is no message of his held this turn: nothing was taken. His messages held this turn: #20, #21, #22.' })
    expect(chatTakes(threads, held, [19])).toEqual({ refusal: '#19 is on thread th-cccc19 "Compost" already, not held as chat: nothing was taken. His messages held this turn: #20, #21, #22.' })
    expect(chatTakes(threads, held, [30])).toEqual({ refusal: '#30 is no message of his held this turn: nothing was taken. His messages held this turn: #20, #21, #22.' })
    // Held chat, but not this turn's (another turn or session): named as that, still taken from nowhere.
    expect(chatTakes(threads, [], [22])).toEqual({ refusal: '#22 is his chat held outside this turn (thread th-cccc22), not this session\'s this turn: nothing was taken. None of his messages is held this turn.' })
  })
  it('"#N" is read as a line\'s continues reads it', () => {
    expect(requestNumbers(['#22'])).toEqual([22])
    expect(requestNumbers(['#21', '#22'])).toEqual([21, 22])
    expect(requestNumbers('#21 #22')).toEqual([21, 22])
    expect(requestNumbers(['22'])).toBeNull()
    expect(requestNumbers([])).toBeNull()
  })
  it('the answer names what it took and what it left held', () => {
    const o = { thread: { ...fresh(), title: 'Ferns', latest: 'Water weekly.' } as OrgThread, took: held[2]!.messages.map((m) => ({ ...m, req: 22 })), left: [...held[0]!.messages, ...held[1]!.messages].map((m, i) => ({ ...m, req: 20 + i })) }
    const words = chatOpenedWords(o as never, 'Water weekly.')
    expect(words).toContain('with his #22.')
    expect(words).toContain('Still held as chat: #20, #21')
    expect(chatAttachedWords({ id: 'th-000001', title: 'Bed 1' }, o.took as never, o.left as never)).toContain('Still held as chat: #20, #21')
  })
  // The class: every door that takes his held chat takes the set chatTakes gives, never the first alone.
  it('no source takes only the first of his held messages', () => {
    const root = path.resolve(__dirname, '../../..')
    const walk = (dir: string): string[] => fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(`${dir}/${e.name}`) : /\.ts$/.test(e.name) ? [`${dir}/${e.name}`] : []))
    const callers = walk('src').filter((f) => /\btakenByOpen\(/.test(fs.readFileSync(path.join(root, f), 'utf8')))
    for (const f of callers) {
      const src = fs.readFileSync(path.join(root, f), 'utf8')
      expect(src, f).not.toMatch(/takenByOpen\([^)]*\)\s*\[\s*0\s*\]/)
      expect(src, f).not.toMatch(/takenByOpen\([^)]*\)\s*\.(?:at|find|slice|shift)\(/)
    }
    expect(callers.sort()).toEqual(['src/core/org/thread-explicit-open.ts'])
  })
})

