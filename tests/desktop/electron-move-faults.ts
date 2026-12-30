/** What the made-up histories share: the same numbers for the same seed, and files that a crash can cut short. */
import { vi } from 'vitest'
import fs from 'node:fs'
import type { World } from './electron-move-world.js'

/** The same numbers for the same seed. */
export function numbers(seed: number): () => number {
  let a = seed * 0x9e3779b1 >>> 0
  return () => {
    a = a + 0x6d2b79f5 >>> 0
    let t = Math.imul(a ^ a >>> 15, 1 | a)
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t
    return ((t ^ t >>> 14) >>> 0) / 4294967296
  }
}

/** The files of the move are written through these: a crash can come before, after, or in the middle of one. */
export function watchFiles(world: () => World | null): void {
  const { writeFileSync, renameSync } = fs
  vi.spyOn(Date, 'now').mockImplementation(() => world()?.now ?? 0)
  vi.spyOn(fs, 'fsyncSync').mockImplementation(() => {})
  vi.spyOn(fs, 'writeFileSync').mockImplementation(((file: fs.PathOrFileDescriptor, data: string, o?: fs.WriteFileOptions) => {
    if (!world()?.fileStep()) return writeFileSync(file, data, o)
    writeFileSync(file, data.slice(0, Math.floor(data.length * 0.6)), o)
    throw new Error('no process')
  }) as typeof fs.writeFileSync)
  vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => { if (world()?.fileStep()) throw new Error('no process'); renameSync(from, to) })
}
