/**
 * The session menu's "Raw input & output" shows a reply exactly as the session wrote it: every line
 * Walnut hides from a chat reply (the thread card line, the tasks line, the agent-ack and no-action
 * markers, the status report, an old version tag) is in it. The chat keeps
 * hiding them. The drop was in the history parse (`text` is the display text, nothing kept the
 * stored one for an assistant row); the fix is `rawText` on the row and the history route sending
 * it only when the read says `raw=1` (src/web/routes/raw-text-json.ts).
 *
 * The class: every kind of internal line. The kinds are one fixture reply each; each is proved to
 * be hidden from the chat first (or the fixture would prove nothing), then to survive in the raw
 * text, on the transcript parse and on an ACP engine's history. The route half is the wrapper and
 * a source check that every history route of sessions.ts installs it.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { HELD_ELSEWHERE, stripInternalLines } from '../../src/lib/internal-lines.js'
import { parseSessionMessages, type SessionHistoryMessage } from '../../src/core/history-parse.js'
import { shownAcpMessages } from '../../src/providers/acp-journal-projector.js'
import { rawTurnsOf } from '../../web/src/utils/raw-turns'
import { assistantRawTextOnJson, withoutAssistantRawText } from '../../src/web/routes/raw-text-json.js'

const CARD = '<walnut-card thread="th-a1b2c3d4e5f6" state="answered"/>'
const ABOUT = '<walnut-about tasks="task-garden-1"/>'

/** One reply per kind of internal line: the kind's name, and the text the session wrote. */
const KINDS: Array<[string, string]> = [
  ['thread card line', `The beds are watered.\n${CARD}`],
  ['two card lines', `Watered.\n<walnut-card thread="th-0f9e8d7c6b5a" state="done"/>\n${CARD}`],
  ['tasks line', `The beds are watered.\n${ABOUT}`],
  ['tasks line, then card line', `The beds are watered.\n${ABOUT}\n${CARD}`],
  ...HELD_ELSEWHERE.map((tag): [string, string] => [`turn marker ${tag}`, `Nothing to do.\n${tag}`]),
  ['status report lines', 'Done, the beds are watered.\n\nFOR_USER_STATE: working\nFOR_USER_NOW: watering'],
  ['version tag', '[v16908844] The beds are watered.'],
]

const base = { sessionId: 's-raw', cwd: '/w', version: '2.1.0' }
const viaHistory = (text: string) => {
  const jsonl = [
    { type: 'user', uuid: 'u-1', parentUuid: null, timestamp: '2026-12-04T01:00:00.000Z', ...base, message: { role: 'user', content: 'water the beds' } },
    { type: 'assistant', uuid: 'a-1', parentUuid: 'u-1', timestamp: '2026-12-04T01:00:01.000Z', ...base, message: { id: 'msg_1', role: 'assistant', content: [{ type: 'text', text }] } },
  ].map((l) => JSON.stringify(l)).join('\n') + '\n'
  return parseSessionMessages(jsonl).filter((m) => m.role === 'assistant')[0]!
}
const viaAcp = (text: string) => shownAcpMessages([{ role: 'assistant', text, timestamp: '2026-12-04T01:00:01.000Z' }])[0]!

/** What the raw view draws for a reply: the history row as the route sends it for `raw=1`, through the view's own turns. */
const rawViewShows = (row: SessionHistoryMessage): string[] =>
  rawTurnsOf([{ role: 'user', text: 'water the beds', timestamp: row.timestamp, msgId: 'u-1' }, row as never])[0]!.output.filter((p) => p.kind === 'text').map((p) => p.text)

describe('the raw view keeps every internal line of a reply, the chat keeps hiding them', () => {
  // The parse hides some kinds itself (the card line, the tasks line, the status report, the version
  // tag); the turn markers it leaves for the web to take off. Either way the raw
  // view shows the stored text.
  const hiddenByParse = new Set(['thread card line', 'two card lines', 'tasks line', 'tasks line, then card line', 'status report lines', 'version tag'])
  for (const [kind, text] of KINDS) {
    for (const [engine, parse] of [['transcript parse', viaHistory], ['ACP history', viaAcp]] as const) {
      it(`${kind}: ${engine}, the raw view shows it word for word`, () => {
        expect(rawViewShows(parse(text))).toEqual([text])
      })
    }
    it(`${kind}: the transcript parse still hides it from the chat text when it did`, () => {
      const row = viaHistory(text)
      if (hiddenByParse.has(kind)) {
        expect(row.text, 'the chat text keeps hiding it').not.toBe(text)
        expect(row.text).not.toContain('walnut-card')
        expect(row.text).not.toContain('walnut-about')
        expect(row.text).not.toContain('FOR_USER_')
        expect(row.rawText).toBe(text)
      } else {
        expect(row.text).toBe(text)
      }
    })
  }
  it('the kinds the parse hides are the kinds this list names (a new internal line kind gets a fixture)', () => {
    for (const kind of hiddenByParse) expect(KINDS.map(([k]) => k)).toContain(kind)
    for (const [kind, text] of KINDS) {
      if (!hiddenByParse.has(kind)) expect(viaHistory(text).text, `${kind} is now hidden by the parse: list it`).toBe(text)
    }
  })

  it('a reply with nothing hidden carries no raw text', () => {
    expect(viaHistory('Just words.\nMore words.')).not.toHaveProperty('rawText')
    expect(viaAcp('Just words.\nMore words.')).not.toHaveProperty('rawText')
  })

  it('a message of only a card line after a reply joins that reply\'s raw text, and stays out of its chat text', () => {
    const line = (o: object) => JSON.stringify({ ...base, ...o })
    const jsonl = [
      line({ type: 'user', uuid: 'u-1', parentUuid: null, timestamp: '2026-12-04T01:00:00.000Z', message: { role: 'user', content: 'water the beds' } }),
      line({ type: 'assistant', uuid: 'a-1', parentUuid: 'u-1', timestamp: '2026-12-04T01:00:01.000Z', message: { id: 'msg_1', role: 'assistant', content: [{ type: 'text', text: 'The beds are watered.' }] } }),
      line({ type: 'assistant', uuid: 'a-2', parentUuid: 'a-1', timestamp: '2026-12-04T01:00:02.000Z', message: { id: 'msg_2', role: 'assistant', content: [{ type: 'text', text: CARD }] } }),
    ].join('\n') + '\n'
    const rows = parseSessionMessages(jsonl).filter((m) => m.role === 'assistant')
    expect(rows).toHaveLength(1)
    expect(rows[0]!.text).toBe('The beds are watered.')
    expect(rows[0]!.rawText).toBe(`The beds are watered.\n\n${CARD}`)
  })

  it('the parse\'s shape version moved with this field (a parse cached before it lacks the raw text)', async () => {
    const { HISTORY_CACHE_SCHEMA } = await import('../../src/core/history-parse.js')
    expect(HISTORY_CACHE_SCHEMA).toBeGreaterThanOrEqual(19)
  })
})

describe('the history route sends an assistant row\'s raw text only when the raw view asks', () => {
  const rows = [
    { role: 'user', text: 'hi', rawText: 'hi + hint' },
    { role: 'assistant', text: 'Done.', rawText: `Done.\n${CARD}` },
    { role: 'assistant', text: 'Plain.' },
  ]
  const fake = () => {
    const sent: unknown[] = []
    const res = { json: (b: unknown) => { sent.push(b); return res } } as never
    return { res: res as { json: (b: unknown) => unknown }, sent }
  }

  it('leaves it off assistant rows by default and keeps a user row\'s', () => {
    const out = withoutAssistantRawText(rows)
    expect(out[0]).toHaveProperty('rawText', 'hi + hint')
    expect(out[1]).not.toHaveProperty('rawText')
    expect(out[2]).toBe(rows[2])
  })

  it('returns the same rows when no assistant row has one', () => {
    const plain = [rows[0], rows[2]]
    expect(withoutAssistantRawText(plain)).toBe(plain)
  })

  it('the wrap strips messages and revisedMessages, and passes any other body through', () => {
    const { res, sent } = fake()
    assistantRawTextOnJson(res as never, false)
    res.json({ messages: rows, revisedMessages: [rows[1]], total: 3 })
    res.json({ error: 'x' })
    const first = sent[0] as { messages: typeof rows; revisedMessages: typeof rows; total: number }
    expect(first.messages[1]).not.toHaveProperty('rawText')
    expect(first.revisedMessages[0]).not.toHaveProperty('rawText')
    expect(first.total).toBe(3)
    expect(sent[1]).toEqual({ error: 'x' })
  })

  it('raw=1 leaves the body as it is', () => {
    const { res, sent } = fake()
    assistantRawTextOnJson(res as never, true)
    const body = { messages: rows }
    res.json(body)
    expect(sent[0]).toBe(body)
  })

  // The class: every history read of sessions.ts (the main one and the subagent's) installs the wrap,
  // so a new history route cannot ship a reply twice to a reader that never draws the raw text.
  it('every history route of sessions.ts installs the wrap', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../../src/web/routes/sessions.ts'), 'utf8')
    const handlers = [...src.matchAll(/sessionsRouter\.get\('([^']*history[^']*)'[\s\S]*?\n\}\)/g)]
    expect(handlers.map((m) => m[1])).toEqual(['/:sessionId/history', '/:sessionId/subagent/:agentId/history'])
    for (const h of handlers) expect(h[0], h[1]).toContain('assistantRawTextOnJson(res')
  })

  it('the host replica\'s stream-file answer installs it too', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../../src/replica/away-session-reads.ts'), 'utf8')
    expect(src).toContain("assistantRawTextOnJson(res, req.query.raw === '1')")
  })
})
