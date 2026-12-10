/**
 * The card's entries after the proof on real data (threads_reply_is_card, UI fixes U2 and U4;
 * web/src/components/org/thread-reply-entries.tsx). U2: drawn compact (the card above a chat) the
 * entries show the newest one alone, under one quiet line for the others that opens the card whole;
 * the list card keeps asking order. U4: the answering node is named once, by the card: an entry's
 * footer holds its time (and "working on it" for holding words), never the node's name, and its
 * Acknowledge sits at the line's end so every entry's lines up on one edge.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../..')
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
const ENTRIES = 'web/src/components/org/thread-reply-entries.tsx'

describe('U2: compact, the newest entry first', () => {
  it('the compact draw takes the newest entry alone and a line for the others; the list keeps them all, oldest first', () => {
    const src = read(ENTRIES)
    // The live words count as the newest entry they become (threads_card_stream): compact, they are drawn alone.
    expect(src).toMatch(/const count = entries\.length \+ \(live \? 1 : 0\);/)
    expect(src).toMatch(/const newestOnly = !!compact && count > 1;/)
    expect(src).toMatch(/newestOnly \? \(live \? \[\] : rowsOf\(entries\.slice\(-1\), \[\]\)\) : rowsOf\(entries, holding\)/)
    expect(src).toMatch(/data-testid="org-thread-earlier-answers"[^>]*onClick=\{compact!\.onShowAll\}/)
  })

  it('only the card above a chat draws compact, and its line opens the card whole', () => {
    const top = read('web/src/components/org/TopThread.tsx')
    expect(top).toMatch(/compact=\{\{ onShowAll: readWhole \?\? \(\(\) => openThread\(task\.id, t\.id\)\) \}\}/)
    for (const f of ['web/src/components/org/OrgThreads.tsx', 'web/src/components/org/PoppedThreadCard.tsx']) {
      expect(read(f), f).not.toMatch(/compact=\{\{/)
    }
  })
})

describe('U4: the node is named once', () => {
  it('no entry footer names the node; holding words say working on it', () => {
    const src = read(ENTRIES)
    const footers = [...src.matchAll(/className="org-thread-entry-by"[^>]*>([^\n]*)<\/span>/g)].map((m) => m[1]!)
    // An entry's, a holding row's, and the live row's (its "Writing" mark).
    expect(footers.length).toBe(3)
    for (const f of footers) expect(f).not.toMatch(/\{name\}/)
    expect(footers.some((f) => /working on it/.test(f))).toBe(true)
  })

  it('every entry\'s Acknowledge sits at the end of its line', () => {
    const css = read('web/src/styles/thread-reply-entries.css')
    expect(css).toMatch(/\.org-thread-entry-ack \{ margin-left: auto;/)
  })
})

describe('U6: the Earlier line says it holds acknowledged answers', () => {
  it('only with entries drawn, counting the exchanges he read one by one', () => {
    const src = read('web/src/components/org/OrgThreads.tsx')
    expect(src).toMatch(/const acked = drawn \? exchanges\.filter\(\(x\) => !x\.opener && x\.messages\.some\(\(m\) => m\.readAt\)\)\.length : 0;/)
    expect(src).toMatch(/acked > 0 && <span data-testid="org-thread-count-acked">\{`, \$\{acked\} acknowledged`\}<\/span>/)
  })
})
