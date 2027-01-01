/**
 * ChatEarlierBlock's folding (web/src/components/sessions/ChatEarlierBlock.tsx):
 * the earlier part of a chat arrives in the phone's row shape, text rows and
 * tool/thinking rows interleaved; the block shows the text and folds each run
 * of steps between them into one muted line.
 */
import { describe, expect, it } from 'vitest'
import { buildWalnutMessage } from '../../src/core/peers/walnut-message-tag.js'
import { earlierParts, type ChatEarlierMessage } from '../../web/src/components/sessions/chat-earlier-parts'

const row = (id: string, role: 'user' | 'assistant', text: string, kind?: ChatEarlierMessage['kind']): ChatEarlierMessage =>
  ({ id, role, text, ...(kind ? { kind } : {}) })

describe('earlierParts', () => {
  it('keeps text rows in order and folds each run of steps into one count', () => {
    const parts = earlierParts([
      row('m0', 'user', 'Find the seed list'),
      row('m1', 'assistant', 'Thinking about it', 'thinking'),
      row('m2', 'assistant', 'Bash', 'tool'),
      row('m3', 'assistant', 'Read', 'tool'),
      row('m4', 'assistant', 'Found it in the garden notes.'),
      row('m5', 'assistant', 'Grep', 'tool'),
      row('m6', 'user', 'Thanks'),
    ])
    expect(parts).toEqual([
      { kind: 'text', row: row('m0', 'user', 'Find the seed list') },
      { kind: 'steps', key: 'm1', count: 3 },
      { kind: 'text', row: row('m4', 'assistant', 'Found it in the garden notes.') },
      { kind: 'steps', key: 'm5', count: 1 },
      { kind: 'text', row: row('m6', 'user', 'Thanks') },
    ])
  })

  it('drops blank text rows and keeps notification rows as text parts', () => {
    const parts = earlierParts([
      row('m0', 'assistant', '   '),
      row('m1', 'user', 'Turn interrupted', 'notification'),
      row('m2', 'user', 'Again, please'),
    ])
    expect(parts.map((p) => p.kind === 'text' ? p.row.id : p.key)).toEqual(['m1', 'm2'])
  })

  it('reads a user row as the chat does: only what the person wrote is theirs', () => {
    const note = buildWalnutMessage({ kind: 'notification', attrs: { from: 'Walnut', outcome: 'completed' }, body: 'The seeds arrived.' })
    const parts = earlierParts([
      row('m0', 'user', 'Plant the beans'),
      row('m1', 'user', '[Request interrupted by user]'),
      row('m2', 'user', note),
      row('m3', 'user', `${note}\n\nAnd the peas`),
      { ...row('m4', 'user', 'Base directory for this skill: /tmp/garden'), sentBy: 'cli' },
      row('m5', 'assistant', '[Request interrupted by user]'),
    ])
    expect(parts.map((p) => p.kind === 'text' ? [p.kind, p.row.role, p.row.text] : [p.kind])).toEqual([
      ['text', 'user', 'Plant the beans'],
      ['cut'],
      ['notes'],
      ['notes'],
      ['text', 'user', 'And the peas'],
      ['steps'],
      ['text', 'assistant', '[Request interrupted by user]'],
    ])
    expect(new Set(parts.map((p) => p.kind === 'text' ? p.row.id : p.key)).size).toBe(parts.length)
  })

  it('answers nothing for nothing', () => {
    expect(earlierParts([])).toEqual([])
  })
})
