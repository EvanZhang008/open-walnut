/**
 * Words are never set smaller than the type scale's smallest step (standard.md, tokens, "Type":
 * `--font-size-xs`, 11 px).
 *
 * 2026-12-23, the UI audit: 29 rules set a size under 11 px. Most drew a mark (a state dot, a
 * pencil, one letter in a disc), where the size is the mark's own. Six set words: the mic
 * history's engine tag (9.5 px), the label before a copyable id (9 px), the folder picker's key
 * hint (9 px at half strength), the dock's phase word (9 px), a pull request card's "Required"
 * (9.5 px) and a chat's subtask count (an inline 10). Those read at 11 px now, and four rules no
 * component draws are gone.
 *
 * This reads every stylesheet of web/src and of the plugins and fails when a rule sets a px size
 * under 11 and is not listed below with what mark it draws, or a listed one is gone. It also fails
 * on an inline `fontSize` under 11 in a .tsx or .ts. The list only shrinks.
 *
 * What it cannot see: a size in em, rem or percent, and a size a script computes.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { scanCss, walk, type Decl } from './css-scan'
import { WEB_SRC, pluginStyles, PLUGIN_SRCS } from './ui-standard-scan'

const MIN = 11

/** The px size a declaration sets, if it sets one by a px literal. */
export function pxSize(d: Pick<Decl, 'prop' | 'value'>): number | undefined {
  if (d.prop === 'font-size') {
    const m = /^(\d+(?:\.\d+)?)px\b/.exec(d.value.trim())
    return m ? Number(m[1]) : undefined
  }
  if (d.prop === 'font') {
    // The shorthand's size is the first length, before an optional "/line-height".
    const m = /(?:^|\s)(\d+(?:\.\d+)?)px(?=\s*\/|\s|$)/.exec(d.value)
    return m ? Number(m[1]) : undefined
  }
  return undefined
}

/** A mark drawn under 11 px: file, then the rule's selectors, then what it draws. */
const MARKS: Record<string, Record<string, string>> = {
  'styles/globals.css': {
    '.sync-indicator': 'one letter in a 16 px disc: where a task syncs to',
    '.team-tab-dot-pending': 'a state mark',
    '.wf-task-dot-pending': 'a state mark',
    '.wf-stage-icon': 'a mark in a 14 px disc',
    '.wf-modal-live': 'the dot of a live run',
    '.todo-pinned-sublabel-icon': 'an icon before a heading',
    '.task-group-chip-grip': 'a grip',
    '.sps-host-tab-raw': 'a pencil beside a host name',
    '.model-picker-live-dot': 'the dot of a live list',
    '.draft-ai-badge': 'the star of a pick the AI made',
  },
  'styles/pr-pill.css': {
    '.phone-topbar .phone-bar-slot .pr-pill.is-compact .pr-pill-mark': 'a state mark in a 13 px dot',
  },
  'styles/attachments.css': {
    '.file-glyph-label': 'a file type\'s letters inside its drawn glyph',
  },
  'styles/sidebar-status-items.css': {
    '.status-ring text': 'a number drawn inside a ring (svg)',
  },
  'styles/topics.css': {
    '.topic-avatar-bot': 'a gear on an avatar',
  },
  'styles/thread-map.css': {
    '.thread-map-mark--more': 'a count inside a map mark',
  },
  'components/notes/notes-editor.css': {
    '.notes-cmdk-badge-glyph': 'a glyph in a badge',
  },
  'popout/ext-panel.css': {
    '.ext-chip-fav': 'one letter in a 14 px box: a site\'s mark',
  },
  // Words, not converted: both stand in Mail's 204 px folder column, which is measured to the pixel
  // (tests/e2e/browser/mail-sidebar-round3.spec.ts; the first carries a `size:` mark with its numbers).
  'apps/mail/mail.css': {
    '.mail-tail-row': 'words, measured: the sentence clips at 11 px (SIZE_MARKS in ui-standard-ratchet)',
    ".mail-mailbox[data-unread-only='1'] .mail-mailbox-name::after": 'words ("unread only"), in the measured folder column: not converted yet',
  },
}

const under = (sheets: [string, string][]): string[] => {
  const out = new Set<string>()
  for (const [file, text] of sheets) {
    const rel = path.relative(WEB_SRC, file).split(path.sep).join('/')
    for (const d of scanCss(rel, text)) {
      const px = pxSize(d)
      if (px !== undefined && px > 0 && px < MIN) out.add(`${rel} :: ${d.selectors.join(', ')}`)
    }
  }
  return [...out].sort()
}

describe('words are never smaller than the type scale', () => {
  it('reads a size from font-size and from the font shorthand', () => {
    expect(pxSize({ prop: 'font-size', value: '9.5px' })).toBe(9.5)
    expect(pxSize({ prop: 'font-size', value: 'var(--font-size-xs)' })).toBeUndefined()
    expect(pxSize({ prop: 'font-size', value: '0.8em' })).toBeUndefined()
    expect(pxSize({ prop: 'font', value: '500 9px/18px var(--font-sans)' })).toBe(9)
    expect(pxSize({ prop: 'font', value: '12.5px/18px ui-monospace, monospace' })).toBe(12.5)
    expect(pxSize({ prop: 'font', value: 'inherit' })).toBeUndefined()
    expect(under([[path.join(WEB_SRC, 'a.css'), '.x-tag { font-size: 9px; } .x-ok { font: 600 11px/1 sans-serif; } @media (max-width: 9px) { .x-dot { font: 8px/1 sans-serif; } }']]))
      .toEqual(['a.css :: .x-dot', 'a.css :: .x-tag'])
  })

  it('a rule under 11 px draws a listed mark, and every listed mark is still there', () => {
    const sheets: [string, string][] = [
      ...walk(WEB_SRC, ['.css']).sort().map((f) => [f, fs.readFileSync(f, 'utf8')] as [string, string]),
      ...pluginStyles(),
    ]
    const listed = Object.entries(MARKS).flatMap(([file, rules]) => Object.keys(rules).map((sel) => `${file} :: ${sel}`)).sort()
    expect(under(sheets), 'words read at --font-size-xs (11 px) or more; a mark under it is listed in MARKS with what it draws, and a rule that is gone leaves the list').toEqual(listed)
  })

  it('no inline style sets words under 11 px', () => {
    const found: string[] = []
    for (const file of [...walk(WEB_SRC, ['.tsx', '.ts']), ...PLUGIN_SRCS.flatMap((dir) => walk(dir, ['.tsx', '.ts']))]) {
      if (/\.test\.tsx?$/.test(file)) continue
      const src = fs.readFileSync(file, 'utf8')
      if (!src.includes('fontSize')) continue
      for (const m of src.matchAll(/fontSize:\s*(?:(\d+(?:\.\d+)?)(?![\w.])|['"`](\d+(?:\.\d+)?)px['"`])/g)) {
        const px = Number(m[1] ?? m[2])
        if (px > 0 && px < MIN) found.push(`${path.relative(WEB_SRC, file).split(path.sep).join('/')}: fontSize ${px}`)
      }
    }
    expect(found, 'use var(--font-size-xs) or a larger step').toEqual([])
  })
})
