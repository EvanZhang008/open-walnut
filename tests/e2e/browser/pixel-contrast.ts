/**
 * The contrast of a control's words as the screen shows them: read from the pixels of a screenshot,
 * not from its computed colours, so every fill, tint, opacity and surface under it counts as painted.
 *
 * Why (2026-11-29 review of the off key): contrasts worked out from the CSS missed what lay under a
 * control (the camera dock's black bar, a translucent thumb) and an opacity on a state of its own (the
 * Calendar's live mic at 0.55). The fill is the most common colour inside the control, clear of its
 * round ends; the words are the pixel there with the most contrast against it.
 */
import type { Locator } from '@playwright/test'
import sharp from 'sharp'

const lin = (v: number) => { const s = v / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4 }
const luminance = ([r, g, b]: number[]) => 0.2126 * lin(r!) + 0.7152 * lin(g!) + 0.0722 * lin(b!)
/** WCAG contrast of two sRGB colours (0..255). */
export function contrast(a: number[], b: number[]): number {
  const [x, y] = [luminance(a), luminance(b)]
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}

export interface PixelContrast { ratio: number; words: string; fill: string }

/** The words against the fill of one control, from a screenshot of it, once its colours have eased in. */
export async function pixelContrast(control: Locator): Promise<PixelContrast> {
  const el = control.first()
  await el.evaluate((n) => Promise.all(n.getAnimations().map((a) => a.finished.catch(() => undefined))))
  const page = el.page()
  const b = (await el.boundingBox())!
  // The inner box: clear of the round ends, where the surface shows past the fill.
  const inset = Math.min(b.height / 2, 10)
  const png = await page.screenshot({ clip: { x: b.x + inset, y: b.y + 2, width: Math.max(4, b.width - 2 * inset), height: Math.max(4, b.height - 4) }, animations: 'disabled' })
  const { data, info } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  const counts = new Map<number, number>()
  for (let i = 0; i < data.length; i += info.channels) {
    const k = (data[i]! << 16) | (data[i + 1]! << 8) | data[i + 2]!
    counts.set(k, (counts.get(k) ?? 0) + 1)
  }
  const rgb = (k: number) => [(k >> 16) & 255, (k >> 8) & 255, k & 255]
  const fill = rgb([...counts.entries()].sort((x, y) => y[1] - x[1])[0]![0])
  let words = fill
  let ratio = 1
  for (const k of counts.keys()) { const p = rgb(k); const r = contrast(p, fill); if (r > ratio) { ratio = r; words = p } }
  const hex = (c: number[]) => `#${c.map((v) => v.toString(16).padStart(2, '0')).join('')}`
  return { ratio, words: hex(words), fill: hex(fill) }
}
