/**
 * What the window shows while there is no console to show: the setup choice, an install's progress,
 * "Starting...", "Failed to Start" (the Swift app's screens in desktop/main.swift). A small page of
 * its own over the whole window, so the console's page stays under it as it was: when only its
 * server stopped for a moment, nothing typed there is lost.
 */
import { WebContentsView, type BrowserWindow } from 'electron'
import path from 'node:path'

const FILE = path.join(__dirname, '..', 'ui', 'start.html')

export type StartState =
  | { kind: 'choose' }
  | { kind: 'progress'; title?: string; words: string; detail?: string; percent?: number | null; existing?: boolean; retry?: boolean }
  | { kind: 'failed'; words: string; details?: string; log?: string }

export type StartButton = 'fresh' | 'existing' | 'retry' | 'reset' | 'log'
const BUTTONS: readonly string[] = ['fresh', 'existing', 'retry', 'reset', 'log'] satisfies StartButton[]

export class StartScreen {
  private view: WebContentsView | null = null
  private state: StartState | null = null
  private loaded = false

  /** `reveal`: the window comes on screen now, as it does once a page has something to show. */
  constructor(private readonly win: BrowserWindow, private readonly pressed: (button: StartButton) => void, private readonly reveal: () => void) {
    win.on('resize', () => this.place())
    // A view outlives its window by itself.
    win.on('closed', () => { this.view?.webContents.close(); this.view = null })
  }

  show(state: StartState): void {
    this.state = state
    if (!this.view) this.open()
    else if (this.loaded) this.draw()
  }

  hide(): void {
    const { view } = this
    this.view = null
    this.state = null
    this.loaded = false
    if (!view || this.win.isDestroyed()) return
    this.win.contentView.removeChildView(view)
    view.webContents.close()
    this.win.webContents.focus()
  }

  private open(): void {
    if (this.win.isDestroyed()) return
    const view = new WebContentsView({ webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false } })
    this.view = view
    view.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    view.webContents.on('will-navigate', (e) => {
      e.preventDefault()
      const button = e.url.replace('walnut-start:', '')
      if (BUTTONS.includes(button)) this.pressed(button as StartButton)
    })
    view.webContents.on('did-finish-load', () => {
      if (this.view !== view) return
      this.loaded = true
      this.draw()
      this.reveal()
    })
    this.win.contentView.addChildView(view)
    this.place()
    void view.webContents.loadFile(FILE).catch(() => {})
  }

  private place(): void {
    if (!this.view || this.win.isDestroyed()) return
    const [width, height] = this.win.getContentSize()
    this.view.setBounds({ x: 0, y: 0, width, height })
  }

  private draw(): void { void this.view?.webContents.executeJavaScript(`show(${JSON.stringify(this.state)})`).catch(() => {}) }
}
