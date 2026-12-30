/**
 * Whether the module at `url` (its own import.meta.url) is the program that was started. By the real files:
 * a URL has `%20` where the path has a space, and /tmp on a Mac is another folder's name, so comparing the
 * two as text says no there, and a check that says no does nothing and ends with 0.
 */
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

export function isMain(url) {
  try { return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(url)) } catch { return false }
}
