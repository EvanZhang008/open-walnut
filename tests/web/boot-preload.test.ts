/**
 * index.html asks for the console's chunks in the round after itself (web/boot-preload.ts): a
 * cold start walked four serial rounds (index.html, entry, main, App), each waiting on a server
 * that answers static files on its API's event loop.
 */
import { describe, it, expect } from 'vitest'
import { consolePreloads, consoleStylePreloads, preloadScript } from '../../web/boot-preload'

const chunk = (fileName: string, facade: string | null, imports: string[], isEntry = false) =>
  ({ type: 'chunk', fileName, facadeModuleId: facade, imports, isEntry }) as const

const BUNDLE = {
  'assets/index-e.js': chunk('assets/index-e.js', '/repo/web/src/boot.ts', [], true),
  'assets/main-m.js': chunk('assets/main-m.js', '/repo/web/src/main.tsx', ['assets/react-r.js', 'assets/index-e.js']),
  'assets/App-a.js': { ...chunk('assets/App-a.js', '/repo/web/src/App.tsx', ['assets/react-r.js', 'assets/shell-s.js']), viteMetadata: { importedCss: new Set(['assets/App-a.css']) } },
  'assets/react-r.js': chunk('assets/react-r.js', null, []),
  'assets/shell-s.js': chunk('assets/shell-s.js', null, ['assets/react-r.js']),
  'assets/Mail-x.js': chunk('assets/Mail-x.js', '/repo/web/src/apps/mail/MailApp.tsx', []),
  'assets/App-a.css': { type: 'asset', fileName: 'assets/App-a.css' },
}

describe('consolePreloads', () => {
  it('main, App and every chunk they import statically, once each, never the entry or a lazy chunk', () => {
    expect(consolePreloads(BUNDLE as never)).toEqual(['assets/main-m.js', 'assets/react-r.js', 'assets/App-a.js', 'assets/shell-s.js'])
  })

  it('their stylesheets are fetched in the same round, in order, never applied by the preload', () => {
    expect(consoleStylePreloads(BUNDLE as never, consolePreloads(BUNDLE as never))).toEqual(['assets/App-a.css'])
  })

  it('the links are written only off a pop-out window, with the credentials of Vite\'s own links', () => {
    const html = preloadScript(['assets/main-m.js'], ['assets/App-a.css'])
    expect(html).toContain(`location.pathname === '/popout'`)
    expect(html).toContain(`["/assets/main-m.js"].forEach(function (href) { ask('modulepreload', href); })`)
    expect(html).toContain(`["/assets/App-a.css"].forEach(function (href) { ask('preload', href); })`)
    expect(html).toContain(`if (rel === 'preload') l.as = 'style';`)
    expect(html).toContain(`l.crossOrigin = ''`)
  })
})
