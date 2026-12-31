/**
 * Class guard: a turn's card lines Walnut could not write are told to the session that wrote them,
 * never only a log row (2026-12-19). Two ways a
 * turn's lines went unheard:
 *  - applyReplyCards threw: its catch only logged, and a throw before the lines were read told nothing;
 *  - the turn end's queued write threw outside applyReplyCards: the queue swallows it
 *    (status-thread-carded.ts heldAtMost).
 * Read from the source (src/core/org/reply-card.ts, src/core/session-hooks/builtins.ts), and the
 * wrapper run with the riding store stubbed. Made-up data.
 */
import { describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'

const code = (f: string) => fs.readFileSync(f, 'utf8').split('\n').map((l) => l.replace(/^\s*(\/\/|\*|\/\*\*).*$/, '')).join('\n')
const CARD = code('src/core/org/reply-card.ts')
const HOOKS = code('src/core/session-hooks/builtins.ts')
/** From `head` to the next top-level declaration (a signature's own braces make brace depth no guide). */
const bodyOf = (src: string, head: string): string => {
  const at = src.indexOf(head)
  expect(at, head).toBeGreaterThanOrEqual(0)
  const next = src.slice(at + head.length).search(/\n(export |function |async function |const |interface |type )/)
  return next < 0 ? src.slice(at) : src.slice(at, at + head.length + next)
}

describe('a turn\'s card lines that went unwritten are told', () => {
  it('applyReplyCards tells a throw as notApplied, and tells what it collected even when it threw before reading the lines', () => {
    const apply = bodyOf(CARD, 'export async function applyReplyCards(')
    expect(apply).toMatch(/\} catch \(err\) \{\n\s*error = [^\n]*if \(read \? read\.tagged \|\| !!wrote\.held\?\.length : [^\n]*\) refuse\(refusal\.notApplied\(/)
    expect(apply).toMatch(/\} finally \{\n\s*if \(read \|\| error\) \{/)
  })

  it('every queued write of a turn\'s card lines is wrapped so a throw outside applyReplyCards is told', () => {
    const allowed: Record<string, string> = {
      'src/core/org/thread-settle-run.ts': 'settles threads on the clock; no session wrote lines in it',
      'src/core/org/reply-held-decision.ts': 'stores a held reply\'s decision before the turn\'s end, which reads the same line again: one not written here is written, or told, there',
    }
    const files = fs.readdirSync('src', { recursive: true }).map(String).filter((f) => f.endsWith('.ts')).map((f) => `src/${f}`)
    const callers = files.filter((f) => /\bqueueCardWrite\(/.test(code(f)) && !/export function queueCardWrite\(/.test(code(f)))
    for (const f of callers) {
      if (f in allowed) continue
      for (const line of code(f).split('\n').filter((l) => /\bqueueCardWrite\(/.test(l))) expect(line, f).toMatch(/queueCardWrite\(sessionId, async \(\) => linesLostTold\(/)
    }
    expect(callers.sort()).toEqual(['src/core/org/reply-card.ts', ...Object.keys(allowed)].sort())
  })
})

describe('linesLostTold', () => {
  it('tells a throw of the queued write once as a riding line, never throws, and tells nothing for a task that asks no lines', async () => {
    vi.resetModules()
    const rode: Array<{ sid: string; text: string }> = []
    vi.doMock('../../../src/core/sessions/status-riding.js', async (original) => ({ ...(await original<typeof import('../../../src/core/sessions/status-riding.js')>()), rideLine: (sid: string, _k: string, text: string) => { rode.push({ sid, text }); return true } }))
    vi.doMock('../../../src/core/sessions/status-thread-asked.js', () => ({ forgetRefusedRows: () => {}, noteRefusedRow: () => {} }))
    try {
    const { linesLostTold } = await import('../../../src/core/org/reply-card-told.js')
    const at = { taskId: 'task-garden', sessionId: 'sid-garden-1', endedAt: '2026-12-19T09:00:00.000Z', cards: true }
    await expect(linesLostTold(at, async () => { throw new Error('store offline') })).resolves.toBeUndefined()
    expect(rode).toHaveLength(1)
    expect(rode[0].text).toContain('failed while writing the card lines of your turn that ended at 2026-12-19T09:00:00.000Z')
    await linesLostTold({ ...at, sessionId: 'sid-garden-2', cards: false }, async () => { throw new Error('store offline') })
    await linesLostTold({ ...at, sessionId: 'sid-garden-3' }, async () => {})
    expect(rode).toHaveLength(1)
    } finally {
    vi.doUnmock('../../../src/core/sessions/status-riding.js'); vi.doUnmock('../../../src/core/sessions/status-thread-asked.js')
    }
  })
})
