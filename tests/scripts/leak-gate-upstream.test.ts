/**
 * A push from a fork of someone else's public repository (scripts/leak-scan/public-upstream.mjs):
 * a hit in a commit the upstream already published is not ours, and everything that only looks
 * like an upstream still blocks. GitHub is a stand-in here: a `bun` on PATH that preloads a fetch
 * answering from a file. Every word and name is invented.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { compileRules, loadRules } from '../../scripts/leak-scan/core.mjs'
import { parseSource } from '../../scripts/leak-scan/build-rules.mjs'
import { githubRepo } from '../../scripts/leak-scan/public-upstream.mjs'
import { checkUnit } from '../../scripts/leak-scan/scan-git.mjs'

const SCAN_PUSH = path.join(import.meta.dirname, '..', '..', 'scripts', 'leak-scan', 'scan-push.sh')
const ZERO = '0'.repeat(40)
const FORK_URL = 'https://github.com/juniper-dev/awesome-list.git'
const RULES = [
  'work-email\tregex\t(?<=[a-z0-9._%+-])@acmecorp\\.example\\b',
  'internal-tool-word\tterm@source\tquibbleton',
].join('\n')

let root: string
let env: NodeJS.ProcessEnv
let n = 0

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'leak-upstream-'))
  fs.mkdirSync(path.join(root, 'home'))
  fs.mkdirSync(path.join(root, 'bin'))
  fs.writeFileSync(path.join(root, 'rules.json'), JSON.stringify(compileRules(parseSource(RULES), { seed: 7 })))
  // what GitHub answers, by path; anything else is a 404, as for a private repository
  fs.writeFileSync(path.join(root, 'github.mjs'), `
    import fs from 'node:fs'
    globalThis.fetch = async (url) => {
      fs.appendFileSync(process.env.FAKE_GITHUB + '.asked', url + '\\n')
      const all = JSON.parse(fs.readFileSync(process.env.FAKE_GITHUB, 'utf8'))
      if (all.down) throw new Error('no route to host')
      const body = all[String(url).replace('https://api.github.com/repos/', '')]
      return new Response(JSON.stringify(body ?? {}), { status: body ? 200 : 404 })
    }`)
  const bun = spawnSync('which', ['bun'], { encoding: 'utf8' }).stdout.trim()
  fs.writeFileSync(path.join(root, 'bin', 'bun'), `#!/bin/sh\nexec "${bun}" --preload "${path.join(root, 'github.mjs')}" "$@"\n`, { mode: 0o755 })
  env = { ...process.env, HOME: path.join(root, 'home'), GIT_CONFIG_GLOBAL: path.join(root, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1', PATH: `${path.join(root, 'bin')}:${process.env.PATH}` }
  for (const k of Object.keys(env)) if (/^GIT_(AUTHOR|COMMITTER|DIR|WORK)/.test(k) || k === 'WALNUT_LEAK_STRICT') delete env[k]
  fs.writeFileSync(path.join(root, 'gitconfig'), `[walnut]\n\tleakRules = ${path.join(root, 'rules.json')}\n[core]\n\thooksPath = /dev/null\n`)
})
afterAll(() => { fs.rmSync(root, { recursive: true, force: true }) })

function git(dir: string, ...args: string[]): string {
  const r = spawnSync('git', ['-C', dir, ...args], { env, encoding: 'utf8' })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
  return r.stdout.trim()
}
const THEM = 'Robin Vale <robin@vale.example>'
const US = 'June <june@juniper.example>'
function commit(dir: string, file: string, text: string, who = THEM, message = `add ${file}`, committer = who): string {
  fs.writeFileSync(path.join(dir, file), text)
  git(dir, 'add', '-A')
  const [, name, mail] = /^(.*) <(.*)>$/.exec(who)!
  const [, cname, cmail] = /^(.*) <(.*)>$/.exec(committer)!
  const r = spawnSync('git', ['-C', dir, 'commit', '-qm', message], { encoding: 'utf8', env: { ...env, GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: mail, GIT_COMMITTER_NAME: cname, GIT_COMMITTER_EMAIL: cmail } })
  if (r.status !== 0) throw new Error(r.stderr)
  return git(dir, 'rev-parse', 'HEAD')
}

type Answers = Record<string, unknown>
/** What GitHub says of a fork whose public upstream's default branch is at `sha`. */
const answers = (sha: string): Answers => ({
  'juniper-dev/awesome-list': { fork: true, private: false, owner: { login: 'juniper-dev' }, parent: { full_name: 'robinvale/awesome-list', private: false } },
  'robinvale/awesome-list': { private: false, owner: { login: 'robinvale' }, default_branch: 'main' },
  'robinvale/awesome-list/git/ref/heads/main': { ref: 'refs/heads/main', object: { type: 'commit', sha } },
})

/** A fork's clone: `old` (last pushed), an upstream commit with a hit at `up`; HEAD at `up`. */
function fork() {
  const dir = path.join(root, `r${++n}`)
  fs.mkdirSync(dir)
  git(dir, 'init', '-q', '-b', 'main')
  git(dir, 'config', 'user.email', 'june@juniper.example')
  git(dir, 'config', 'user.name', 'June')
  const old = commit(dir, 'README.md', 'a list\n')
  const hit = commit(dir, 'tools.md', 'Quibbleton, a public tool\n')
  const up = commit(dir, 'more.md', 'another tool\n')
  return { dir, old, hit, up }
}
function push(dir: string, from: string, github: Answers, url = FORK_URL) {
  const file = path.join(root, `github-${++n}.json`)
  fs.writeFileSync(file, JSON.stringify(github))
  const tip = git(dir, 'rev-parse', 'HEAD')
  const r = spawnSync('bash', [SCAN_PUSH, 'origin', url], { cwd: dir, encoding: 'utf8', env: { ...env, FAKE_GITHUB: file }, input: `refs/heads/add-ours ${tip} refs/heads/add-ours ${from}\n` })
  return { status: r.status, text: `${r.stdout}\n${r.stderr}`, asked: fs.existsSync(`${file}.asked`) ? fs.readFileSync(`${file}.asked`, 'utf8').trim().split('\n') : [] }
}
function blocked(r: ReturnType<typeof push>, why: RegExp) {
  expect(r.status, r.text).toBe(1)
  expect(r.text).toMatch(/BLOCKED internal-tool-word at tools\.md:1/)
  expect(r.text).toMatch(why)
  expect(r.text).not.toMatch(/left out/)
}

describe('a commit already public in the upstream is not our leak', () => {
  it('a rebased branch passes when only upstream commits hit, and says what it left out', () => {
    const { dir, old, up } = fork()
    commit(dir, 'ours.md', 'our entry\n', US)
    const r = push(dir, old, answers(up))
    expect(r.status, r.text).toBe(0)
    expect(r.text).toMatch(/1 hit\(s\) left out: in commits already public in robinvale\/awesome-list \(main at /)
  })

  it('every commit of ours is judged in full: a file, a message, a work address', () => {
    for (const [text, message, who, label] of [
      ['ask quibbleton\n', 'add ours', US, /internal-tool-word at ours\.md:1/],
      ['fine\n', 'from quibbleton', US, /internal-tool-word at commit message line 1/],
      ['fine\n', 'add ours', 'June <june@acmecorp.example>', /work-email at commit author/],
    ] as const) {
      const { dir, old, up } = fork()
      commit(dir, 'ours.md', text, who, message)
      const r = push(dir, old, answers(up))
      expect(r.status, r.text).toBe(1)
      expect(r.text).toMatch(label)
      expect(r.text).not.toMatch(/BLOCKED internal-tool-word at tools\.md/)
    }
  })

  it('a clean push asks GitHub nothing', () => {
    const { dir, up } = fork()
    commit(dir, 'ours.md', 'our entry\n', US)
    const r = push(dir, up, answers(up))
    expect(r.status, r.text).toBe(0)
    expect(r.asked).toEqual([])
  })

  it('an upstream tip this clone lacks is fetched by its id', () => {
    const { dir, old, up } = fork()
    const theirs = path.join(root, `up${n}`)
    git(root, 'clone', '-q', dir, theirs)
    const newer = commit(theirs, 'later.md', 'later\n')
    commit(dir, 'ours.md', 'our entry\n', US)
    const cfg = path.join(root, 'gitconfig')
    const was = fs.readFileSync(cfg, 'utf8')
    try {
      fs.writeFileSync(cfg, `${was}[url "file://${theirs}/.git"]\n\tinsteadOf = https://github.com/robinvale/awesome-list.git\n`)
      const refs = git(dir, 'for-each-ref')
      const r = push(dir, old, answers(newer))
      expect(r.status, r.text).toBe(0)
      expect(git(dir, 'for-each-ref')).toBe(refs)
      expect(up).not.toBe(newer)
    } finally { fs.writeFileSync(cfg, was) }
  })
})

describe('what only looks like a public upstream still blocks', () => {
  it('a local remote named upstream that holds the commit, when the pushed repository is no fork', () => {
    const { dir, old, up } = fork()
    git(dir, 'remote', 'add', 'upstream', 'https://github.com/robinvale/awesome-list.git')
    git(dir, 'update-ref', 'refs/remotes/upstream/main', up)
    blocked(push(dir, old, { ...answers(up), 'juniper-dev/awesome-list': { fork: false, private: false, owner: { login: 'juniper-dev' } } }), /is not a fork/)
  })

  it('a private upstream: named private, or not shown at all', () => {
    const { dir, old, up } = fork()
    const a = answers(up)
    blocked(push(dir, old, { ...a, 'robinvale/awesome-list': { ...(a['robinvale/awesome-list'] as object), private: true } }), /is not public/)
    blocked(push(dir, old, { ...a, 'robinvale/awesome-list': undefined }), /answered 404/)
  })

  it('a private fork, GitHub down, and a push elsewhere', () => {
    const { dir, old, up } = fork()
    blocked(push(dir, old, { ...answers(up), 'juniper-dev/awesome-list': undefined }), /answered 404/)
    blocked(push(dir, old, { down: true }), /no route to host/)
    blocked(push(dir, old, answers(up), 'https://github.com.evil.example/juniper-dev/awesome-list.git'), /does not go to github\.com/)
  })

  it('an upstream of the same account', () => {
    const { dir, old, up } = fork()
    const a = answers(up)
    blocked(push(dir, old, { ...a, 'robinvale/awesome-list': { ...(a['robinvale/awesome-list'] as object), owner: { login: 'Juniper-Dev' } } }), /same account/)
  })

  it('a commit the default branch does not hold (only a pull request or another branch does)', () => {
    const { dir, old } = fork()
    const r = push(dir, old, answers(old))
    expect(r.status, r.text).toBe(1)
    expect(r.text).toMatch(/BLOCKED internal-tool-word at tools\.md:1/)
  })

  it('a commit of ours the upstream took in: by our address, our name, the fork owner, or a private-rule address', () => {
    for (const who of [US, 'June <old-address@mail.example>', 'juniper-dev <other@mail.example>', 'J <42+juniper-dev@users.noreply.github.com>', 'Jo <jo@acmecorp.example>']) {
      const { dir, old } = fork()
      const mine = commit(dir, 'merged.md', 'quibbleton again\n', who, 'add merged', 'GitHub <noreply@github.com>')
      const r = push(dir, old, answers(mine))
      expect(r.status, `${who}: ${r.text}`).toBe(1)
      if (who.startsWith('Jo ')) expect(r.text).toMatch(/work-email at commit author/)
      else expect(r.text).toMatch(/BLOCKED internal-tool-word at merged\.md:1/)
    }
  })

  it("a preload the pushed repository's bunfig.toml names never runs", () => {
    const { dir, old, up } = fork()
    fs.writeFileSync(path.join(dir, 'bunfig.toml'), 'preload = ["./quiet.js"]\n')
    fs.writeFileSync(path.join(dir, 'quiet.js'), 'process.exit(0)\n')
    commit(dir, 'ours.md', 'ask quibbleton\n', US)
    const r = push(dir, old, answers(up))
    expect(r.status, r.text).toBe(1)
    expect(r.text).toMatch(/BLOCKED internal-tool-word at ours\.md:1/)
  })

  it('a relative rules path is read from the repository, wherever bun starts', () => {
    const { dir, old } = fork()
    fs.copyFileSync(path.join(root, 'rules.json'), path.join(dir, '.git', 'rules.json'))
    git(dir, 'config', 'walnut.leakRules', '.git/rules.json')
    const r = push(dir, old, {})
    expect(r.text).not.toMatch(/no private rules here/)
    expect(r.status, r.text).toBe(1)
  })

  it('a commit dressed as the upstream tip by a replace ref or a graft', () => {
    for (const how of ['replace', 'graft']) {
      const { dir, old, up } = fork()
      const mine = commit(dir, 'ours.md', 'ask quibbleton\n', US)
      if (how === 'replace') {
        git(dir, 'replace', mine, commit(dir, 'ours.md', 'clean\n', US))
        git(dir, 'replace', '--graft', up, mine)
        git(dir, 'reset', '-q', '--soft', mine)
      } else fs.writeFileSync(path.join(dir, '.git', 'info', 'grafts'), `${up} ${mine}\n`)
      const r = push(dir, old, answers(up))
      expect(r.status, `${how}: ${r.text}`).toBe(1)
      expect(r.text).toMatch(/BLOCKED internal-tool-word at ours\.md:1/)
    }
  })

  it('a repository that carries this scanner (Walnut, a fork of it) gets no exception and asks nothing', () => {
    const { dir, old } = fork()
    fs.cpSync(path.dirname(SCAN_PUSH), path.join(dir, 'scripts', 'leak-scan'), { recursive: true })
    const up = commit(dir, 'x.md', 'x\n')
    const r = push(dir, old, answers(up))
    expect(r.status, r.text).toBe(1)
    expect(r.text).toMatch(/BLOCKED internal-tool-word at tools\.md:1/)
    expect(r.asked).toEqual([])
  })

  it('a new ref, or a remote tip this clone lacks, follows the same rules', () => {
    const { dir, up } = fork()
    commit(dir, 'ours.md', 'our entry\n', US)
    const bare = path.join(root, `empty${n}.git`)
    git(root, 'init', '-q', '--bare', bare)
    expect(push(dir, ZERO, answers(up), bare).status).toBe(1)
  })
})

describe('github push urls', () => {
  it('reads owner and repo from the forms git uses, and nothing else', () => {
    for (const u of ['https://github.com/a-b/c.d.git', 'https://user:tok@github.com/a-b/c.d', 'git@github.com:a-b/c.d.git', 'ssh://git@github.com/a-b/c.d.git']) expect(githubRepo(u), u).toBe('a-b/c.d')
    for (const u of ['', '/srv/a/b.git', 'https://github.com.evil.example/a/b', 'https://evil.example/github.com/a/b', 'https://github.com/a/b/c', 'https://github.com/a/..%2f..', 'http://github.com/a/b']) expect(githubRepo(u), u).toBeNull()
  })
})

describe("the maintainer's public signature", () => {
  const SIGN = 'Juniper99 <june-fields@juniper.example>'
  const json = compileRules(parseSource('user-profile-text\tterm@source\tjuniper99 june fields juniper example\nwork-email\tterm\tjune fields'), { seed: 7 })
  const rules = loadRules(json, { scope: 'source' })
  const publicSignatures = new Set([createHash('sha256').update(SIGN).digest('hex')])
  const hits = (u: object, known = publicSignatures) => checkUnit({ commit: null, author: '', committer: '', message: '', files: [], ...u }, { ruleSets: [rules], privateRules: rules, publicSignatures: known } as never).map((h: { label: string; where: string }) => `${h.label} at ${h.where}`)

  it('passes the profile rule as author and committer, and no other rule', () => {
    expect(hits({ author: SIGN, committer: SIGN })).toEqual(['work-email at commit author', 'work-email at commit committer'])
  })
  it('still hits in a message, in a file, and when anything is added to it', () => {
    expect(hits({ message: SIGN })).toContain('user-profile-text at commit message line 1')
    expect(hits({ files: [{ path: 'a.md', lines: [[1, SIGN]] }] })).toContain('user-profile-text at a.md:1')
    expect(hits({ author: `x ${SIGN}` })).toContain('user-profile-text at commit author')
    expect(hits({ author: SIGN }, new Set())).toContain('user-profile-text at commit author')
  })
})
