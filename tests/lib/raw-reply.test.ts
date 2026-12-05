/**
 * An assistant row keeps the reply as the session wrote it compactly (src/lib/raw-reply.ts): the
 * tail after the shown text when the text is its start, the whole reply otherwise, nothing when they
 * read the same; and on a session whose every reply ends with a status report it adds a few percent
 * to the parsed rows, never the whole reply again.
 */
import { describe, expect, it } from 'vitest'
import { rawFields, rawTextOf, withWholeAssistantRawText, withoutRawFields } from '../../src/lib/raw-reply.js'
import { AI_ONLY_PLACEHOLDER } from '../../src/lib/ai-only-envelope.js'
import { parseSessionMessages } from '../../src/core/history-parse.js'

describe('rawFields and rawTextOf', () => {
  it('keeps nothing when the reply reads as shown', () => {
    expect(rawFields('Done.', 'Done.')).toEqual({})
    expect(rawTextOf({ text: 'Done.' })).toBeUndefined()
  })
  it('keeps only the tail when the shown text is its start', () => {
    const f = rawFields('Done.', 'Done.\n<walnut-card thread="th-a1b2c3d4e5f6"/>')
    expect(f).toEqual({ rawTail: '\n<walnut-card thread="th-a1b2c3d4e5f6"/>' })
    expect(rawTextOf({ text: 'Done.', ...f })).toBe('Done.\n<walnut-card thread="th-a1b2c3d4e5f6"/>')
  })
  it('keeps the whole reply when a line was taken off the front or the middle', () => {
    expect(rawFields('Done.', '[v16908844] Done.')).toEqual({ rawText: '[v16908844] Done.' })
    expect(rawFields('A\nC', 'A\nB\nC')).toEqual({ rawText: 'A\nB\nC' })
  })
  it('a row that shows nothing keeps the whole reply as its tail', () => {
    expect(rawTextOf({ text: '', ...rawFields('', 'only a line') })).toBe('only a line')
  })
})

describe('the raw view is a person\'s view: no AI-only body reaches it', () => {
  const brief = '<walnut-message kind="app-brief" ai-only="true">\nthe hinge stock is in crate nine\n</walnut-message>'
  const reply = `${brief}\n\nThe gate is oiled.`

  it('a whole reply kept for the raw view holds the placeholder, never the body', () => {
    const kept = rawFields('The gate is oiled.', reply)
    expect(kept.rawText).toContain(AI_ONLY_PLACEHOLDER)
    expect(kept.rawText).not.toContain('crate nine')
  })

  it('the raw read redacts a reply whose shown text starts with the envelope (kept as a tail)', () => {
    const row = { role: 'assistant', text: reply, ...rawFields(reply, `${reply}\n<walnut-card thread="th-0001" state="answered"/>`) }
    expect(row.rawTail).toBeDefined()
    const [out] = withWholeAssistantRawText([row]) as Array<{ rawText?: string; rawTail?: string }>
    expect(out.rawTail).toBeUndefined()
    expect(out.rawText).toContain(AI_ONLY_PLACEHOLDER)
    expect(out.rawText).toContain('<walnut-card thread="th-0001"')
    expect(out.rawText).not.toContain('crate nine')
  })

  it('a reply with no envelope is handed over as written, and the copy without raw fields keeps the rest', () => {
    const row = { role: 'assistant', text: 'Done.', rawTail: '\n<walnut-card thread="th-0002" state="done"/>' }
    expect((withWholeAssistantRawText([row])[0] as { rawText?: string }).rawText).toBe('Done.\n<walnut-card thread="th-0002" state="done"/>')
    expect(withoutRawFields(row)).toEqual({ role: 'assistant', text: 'Done.' })
  })
})

describe('the bytes the raw reply adds to the parsed rows', () => {
  const base = { sessionId: 's-bytes', cwd: '/w', version: '2.1.0' }
  const para = 'The beds along the fence are watered and the second row of seedlings is sorted by height, so the next pass only needs the path swept. '
  const lines: object[] = []
  for (let i = 0; i < 60; i++) {
    lines.push({ type: 'user', uuid: `u-${i}`, parentUuid: i ? `a-${i - 1}` : null, timestamp: new Date(Date.UTC(2026, 11, 4, 0, 0, i * 2)).toISOString(), ...base, message: { role: 'user', content: `ask ${i}` } })
    lines.push({ type: 'assistant', uuid: `a-${i}`, parentUuid: `u-${i}`, timestamp: new Date(Date.UTC(2026, 11, 4, 0, 0, i * 2 + 1)).toISOString(), ...base, message: { id: `msg_${i}`, role: 'assistant', content: [{ type: 'text', text: `${para.repeat(4)}\n\nFOR_USER_STATE: answered\nFOR_USER_NOW: reply ${i}` }] } })
  }
  it('a status line at the end of every reply adds under 10% to the rows\' JSON', () => {
    const rows = parseSessionMessages(lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
    const assistant = rows.filter((r) => r.role === 'assistant')
    expect(assistant.every((r) => r.rawTail !== undefined && r.rawText === undefined)).toBe(true)
    const withRaw = JSON.stringify(rows).length
    const without = JSON.stringify(rows.map(({ rawText: _a, rawTail: _b, ...rest }) => rest)).length
    expect((withRaw - without) / without).toBeLessThan(0.1)
  })
})
