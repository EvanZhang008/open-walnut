/**
 * Guard: a block that holds agent words never swallows Escape (web/src/utils/keep-keys-inside.ts).
 *
 * 2026-11-20, nightly agent-status-source: a row's Action needed block stopped every key press
 * (`onKeyDown: stop`), so the file viewer a path in its ask opened never heard Escape on `window`
 * and stayed open.
 *
 * The class, found from the source: every web file that renders agent words (`<AgentText`), whose
 * links open the viewer, a letter or a task over the page. A key handler there that only stops the
 * press is the bug; such a file uses keepKeysInside, or is listed with why its stop holds no agent
 * words.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { keepKeysInside } from '../../web/src/utils/keep-keys-inside'

const root = path.resolve('web/src')

/** Files whose blanket key stop sits on an element with no agent words in it, with why. */
const STOP_HOLDS_NO_AGENT_TEXT: Record<string, string> = {
  'components/tasks/StatusSections.tsx': 'the stop is on the Needs you line\'s Close button, which holds only its label',
  'apps/mail/MailGroupLine.tsx': 'the stops are on the group\'s Mark and More icon buttons, which hold only an icon',
}

/**
 * Dialog files whose blanket key stop keeps Tab inside another way, with why. A dialog's hook
 * (useModalOverlay) keeps Tab inside from a listener on the document, which a stopped Tab never
 * reaches: 2026-12-26, the transfer dialog's overlay kept every key but Escape, and Tab left the
 * dialog at the 11th press (Chromium) and the 10th (WebKit). keepKeysInside lets a dialog's Tab go.
 */
const DIALOG_STOP_KEEPS_TAB: Record<string, string> = {
  'components/drawing/LibraryBrowser.tsx': 'it is an overlay layer with its panel as the trap (useOverlayLayer), which cycles Tab in the capture phase, before any stop',
}

/** A key handler that does nothing but stop the press: `onKeyDown: stop`, `onKeyDown={(e) => e.stopPropagation()}`, `e => ...`, the capture form too. */
const BLANKET_STOP = /onKeyDown(?:Capture)?(?::\s*|=\{\s*)(?:stop(?:Prop\w*)?\b|\(?\w+(?::[^)=]*)?\)?\s*=>\s*\{?\s*\w+\.stopPropagation\(\);?\s*\}?)\s*[,}]/g

/**
 * The same stop with Escape let through, spelled in place: `if (e.key !== 'Escape') e.stopPropagation()`
 * or `if (e.key === 'Escape') return; e.stopPropagation()`. The transfer and the commit dialog
 * spelled it so before keepKeysInside, and a team's list kept a copy of its own until 2026-12-26:
 * a copy does not let a dialog's Tab go, and a named handler hides it from BLANKET_STOP.
 */
const ESCAPE_ONLY_STOP = /\.key\s*!==\s*['"]Escape['"]\s*\)\s*\{?\s*\w+\.stopPropagation\(\)|\.key\s*===\s*['"]Escape['"]\s*\)\s*\{?\s*return;?\s*\}?\s*\w+\.stopPropagation\(\)/g

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (/\.tsx?$/.test(e.name)) out.push(p)
  }
  return out
}

describe('a block with agent words lets Escape through', () => {
  it('keepKeysInside stops every key but Escape', () => {
    for (const [key, stopped] of [['Escape', false], ['Enter', true], [' ', true], ['a', true], ['ArrowDown', true]] as const) {
      let did = false
      keepKeysInside({ key, stopPropagation: () => { did = true } })
      expect(did, key).toBe(stopped)
    }
  })

  it('no file that renders agent words stops every key press', () => {
    const files = walk(root).map((f) => ({ rel: path.relative(root, f).split(path.sep).join('/'), text: fs.readFileSync(f, 'utf8') }))
    const members = files.filter((f) => f.text.includes('<AgentText'))
    expect(members.length, 'the scan finds the files that render agent words').toBeGreaterThan(20)
    const offenders = members
      .filter((f) => !STOP_HOLDS_NO_AGENT_TEXT[f.rel])
      .flatMap((f) => [...f.text.matchAll(BLANKET_STOP)].map((m) => `${f.rel}: ${m[0]}`))
    expect(offenders, 'use keepKeysInside (web/src/utils/keep-keys-inside.ts), or list the file with why its stop holds no agent words').toEqual([])
    const stale = Object.keys(STOP_HOLDS_NO_AGENT_TEXT).filter((rel) => {
      const f = members.find((m) => m.rel === rel)
      return !f || ![...f.text.matchAll(BLANKET_STOP)].length
    })
    expect(stale, 'listed files that no longer stop every key: drop them').toEqual([])
  })

  it('no dialog stops every key press: its Tab would leave it', () => {
    const files = walk(root).map((f) => ({ rel: path.relative(root, f).split(path.sep).join('/'), text: fs.readFileSync(f, 'utf8') }))
    const dialogs = files.filter((f) => /\buseModalOverlay\(/.test(f.text) && !f.rel.startsWith('hooks/'))
    expect(dialogs.length, 'the scan finds the dialogs').toBeGreaterThan(40)
    const offenders = dialogs
      .filter((f) => !DIALOG_STOP_KEEPS_TAB[f.rel])
      .flatMap((f) => [...f.text.matchAll(BLANKET_STOP)].map((m) => `${f.rel}: ${m[0]}`))
    expect(offenders, 'use keepKeysInside (it lets Escape and a dialog\'s Tab go), or list the file with how it keeps Tab inside').toEqual([])
    const stale = Object.keys(DIALOG_STOP_KEEPS_TAB).filter((rel) => {
      const f = dialogs.find((d) => d.rel === rel)
      return !f || ![...f.text.matchAll(BLANKET_STOP)].length
    })
    expect(stale, 'listed dialogs that no longer stop every key: drop them').toEqual([])
  })

  it.each([
    'onKeyDown={(e) => { if (e.key !== \'Escape\') e.stopPropagation(); }}',
    'function keep(e: KeyboardEvent): void {\n  if (e.key !== "Escape") { e.stopPropagation(); }\n}',
    'const onKeyDown = (event) => {\n    if (event.key === \'Escape\') return;\n    event.stopPropagation();\n  };',
  ])('the scan knows the stop that lets only Escape through: %s', (text) => {
    expect([...text.matchAll(ESCAPE_ONLY_STOP)].length).toBe(1)
  })

  it('no file spells the stop that lets only Escape through: it is keepKeysInside', () => {
    const offenders = walk(root)
      .map((f) => ({ rel: path.relative(root, f).split(path.sep).join('/'), text: fs.readFileSync(f, 'utf8') }))
      .filter((f) => f.rel !== 'utils/keep-keys-inside.ts')
      .flatMap((f) => [...f.text.matchAll(ESCAPE_ONLY_STOP)].map((m) => `${f.rel}: ${m[0]}`))
    expect(offenders, 'call keepKeysInside there: it lets Escape go, and a Tab pressed in a dialog').toEqual([])
  })

  it('the drawing dialog lets Tab go on from its editor and from a drawing\'s name field', () => {
    // Both stop the editor's and the field's own keys in a handler of their own; a Tab stopped
    // there never reached the dialog's hook, and the focus could leave the dialog at its ends.
    expect(fs.readFileSync(path.join(root, 'components/chat/DrawingPad.tsx'), 'utf8')).toMatch(/else if \(e\.key !== 'Tab'\) e\.stopPropagation\(\)/)
    expect(fs.readFileSync(path.join(root, 'components/drawing/DrawingWorkspace.tsx'), 'utf8')).toMatch(/if \(e\.key !== 'Tab'\) e\.stopPropagation\(\)/)
  })

  it('the row\'s Action needed block uses it', () => {
    const text = fs.readFileSync(path.join(root, 'components/actions/ActionNeeded.tsx'), 'utf8')
    expect(text).toMatch(/onKeyDown: keepKeysInside/)
  })
})
