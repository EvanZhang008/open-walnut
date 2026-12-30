/**
 * Going back from this app to the previous Mac app (the Swift one, the other edition of the same
 * release), always by the person's click: from Settings > General in the page, or from the app menu,
 * which works when the page does not. The download, its check and the swap are the updater's
 * (AppUpdater.downloadEdition and changeEdition in desktop/AppUpdater.swift).
 */
import { dialog, shell, type BrowserWindow, type MenuItemConstructorOptions, type WebContents } from 'electron'
import fs from 'node:fs'
import { log } from '../shell-state'
import type { UpdateAnswer as CoreAnswer, UpdateOp, UpdateState } from './core'

type UpdateAnswer = Omit<CoreAnswer, 'installable'>

export interface ChangeDeps {
  run(op: UpdateOp): Promise<UpdateAnswer>
  state(): UpdateState | null
  /** Every window that shows a page of the console. */
  windows(): BrowserWindow[]
  /** The window a question belongs to; null: none is open. */
  asking(): BrowserWindow | null
  unsaved(wc: WebContents, scope: 'leave'): Promise<boolean | 'stuck'>
  keepWords(): Promise<void>
  releasePage(version: string): Promise<string | null>
  /** A test's own run: "Go back?" is answered yes, and nothing that would lose something is. */
  yes: boolean
  /** A test's: the menu item is pressed once this file is there, and unsaved work is discarded. */
  pressFile?: string
}

export const KEEP_WORDS_MS = 10_000
/** The other edition is looked for right after the check, which does not wait for it. */
const FOUND_MS = 10_000
/** Longer than a look at the release this app came from takes, after the releases page did not answer. */
const FOUND_ALONE_MS = 4000
const BUSY = 'Walnut is busy with an update. Try again in a moment.'
const RELEASES = 'https://github.com/EvanZhang008/open-walnut/releases/latest'

export interface Change {
  menu(): MenuItemConstructorOptions[]
  changed(state: UpdateState): void
  /** The words are kept first; without them the change stops, unless the person goes on. */
  swap(): Promise<UpdateAnswer>
}

export function startChange(deps: ChangeDeps): Change {
  let busy = false
  let bar: BrowserWindow | null = null
  const other = (): UpdateState['otherEdition'] => deps.state()?.otherEdition ?? null

  /** True for the first button. `safe`: a warning, whose Return is the second one's. */
  async function ask(message: string, detail: string, buttons: [string, string], safe = false): Promise<boolean> {
    if (deps.yes) return !safe
    const box = { type: safe ? 'warning' as const : 'none' as const, message, detail, buttons, defaultId: safe ? 1 : 0, cancelId: 1 }
    const win = deps.asking()
    return (await (win ? dialog.showMessageBox(win, box) : dialog.showMessageBox(box))).response === 0
  }

  /** null once this app's unsent words are where the other one looks for them; else why they are not. */
  async function keep(): Promise<string | null> {
    let late: NodeJS.Timeout | undefined
    try {
      await Promise.race([deps.keepWords(), new Promise<never>((_, no) => { late = setTimeout(() => no(new Error('It took longer than ten seconds.')), KEEP_WORDS_MS) })])
      return null
    } catch (err) {
      log('words_not_kept', { error: (err as Error).message })
      return (err as Error).message || 'They could not be written.'
    } finally { clearTimeout(late) }
  }

  /** The way that is left is by hand, so the words go first: the person may put the other app in place next. */
  async function cannot(why: string): Promise<void> {
    log('go_back_not_possible', { why })
    const lost = await keep()
    const words = lost === null ? 'Your unsent words are kept for it.' : `Send or copy your unsent words first: they could not be kept for it. ${lost}`
    if (await ask('Could not go back to the previous Mac app', `${why}\n\nYou can also download it: choose the file without \u201cChromium\u201d in its name, quit this app and put the other one in its place. ${words}`, ['Open Download Page', 'Close'], true)) {
      // The newest release may still wait for its files; the one this app came from has them all.
      const at = other()?.available ? other()?.version : deps.state()?.currentVersion
      const page = at ? await deps.releasePage(at).catch(() => null) : null
      void shell.openExternal(page && /^https?:/.test(page) ? page : RELEASES)
    }
  }

  async function swap(): Promise<UpdateAnswer> {
    const why = await keep()
    if (why !== null) {
      const goes = await ask('Your unsent words could not be kept for the previous Mac app', `${why}\n\nWords that are only in this app would not be in the other one. They stay on this Mac, and are here again when you come back.`, ['Go Back Anyway', 'Cancel'], true)
      if (!goes) return { ...await deps.run('getState'), accepted: false, completed: false, failed: false, cancelled: true }
    }
    return deps.run('changeEdition')
  }

  /** What a window holds, or may hold: a page that does not answer is no reason to stay for ever. */
  async function maySwap(): Promise<boolean> {
    const answers = await Promise.all(deps.windows().map((w) => deps.unsaved(w.webContents, 'leave')))
    if (answers.every((a) => a === false) || deps.pressFile) return true
    return ask('Go back and discard unsaved work?', answers.includes(true)
      ? 'Edits or messages in a Walnut window are not saved.' : 'A Walnut window does not answer, so its unsaved work could not be checked.', ['Go Back', 'Keep Open'], true)
  }

  async function found(): Promise<boolean> {
    if (other()?.available) return true
    if (!deps.state()?.enabled) return false
    await deps.run('check')
    const until = Date.now() + (deps.state()?.status === 'error' ? FOUND_ALONE_MS : FOUND_MS)
    // What was known before is no answer to this.
    const before = other()
    while (!other()?.available && other() === before && Date.now() < until) await new Promise((r) => setTimeout(r, 200))
    return other()?.available === true
  }

  /** Only what is known: nobody is blamed for an answer that has not come. */
  function whyNotFound(): string {
    const s = deps.state()
    if (s && !s.enabled) return s.disabledReason ?? 'Updates are off for this copy of Walnut.'
    if (other()?.minMacos) return `It needs macOS ${other()!.minMacos} or later.`
    if (s?.status === 'error' && s.message) return s.message
    return other() ? 'Neither the newest release nor the one this app came from has it for this Mac.' : 'Walnut could not find out yet where to download it. Try again in a moment.'
  }

  async function fromMenu(): Promise<void> {
    if (busy) return
    busy = true
    try {
      if (!await found()) return void await cannot(whyNotFound())
      if (!await ask('Go back to the previous Mac app?', 'Walnut downloads it, closes for a few seconds and opens again. Your drafts and settings stay, and running sessions keep going. The Dock shows the download.', ['Go Back', 'Cancel'])) return
      if (other()?.step !== 'downloaded') {
        const got = await deps.run('downloadEdition')
        if (!got.completed) return void await cannot(got.why || got.state.message || BUSY)
      }
      if (!await maySwap()) return
      const done = await swap()
      if (done.failed || (!done.accepted && !done.cancelled)) await cannot(done.why || done.state.message || BUSY)
    } finally { busy = false }
  }

  const press = (): void => void fromMenu().catch((err: Error) => { log('go_back_failed', { error: err.message }); return cannot(err.message) })
  if (deps.pressFile) {
    const file = deps.pressFile
    const look = setInterval(() => { if (fs.existsSync(file)) { clearInterval(look); press() } }, 500)
  }

  return {
    swap,
    changed(state) {
      const loading = state.otherEdition?.step === 'downloading'
      if (bar && !bar.isDestroyed() && !loading) bar.setProgressBar(-1)
      bar = loading ? deps.asking() : null
      bar?.setProgressBar(Math.max(0.01, (state.downloadPercent ?? 0) / 100))
    },
    menu() {
      const state = deps.state()
      const loading = state?.otherEdition?.step === 'downloading'
      return [{
        label: loading ? `Downloading the Previous Mac App\u2026 ${Math.floor(state?.downloadPercent ?? 0)}%` : 'Go Back to the Previous Mac App\u2026',
        enabled: !loading, click: press,
      }]
    },
  }
}
