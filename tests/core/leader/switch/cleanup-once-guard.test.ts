/**
 * A cleanup hook of the leader switch tests removes its tree once, after what the test started has
 * ended, and never tries again on an error. A removal that meets ENOENT or ENOTEMPTY means something
 * the test stopped still wrote into the tree: a permit client's request still served by a witness
 * (the test awaits localWitnessesIdle, and tests/setup/witness-serves-end.ts fails any test whose
 * serves outlive its cleanup), or a watch's round (its stop() is awaited). A loop that removes again
 * until the tree is gone hides exactly that: 2026-12-12, one helper made every hook of this folder
 * retry, and was taken out the same day once the product's stop waited for its own reads and writes.
 * A hook here that catches one of the two codes, or loops, fails this test.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const DIR = path.dirname(new URL(import.meta.url).pathname)

/** The source of each afterEach / afterAll hook: from its opening line to the line that closes it. */
function cleanupHooks(src: string): string[] {
  const lines = src.split('\n')
  const hooks: string[] = []
  for (let i = 0; i < lines.length; i++) {
    const at = lines[i].search(/\bafter(Each|All)\(/)
    if (at === -1) continue
    const indent = lines[i].slice(0, at)
    let end = i
    // A hook on one line closes there; a longer one closes on the first `})` at its own indent.
    if (!/\}\)\s*$/.test(lines[i])) {
      while (end + 1 < lines.length && !lines[end].startsWith(`${indent}})`)) end++
    }
    hooks.push(lines.slice(i, end + 1).join('\n'))
  }
  return hooks
}

/** What a hook that tries a removal again looks like: one of the two codes, or a loop. Read in the hook's code, not its comments. */
const RETRIES = /ENOTEMPTY|ENOENT|\bfor \(;;\)|\bwhile \(/
const retries = (hook: string): boolean => RETRIES.test(hook.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n'))

describe('the leader switch tests remove their trees once', () => {
  it('finds a hook that retries, on one line or several', () => {
    const loop = "afterEach(async () => {\n  for (;;) {\n    try { await removeTree(root); break } catch (err) { if (err.code !== 'ENOTEMPTY') throw err }\n  }\n})"
    expect(cleanupHooks(`${loop}\nconst x = 1`).filter(retries)).toEqual([loop])
    expect(cleanupHooks('afterEach(async () => { await removeTree(root) })').filter(retries)).toEqual([])
  })

  it('no cleanup hook in this folder catches a failed removal or loops, and no shared helper retries one for them', () => {
    const retried: string[] = []
    let hooksSeen = 0
    const self = path.basename(new URL(import.meta.url).pathname)
    for (const name of fs.readdirSync(DIR).filter((n) => n.endsWith('.test.ts') && n !== self).sort()) {
      for (const hook of cleanupHooks(fs.readFileSync(path.join(DIR, name), 'utf8'))) {
        hooksSeen++
        if (retries(hook)) retried.push(`${name}: ${hook.split('\n')[0].trim()}`)
      }
    }
    expect(hooksSeen, 'the scan reads the hooks').toBeGreaterThan(8)
    expect(retried, 'stop what writes into the tree and await it, then remove the tree once').toEqual([])
    const helpers = path.join(DIR, '../../../helpers')
    const retryingHelpers = fs.readdirSync(helpers).filter((n) => /^remove-tree/.test(n))
    expect(retryingHelpers, 'a removal helper that retries hides a write that outlived its test').toEqual([])
  })
})
