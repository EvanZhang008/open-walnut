/**
 * What the console finds in this window. The page talks to the Mac app through
 * `window.webkit.messageHandlers.<name>.postMessage(...)` (web/src/utils/mac-app.ts), so this app
 * gives it the same names and the page needs no second set of calls. A handler that is not here
 * reads as an app without that part, and the page falls back as it does in a browser. Runs in the main frame only, never a frame inside it.
 */
import { contextBridge, ipcRenderer } from 'electron'

const send = (channel: string) => ({ postMessage: (body: unknown) => { ipcRenderer.send(channel, body) } })
const ask = (channel: string) => ({ postMessage: (body: unknown) => ipcRenderer.invoke(channel, body) })
/** A handler that may refuse (dictation.ts, server/update.ts); a refusal rejects with its words alone, as in the Swift app. */
const askOrRefuse = (channel: string) => ({
  postMessage: async (body: unknown) => {
    const answer = await ipcRenderer.invoke(channel, body) as { value: unknown } | { error: string }
    if ('error' in answer) throw new Error(answer.error)
    return answer.value
  },
})

// A page in an origin of its own (an agent's HTML file, opened alone) gets nothing; main.ts checks again.
if (location.protocol === 'http:' && self.origin === location.origin) {
  contextBridge.exposeInMainWorld('webkit', {
    messageHandlers: {
      walnutClipboard: send('walnutClipboard'),
      walnutChrome: send('walnutChrome'),
      walnutNotify: ask('walnutNotify'),
      walnutQuickBar: send('walnutQuickBar'),
      // Only a Mac has the helper, and the page shows the rows for these by their being here.
      ...(process.platform === 'darwin' ? { walnutDictation: askOrRefuse('walnutDictation'), walnutClaudeSignIn: askOrRefuse('walnutClaudeSignIn') } : {}),
      // Which of the two this app is (flavor.ts, passed by main.ts): `walnutPreview` says beside the
      // installed Walnut.app, never in its place, so that app's own update is no news here.
      ...(process.argv.includes('--walnut-replaces') ? { walnutUpdate: askOrRefuse('walnutUpdate') } : { walnutPreview: send('walnutPreview') }),
    },
  })

  // page-care.ts asks how much memory this page holds and whether anyone can see it.
  ipcRenderer.on('walnutProbe', () => {
    void process.getProcessMemoryInfo().then((m) => ipcRenderer.send('walnutProbe', { kb: m.private, hidden: document.hidden }))
  })

  // The title bar takes the page's background colour, on load and at every theme change.
  const report = (): void => {
    const bg = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim()
    if (bg) ipcRenderer.send('walnutChrome', bg)
  }
  addEventListener('DOMContentLoaded', () => {
    report()
    requestAnimationFrame(report)
    // The console's stylesheet comes in after its HTML; until then there is no colour to report.
    document.addEventListener('load', (e) => { if (e.target instanceof HTMLLinkElement) report() }, true)
    addEventListener('load', report)
    new MutationObserver(report).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', report)
  })
}
