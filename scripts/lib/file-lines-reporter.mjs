/**
 * A vitest reporter that writes each test file's result as that file ends, one JSON line at
 * $WALNUT_FILE_LINES_OUT: { name, failed: [{ test, error }], passed: [test], ms }. The json reporter writes once, at
 * the end, so a run stopped at its time limit loses every file it had finished.
 *
 * The run ends once the file $WALNUT_FILE_LINES_STOP exists: a caller whose own work is done takes what there is.
 */
import fs from 'node:fs'
import { stripVTControlCharacters } from 'node:util'

const firstLines = (e) => stripVTControlCharacters(String(e?.message ?? e ?? '')).split('\n').map((l) => l.trimEnd()).filter(Boolean).slice(0, 6).join('\n')

export default class FileLinesReporter {
  constructor() {
    const stop = process.env.WALNUT_FILE_LINES_STOP
    if (stop) setInterval(() => { if (fs.existsSync(stop)) process.exit(143) }, 500).unref()
  }

  onTestModuleEnd(m) {
    const title = (t) => {
      const names = [t.name]
      for (let p = t.parent; p && p.type !== 'module'; p = p.parent) names.unshift(p.name)
      return names.join(' ')
    }
    const failed = [...m.children.allTests('failed')].map((t) => ({ test: title(t), error: firstLines(t.result().errors?.[0]) }))
    const passed = [...m.children.allTests('passed')].map(title)
    if (!failed.length && m.state() === 'failed') failed.push({ test: '<file failed outside its tests>', error: firstLines(m.errors()[0]) })
    const d = m.diagnostic()
    fs.appendFileSync(process.env.WALNUT_FILE_LINES_OUT, JSON.stringify({ name: m.moduleId, failed, passed, ms: Math.round(d.collectDuration + d.duration) }) + '\n')
  }
}
