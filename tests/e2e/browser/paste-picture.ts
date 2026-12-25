import type { Locator } from '@playwright/test'

/** A small picture pasted into `field`, as a screenshot from the clipboard is. */
export const pastePicture = (field: Locator): Promise<void> => field.evaluate(async (el) => {
  const canvas = Object.assign(document.createElement('canvas'), { width: 240, height: 120 })
  canvas.getContext('2d')!.fillRect(0, 0, 240, 120)
  const blob = await new Promise<Blob>((done) => canvas.toBlob((b) => done(b!), 'image/png'))
  const data = new DataTransfer()
  data.items.add(new File([blob], 'Jar.png', { type: 'image/png' }))
  el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
})
