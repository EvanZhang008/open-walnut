/**
 * A new field of a history row moves the parse's shape version (HISTORY_CACHE_SCHEMA), or every
 * parse cached before the deploy keeps serving rows without it (2026-11-25: `hidden`, the lines
 * Walnut left out of a reply, shipped without a bump, and no reply parsed before the deploy had it;
 * history-disk-cache.ts has the bump log). When this fails: bump HISTORY_CACHE_SCHEMA in
 * src/core/history-parse.ts, add a line to the log, then record the fields and the number here.
 *
 * The rules that say who a user row is from move it too, though they add no field (2026-12-20: the
 * fix that stopped a /loop's fired prompt reading as the person's shipped without a bump, and the
 * rows cached before it still read `person` on production). `senderRules` is the code of those
 * rules, comments and spacing left out: when it changes, the number changes with it.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { HISTORY_CACHE_SCHEMA } from '../../src/core/history-parse.js'

const RECORDED = {
  schema: 26,
  senderRules: 'b00467bce0618cec',
  fields: [
    'role', 'text', 'timestamp', 'systemVariant', 'systemDetail', 'cliError', 'tools', 'thinking', 'hidden',
    'model', 'effort', 'usage', 'msgId', 'walnutMessageId', 'sourceUuid', 'mergedUuids', 'lineUuid', 'unsettled',
    'queued', 'injected', 'agentOrigin', 'hints', 'rawText', 'about', 'aboutTagged', 'opensTurn', 'afterStop', 'wholeAgain', 'sentBack', 'sentBackFor', 'rawTail', 'asides', 'reactions', 'laterLinesAt', 'laterOpened',
  ],
}

/** The top-level field names of an interface in a source file. */
function fieldsOf(file: string, name: string): string[] {
  const src = fs.readFileSync(file, 'utf8')
  const at = src.indexOf(`export interface ${name} {`)
  if (at < 0) throw new Error(`${name} not found in ${file}`)
  const open = src.indexOf('{', at)
  let depth = 0
  let end = open
  for (let k = open; k < src.length; k++) {
    if (src[k] === '{') depth++
    else if (src[k] === '}' && --depth === 0) { end = k; break }
  }
  const out: string[] = []
  let d = 0
  for (const line of src.slice(open + 1, end).split('\n')) {
    const m = d === 0 ? /^\s{2}(\w+)\??:/.exec(line) : null
    if (m) out.push(m[1])
    d += (line.match(/\{/g)?.length ?? 0) - (line.match(/\}/g)?.length ?? 0)
  }
  return out
}

/** A function's code from `start` to the close of the function `last` opens, comments and spacing left out. */
function codeOf(file: string, start: string, last: string): string {
  const src = fs.readFileSync(file, 'utf8')
  const from = src.indexOf(start)
  const lastAt = src.indexOf(last, from)
  if (from < 0 || lastAt < 0) throw new Error(`${start} or ${last} not found in ${file}`)
  const end = src.indexOf('\n}\n', lastAt) + 3
  return src.slice(from, end).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '').replace(/\s+/g, '')
}

/** The rules that name a user row's sender from its JSONL line: the line's own marks, and a drained line's sends. */
function senderRulesNow(): string {
  const root = path.resolve(__dirname, '../../src')
  const code = codeOf(path.join(root, 'lib/history-session-envelope.ts'), 'function nonHumanOrigin(', 'export function nonHumanLine(')
    + codeOf(path.join(root, 'core/drained-sends.ts'), 'export function drainedSendIsAgent(', 'export function drainedSendIsAgent(')
  return createHash('sha256').update(code).digest('hex').slice(0, 16)
}

describe('history rows and the parse\'s shape version', () => {
  it('a change to the rules that say who a user row is from comes with a new HISTORY_CACHE_SCHEMA', () => {
    const now = senderRulesNow()
    if (now !== RECORDED.senderRules) {
      expect(HISTORY_CACHE_SCHEMA, 'The sender rules changed: bump HISTORY_CACHE_SCHEMA (rows cached before keep their old sender), then record the rules and the number here').not.toBe(RECORDED.schema)
    }
    expect({ schema: HISTORY_CACHE_SCHEMA, senderRules: now }, 'Record the new rules and number in RECORDED').toEqual({ schema: RECORDED.schema, senderRules: RECORDED.senderRules })
  })

  it('a field added to or taken from SessionHistoryMessage comes with a new HISTORY_CACHE_SCHEMA', () => {
    const now = fieldsOf(path.resolve(__dirname, '../../src/core/history-parse.ts'), 'SessionHistoryMessage')
    const same = JSON.stringify([...now].sort()) === JSON.stringify([...RECORDED.fields].sort())
    if (!same) {
      expect(HISTORY_CACHE_SCHEMA, 'The row\'s fields changed: bump HISTORY_CACHE_SCHEMA, then record the fields here').not.toBe(RECORDED.schema)
    }
    expect({ schema: HISTORY_CACHE_SCHEMA, fields: [...now].sort() }, 'Record the new fields and number in RECORDED').toEqual({ schema: RECORDED.schema, fields: [...RECORDED.fields].sort() })
  })
})
