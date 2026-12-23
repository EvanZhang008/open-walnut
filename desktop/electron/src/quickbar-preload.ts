/**
 * What the quick bar's panel page finds: the one handler it has in the installed app
 * (`walnutQuickBar`, web/src/components/quickbar/quickbar-native.ts) and nothing else. The file
 * chooser has no event in Electron, so this says when the page opens one and when it is over: the
 * panel then loses the keyboard without having been left.
 */
import { contextBridge, ipcRenderer } from 'electron'

if (location.protocol === 'http:' && self.origin === location.origin) {
  contextBridge.exposeInMainWorld('webkit', {
    messageHandlers: { walnutQuickBar: { postMessage: (body: unknown) => { ipcRenderer.send('walnutQuickBar', body) } } },
  })
  const chooser = (type: string, open: boolean): void => addEventListener(type, (e) => {
    if (e.target instanceof HTMLInputElement && e.target.type === 'file') ipcRenderer.send('walnutQuickBarChooser', open)
  }, true)
  chooser('click', true)
  chooser('change', false)
  chooser('cancel', false)
}
