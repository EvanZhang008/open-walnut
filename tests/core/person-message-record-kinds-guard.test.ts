/**
 * Every record the leader drains says whether it can carry a person's message a session already has,
 * and one that does makes that message its task's input (core/sessions/person-delivery.ts).
 *
 * thread-follow-up-paths-guard.test.ts lists the functions that deliver without the leader by name, so
 * a new one under a name of its own passes it. Whatever it is called, the leader hears of its delivery
 * only from a record, and a record has a kind: a new kind fails here until it is classified, and a
 * carrier that stops calling personMessageDelivered fails too.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { APPLIED_V2_KINDS } from '../../src/core/offline-merge/apply-v2.js'

const ROOT = path.resolve(__dirname, '../..')
const code = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf-8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

/** The kind's applier, where it makes the message its task's input. */
const CARRIES: Record<string, string> = {
  delivery: 'src/core/offline-handover.ts',
  resume: 'src/core/offline-handover.ts',
  'session-send-direct': 'src/core/offline-merge/apply-session-send-direct.ts',
  'inbox-reply-direct': 'src/core/offline-merge/apply-inbox-reply.ts',
}
/** No message of a person's that a session already has: why. */
const CARRIES_NONE: Record<string, string> = {
  row: 'a request between two sessions',
  settle: 'the answer to one',
  op: 'a session\'s own call',
  settings: 'a session\'s model or mode',
  stop: 'a session stopped',
  'task-fields': 'a write of a task\'s fields',
  'task-create': 'a new task',
  'task-move': 'a task\'s place in its list',
  board: 'a Board write',
  'device-revoke': 'a pairing removed',
  note: 'a note\'s text',
  'note-move': 'a note\'s path',
  'note-attachment': 'a note\'s picture',
  session: 'a session a host started: its first message made its task, no program\'s run',
  'session-meta': 'a session\'s title or flags',
  'inbox-state': 'a letter\'s read, pin and archive marks',
  'chat-turn': 'a turn of the main chat, which has no task of a program\'s',
  memory: 'a memory file',
  'agent-memory': 'a task\'s memory file',
  'conversation-edit': 'a chat\'s title or place',
  letter: 'a session\'s letter to him',
  'inbox-reply': 'his answer, not delivered yet: the leader delivers it, by the online path',
  'inbox-reply-pictures': 'the same, with pictures',
  'start-asked': 'a start not run yet: the leader runs it, by the online path',
  'start-dropped': 'such a start called off',
  'approval-state': 'an approval ask\'s state',
}

/** The kinds of a union type's members, read from its source. */
function kindsOf(type: string): string[] {
  const src = code('src/providers/offline-host-core.ts')
  const from = src.indexOf(`export type ${type} =`)
  expect(from, type).toBeGreaterThan(-1)
  const rest = src.slice(from + 1)
  const body = rest.slice(0, rest.search(/\nexport /))
  return [...body.matchAll(/^\s*\|\s*\{[^\n]*?\bkind: '([a-z-]+)'/gm)].map((m) => m[1])
}

/** Each host kind's own fields, read from its declaration (one line a kind). */
function fieldsOfKinds(): Map<string, string[]> {
  const out = new Map<string, string[]>()
  for (const [, body, kind] of code('src/providers/offline-host-core.ts').matchAll(/^\s*\|\s*\{((?:[^\n]*?)\bkind: '([a-z-]+)'[^\n]*)\}\s*$/gm)) {
    let flat = body
    for (let prev = ''; prev !== flat;) { prev = flat; flat = flat.replace(/\{[^{}]*\}|<[^<>]*>/g, '') }
    out.set(kind, [...flat.matchAll(/(?:^|;)\s*([A-Za-z]+)\??:/g)].map((m) => m[1]))
  }
  return out
}

describe('every drained record kind says whether it carries a person\'s message', () => {
  it('each kind of a host\'s and of the companion\'s journal is classified, once', () => {
    const host = [...kindsOf('OfflineRecord'), ...kindsOf('OfflineRecordV2')]
    expect(host).toEqual(expect.arrayContaining(['delivery', 'resume', 'op', 'task-fields']))
    const drained = [...new Set([...host, ...APPLIED_V2_KINDS])].sort()
    expect(drained, 'a new kind: does it record a person\'s message a session already has?').toEqual([...Object.keys(CARRIES), ...Object.keys(CARRIES_NONE)].sort())
  })

  // A delivery of a new path could be recorded under a kind that is here already. The leader then needs
  // from the record who sent it, or which message went to which session: no kind above that carries
  // none has a field for it, and the two that wrap any call or write are pinned field by field.
  it('a kind that carries none has no field a delivered message would need', () => {
    const fields = fieldsOfKinds()
    for (const kind of Object.keys(CARRIES_NONE)) for (const f of ['person', 'words', 'messageId', 'toSessionId']) expect(fields.get(kind) ?? [], `${kind}.${f}`).not.toContain(f)
    for (const kind of ['delivery', 'resume']) expect(fields.get(kind), kind).toEqual(expect.arrayContaining(['person', 'messageId']))
    expect(fields.get('op'), 'a new field of a session\'s call').toEqual(['seq', 'at', 'online', 'kind', 'op', 'args', 'callerSid', 'base', 'trigger', 'callId', 'armed', 'held', 'closes', 'since'])
    expect(fields.get('task-fields'), 'a new field of a task write').toEqual(['kind', 'op', 'taskId', 'fields'])
  })

  it('each carrier makes the message its task\'s input', () => {
    for (const [kind, file] of Object.entries(CARRIES)) expect(code(file), kind).toMatch(/await personMessageDelivered\(\{/)
    // The two host kinds share a file: one call each.
    expect([...code('src/core/offline-handover.ts').matchAll(/await personMessageDelivered\(\{/g)]).toHaveLength(2)
  })
})
