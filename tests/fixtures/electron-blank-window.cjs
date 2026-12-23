/** For the Mac app's browser tests: Playwright waits for ever on a window that has loaded nothing, as the app's is until it has a server. */
const { app } = require('electron')
app.on('browser-window-created', (_e, window) => { void window.loadURL('about:blank').catch(() => {}) })
