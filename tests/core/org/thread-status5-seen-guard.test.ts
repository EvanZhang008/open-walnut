/**
 * Guard: only seeing changes nothing (his design, item 5; src/core/org/thread-status5.ts). Every read or
 * seen field of a thread and of its messages, found in the model's own source (so a new one is checked
 * the day it is added), is set every way on threads standing in each of the five statuses: none moves
 * the status of the thread or of any message. And the rule's module reads none of them by name and
 * imports none of the card seen marks' modules (those marks are kept apart from the thread).
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { OrgThread, ThreadMessage } from '../../../src/core/org/threads-model.js'
import type { ThreadReply } from '../../../src/core/org/thread-requests.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'
import { named } from '../../../src/core/org/which-message-name.js'

const ROOT = join(__dirname, '..', '..', '..')
const src = (p: string) => readFileSync(join(ROOT, p), 'utf8')

/** The field names of `name`'s interface body in `text`. */
function fieldsOf(text: string, name: string): string[] {
  const start = text.indexOf(`export interface ${name}`)
  expect(start, `interface ${name} not found`).toBeGreaterThanOrEqual(0)
  const end = text.indexOf('\n}', start)
  return [...text.slice(start, end).matchAll(/^ {2}(\w+)\??:/gm)].map((m) => m[1]!)
}
const SEEN = /read|seen|known/i
const NOT_SEEN = new Set(['readable'])
const seenIn = (names: string[]) => [...new Set(names.filter((n) => SEEN.test(n) && !NOT_SEEN.has(n)))]

const stored = src('src/core/org/thread-types.ts')
const message = src('src/core/org/thread-message-types.ts')
const view = src('src/core/org/thread-view.ts')
const THREAD_FIELDS = seenIn([...fieldsOf(stored, 'OrgThread'), ...fieldsOf(view, 'ViewThread')])
const MESSAGE_FIELDS = seenIn([...fieldsOf(message, 'ThreadMessage'), ...fieldsOf(view, 'ViewMessage')])

const T0 = Date.parse('2026-12-21T08:00:00.000Z')
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const NOW = T0 + 60 * 60_000
const reply = (id: string, kind: ThreadReply['kind'], extra: Partial<ThreadReply> = {}): ThreadReply => ({
  name: 'A1', id, n: 2, at: at(5), filedAt: at(5), kind, text: 'The hedge is trimmed.', from: kind === 'ask' ? 'ask' : 'answer',
  ...(kind === 'ask' ? { options: ['Box', 'Yew'], askId: 'ask-hedge' } : {}), ...extra,
})
const his = (id: string, replies: ThreadReply[]): ThreadMessage =>
  ({ id, at: at(1), text: 'How low should the hedge go?', via: 'chat', n: 1, req: 1, round: 'A', replies, answer: { text: 'The hedge is trimmed.', at: at(5) } } as ThreadMessage)
const thread = (id: string, messages: ThreadMessage[], extra: Partial<OrgThread> = {}): OrgThread =>
  ({ id, title: 'Hedge', state: 'working', messages, createdAt: at(0), updatedAt: at(5), tno: 1, askId: 'ask-hedge', ...extra } as OrgThread)

/** One thread in each of the five statuses, as the store hands it out: its words say which message they are. */
const FIXTURES: OrgThread[] = [
  thread('th-guard00decide', [his('tm-guard000001', [reply('rp-guard0000001', 'ask')])], { state: 'needs' }),
  thread('th-guard000read', [his('tm-guard000002', [reply('rp-guard0000002', 'answer')])], { state: 'answered' }),
  thread('th-guard0000wip', [his('tm-guard000003', [reply('rp-guard0000003', 'answer', { acted: { at: at(6), how: 'ack' } })])], { state: 'working' }),
  thread('th-guard000wait', [his('tm-guard000004', [reply('rp-guard0000004', 'update', { snoozed: { until: at(70), at: at(6), by: 'human' } })])], { state: 'pending' }),
  thread('th-guard000done', [his('tm-guard000005', [reply('rp-guard0000005', 'answer', { acted: { at: at(6), how: 'close' } })])], { state: 'answered', closed: { how: 'acked', at: at(8), by: 'human' } } as Partial<OrgThread>),
].map((t) => named(t))

/** Every way a seen field could be set: a time, a flag, a mark naming the message, a list. */
const VALUES = (msgId: string): unknown[] => [at(50), true, 'threads', { through: msgId, at: at(50), by: 'human' }, { opener: at(50), description: at(50) }, [{ id: msgId, at: at(50) }]]

describe('only seeing changes nothing', () => {
  it('finds the seen fields in the model (the list the guard sets)', () => {
    for (const f of ['known', 'entriesRead', 'seenNote']) expect(THREAD_FIELDS).toContain(f)
    expect(MESSAGE_FIELDS).toContain('readAt')
  })

  it('the fixtures stand in each of the five statuses', () => {
    expect(FIXTURES.map((t) => status5Of(t, NOW).thread)).toEqual(['decide', 'read', 'wip', 'wait', 'done'])
  })

  it('no seen field of a thread or of a message moves any status', () => {
    const moved: string[] = []
    for (const t of FIXTURES) {
      const want = status5Of(t, NOW)
      const msgId = t.messages[0]!.id
      for (const f of THREAD_FIELDS) for (const v of VALUES(msgId)) {
        const got = status5Of({ ...t, [f]: v } as OrgThread, NOW)
        if (JSON.stringify(got) !== JSON.stringify(want)) moved.push(`${t.id} thread.${f}=${JSON.stringify(v)}`)
      }
      for (const f of MESSAGE_FIELDS) for (const v of VALUES(msgId)) {
        const got = status5Of({ ...t, messages: t.messages.map((m) => ({ ...m, [f]: v })) } as OrgThread, NOW)
        if (JSON.stringify(got) !== JSON.stringify(want)) moved.push(`${t.id} message.${f}=${JSON.stringify(v)}`)
      }
    }
    expect(moved).toEqual([])
  })

  it('the rule reads no seen field by name and imports no card seen mark', () => {
    const rule = src('src/core/org/thread-status5.ts')
    const code = rule.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
    for (const f of [...THREAD_FIELDS, ...MESSAGE_FIELDS]) expect(code, `thread-status5.ts reads ${f}`).not.toMatch(new RegExp(`\\.${f}\\b`))
    expect(code).not.toMatch(/card-seen|card-read-now/)
  })
})
