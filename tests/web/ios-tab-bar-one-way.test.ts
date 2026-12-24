/**
 * A tab's page hides the tab bar one way only, `tabBar(hidden:on:)` (Views/Shared/TabBarReturn.swift):
 * SwiftUI can lose the bar's return when a sheet leaves or the tab changes at the same moment (a
 * notification over the New Session draft left the Chat tab with no bar, on iOS 26.5 or 27.2 by when
 * the show was made), so the app looks at the bar after each tab change and must know which tab wants it.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const IOS = path.resolve(import.meta.dirname, '../../ios-native/Walnut')
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')

/** Where the bar is hidden with no word to TabBarReturn, and why that is right. */
const DECIDED: Record<string, string> = {
  'Views/Shared/TabBarReturn.swift': 'the one way itself',
  'Views/Shared/LeadingDrawer.swift': 'follows the finger on a drag; the tab that hosts the drawer says the rest (TasksTabView)',
}

describe('the phone tab bar is hidden one way', () => {
  const files = (fs.readdirSync(IOS, { recursive: true }) as string[]).filter((f) => f.endsWith('.swift'))
  const read = (f: string) => code(fs.readFileSync(path.join(IOS, f), 'utf8'))

  it('no page hides it by itself', () => {
    const own = files.filter((f) => /for:\s*\.tabBar\b|hidesBottomBarWhenPushed|setTabBarHidden|\bisTabBarHidden\b/.test(read(f))).map((f) => f.split(path.sep).join('/'))
    expect(own.sort(), 'hide it with tabBar(hidden:on:), so its return is looked after').toEqual(Object.keys(DECIDED).sort())
  })

  it('the app looks after each tab change', () => {
    expect(read('App/WalnutApp.swift')).toMatch(/\.task\(id: selection\) \{ await TabBarReturn\.watch\(selection\) \}/)
  })
})
