/**
 * Appends to one file through a handle kept open between them.
 *
 * Why (measured 2026-12-15 and 2026-12-31, macOS): an append that opens and closes its file sends the
 * file's last memory page to the disk at the close, 16 KB or more for a line of 300 bytes, so a file that
 * takes tens of thousands of lines a day costs about 1 GB a day for 20 MB of lines. Through a handle
 * kept open the kernel writes the page when it flushes it, once for many appends. What was appended
 * is as safe as before when the process dies: it is in the kernel, not in this process.
 *
 * Before each append the path must still name the held file (the same device and inode): a file rewritten
 * by a rename, pruned, moved, or a link that points elsewhere now, is opened again by its path.
 */
import fsp, { type FileHandle } from 'node:fs/promises'

export interface HeldAppender {
  /** `text` whole at the end of `file`, after every append asked before it. Throws as an append does (ENOENT: no such folder). */
  append(file: string, text: string): Promise<void>
  /** `work` between two appends: a rewrite of the file, which no append may cross. It never calls this appender: that would wait for itself. */
  between<T>(work: () => Promise<T>): Promise<T>
  /** Lets the file go; the next append opens it again. */
  close(): Promise<void>
}

export interface HeldAppendOptions {
  /** What a file made here gets (default the process's own). */
  mode?: number
  /** Told of each append's bytes: the disk-write ledger's noteDiskWrite (handed in, as the logger cannot import the ledger that logs). */
  noteWrite?: (file: string, bytes: number) => void
}

export function heldAppender({ mode, noteWrite }: HeldAppendOptions = {}): HeldAppender {
  let held: { file: string; handle: FileHandle; dev: number; ino: number } | null = null
  let last: Promise<unknown> = Promise.resolve()

  const inOrder = <T>(work: () => Promise<T>): Promise<T> => {
    const mine = last.then(work)
    last = mine.catch(() => {})
    return mine
  }

  const letGo = async (): Promise<void> => {
    const was = held
    held = null
    await was?.handle.close().catch(() => {})
  }

  const handleOf = async (file: string): Promise<FileHandle> => {
    const now = await fsp.stat(file).catch(() => null)
    if (held && held.file === file && now && now.dev === held.dev && now.ino === held.ino) return held.handle
    await letGo()
    const handle = await fsp.open(file, 'a', mode)
    try {
      const st = await handle.stat()
      held = { file, handle, dev: st.dev, ino: st.ino }
    } catch (err) {
      await handle.close().catch(() => {})
      throw err
    }
    return handle
  }

  return {
    append: (file, text) => inOrder(async () => {
      const handle = await handleOf(file)
      try {
        // Whole: a write may take part of a buffer (O_APPEND puts each part at the end).
        const bytes = Buffer.from(text, 'utf-8')
        for (let at = 0; at < bytes.length;) {
          const { bytesWritten } = await handle.write(bytes, at, bytes.length - at)
          if (!(bytesWritten > 0)) throw new Error('the file took no bytes')
          at += bytesWritten
        }
        noteWrite?.(file, bytes.length)
      } catch (err) {
        // A handle that broke under us is let go: the next append opens the file again.
        await letGo()
        throw err
      }
    }),
    between: inOrder,
    close: () => inOrder(letGo),
  }
}
