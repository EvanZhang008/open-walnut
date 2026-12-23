/**
 * The plain rules of the Mac app on Chromium beside its window's own (electron-policy.test.ts):
 * `open-walnut://` links (the cases of app-link-tests.swift), where the quick bar's panel sits, and
 * when the installed Walnut.app counts as running.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { parseOpenLinkFragment } from '../../src/core/plugin-install-link.js'
import { parseOpenTargetLink } from '../../src/core/open-target-link.js'
import { acceptsLink, linkScript, LinkQueue } from '../../desktop/electron/src/app-link.js'
import { openLinkOf, panelMode, panelRect } from '../../desktop/electron/src/quickbar-rules.js'

const ELECTRON = path.resolve(__dirname, '../../desktop/electron')
const INSTALL = 'open-walnut://install-plugin?url=https%3A%2F%2Fexample.com%2Fa.git&ref=v1'

describe('open-walnut links', () => {
  it('takes only a link of its own scheme, and no longer than a link we make', () => {
    for (const url of [INSTALL, 'OPEN-WALNUT://open?to=/tasks/a', 'open-walnut:install-plugin?spec=x']) expect(acceptsLink(url), url).toBe(true)
    for (const url of ['https://example.com', 'open-walnuts://open', 'open-walnut', '', 'javascript:alert(1)', `open-walnut://open?to=/${'a'.repeat(5000)}`, 'open-walnut://open?to=\ud800']) expect(acceptsLink(url), url.slice(0, 40)).toBe(false)
  })

  it('gives the link to the page as text, never as code', () => {
    const took: string[] = []
    const odd = `open-walnut://open?to=/a'"\\\n\`\${1}</script>`
    const window = { __walnutDesktop: { openLink: (l: string) => { took.push(l); return l === odd } }, location: { hash: '' } }
    expect(vm.runInNewContext(linkScript(odd), { window })).toBe('taken')
    expect(vm.runInNewContext(linkScript(INSTALL), { window })).toBe('refused')
    expect(took).toEqual([odd, INSTALL])
    expect(window.location.hash).toBe('')
  })

  it('leaves it in the address of a page that has no such call, where the console reads it', () => {
    const window = { location: { hash: '' } }
    expect(vm.runInNewContext(linkScript(INSTALL), { window })).toBe('fragment')
    expect(parseOpenLinkFragment(window.location.hash)).toBe(INSTALL)
  })

  it('keeps links until a page has loaded, in order, and again while the next one loads', async () => {
    const ran: string[] = []
    const queue = new LinkQueue(async (script) => { ran.push(/openLink\("([^"]+)"\)/.exec(script)![1]!); return 'taken' }, () => {})
    expect(queue.add('https://example.com')).toBe(false)
    queue.add('open-walnut://open?to=/1')
    queue.add('open-walnut://open?to=/2')
    expect(ran).toEqual([])
    queue.pageLoaded()
    expect(ran).toEqual(['open-walnut://open?to=/1', 'open-walnut://open?to=/2'])
    queue.pageLeft()
    queue.add('open-walnut://open?to=/3')
    expect(ran).toHaveLength(2)
    queue.pageLoaded()
    queue.pageLoaded()
    expect(ran).toHaveLength(3)
  })

  it('does not claim the scheme while it is tried beside the installed app', () => {
    const read = (f: string) => fs.readFileSync(path.join(ELECTRON, f), 'utf8')
    expect(JSON.parse(read('src/flavor.json'))).toEqual({ replacesInstalledApp: false })
    // Both places read the one switch.
    expect(read('package-mac.mjs')).toMatch(/replacesInstalledApp \? \{ protocols/)
    expect(read('src/main.ts').match(/.*setAsDefaultProtocolClient.*/g)).toEqual([expect.stringContaining('if (REPLACES_INSTALLED_APP && app.isPackaged && !BACKGROUND)')])
  })
})

describe('the quick bar panel', () => {
  const area = { x: 100, y: 25, width: 1440, height: 900 }

  it('opens in the upper middle of the screen, and keeps its top as it grows', () => {
    const at = panelRect('bar', 72, area)
    expect(at).toEqual({ x: 480, y: 187, width: 680, height: 72 })
    expect(panelRect('bar', 400, area, { x: 480, y: 187 })).toEqual({ ...at, height: 400 })
    expect(panelRect('bar', 5000, area).height).toBe(630)
    expect(panelRect('bar', 0, area).height).toBe(56)
    expect(panelRect('bar', 'tall', area).height).toBe(72)
  })

  it('puts the receipts in the bottom left corner', () => {
    expect(panelRect('receipts', 120, area)).toEqual({ x: 116, y: 789, width: 360, height: 120 })
    const tall = panelRect('receipts', 5000, area)
    expect(tall.y + tall.height).toBe(909)
    expect(tall.height).toBe(720)
  })

  it('reads a mode it does not know as hidden', () => {
    expect(['bar', 'receipts', 'hidden', 'other', undefined].map(panelMode)).toEqual(['bar', 'receipts', 'hidden', 'hidden', 'hidden'])
  })

  it('opens what the page names: a path first, else the task', () => {
    const target = (msg: Record<string, unknown>) => { const link = openLinkOf(msg); return link && parseOpenTargetLink(link) }
    expect(target({ taskId: 'mc-1' })).toBe('/tasks/mc-1')
    expect(target({ to: '/notes?path=a%2Fb%20%26%20c.md', taskId: 'mc-1' })).toBe('/notes?path=a%2Fb%20%26%20c.md')
    expect(target({ to: 'https://example.com', taskId: 'mc-1' })).toBe('/tasks/mc-1')
    expect(target({ to: 'https://example.com' })).toBeNull()
  })
})

describe('whether the installed app runs', () => {
  beforeEach(() => { vi.resetModules() })
  const load = () => import('../../desktop/electron/src/installed-app.js')

  it('counts as running until something says otherwise', async () => {
    const { onInstalledApp, setInstalledAppSource } = await load()
    const heard: boolean[] = []
    onInstalledApp((r) => heard.push(r))
    expect(heard).toEqual([true])
    let report = (_: boolean): void => {}
    setInstalledAppSource((r) => { report = r })
    expect(heard).toEqual([true])
    report(false); report(false); report(true)
    expect(heard).toEqual([true, false, true])
  })

  it('tells one that asks later the state now, and hears only the last source', async () => {
    const { onInstalledApp, setInstalledAppSource } = await load()
    let old = (_: boolean): void => {}
    setInstalledAppSource((r) => { old = r })
    setInstalledAppSource((r) => r(false))
    old(true)
    const heard: boolean[] = []
    const stop = onInstalledApp((r) => heard.push(r))
    stop()
    setInstalledAppSource((r) => r(true))
    expect(heard).toEqual([false])
  })
})
