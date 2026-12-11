/**
 * Every refusal of a wrong value says what its key is, so an agent fixes the call in one try.
 *
 * 2026-12-10 and 11: board_get rang "Agents often call a tool wrong" at 41.7 %. One session read its
 * Board with `parts: ["page"]`, then `["meta"]`: each was refused with the list of part names alone,
 * nothing about which part holds what, and it guessed again. Its `{"full": true}` (the `_full` every
 * op takes) was refused as an unknown key. Real use counts these as the tool's bad-argument share.
 *
 * The guard: for every declared key of every op, a value of the wrong kind is refused with the
 * key's own description, whatever its shape: a plain key, a choice or a list of choices. A new op
 * or key is checked here as it is added.
 */
import { describe, expect, it } from 'vitest'
import { executeOp, listOps, opInputJsonSchema, parseOpArgs } from '../../src/ops/index.js'
import { LOCAL_ORIGIN } from '../../src/lib/caller-origin.js'

type Json = { type?: string | string[]; enum?: unknown[]; items?: Json; anyOf?: Json[]; oneOf?: Json[]; description?: string }

/** A value no schema of this kind takes. */
function wrongValue(s: Json): unknown {
  const t = Array.isArray(s.type) ? s.type[0] : s.type
  if (s.enum) return '__no_such_option__'
  if (t === 'array') return s.items?.enum ? ['__no_such_option__'] : 12345
  if (t === 'string') return 12345
  if (t === 'number' || t === 'integer' || t === 'boolean' || t === 'object') return '__text__'
  return Symbol.for('skip')
}

describe('a refusal says what the key is', () => {
  it('every declared key of every op, given a value of the wrong kind, is told its description', () => {
    const missing: string[] = []
    let checked = 0
    for (const op of listOps({ includeDeprecated: true })) {
      const schema = opInputJsonSchema(op) as { properties?: Record<string, Json> } | undefined
      for (const [key, prop] of Object.entries(schema?.properties ?? {})) {
        const desc = (prop.description ?? prop.items?.description ?? '').trim()
        if (!desc) continue
        const bad = wrongValue(prop)
        if (bad === Symbol.for('skip')) continue
        const r = parseOpArgs(op, { [key]: bad })
        if (r.ok) continue
        checked++
        // The key's line of the refusal carries the first words of its description; the advertised schema adds its count cap's words (count-cap.ts): the key's own words come first.
        const head = desc.split(' (more reads as')[0]!.slice(0, 40)
        if (!r.message.includes(head)) missing.push(`${op.name}.${key}: ${r.message.slice(0, 200)}`)
      }
    }
    expect(checked).toBeGreaterThan(300)
    expect(missing).toEqual([])
  })

  it('the calls of 2026-12-10 are told how to read the page', () => {
    const op = listOps().find((o) => o.name === 'board_get')!
    for (const part of ['page', 'meta']) {
      const r = parseOpArgs(op, { parts: [part] })
      expect(r.ok).toBe(false)
      if (r.ok) continue
      expect(r.message).toMatch(/expected one of/)
      expect(r.message).toMatch(/parts is: /)
    }
  })

  it('`full` with no `_` reads as `_full` on an op with no `full` of its own, and the answer says so', async () => {
    const op = listOps().find((o) => o.name === 'board_get')!
    expect(Object.hasOwn(op.input, 'full')).toBe(false)
    // Refused for another key: the answer still says `full` was read as `_full`.
    const r = await executeOp('board_get', { full: true, parts: ['page'] }, { origin: LOCAL_ORIGIN, apiBase: 'http://127.0.0.1:9' })
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.message).not.toMatch(/Unrecognized key: "full"/)
      expect(r.message).toContain('Read "full" as "_full"')
    }
    // The list's description is told once however many items are wrong.
    const two = await executeOp('board_get', { parts: ['page', 'meta'] }, { origin: LOCAL_ORIGIN, apiBase: 'http://127.0.0.1:9' })
    expect(two.ok ? '' : two.message.split('parts is: ').length - 1).toBe(1)
    // Text where the JSON true goes is told the alias and its JSON value.
    const text = await executeOp('board_get', { full: 'true' }, { origin: LOCAL_ORIGIN, apiBase: 'http://127.0.0.1:9' })
    expect(text.ok ? '' : text.message).toContain('full is read as _full')
    // An op with its own `full` keeps it.
    for (const o of listOps({ includeDeprecated: true }).filter((x) => Object.hasOwn(x.input, 'full'))) {
      const parsed = parseOpArgs(o, { full: true })
      expect(parsed.ok ? true : !/Unrecognized key: "full"/.test(parsed.message), o.name).toBe(true)
    }
  })
})
