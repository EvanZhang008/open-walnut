/**
 * Every router of the app gives its pathname as a string (web/src/contexts/RoutePathname.tsx).
 *
 * A component that only needs to know which page it is on reads RoutePathnameContext, so it draws
 * for a move to another page and not for a search word or `navigate('/')` on the same page (the
 * chat panels read the router's location and drew for each, 2026-12-17). The value comes from the
 * nearest provider, so a router with none above its children would hand them the pathname of the
 * router outside it: an app's own in-memory router (popout/AppOwnRouter.tsx) would read the
 * window's page.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const WEB = path.resolve('web/src')

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (/\.tsx$/.test(e.name) && !/\.test\./.test(e.name)) out.push(p)
  }
  return out
}

describe('the router\'s pathname', () => {
  it('is given by every router, right under it', () => {
    const routers: string[] = []
    for (const file of walk(WEB)) {
      const text = fs.readFileSync(file, 'utf-8')
      const rel = path.relative(WEB, file).split(path.sep).join('/')
      for (const m of text.matchAll(/<(BrowserRouter|MemoryRouter|HashRouter|RouterProvider)\b/g)) {
        // The tag's end: the first `>` outside every `{...}` of its props (a prop may hold an arrow function).
        let at = m.index! + m[0].length
        for (let depth = 0; at < text.length && !(text[at] === '>' && depth === 0); at++) {
          if (text[at] === '{') depth++
          else if (text[at] === '}') depth--
        }
        const selfClosed = text[at - 1] === '/'
        const next = selfClosed ? null : /^\s*(<\w+)?/.exec(text.slice(at + 1))
        routers.push(`${rel}: <${m[1]}> then ${selfClosed ? '(nothing)' : next?.[1] ?? '(text)'}`)
      }
    }
    expect(routers.sort(), 'a router whose first child is not <RoutePathname>: wrap what it shows in one').toEqual([
      'main.tsx: <BrowserRouter> then <RoutePathname',
      'popout/AppOwnRouter.tsx: <MemoryRouter> then <RoutePathname',
    ])
  })

  it('Home gives what is under it the pathname it holds, with the location it holds', () => {
    // A reader under Home reads the nearest provider: Home's held page, not the page on show.
    const held = fs.readFileSync(path.join(WEB, 'contexts/HeldRouteLocation.tsx'), 'utf-8')
    expect(held).toMatch(/<UNSAFE_LocationContext\.Provider value=\{next\.value\}>\s*<RoutePathnameContext\.Provider value=\{next\.value\.location\.pathname\}>/)
  })

  it('a sheet reads its page from it, and the location only where no provider is above', () => {
    const hook = fs.readFileSync(path.join(WEB, 'hooks/useFullscreen.tsx'), 'utf-8')
    expect(hook).toMatch(/use\(RoutePathnameContext\) \?\? use\(UNSAFE_LocationContext\)\.location\.pathname/)
    // Never on every render: only a sheet that asks for its page reads one.
    expect(hook).not.toMatch(/\buseLocation\(/)
    expect(hook).not.toMatch(/useContext\(RouteShownContext\)/)
  })
})
