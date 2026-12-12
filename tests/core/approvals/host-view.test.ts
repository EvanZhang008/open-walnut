/**
 * Guard: what of a led ask goes back to its asking host is the host view alone
 * (src/core/approvals/led-asks.ts hostViewOf), and the host view is exactly what the asking
 * command reads (src/core/approvals/cli-core.ts ApprovalLite).
 *
 * The class it keeps closed: a field added to the approval record, its requester or its answer
 * (src/core/approvals/types.ts) that reaches a host without anyone deciding it may. The fields are
 * read from the types' own source, so a new one fails here until led-asks.ts gives it a row: `true`
 * (and then the command's lite view must read it) or the reason it stays on the box that keeps the
 * ask. A task kept local on the Mac is not on its host: its title and the asker context stay.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import {
  HOST_VIEW_ANSWER_FIELDS, HOST_VIEW_DEVICE_FIELDS, HOST_VIEW_FIELDS, HOST_VIEW_REQUESTER_FIELDS,
  hostAnswer, hostViewOf, ledAskFor, type ToHost,
} from '../../../src/core/approvals/led-asks.js'
import type { ApprovalView } from '../../../src/core/approvals/types.js'

const read = (rel: string) => fs.readFileSync(path.resolve(rel), 'utf8')
const TYPES = read('src/core/approvals/types.ts')
const CLI = read('src/core/approvals/cli-core.ts')

/** The body of `interface <name> { ... }` in `src`. */
function interfaceBody(src: string, name: string): string {
  const m = new RegExp(`interface ${name} \\{\\n([\\s\\S]*?)\\n\\}`).exec(src)
  if (!m) throw new Error(`no interface ${name}`)
  return m[1]!
}

/** The field names an interface body declares itself (its own lines, never a nested literal's). */
function fieldsOf(body: string): string[] {
  return [...body.matchAll(/^ {2}([A-Za-z_]\w*)\??:/gm)].map((m) => m[1]!)
}

/** The fields of the inline object type of field `name` in `body` (`name?: { a: X; b?: Y }`). */
function inlineFieldsOf(body: string, name: string): string[] {
  const at = body.search(new RegExp(`\\b${name}\\??: \\{`))
  if (at < 0) throw new Error(`no inline type for ${name}`)
  let depth = 0
  let inner = ''
  for (const ch of body.slice(body.indexOf('{', at))) {
    if (ch === '{') { depth++; if (depth === 1) continue }
    if (ch === '}') { depth--; if (depth === 0) break }
    if (depth === 1) inner += ch
    else if (depth > 1) inner += ' '
  }
  return [...inner.matchAll(/([A-Za-z_]\w*)\??:/g)].map((m) => m[1]!)
}

const RECORD = interfaceBody(TYPES, 'ApprovalRecord')
/** What a view leaves out of the record (types.ts ApprovalView). */
const HIDDEN = [...(/export type ApprovalView = Omit<ApprovalRecord, ([^>]+)>/.exec(TYPES)?.[1] ?? '').matchAll(/'(\w+)'/g)].map((m) => m[1]!)
const VIEW_FIELDS = fieldsOf(RECORD).filter((f) => !HIDDEN.includes(f))
const REQUESTER_FIELDS = fieldsOf(interfaceBody(TYPES, 'ApprovalRequester'))
const ANSWER_FIELDS = fieldsOf(interfaceBody(TYPES, 'ApprovalAnswer'))
const DEVICE_FIELDS = inlineFieldsOf(interfaceBody(TYPES, 'ApprovalAnswer'), 'device')

const LITE = interfaceBody(CLI, 'ApprovalLite')
const sent = (table: Readonly<Record<string, ToHost>>) => Object.keys(table).filter((k) => table[k] === true).sort()

const TABLES: Array<[string, Readonly<Record<string, ToHost>>, string[]]> = [
  ['the ask', HOST_VIEW_FIELDS, VIEW_FIELDS],
  ['its requester', HOST_VIEW_REQUESTER_FIELDS, REQUESTER_FIELDS],
  ['its answer', HOST_VIEW_ANSWER_FIELDS, ANSWER_FIELDS],
  ['the answering device', HOST_VIEW_DEVICE_FIELDS, DEVICE_FIELDS],
]

describe('what of a led ask goes back to its host', () => {
  it('the types are read: the record, its requester, its answer and the device have the fields this guard walks', () => {
    expect(HIDDEN.sort()).toEqual(['askKeyHash', 'hereKeyHashes', 'moreWaitTokenHashes', 'stateRev', 'supersedesProof', 'waitTokenHash'])
    for (const f of ['id', 'what', 'requester', 'context', 'owner', 'led']) expect(VIEW_FIELDS).toContain(f)
    for (const f of ['host', 'taskId', 'taskTitle', 'sessionId', 'hostWord']) expect(REQUESTER_FIELDS).toContain(f)
    expect(ANSWER_FIELDS).toEqual(expect.arrayContaining(['decision', 'at', 'mode', 'device']))
    expect(DEVICE_FIELDS.sort()).toEqual(['id', 'kind', 'name'])
  })

  it('every field of the record, the requester, the answer and the device has a row: sent, or why it stays', () => {
    for (const [what, table, fields] of TABLES) {
      expect(fields.filter((f) => !Object.prototype.hasOwnProperty.call(table, f)), `${what}: a field with no row in src/core/approvals/led-asks.ts (say whether a host reads it)`).toEqual([])
      expect(Object.keys(table).filter((f) => !fields.includes(f)), `${what}: a row for a field the type no longer has`).toEqual([])
      for (const [f, to] of Object.entries(table)) {
        if (to !== true) expect(typeof to === 'string' && to.trim().length >= 10, `${what}.${f}: a field that stays says why`).toBe(true)
      }
    }
  })

  it('what is sent is exactly what the asking command reads (cli-core.ts ApprovalLite), nothing else', () => {
    expect(sent(HOST_VIEW_FIELDS)).toEqual(fieldsOf(LITE).sort())
    expect(sent(HOST_VIEW_REQUESTER_FIELDS)).toEqual(inlineFieldsOf(LITE, 'requester').sort())
    const liteAnswer = inlineFieldsOf(LITE, 'answer')
    // The nested device's fields come after `device` in the answer's own literal.
    expect(sent(HOST_VIEW_ANSWER_FIELDS)).toEqual(['at', 'decision', 'device', 'mode'])
    expect(liteAnswer).toEqual(expect.arrayContaining(['decision', 'mode', 'at', 'device']))
    expect(sent(HOST_VIEW_DEVICE_FIELDS)).toEqual(['kind', 'name'])
    expect(/device\?: \{ name\?: string; kind\?: string \}/.test(LITE)).toBe(true)
    // The words a kept-local task must not get back on its host.
    for (const f of ['context', 'detailRole']) expect(HOST_VIEW_FIELDS[f as keyof typeof HOST_VIEW_FIELDS]).not.toBe(true)
    expect(HOST_VIEW_REQUESTER_FIELDS.taskTitle).not.toBe(true)
    expect(HOST_VIEW_REQUESTER_FIELDS.hostWord).not.toBe(true)
  })

  /** A view with every field of every type set, each to a value that names the field. */
  function whole(): ApprovalView {
    const mark = (prefix: string, fields: string[]) => Object.fromEntries(fields.map((f) => [f, `${prefix}.${f}`]))
    return {
      ...mark('ask', VIEW_FIELDS),
      requester: mark('requester', REQUESTER_FIELDS),
      answer: { ...mark('answer', ANSWER_FIELDS), device: mark('device', DEVICE_FIELDS) },
      context: { why: 'context.why', summary: 'context.summary', goal: 'context.goal' },
      led: { host: 'build-box', epoch: 2 },
    } as unknown as ApprovalView
  }

  it('the host view of an ask with every field set holds the sent fields and no other, at any depth', () => {
    const view = hostViewOf(whole()) as unknown as Record<string, any>
    expect(Object.keys(view).sort()).toEqual(sent(HOST_VIEW_FIELDS))
    expect(Object.keys(view.requester).sort()).toEqual(sent(HOST_VIEW_REQUESTER_FIELDS))
    expect(Object.keys(view.answer).sort()).toEqual(sent(HOST_VIEW_ANSWER_FIELDS))
    expect(Object.keys(view.answer.device).sort()).toEqual(sent(HOST_VIEW_DEVICE_FIELDS))
    const text = JSON.stringify(view)
    for (const [prefix, table] of [['ask', HOST_VIEW_FIELDS], ['requester', HOST_VIEW_REQUESTER_FIELDS], ['answer', HOST_VIEW_ANSWER_FIELDS], ['device', HOST_VIEW_DEVICE_FIELDS]] as const) {
      for (const [f, to] of Object.entries(table)) {
        if (to !== true) expect(text, `${prefix}.${f} stays`).not.toContain(`"${prefix}.${f}"`)
      }
    }
    expect(text).not.toContain('context.')
    expect(view.requester).toEqual({ host: 'requester.host', taskId: 'requester.taskId', sessionId: 'requester.sessionId' })
  })

  it('a field the table does not know is left out: nothing new reaches a host before it has a row', () => {
    const later = { ...whole(), laterField: 'later', requester: { ...whole().requester, laterWord: 'later' } } as unknown as ApprovalView
    const text = JSON.stringify(hostViewOf(later))
    expect(text).not.toContain('later')
    expect(JSON.parse(text)).toEqual(JSON.parse(JSON.stringify(hostViewOf(whole()))))
  })

  it('an unset field and a flag that is off are left out; an empty detail stays the asker\'s own', () => {
    const plain = { id: 'apr-C1AAAAAAAAAAAAAAAA', status: 'pending', what: 'Send the note', mode: 'tap', detail: '', digest: 'd', createdAt: 'c', expiresAt: 'e', singleUse: false, requester: { host: 'build-box', taskTitle: 'Release the marina build' } } as unknown as ApprovalView
    expect(hostViewOf(plain)).toEqual({ id: 'apr-C1AAAAAAAAAAAAAAAA', status: 'pending', what: 'Send the note', mode: 'tap', detail: '', digest: 'd', createdAt: 'c', expiresAt: 'e', requester: { host: 'build-box' } })
  })

  it('a route\'s answer for a host keeps what the command needs beside the ask: the wait token, used, stale', () => {
    const out = hostAnswer({ approval: whole(), waitToken: 'tok', used: true, stale: false })
    expect(out).toMatchObject({ waitToken: 'tok', used: true, stale: false })
    expect(out.approval).toEqual(hostViewOf(whole()))
  })

  it('a read or a list of a led ask: a host\'s caller gets the host view, anyone else the view; the leader\'s own ask is as before', () => {
    const led = { ...whole(), owner: 'companion' } as ApprovalView
    expect(ledAskFor(led, true)).toEqual(hostViewOf(led))
    expect(ledAskFor(led, false)).toBe(led)
    const own = { ...whole() } as Record<string, unknown>
    delete own.owner
    expect(ledAskFor(own as unknown as ApprovalView, true)).toBe(own)
  })
})
