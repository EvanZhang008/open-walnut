/**
 * A test on the reply-card flow (tests/helpers/reply-card-flow.ts) takes the id of the thread his message
 * is on from `cardOf`, which opens his held chat as a session does. `filedUnder` reads the hint alone,
 * and his chat's hint names no thread (only the agent files his messages): a test that takes an id from it
 * throws once his message names no thread. It may only check that a follow-up's hint names its thread
 * (2026-12-22: eight files outside the land's set took their id so and main CI went red).
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const DIR = path.resolve(__dirname, '../../e2e')
const IMPORTS = /import \{[^}]*\bfiledUnder\b[^}]*\} from '[^']*helpers\/reply-card-flow/
/** A file that imports `filedUnder` and uses it for more than checking the thread a hint names. */
const takesAnId = (text: string): boolean => IMPORTS.test(text) && /\bfiledUnder\b/.test(text.replace(IMPORTS, '').replace(/expect\(filedUnder\(/g, ''))

describe('a test of the flow opens his chat before it uses its thread', () => {
  it('no test file takes a thread id from filedUnder: use cardOf', () => {
    const files = fs.readdirSync(DIR).filter((f) => f.endsWith('.ts'))
    expect(files.filter((f) => takesAnId(fs.readFileSync(path.join(DIR, f), 'utf8')))).toEqual([])
  })

  it('catches the shape it was written for', () => {
    const head = "import { cliTakes, filedUnder } from '../helpers/reply-card-flow.js'\n"
    expect(takesAnId(`${head}const id = filedUnder(rows[0])\n`)).toBe(true)
    expect(takesAnId(`${head}const ids = rows.map(filedUnder)\n`)).toBe(true)
    expect(takesAnId(`${head}expect(filedUnder(rows[0])).toBe(id)\n`)).toBe(false)
  })
})
