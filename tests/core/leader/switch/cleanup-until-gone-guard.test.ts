/**
 * Every cleanup hook of the leader switch tests removes its tree with removeTreeUntilGone
 * (tests/helpers/remove-tree-until-gone.ts), never with a bare removeTree: a runtime or a watch
 * the test stopped may still write into the tree, and on a loaded machine a bare removal failed
 * the test that had passed (ENOTEMPTY, ENOENT). A new test file in this folder with a bare
 * removal in its afterEach or afterAll fails here.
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

describe('the leader switch tests remove their trees until they are gone', () => {
  it('finds a bare removal in a hook, on one line or several', () => {
    expect(cleanupHooks('afterEach(async () => { await removeTree(root) })\nconst x = 1')).toEqual(['afterEach(async () => { await removeTree(root) })'])
    const long = 'afterEach(async () => {\n  stop()\n  await removeTree(root)\n})'
    expect(cleanupHooks(`${long}\nawait removeTree(other)`)).toEqual([long])
  })

  it('no cleanup hook in this folder calls removeTree itself', () => {
    const bare: string[] = []
    let hooksSeen = 0
    // This file's own samples are not hooks.
    const self = path.basename(new URL(import.meta.url).pathname)
    for (const name of fs.readdirSync(DIR).filter((n) => n.endsWith('.test.ts') && n !== self).sort()) {
      for (const hook of cleanupHooks(fs.readFileSync(path.join(DIR, name), 'utf8'))) {
        hooksSeen++
        if (/\bremoveTree\(/.test(hook)) bare.push(`${name}: ${hook.split('\n')[0].trim()}`)
      }
    }
    expect(hooksSeen, 'the scan reads the hooks').toBeGreaterThan(8)
    expect(bare, 'use removeTreeUntilGone from tests/helpers/remove-tree-until-gone.ts').toEqual([])
  })
})
