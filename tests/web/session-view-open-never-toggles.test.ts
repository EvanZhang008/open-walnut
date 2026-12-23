/**
 * A request to open one of a session panel's views (a link to one of its task's threads, the menu's
 * turn-on, an App a plugin opens, the Code view) opens it through `showView`, never through the
 * tab's toggle behind an "is it open already" check of `activeView`.
 *
 * 2026-12-16, a walk on the deployed build: a link to another task's thread opened that task's chat
 * and no card in 2 of 6 rounds. The column's place had kept its Threads view from an earlier visit,
 * so `activeView` read 'threads' when the column mounted: the link's ask was taken as answered, and
 * the guard that closes a view out of full screen then closed it. A kept view is not on screen until
 * the panel is full screen; `showView` claims full screen for it (SessionPanel.tsx). The browser
 * spec tests/e2e/browser/thread-id-links.spec.ts walks that case.
 *
 * The class is every open of a view gated on `activeView` alone: `if (activeView !== 'x')
 * toggleView('x')`, or `if (activeView === 'x') return;` before a `toggleView('x')`. Each is found
 * in every web source, so a new one fails here; `showView`'s own body is the one place that may.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const root = path.join(__dirname, '../../web/src')
const PANEL = path.join(root, 'components/sessions/SessionPanel.tsx')

function sources(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) sources(p, out)
    else if (/\.tsx?$/.test(e.name)) out.push(p)
  }
  return out
}

/** The source without `showView`'s own body: the one place that opens by checking `activeView`. */
function withoutShowView(src: string): string {
  const at = src.indexOf('const showView = useLeanCallback(')
  if (at < 0) return src
  const end = src.indexOf('\n  }, [', at)
  return src.slice(0, at) + src.slice(end)
}

/** Each open gated on `activeView` alone, as "file: line". */
function gatedOpens(file: string): string[] {
  const src = withoutShowView(fs.readFileSync(file, 'utf8'))
  const hits: string[] = []
  const lineOf = (i: number) => src.slice(0, i).split('\n').length
  const rel = path.relative(root, file)
  for (const m of src.matchAll(/activeView\s*!==\s*'(\w+)'\s*\)\s*\{?\s*toggleView\(\s*'\1'\s*\)/g)) hits.push(`${rel}:${lineOf(m.index!)}`)
  // The early return with or without braces; what follows it, up to the next callback or effect.
  for (const m of src.matchAll(/activeView\s*===\s*'(\w+)'\s*\)\s*(?:\{\s*return;?\s*\}|return;)(?=([\s\S]{0,400}))/g)) {
    const rest = m[2]!.split(/use(?:Lean)?Callback\(|useEffect\(|useLayoutEffect\(/)[0]!
    if (new RegExp(`toggleView\\(\\s*'${m[1]}'\\s*\\)`).test(rest)) hits.push(`${rel}:${lineOf(m.index!)}`)
  }
  return hits
}

describe('a view opened on request is shown, never only toggled', () => {
  it('a view closed by its own tab stays full screen; only the pane\'s Close after Show all gives the column back', () => {
    const src = fs.readFileSync(PANEL, 'utf8')
    const body = (name: string) => { const at = src.indexOf(`const ${name} = use`); return src.slice(at, src.indexOf('\n  }, [', at)) }
    expect(body('toggleView')).not.toMatch(/exitFullscreen/)
    expect(body('closeThreadsPane')).toMatch(/if \(fromColumn\) exitFullscreen\(\)/)
    expect(src).toMatch(/onClose: closeThreadsPane \}/)
  })

  it('no web source opens a view behind an activeView check of its own', () => {
    const hits = sources(root).flatMap(gatedOpens)
    expect(hits, 'open it with showView (SessionPanel.tsx): a view kept from an earlier visit reads as open and is not on screen').toEqual([])
  })

  it('the session panel opens its views through showView, and a link to its threads does too', () => {
    const src = fs.readFileSync(PANEL, 'utf8')
    expect(src).toContain('const showView = useLeanCallback(')
    // The link's ask (session-threads-model.ts takeThreadsViewAsk) is answered by showing the view.
    const ask = src.slice(src.indexOf('takeThreadsViewAsk(sessionTask?.id)'), src.indexOf('takeThreadsViewAsk(sessionTask?.id)') + 400)
    expect(ask).toContain('showThreadsView()')
    expect(ask).not.toMatch(/activeView === 'threads'/)
  })

  it('finds the gated open it guards against', () => {
    const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gated-open-')), 'panel.tsx')
    try {
      fs.writeFileSync(tmp, [
        "if (activeView !== 'threads') toggleView('threads');",
        "if (activeView === 'app') return;", 'appFocus = true;', "toggleView('app');",
        "if (activeView === 'code') { return; }", "toggleView('code');",
        // Another callback's toggle after an early return is not that return's open.
        "if (activeView === 'web') return;", '});', "const other = useCallback(() => toggleView('web'));",
      ].join('\n'))
      expect(gatedOpens(tmp)).toHaveLength(3)
    } finally {
      fs.rmSync(path.dirname(tmp), { recursive: true, force: true })
    }
  })
})
