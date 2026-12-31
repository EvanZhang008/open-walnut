/**
 * A write to the server waits for a drawn frame in one place only, web/src/utils/write-after-paint.ts: it
 * sends what waits when the page goes or is hidden, where a wait of a module's own loses his press
 * (2026-12-25 review: 0 of 4 kept). Two checks: no callback of a frame writes (tests/helpers/frame-write-scan.ts),
 * and every file that uses after-paint.ts itself is listed here with what it draws, since a callback that
 * runs what it was handed does not say what that is.
 */
import path from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { loadSources, type SourceSet } from '../helpers/source-files'
import { frameWrites, writesOf } from '../helpers/frame-write-scan'

const DOOR = 'web/src/utils/write-after-paint.ts'
/** The files that use after-paint.ts themselves: each waits only to draw, or to read what was drawn. */
const DRAWS_ONLY: Record<string, string> = {
  'web/src/components/notes/NotesTreePanel.tsx': 'the picked row of the notes list, a frame after the press that picked it',
  'web/src/components/org/useOrgThreads.ts': 'the node\'s lists drawn a frame after his words took a card (leave)',
  'web/src/components/sessions/written-replies.tsx': 'a chat\'s replies as written, the rows above the window drawn after those in it, then a read of what is left',
  'web/src/components/tasks/FirstListAfterPaint.tsx': 'the rest of the first list',
  'web/src/contexts/TasksContext.tsx': 'the away tasks drawn again',
  'web/src/hooks/useModalOverlay.ts': 'which panel a dialog opened, read once it is on screen, and where the keyboard goes back to',
  'web/src/utils/press-served.ts': 'the end of the hold a press puts on background work',
  'web/src/utils/typing-now.ts': 'whether he still types',
}
/** Not a write of a press that waits: why, by file and what the scan reads there. */
const NOT_A_WAITING_PRESS: Record<string, string> = {
  'web/src/components/quickbar/useQuickTake.ts: tookWords > send': 'a dictation\'s last words, read from the box once React drew them there: before that frame there is nothing to send',
  'web/src/popout/PopoutExtTasks.tsx: send > buildImageRefsPayload': 'a function of the same name in the file; this one posts "shown" to the parent page',
}

let web: SourceSet
let writes: Set<string>
beforeAll(async () => {
  web = await loadSources(path.resolve(__dirname, '../..'), ['web/src'])
  writes = new Set(web.files.filter((f) => f.startsWith('web/src/api/')).flatMap((f) => [...writesOf(web.text(f), f)]))
})

describe('a write waits for a frame in one place', () => {
  it('no callback of a frame writes', () => {
    const found = web.files.filter((f) => f !== DOOR).flatMap((f) => frameWrites(web.text(f), writes, f).map((h) => `${f}: ${h.write}`))
    expect([...new Set(found)].sort(), `send it with writeAfterPaint or paintedBeforeWrite (${DOOR})`).toEqual(Object.keys(NOT_A_WAITING_PRESS).sort())
  })

  it('after-paint.ts is used by that place, and by the files that only draw', () => {
    const used = web.filesWith(/from ['"][^'"]*\/after-paint['"]/).filter((f) => f !== DOOR)
    expect(used, `a write goes through ${DOOR}; a file that only draws is added here with what it draws`).toEqual(Object.keys(DRAWS_ONLY).sort())
  })

  it('that place sends what waits when the page goes and when it is hidden', () => {
    const src = web.code(DOOR)
    expect(src).toContain("window.addEventListener('pagehide', sendWaiting)")
    expect(src).toMatch(/addEventListener\('visibilitychange', [^\n]*'hidden'\) sendWaiting\(\)/)
  })
})

describe('the scan finds each shape a write waited in', () => {
  const api = "import { patchOrgThread } from '@/api/org-threads'\n"
  it.each([
    ['after an await', `${api}async function f() { await afterPaint(); await patchOrgThread('a', 'b', {}) }`],
    ['after an await in an if', `${api}async function f(m) { if (m) await afterPaint(); const r = await patchOrgThread('a', 'b', {}) }`],
    ['in the frame itself', `${api}const f = () => requestAnimationFrame(() => { void patchOrgThread('a', 'b', {}) })`],
    ['in a then', `${api}const f = () => { void afterPaint().then(() => { void patchOrgThread('a', 'b', {}) }) }`],
    ['through the file\'s own function', `${api}const mark = () => { void patchOrgThread('a', 'b', {}) }\nconst f = () => afterPaintOrSoon(() => mark())`],
    ['a function handed over by name', `${api}function mark() { void patchOrgThread('a', 'b', {}) }\nconst f = () => afterPaintOrSoon(mark)`],
    ['a promise made around the frame', `${api}async function f() { await new Promise((r) => requestAnimationFrame(r)); await patchOrgThread('a', 'b', {}) }`],
    ['a list\'s own update', 'const f = (given) => afterPaintOrSoon(() => given.update("a", {}))'],
    ['a send handed in', 'async function f(send) { await afterPaint(); return send() }'],
  ])('%s', (_name, src) => { expect(frameWrites(src, new Set(['patchOrgThread']))).toHaveLength(1) })

  it.each([
    ['a draw', `${api}const f = (draw) => afterPaintOrSoon(() => draw())`],
    ['a write before the frame', `${api}async function f(draw) { await patchOrgThread('a', 'b', {}); await afterPaint(); draw() }`],
    ['the one place', `${api}import { writeAfterPaint } from '@/utils/write-after-paint'\nconst f = () => writeAfterPaint(() => { void patchOrgThread('a', 'b', {}) })`],
  ])('leaves %s alone', (_name, src) => { expect(frameWrites(src, new Set(['patchOrgThread']))).toEqual([]) })

  it('reads the api\'s own writes, and what calls one', () => {
    const src = "export function patchIt() { return apiPatch('/x', {}) }\nexport const both = async () => { await patchIt() }\nexport const read = () => apiGet('/x')"
    expect([...writesOf(src)].sort()).toEqual(['both', 'patchIt'])
  })
})
