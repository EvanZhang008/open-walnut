/**
 * getConfigKept: getConfig that may answer config.yaml as kept in memory (config-memory.ts) instead
 * of reading the file, for the few reads on a path a person waits on that were measured to cost a
 * file read each: a send's hints and its thread filing, GET /api/hosts/status.
 *
 * Its answer can be one watch poll (2 s) older than an edit made outside this process. So a caller
 * reads with it only what may lag that long (a hint's wording, a letter's language, a status row),
 * never what decides a permission, a credential, what leaves this machine or what is deleted, and
 * never writes the config from what it read. Each caller is named, with the keys it reads and why
 * they may lag, in tests/core/config-kept-guard.test.ts; a new one fails there until it is.
 *
 * It is getConfig itself, run with its reads marked: a test that replaces getConfig answers both.
 */
import type { Config } from './types.js'
import { getConfig } from './config-manager.js'
import { withConfigReadKept } from './config-memory.js'

export function getConfigKept(): Promise<Config> {
  return withConfigReadKept(() => getConfig())
}
