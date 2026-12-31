/**
 * Ratchet: no Walnut notice leads a person's words, and no turn that took them ends on the
 * agent-ack line alone (src/core/sessions/person-words-first.ts, ack-on-person.ts).
 *
 * A notice in front of a person's words can make the model answer the notice with only the
 * agent-ack line and leave the words unanswered. Every path that puts a notice and a person's words
 * in one line is listed here, read from the source, so a new one fails until it is placed:
 *   - each note sendMessageToSession reads (`await pending...(`, `waitNoteFor(`) is in `notes`
 *     (after the person's words) or in `leads` with its reason below;
 *   - the line is built by composeLine with `personFirst: hisWords` (hisWords = sentByPerson, the one rule);
 *   - markProcessing orders a fresh line's rows with personRowsFirst;
 *   - the Stop hook runs ackOnPersonAtStop and the server starts the turn-end watch.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import { composeLine, personRowsFirst } from '../../../src/core/sessions/person-words-first.js'
import { RIDER_NOTICE_OUTCOMES, splitRiders } from '../../../src/lib/history-walnut-riders.js'
import { ACK_ON_PERSON_REASON } from '../../../src/core/sessions/ack-on-person.js'

const QUEUE = fs.readFileSync('src/core/session-message-queue.ts', 'utf8')

/** What may lead a person's words, and why. */
const LEADS_HIS_WORDS: Record<string, string> = {
  appState: 'an App\'s AI-only brief counts only at the head of a line (lib/ai-only-envelope.ts); its state-change notes follow his words',
  switchContext: 'the conversation an engine switch carried: history before the message, not a notice',
}

function sendBody(): string {
  const start = QUEUE.indexOf('export async function sendMessageToSession(')
  expect(start).toBeGreaterThan(0)
  return QUEUE.slice(start, QUEUE.indexOf('\nexport ', start + 10))
}

const listOf = (src: string, name: string): string[] => {
  const m = new RegExp(`const ${name} = \\[([^\\]]*)\\]`).exec(src)
  expect(m, `sendMessageToSession declares \`const ${name} = [...]\``).toBeTruthy()
  return m![1].split(',').map((s) => s.trim().replace(/\?\.\w+$/, '')).filter(Boolean)
}

describe('no notice leads a person\'s words', () => {
  it('every note the send reads is placed: after his words, or a known lead with its reason', () => {
    const body = sendBody()
    const read = [...body.matchAll(/const (\w+) = [^;\n]*?await (?:pending\w+|waitNoteFor)\(/g)].map((m) => m[1]!)
    expect(read.length).toBeGreaterThan(5)
    const notes = listOf(body, 'notes')
    const leads = listOf(body, 'leads')
    expect(leads.sort()).toEqual(Object.keys(LEADS_HIS_WORDS).sort())
    // Only the App's AI-only briefs lead; its notes of what changed ride after the person's words.
    expect(body).toMatch(/const leads = \[appState\?\.briefs, switchContext\?\.text\]/)
    expect(notes).toContain('appState')
    const unplaced = read.filter((n) => !notes.includes(n) && !leads.includes(n))
    expect(unplaced, 'a new note: add it to `notes` (it follows his words), or to `leads` here with why').toEqual([])
  })

  it('one test says whose words a send holds: the line, its rows\' order, the brake and a task\'s start read it', () => {
    const body = sendBody()
    // The send's composition and its stored sentBy come from the same rule (send-sent-by.ts).
    expect(body).toMatch(/const hisWords = sentByPerson\(opts\?\.source\);/)
    expect(body).toMatch(/sentBy: queueSentBy\(opts\?\.source\)/)
    expect(fs.readFileSync('src/core/sessions/send-sent-by.ts', 'utf8')).toMatch(/export function sentByPerson\(source: string \| undefined\): boolean \{\n  return queueSentBy\(source\) === 'person';/)
    // The line's rows, the notice's place and the brake read the row's sentBy, which that rule wrote.
    expect(QUEUE).toMatch(/const personLed = batch\[0\]!\.sentBy === 'person';/)
    expect(fs.readFileSync('src/core/sessions/person-words-first.ts', 'utf8')).toMatch(/sentBy === 'person'/)
    // A task's first message: the same rule plus a person's start sources.
    expect(fs.readFileSync('src/core/sessions/task-start.ts', 'utf8')).toMatch(/isPersonSource\(params\.source\);\n\s+firstMessage = person/)
    expect(fs.readFileSync('src/core/sessions/send-sent-by.ts', 'utf8')).toMatch(/return sentByPerson\(source\) \|\| \(PERSON_START_SOURCES/)
    // No other person test decides the order.
    expect(body.match(/personFirst: (\w+)/)?.[1]).toBe('hisWords')
  })

  it('the line is composed with his words first', () => {
    const body = sendBody()
    expect(body).toMatch(/composeLine\(\{ appState: leads\[0\], notes, switchContext: leads\[1\], body, personFirst: hisWords \}\)/)
    expect(body.match(/\$\{lead\}\\n\\n\$\{body\}/), 'no line is built with notes in front any more').toBeNull()
  })

  it('composeLine puts the notes after his words and keeps today\'s order for everyone else', () => {
    const parts = { appState: 'APP', notes: ['N1', 'N2'], switchContext: 'CTX', body: 'WORDS' }
    expect(composeLine({ ...parts, personFirst: true })).toBe('APP\n\nCTX\n\nWORDS\n\nN1\n\nN2')
    expect(composeLine({ ...parts, personFirst: false })).toBe('APP\n\nN1\n\nN2\n\nCTX\n\nWORDS')
    expect(composeLine({ notes: [], body: 'WORDS', personFirst: true })).toBe('WORDS')
  })

  it('rows of one line go his first', () => {
    expect(QUEUE).toMatch(/const batch = head\.lineUuid \? inLineOrder\(run\) : personRowsFirst\(splitBatchAtUuid\(run\)\)/)
    // A reordered line keeps its order on its rows, so a resend is byte for byte the same.
    // One in queue order keeps none, so a value from an earlier line never mis-sorts it.
    expect(QUEUE).toMatch(/batch\.forEach\(\(m, i\) => \{ if \(reordered\) m\.lineAt = i; else delete m\.lineAt; \}\)/)
    const rows = [{ id: 'n1' }, { id: 'p1', sentBy: 'person' }, { id: 'n2', sentBy: 'agent' }, { id: 'p2', sentBy: 'person' }]
    expect(personRowsFirst(rows).map((r) => r.id)).toEqual(['p1', 'p2', 'n1', 'n2'])
    expect(personRowsFirst(rows.slice(0, 1))).toEqual(rows.slice(0, 1))
  })

  it('every rider after his words folds off them on the chat', () => {
    for (const outcome of RIDER_NOTICE_OUTCOMES) {
      const note = `<walnut-message kind="notification" from="Walnut" outcome="${outcome}">\nA note.\n</walnut-message>`
      expect(splitRiders(`The words.\n\n${note}`)?.body, outcome).toBe('The words.')
    }
  })
})

describe('no turn that took his words ends on the agent-ack line alone', () => {
  it('the Stop hook runs the check and the server starts the turn-end watch', () => {
    const route = fs.readFileSync('src/web/routes/api-v1.ts', 'utf8')
    expect(route).toMatch(/ack: \(\) => ackOnPersonAtStop\(sid\)/)
    expect(route).toMatch(/const reason = \[[^\]]*ack\?\.reason/)
    expect(fs.readFileSync('src/web/server.ts', 'utf8')).toMatch(/startAckOnPersonWatch\(\)/)
    // A person's row is known to the brake the moment it is stored.
    expect(sendBody()).toMatch(/if \(msg\.sentBy === 'person'\) notePersonRow\(msg\.id, message\)/)
  })

  it('the note it sends back is small (it costs only a turn that broke the rule)', () => {
    expect(Buffer.byteLength(ACK_ON_PERSON_REASON)).toBeLessThan(400)
  })
})
