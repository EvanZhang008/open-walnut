/**
 * Whether the person is in a window (packages/browser-extension/src/person-in.ts).
 *
 * 2026-12-22, read in the user's Safari 27.3: `windows.get().focused` named Safari's main window
 * while Safari was not the front app, and a window made with `focused: false` behind the others
 * was that window from then on. Every guard of "never under the person's eyes" read it, so in
 * Safari no agent's tab was ever put in front of the agent window, and a picture never showed the
 * tab it was asked for. One function answers now, and in Safari it asks the front page too.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'

;(globalThis as any).chrome = { runtime: { getURL: (p: string) => `chrome-extension://walnut/${p}` } }
const { personIn, FOCUS_ASK_MS } = await import('../../../packages/browser-extension/src/person-in')
const { allSites } = await import('../../../packages/browser-extension/src/site-access')

const OWN = 'safari-web-extension://ABCD/'
type Says = unknown | Error
/** One window (7) and its front tab, as the browser tells it. `says`: the page's script; `script`: the scripting API's answer. */
function browser(o: { focused: boolean; front?: { id: number; url: string }; says?: Says; silent?: boolean; script?: Says; noQuery?: boolean }) {
  const sent: unknown[] = []
  const scripted: unknown[] = []
  return {
    sent,
    scripted,
    api: {
      windows: { get: async (id: number) => { if (id !== 7) throw new Error('No window'); return { focused: o.focused } } },
      tabs: {
        query: async () => { if (o.noQuery) throw new Error('no'); return o.front ? [{ ...o.front, active: true, windowId: 7 }] : [] },
        sendMessage: (...a: unknown[]) => { sent.push(a); return o.silent ? new Promise(() => {}) : o.says instanceof Error ? Promise.reject(o.says) : Promise.resolve(o.says) },
      },
      scripting: { executeScript: async (q: unknown) => { scripted.push(q); if (o.script instanceof Error) throw o.script; return o.script === undefined ? [] : [{ result: o.script }] } },
      runtime: { getURL: (p: string) => OWN + p },
    },
  }
}
const page = { id: 70, url: 'https://shop.example.com/cart' }
const NO_SCRIPT = new Error('Could not establish connection. Receiving end does not exist.')

describe('Chrome and Firefox: the window\'s focused flag is the answer', () => {
  it('focused: in it; not focused: not in it; no window: not in it; the page is never asked', async () => {
    const yes = browser({ focused: true, front: page, says: { ok: true, focus: false } })
    expect(await personIn(7, yes.api, false)).toBe(true)
    const no = browser({ focused: false, front: page, says: { ok: true, focus: true } })
    expect(await personIn(7, no.api, false)).toBe(false)
    expect(await personIn(8, yes.api, false)).toBe(false)
    expect(await personIn(undefined, yes.api, false)).toBe(false)
    expect([...yes.sent, ...no.sent, ...yes.scripted, ...no.scripted]).toEqual([])
  })
})

describe('Safari: the window\'s front page says whether the person is in it', () => {
  it('the window made behind the others, Safari not in front: focused, its page without focus: not in it', async () => {
    const b = browser({ focused: true, front: page, says: { ok: true, focus: false } })
    expect(await personIn(7, b.api, true)).toBe(false)
    // The top document alone: a frame without the focus answering first would say "away" for a person in the page.
    expect(b.sent).toEqual([[70, { type: 'agent-check' }, { frameId: 0 }]])
    expect(b.scripted).toEqual([])
  })

  it('the person is in the page: in it, whatever the flag says (it names one window only)', async () => {
    expect(await personIn(7, browser({ focused: true, front: page, says: { ok: true, focus: true } }).api, true)).toBe(true)
    expect(await personIn(7, browser({ focused: false, front: page, says: { ok: true, focus: true } }).api, true)).toBe(true)
    expect(await personIn(7, browser({ focused: false, front: page, says: { ok: true, focus: false } }).api, true)).toBe(false)
  })

  it('Walnut\'s own page in front: not in it, and nothing is asked', async () => {
    const b = browser({ focused: true, front: { id: 71, url: `${OWN}agent-window.html` } })
    expect(await personIn(7, b.api, true)).toBe(false)
    expect([...b.sent, ...b.scripted]).toEqual([])
  })

  it('a page with no script of ours yet (still loading) is asked through the scripting API, in its top frame', async () => {
    const away = browser({ focused: true, front: page, says: NO_SCRIPT, script: false })
    expect(await personIn(7, away.api, true)).toBe(false)
    expect(away.scripted).toHaveLength(1)
    expect((away.scripted[0] as { target: unknown }).target).toEqual({ tabId: 70, frameIds: [0] })
    expect(await personIn(7, browser({ focused: false, front: page, says: NO_SCRIPT, script: true }).api, true)).toBe(true)
    // A copy of the page script from before this change says nothing about focus.
    expect(await personIn(7, browser({ focused: true, front: page, says: { ok: true }, script: false }).api, true)).toBe(false)
  })

  it.each<[string, Parameters<typeof browser>[0]]>([
    ['a page that answers neither way (an error page)', { focused: true, front: page, says: NO_SCRIPT, script: new Error('Cannot access contents of the page') }],
    ['a page that answers nothing', { focused: true, front: page, says: undefined }],
    ['a blank tab', { focused: true, front: { id: 72, url: '' } }],
    ['a start page', { focused: true, front: { id: 73, url: 'favorites://' } }],
    ['no front tab', { focused: true }],
    ['a browser that does not list the tabs', { focused: true, front: page, noQuery: true }],
  ])('no page to ask, so the flag says it: %s', async (_name, o) => {
    expect(await personIn(7, browser(o).api, true)).toBe(true)
    expect(await personIn(7, browser({ ...o, focused: false }).api, true)).toBe(false)
  })

  it('a page that never answers holds the question two waits of FOCUS_ASK_MS at most, then the flag says it', async () => {
    vi.useFakeTimers()
    try {
      const b = browser({ focused: true, front: page, silent: true })
      b.api.scripting.executeScript = () => new Promise(() => {})
      const got = personIn(7, b.api, true)
      await vi.advanceTimersByTimeAsync(2 * FOCUS_ASK_MS + 10)
      expect(await got).toBe(true)
    } finally { vi.useRealTimers() }
  })
})

describe('every reader asks there', () => {
  const SRC = path.join(process.cwd(), 'packages/browser-extension/src')
  const files = fs.readdirSync(SRC).filter((f) => f.endsWith('.ts'))
  const code = (f: string) => fs.readFileSync(path.join(SRC, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

  it('no other file reads a window\'s focused flag', () => {
    // `focused: false` in a windows.create is a wish, not a read.
    const readers = files.filter((f) => /\??\.focused\b/.test(code(f)))
    expect(readers).toEqual(['person-in.ts'])
  })

  it('the page says whether it has the focus', () => {
    expect(code('content.ts')).toMatch(/case 'agent-check':.*focus: document\.hasFocus\(\)/)
  })

  it('which window was used last is read only where listed: Safari names one window, whoever is in it', () => {
    // A new reader that decides what an agent may do belongs in person-in.ts, or is refused in Safari as `take` is.
    const allowed: Record<string, string> = {
      'agent.ts': 'take in Chrome and Firefox: the tab the person is on is refused (Safari: extension-safari-take.test.ts)',
      'background.ts': 'the page the person fills from, on their own click or shortcut',
      'bg-vault.ts': 'the page the person\'s popup is over',
      'ext.ts': 'the type of the call',
      'grant-open.ts': 'where a page the person asked for opens (never the agent window)',
      'key-pop.ts': 'the page the person\'s shortcut is for',
      'unlock-words.ts': 'the page the person unlocks for',
    }
    const readers = files.filter((f) => /lastFocusedWindow|getLastFocused/.test(code(f)))
    expect(readers.sort()).toEqual(Object.keys(allowed).sort())
  })

  it('no other file asks the browser for access to every site by name', () => {
    const askers = files.filter((f) => /<all_urls>/.test(code(f)))
    expect(askers).toEqual(['site-access.ts'])
  })
})

describe('access to every site (site-access.ts)', () => {
  const api = (answers: Record<string, boolean | Error>) => ({
    permissions: { contains: async (q: { origins?: string[] }) => { const a = answers[q.origins![0]]; if (a instanceof Error) throw a; return a ?? false } },
  })

  it('Chrome and Firefox answer for the name, and are asked nothing else', async () => {
    expect(await allSites(api({ '<all_urls>': true }) as never, false)).toBe(true)
    expect(await allSites(api({ '<all_urls>': false, '*://*/*': true }) as never, false)).toBe(false)
  })

  it('Safari says no to the name and yes to the pattern for every web page: it has the access', async () => {
    expect(await allSites(api({ '<all_urls>': false, '*://*/*': true }) as never, true)).toBe(true)
    expect(await allSites(api({ '<all_urls>': true }) as never, true)).toBe(true)
  })

  it('neither, or a browser that refuses the question: no access', async () => {
    expect(await allSites(api({}) as never, true)).toBe(false)
    expect(await allSites(api({ '<all_urls>': new Error('no'), '*://*/*': new Error('no') }) as never, true)).toBe(false)
  })
})
