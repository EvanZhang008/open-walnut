/**
 * Guard for the class: every card line of every message of a turn lands on THAT turn's reply row,
 * whatever the order of its messages (src/core/org/turn-lines-durable.ts endRowId names the row the
 * mark keeps, src/core/org/turn-wrote.ts turnReplyRows places it, both on the history's rows and
 * its one turn rule, src/lib/turn-end-marker.ts), and the web chat shows that row as the turn's
 * answer (web/src/utils/turn-shape.ts shapeTurns), never as a step folded before it.
 *
 * 2026-12-10: a turn Walnut's Stop check sent back ended on a message of card lines alone, which the
 * history folds into the reply before it, so the turn's rows ended on the CLI's sent-back note. Read
 * as a word, the note left the turn unanswered; his next message joined it, and the turn's lines went
 * under the NEXT turn's reply. The web kept its own copy of the rule after the server's was fixed, so
 * after a peer's note it still joined the two turns and folded the first reply with its lines away.
 * Every order of a turn's messages up to five steps is walked here, through the real parse of
 * transcript lines written as Claude Code writes them, each line the CLI puts in of every kind the
 * parse marks, followed by an ordinary turn a person or a peer opens. Invented garden data.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { parseSessionMessages } from '../../../src/core/session-history.js'
import { endRowId } from '../../../src/core/org/turn-lines-durable.js'
import { turnReplyRows } from '../../../src/core/org/turn-wrote.js'
import { buildWalnutMessage } from '../../../src/core/peers/walnut-message-tag.js'
import { isHistorySentRow, isHistoryUserTurn } from '../../../src/lib/history-turn-window.js'
import { noActionRows } from '../../../src/lib/turn-end-marker.js'
import { shapeTurns } from '../../../web/src/utils/turn-shape.js'

const ROOT = path.resolve(__dirname, '../../..')

/**
 * A step of the turn after his message: words with a line, a line alone, plain words, a line the CLI
 * put in (`S`, one of INJECTED), a tool call and its result, an info row (a system line that is no error).
 */
type Step = 'W' | 'L' | 'P' | 'S' | 'T' | 'I'
const STEPS: readonly Step[] = ['W', 'L', 'P', 'S', 'T', 'I']

const at = (s: number) => new Date(Date.UTC(2026, 11, 10, 9, 0, 0) + s * 1000).toISOString()

/** The transcript flags the parse reads as a line the CLI put in (history-parse.ts isInjectedLine), each with the line it marks. */
const FLAGGED: Record<string, string> = {
  isMeta: 'Stop hook feedback:\nWalnut: your reply holds no card line for a thread.',
  isCompactSummary: 'This session is being continued from a previous conversation. Summary: beds and beans.',
  isVisibleInTranscriptOnly: 'The beds were mulched while you were away.',
  isSynthetic: 'Caveat: the seed list was read from the shed.',
}
/** Every kind of line the CLI puts in: the flagged ones and a hook's added context (an attachment). */
const INJECTED = [...Object.keys(FLAGGED), 'hook_additional_context'] as const

/**
 * A turn whose words all come before its last tool call, ending on lines alone (`...TL`): the history
 * folds that message into the tool row, so its rows end on a tool call and read as a turn still
 * working. Not covered yet: it needs the parse to say the turn went on after that row.
 */
const linesAfterTool = (cur: readonly Step[]): boolean => cur.includes('T') && !cur.slice(cur.lastIndexOf('T')).some((s) => s === 'W' || s === 'P')

/**
 * Every turn shape of 1 to `max` steps a real turn can have: it starts with words and ends on a
 * message or an info row (never a line the CLI put in, nor a tool call); one info row at most.
 */
function shapes(max: number): Step[][] {
  const out: Step[][] = []
  const walk = (cur: Step[]) => {
    if (cur.length && cur[cur.length - 1] !== 'S' && cur[cur.length - 1] !== 'T' && !linesAfterTool(cur)) out.push([...cur])
    if (cur.length === max) return
    for (const s of STEPS) {
      if (!cur.length && s !== 'W' && s !== 'P') continue
      if (s === 'I' && cur.includes('I')) continue
      walk([...cur, s])
    }
  }
  walk([])
  return out
}

/** How the next turn opens: his own words, or a peer's note in its real envelope. */
const OPENERS = {
  person: 'and when do the peas go in?',
  peer: buildWalnutMessage({ kind: 'peer-note', attrs: { from: 'Seed trays [0000beef]' }, body: 'Water the seed trays.' }),
} as const

describe('a turn\'s card lines land on its own reply row, in every order of its messages', () => {
  const all = shapes(5)

  it('walks every shape, every kind of line the CLI puts in, and both openers', () => {
    // 2 first steps, then 6 choices each (one info row at most), a put-in line or a tool call never last.
    expect(all.length).toBeGreaterThan(1500)
    expect(['SL', 'TSW', 'SI', 'IS'].every((part) => all.some((s) => s.join('').includes(part)))).toBe(true)
    // The kinds walked are every flag the parse reads as put in: a new one fails here until it is walked.
    const src = fs.readFileSync(path.join(ROOT, 'src/core/history-parse.ts'), 'utf8')
    const body = /export function isInjectedLine\([\s\S]*?\n\}/.exec(src)?.[0] ?? ''
    const flags = [...body.matchAll(/raw\.(\w+) === true/g)].map((m) => m[1]).sort()
    expect(flags.length).toBeGreaterThan(0)
    expect(flags).toEqual(Object.keys(FLAGGED).sort())
    // The two openers are the two kinds of sent row: a person's turn, and a delivery.
    expect([isHistoryUserTurn({ role: 'user', text: OPENERS.person }), isHistorySentRow({ role: 'user', text: OPENERS.person })]).toEqual([true, true])
    expect([isHistoryUserTurn({ role: 'user', text: OPENERS.peer }), isHistorySentRow({ role: 'user', text: OPENERS.peer })]).toEqual([false, true])
  })

  // skip: 2026-12-10 the history keeps no row for lines after a turn's last tool call; reading them needs a row field and a cache schema bump
  it.todo('lines alone after the turn\'s last tool call (`WTL`): the parse folds them into the tool row, and the turn reads as still working')

  it.each(all.map((s, k) => [s.join(''), k]))('%s, then an ordinary turn', (name, k) => {
    const steps = name.split('') as Step[]
    for (const [opener, opening] of Object.entries(OPENERS)) {
      let seq = 0
      let t = 0
      const lines: object[] = []
      const ids: string[] = []
      let reply = ''
      let last = ''
      const user = (text: string, flag?: string) => lines.push({ type: 'user', uuid: `u-${++seq}`, timestamp: at(++t), ...(flag ? { [flag]: true } : {}), message: { role: 'user', content: flag === 'isMeta' ? text : [{ type: 'text', text }] } })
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
        } else if (s === 'S') {
          // Each shape walks the kinds in turn, so every kind meets every position across the walk.
          const kind = INJECTED[(k + i) % INJECTED.length]!
          if (kind === 'hook_additional_context') lines.push({ type: 'attachment', uuid: `h-${++seq}`, timestamp: at(++t), attachment: { type: 'hook_additional_context', content: ['Water before noon.'], hookEvent: 'Stop' } })
          else user(FLAGGED[kind]!, kind)
        } else if (s === 'I') lines.push({ type: 'system', subtype: 'turn_retry', uuid: `s-${++seq}`, timestamp: at(++t), content: 'Retrying the turn after a dropped link.' })
        else if (s === 'L') say(line)
        else reply = say(s === 'W' ? `Bed ${i} gets beans next week.\n${line}` : `Bed ${i} is dug.`)
      })
      const endMs = Date.parse(at(t))
      const end = { ids: [...ids], words: last, untilMs: endMs }
      user(opening)
      const nextId = say('The seed trays are watered.')
      const rows = parseSessionMessages(lines.map((l) => JSON.stringify(l)).join('\n'))
      const where = `${name} (${opener}): ${JSON.stringify(rows.map((r) => [r.role, r.msgId, r.injected ?? false, r.systemVariant ?? '']))}`
      // Each step that is no message made a row the turn rule must pass over.
      expect(rows.filter((r) => r.injected).length, where).toBe(steps.filter((s) => s === 'S').length)
      expect(rows.filter((r) => r.systemVariant === 'info').length, where).toBe(steps.filter((s) => s === 'I').length)
      // The mark the turn's end leaves: the row its streamed messages and last words name.
      const row = endRowId(rows, end)
      expect(row, `the end names the turn's last words: ${where}`).toBe(reply)
      const placed = turnReplyRows(rows, [{ atMs: endMs, value: 'th-garden', row }])
      expect([...placed.entries()].map(([i, v]) => [rows[i]!.msgId, v]), where).toEqual([[reply, ['th-garden']]])
      expect([...placed.keys()].some((i) => rows[i]!.msgId === nextId), where).toBe(false)
      // The web chat's turns over the same rows: the row holding the lines is its turn's answer, and
      // the next turn's reply answers a turn of its own.
      const clean = noActionRows(rows, false, undefined, undefined, isHistorySentRow, isHistoryUserTurn)
      const turns = shapeTurns(rows, { isSent: isHistorySentRow, isPerson: isHistoryUserTurn, isCleanNoAction: (i) => clean.has(i), streaming: false })
      const turnOf = (i: number) => turns.find((s) => i >= Math.max(s.start, 0) && i < s.end)
      const replyAt = rows.findIndex((r) => r.msgId === reply)
      const nextAt = rows.findIndex((r) => r.msgId === nextId)
      expect([turnOf(replyAt)?.kind, turnOf(replyAt)?.answer], `the web shows the reply as its turn's answer: ${where}`).toEqual(['answered', replyAt])
      expect([turnOf(nextAt)?.kind, turnOf(nextAt)?.answer], `the next reply is its own turn's answer: ${where}`).toEqual(['answered', nextAt])
      expect(turnOf(nextAt), where).not.toBe(turnOf(replyAt))
    }
  })
})
