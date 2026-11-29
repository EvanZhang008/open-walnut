/**
 * Write a JSON file so that it is on disk when the call returns: a temp file, fsync, rename, then
 * an fsync of the directory. Readers see the old file or the new one, never a torn one. Imports
 * nothing of Walnut, so any module may use it (the leader switch's records and the plugin backend
 * record both do) without pulling in the other's code.
 */
import fs from 'node:fs'
import path from 'node:path'

export function writeDurableJson(file: string, value: unknown): void {
  const dir = path.dirname(file)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const tmp = `${file}.${process.pid}.tmp`
  const fd = fs.openSync(tmp, 'w', 0o600)
  try {
    fs.writeSync(fd, `${JSON.stringify(value, null, 2)}\n`)
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
  fs.renameSync(tmp, file)
  const dfd = fs.openSync(dir, 'r')
  try { fs.fsyncSync(dfd) } finally { fs.closeSync(dfd) }
}
