/**
 * The words of a status live in one table (src/core/org/status-words.ts STATUS5_WORDS), read by the page, the
 * chat's cards, the search and what an agent is told. The words are Needs you, WIP, Snoozed, Done, and
 * Acknowledged on a message the user handled. A file that spells one of them itself drifts at the next change of a
 * word, for example "Need you to read" beside "Needs you", or "Wait, snoozed until" beside "Snoozed".
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { STATUS5_WORDS } from '../../../src/core/org/status-words.js'

const ROOT = join(__dirname, '..', '..', '..')
const filesOf = (dir: string, name = /\.tsx?$/): string[] => readdirSync(join(ROOT, dir), { withFileTypes: true, recursive: true })
  .filter((e) => e.isFile() && name.test(e.name)).map((e) => join(e.parentPath, e.name).slice(ROOT.length + 1))
/** The code without its comments: a comment may tell what a word was. */
const codeOf = (file: string): string => readFileSync(join(ROOT, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1')

const TABLE = 'src/core/org/status-words.ts'
/** Where a thread's or a message's status is worded: the threads code, the chat's thread cards, the search, the threads' ops and routes. */
const THREAD_FILES = [
  ...filesOf('src/core/org'), ...filesOf('web/src/components/org'), ...filesOf('web/src/components/sessions', /^chat-thread.*\.tsx?$/),
  ...filesOf('src/ops', /^org-.*\.ts$/), ...filesOf('src/web/routes', /^(org|thread)-.*\.ts$/), 'src/core/search/thread-docs.ts',
]
/** A file that spells a word for something else, and what. */
const OTHERS: Record<string, string> = {
  'web/src/components/org/OrgListRow.tsx': 'a task that asks, not a thread',
  'web/src/components/org/OrgTaskRail.tsx': 'the name of the region of tasks that ask',
  'web/src/components/org/org-ask-form.ts': 'a task\'s ask with no words of its own',
  'web/src/components/org/org-channels-model.ts': 'a task\'s ask in a channel\'s line',
  'web/src/components/org/ThreadPlaces.tsx': 'the key that ends the ticking of the places to hide',
  'web/src/components/org/OrgThreadSnooze.tsx': 'the Snooze key\'s own name while it is on',
}
const OLD = /[Nn]eed you to (read|decide)|Followed up|snoozed until \$\{pointInTime|(['"`>])Wait\2/

describe('one table of status words', () => {
  it('has the five status words, with decide and read worded the same', () => {
    expect(STATUS5_WORDS).toEqual({ decide: 'Needs you', read: 'Needs you', wip: 'WIP', wait: 'Snoozed', done: 'Done', acknowledged: 'Acknowledged' })
  })

  it('no file of the threads spells one of its words', () => {
    const words = [...new Set(Object.values(STATUS5_WORDS))].map((w) => new RegExp(`(['"\`>])\\s*${w}\\s*(\\1|<)`))
    const spelled = THREAD_FILES.filter((f) => f !== TABLE && words.some((w) => w.test(codeOf(f))))
    expect(spelled.filter((f) => !(f in OTHERS))).toEqual([])
    expect(Object.keys(OTHERS).filter((f) => !spelled.includes(f)), 'no longer spells one: take it off the list').toEqual([])
  })

  it('no text of Walnut says an old word', () => {
    expect([...THREAD_FILES, 'src/core/experimental.ts'].filter((f) => OLD.test(codeOf(f)))).toEqual([])
  })
})
