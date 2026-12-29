/**
 * Voice mode goes on listening under a panel that covers its bar, so every panel says so at its foot
 * and turns it off (`Walnut/Views/Shared/VoicePanelStrip.swift`, 2026-12-27). A sheet or a full-screen
 * page is raised through `.panel(` / `.coverPanel(`, which carry that strip; one raised with SwiftUI's
 * own `.sheet(` would hide an open microphone, and fails here. The two drawers carry it too.
 */
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const app = join(import.meta.dirname, '../../ios-native/Walnut')
const STRIP = 'Views/Shared/VoicePanelStrip.swift'

function swiftFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name)
    return statSync(p).isDirectory() ? swiftFiles(p) : name.endsWith('.swift') ? [p] : []
  })
}

const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
const raised = (src: string) => [...code(src).matchAll(/(?<![\w.])(?:[\w)}]*\s*\.)?(?:sheet|fullScreenCover)\(\s*(?:isPresented|item):/g)].length

describe('a panel over the voice bar says voice mode is on', () => {
  it('no view raises a sheet or a cover without the strip', () => {
    const bare = swiftFiles(app)
      .filter((f) => relative(app, f) !== STRIP)
      .filter((f) => raised(readFileSync(f, 'utf8')) > 0)
      .map((f) => relative(app, f))
    expect(bare, 'use .panel( or .coverPanel( (VoicePanelStrip.swift)').toEqual([])
  })

  it('sees each way a sheet is raised', () => {
    for (const s of ['view.sheet(isPresented: $a) {', '        .sheet(item: $b, onDismiss: x) {', '.fullScreenCover(isPresented: $c) {', '    fullScreenCover(isPresented: c) {', '.sheet(\n  isPresented: $d']) {
      expect(raised(s), s).toBe(1)
    }
    expect(raised('.panel(isPresented: $a) {')).toBe(0)
    expect(raised(readFileSync(join(app, STRIP), 'utf8'))).toBe(3)
  })

  it('and in every one a finger that scrolls presses nothing (ScrollIsNoTap.swift)', () => {
    expect(readFileSync(join(app, STRIP), 'utf8').match(/\.voicePanelStrip\(\)\.scrollIsNoTap\(\)/g)).toHaveLength(3)
  })

  it('nor presents one through UIKit', () => {
    const bare = swiftFiles(app)
      .filter((f) => {
        const src = code(readFileSync(f, 'utf8'))
        return src.includes('UIHostingController(') && src.includes('modalPresentationStyle') && !src.includes('voicePanelStrip')
      })
      .map((f) => relative(app, f))
    expect(bare).toEqual([])
  })

  it('the drawers carry it', () => {
    for (const f of ['Views/Shared/LeadingDrawer.swift', 'Views/Chat/ChatView.swift']) {
      expect(readFileSync(join(app, f), 'utf8'), f).toContain('.voicePanelStrip(isOpen:')
    }
  })
})
