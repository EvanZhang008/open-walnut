/**
 * Every reader that builds the phone's transcript from a session's stream file goes through the
 * growing tail read (src/core/sessions/transcript-tail-window.ts), never a fixed tail.
 *
 * 2026-12-11: the companion read a 355 MB session's file as one 512 KB tail, 12 rows that said
 * nothing older existed, and the phone could not scroll past them. Two more readers did the same
 * (a host replica answering alone, a host server's own page). A new reader that parses a fixed
 * tail with transcriptFromJsonl, which keeps the newest rows and says `truncated` only when it
 * dropped rows itself, would bring the bug back: this fails when one appears.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../../..')

function sources(dir: string): string[] {
  const out: string[] = []
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) out.push(...sources(p))
    else if (/\.(ts|tsx|mjs)$/.test(e.name)) out.push(p)
  }
  return out
}

describe('the phone\'s transcript from a stream file', () => {
  it('no reader parses a fixed tail into the phone\'s transcript: transcriptFromJsonl is called only where it is defined', () => {
    const callers = sources(path.join(ROOT, 'src'))
      .filter((f) => !f.endsWith(path.join('core', 'sessions', 'transcript-from-jsonl.ts')))
      .filter((f) => /\btranscriptFromJsonl\s*\(/.test(fs.readFileSync(f, 'utf8')))
      .map((f) => path.relative(ROOT, f))
    expect(callers, 'build the page with readTailWindowPage (core/sessions/transcript-tail-window.ts)').toEqual([])
  })

  it('the phone\'s "needs your Mac" prefix is the one every companion sentence of it starts with', () => {
    const swift = fs.readFileSync(path.join(ROOT, 'ios-native/Walnut/Stores/SessionConversationStore.swift'), 'utf8')
    const prefix = /static let pageNeedsMacPrefix = "([^"]+)"/.exec(swift)?.[1]
    expect(prefix).toBeTruthy()
    const route = fs.readFileSync(path.join(ROOT, 'src/web/routes/api-v1.ts'), 'utf8')
    const said = [...route.matchAll(/(['"`])(Older messages(?:\\.|(?!\1).)*)\1/g)].map((m) => m[2])
    expect(said.length).toBeGreaterThanOrEqual(3)
    for (const s of said) expect(s.startsWith(prefix!), s).toBe(true)
  })
})
