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
  'start-given': 'the machine the companion gave the start of a task to: the two names, no words',
  'session-act': 'an interrupt, or a change of a message still queued here: the leader\'s own queue delivers it, by the online path',
  'approval-state': 'an approval ask\'s state',
  'approval-answer': 'his tap on an approval of the leader\'s, no words of his',
}

/** A union type's members as written, however many lines each takes: split at every `|` outside brackets and strings. */
function membersOf(type: string, src = code('src/providers/offline-host-core.ts')): string[] {
  const from = src.indexOf(`export type ${type} =`)
  expect(from, type).toBeGreaterThan(-1)
  const rest = src.slice(from + `export type ${type} =`.length)
  const end = rest.search(/\n(?:export|function|const|interface|type|let|class|async) /)
  const body = end < 0 ? rest : rest.slice(0, end)
  const out = ['']
  let depth = 0
  let quote = ''
  for (const ch of body) {
    if (quote) { if (ch === quote) quote = '' } else if (ch === '\'' || ch === '"') quote = ch
    else if ('{<(['.includes(ch)) depth++
    else if ('}>)]'.includes(ch)) depth--
    if (ch === '|' && !quote && !depth) out.push('')
    else out[out.length - 1] += ch
  }
  return out.map((m) => m.trim()).filter(Boolean)
}

/** Each kind of a union with its own fields. A member that is no plain object with a literal kind (an alias, a wider kind) fails. */
function fieldsOf(type: string, src?: string): Map<string, string[]> {
  return new Map(membersOf(type, src).map((member) => {
    const kind = /^\{[\s\S]*\}$/.test(member) ? /\bkind: '([a-z-]+)'/.exec(member)?.[1] : undefined
    expect(kind, `${type}: write each kind out as { kind: '...' }, not as: ${member.slice(0, 80)}`).toBeTruthy()
    let flat = member.slice(1, -1)
    for (let prev = ''; prev !== flat;) { prev = flat; flat = flat.replace(/\{[^{}]*\}|<[^<>]*>/g, '') }
    return [kind!, [...flat.matchAll(/(?:^|[;,\n])\s*([A-Za-z]+)\??:/g)].map((m) => m[1])] as [string, string[]]
  }))
}
const hostKinds = (): Map<string, string[]> => new Map([...fieldsOf('OfflineRecord'), ...fieldsOf('OfflineRecordV2')])

describe('every drained record kind says whether it carries a person\'s message', () => {
  it('each kind of a host\'s and of the companion\'s journal is classified, once', () => {
    const host = [...hostKinds().keys()]
    expect(host).toEqual(expect.arrayContaining(['delivery', 'resume', 'op', 'task-fields']))
    const drained = [...new Set([...host, ...APPLIED_V2_KINDS])].sort()
    expect(drained, 'a new kind: does it record a person\'s message a session already has?').toEqual([...Object.keys(CARRIES), ...Object.keys(CARRIES_NONE)].sort())
  })

  // A delivery of a new path could be recorded under a kind that is here already. The leader then needs
  // from the record who sent it, or which message went to which session: no kind above that carries
  // none has a field for it, and the two that wrap any call or write are pinned field by field.
  it('a kind that carries none has no field a delivered message would need', () => {
    const fields = hostKinds()
    for (const kind of Object.keys(CARRIES_NONE)) for (const f of ['person', 'words', 'messageId', 'toSessionId']) expect(fields.get(kind) ?? [], `${kind}.${f}`).not.toContain(f)
    for (const kind of ['delivery', 'resume']) expect(fields.get(kind), kind).toEqual(expect.arrayContaining(['person', 'messageId']))
    expect(fields.get('op'), 'a new field of a session\'s call').toEqual(['seq', 'at', 'online', 'kind', 'op', 'args', 'callerSid', 'base', 'trigger', 'callId', 'armed', 'held', 'closes', 'since', 'forTask', 'newThread', 'offeredAt'])
    expect(fields.get('task-fields'), 'a new field of a task write').toEqual(['kind', 'op', 'taskId', 'fields'])
  })

  it('a kind is read however it is written, and one written another way is no pass', () => {
    const type = (members: string) => `export type T =\n${members}\n\nexport const x = 1`
    const split = fieldsOf('T', type("  | { seq: number; kind: 'row' }\n  | {\n      seq: number\n      kind: 'letter'\n      words?: { a: 'x' | 'y' }\n      toSessionId: string\n    }"))
    expect([...split]).toEqual([['row', ['seq', 'kind']], ['letter', ['seq', 'kind', 'words', 'toSessionId']]])
    expect(() => fieldsOf('T', type("  | { kind: 'row' }\n  | LetterRecord"))).toThrow(/LetterRecord/)
    expect(() => fieldsOf('T', type('  | { kind: string; words: string }'))).toThrow(/kind: string/)
  })

  it('each carrier makes the message its task\'s input', () => {
    for (const [kind, file] of Object.entries(CARRIES)) expect(code(file), kind).toMatch(/await personMessageDelivered\(\{/)
    // The two host kinds share a file: one call each.
    expect([...code('src/core/offline-handover.ts').matchAll(/await personMessageDelivered\(\{/g)]).toHaveLength(2)
  })
})
