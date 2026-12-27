/**
 * A phone UI test turns the chat drawer to its Org or Chats view only through `pickDrawerView`
 * (ios-native/WalnutUITests/ChatPeerNavigation.swift). The drawer's switch is on screen while the
 * drawer still slides in, and a tap on it then can be lost: the drawer stayed on Org, the test went
 * on, and 30 s later failed on a row of the Chats view that never came (2026-12-27, CI run
 * 52034450984). The helper waits until the switch holds still and checks that the view was picked.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const UI_TESTS = path.resolve(__dirname, '../../ios-native/WalnutUITests')
const HELPER = 'ChatPeerNavigation.swift'

/** The lines that tap the switch themselves: a tap on its Org or Chats, or a tap in a pick (`if !x.isSelected { x.tap() }`) of a file that names the switch. */
export function bareDrawerPicks(src: string): number[] {
  const names = src.includes('chat.drawer.viewSwitch')
  const vars = new Set([...src.matchAll(/\blet (\w+) = [^\n]*\.buttons\["(?:Chats|Org)"\]\s*$/gm)].map((m) => m[1]!))
  return src.split('\n').flatMap((line, i) => {
    if (/^\s*\/\//.test(line)) return []
    const tapped = /\b(\w+)\.tap\(\)/.exec(line)?.[1]
    const bare = /\.buttons\["(?:Chats|Org)"\]\.tap\(\)/.test(line) || (!!tapped && vars.has(tapped)) || (names && /isSelected\s*\{[^}]*\.tap\(\)/.test(line))
    return bare ? [i + 1] : []
  })
}

describe('iOS UI tests: the drawer turns to a view through the helper', () => {
  it('finds each way a test tapped the switch itself', () => {
    expect(bareDrawerPicks('if !picker.buttons["Chats"].isSelected { picker.buttons["Chats"].tap() }')).toEqual([1])
    expect(bareDrawerPicks('let chats = app.buttons["Chats"]\nif chats.waitForExistence(timeout: 3) { chats.tap() }')).toEqual([2])
    expect(bareDrawerPicks('let segment = app.segmentedControls["chat.drawer.viewSwitch"].buttons[view]\nif segment.exists, !segment.isSelected { segment.tap() }')).toEqual([2])
    expect(bareDrawerPicks('app.pickDrawerView("Chats")\napp.buttons["chat.menu"].tap()')).toEqual([])
  })

  it('no UI test taps the switch itself', () => {
    const files = fs.readdirSync(UI_TESTS).filter((f) => f.endsWith('.swift'))
    const read = (f: string) => fs.readFileSync(path.join(UI_TESTS, f), 'utf8')
    expect(files.filter((f) => read(f).includes('.pickDrawerView(')).length).toBeGreaterThan(5)
    const found = files.filter((f) => f !== HELPER).flatMap((f) => bareDrawerPicks(read(f)).map((n) => `${f}:${n}`))
    expect(found, 'pick the view with app.pickDrawerView("Chats") or ("Org")').toEqual([])
  })

  it('the helper waits for the switch to hold still, taps once, and checks the pick', () => {
    const body = /func pickDrawerView\([\s\S]*?\n    \}\n/.exec(fs.readFileSync(path.join(UI_TESTS, HELPER), 'utf8'))?.[0] ?? ''
    const [still, tap, checked] = ['waitStill(picker)', 'segment.tap()', 'waitToMatch(segment, "isSelected == true")'].map((s) => body.indexOf(s))
    expect(still).toBeGreaterThan(0)
    expect(tap).toBeGreaterThan(still!)
    expect(checked).toBeGreaterThan(tap!)
    expect(body.split('.tap()')).toHaveLength(2)
  })
})
