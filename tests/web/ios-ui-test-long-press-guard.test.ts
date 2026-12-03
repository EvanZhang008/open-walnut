/**
 * A phone UI test long-presses only through `longPress(target, seconds)`
 * (ios-native/WalnutUITests/ElementWaits.swift). The helper does two things a bare press does not:
 *
 * 1. It waits for an element to hold still first. An element in a drawer that is still sliding in,
 *    or on a page that is still coming back, is already hittable while it moves, and the motion
 *    cancels a long press on it: no menu comes (2026-11-16, CI on iOS 26.5: TaskPageLargeTypeUITests'
 *    board row, "no Details item in the row menu").
 * 2. It holds the finger down for at least `LongPressHold.minimum`, whatever the call site asks for.
 *    A 1.0 s press on a row that had held still for seconds still lost its menu on a loaded runner:
 *    the press opened the row's chat, opened its session, or did nothing (2026-12-03, CI runs
 *    46927952175 and 46885800347: DirectorsUITests, TasksDrawerUITests, TaskPageLargeTypeUITests).
 *    The press is timed by the runner, the app's main thread by a loaded simulator, and a busy spell
 *    about as long as the hold delivers the touch's begin and end together. A longer hold outlasts
 *    the spell, and a menu that is up stays up when the finger lifts.
 *
 * A press on SpringBoard (a Home Screen icon, the Dynamic Island) goes through
 * `springBoardLongPress`, held exactly as asked: SpringBoard turns a hold of about two seconds into
 * Home Screen editing (2026-12-03, lane B: VoiceQuickActionUITests' icon menu never came at 2.5 s).
 *
 * The class: `<element or coordinate>.press(forDuration: n)` with no drag. A press with a drag
 * (`thenDragTo`) is a swipe or a scroll and is outside it.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const UI_TESTS = path.resolve(__dirname, '../../ios-native/WalnutUITests')
const HELPER = 'ElementWaits.swift'

const files = fs.readdirSync(UI_TESTS).filter((f) => f.endsWith('.swift'))
const read = (f: string) => fs.readFileSync(path.join(UI_TESTS, f), 'utf8')

/**
 * Line numbers of bare long presses in one Swift file: a `press(forDuration: n)` that does not drag,
 * on an element, a coordinate, or a value made from one. A press on its own line continues the
 * expression above it, so it is found all the same.
 */
export function bareLongPresses(src: string): number[] {
  const found: number[] = []
  src.split('\n').forEach((line, i) => {
    if (/^\s*\/\//.test(line)) return
    // A press that drags says so on its own line (`thenDragTo`); every drag in these tests does.
    if (/\.press\(forDuration:[^)]*\)/.test(line) && !/thenDragTo/.test(line)) found.push(i + 1)
  })
  return found
}

/** The hold floor the helper enforces, in seconds (null when it is not a plain number). */
export function holdFloor(helperSrc: string): number | null {
  const m = /static let minimum:\s*TimeInterval\s*=\s*([0-9.]+)/.exec(helperSrc)
  return m ? Number(m[1]) : null
}

describe('iOS UI tests: a long press goes through the helper', () => {
  it('finds a bare press, on an element or a coordinate, and leaves drags and the helper', () => {
    expect(bareLongPresses('row.press(forDuration: 1.0)')).toEqual([1])
    expect(bareLongPresses('app.buttons["x"].press(forDuration: 1)')).toEqual([1])
    expect(bareLongPresses('updated.tap(); updated.press(forDuration: 1.2)')).toEqual([1])
    expect(bareLongPresses('text.coordinate(withNormalizedOffset: .zero).press(forDuration: 1)')).toEqual([1])
    expect(bareLongPresses('text.coordinate(withNormalizedOffset: .zero)\n    .press(forDuration: 1)')).toEqual([2])
    expect(bareLongPresses('let start = code.coordinate(withNormalizedOffset: .zero)\nstart.press(forDuration: 1.2)')).toEqual([2])
    expect(bareLongPresses('longPress(row, 1.0)')).toEqual([])
    expect(bareLongPresses('longPress(text.coordinate(withNormalizedOffset: .zero), 1)')).toEqual([])
    expect(bareLongPresses('row.press(forDuration: 0.5, thenDragTo: other)')).toEqual([])
    expect(bareLongPresses('// row.press(forDuration: 1.0) in a comment')).toEqual([])
  })

  it('no UI test long-presses without the helper', () => {
    const found = files.filter((f) => f !== HELPER).flatMap((f) => bareLongPresses(read(f)).map((n) => `${f}:${n}`))
    expect(found, 'use longPress(target, seconds) (WalnutUITests/ElementWaits.swift)').toEqual([])
  })

  it('the helpers are defined once, in the shared file', () => {
    for (const fn of ['longPress', 'waitStill', 'springBoardLongPress']) {
      const defs = files.filter((f) => new RegExp(`func ${fn}\\(`).test(read(f)))
      expect(defs, fn).toEqual([HELPER])
    }
    // Both overloads: an element (waits for it to hold still) and a coordinate (has no frame).
    const src = read(HELPER)
    expect(src).toMatch(/func longPress\(_ element: XCUIElement/)
    expect(src).toMatch(/func longPress\(_ point: XCUICoordinate/)
  })

  it('the helper holds the finger at least as long as the floor, on both overloads', () => {
    const src = read(HELPER)
    expect(holdFloor(src), 'LongPressHold.minimum must be a plain number of seconds').not.toBeNull()
    // A floor under 2 s is what lost the menu on CI: the 1.0 s presses.
    expect(holdFloor(src)!).toBeGreaterThanOrEqual(2)
    // Every real press in the helper takes its duration from LongPressHold.held, never the raw ask.
    const presses = src.split('\n').filter((l) => /\.press\(forDuration:/.test(l) && !/^\s*\/\//.test(l) && !/thenDragTo/.test(l))
    expect(presses.length).toBe(3)
    // The SpringBoard helper's one press holds exactly as asked; every other takes the floor.
    const board = src.slice(src.indexOf('func springBoardLongPress('))
    const boardPress = board.split('\n').find((l) => /\.press\(forDuration:/.test(l))!
    expect(boardPress).toMatch(/element\.press\(forDuration: duration\)/)
    for (const line of presses.filter((l) => l !== boardPress)) expect(line, line).toMatch(/forDuration:\s*LongPressHold\.held\(/)
    expect(src).toMatch(/static func held\(_ asked: TimeInterval\) -> TimeInterval \{\s*max\(asked, minimum\)\s*\}/)
  })

  it('only a press on SpringBoard skips the floor, and every such press is on SpringBoard', () => {
    const SPRINGBOARD = 'XCUIApplication(bundleIdentifier: "com.apple.springboard")'
    const calls = files.filter((f) => f !== HELPER).flatMap((f) => read(f).split('\n').map((line, i) => ({ f, n: i + 1, line })))
      .filter((c) => /springBoardLongPress\(/.test(c.line) && !/^\s*\/\//.test(c.line))
    expect(calls.length, 'the Home Screen icon and the Dynamic Island presses').toBeGreaterThanOrEqual(2)
    for (const c of calls) {
      expect(read(c.f), `${c.f}:${c.n} presses SpringBoard but never attaches to it`).toContain(SPRINGBOARD)
      // The pressed element is read from a SpringBoard handle (springboard, board), never the app.
      expect(c.line, `${c.f}:${c.n}`).toMatch(/springBoardLongPress\((icon|count\(springboard|springboard|board)\b/)
    }
  })

  it('the Directors test takes its press time from the helper, not from a clock of its own', () => {
    const src = read('DirectorsUITests.swift')
    expect(src).toMatch(/pressedAt = longPress\(row\)/)
    expect(src).not.toMatch(/pressedAt = Date\(\)/)
  })
})
