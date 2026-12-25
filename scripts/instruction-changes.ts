/**
 * What changed in the sentences of the default instructions since the committed snapshot
 * (tests/fixtures/instruction-sentences.txt), with the entries of src/core/sessions/instruction-changes.ts
 * to choose from for each: "the same rule in other words" is told to no running session, "a changed rule"
 * goes to them with its reason. Add the entries, then write the new snapshot.
 *
 *   bun scripts/instruction-changes.ts            print the changes
 *   bun scripts/instruction-changes.ts --write    print them and write the snapshot
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { removeTreeSync } from '../src/utils/remove-tree.js'

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-instruction-changes-'))
process.env.OPEN_WALNUT_HOME = home
try {
  const { SNAPSHOT_FILE, changesReport, instructionSentences, snapshotOf } = await import('../tests/helpers/instruction-sentences.ts')
  const file = path.resolve(import.meta.dirname, '..', SNAPSHOT_FILE)
  const sentences = instructionSentences()
  const report = changesReport(sentences, fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '')
  console.log(report || 'No sentence of the default instructions changed since the snapshot.')
  if (process.argv.includes('--write')) {
    fs.writeFileSync(file, snapshotOf(sentences))
    console.log(`\nWrote ${sentences.size} sentences to ${SNAPSHOT_FILE}.`)
  }
} finally {
  removeTreeSync(home)
}
process.exit(0)
