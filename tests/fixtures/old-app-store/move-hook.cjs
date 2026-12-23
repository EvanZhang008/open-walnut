// Loaded before the app (electron -r) by electron-move.spec.ts. MOVE_RES: the folder that stands for
// the app's Resources, with a made-up exporter in it. MOVE_HOOK: what goes wrong at this start.
const { app, session } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
if (process.env.MOVE_RES) Object.defineProperty(process, 'resourcesPath', { value: process.env.MOVE_RES, configurable: true })
const mode = process.env.MOVE_HOOK
let wrote = false
/**
 * The page's process ends and never answers. Now and then on Linux Electron does not hear of it: the
 * process is a zombie, and a program started at the same moment seems to hold its connection. Said here then.
 */
function dies(wc) {
  wc.forcefullyCrashRenderer()
  setTimeout(() => { if (!wc.isDestroyed() && !wc.isCrashed()) wc.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 1 }) }, 1000)
  return new Promise(() => {})
}
app.on('web-contents-created', (_e, wc) => {
  const real = wc.executeJavaScript.bind(wc)
  wc.executeJavaScript = async (js, ...rest) => {
    const is = (start) => typeof js === 'string' && js.startsWith(start)
    // The page that reads back dies with every word written.
    if (mode === 'readback-dies' && wrote && is('walnutMove.moveIn(false')) return dies(wc)
    if (mode === 'localhost-fails' && is('document.title') && wc.getURL().startsWith('http://localhost')) throw new Error('made to fail')
    // As Cmd+Q in the middle.
    if (mode === 'quit' && is('walnutMove.moveIn(false')) { app.quit(); await new Promise((d) => setTimeout(d, 200)) }
    // The mark of a batch was looked for, and what that says is in the record.
    if (mode === 'quit-at-unmark' && is('walnutMove.unmark')) { app.quit(); await new Promise((d) => setTimeout(d, 300)) }
    if (mode === 'dies-at-unmark' && is('walnutMove.unmark')) return dies(wc)
    const r = await real(js, ...rest)
    if (is('walnutMove.moveIn(true')) {
      wrote = true
      if (mode === 'quit-after-write') { setTimeout(() => app.quit(), 0); await new Promise((d) => setTimeout(d, 100)) }
      if (mode === 'stop-half-way') {
        // Ends the app, with no goodbye, as its page has written the words and before any of it is
        // recorded. Long enough for them to reach the disk: the harder case, where they are found again.
        session.defaultSession.flushStorageData()
        await new Promise((d) => setTimeout(d, 3000))
        fs.writeFileSync(path.join(process.env.WALNUT_DESKTOP_USER_DATA, 'stopped-half-way'), '')
        process.kill(process.pid, 'SIGKILL')
      }
    }
    return r
  }
})
