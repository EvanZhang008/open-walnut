/**
 * index.html asks for the console's chunks in the round after itself (web/boot-preload.ts): a
 * cold start walked four serial rounds (index.html, entry, main, App), each waiting on a server
 * that answers static files on its API's event loop.
 */
import { describe, it, expect } from 'vitest'
import { consolePreloads, inIndexHtml, preloadScript } from '../../web/boot-preload'

const ROOT = '/repo/web'
const chunk = (fileName: string, modules: string[], imports: string[], o: { facade?: boolean; isEntry?: boolean; css?: string[] } = {}) =>
  ({ type: 'chunk', fileName, facadeModuleId: o.facade === false ? null : modules[0] ? `${ROOT}/${modules[0]}` : null, moduleIds: modules.map((m) => `${ROOT}/${m}`), imports, isEntry: !!o.isEntry, viteMetadata: { importedCss: new Set(o.css ?? []) } })

/** As Vite's bundle reads before vite:css-post drops the JS of a chunk that only imports stylesheets. */
const BUNDLE = {
  'assets/index-e.js': chunk('assets/index-e.js', ['src/boot.ts'], ['assets/boot-dep.js'], { isEntry: true }),
  'assets/boot-dep.js': chunk('assets/boot-dep.js', ['src/utils/log.ts'], []),
  // main.tsx in a chunk it shares with what App imports from it: not its facade.
  'assets/main-m.js': chunk('assets/main-m.js', ['src/shared.ts', 'src/main.tsx'], ['assets/react-r.js', 'assets/index-e.js'], { facade: false, css: ['assets/main-m.css'] }),
  'assets/App-a.js': chunk('assets/App-a.js', ['src/App.tsx'], ['assets/main-m.js', 'assets/shell-s.js'], { css: ['assets/App-a.css'] }),
  'assets/loader-l.js': chunk('assets/loader-l.js', ['src/plugins/loader.ts'], ['assets/react-r.js']),
  'assets/global-styles-g.js': chunk('assets/global-styles-g.js', ['src/styles/global-styles.ts'], [], { css: ['assets/global-styles-g.css'] }),
  'assets/react-r.js': chunk('assets/react-r.js', ['node_modules/react/index.js'], []),
  'assets/shell-s.js': chunk('assets/shell-s.js', ['src/shell.tsx'], ['assets/react-r.js']),
  'assets/Mail-x.js': chunk('assets/Mail-x.js', ['src/apps/mail/MailApp.tsx'], []),
  'assets/App-a.css': { type: 'asset', fileName: 'assets/App-a.css' },
  'assets/main-m.css': { type: 'asset', fileName: 'assets/main-m.css' },
  'assets/global-styles-g.css': { type: 'asset', fileName: 'assets/global-styles-g.css' },
}
const FINAL = Object.fromEntries(Object.entries(BUNDLE).filter(([f]) => f !== 'assets/global-styles-g.js'))

describe('consolePreloads', () => {
  it('each entry by the module it holds, every chunk they import statically, once each, never the entry\'s own or a lazy chunk', () => {
    const p = consolePreloads(BUNDLE as never, ROOT)
    expect(p.files).toEqual(['assets/main-m.js', 'assets/react-r.js', 'assets/App-a.js', 'assets/shell-s.js', 'assets/loader-l.js', 'assets/global-styles-g.js'])
  })

  it('their stylesheets in the same round, the global ones too, and only files the final build still has', () => {
    const p = inIndexHtml(consolePreloads(BUNDLE as never, ROOT), FINAL as never)
    expect(p.styles).toEqual(['assets/main-m.css', 'assets/App-a.css', 'assets/global-styles-g.css'])
    expect(p.files).not.toContain('assets/global-styles-g.js')
  })

  it('a build where an entry is missing fails, naming it', () => {
    const { ['assets/loader-l.js']: _gone, ...rest } = BUNDLE
    expect(() => consolePreloads(rest as never, ROOT)).toThrow(/src\/plugins\/loader\.ts/)
  })

  it('the links are written only off a pop-out window, under the base, with the credentials of Vite\'s own links', () => {
    const html = preloadScript({ files: ['assets/main-m.js'], styles: ['assets/App-a.css'] }, '/')
    expect(html).toContain(`location.pathname === '/popout'`)
    expect(html).toContain(`["/assets/main-m.js"].forEach(function (href) { ask('modulepreload', href); })`)
    expect(html).toContain(`["/assets/App-a.css"].forEach(function (href) { ask('preload', href); })`)
    expect(html).toContain(`if (rel === 'preload') l.as = 'style';`)
    expect(html).toContain(`l.crossOrigin = ''`)
    expect(html).toContain('setResourceTimingBufferSize(1500)')
    expect(html).toMatch(/\(function \(\) \{[\s\S]*var ask[\s\S]*\}\)\(\);/)
  })
})
