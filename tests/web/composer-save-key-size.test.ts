/**
 * The draft's "Save as task" key stands in the message box beside the send arrow, so it is the
 * box's small key (`btn btn-sm`): as tall as the arrow, the mic and the mode key on its line.
 *
 * 2026-12-23, a sweep of one open draft: the key was a plain `btn` (34 px) on a line whose other
 * keys are 28 px (input-box.css `--input-key`), because the arrow it was written to match had
 * since become the box's 28 px circle.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { WEB_SRC } from './ui-standard-scan'

const read = (rel: string) => fs.readFileSync(path.join(WEB_SRC, rel), 'utf8')

describe('the draft\'s Save as task key is the message box\'s small key', () => {
  it('carries btn-sm', () => {
    const classes = /className="([^"]*\bdraft-later-btn\b[^"]*)"/.exec(read('components/sessions/DraftSessionPanel.tsx'))?.[1]
    expect(classes, 'the Save as task key').toBeDefined()
    expect(classes!.split(/\s+/)).toEqual(expect.arrayContaining(['btn', 'btn-sm']))
  })

  it('the small key is as tall as the box\'s own keys', () => {
    const boxKey = /--input-key:\s*(\d+px)/.exec(read('styles/input-box.css'))?.[1]
    const small = /\.btn-sm\s*\{[^}]*?min-height:\s*(\d+px)/.exec(read('styles/buttons.css'))?.[1]
    expect(boxKey).toBeDefined()
    expect(small).toBe(boxKey)
  })
})
