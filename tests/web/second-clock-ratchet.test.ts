/**
 * No component keeps its own one-second timer: a label that moves each second reads the page's
 * one second clock (web/src/utils/working-clock.ts: useSecondNow, subscribeWorkingSecond).
 *
 * 2026-12-11 (task 9bceb9f2): each working line, each session column's background-tasks panel,
 * the approval countdowns and a dozen host and settings rows kept a setInterval of 1000 ms from
 * when they mounted. Those that mount together tick in the same frame, and in WebKit, the Mac app's
 * engine, changes in several layout roots in one frame lay out the whole page (styles/layout-roots
 * .css; four working lines in one frame cost about 30 ms, one alone 3 ms). The shared clock tells
 * each label in a frame of its own, sleeps while the tab is hidden and runs only while something
 * subscribes.
 *
 * The class: a repeating timer (setInterval, visibleInterval, a setTimeout that arms its own function
 * again, a useInterval hook) with a one-second period (1000, or a name the file gives it), found
 * from the source of web/src. Each one left is pinned below with why it is not a label's clock; a
 * new one fails: use useSecondNow instead.
 * The browser guard is tests/e2e/browser/at-rest-main-thread.spec.ts (no frame changes two columns' clocks).
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = path.resolve(import.meta.dirname, '../..')
const WEB = path.join(ROOT, 'web/src')

/** The one-second timers left, each with why it may stay. */
const PINNED: Record<string, string> = {
  // The voice recorder's running length, only while it records, alone on the page then (no column
  // ticks beside it); its browser specs need MediaRecorder, which runs only in the Mac's queue.
  'web/src/hooks/useAudioCapture.ts': 'the recorder length while recording, alone on the page',
  // A poll of the page's stream cache for a card whose stream was seeded from the server's snapshot:
  // no label of its own, and it puts cards only when the reply has some. On the clock it would wait
  // in the labels' one-a-frame line with every card on the page, and hold them back.
  'web/src/components/org/card-stream.ts': 'a poll of the stream cache, not a label',
  // The typing check's settle beat (SETTLE_MS): it compares what was typed with what the box holds
  // and logs a loss; it draws nothing.
  'web/src/utils/typing-integrity.ts': 'a check of typed text that draws nothing',
}

const ONE = '(?:1000|1_000|1e3|1000\\s*\\*\\s*1|ONE_SECOND(?:_MS)?|SECOND_MS)'
/** A file's own names for a second (`const TICK_MS = 1000`), counted as one too. */
const secondNames = (src: string) => [...src.matchAll(new RegExp(`\\b(?:const|let)\\s+([A-Za-z_$][\\w$]*)\\s*(?::\\s*number\\s*)?=\\s*${ONE}\\s*[;\\n]`, 'g'))].map((m) => m[1]!)
// useServerTick and ApprovalPrompts' useNow read the shared clock themselves (no timer of their own).
const TIMER = /\b(setInterval|visibleInterval|setTimeout|useInterval)\s*\(/g

/** The source without comments, its lines kept (the hits name a line). */
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' ')).replace(/(^|[^:'"`])\/\/.*$/gm, '$1')

/** The call's argument text, from its open parenthesis to the matching close. */
function argsAt(src: string, open: number): string {
  let depth = 0
  for (let i = open; i < src.length; i++) {
    const c = src[i]!
    if (c === '(' || c === '[' || c === '{') depth++
    else if (c === ')' || c === ']' || c === '}') { depth--; if (depth === 0) return src.slice(open, i + 1) }
  }
  return src.slice(open)
}

function secondTimers(root = WEB): string[] {
  const out: string[] = []
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) { walk(p); continue }
      if (!/\.(ts|tsx)$/.test(e.name) || /\.test\./.test(e.name)) continue
      const src = code(fs.readFileSync(p, 'utf8'))
      const one = `(?:${ONE}${secondNames(src).map((n) => `|${n}`).join('')})`
      const period = new RegExp(`,\\s*${one}\\s*(?:,[^)]*)?\\)\\s*$`)
      const only = new RegExp(`^\\(\\s*${one}\\s*\\)$`)
      for (const m of src.matchAll(TIMER)) {
        const args = argsAt(src, m.index! + m[0].length - 1)
        const kind = m[1]!
        if (kind === 'useInterval' ? !(period.test(args) || only.test(args)) : !period.test(args)) continue
        // A setTimeout counts only when it arms its own function again (a loop): `setTimeout(tick, 1000)` inside tick.
        if (kind === 'setTimeout') {
          const named = /^\(\s*([A-Za-z_$][\w$]*)\s*,/.exec(args)?.[1]
          const def = named ? new RegExp(`(?:function\\s+${named}\\b|(?:const|let)\\s+${named}\\s*=)`).exec(src) : null
          const open = def ? src.indexOf('{', def.index) : -1
          // Inside that function's own body: the loop re-arms itself.
          if (open === -1 || m.index! < open || m.index! > open + argsAt(src, open).length) continue
        }
        out.push(`${path.relative(ROOT, p).split(path.sep).join('/')}:${src.slice(0, m.index).split('\n').length}`)
      }
    }
  }
  walk(root)
  return out.sort()
}

describe('one-second timers outside the shared second clock (web/src)', () => {
  const found = secondTimers()

  it('none but the pinned ones', () => {
    const fresh = found.filter((hit) => !(hit.replace(/:\d+$/, '') in PINNED))
    expect(fresh, 'a one-second timer of its own: read useSecondNow (web/src/utils/working-clock.ts) instead').toEqual([])
  })

  it('every pinned file still has one (an entry gone stale is removed)', () => {
    for (const file of Object.keys(PINNED)) expect(found.some((hit) => hit.startsWith(`${file}:`)), file).toBe(true)
  })

  it('finds the members it is written for', () => {
    const dir = fs.mkdtempSync(path.join(fs.mkdtempSync(path.join(ROOT, 'node_modules/.cache-')), 'src-'))
    try {
      fs.writeFileSync(path.join(dir, 'a.tsx'), 'useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t) }, [])\n')
      fs.writeFileSync(path.join(dir, 'b.tsx'), 'const t = setInterval(tick, 1e3)\nconst m = setInterval(tick, 60_000)\n')
      fs.writeFileSync(path.join(dir, 'c.ts'), 'const stop = visibleInterval(() => {\n  read()\n}, 1_000, { catchUp: false })\n')
      fs.writeFileSync(path.join(dir, 'd.tsx'), 'const TICK_MS = 1000\nconst slow = setInterval(poll, 5000)\nconst t = setInterval(poll, TICK_MS)\n')
      fs.writeFileSync(path.join(dir, 'e.ts'), 'function tick() {\n  draw()\n  setTimeout(tick, 1000)\n}\nsetTimeout(() => once(), 1000)\n')
      const hits = secondTimers(dir).map((h) => h.split('/').pop())
      expect(hits).toEqual(['a.tsx:1', 'b.tsx:1', 'c.ts:1', 'd.tsx:3', 'e.ts:3'])
    } finally {
      fs.rmSync(path.dirname(dir), { recursive: true, force: true })
    }
  })
})
