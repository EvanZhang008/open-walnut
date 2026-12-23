/**
 * The card about a page that holds too much memory, over the bottom left of that page where every
 * Walnut notice shows (MemoryNoticeView in desktop/WebContentWatchdog.swift). It is a small page of
 * its own, so it is there even when the page under it has stopped drawing.
 */
import { WebContentsView, type BrowserWindow } from 'electron'
import path from 'node:path'

const WIDTH = 440
const HEIGHT = 92
const GAP = 16
const FILE = path.join(__dirname, '..', 'ui', 'notice.html')

export interface MemoryCard { update(status: string): void; remove(): void }

export function showMemoryCard(win: BrowserWindow, status: string, pressed: (button: 'reload' | 'later') => void): MemoryCard {
  const view = new WebContentsView({ webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false } })
  let left = GAP
  let there = true
  view.setBackgroundColor('#00000000')
  view.setBorderRadius(14)
  const place = (): void => {
    const [width, height] = win.getContentSize()
    view.setBounds({ x: left, y: height - GAP - HEIGHT, width: Math.min(WIDTH, width - left - GAP), height: HEIGHT })
  }
  /** The page's own notices stand on this card, and it starts where they do, right of the icon rail. */
  const makeRoom = (lift: number): Promise<unknown> => win.webContents.executeJavaScript(`(() => {
    const stack = document.querySelector('[data-testid="corner-stack"]')
    if (stack) stack.style.marginBottom = ${lift} > 0 ? '${lift}px' : ''
    const rail = document.querySelector('.app-shell > .sidebar')
    return rail ? Math.round(rail.getBoundingClientRect().right * ${win.webContents.getZoomFactor()}) : 0
  })()`).catch(() => 0)

  view.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  view.webContents.on('will-navigate', (e) => {
    e.preventDefault()
    const button = e.url.replace('walnut-card:', '')
    if (button === 'reload' || button === 'later') pressed(button)
  })
  win.contentView.addChildView(view)
  place()
  win.on('resize', place)
  void view.webContents.loadFile(FILE, { query: { status } }).catch(() => {})
  void makeRoom(HEIGHT + 8).then((right) => { if (there && !win.isDestroyed() && typeof right === 'number' && right > 0) { left = right + GAP; place() } })

  return {
    update(next) { void view.webContents.executeJavaScript(`document.getElementById('status').textContent = ${JSON.stringify(next)}`).catch(() => {}) },
    remove() {
      if (!there) return
      there = false
      const open = !win.isDestroyed()
      if (open) { win.off('resize', place); win.contentView.removeChildView(view) }
      // A window that closed leaves the card's own process behind.
      if (view.webContents && !view.webContents.isDestroyed()) view.webContents.close()
      if (!open) return
      void makeRoom(0)
    },
  }
}
