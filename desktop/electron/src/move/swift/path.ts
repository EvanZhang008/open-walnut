/** `node:path` of the move in the Swift app: every path there is whole and with slashes. */
export default {
  join: (...parts: string[]): string => parts.join('/'),
  dirname: (path: string): string => path.slice(0, path.lastIndexOf('/')),
  relative: (from: string, to: string): string => to.slice(from.length + 1),
}
