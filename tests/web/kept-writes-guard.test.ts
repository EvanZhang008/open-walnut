/**
 * The class (2026-12-28): a press or words of his on a thread card, sent once, are lost when Walnut is
 * down that minute. So every write of the thread API, of the files that draw a thread's card, of a
 * letter's answer, of the chat's thread cards and of a Board's own choices goes through keepWrite (web/src/api/kept-writes.ts).
 * A bare apiPost, apiPatch, apiPut or apiDelete in those files fails here until it is kept, or
 * listed with why it needs no keeping.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { blankComments } from '../helpers/source-literals'

const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const p = path.join(dir, e.name).split(path.sep).join('/')
  return e.isDirectory() ? files(p) : /\.tsx?$/.test(e.name) && !/\.test\./.test(e.name) ? [p] : []
})
const code = (f: string) => blankComments(fs.readFileSync(f, 'utf8'))
/** Where the writes of a thread's card are made. */
const PLACES = [
  ...files('web/src/api').filter((f) => /\/(org-[\w-]+|human-inbox|session-send|approvals)\.ts$/.test(f)),
  ...files('web/src/components/org'),
  'web/src/components/board/useBoardItemSaves.ts',
  'web/src/components/board/TaskBoardPane.tsx',
  ...files('web/src/components/sessions').filter((f) => /\/(chat-|reply-thread|thread-)[\w-]+\.tsx?$/.test(f)),
]
/** The bare writes that stay, how many a file has, and why. */
const BARE: Record<string, [number, string]> = {
  'web/src/api/org-threads-sweep.ts': [2, 'reads: when his sweep began, and what an older sweep would hold'],
  'web/src/api/org-organize.ts': [3, 'Organize: a run he watches in its panel (minutes long, its failure said there with Retry), and a prompt saved in its open editor'],
  'web/src/api/org-rules.ts': [3, 'the rules of a node, edited in their own form'],
  'web/src/api/human-inbox.ts': [3, 'a letter marked read, pinned or put away: a row of the Inbox, no answer and no words'],
  'web/src/api/approvals.ts': [2, 'an approval is never given late by itself: it is pressed while the server that waits on it is there; and the switch of what is asked'],
  'web/src/components/org/OrgRouterSetup.tsx': [1, 'a setup form'],
  'web/src/components/org/RouterSettingsDialog.tsx': [1, 'a settings form, its values kept in it'],
  'web/src/components/board/TaskBoardPane.tsx': [2, 'a section he has seen, and a message of his deleted: said where he pressed, with nothing of his to lose'],
  'web/src/components/board/useBoardItemSaves.ts': [5, 'a note (kept as its draft), and a point read, a project moved or a reminder set: his own marks on the page, no answer the leader waits for'],
  'web/src/components/org/useBriefRefresh.ts': [1, 'the page asks for a newer Brief by itself: no press of his'],
}

describe('what he does on a thread card outlives a server that is away', () => {
  it('no bare write in the files that send it, but those listed', () => {
    const found = Object.fromEntries(PLACES.flatMap((f) => { const n = [...code(f).matchAll(/\bapi(?:Post|Patch|Put|Delete)\s*(?:<[^()]*>)?\(/g)].length; return n ? [[f, n]] : [] }))
    expect(found, 'send it through keepWrite (web/src/api/kept-writes.ts), or say here why it needs no keeping').toEqual(Object.fromEntries(Object.entries(BARE).map(([f, [n]]) => [f, n])))
  })

  it('words and choices on a thread go as the session\'s message through it too', () => {
    const src = code('web/src/api/session-send.ts')
    expect(src).toMatch(/typeof payload\.threadId === 'string'[^{]*\{\s*return keepWrite/)
    const callers = files('web/src').filter((f) => /sendRpc(?:<[^()]*>)?\(\s*'session:send'/.test(code(f)))
    expect(callers).toEqual(['web/src/api/session-send.ts'])
  })

  it('a page that starts takes over what an ended one left, before a card draws its box', () => {
    expect(code('web/src/App.tsx')).toMatch(/export function App\(\) \{\s*useState\(startKeptPresses\)/)
  })
})
