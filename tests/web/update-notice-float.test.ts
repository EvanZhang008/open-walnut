/**
 * The floating update notice (the phone layout) never stands on the chat composer
 * (web/src/components/common/update-notice-float.ts). 2026-12-24: at 390 wide on a task's page its
 * fixed place, 76 px above the window's bottom, was the composer's first line, so the field's
 * placeholder was covered. It goes just above the composer on screen; with none there, its CSS place holds.
 *
 * The class: every chat composer is drawn in the wrapper the rule looks for (COMPOSERS). A composer
 * host that draws ChatInput at a panel's foot under another wrapper would be covered again: the last
 * test reads the source for one.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { bottomAbove, COMPOSERS, FLOAT_QUERY, GAP_PX } from '../../web/src/components/common/update-notice-float'

const box = (top: number, height: number, width = 390) => ({ top, bottom: top + height, left: 0, right: width, width, height })
/** A 390 x 844 window; the notice's CSS place: 28 px high, 76 px above the bottom. */
const WINDOW = 844
const BAND = { top: WINDOW - 76 - 28 - GAP_PX }

describe('the floating update notice stands above the composer, never on it', () => {
  it('a composer under the notice: the notice ends GAP_PX above its top edge', () => {
    const composer = box(700, 144)
    const bottom = bottomAbove([composer], BAND, WINDOW)!
    expect(WINDOW - bottom, 'the notice\'s bottom edge').toBe(composer.top - GAP_PX)
  })
  it('no composer on screen: the CSS place holds', () => {
    expect(bottomAbove([], BAND, WINDOW)).toBeNull()
  })
  it('a composer not drawn (a hidden column) or wholly above the notice\'s place changes nothing', () => {
    expect(bottomAbove([box(700, 0), box(0, 0, 0)], BAND, WINDOW)).toBeNull()
    expect(bottomAbove([box(100, 200)], BAND, WINDOW)).toBeNull()
  })
  it('two composers on screen: above the higher one', () => {
    expect(WINDOW - bottomAbove([box(760, 84), box(640, 204)], BAND, WINDOW)!).toBe(640 - GAP_PX)
  })
  it('a composer that grew to the window\'s top: the notice never leaves the window', () => {
    expect(bottomAbove([box(-20, 864)], BAND, WINDOW)).toBeGreaterThanOrEqual(0)
  })
  it('the layouts it measures are the ones the CSS floats the notice in', () => {
    const css = fs.readFileSync('web/src/styles/globals.css', 'utf8')
    expect(css).toContain(`@media ${FLOAT_QUERY} {\n  .stale-build-pill:not(.is-docked) {`)
  })
  it('every host that draws the chat composer at a panel\'s foot draws it in the wrapper the notice looks for', () => {
    const name = COMPOSERS.replace(/^\./, '')
    const files: string[] = []
    const walk = (dir: string) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, e.name); if (e.isDirectory()) walk(p); else if (p.endsWith('.tsx')) files.push(p) } }
    walk('web/src/components/sessions')
    // The side question's composer is in its own drawer over the panel, never at the panel's foot.
    const NOT_AT_FOOT = ['SideQuestionDrawer.tsx']
    const hosts = files.filter((f) => /<ChatInput\b/.test(fs.readFileSync(f, 'utf8')) && !NOT_AT_FOOT.includes(path.basename(f)))
    expect(hosts.length).toBeGreaterThan(0)
    const bare = hosts.filter((f) => !fs.readFileSync(f, 'utf8').includes(name))
    expect(bare, `a session composer outside .${name}: the phone's update notice would cover it (update-notice-float.ts COMPOSERS)`).toEqual([])
  })
})
