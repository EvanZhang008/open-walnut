/**
 * Guard: every place that lists a node's thread cards goes through the one layers function
 * (experiment threads_layers, core/org/thread-layers-view.ts), so no list draws a branch without its
 * parent (rule 3) and the phone, the web and Threads only read one answer (rule 12).
 *
 * The class, read from the source:
 *  - web: every `<ul className="org-thread-list ...">` (the list a thread card is drawn in) is filled
 *    by `drawEntries(...)` (thread-layer-entries.tsx) or `layer.draw(...)` (useLayerLists.ts), or by
 *    `{items}` in a file whose items come from drawEntries; the few that draw one card or a copy are
 *    listed in EXEMPT with why;
 *  - server: every answer of a node's thread cards (a `markShared(` of the routes) carries the parent
 *    the layers read (`parent`, from layerParents), so the phone's list knows it too.
 * A new list fails with its file and line.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

/** Lists that never draw a node's list of cards, each with why it needs no parent card. */
const EXEMPT: Record<string, string> = {
  'web/src/components/org/OrgThreadsWatching.tsx': 'Watching draws copies of threads that are each drawn in their own group too, where their parent shows',
  'web/src/components/org/TopThread.tsx': 'the top of a chat draws one card at a time, stepping through them',
  'web/src/components/org/ThreadAskCard.tsx': 'a task\'s held ask drawn as its one card outside its Threads',
  'web/src/components/org/ThreadTriageGroup.tsx': 'Pending triage: messages not filed yet, so no thread there has a parent yet',
  'web/src/components/org/ThreadParentCard.tsx': 'one branch opened in place inside its own parent card',
}

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (/\.tsx?$/.test(e.name) && !/\.test\./.test(e.name)) out.push(p)
  }
  return out
}
const lineAt = (code: string, i: number) => code.slice(0, i).split('\n').length

/** The lists of one file that skip the layers. */
export function listsPastLayers(f: string, code: string): string[] {
  const bad: string[] = []
  for (const m of code.matchAll(/<ul\s+className="org-thread-list\b[^"]*"[^>]*>/g)) {
    const end = code.indexOf('</ul>', m.index!)
    const body = code.slice(m.index! + m[0].length, end < 0 ? undefined : end)
    const ok = /\bdrawEntries\(|\blayer\.draw\(/.test(body) || (/\{items\}/.test(body) && /\bitems\b[^\n]*=[^\n]*\bdrawEntries\(/.test(code))
    if (!ok) bad.push(`${f}:${lineAt(code, m.index!)}`)
  }
  return bad
}

describe('every list of thread cards draws through the layers', () => {
  const files = walk('web/src').map((f) => f.split(path.sep).join('/'))

  it('each web list of thread cards is filled by drawEntries or layer.draw', () => {
    const bad = files.filter((f) => !(f in EXEMPT)).flatMap((f) => listsPastLayers(f, fs.readFileSync(f, 'utf8')))
    expect(bad, 'draw the list with drawEntries (thread-layer-entries.tsx), or list it in EXEMPT with why').toEqual([])
  })

  it('the exempt files still exist and still hold a list', () => {
    for (const [f, why] of Object.entries(EXEMPT)) {
      expect(fs.existsSync(f), f).toBe(true)
      expect(fs.readFileSync(f, 'utf8'), f).toMatch(/className="org-thread-list\b/)
      expect(why.length).toBeGreaterThan(20)
    }
  })

  it('the check catches a list drawn with plain cards', () => {
    const ok = `<ul className="org-thread-list" data-show="open">{layer.draw('open')}</ul>`
    expect(listsPastLayers('x.tsx', ok)).toEqual([])
    expect(listsPastLayers('x.tsx', `const items = open ? drawEntries(e, card) : []\n<ul className="org-thread-list">{items}</ul>`)).toEqual([])
    expect(listsPastLayers('x.tsx', `<ul className="org-thread-list" data-show="open">{open.map((t) => card(t))}</ul>`)).toEqual(['x.tsx:1'])
    expect(listsPastLayers('x.tsx', `const items = list.map(card)\n<ul className="org-thread-list">{items}</ul>`)).toEqual(['x.tsx:2'])
  })

  it('every server answer of a node\'s thread cards carries the parent', () => {
    const bad: string[] = []
    for (const f of walk('src/web/routes').map((x) => x.split(path.sep).join('/'))) {
      const lines = fs.readFileSync(f, 'utf8').split('\n')
      lines.forEach((l, i) => {
        if (!/\bmarkShared\(/.test(l) || /function markShared/.test(l)) return
        if (!lines.slice(Math.max(0, i - 3), i + 1).some((x) => /\bparent\b/.test(x))) bad.push(`${f}:${i + 1}`)
      })
    }
    expect(bad, 'add `parent` from layerParents (org-threads-v1.ts) to the answer').toEqual([])
    // Over all of the node's own threads, Walnut's placements left out while its switch is off (branchesDrawn).
    expect(fs.readFileSync('src/web/routes/org-threads-v1.ts', 'utf8')).toMatch(/threadParents\((?:branchesDrawn\()?mine\b/)
  })
})
