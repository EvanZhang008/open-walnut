/**
 * Put into the Mac app on Chromium with `-r`, before its own code: what goes wrong as it starts.
 *   START_FAULT=throws    its first lines fail (a file that is missing, a broken build)
 *   START_FAULT=rejects   its start fails once Electron is ready
 *   START_GATE=<file>     moving the old app's drafts in takes until this file is there
 */
const { app, Menu } = require('electron')
const fs = require('node:fs')

if (process.env.START_FAULT === 'throws') app.requestSingleInstanceLock = () => { throw new Error('made to fail at load') }
if (process.env.START_FAULT === 'rejects') Menu.setApplicationMenu = () => { throw new Error('made to fail once ready') }
if (process.env.START_GATE) {
  app.on('browser-window-created', (_e, window) => {
    const load = window.loadURL.bind(window)
    window.loadURL = async (url) => {
      while (url.includes('/walnut-move-in') && !fs.existsSync(process.env.START_GATE)) await new Promise((r) => setTimeout(r, 50))
      return load(url)
    }
  })
}
