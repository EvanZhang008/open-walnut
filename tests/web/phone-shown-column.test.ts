/**
 * On a phone, the session a tap opened is the session on screen.
 *
 * A phone draws one column of Home's strip. 2026-12-02: with a panel count of 2, a tap on a worker
 * chip under a lead's chat changed the address to the worker's session while the screen stayed on
 * the lead: an open puts its column at the strip's left, and the phone showed the last column.
 *
 * The class: after anything that opens a column, the address names it and the screen shows another.
 * The rule (web/src/pages/phone-shown-column.ts) is by time, read off the strip itself. This file
 *  - runs every writer of the strip (sessionColumns.ts) through the rule, alone and in long random
 *    runs against a plain "most recent last" list;
 *  - fails when sessionColumns.ts gains a writer this file does not name, when the page gains a
 *    caller that can name a column already on the strip, or when a page picks the phone's column
 *    by its place again.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import {
  addSessionColumn, fitRestoredColumns, forceAddSessionColumn, mergeUrlColumns, regrowColumns, removeSessionColumn,
  keepColumnKeys, recycleClosedColumn, replaceSessionColumn, restoreSessionColumn, settleColumnKeys, settleOpenedColumns, toggleLockSlot, trimUnlockedToMax, withDraftSlots,
  type SessionSlot,
} from '../../web/src/pages/sessionColumns'
import { NO_STAMPS, phoneShownIndex, stampOpened, stampsAtLoad, stampStrip, type OpenStamps } from '../../web/src/pages/phone-shown-column'

const WEB = path.resolve(__dirname, '../../web/src')
const slot = (id: string, locked = false): SessionSlot => ({ id, locked })

/** A phone following a strip: the stamps and the id it shows. */
class Phone {
  stamps: OpenStamps = NO_STAMPS
  cols: SessionSlot[] = []
  constructor(cols: SessionSlot[] = []) { this.set(cols) }
  set(cols: SessionSlot[]): this { this.cols = cols; this.stamps = stampStrip(this.stamps, cols); return this }
  /** A session opened the way the page opens one: the stamp, then the strip. */
  open(id: string, max = 2): this {
    const next = addSessionColumn(this.cols, id, false, max)
    if (next === this.cols && !this.cols.some((c) => c.id === id)) return this // refused: nothing moves
    this.stamps = stampOpened(this.stamps, id)
    return this.set(next)
  }
  get shown(): string | null { return this.cols[phoneShownIndex(this.cols, this.stamps.at)]?.id ?? null }
}

describe('a phone shows the column opened last', () => {
  it('a session opened from inside another one is the one shown, at every panel count', () => {
    for (const max of [1, 2, 3, 4, 5]) {
      const p = new Phone().open('lead', max)
      expect(p.shown, `count ${max}`).toBe('lead')
      p.open('worker', max)
      expect(p.shown, `count ${max}: the strip is ${p.cols.map((c) => c.id)}`).toBe('worker')
    }
  })

  it('closing the shown column shows the one opened before it', () => {
    const p = new Phone().open('a', 3).open('b', 3).open('c', 3)
    expect(p.cols.map((c) => c.id)).toEqual(['c', 'b', 'a'])
    p.set(removeSessionColumn(p.cols, 'c'))
    expect(p.shown).toBe('b')
    p.set(removeSessionColumn(p.cols, 'b'))
    expect(p.shown).toBe('a')
    p.set(removeSessionColumn(p.cols, 'a'))
    expect(p.shown).toBeNull()
  })

  it('a column already on the strip that is opened again is shown, also when it does not move', () => {
    // An Undo puts a column back where it was, right of the others: it is shown, the leftmost is not.
    const p = new Phone().open('a', 3).open('b', 3)
    p.set(restoreSessionColumn(p.cols, slot('back'), 2, false, 3))
    expect(p.cols.map((c) => c.id)).toEqual(['b', 'a', 'back'])
    expect(p.shown).toBe('back')
    p.open('b', 3)
    expect(p.cols.map((c) => c.id), 'the leftmost column does not move').toEqual(['b', 'a', 'back'])
    expect(p.shown).toBe('b')
    // A pinned one moves to the left edge of the pins, never to the strip's left: still shown.
    p.set(toggleLockSlot(p.cols, 'back')).open('a', 3)
    expect(p.shown).toBe('a')
    p.open('back', 3)
    expect(p.cols.map((c) => c.id)).toEqual(['a', 'b', 'back'])
    expect(p.shown).toBe('back')
  })

  it('a pin or an unpin moves a column and changes nothing a phone shows', () => {
    const p = new Phone().open('a', 3).open('b', 3)
    for (const id of ['b', 'b', 'a', 'a']) {
      p.set(toggleLockSlot(p.cols, id))
      expect(p.shown, `after toggling ${id}: ${p.cols.map((c) => `${c.id}${c.locked ? '*' : ''}`)}`).toBe('b')
    }
  })

  it('a column that changes its id in place keeps its turn', () => {
    // A launch on screen: the draft, its pending column, its session.
    const p = new Phone().open('old', 3).set(forceAddSessionColumn([slot('old')], 'draft:1'))
    expect(p.shown).toBe('draft:1')
    p.set(replaceSessionColumn(p.cols, 'draft:1', 'pending:1'))
    expect(p.shown).toBe('pending:1')
    p.set(replaceSessionColumn(p.cols, 'pending:1', 'real'))
    expect(p.shown).toBe('real')
    // A launch parked behind the session the person went on to: its session never takes the screen.
    const q = new Phone().set(forceAddSessionColumn([], 'pending:2')).open('reading', 3)
    q.set(replaceSessionColumn(q.cols, 'pending:2', 'launched'))
    expect(q.shown).toBe('reading')
    // Two slots that turn out to be one session (a short id adopting its full id): the one kept is shown.
    const r = new Phone().open('full', 3).open('short', 3)
    r.set(replaceSessionColumn(r.cols, 'short', 'full'))
    expect(r.cols.map((c) => c.id)).toEqual(['full'])
    expect(r.shown).toBe('full')
  })

  it('a new composer is shown, and so is a session opened after it', () => {
    const p = new Phone().open('a').set(forceAddSessionColumn([slot('a')], 'draft:1'))
    expect(p.shown).toBe('draft:1')
    p.open('b', 3)
    expect(p.shown).toBe('b')
    p.set(removeSessionColumn(p.cols, 'b'))
    expect(p.shown).toBe('draft:1')
  })

  it('a strip that arrives whole (a saved layout, an address) is read by place: the first draft, else the first free column, else the first pin', () => {
    // A reload on the worker's chat: the address is ?s1=<worker>&s2=<lead>, and the worker comes back.
    expect(new Phone([slot('worker'), slot('lead')]).shown).toBe('worker')
    expect(new Phone([slot('a'), slot('b'), slot('pin', true)]).shown).toBe('a')
    expect(new Phone([slot('pin2', true), slot('pin1', true)]).shown).toBe('pin2')
    expect(new Phone(withDraftSlots([slot('a'), slot('b')], ['draft:1'])).shown).toBe('draft:1')
    expect(new Phone(withDraftSlots([slot('a')], ['draft:1', 'draft:2'])).shown).toBe('draft:2') // the first on the strip
    expect(new Phone(mergeUrlColumns(['x', 'y'], [slot('y', true)])).shown).toBe('x')
    expect(new Phone(fitRestoredColumns([slot('a'), slot('b'), slot('c')], 2)).shown).toBe('a')
    // Closing what is shown goes on down the same order.
    const p = new Phone([slot('a'), slot('b'), slot('pin', true)])
    p.set(removeSessionColumn(p.cols, 'a'))
    expect(p.shown).toBe('b')
    p.set(removeSessionColumn(p.cols, 'b'))
    expect(p.shown).toBe('pin')
  })

  it('a reload shows the column that was on screen from its first frame, wherever it stands on the strip', () => {
    // The task on screen had been on the strip all along, at the right of a task opened after it: its place says nothing.
    const cols = [slot('other'), slot('on-screen'), slot('pin', true)]
    const shown = (before: string | null) => cols[phoneShownIndex(cols, stampsAtLoad(cols, before).at)]?.id
    expect(shown('on-screen')).toBe('on-screen')
    expect(shown('pin')).toBe('pin')
    // Nothing kept, or a session that is on the strip no more: by place, as any saved layout.
    expect(shown(null)).toBe('other')
    expect(shown('gone')).toBe('other')
  })

  it('a column that comes back (an Undo, a wider window) is shown; one that settles or is trimmed moves nothing', () => {
    const p = new Phone().open('a', 3).open('b', 3)
    p.set(restoreSessionColumn(p.cols, slot('gone'), 2, false, 3))
    expect(p.shown).toBe('gone')
    const q = new Phone().open('a', 3).open('b', 3)
    q.set(regrowColumns(q.cols, [slot('back')], 3))
    expect(q.shown).toBe('back')
    const r = new Phone().open('a', 3).open('b', 3).open('c', 3)
    r.set(trimUnlockedToMax(r.cols, 2))
    expect(r.shown).toBe('c')
    r.set(settleOpenedColumns(r.cols, r.cols, false, 2))
    expect(r.shown).toBe('c')
  })

  it('long random runs agree with a plain most-recent-last list', () => {
    let seed = 20261202
    const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n }
    for (let run = 0; run < 60; run++) {
      const max = 1 + rnd(5)
      const p = new Phone()
      let recent: string[] = [] // most recent last
      let n = 0
      const log: string[] = []
      for (let step = 0; step < 60; step++) {
        const ids = p.cols.map((c) => c.id)
        const pick = () => ids[rnd(ids.length)]!
        const op = rnd(7)
        if (op <= 1 || ids.length === 0) {
          const id = `s${++n}`
          const before = p.cols
          p.open(id, max)
          log.push(`open ${id}`)
          if (p.cols !== before) recent.push(id)
        } else if (op === 2) {
          const id = pick()
          p.open(id, max)
          log.push(`open again ${id}`)
          recent = [...recent.filter((x) => x !== id), id]
        } else if (op === 3) {
          const id = pick()
          p.set(removeSessionColumn(p.cols, id))
          log.push(`close ${id}`)
        } else if (op === 4) {
          const id = pick()
          p.set(toggleLockSlot(p.cols, id))
          log.push(`toggle pin ${id}`)
        } else if (op === 5) {
          const id = pick()
          const to = `s${++n}`
          p.set(replaceSessionColumn(p.cols, id, to))
          log.push(`swap ${id} for ${to}`)
          recent = recent.map((x) => (x === id ? to : x))
        } else {
          const id = `draft:${++n}`
          p.set(forceAddSessionColumn(p.cols, id))
          log.push(`new composer ${id}`)
          recent.push(id)
        }
        const on = new Set(p.cols.map((c) => c.id))
        recent = recent.filter((x) => on.has(x))
        expect(p.shown ?? null, `run ${run}, count ${max}: ${log.join(', ')} -> ${p.cols.map((c) => c.id)}`).toBe(recent.at(-1) ?? null)
      }
    }
  })
})

describe('nothing picks the phone\'s column by its place', () => {
  const ids = (cols: SessionSlot[]) => cols.map((c) => c.id)
  /** Every writer of the strip with a run of its own through the rule. A new one fails here first. */
  const CASES: Record<string, () => void> = {
    addSessionColumn: () => {
      const cols = addSessionColumn([slot('lead')], 'worker', false, 2)
      expect(new Phone([slot('lead')]).set(cols).shown).toBe('worker')
    },
    forceAddSessionColumn: () => expect(new Phone([slot('a')]).set(forceAddSessionColumn([slot('a')], 'pending:1')).shown).toBe('pending:1'),
    withDraftSlots: () => expect(new Phone([slot('a')]).set(withDraftSlots([slot('a')], ['draft:1'])).shown).toBe('draft:1'),
    mergeUrlColumns: () => expect(new Phone(mergeUrlColumns(['x', 'y'], [slot('y', true)])).shown).toBe('x'),
    fitRestoredColumns: () => expect(new Phone(fitRestoredColumns([slot('a'), slot('b'), slot('c')], 2)).shown).toBe('a'),
    removeSessionColumn: () => {
      const p = new Phone().open('a', 3).open('b', 3)
      expect(p.set(removeSessionColumn(p.cols, 'b')).shown).toBe('a')
    },
    replaceSessionColumn: () => {
      const p = new Phone().open('a', 3).open('pending:1', 3)
      expect(p.set(replaceSessionColumn(p.cols, 'pending:1', 'real')).shown).toBe('real')
    },
    restoreSessionColumn: () => {
      const p = new Phone().open('a', 3).open('b', 3)
      expect(p.set(restoreSessionColumn(p.cols, slot('gone'), 2, false, 3)).shown).toBe('gone')
    },
    regrowColumns: () => {
      const p = new Phone().open('a', 3).open('b', 3)
      expect(p.set(regrowColumns(p.cols, [slot('back')], 3)).shown).toBe('back')
    },
    trimUnlockedToMax: () => {
      const p = new Phone().open('a', 3).open('b', 3).open('c', 3)
      expect(ids(p.set(trimUnlockedToMax(p.cols, 2)).cols)).toEqual(['c', 'b'])
      expect(p.shown).toBe('c')
    },
    settleOpenedColumns: () => {
      // A draft's launch became its session: the trim that follows never takes it off the screen.
      const before = [slot('pending:1'), slot('a'), slot('b')]
      const p = new Phone([slot('a'), slot('b')]).set(before)
      const real = replaceSessionColumn(before, 'pending:1', 'real')
      expect(p.set(settleOpenedColumns(real, before, false, 2)).shown).toBe('real')
    },
    recycleClosedColumn: () => {
      // The next session takes the one column in place: the phone shows it.
      const p = new Phone().open('a', 1)
      expect(p.set(recycleClosedColumn(p.cols, addSessionColumn(p.cols, 'b', false, 1), 'b')).shown).toBe('b')
    },
    keepColumnKeys: () => {
      // The next session takes the one column in place, whichever writer put it there: the phone shows it.
      const p = new Phone().open('a', 1)
      expect(p.set(keepColumnKeys(p.cols, addSessionColumn(p.cols, 'b', false, 1))).shown).toBe('b')
    },
    settleColumnKeys: () => {
      // A slot given a key of its own is the same session in the same place: the phone keeps it.
      const p = new Phone().open('a', 3).open('b', 3)
      expect(p.set(settleColumnKeys([...p.cols.map((c) => (c.id === 'a' ? { ...c, key: 'b' } : c))])).shown).toBe('b')
    },
    toggleLockSlot: () => {
      const p = new Phone().open('a', 3).open('b', 3)
      expect(p.set(toggleLockSlot(p.cols, 'b')).shown).toBe('b')
      expect(p.set(toggleLockSlot(p.cols, 'a')).shown).toBe('b')
    },
  }
  const NOT_THE_STRIP: Record<string, string> = {
    pendingRegrow: 'the list of columns a narrower window closed, not the strip',
  }

  it('every function of sessionColumns.ts that returns a strip has a run of its own through the rule', () => {
    const src = fs.readFileSync(path.join(WEB, 'pages/sessionColumns.ts'), 'utf-8')
    const writers = [...src.matchAll(/^export function (\w+)\([^{]*?\): SessionSlot\[\] \{/gms)].map((m) => m[1]!)
    expect(writers.length).toBeGreaterThanOrEqual(12)
    const named = new Set([...Object.keys(CASES), ...Object.keys(NOT_THE_STRIP)])
    expect(writers.filter((w) => !named.has(w)), 'a new writer of the strip: give it a case in CASES that says what a phone shows after it').toEqual([])
    expect([...named].filter((w) => !writers.includes(w)), 'gone from sessionColumns.ts: drop its case').toEqual([])
    for (const [name, run] of Object.entries(CASES)) {
      // (The test runner rewrites an imported call as `(0, mod.name)(...)`.)
      expect(run.toString(), `the case of ${name} calls it`).toMatch(new RegExp(`\\b${name}\\)?\\(`))
      run()
    }
  })

  /** Calls that can name a column already on the strip (it may not move, so only a stamp shows it). */
  const CALLERS: Record<string, { add: number; force: number; why: string }> = {
    'pages/MainPage.tsx': { add: 2, force: 5, why: 'openSessionOrToast stamps its session; the rest add a draft or pending id made that moment, or one just taken off the strip' },
  }
  const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    return e.isDirectory() ? walk(p) : /\.tsx?$/.test(e.name) ? [p] : []
  })
  const sources = walk(WEB).map((file) => ({ rel: path.relative(WEB, file), src: fs.readFileSync(file, 'utf-8') }))
  const page = sources.find((f) => f.rel === 'pages/MainPage.tsx')!.src

  it('a caller that can open a column already on the strip stamps it', () => {
    const found: Record<string, { add: number; force: number }> = {}
    for (const { rel, src } of sources) {
      if (rel === 'pages/sessionColumns.ts') continue
      const add = (src.match(/(?<![\w.])addSessionColumn\(/g) ?? []).length
      const force = (src.match(/(?<![\w.])forceAddSessionColumn\(/g) ?? []).length
      if (add + force > 0) found[rel] = { add, force }
    }
    const want = Object.fromEntries(Object.entries(CALLERS).map(([f, c]) => [f, { add: c.add, force: c.force }]))
    expect(found, 'a new call: when its id can be on the strip already, stamp it (phoneShown.opened) as openSessionOrToast does, then count it here').toEqual(want)
    const open = page.slice(page.indexOf('const openSessionOrToast = '), page.indexOf('const openSessionOrToastRef'))
    expect(open).toMatch(/addSessionColumn\(current, sessionId,/)
    expect(open, 'the one open of a session stamps it').toMatch(/phoneShown\.opened\(sessionId\)/)
  })

  it('a load draws the columns its own address names, before any task is here: the saved strip is every window\'s', () => {
    expect(page).toMatch(/const saved = loadSessionColumns\(\);\n\s+savedStripRef\.current = saved;/)
    expect(page).toMatch(/const named = addressSessionIds\(\);\s*return [^;]*named\.length \? mergeUrlColumns\(named, saved\) : saved\);/)
    // Another window put its task on the saved strip since; this one's pins stay.
    const saved = [slot('theirs'), slot('pin', true)]
    expect(mergeUrlColumns(['mine'], saved).map((c) => c.id)).toEqual(['mine', 'pin'])
  })

  it('the page takes the phone\'s column from the rule, and the reload\'s restore asks what is on screen', () => {
    expect(page).toMatch(/const phoneShown = usePhoneShownColumn\(sessionColumns, phoneSessionBefore\);\s*const mobileActiveIdx = phoneShown\.index;/)
    expect((page.match(/mobileActiveIdx\s*=[^=]/g) ?? []).length, 'one source for the phone\'s column').toBe(1)
    // Every panel drawn as the phone's layer is the column the rule picked.
    const layers = [...page.matchAll(/phoneLayer=\{([^}]*)\}/g)].map((m) => m[1]!.trim())
    expect(layers.length).toBeGreaterThanOrEqual(2)
    expect(layers.filter((l) => l !== 'phoneLayout && idx === mobileActiveIdx')).toEqual([])
    expect(page).toMatch(/isSessionOpen: phoneShown\.shows,/)
    // No other file draws a column of the strip as the phone's one.
    const marks = (re: RegExp) => sources.filter((f) => f.rel.endsWith('.tsx') && re.test(f.src)).map((f) => f.rel)
    expect(marks(/phoneLayer=\{/), 'a panel drawn as a phone layer outside Home: take its column from usePhoneShownColumn').toEqual(['pages/MainPage.tsx'])
    expect(marks(/' is-mobile-active'/)).toEqual(['pages/MainPage.tsx'])
  })
})
