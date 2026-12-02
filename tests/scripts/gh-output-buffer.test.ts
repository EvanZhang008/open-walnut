/**
 * Every script that runs `gh` and reads its answer whole gives the answer room for GitHub's size.
 *
 * 2026-12-02, run 46936850242 of ci-start.yml: a page of 100 real runs of a workflow is megabytes,
 * past the 1 MB of output Node gives a child process by default (execFileSync, spawnSync), and every
 * follower dispatch of the run failed with `spawnSync gh ENOBUFS`. The fake gh of the tests answered
 * with a few runs, so no test saw it. The guard: a call that starts `gh` names its maxBuffer on the
 * same line.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = path.resolve(import.meta.dirname, '../..')
const walk = (dir: string): string[] => fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? (e.name === 'node_modules' ? [] : walk(path.join(dir, e.name))) : /\.m?[jt]s$/.test(e.name) ? [path.join(dir, e.name)] : [])

/** A call that starts gh: execFileSync('gh', ...), spawnSync("gh", ...), or a wrapper of them called the same way. */
const START = /\b(?:execFileSync|spawnSync|execFile|execSync|run)\(\s*['"]gh['"]\s*,/

describe('a gh answer read whole has room for its size', () => {
  const sites = walk('scripts').flatMap((rel) =>
    fs.readFileSync(path.join(ROOT, rel), 'utf8').split('\n').map((line, i) => ({ at: `${rel}:${i + 1}`, line })).filter((s) => START.test(s.line)))

  it('finds the gh calls of the CI scripts', () => {
    for (const f of ['scripts/ci-start.mjs', 'scripts/ci-runner-retry.mjs', 'scripts/ci-gate.mjs']) {
      expect(sites.some((s) => s.at.startsWith(`${f}:`)), f).toBe(true)
    }
  })

  it('every one names its maxBuffer', () => {
    expect(sites.filter((s) => !/maxBuffer:/.test(s.line)).map((s) => `${s.at}: give it maxBuffer (256 << 20), as GitHub's lists run to megabytes`)).toEqual([])
  })
})
