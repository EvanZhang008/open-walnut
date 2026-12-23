/**
 * What the app that takes the installed Walnut.app's place does around its server, in one piece for
 * main.ts: the setup, the server, the app's update, the `walnut` command, and the screens and menu
 * items of each. main.ts makes it only while flavor.ts says so; the version tried beside the
 * installed app has none of this, and only waits for a server that runs.
 */
import { app, dialog, shell, type BrowserWindow, type IpcMainInvokeEvent, type MenuItemConstructorOptions, type WebContents } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { log, PORTS } from '../shell-state'
import { startCore } from './core'
import { ServerKeeper } from './keeper'
import { StartScreen, type StartButton, type StartState } from './screen'
import { WalnutSetup } from './setup'
import { SetupStore } from './store'
import { startUpdate } from './update'

export interface InstalledDeps {
  main(): BrowserWindow | null
  /** The window the person is at. */
  front(): BrowserWindow | null
  /** Every window that shows a page of the console. */
  consoleWindows(): BrowserWindow[]
  /** Puts the main window on screen, as its first page does. */
  reveal(win: BrowserWindow): void
  bringForward(win: BrowserWindow): void
  /** The console moved to another port while no load was waiting for it. */
  reopen(): void
  portChanged(port: number | null): void
  fromConsole(e: IpcMainInvokeEvent): boolean
  unsaved(wc: WebContents, scope: 'leave'): Promise<boolean | 'stuck'>
  menuChanged(): void
  /** Ends the app with no more questions: the page has asked them. */
  quitNow(): void
}

export interface Installed {
  /** This version shows a window, or was quit before it did. */
  started(): void
  /** A new main window. */
  window(win: BrowserWindow): void
  /** Resolves with the port once a server answers; until then the window says what goes on. */
  server(): Promise<number>
  readonly port: number | null
  /** The console's page is in the window: the screen over it goes. */
  shown(): void
  pageLoaded(wc: WebContents, isMain: boolean): void
  menu(): { update: MenuItemConstructorOptions[]; setup: MenuItemConstructorOptions[] }
  /** The app is being swapped by its own `--desktop-update-bridge`, after the page asked its questions. */
  beingUpdated(): boolean
}

export function startInstalled(deps: InstalledDeps): Installed {
  const store = new SetupStore(app.getPath('userData'))
  let screen: StartScreen | null = null
  /** What the screen says, also while no window is there to show it; null: the console is on. */
  let says: StartState | null = null
  let shownPort: number | null = null
  let waiters: Array<(port: number) => void> = []
  let commandChecked = false

  const show = (state: StartState): void => { says = state; screen?.show(state) }
  const hide = (): void => { says = null; screen?.hide() }

  const core = startCore({
    installStep: ({ status, fraction }) => {
      if (says?.kind !== 'progress' || !says.title) return
      const percent = fraction === null ? null : Math.round(fraction * 100)
      show({ ...says, words: percent === null ? status : `${status} ${percent}%`, percent })
    },
    updateState: (state) => update.changed(state),
    quitForUpdate: (seconds) => void keeper.stopForUpdate(seconds * 1000).finally(deps.quitNow),
  })
  const logged = (what: string) => (err: Error): void => log(what, { error: err.message })
  const keeper = new ServerKeeper({
    core, store, ports: PORTS, log,
    waiting: (words, retry) => { deps.portChanged(keeper.port); show({ kind: 'progress', words, retry }) },
    failed: (words) => { deps.portChanged(null); show({ kind: 'failed', words }) },
    open: (port) => {
      deps.portChanged(port)
      const hear = waiters
      waiters = []
      if (hear.length) for (const tell of hear) tell(port)
      // Its server is back under a page that never left: the page connects again by itself.
      else if (port === shownPort) hide()
      else deps.reopen()
    },
    listens: (kept) => void setup.updateBeside(kept).catch(logged('runtime_update_failed')),
    served: (kept) => void setup.removeOldCheckout(kept).catch(logged('app_built_checkout_not_removed')),
  })
  const setup = new WalnutSetup({
    core, store, keeper, ports: PORTS, userHome: app.getPath('home'), log,
    screens: {
      choose: () => show({ kind: 'choose' }),
      installing: (words, detail, existing) => show({ kind: 'progress', title: 'Welcome to Walnut', words, detail, existing }),
      waiting: (words) => show({ kind: 'progress', words }),
      failed: (words, details) => show({ kind: 'failed', words, details: details?.trim() ? details.slice(-4000) : undefined, log: store.installLog }),
      pickFolder: async (start) => {
        const win = deps.main()
        if (!win) return null
        const r = await dialog.showOpenDialog(win, {
          message: 'Select your .open-walnut directory, or a built open-walnut dev checkout', buttonLabel: 'Use This Folder',
          defaultPath: start, properties: ['openDirectory', 'showHiddenFiles'],
        })
        return r.canceled ? null : r.filePaths[0] ?? null
      },
      setUpHere: async () => {
        const win = deps.main()
        if (!win) return false
        const r = await dialog.showMessageBox(win, {
          message: 'No Walnut Here Yet', buttons: ['Set Up Now', 'Cancel'], defaultId: 0, cancelId: 1,
          detail: 'This folder has no Walnut data and is not a built checkout. Set Walnut up with its data in this folder? It installs the self-contained Walnut, one file, with nothing else to install.',
        })
        return r.response === 0
      },
    },
  })
  const update = startUpdate({
    core, fromConsole: deps.fromConsole, windows: deps.consoleWindows, main: deps.main, front: deps.front, bringForward: deps.bringForward,
    unsaved: deps.unsaved, dataHome: () => setup.current?.walnutHome ?? null, menuChanged: deps.menuChanged,
  })
  app.on('quit', () => { core.stopInstall(); keeper.quit() })

  /** resetConfig: it forgets which Walnut this app runs, so it always asks. */
  async function reset(): Promise<void> {
    const win = deps.main()
    if (!win) return
    const r = await dialog.showMessageBox(win, {
      type: 'warning', message: 'Reset Setup?', buttons: ['Cancel', 'Reset Setup'], defaultId: 0, cancelId: 0,
      detail: 'Walnut will forget which installation it points to and show the setup screen again. Your data in ~/.open-walnut is not touched.',
    })
    if (r.response === 1) { setup.reset(); shownPort = null; deps.portChanged(null) }
  }

  async function installCommand(): Promise<void> {
    const said = await core.walnutCommand(setup.current, true).catch((err: Error) => err.message)
    const win = deps.main()
    if (win && said) void dialog.showMessageBox(win, { type: 'info', message: 'The walnut command', detail: said, buttons: ['OK'] })
  }

  function pressed(button: StartButton): void {
    if (button === 'fresh') setup.fresh()
    else if (button === 'existing') void setup.useExisting().catch(logged('folder_not_used'))
    else if (button === 'retry') setup.retry()
    else if (button === 'reset') void reset()
    else void shell.openPath(store.installLog)
  }

  // No window yet: the main one asks for the port once the drafts of the old app are in.
  setup.begin()
  return {
    started: () => core.started(),
    get port() { return keeper.port },
    window(win) {
      screen = new StartScreen(win, pressed, () => deps.reveal(win))
      if (says) screen.show(says)
    },
    server() {
      const port = new Promise<number>((resolve) => waiters.push(resolve))
      keeper.again()
      return port
    },
    shown() { shownPort = keeper.port; hide() },
    pageLoaded(wc, isMain) {
      update.pageLoaded(wc)
      if (!isMain || commandChecked) return
      commandChecked = true
      void core.walnutCommand(setup.current, false).catch(logged('walnut_command_unknown'))
    },
    menu: () => ({
      update: update.menu(),
      setup: [
        { label: "Install 'walnut' Command", click: () => void installCommand() },
        { label: 'Reset Setup\u2026', click: () => void reset() },
      ],
    }),
    beingUpdated() {
      const home = setup.current?.walnutHome
      if (!home) return false
      try {
        // writeAppUpdatePlannedRestart leaves it right before it asks this app to quit.
        const mark = path.join(home, 'local', 'planned-restart.json')
        return Date.now() - fs.statSync(mark).mtimeMs < 30_000 && fs.readFileSync(mark, 'utf8').includes('"app-update"')
      } catch { return false }
    },
  }
}
