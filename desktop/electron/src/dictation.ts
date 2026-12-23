/**
 * Dictation and the Claude sign-in, which the Swift helper does (native/helper): the page's
 * requests for them, the Dictation menu, and when the helper has the dictation key: while no
 * installed Walnut.app runs, and never in a test copy.
 */
import { app, ipcMain, type IpcMainInvokeEvent, type MenuItemConstructorOptions } from 'electron'
import path from 'node:path'
import { dictationState, menuAccelerator, type DictationState } from './dictation-state'
import { onInstalledApp } from './installed-app'
import { makeHelper, type Helper } from './native'
import { BACKGROUND, log, readState, saveState } from './shell-state'

export interface DictationDeps {
  /** Only the console's own page may ask. */
  fromConsole(e: IpcMainInvokeEvent): boolean
  /** The menu shows other choices or another key now. */
  menuChanged(): void
}

let helper: Helper | null = null
let port: number | null = null
let ours = false
let menuChanged = (): void => {}

/** The server the takes go to; null while none answers. */
export function setDictationPort(next: number | null): void {
  port = next
  helper?.tell('port', next)
}

function arm(on: boolean): void {
  if (on === ours) return
  ours = on
  helper?.tell('arm', { on })
  helper?.keep(on)
  menuChanged()
}

/** Asks the helper, and logs instead of throwing: the menu has nobody to tell. */
function tellFromMenu(op: string, body?: unknown): void {
  // The menu flips a checkmark by itself; the helper's answer or a refusal puts the right one back.
  helper?.ask(op, body).catch((err: Error) => { log('dictation_menu_failed', { op, error: err.message }); menuChanged() })
}

/** What the page gets: the preload turns `error` into the rejection the page of the Swift app gets. */
type Answer = { value: unknown } | { error: string }

export function startDictation(deps: DictationDeps): void {
  const answer = (channel: string, reply: (body: unknown) => Promise<unknown>): void => {
    ipcMain.handle(channel, async (e, body: unknown): Promise<Answer> => {
      if (!deps.fromConsole(e)) return { error: 'Only the Walnut console page may ask for this.' }
      if (!helper) return { error: 'This copy of Walnut has no dictation helper.' }
      try { return { value: await reply(body) } } catch (err) { return { error: (err as Error).message } }
    })
  }
  answer('walnutDictation', (body) => helper!.ask('dictation', body))
  answer('walnutClaudeSignIn', (body) => body === 'sign-in'
    ? helper!.ask('sign-in', undefined, 60_000)
    : Promise.reject(new Error('Sign-in opens only from the Walnut console page.')))
  if (process.platform !== 'darwin' || !app.isPackaged) return
  menuChanged = deps.menuChanged
  helper = makeHelper({
    command: path.join(process.resourcesPath, '..', 'Helpers', 'Walnut Dictation.app', 'Contents', 'MacOS', 'Walnut Dictation'),
    log,
    greeting: () => [{ op: 'port', body: port }, { op: 'arm', body: { on: ours } }],
    onEvent: (event, fields) => {
      if (event !== 'state') return
      const before = JSON.stringify(readState().dictation)
      const now = dictationState(fields)
      if (JSON.stringify(now) !== before) saveState({ dictation: now })
      menuChanged()
    },
  })
  app.on('quit', () => helper?.stop())
  onInstalledApp((running) => arm(!running && !BACKGROUND))
  // The first launch: the helper takes over the choices made in the installed app.
  if (!readState().dictation && !BACKGROUND) void helper.ask('state').catch(() => {})
}

/** The Dictation menu of the Mac app (setupMainMenu in desktop/main.swift); none where there is no helper. */
export function dictationMenu(): MenuItemConstructorOptions[] {
  if (!helper) return []
  const state = dictationState(readState().dictation)
  const choice = (label: string, name: keyof DictationState & string, enabled = true): MenuItemConstructorOptions => (
    { label, type: 'checkbox', checked: state[name] === true, enabled, click: (item) => tellFromMenu('choice', { name, on: item.checked }) })
  return [{ label: 'Dictation', submenu: [
    { label: 'Start Dictation', accelerator: menuAccelerator(state.chord), enabled: ours, click: () => tellFromMenu('toggle') },
    choice('Double-tap Fn to Dictate', 'doubleTapFn'),
    ...(ours ? [] : [{ label: 'The installed Walnut app has these keys while it is open', enabled: false }]),
    { type: 'separator' },
    choice('Insert into Active App', 'typeIntoApp'),
    choice('Copy to Clipboard', 'copyToClipboard'),
    choice('Polish Transcript (Local AI)', 'polish'),
  ] }, { type: 'separator' }]
}
