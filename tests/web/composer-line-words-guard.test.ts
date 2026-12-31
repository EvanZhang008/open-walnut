/**
 * A line that stands over a session's composer keeps its words inside it, however long a word is.
 *
 * Several of those lines show words the page did not write: a send that failed (the server's
 * reason, which may hold a path), an engine switch that was refused, why a pod's machine is away,
 * a microphone's error. With the browser's default wrapping a word with no place to break has one
 * way to go, out of the line: measured with a made-up word of 178 letters, the send error and the
 * pod's line ran 390 and 500 px past a 603 px column, and the engine switch's reason was drawn
 * under its own keys. Such a line breaks words anywhere (`overflow-wrap: anywhere`).
 *
 * What this reads: what stands between the composer's wrap (`session-panel-input`) and the
 * composer in SessionPanel.tsx, and the style rule of each line's words. Every line there is in
 * LINES, with the selector that draws its words, or with why its words cannot be long. A new line
 * is red until it is listed. What it cannot see: a line drawn inside one of the listed components
 * under another class, and the draft panels' own lines.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { scanCss, walk } from './css-scan'
import { blankComments } from '../helpers/source-literals'

const ROOT = join(__dirname, '..', '..')
const PANEL = 'web/src/components/sessions/SessionPanel.tsx'

/** Each line over the composer: the selector whose rule draws its words, or why they are never long. */
const LINES: Record<string, { words: string } | { fixed: string }> = {
  'div.text-xs': { words: '.session-panel-input > .text-xs' },
  EngineSwitchLine: { words: '.engine-switch-text' },
  PodWakingLine: { words: '.pod-waking-line' },
  'div.composer-prompt-warning': { words: '.composer-prompt-warning' },
  VoiceNotice: { words: '.composer-prompt-warning' },
  SessionBudgetStatus: { fixed: 'amounts and the words of the page' },
  MacAwayComposer: { fixed: 'the words of the page' },
  PendingCommentsTray: { fixed: 'rows that cut a quote to one line and show it whole in a title' },
}

/** What stands between the composer's wrap and the composer: components by name, plain elements as `tag.class`. */
export function linesOverComposer(source: string): string[] {
  const text = blankComments(source)
  const from = text.indexOf('<div className="session-panel-input"')
  const to = text.indexOf('<ChatInput', from)
  if (from < 0 || to < 0) return []
  const slice = text.slice(text.indexOf('>', from) + 1, to)
  const found = new Set<string>()
  for (const m of slice.matchAll(/<([A-Z]\w*)/g)) found.add(m[1])
  for (const m of slice.matchAll(/<([a-z]+) className="([\w-]+)/g)) found.add(`${m[1]}.${m[2]}`)
  return [...found]
}

/** The selectors, of those asked for, with a rule in these sheets that breaks words anywhere. */
export function breaksAnywhere(sheets: ReadonlyArray<{ file: string; css: string }>, asked: readonly string[]): Set<string> {
  const ok = new Set<string>()
  for (const { file, css } of sheets) {
    for (const d of scanCss(file, css)) {
      if (d.prop !== 'overflow-wrap' || d.value !== 'anywhere' || d.atRules.length) continue
      for (const s of d.selectors) if (asked.includes(s)) ok.add(s)
    }
  }
  return ok
}

describe('a line over the composer keeps its words inside it', () => {
  it('reads the lines of a made-up panel and the rules of made-up sheets', () => {
    const panel = `
      <div className="session-panel-input" ref={wrap}>
        {/* <Ghost /> is only named in a comment */}
        {failed && <div className="made-up-error">{failed}</div>}
        <MadeUpLine taskId={id} />
        <ChatInput />
        <AfterComposer />
      </div>`
    expect(linesOverComposer(panel)).toEqual(['MadeUpLine', 'div.made-up-error'])
    const sheets = [{ file: 'a.css', css: '.made-up-error { color: red; overflow-wrap: anywhere; }\n.made-up-line { overflow-wrap: break-word; }\n@media (max-width: 500px) { .made-up-narrow { overflow-wrap: anywhere; } }' }]
    expect([...breaksAnywhere(sheets, ['.made-up-error', '.made-up-line', '.made-up-narrow'])]).toEqual(['.made-up-error'])
  })

  it('every line over the session composer is listed', () => {
    const lines = linesOverComposer(readFileSync(join(ROOT, PANEL), 'utf8'))
    expect(lines.length).toBeGreaterThan(5)
    expect(lines.filter((l) => !(l in LINES)), `a line over the composer in ${PANEL} that this guard does not know: list it in LINES with the selector of its words, which needs overflow-wrap: anywhere, or with why its words are never long`).toEqual([])
    expect(Object.keys(LINES).filter((l) => !lines.includes(l)), 'a line listed here that is no longer over the composer: take it out of LINES').toEqual([])
  })

  it('the words of each such line break anywhere', () => {
    const asked = [...new Set(Object.values(LINES).flatMap((l) => ('words' in l ? [l.words] : [])))]
    const sheets = walk(join(ROOT, 'web', 'src'), ['.css']).map((f) => ({ file: relative(ROOT, f), css: readFileSync(f, 'utf8') }))
    expect(sheets.length).toBeGreaterThan(200)
    const ok = breaksAnywhere(sheets, asked)
    expect(asked.filter((s) => !ok.has(s)), 'these lines over the composer let a long word leave them: give the rule overflow-wrap: anywhere').toEqual([])
  })
})
