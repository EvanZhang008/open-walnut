/**
 * What the user answered on a card is told to their other tasks whether or not a task of the card is kept off an
 * outside service, read from the SOURCE: no file that decides who is told such words reads that mark.
 *
 * A hold (Task.sync_hold), a local task or a local project says where a task's text may be SENT. Read as "no other
 * task may know", it made the user answer one question twice, and a task waited on a card whose words it never got.
 * What leaves Walnut is checked where it leaves (src/core/private-tasks/sync-guard.ts, push-check.ts).
 *
 * A file is held here as soon as it asks who is told (TELLS), so a new one is too. The one reason not to tell is
 * another area (src/core/router/same-area.ts areaAllows). What each pair of tasks is told: tests/core/ask-repeat.test.ts,
 * tests/core/sessions/card-end.test.ts.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../..')
function srcFiles(dir: string): string[] {
  return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = `${dir}/${e.name}`
    return e.isDirectory() ? srcFiles(rel) : e.name.endsWith('.ts') && !e.name.endsWith('.d.ts') ? [rel] : []
  })
}
/** Code without comments, so a mention in a doc line is no use of it. */
const bare = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

/** Asks who may be told, or reads what the user answered for another task. */
const TELLS = /\b(areaAllows|mayBeTold(In)?|mayPointAt|answersFor|answersToldTo|hisAnswersNow|toldIn|toldTo)\(/
/** Reads whether a task or its project is kept off an outside service. */
const LOCAL_MARK = /\b(sync_hold|keptLocal|keptFromProviders|keptFromAgents|onlyStaysLocal|getStoreProjects|syncsOut|private-tasks)\b|\bsource\s*[!=]==?\s*['"]local['"]/

const localMarks = (text: string): string[] => (TELLS.test(bare(text)) ? bare(text).split('\n').filter((l) => LOCAL_MARK.test(l)).map((l) => l.trim()) : [])

describe('a task kept off an outside service tells and is told like any other', () => {
  it('no file that decides who is told what the user answered reads that mark', () => {
    const files = srcFiles('src').filter((f) => TELLS.test(bare(fs.readFileSync(path.join(ROOT, f), 'utf8'))))
    expect(files).toEqual(expect.arrayContaining(['src/core/ask-repeat.ts', 'src/core/recent-answers.ts', 'src/core/sessions/card-end.ts', 'src/core/sessions/letter-pointer.ts', 'src/core/same-ask-tree.ts']))
    const found = Object.fromEntries(files.map((f) => [f, localMarks(fs.readFileSync(path.join(ROOT, f), 'utf8'))] as const).filter(([, l]) => l.length))
    expect(found, 'who is told is an area alone (router/same-area.ts areaAllows): a local task tells and is told like any other').toEqual({})
  })

  it('it sees each way such a limit was written', () => {
    const asks = 'if (!areaAllows(task, ids, byId)) return false\n'
    for (const limit of ['if (keptFromProviders(writer, projects)) return false', 'if (t.sync_hold) continue', "return t.source === 'local'", 'const projects = await getStoreProjects()', "await import('./private-tasks/visibility.js')"]) {
      expect(localMarks(asks + limit), limit).toHaveLength(1)
    }
    expect(localMarks(`${asks}// a sync_hold is not read here`)).toEqual([])
    expect(localMarks('if (t.sync_hold) continue')).toEqual([])
  })
})
