/**
 * The longest script of a slow frame (web/src/utils/frame-timing.ts, `loafs[].topScript`) never
 * carries data: an element id or src attribute in an event listener's invoker, the page's own URL or
 * another origin's file as a script's file, a function name from a file that is not the app's own.
 *
 * Review r1 of d2e2b1d4c1 (2026-12-22) found each input below reaching the line: the id was cut at
 * its first dot or colon and the rest kept, a src was cut at its first `]`, and any URL's last
 * segment passed as a file name. Each secret here is a bare word in one shape: after a dot, after a
 * colon, between `]` and `[`, a URL's last segment with and without an extension, a function name.
 * Only the functions that file had then are used, so this file runs against that commit too.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { describeScript, loafRec, readFrameTiming, setFrameTimingForTests } from '../../web/src/utils/frame-timing'

const PAGE = { origin: 'https://app.test', href: 'https://app.test/tasks/Zebra?q=Zebra' }
const OWN = 'https://app.test/assets/index-a1b2c3.js'

afterEach(() => { vi.unstubAllGlobals(); setFrameTimingForTests({ event: false, loaf: false }) })

/** An event listener's invokers as Chromium writes them: node name, then `#` and the raw id or `[src="..."]`, then the event. */
const INVOKERS = [
  'DIV#note.Zebra.onclick',
  'DIV#task:Zebra.onclick',
  'DIV#file-viewer:Zebra_plan.md.onclick',
  'INPUT#host-note-dev.Zebra.internal.oninput',
  'INPUT#plugin-toggle-com.Zebra.payroll.onchange',
  'A#wnm-acme.Zebra.onclick',
  'IMG[src="/f/a]Zebra[b.png"].onload',
  'DIV#Zebra.onclick',
]
/** Script URLs that are not one of the app's bundle files: the page itself, a note's path, another origin, a raw file. */
const URLS = [
  'https://app.test/tasks/Zebra',
  'https://app.test/tasks/Zebra?q=Zebra',
  'https://app.test/notes/Journal/Zebra.md',
  '/api/files/raw/home/alice/Zebra.js',
  'https://cdn.other.example/x/Zebra',
  'https://cdn.other.example/assets/Zebra.js',
]

describe('a slow frame\'s longest script names code only', () => {
  it('an event listener\'s invoker keeps its target\'s name and its event, never its id or src', () => {
    vi.stubGlobal('location', PAGE)
    const leaks = INVOKERS
      .map((invoker) => [invoker, describeScript({ invokerType: 'event-listener', invoker, sourceURL: OWN, sourceFunctionName: 'onClick', sourceCharPosition: 12 })])
      .filter(([, out]) => out!.includes('Zebra'))
    expect(leaks).toEqual([])
  })

  it('a script\'s file is one of the app\'s own bundle files or nothing, and its function name only from one', () => {
    vi.stubGlobal('location', PAGE)
    const leaks: string[][] = []
    for (const url of URLS) {
      for (const invokerType of ['classic-script', 'module-script', 'user-callback', 'event-listener']) {
        const out = describeScript({ invokerType, invoker: 'TimerHandler:setTimeout', sourceURL: url, sourceFunctionName: 'Zebra', sourceCharPosition: 3 })
        if (out.includes('Zebra')) leaks.push([invokerType, url, out])
      }
    }
    expect(leaks).toEqual([])
  })

  it('a long frame entry seeded with them in every script keeps none, whichever script is the longest', () => {
    vi.stubGlobal('location', PAGE)
    const scripts = [...INVOKERS.map((invoker) => ({ invokerType: 'event-listener', invoker })), ...URLS.map((sourceURL) => ({ invokerType: 'classic-script', invoker: sourceURL, sourceURL, sourceFunctionName: 'Zebra' }))]
    const leaks: string[] = []
    for (let longest = 0; longest < scripts.length; longest++) {
      const entry = {
        name: 'long-animation-frame', entryType: 'long-animation-frame', startTime: 100, duration: 90, renderStart: 150, styleAndLayoutStart: 160,
        scripts: scripts.map((s, i) => ({ ...s, duration: i === longest ? 60 : 5 })),
      } as unknown as PerformanceEntry
      setFrameTimingForTests({ event: false, loaf: true }, [], [loafRec(entry)])
      const out = JSON.stringify(readFrameTiming({ t0: 100, frameAt: 150, painted: 200 }))
      // The longest script is named (or there would be nothing to check), whichever one it is.
      expect(out).toContain('"topScript"')
      if (out.includes('Zebra')) leaks.push(out.slice(out.indexOf('topScript')))
    }
    expect(leaks).toEqual([])
  })
})
