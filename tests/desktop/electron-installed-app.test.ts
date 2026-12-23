/**
 * Whose the system-wide keys are (desktop/electron/src/installed-app.ts): the installed Walnut.app
 * counts as running until a source says it does not, and everyone who asked hears each change once.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { isPackaged: false, getPath: () => '/nonexistent' }, systemPreferences: {} }))
vi.mock('../../desktop/electron/src/shell-state', () => ({ log: () => {} }))

afterEach(() => vi.resetModules())
const load = () => import('../../desktop/electron/src/installed-app')

describe('the installed app', () => {
  it('counts as running until a source says otherwise: no key is taken on a guess', async () => {
    const { onInstalledApp } = await load()
    const heard: boolean[] = []
    onInstalledApp((running) => heard.push(running))
    expect(heard).toEqual([true])
  })

  it('tells each change once, and a late listener what is so now', async () => {
    const { onInstalledApp, setInstalledAppSource } = await load()
    const early: boolean[] = []
    const late: boolean[] = []
    let tell = (_running: boolean): void => {}
    onInstalledApp((running) => early.push(running))
    setInstalledAppSource((t) => { tell = t; t(false) })
    tell(false)
    onInstalledApp((running) => late.push(running))
    tell(true)
    expect(early).toEqual([true, false, true])
    expect(late).toEqual([false, true])
  })

  it('a replaced source is not heard any more', async () => {
    const { onInstalledApp, setInstalledAppSource } = await load()
    const heard: boolean[] = []
    let old = (_running: boolean): void => {}
    onInstalledApp((running) => heard.push(running))
    setInstalledAppSource((t) => { old = t })
    setInstalledAppSource((t) => t(true))
    old(false)
    expect(heard).toEqual([true])
  })
})
