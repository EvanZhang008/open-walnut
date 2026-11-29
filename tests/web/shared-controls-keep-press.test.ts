/**
 * Every shared button control keeps its press (web/src/components/controls/press-keeps-target.ts).
 *
 * The browser clicks only what is under both the press and the release. A bar or a row that reflows
 * between them (a tab's tag or count arriving, a receipt line running out) moves the control from
 * under a pointer that never moved, and the press opens nothing: 2026-11-29, Settings > Phones &
 * Cloud, the press went down on "All devices" and came up on "Tailscale" as the tab tags loaded
 * (cloud-host-silent-link.spec.ts failed on it about one run in three). Settings' own buttons were
 * already kept (2026-11-05); the shared controls every page uses were not.
 *
 * Members, from the source: each control the shared set exports (web/src/components/controls/
 * index.ts) that draws a `<button` or a `<label`. Each must call keepPress from its pointerdown,
 * after the caller's own handler. The
 * browser half (a press held while the tab bar reflows) is tests/e2e/browser/tab-press-reflow.spec.ts.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const CONTROLS = path.resolve(__dirname, '../../web/src/components/controls')

/** The files of every control the shared set exports (controls/index.ts), each read once. */
function sharedControls(): Array<{ file: string; text: string }> {
  const index = fs.readFileSync(path.join(CONTROLS, 'index.ts'), 'utf8')
  const files = new Set([...index.matchAll(/from '(\.[^']+)'/g)].map((m) => path.resolve(CONTROLS, `${m[1]}.tsx`)))
  return [...files].filter((f) => fs.existsSync(f)).map((f) => ({ file: path.relative(CONTROLS, f), text: fs.readFileSync(f, 'utf8') }))
}

/** A control a person presses: it draws a button or a label (a box, a radio, a segment). */
const pressable = (text: string) => /<(button|label)\b/.test(text)

describe('shared controls keep their press', () => {
  it('finds the controls it covers', () => {
    const found = sharedControls().filter((c) => pressable(c.text)).map((c) => path.basename(c.file))
    expect(found).toEqual(expect.arrayContaining(['Tabs.tsx', 'Chip.tsx', 'Disclosure.tsx', 'Checkbox.tsx', 'SegmentedControl.tsx', 'ToggleSwitch.tsx', 'SettingsCheckbox.tsx']))
  })

  it('each pressable one calls keepPress from its pointerdown', () => {
    const missing = sharedControls().filter((c) => pressable(c.text) && !/keepPress\(e\.currentTarget, e\)/.test(c.text)).map((c) => c.file)
    expect(missing, 'add: onPointerDown={(e) => { onPointerDown?.(e); if (!e.defaultPrevented) keepPress(e.currentTarget, e) }}').toEqual([])
  })

  it('a caller\'s own pointerdown still runs first', () => {
    // A control that takes the caller's onPointerDown out of its props calls it before keeping the press.
    const dropped = sharedControls().filter((c) => /[{,]\s*onPointerDown\s*,/.test(c.text) && !/onPointerDown\?\.\(e\)/.test(c.text)).map((c) => c.file)
    expect(dropped).toEqual([])
  })

  it('the press keeper lives beside the controls, one copy', () => {
    const web = path.resolve(__dirname, '../../web/src')
    const copies = (fs.readdirSync(web, { recursive: true }) as string[]).filter((f) => /press-keeps-target\.tsx?$/.test(f))
    expect(copies).toEqual([path.join('components', 'controls', 'press-keeps-target.ts')])
  })
})
