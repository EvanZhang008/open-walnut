/**
 * threads_explicit_open: a node's TL;DR says what the thread is and where it stands
 * (src/core/org/thread-tldr-check.ts). 2026-12-18, the user, on two cards: one TL;DR said its title
 * again, one said only that the node waited for his screenshot. Every door that writes a node's TL;DR
 * asks the one check, and a new door fails here until it is listed with how it asks it:
 *   thread_create from chat (thread-explicit-open.ts chatOpenRefusal): refused in words;
 *   thread_update (threads-model.ts updateThread): refused in words; a card line's latest= there: not written;
 *   the Stop check (reply-card-stop.ts): the line goes back in its turn.
 * Off: nothing changes. Made-up garden data.
 */
import { describe, it, expect, afterEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { setAgentFiles, setChatFirst, setExplicitOpen } from '../../../src/core/org/thread-agent-files-switch.js'
import { tldrLinesNow, tldrMissOf, tldrRefusal } from '../../../src/core/org/thread-tldr-check.js'
import { chatOpenRefusal } from '../../../src/core/org/thread-explicit-open.js'
import { emptyThreads, fileMessage, updateThread, ThreadError, type ThreadsFile } from '../../../src/core/org/threads-model.js'

const ROOT = path.resolve(__dirname, '../../..')
const at = (min: number) => new Date(Date.UTC(2026, 11, 18, 9, min)).toISOString()
const BY = 'task:node-1' as const
function on(x: boolean) { setAgentFiles(true); setChatFirst(true); setExplicitOpen(x) }
afterEach(() => { setAgentFiles(false); setChatFirst(false); setExplicitOpen(false) })

const POND = { title: 'Review the pond pump design doc', description: 'He asked for a review of the design for the new pond pump.' }
const CARD = { title: 'Seed tray shows no label under its name', description: 'Why the seed tray card has no line under its name.' }

/** Each source file that calls applyLatest or writes a TL;DR, and how its TL;DR is checked. */
const DOORS: Record<string, string> = {
  'src/core/org/thread-latest-write.ts': 'applyLatest itself, and writeClosedLabel, reached only from updateThread after its check',
  'src/core/org/threads-model.ts': 'updateThread: thread_update refused in words, a card line\'s latest= not written',
  'src/core/org/thread-explicit-open.ts': 'openForChat: its route asks chatOpenRefusal first, which asks the check',
}

describe('a TL;DR that is no TL;DR', () => {
  it('says the title again: refused, in Latin words and in CJK pairs', () => {
    on(true)
    expect(tldrMissOf(POND, 'Review pond pump design doc')).toBe('title')
    expect(tldrMissOf({ title: '审一下水泵设计文档' }, '审水泵设计文档')).toBe('title')
  })
  it('names nothing of the thread: refused', () => {
    on(true)
    expect(tldrMissOf(CARD, 'Waiting for your screenshot.')).toBe('subject')
  })
  it('says what it is and where it stands: written, the title\'s words with new ones too', () => {
    on(true)
    // Review r4: the title and one word of where it stands is a TL;DR.
    expect(tldrMissOf({ title: 'Shed roof leak' }, 'Shed roof leak: done')).toBeNull()
    expect(tldrMissOf({ title: 'Review CR-12345: staged rollout design doc for the payments service' }, 'Review CR-12345 staged rollout design doc: approved')).toBeNull()
    expect(tldrMissOf({ title: 'Tomato seedlings leggy under the grow light' }, 'Tomato seedlings leggy under grow light; light lowered')).toBeNull()
    expect(tldrMissOf({ title: 'Pond pump' }, 'Running fine since the filter clean')).toBeNull()
    expect(tldrMissOf(POND, 'Pond pump doc reviewed: two fixes asked, waits on the author.')).toBeNull()
    expect(tldrMissOf({ title: 'Compost', description: 'How often to turn the compost heap.' }, 'Turn it every week or two.')).toBeNull()
    expect(tldrMissOf({ title: 'Leaves', description: 'Whether to rake fallen leaves onto the beds.' }, 'Rake them onto the beds as mulch.')).toBeNull()
  })
  it('off, or an empty line (it clears): nothing is refused', () => {
    on(false)
    expect(tldrMissOf(POND, 'Review pond pump design doc')).toBeNull()
    on(true)
    expect(tldrMissOf(POND, '')).toBeNull()
  })
})

describe('every door that writes a node\'s TL;DR asks it', () => {
  const garden = (): { f: ThreadsFile; id: string } => {
    let f = fileMessage(emptyThreads('node-1'), { text: 'can you review the pond pump design?', via: 'chat', at: at(0) }).file
    const id = f.threads[0]!.id
    f = updateThread(f, id, { title: POND.title, description: POND.description, state: 'working', latest: 'Pond pump doc: reading it now.' }, BY, at(1)).file
    return { f, id }
  }
  it('thread_create from chat: refused in words', () => {
    on(true)
    expect(chatOpenRefusal({ title: POND.title, tldr: 'Review pond pump design doc', description: POND.description })).toContain('says its title again')
    expect(chatOpenRefusal({ title: POND.title, tldr: 'Pond pump doc: reading it now.', description: POND.description })).toBeNull()
  })
  it('thread_update: refused in words; his own write is never checked', () => {
    on(true)
    const { f, id } = garden()
    expect(() => updateThread(f, id, { latest: 'Review pond pump design doc' }, BY, at(2))).toThrow(ThreadError)
    expect(() => updateThread(f, id, { latest: 'Review pond pump design doc' }, BY, at(2))).toThrow(/says its title again/)
    expect(updateThread(f, id, { latest: 'Review pond pump design doc' }, 'human', at(2)).thread.latest).toBe('Review pond pump design doc')
  })
  it('a card line\'s latest=: not written, the old TL;DR stays, the rest of the line is', () => {
    on(true)
    const { f, id } = garden()
    const t = updateThread(f, id, { state: 'pending', latest: 'Waiting for your screenshot.' }, BY, at(2), undefined, { line: true }).thread
    expect(t.latest).toBe('Pond pump doc: reading it now.')
    expect(t.state).toBe('pending')
  })
  it('the turn\'s end takes the latest= off such a line and tells it once, keyed as the Stop check\'s', () => {
    on(true)
    const told: Array<{ key: string; reason: string }> = []
    const file = { threads: [{ id: 'th-0a1d00000001', ...CARD }] }
    const out = tldrLinesNow(file, [{ thread: 'th-0a1d00000001', state: 'pending', latest: 'Waiting for your screenshot.' }], (...rs) => told.push(...rs))
    expect(out).toEqual([{ thread: 'th-0a1d00000001', state: 'pending' }])
    expect(told.map((r) => r.key)).toEqual(['tldr:th-0a1d00000001'])
  })
  it('the words name the thread and what to write', () => {
    on(true)
    expect(tldrRefusal({ id: 'th-0a1d00000001', ...CARD }, 'Waiting for your screenshot.')).toContain('th-0a1d00000001')
  })
  it('every source file that writes a TL;DR is listed with how it is checked', () => {
    const found: string[] = []
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
        const rel = `${dir}/${e.name}`
        if (e.isDirectory()) walk(rel)
        else if (rel.endsWith('.ts') && /\bapplyLatest\(/.test(fs.readFileSync(path.join(ROOT, rel), 'utf8'))) found.push(rel)
      }
    }
    walk('src')
    expect(found.sort()).toEqual(Object.keys(DOORS).sort())
    // Each door other than the writer itself names the check.
    for (const f of ['src/core/org/threads-model.ts', 'src/core/org/thread-explicit-open.ts', 'src/core/org/reply-card-stop.ts']) expect(fs.readFileSync(path.join(ROOT, f), 'utf8'), f).toMatch(/\btldrRefusal(?:On)?\b/)
  })
})
