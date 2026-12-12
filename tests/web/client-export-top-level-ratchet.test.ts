/**
 * No module of the web app other than its entry (web/src/main.tsx) calls an export of
 * '@/api/client' at its top level. Such a call runs when any test imports that module, and every
 * test that mocks '@/api/client' with a factory lacking the export then fails on import
 * (2026-12-12: a top-level resendAfterResetWhen(...) in hooks/useExperimental.ts broke 17 files in
 * tests/web). Register such a hook in main.tsx, which no test imports.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = path.resolve(__dirname, '../../web/src')
const ENTRY = path.join(ROOT, 'main.tsx')
const CLIENT_IMPORT = /^import\s*\{([^}]*)\}\s*from\s*['"](?:@\/api\/client|(?:\.\.?\/)+api\/client)['"]/gm

function files(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) return files(p)
    return /\.(ts|tsx)$/.test(e.name) && !/\.d\.ts$/.test(e.name) ? [p] : []
  })
}

/** Lines at column 0 (outside any block) that call one of the names imported from the client. */
export function topLevelClientCalls(text: string): string[] {
  const names = [...text.matchAll(CLIENT_IMPORT)].flatMap((m) => m[1]!.split(','))
    .map((n) => n.trim().replace(/^type\s+/, '').split(/\s+as\s+/).pop()!.trim()).filter((n) => /^\w+$/.test(n))
  if (names.length === 0) return []
  const call = new RegExp(`^(?:void\\s+|await\\s+)?(?:${names.join('|')})\\s*\\(`)
  return text.split('\n').flatMap((line, i) => (call.test(line) ? [`${i + 1}: ${line.trim()}`] : []))
}

describe('no module but the entry calls an api/client export at its top level', () => {
  it('holds for every file under web/src', () => {
    const offenders = files(ROOT).filter((f) => f !== ENTRY)
      .flatMap((f) => topLevelClientCalls(fs.readFileSync(f, 'utf8')).map((l) => `${path.relative(ROOT, f)}:${l}`))
    expect(offenders).toEqual([])
  })

  it('catches the shape it was written for, and leaves calls inside functions alone', () => {
    const src = "import { resendAfterResetWhen, apiGet as get } from '@/api/client';\n"
      + "resendAfterResetWhen(() => true);\nvoid get('/x');\nfunction f() {\n  resendAfterResetWhen(() => false);\n}\n"
    expect(topLevelClientCalls(src)).toEqual(['2: resendAfterResetWhen(() => true);', "3: void get('/x');"])
  })
})
