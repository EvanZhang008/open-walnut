/**
 * Whether a land's guard check picks a scan test for a changed file, by the rule this repo hands
 * the land tool (scripts/test-layers.mjs): the file is a scan test (its name says ratchet or guard,
 * or it reads the tree and starts no server), and a path it names in quotes is the changed file or
 * a directory that holds it. A whole top directory, or web/src, reaches every change under it.
 *
 * A ratchet that counts work (file calls of a send, draws of a list) names the tree it watches
 * once and asks here that the name still reaches. Without the name the land runs such a file only
 * for a change to one of its direct imports, and a slowdown put in any other file lands unseen
 * (2026-12-19: the count of a send's config.yaml opens ran for 12 files of the server's 1,900).
 */
import fs from 'node:fs'
import path from 'node:path'
import { isScanTest, scanPaths, scanReach } from '../../scripts/test-layers.mjs'

const REPO = path.resolve(import.meta.dirname, '../..')

/**
 * How the land reaches `testFile` (an absolute path) for a change to `changed` (a path from the
 * repo root): 'near' when the test names that file or a directory around it, 'broad' when it names
 * a whole tree that holds it, null when the land would not pick it as a scan test.
 */
export function landReach(testFile: string, changed: string): 'near' | 'broad' | null {
  const text = fs.readFileSync(testFile, 'utf8')
  const name = path.relative(REPO, testFile).split(path.sep).join('/')
  return isScanTest(name, text) ? scanReach([changed], scanPaths(text)) : null
}
