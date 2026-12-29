/**
 * Every team list on the phone carries the way out of the team, shown at rest.
 *
 * On 2026-12-01 a worker's Team list was found with no unlink. The unlink icon must be plainly
 * visible on the current task and on the worker's leader, so the link can be undone from there. The web holds its
 * team lists to it in tests/web/team-list-unlink-guard.test.ts; this is the iPhone's half.
 *
 * A view draws a team relation when it builds a team tree (`TeamStatusModel.build(`), draws a
 * team row (`TeamStatusRowView(`, outside its own file), draws a task's leader or workers from
 * its detail (`detail.parent`, any `.children` read), or collects a leader's workers
 * (`parentTaskId ==` / `!=`). Not seen: a view that reaches the link through a helper of its own.
 * This fails when:
 *  - such a view has no unlink key (TeamUnlinkButton), so a new team list cannot ship without
 *    the way out; a view that reads a team link but draws no team rows is named in READS_ONLY
 *    with its reason, and an entry there that reads none any more fails too;
 *  - the task page's Leader row or a Workers row loses its key;
 *  - the key leaves the button family's quiet tool key, or is hidden or faded at rest.
 * The Org page's team list stays as it is: the user asked for it to be minimal (the VP's ruling,
 * 2026-12-02), and it reads none of the markers above.
 * In the app: ios-native/WalnutUITests/TeamUnlinkUITests.swift.
 */
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const views = join(import.meta.dirname, '../../ios-native/Walnut/Views')
const KEY_FILE = 'Tasks/TeamUnlinkButton.swift'

function swiftFiles(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) out.push(...swiftFiles(p))
    else if (name.endsWith('.swift')) out.push(p)
  }
  return out
}

/** Source without its comments, so a word in a comment never counts as code. */
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').map((l) => l.replace(/\/\/.*$/, '')).join('\n')

const MARKERS = [
  /\bTeamStatusModel\.build\(/,
  /\bdetail\??\.parent\b/,
  // `.children` read as a field, never a call (`notes.children(of:)` is a folder's notes).
  /\.children\b(?!\s*\()/,
  /\bparentTaskId\s*[!=]=/,
]
/** A team row drawn outside the file that defines it. */
const ROW = /\bTeamStatusRowView\(/
const ROW_HOME = 'Tasks/TeamStatusViews.swift'

/** Views that read a team link to decide something, never to draw team rows. */
const READS_ONLY: Record<string, string> = {
  'Tasks/TaskDetailSheet.swift': 'its workers decide the Director menu (TaskDirectorMenu); the rows are drawn by TeamStatusSection and TaskDetailExtras',
  'Sessions/SessionConversationView.swift': 'an open worker decides whether the session menu offers Threads',
  'Shared/TabBarReturn.swift': "looks for the tab bar among UIKit's view controllers (`root.children`), never tasks",
  'Tasks/WorkCardSheet.swift': "the work card's lists draw team rows by state (Working, Needs you, Completed), never a team",
}

export const drawsTeam = (src: string, file = '') =>
  MARKERS.some((re) => re.test(code(src))) || (file !== ROW_HOME && ROW.test(code(src)))

/** What is wrong with one view that reads a team relation; empty when nothing is. */
export function teamViewProblems(file: string, src: string): string[] {
  if (!drawsTeam(src, file) || READS_ONLY[file]) return []
  return /\bTeamUnlinkButton\(/.test(code(src)) ? [] : [`${file}: draws a team relation with no unlink key (TeamUnlinkButton)`]
}

const files = swiftFiles(views).map((p) => ({ file: relative(views, p), src: readFileSync(p, 'utf8') }))
const read = (file: string) => files.find((f) => f.file === file)?.src ?? ''

describe('every team list on the phone carries the unlink key, shown at rest', () => {
  it('finds the team lists it guards', () => {
    const drawn = files.filter((f) => drawsTeam(f.src, f.file) && !READS_ONLY[f.file]).map((f) => f.file).sort()
    expect(drawn).toEqual(expect.arrayContaining(['Tasks/TaskDetailExtras.swift', 'Tasks/TeamStatusViews.swift']))
  })

  it('every view that draws a team relation has the key', () => {
    expect(files.flatMap((f) => teamViewProblems(f.file, f.src))).toEqual([])
  })

  it('each reads-only entry still reads a team link', () => {
    const stale = Object.keys(READS_ONLY).filter((file) => !drawsTeam(read(file), file))
    expect(stale).toEqual([])
  })

  it("the task page's Leader row and every Workers row end with the key", () => {
    const extras = code(read('Tasks/TaskDetailExtras.swift'))
    expect(extras).toMatch(/relativeRow\(parent,\s*unlink:/)
    expect(extras).toMatch(/relativeRow\(child,\s*unlink:/)
    // The row draws the key whenever it is handed one.
    expect(extras).toMatch(/if let unlink \{\s*TeamUnlinkButton\(/)
  })

  it("the leader's Team section ends every row with the key", () => {
    const team = code(read('Tasks/TeamStatusViews.swift'))
    const section = team.slice(team.indexOf('struct TeamStatusSection'), team.indexOf('struct TeamStatusRowView'))
    expect(section).toMatch(/ForEach\(rows\)[\s\S]*TeamUnlinkButton\(/)
  })

  it('the key is the quiet tool key, shown at rest, never hidden or faded until touched', () => {
    const key = code(read(KEY_FILE))
    expect(key).toMatch(/struct TeamUnlinkButton\b/)
    expect(key).toMatch(/\.buttonStyle\(\.walnut\(\.tool\b/)
    expect(key).not.toMatch(/\.hidden\(\)|\.opacity\(|Color\.clear|\.clear\)|: ButtonStyle\b/)
  })

  it('a new team list with no key is caught', () => {
    const src = 'struct NewTeamList: View { var body: some View { let b = TeamStatusModel.build(ownerId: id, tasks: t); ForEach(b.open) { Text($0.id) } } }'
    expect(teamViewProblems('Tasks/NewTeamList.swift', src)).toHaveLength(1)
    expect(teamViewProblems('Tasks/NewTeamList.swift', `// TeamStatusModel.build( in a comment\nstruct X {}`)).toEqual([])
    expect(teamViewProblems('Tasks/Other.swift', 'ForEach(rows) { TeamStatusRowView(row: $0) }')).toHaveLength(1)
    expect(teamViewProblems('Tasks/Other.swift', 'ForEach(d.children ?? []) { Text($0.title) }')).toHaveLength(1)
    expect(teamViewProblems('Notes/N.swift', 'notes.children(of: path)')).toEqual([])
  })
})
