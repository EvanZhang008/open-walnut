/** Starts the Mac app on Chromium (desktop/electron) for the electron-*.spec.ts files: the real program, in a window nobody sees. */
import { _electron, expect, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'node:fs'
import http from 'node:http'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { reservePort } from './fixture-port'

const APP = path.join(import.meta.dirname, '../../../desktop/electron')

export const electronBinary = (): string | null => {
  try {
    const file = createRequire(path.join(APP, 'package.json'))('electron') as string
    return fs.existsSync(file) && fs.existsSync(path.join(APP, 'out/main.js')) ? file : null
  } catch { return null }
}

/** A new app with data of its own; what it hands to the browser is kept for `opened`. */
export async function launchElectron(ports: string, env: Record<string, string> = {}, args: string[] = []): Promise<{ app: ElectronApplication; data: string }> {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-electron-'))
  const app = await _electron.launch({
    executablePath: electronBinary()!,
    args: ['--no-sandbox', '--ozone-platform=headless', ...args, APP],
    env: { ...process.env as Record<string, string>, WALNUT_DESKTOP_PORTS: ports, WALNUT_DESKTOP_USER_DATA: data, WALNUT_DESKTOP_E2E_BACKGROUND: '1', ...env },
  })
  await app.evaluate(({ shell }) => {
    const opened: string[] = []
    Object.assign(globalThis, { opened })
    shell.openExternal = async (url: string) => { opened.push(url) }
  })
  return { app, data }
}

export const opened = (a: ElectronApplication): Promise<string[]> => a.evaluate(() => (globalThis as unknown as { opened: string[] }).opened)
export const windows = (a: ElectronApplication): Promise<string[]> => a.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().flatMap((w) => {
  // One on its way out is still listed for a moment, with nothing left to ask.
  try { return [w.webContents.getURL()] } catch { return [] }
}))
export const clickMenu = (a: ElectronApplication, menu: string, item: string): Promise<void> => a.evaluate(({ Menu }, [m, i]) => {
  Menu.getApplicationMenu()!.items.find((x) => x.label === m)!.submenu!.items.find((x) => x.label === i)!.click()
}, [menu, item])

export async function consolePage(a: ElectronApplication): Promise<Page> {
  const page = await a.firstWindow()
  // With no screen the window opens at its smallest, where the console has its phone layout.
  await a.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].setContentSize(1200, 800) })
  await expect(page.getByTestId('sidebar-core-app-notes')).toBeVisible({ timeout: 60_000 })
  return page
}

/** Starts `server` on a port no program is handed by chance, and says which. */
export async function listen(server: http.Server): Promise<number> {
  const port = await reservePort()
  await new Promise<void>((r) => server.listen(port, '127.0.0.1', r))
  return port
}

/** A server of one page, which the app takes for the console by its title. */
export async function pageServer(answer: (url: string) => string): Promise<{ port: string; close(): void }> {
  const server = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(answer(q.url ?? '/')) })
  return { port: String(await listen(server)), close: () => { server.closeAllConnections(); server.close() } }
}
