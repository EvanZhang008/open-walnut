/**
 * Guard: no file of the org's threads asks a model to write or judge for the agent that keeps them
 * (since 2026-12-28: a small model answers quickly but wrongly, because it does not see the work). The reads that
 * placed, described, combined, closed and merged threads are gone; what they did, the agent does itself,
 * asked by the user's press (organize/ask.ts). Fails when a file under src/core/org/ calls the fast model
 * or reaches the model itself, unless it is listed here with why.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '../../..')
const ORG = path.join(ROOT, 'src/core/org')
/** Files that call a model on their own path, and why. */
const OWN_CALL: Record<string, string> = {
  'avatars/avatar-store.ts': 'an image model makes the avatar',
}

function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : e.name.endsWith('.ts') ? [path.join(dir, e.name)] : []))
}

describe('no model answers for the agent that keeps the threads', () => {
  it('no file under src/core/org reaches the model itself unless listed', () => {
    const direct = walk(ORG)
      .filter((f) => /model\/(?:model|micro-agent)\.js|\bfastModelFor\b|\bcallFastModel\(|\bsendMessage(?:Stream)?\(|\bcallModelDefault\b|micro-claude/.test(fs.readFileSync(f, 'utf8')))
      .map((f) => path.relative(ORG, f))
    expect(direct.filter((f) => !OWN_CALL[f]), 'ask the agent that keeps the threads (organize/ask.ts), or decide from the records alone').toEqual([])
  })
})
