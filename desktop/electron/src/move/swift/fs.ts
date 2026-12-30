/** `node:fs` of the move, as far as file.ts, record.ts, steps.ts and start.ts use it, over the Swift app's files. */
import { native, valueOf, type FileFacts } from './host'

interface Open { path: string; append: boolean }
const isThere = (path: string): boolean => 'value' in native().facts(path)

export default {
  existsSync: isThere,
  statSync: (path: string): FileFacts => valueOf(native().facts(path)),
  readFileSync: (path: string, encoding: 'latin1' | 'utf8'): string => valueOf(native().read(path, encoding === 'latin1')),
  readdirSync: (path: string): string[] => valueOf(native().list(path)),
  mkdirSync: (path: string): void => { valueOf(native().makeFolder(path)) },
  renameSync: (from: string, to: string): void => { valueOf(native().rename(from, to)) },
  rmSync: (path: string, options?: { force?: boolean }): void => { if (!options?.force || isThere(path)) valueOf(native().remove(path)) },
  // Every write is whole and on the disk when it returns, so there is nothing left to sync or close.
  openSync: (path: string, flag: 'w' | 'a'): Open => ({ path, append: flag === 'a' }),
  writeFileSync: (to: Open | string, text: string): void => { valueOf(typeof to === 'string' ? native().write(to, text, false) : native().write(to.path, text, to.append)) },
  fsyncSync: (): void => {},
  closeSync: (): void => {},
}
