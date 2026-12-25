/**
 * One decision, one card: a task's report and a card of its own threads never put the same decision before him twice with
 * nobody asked (src/core/org/own-card-asks.ts). Read from the source, so a NEW place that stores a report's question, opens
 * a card for one, or puts a card of a node before him fails here until it says how the agent is asked which of the two it is.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const SRC = path.resolve(import.meta.dirname, '../../../src')
const files = (fs.readdirSync(SRC, { recursive: true }) as string[]).map((f) => f.split(path.sep).join('/')).filter((f) => /\.tsx?$/.test(f))
const code = (f: string) => fs.readFileSync(path.join(SRC, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
const all = new Map(files.map((f) => [f, code(f)] as const))
const where = (re: RegExp) => [...all].filter(([, c]) => re.test(c)).map(([f]) => f).sort()

describe('no door puts one decision before him twice unasked', () => {
  it('each writer of a report\'s question asks, or stores one that was asked', () => {
    const DOORS: Record<string, { how: string; re: RegExp }> = {
      'core/sessions/report-set.ts': { how: 'refused before the write', re: /refuseBesideOwnCard\(task\.id, report,[\s\S]*?updateTaskRaw\(task\.id/ },
      'core/sessions/status-question.ts': { how: 'its question once more, before the answer is stored', re: /askAgainBesideOwnCard\(\{[\s\S]*?applyStatusAnswer\(taskId, sessionId, report/ },
      'core/org/thread-report-ask.ts': { how: 'takes a question off for its card, or puts back one that was asked', re: /takenAskedBack\(/ },
    }
    expect(where(/[{,]\s*status_report\s*:/), 'a new writer of a report').toEqual(Object.keys(DOORS).sort())
    for (const [f, d] of Object.entries(DOORS)) expect(all.get(f), `${f}: ${d.how}`).toMatch(d.re)
  })

  it('the turn\'s end stores no answer that did not pass the ask-back', () => {
    // The status question, and the turn's own summary for an engine that takes no such question.
    const enders = where(/\bapplyStatusAnswer\(/)
    expect(enders).toEqual(['core/session-hooks/builtins.ts', 'core/sessions/status-question.ts'])
    for (const f of enders) expect(all.get(f), f).toMatch(/askAgainBesideOwnCard\(\{[\s\S]*?await applyStatusAnswer\(/)
    expect(where(/\bsetTaskReport\(/)).toEqual(['core/org/ask-thread-open.ts', 'core/sessions/report-set.ts', 'web/routes/task-v1.ts'])
  })

  it('a card is opened for a report\'s question in one place, from a report that is stored', () => {
    expect(where(/\bopenAskThreadIn\(/)).toEqual(['core/org/threads-store.ts'])
    // ask-on-reply.ts only asks which card it would go on, and keeps nothing of that step.
    expect(where(/\baskThreadsPlaced\(/)).toEqual(['core/org/ask-on-reply.ts', 'core/org/thread-report-ask.ts', 'core/org/threads-store.ts', 'core/sessions/status-threads.ts'])
  })

  it('a node\'s card put before him is checked against the report\'s question, but for a card line, whose turn\'s end asks', () => {
    const store = all.get('core/org/threads-store.ts')!
    expect(store).toMatch(/async function refuseSameAskThread\([\s\S]*?made \? await [^\n]*refuseBesideOwnAsk\(taskId, made, input\)/)
    expect(store.match(/await refuseSameAskThread\(taskId, [^\n]*(?:opts|door)\.line \? null : dry\);/g)).toHaveLength(2)
    // Both ways a card is put before him: opened so, or moved there.
    expect(store.match(/await refuseSameAskThread\(taskId, /g)).toHaveLength(2)
    expect(where(/\bauthor: true, line: true\b/)).toEqual(['core/org/reply-card-decision.ts'])
  })
})
