/**
 * A right-click on a link in the notes editor brings up its menu and opens nothing: ProseMirror runs
 * the click handlers for every button, so each handler that opens something asks isMenuPress first.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { isMenuPress } from '../../web/src/components/notes/menu-press'

const WEB = path.resolve(import.meta.dirname, '../../web/src')
const press = (button: number, ctrlKey = false) => ({ button, ctrlKey }) as MouseEvent

afterEach(() => vi.unstubAllGlobals())

describe('isMenuPress', () => {
  it.each([['MacIntel', true], ['Linux x86_64', false]])('on %s', (platform, ctrlIsMenu) => {
    vi.stubGlobal('navigator', { platform, userAgent: '' })
    expect(isMenuPress(press(2))).toBe(true)
    expect(isMenuPress(press(3))).toBe(true)
    expect(isMenuPress(press(0))).toBe(false)
    expect(isMenuPress(press(1))).toBe(false)
    expect(isMenuPress(press(0, true))).toBe(ctrlIsMenu)
  })
})

it('every editor click handler asks it', () => {
  const files = (fs.readdirSync(WEB, { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f))
  const handlers = files.filter((f) => /\bhandle(?:Click|ClickOn|DoubleClick|DoubleClickOn|TripleClick|TripleClickOn):/.test(fs.readFileSync(path.join(WEB, f), 'utf8')))
  expect(handlers.length).toBeGreaterThanOrEqual(2)
  for (const f of handlers) expect(fs.readFileSync(path.join(WEB, f), 'utf8'), f).toMatch(/if \(isMenuPress\(event\)\) return false/)
})
