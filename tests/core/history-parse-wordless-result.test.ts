/**
 * A call whose answer holds no words has its answer all the same (src/core/history-parse.ts).
 *
 * 2026-12-28: ToolSearch answers with tool references only, so its saved call had no result, and
 * the chat read it as still running: its finished turn said "Working" again each time the next one
 * started. Every shape an answer without words comes in is here; only a call nothing answered has none.
 */
import { describe, it, expect, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants())

import { parseSessionMessages } from '../../src/core/session-history.js'

const sid = 'sess-wordless'
const at = (s: number) => new Date(Date.UTC(2026, 11, 28, 8, 0, s)).toISOString()
/** One call, then each of `answers` as the CLI saves it. */
function resultOf(name: string, ...answers: unknown[]): unknown {
  const rows: object[] = [
    { type: 'user', uuid: 'u1', parentUuid: null, sessionId: sid, timestamp: at(0), message: { role: 'user', content: 'read faster' } },
    { type: 'assistant', uuid: 'a1', parentUuid: 'u1', sessionId: sid, timestamp: at(1), message: { id: 'm1', role: 'assistant', content: [{ type: 'tool_use', id: 't1', name, input: { query: 'x' } }] } },
  ]
  answers.forEach((content, i) => rows.push({ type: 'user', uuid: `r${i}`, parentUuid: i ? `r${i - 1}` : 'a1', sessionId: sid, timestamp: at(2 + i), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', ...(content === undefined ? {} : { content }) }] } }))
  const tools = parseSessionMessages(rows.map((r) => JSON.stringify(r)).join('\n') + '\n').flatMap((m) => m.tools ?? [])
  expect(tools).toHaveLength(1)
  return tools[0]!.result
}

describe('a call answered without words', () => {
  it.each([
    ['tool references (ToolSearch)', [{ type: 'tool_reference', tool_name: 'mcp__walnut__voice_settings' }]],
    ['an empty list', []],
    ['an empty string', ''],
    ['an empty text block', [{ type: 'text', text: '' }]],
    ['no content at all', undefined],
    ['an image of no known file', [{ type: 'image', source: { type: 'base64', data: 'AA==' } }]],
  ])('%s: it has a result, an empty one', (_name, content) => {
    expect(resultOf('ToolSearch', content)).toBe('')
  })

  it('a call nothing answered has none', () => {
    expect(resultOf('Bash')).toBeUndefined()
  })

  it('a copy without words does not take the words of the one before it', () => {
    expect(resultOf('Bash', 'a.txt', [])).toBe('a.txt')
  })
})
