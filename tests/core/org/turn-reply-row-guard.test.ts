/**
 * Guard for the class: every card line of every message of a turn lands on THAT turn's reply row,
 * whatever the order of its messages (src/core/org/turn-lines-durable.ts endRowId names the row the
 * mark keeps, src/core/org/turn-wrote.ts turnReplyRows places it, both on the history's rows and
 * its one turn rule, src/lib/turn-end-marker.ts).
 *
 * 2026-12-10: a turn Walnut's Stop check sent back ended on a message of card lines alone, which the
 * history folds into the reply before it, so the turn's rows ended on the CLI's sent-back note. Read
 * as a word, the note left the turn unanswered; his next message joined it, and the turn's lines went
 * under the NEXT turn's reply. Every order of a turn's messages up to five steps is walked here,
 * through the real parse of transcript lines written as Claude Code writes them, followed by an
 * ordinary turn: the marks land on the turn's last words and nowhere else. Invented garden data.
 */
import { describe, it, expect } from 'vitest'
import { parseSessionMessages } from '../../../src/core/session-history.js'
import { endRowId } from '../../../src/core/org/turn-lines-durable.js'
import { turnReplyRows } from '../../../src/core/org/turn-wrote.js'

/** A step of the turn after his message: words with a line, a line alone, plain words, a Stop hook's note, a tool call and its result. */
type Step = 'W' | 'L' | 'P' | 'S' | 'T'
const STEPS: readonly Step[] = ['W', 'L', 'P', 'S', 'T']

const at = (s: number) => new Date(Date.UTC(2026, 11, 10, 9, 0, 0) + s * 1000).toISOString()

/**
 * A turn whose words all come before its last tool call, ending on lines alone (`...TL`): the history
 * folds that message into the tool row, so its rows end on a tool call and read as a turn still
 * working. Not covered yet: it needs the parse to say the turn went on after that row.
 */
const linesAfterTool = (cur: readonly Step[]): boolean => cur.includes('T') && !cur.slice(cur.lastIndexOf('T')).some((s) => s === 'W' || s === 'P')

/** Every turn shape of 1 to `max` steps a real turn can have: it starts with words and ends on a message (never a note or a tool call). */
function shapes(max: number): Step[][] {
  const out: Step[][] = []
  const walk = (cur: Step[]) => {
    if (cur.length && cur[cur.length - 1] !== 'S' && cur[cur.length - 1] !== 'T' && !linesAfterTool(cur)) out.push([...cur])
    if (cur.length === max) return
    for (const s of STEPS) {
      if (!cur.length && s !== 'W' && s !== 'P') continue
      walk([...cur, s])
    }
  }
  walk([])
  return out
}

describe('a turn\'s card lines land on its own reply row, in every order of its messages', () => {
  const all = shapes(5)

  it('walks every shape', () => {
    // 2 first steps, then 5 choices each, a note or a tool call never last.
    expect(all.length).toBeGreaterThan(600)
    expect(all.some((s) => s.join('').endsWith('SL')) && all.some((s) => s.join('').includes('TSW'))).toBe(true)
  })

  it.todo('lines alone after the turn\'s last tool call (`WTL`): the parse folds them into the tool row, and the turn reads as still working')

  it.each(all.map((s) => [s.join('')]))('%s, then an ordinary turn', (name) => {
    const steps = name.split('') as Step[]
    let seq = 0
    let t = 0
    const lines: object[] = []
    const ids: string[] = []
    let reply = ''
    let last = ''
    const user = (text: string, meta = false) => lines.push({ type: 'user', uuid: `u-${++seq}`, timestamp: at(++t), ...(meta ? { isMeta: true } : {}), message: { role: 'user', content: meta ? text : [{ type: 'text', text }] } })
    const say = (text: string) => {
      const id = `msg-${++seq}`
      lines.push({ type: 'assistant', uuid: `a-${seq}`, timestamp: at(++t), message: { id, type: 'message', role: 'assistant', model: 'claude', content: [{ type: 'text', text }] } })
      ids.push(id)
      last = text
      return id
    }
    user('when do the beans go in?')
    steps.forEach((s, i) => {
      const line = `<walnut-card thread="th-00000000b${i}" state="answered" summary="Bed ${i} is ready."/>`
      if (s === 'T') {
        lines.push({ type: 'assistant', uuid: `a-${++seq}`, timestamp: at(++t), message: { id: `msg-t${seq}`, type: 'message', role: 'assistant', model: 'claude', content: [{ type: 'tool_use', id: `toolu_${seq}`, name: 'Bash', input: { command: 'ls beds' } }] } })
        lines.push({ type: 'user', uuid: `u-${++seq}`, timestamp: at(++t), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `toolu_${seq - 1}`, content: 'beds' }] } })
      } else if (s === 'S') user('Stop hook feedback:\nWalnut: your reply holds no card line for a thread.', true)
      else if (s === 'L') say(line)
      else reply = say(s === 'W' ? `Bed ${i} gets beans next week.\n${line}` : `Bed ${i} is dug.`)
    })
    const endMs = Date.parse(at(t))
    const end = { ids: [...ids], words: last, untilMs: endMs }
    user('<walnut-message from-task="peer-1" kind="message">Water the seed trays.</walnut-message>')
    const nextId = say('The seed trays are watered.')
    const rows = parseSessionMessages(lines.map((l) => JSON.stringify(l)).join('\n'))
    // The mark the turn's end leaves: the row its streamed messages and last words name.
    const row = endRowId(rows, end)
    expect(row, 'the end names the turn\'s last words').toBe(reply)
    const placed = turnReplyRows(rows, [{ atMs: endMs, value: 'th-garden', row }])
    expect([...placed.entries()].map(([i, v]) => [rows[i]!.msgId, v]), `${name}: ${JSON.stringify(rows.map((r) => [r.role, r.msgId, r.injected ?? false]))}`).toEqual([[reply, ['th-garden']]])
    expect([...placed.keys()].some((i) => rows[i]!.msgId === nextId)).toBe(false)
  })
})
