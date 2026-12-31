/**
 * Guard: whatever plans the filing of his words says what they ended. A line in a task's chat ends every question its report asks
 * (src/core/sessions/person-inputs.ts), and the session is told which only where the caller of prepareThreadCapture hands it the
 * questions that wait (`reportAsks`, src/core/sessions/report-asks-now.ts). A new caller either passes them or stands in FILES_ONLY
 * with why no session reads its note.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '../../..')
const code = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

/** Callers that file his words and tell no session anything of them. */
const FILES_ONLY: Record<string, string> = {
  'src/core/sessions/engine-switch-words.ts': 'files the words a new session got as its first message: its commit says told: false',
  'src/core/org/delivered-send-filing.ts': 'files a send a session got while the leader was away: nothing is sent',
}

/** The files under src that call `name`, but for the one that defines it. */
function callersOf(name: string): string[] {
  const out: string[] = []
  const walk = (dir: string): void => {
    for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
      const rel = `${dir}/${e.name}`
      if (e.isDirectory()) walk(rel)
      else if (/\.tsx?$/.test(e.name) && new RegExp(`(?<!function )\\b${name}\\(`).test(code(rel))) out.push(rel)
    }
  }
  walk('src')
  return out.sort()
}

describe('the questions of the report his words end are told wherever his words are', () => {
  it('each caller of prepareThreadCapture hands it the questions that wait, or only files', () => {
    const callers = callersOf('prepareThreadCapture')
    expect(callers).toContain('src/core/hints/hint-send.ts')
    expect(callers.filter((f) => !/\breportAsks\b/.test(code(f))), 'pass reportAsks, or add the file to FILES_ONLY with why no session is told').toEqual(Object.keys(FILES_ONLY).sort())
    for (const f of Object.keys(FILES_ONLY)) expect(code(f), f).not.toMatch(/told: true|threadHintText/)
  })

  it('a message no thread takes says it too, and one place reads which questions wait', () => {
    expect(code('src/core/hints/hint-send.ts')).toMatch(/withReportEnded\(/)
    expect(callersOf('reportAsksLineEnds')).toEqual(['src/core/hints/hint-send.ts'])
    expect(callersOf('reportAsksWaiting')).toEqual(['src/core/recent-answers.ts'])
    // Both read one list of the report's questions, judged by one rule; so is the one his words name, which a refused close keeps.
    expect(code('src/core/sessions/report-asks-now.ts').match(/\bwaitingOf\(/g)).toHaveLength(4)
  })

  it('each route that hears of a box in the chat (saidInHoldBox) says it to the note too, or the words would be told as ending another question', () => {
    const routes = callersOf('saidInHoldBox').filter((f) => !FILES_ONLY[f])
    expect(routes.length).toBeGreaterThanOrEqual(3)
    for (const f of routes) expect(/prepareHintedSend\(/.test(code(f)) && /\.\.\.\(holdBox \? \{ holdBox \} : \{\}\)/.test(code(f)), f).toBe(true)
  })
})
