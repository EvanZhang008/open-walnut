/**
 * Guard: every place that opens a thread's conversation opens it at its newest message, through
 * the one helper (web/src/utils/open-at-newest.ts; 2026-12-01: a conversation opened at its first
 * message and the newest was below the fold).
 *
 * The class, read from the source of the web: a component that lists a thread's messages (the
 * conversation of a thread card, `exchangesOf(`, its `org-thread-messages` list; a letter's thread
 * in the reader, its `hib-turn` rows). Each one, or the scroll hook it names below, calls the
 * helper (useOpenAtNewest, openAtNewest, scrollToEnd). A new list of a thread's messages that does
 * not fails with its file.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

/** A list of a thread's messages, by what it renders. */
const LISTS = /\bexchangesOf\(|data-testid="org-thread-messages"|className="hib-turn\b|className=\{`hib-turn\b/
/** The helper, wherever it is called. */
const HELPER = /\b(useOpenAtNewest|openAtNewest|scrollToEnd)\(/
/** A list whose scrolling lives in its own hook: the hook calls the helper. */
const SCROLLED_BY: Record<string, string> = {
  'web/src/components/inbox/LetterThread.tsx': 'web/src/components/inbox/useThreadPane.ts',
}

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (/\.tsx$/.test(e.name) && !/\.test\./.test(e.name)) out.push(p)
  }
  return out
}

describe('a thread\'s conversation opens at its newest message, through one helper', () => {
  const openers = walk('web/src').map((f) => f.split(path.sep).join('/')).filter((f) => LISTS.test(fs.readFileSync(f, 'utf8')))

  it('found the conversation lists (a thread card, a letter\'s thread)', () => {
    expect(openers).toEqual(expect.arrayContaining(['web/src/components/org/OrgThreads.tsx', 'web/src/components/inbox/LetterThread.tsx']))
  })

  it('each opens at its newest through the helper', () => {
    const bad = openers.filter((f) => !HELPER.test(fs.readFileSync(SCROLLED_BY[f] ?? f, 'utf8')))
    expect(bad, 'call useOpenAtNewest (web/src/utils/open-at-newest.ts) where the list opens').toEqual([])
  })

  it('the helper is the only place that puts a conversation at its end', () => {
    const helper = fs.readFileSync('web/src/utils/open-at-newest.ts', 'utf8')
    expect(helper).toMatch(/export function useOpenAtNewest\(/)
    expect(helper).toMatch(/export function scrollToEnd\(/)
    for (const f of [...openers, ...Object.values(SCROLLED_BY)]) {
      expect(fs.readFileSync(f, 'utf8'), `${f}: put a list at its end with scrollToEnd`).not.toMatch(/scrollTop\s*=\s*\w+\.scrollHeight/)
    }
  })
})
