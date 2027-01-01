/** A node's threads as its readers see them at a time (src/core/org/threads-week.ts), for tests of a day to come. */
import { inSight } from '../../src/core/org/threads-week.js'
import type { ThreadsFile } from '../../src/core/org/threads-model.js'

export const seenAt = (file: ThreadsFile, at: string): ThreadsFile => inSight(file, Date.parse(at)).file
/** How many are stored and out of sight then. */
export const outOfSightAt = (file: ThreadsFile, at: string): number => file.threads.length - seenAt(file, at).threads.length
