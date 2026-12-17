/**
 * Guard: every transcript row an agent reads with `sentBy: "person"` holds only the person's own
 * words (2026-12-17 audit: 47 rows of task_history read sentBy person while their text opened with a
 * Walnut notification; the CLI joins what is pending into his line, and the row kept his part only in
 * personText, so a reader of its text took Walnut's notice for his words, and his words are what a
 * go-ahead stands on). A row that holds a notice or another session's mail beside his words is
 * answered as two rows: the rest an agent's, his words alone the person's (core/sessions/his-rows-own.ts).
 *
 * The class is every reader that hands transcript rows to an agent: the ops that read the transcript
 * route, and the server's own readers of the projection (buildSessionTranscript). A new one fails
 * here until it passes the rows through hisRowsOwn, or says why it needs not. Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { agentHistory, shapeHistory } from '../../src/ops/task-history-shape.js'
import { hisRowsOwn } from '../../src/core/sessions/his-rows-own.js'
import { ownerSection, sampleOwnerTranscript } from '../../src/core/routines/offline-run.js'
import { personTextOf, transcriptSentBy } from '../../src/core/sessions/transcript-sent-by.js'

const ROOT = path.resolve(__dirname, '../..')
const AT = '2026-12-17T09:00:00.000Z'
const NOTICE = '<walnut-message kind="notification" from="Walnut" outcome="status" note="status changes of tasks you follow, not a work request">\nA task you follow changed its status (Walnut\'s record, not a report):\n- "Prune the roses" (t-roses): Completed.\n</walnut-message>'
const HIS = 'ok go ahead and order the compost'

/** A user row as the transcript route builds it (session-projection.ts sentByOf): its sender and his part. */
function routeRow(text: string): Record<string, unknown> {
  const sentBy = transcriptSentBy({ role: 'user', text })
  const personText = sentBy === 'person' ? personTextOf(text) : undefined
  return { role: 'user', timestamp: AT, msgId: 'row-1', sentBy, text, ...(personText !== undefined ? { personText } : {}) }
}

/** No row reads the person's while its text holds anything but his words. */
function onlyHisWords(rows: Array<Record<string, unknown>>): void {
  for (const r of rows.filter((x) => x.sentBy === 'person')) {
    expect(String(r.text)).not.toMatch(/<walnut-message|^\[(notification|peer-note|reply|trigger)/)
    expect(r.personText, 'his part is the row itself').toBeUndefined()
    // No field of his row carries the whole line (review 2026-12-17: textWithoutContext still held the notice).
    expect(r.textWithoutContext, 'the whole line is not his').toBeUndefined()
    expect(r.added, 'what Walnut added is not his').toBeUndefined()
  }
}

describe("a person's row holds only his words", () => {
  it('a notice the CLI joined in front of his line: the notice an agent\'s row, then his words alone', () => {
    const row = routeRow(`${NOTICE}\n\n${HIS}`)
    // The route's own reading (control): the row is his, his part in personText.
    expect(row).toMatchObject({ sentBy: 'person', personText: HIS })
    const out = hisRowsOwn([row])
    expect(out.map((r) => r.sentBy)).toEqual(['agent', 'person'])
    expect(out[0].text).toBe(NOTICE)
    expect(out[1]).toMatchObject({ sentBy: 'person', text: HIS, timestamp: AT, msgId: 'row-1' })
    onlyHisWords(out)
    // Idempotent: a split row is read again as it is.
    expect(hisRowsOwn(out)).toEqual(out)
  })

  it('a notice holding the very words he typed keeps them: the rest is rebuilt from its parts, never cut', () => {
    const quoting = '<walnut-message kind="notification" from="Walnut" outcome="status" note="status changes">\nThe gardener asked "yes or no" about the hedge.\n</walnut-message>'
    const out = hisRowsOwn([routeRow(`${quoting}\n\nyes`)])
    expect(out.map((r) => [r.sentBy, r.text])).toEqual([['agent', quoting], ['person', 'yes']])
  })

  it('the whole line\'s fields stay off his row (a context block Walnut added, the text without it)', () => {
    const row = { ...routeRow(`${NOTICE}\n\n${HIS}`), textWithoutContext: `${NOTICE}\n\n${HIS}`, added: [{ kind: 'context', text: 'Task: compost' }] }
    const out = hisRowsOwn([row])
    onlyHisWords(out)
    expect(out[0]).toMatchObject({ sentBy: 'agent', added: row.added })
    expect(out[0].textWithoutContext).toBeUndefined()
  })

  it('fuzz: notices in front, after and among his words, his words inside them too: his row is his part exactly, every notice kept whole', () => {
    // A fixed seed: the same 300 lines every run.
    let seed = 1217
    const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n }
    const WORDS = ['yes', 'ok go ahead', 'no', 'order the compost', 'yes or no', 'prune them today', 'done']
    const notice = (i: number) => `<walnut-message kind="notification" from="Walnut" outcome="status" note="status changes">\nThe gardener asked "${WORDS[i % WORDS.length]}" about bed ${i}.\n</walnut-message>`
    for (let n = 0; n < 300; n++) {
      const front = Array.from({ length: rnd(3) }, (_, i) => notice(n + i))
      const after = Array.from({ length: rnd(3) }, (_, i) => notice(n + 7 + i))
      const his = WORDS[rnd(WORDS.length)]!
      const text = [...front, his, ...after].join('\n\n')
      const row = routeRow(text)
      const out = hisRowsOwn([row])
      onlyHisWords(out)
      const mine = out.filter((r) => r.sentBy === 'person')
      expect(mine.map((r) => r.text), text).toEqual([row.personText ?? text])
      const rest = out.filter((r) => r.sentBy !== 'person').map((r) => String(r.text)).join('\n\n')
      for (const e of [...front, ...after]) expect(rest, text).toContain(e)
    }
  })

  it('his row with nothing beside it, and a notice alone, are answered as they are', () => {
    const plain = routeRow(HIS)
    const alone = routeRow(NOTICE)
    expect(hisRowsOwn([plain, alone])).toEqual([plain, alone])
  })

  for (const [form, read] of [
    ['the full form', (rows: Array<Record<string, unknown>>) => shapeHistory(rows, {}).messages],
    ['the compact form', (rows: Array<Record<string, unknown>>) => shapeHistory(rows, { compact: true }).messages],
    ['an agent\'s default answer', (rows: Array<Record<string, unknown>>) => (agentHistory({ messages: rows }, {}) as { messages: Array<Record<string, unknown>> }).messages],
  ] as const) {
    it(`task_history, ${form}: his words are the person's row, the notice is not`, () => {
      const out = read([routeRow(`${NOTICE}\n\n${HIS}`), { role: 'assistant', timestamp: AT, text: 'Ordering the compost now.' }])
      onlyHisWords(out)
      expect(out.filter((r) => r.sentBy === 'person').map((r) => r.text)).toEqual([HIS])
    })
  }

  it('a routine run offline reads the notice as Walnut\'s, his words as the user\'s', () => {
    const sample = sampleOwnerTranscript({ sessionId: 's-1', savedAt: AT, truncated: false, messages: [routeRow(`${NOTICE}\n\n${HIS}`) as never] })
    const text = ownerSection({ id: 'r-1', name: 'Compost check' } as never, { id: 't-1', title: 'Garden' } as never, 'clouddev', [], { quotes: false, sample })
    expect(text).toContain(`user:\n${HIS}`)
    expect(text).not.toMatch(/user:\n<walnut-message/)
    expect(text).toContain('walnut (not the user):')
  })

  /** Readers of the projection that hand no row to an agent as his, or read his part themselves, and why. */
  const NOT_AN_AGENT_READER: Record<string, string> = {
    'src/core/session-projection.ts': 'builds the rows (sentBy, personText): the route and every reader below read them',
    'src/core/sessions/turn-end-transcript.ts': 'the route\'s own read of the projection, answered through the ops above',
    'src/core/org/reflection/context.ts': 'reads his part itself: personText of a person\'s row (context.ts)',
  }

  it('every server reader of the projection passes its rows through hisRowsOwn, or says why it needs not', () => {
    const files: string[] = []
    const walk = (d: string) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (p.endsWith('.ts')) files.push(p) } }
    walk(path.join(ROOT, 'src/core'))
    const readers = files.filter((f) => /\bbuildSessionTranscript\(/.test(fs.readFileSync(f, 'utf8'))).map((f) => path.relative(ROOT, f))
    expect(readers, 'the projection readers moved: find them again').toEqual(expect.arrayContaining(['src/core/routines/offline-run.ts']))
    expect(readers.filter((f) => !(f in NOT_AN_AGENT_READER) && !/\bhisRowsOwn\(/.test(fs.readFileSync(path.join(ROOT, f), 'utf8'))), 'a reader that hands transcript rows to an agent: pass them through hisRowsOwn').toEqual([])
  })

  it('every op that reads the transcript route passes its rows through hisRowsOwn', () => {
    const dir = path.join(ROOT, 'src/ops')
    const readers = fs.readdirSync(dir).filter((f) => f.endsWith('.ts')).filter((f) => /call\('GET', [^\n]*\/transcript\b/.test(fs.readFileSync(path.join(dir, f), 'utf8')))
    expect(readers, 'the transcript readers moved: find them again').toEqual(expect.arrayContaining(['core.ts', 'work.ts']))
    expect(readers.filter((f) => !/\bhisRowsOwn\(/.test(fs.readFileSync(path.join(dir, f), 'utf8'))), 'an op that answers transcript rows: pass them through hisRowsOwn').toEqual([])
  })
})
