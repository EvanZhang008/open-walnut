/**
 * A thread clicked anywhere opens where he clicked, not in the child task that owns it (experiment
 * threads_ref_cards; 2026-12-22). The one way that leaves for the owning task is useOpenThread (org/open-thread.ts), so every
 * file that calls it says here why: it opens in place first (openThreadHere), or it only ever names a
 * thread of the task he is in, or it is the global search, which has no place of its own to open in.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const SRC = path.resolve(__dirname, '../../web/src')
const HERE_FIRST = 'opens in place first'
const CALLERS: Record<string, string> = {
  'components/org/open-thread.ts': 'the opener itself',
  'components/org/MergedThreadRow.tsx': HERE_FIRST,
  'components/org/stay-label.tsx': HERE_FIRST,
  'components/org/useThreadsViewSearch.ts': HERE_FIRST,
  'components/sessions/reply-thread-line.tsx': 'the chat row opens it under the message first (ThreadInPlaceContext)',
  'components/org/ThreadLinkOpener.tsx': 'reached only when no window opener is set (utils/thread-link-open.ts asks openThreadHere first)',
  'components/org/TopThread.tsx': 'Show all, on a thread of the task it stands above',
  'components/actions/SessionActionStrip.tsx': 'the card of words he did not send, on a thread of the task it stands above; in a chat that shows its Threads, there',
  'components/org/ThreadAskCard.tsx': 'the list of the task whose ask it is',
  'components/org/ThreadIdMark.tsx': 'the id of a card, on the node whose list draws it; on a card read elsewhere it copies (SeenElsewhere)',
  'components/artifacts/ArtifactMade.tsx': HERE_FIRST,
  'components/artifacts/LinkAnswer.tsx': 'Home search: what it says of a link, above its rows',
  'components/tasks/ThreadSearchRows.tsx': 'Home search',
  'components/tasks/PhoneSearchLayer.tsx': 'Home search on a phone',
}
const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [path.join(dir, e.name)] : []))
const read = (rel: string) => fs.readFileSync(path.join(SRC, rel), 'utf8')

describe('a clicked thread opens in place', () => {
  it('every caller of the opener that leaves for the task is known', () => {
    const callers = files(SRC).filter((f) => /\buseOpenThread\(\)/.test(fs.readFileSync(f, 'utf8'))).map((f) => path.relative(SRC, f).split(path.sep).join('/')).sort()
    expect(callers, 'a new caller: ask openThreadHere (utils/thread-open-here.ts) first, then add it here').toEqual(Object.keys(CALLERS).sort())
  })

  it('those that say so ask the place first, and a link click does too', () => {
    for (const [f, why] of Object.entries(CALLERS)) if (why === HERE_FIRST) expect(read(f), f).toMatch(/openThreadHere\([^\n]*openThread\(/)
    expect(read('utils/thread-link-open.ts')).toMatch(/export function openThreadLink\([^\n]*\n[^\n]*\n\s*if \(openThreadHere\(/)
    expect(read('components/sessions/reply-thread-line.tsx')).toMatch(/if \(inPlace\) \{ inPlace\(t\.id\); return; \}\n\s*openThread\(/)
  })
})
