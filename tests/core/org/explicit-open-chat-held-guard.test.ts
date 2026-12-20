/**
 * Guard: his chat message Walnut holds on its own while a turn runs (a thread
 * marked `chatOnly`) is no thread yet, so nothing offers it to a session and no answer Walnut asks for
 * writes it; only thread_create makes it a thread (thread-agent-files-switch.ts heldAsChat).
 * QA 2026-12-18: the status question listed such a message as an untitled thread, its answer titled it,
 * that write took the chat-only mark off, and the Stop check then asked for a line: "Sounds good" became
 * a thread. The open-thread list showed 2 to 5 such rows, each news, so the whole list never came again.
 *
 * Every reader that hands a session thread ids is listed in READERS; a new file that calls heldAsChat
 * must be listed too, so the class stays named in one place.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { heldAsChat, notOnHeldChat } from '../../../src/core/org/thread-agent-files-switch.js'
import { threadsTidyOf } from '../../../src/core/org/thread-capture.js'
import { heldStateOf, threadsHeldText } from '../../../src/core/org/threads-held.js'
import { threadQuestionOf } from '../../../src/core/sessions/status-thread-question.js'
import { chatOpenChoices } from '../../../src/core/org/thread-explicit-open.js'
import type { OrgThread, ThreadsFile } from '../../../src/core/org/threads-model.js'

const ROOT = path.resolve(__dirname, '../../..')
const at = (m: number) => `2026-12-18T10:${String(m).padStart(2, '0')}:00.000Z`
const NOW = Date.parse('2026-12-18T11:30:00.000Z')
const chat = (): OrgThread => ({
  id: 'th-c4a7000001', title: 'Sounds good', state: 'new', messages: [{ id: 'tm-c1', text: 'Sounds good', at: at(1), via: 'chat', sid: 's' }],
  createdAt: at(1), updatedAt: at(1), forNow: at(1), chatOnly: at(1),
} as unknown as OrgThread)
const real = (): OrgThread => ({
  id: 'th-0a1d000001', title: 'Compost', state: 'working', titled: true, messages: [{ id: 'tm-r1', text: 'How often to turn it?', at: at(0), via: 'chat', sid: 's' }],
  createdAt: at(0), updatedAt: at(0), latest: 'Turn it weekly.',
} as unknown as OrgThread)
const file = (): ThreadsFile => ({ taskId: 'task-1', threads: [real(), chat()] } as unknown as ThreadsFile)
const mem = { carded: new Set<string>(), dropped: new Set<string>(), last: new Map<string, number>() }

/** Each source file that keeps his held chat from a session, and what it offers. */
const READERS: Record<string, string> = {
  'src/core/org/thread-agent-files-switch.ts': 'the rule itself',
  'src/core/org/thread-capture.ts': 'the tidy reminder',
  'src/core/sessions/status-thread-question.ts': 'the status question\'s rows and near subjects',
  'src/core/sessions/status-threads.ts': 'the status answer\'s lines and marks (a brake: never written, notOnHeldChat)',
  'src/core/org/thread-explicit-open.ts': 'thread_create {from:"chat"}: the open threads it lists (open_threads) for his chat to go on',
  'src/core/org/threads-held.ts': 'the open-thread list and a create\'s receipt (here and on the tasks it names)',
  'src/web/routes/org-threads-v1.ts': 'thread_list for a session',
}

describe('his chat held while a turn runs is offered to no session', () => {
  it('the rule: a thread marked chat only', () => {
    expect(heldAsChat(chat())).toBe(true)
    expect(heldAsChat(real())).toBe(false)
  })
  it('the open-thread list', () => {
    const text = threadsHeldText(heldStateOf('task-1', file().threads, [], NOW))!
    expect(text).toContain('th-0a1d000001')
    expect(text).not.toContain('th-c4a7000001')
  })
  it('the status question asks no title or line of it', () => {
    const q = threadQuestionOf(file(), {}, mem, undefined, NOW)
    expect([...q.refs.values()].map((r) => JSON.stringify(r)).join()).not.toContain('th-c4a7000001')
    expect(q.block).not.toContain('Sounds good')
  })
  it('a status answer\'s line or mark naming it is never written (the brake)', () => {
    const items = [{ id: 'th-c4a7000001', title: 'Okay on tomatoes' }, { id: 'th-0a1d000001', title: 'Compost' }]
    expect(notOnHeldChat(file().threads, items).map((l) => l.id)).toEqual(['th-0a1d000001'])
  })
  it('thread_create {from:"chat"} lists no such thread among the open ones his chat may go on', () => {
    expect(chatOpenChoices(file().threads).map((t) => t.id)).toEqual(['th-0a1d000001'])
  })
  it('the tidy reminder names it for no title', () => {
    expect(JSON.stringify(threadsTidyOf(file(), NOW))).not.toContain('th-c4a7000001')
  })
  it('every file that keeps it from a session is listed', () => {
    const found: string[] = []
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
        const rel = `${dir}/${e.name}`
        if (e.isDirectory()) walk(rel)
        else if (rel.endsWith('.ts') && /\b(heldAsChat|notOnHeldChat)\b/.test(fs.readFileSync(path.join(ROOT, rel), 'utf8'))) found.push(rel)
      }
    }
    walk('src')
    expect(found.sort()).toEqual(Object.keys(READERS).sort())
  })
})
