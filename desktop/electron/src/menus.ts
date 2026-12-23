/** The menu bar (the Mac app's, setupMainMenu in desktop/main.swift) and the right-click menu, which Electron has none of. */
import { clipboard, Menu, type BrowserWindow, type ContextMenuParams, type MenuItemConstructorOptions, type WebContents } from 'electron'
import { linkVerdict } from './policy'

export interface MenuActions {
  settings(): void
  closeColumn(): void
  reload(): void
  restartPage(): void
  openInBrowser(): void
  zoom(step: number | 'reset'): void
  reducesGlass(): boolean
  reduceGlass(on: boolean): void
  demo(what: 'open' | 'reset'): void
  /** What an app with a server of its own has beside these (server/installed.ts): its update, its setup. */
  installed: { update: MenuItemConstructorOptions[]; setup: MenuItemConstructorOptions[] }
  /** The Dictation menu, with its separator (dictation.ts). */
  dictation: MenuItemConstructorOptions[]
}

export function installMenuBar(name: string, act: MenuActions): void {
  const separator: MenuItemConstructorOptions = { type: 'separator' }
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: name, submenu: [
      { role: 'about' }, ...act.installed.update, separator,
      { label: 'Settings…', accelerator: 'Cmd+,', click: act.settings },
      ...act.installed.setup,
      { label: 'Open Demo', click: () => act.demo('open') },
      { label: 'Reset Demo', click: () => act.demo('reset') }, separator,
      ...act.dictation,
      { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, separator,
      { role: 'quit' },
    ] },
    // ⌘W is the page's (a session column); it never takes the main window with it.
    { label: 'File', submenu: [
      { label: 'Close Column', accelerator: 'Cmd+W', click: act.closeColumn },
      { label: 'Close Window', accelerator: 'Cmd+Shift+W', role: 'close' },
    ] },
    { label: 'Edit', submenu: [
      { role: 'undo' }, { role: 'redo' }, separator,
      { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'pasteAndMatchStyle' }, { role: 'selectAll' },
    ] },
    { label: 'View', submenu: [
      { label: 'Reload', accelerator: 'Cmd+R', click: act.reload },
      { label: 'Restart Page Process', accelerator: 'Cmd+Shift+R', click: act.restartPage },
      { label: 'Reduce Transparency', type: 'checkbox', checked: act.reducesGlass(), click: (item) => act.reduceGlass(item.checked) },
      { label: 'Open in Browser', accelerator: 'Cmd+B', click: act.openInBrowser }, separator,
      { label: 'Zoom In', accelerator: 'Cmd+=', click: () => act.zoom(1) },
      { label: 'Zoom Out', accelerator: 'Cmd+-', click: () => act.zoom(-1) },
      { label: 'Actual Size', accelerator: 'Cmd+0', click: () => act.zoom('reset') }, separator,
      { role: 'togglefullscreen' }, { role: 'toggleDevTools' },
    ] },
    { label: 'Window', role: 'windowMenu' },
  ]))
}

/** Shown only where the page has no menu of its own (it cancels the event there). */
export function showContextMenu(win: BrowserWindow, wc: WebContents, p: ContextMenuParams, port: number, open: (url: string) => void): void {
  const items: MenuItemConstructorOptions[] = []
  const group = (...more: MenuItemConstructorOptions[]): void => {
    if (!more.length) return
    if (items.length) items.push({ type: 'separator' })
    items.push(...more)
  }
  const selected = p.selectionText.trim()
  // `href="#"` is a button drawn as a link: its address is this page's own.
  if (p.linkURL && p.linkURL.split('#')[0] !== p.pageURL.split('#')[0]) {
    const verdict = linkVerdict({ url: p.linkURL, isLinkClick: true, newWindow: true, isMainFrame: true }, port)
    group(...(verdict === 'ignore' ? [] : [{ label: verdict === 'app-window' ? 'Open Link in New Window' : 'Open Link', click: () => open(p.linkURL) }]),
      { label: 'Copy Link', click: () => { void clipboard.writeText(p.linkURL) } })
  }
  if (p.mediaType === 'image') group({ label: 'Copy Image', click: () => wc.copyImageAt(p.x, p.y) }, { label: 'Save Image As…', click: () => wc.downloadURL(p.srcURL) })
  if (selected && !p.isEditable) group({ label: `Look Up “${selected.length > 24 ? selected.slice(0, 24) + '…' : selected}”`, click: () => wc.showDefinitionForSelection() })
  if (p.isEditable) group({ role: 'cut', enabled: p.editFlags.canCut }, { role: 'copy', enabled: p.editFlags.canCopy }, { role: 'paste', enabled: p.editFlags.canPaste }, { role: 'selectAll' })
  else if (selected) group({ role: 'copy' })
  if (items.length) Menu.buildFromTemplate(items).popup({ window: win })
}
