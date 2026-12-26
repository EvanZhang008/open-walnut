/**
 * Code that takes the focus out of a box on purpose does it by dropFocus (web/src/utils/composer-caret-keep.ts), never
 * a bare blur(). After a send the focus stays in the box he sent from, so a bare blur() there is undone: 2026-12-26,
 * complete and next blurred the composer to carry his keys to the next task, got it back, and he typed into the
 * completed one.
 */
import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'

const SRC = path.resolve(import.meta.dirname, '../../web/src')
const BLUR = /\.blur\s*(?:\?\.)?\s*\(/
const bare = (src: string) => src.split('\n').filter((l) => !/^\s*(?:\*|\/\/|\/\*)/.test(l) && BLUR.test(l)).map((l) => l.trim())

it('no bare blur() in web/src', () => {
  const found = (fs.readdirSync(SRC, { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f)).flatMap((f) => bare(fs.readFileSync(path.join(SRC, f), 'utf8')).map((l) => `${f}: ${l}`))
  expect(found, 'use dropFocus (utils/composer-caret-keep.ts)').toEqual(['utils/composer-caret-keep.ts: el.blur();'])
})
it('the finder sees each way it is written', () => {
  expect(bare('a.blur()\nb?.blur()\nc.blur?.()\n(d as E).blur()\n// e.blur()\n * f.blur()')).toHaveLength(4)
})
