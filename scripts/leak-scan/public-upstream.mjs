/**
 * Which commits of a push are already public in someone else's repository. A branch of a fork,
 * rebased onto its upstream, carries every upstream commit since the last push; those are not
 * ours to leak, and a word in them can match a private rule by chance.
 *
 * GitHub itself says what the upstream is and what it holds, asked without credentials. Nothing
 * local is believed: a remote named "upstream" can point anywhere, and url.insteadOf can send a
 * name elsewhere. The upstream's DEFAULT BRANCH alone counts: refs/pull/* holds what we pushed.
 * Any other answer, or none, exempts nothing.
 */
import { spawnSync } from 'node:child_process'

const API = 'https://api.github.com/repos/'
const SHA = /^[0-9a-f]{40}$/
const NAME = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/
const ASK_MS = 15_000
const FETCH_MS = 120_000

/** "owner/repo" of a github.com push url, or null. */
export function githubRepo(url) {
  const m = /^(?:https:\/\/(?:[^@/]+@)?github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)([^/]+\/[^/]+?)(?:\.git)?\/?$/i.exec(url ?? '')
  return m && NAME.test(m[1]) ? m[1] : null
}

async function ask(name) {
  const r = await fetch(API + name, { headers: { accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(ASK_MS) })
  if (r.status !== 200) throw new Error(`GitHub answered ${r.status} for ${name}`)
  return r.json()
}

/** { repo, branch, sha, owner } of the public upstream the pushed repository is a fork of; throws why not. */
export async function publicUpstream(pushUrl) {
  const name = githubRepo(pushUrl)
  if (!name) throw new Error('the push does not go to github.com')
  const mine = await ask(name)
  const parent = mine.fork === true ? mine.parent?.full_name : null
  if (!parent || !NAME.test(parent)) throw new Error(`${name} is not a fork`)
  const up = await ask(parent)
  if (up.private !== false) throw new Error(`${parent} is not public`)
  const owner = mine.owner?.login
  if (!owner || !up.owner?.login || owner.toLowerCase() === up.owner.login.toLowerCase()) throw new Error(`${parent} belongs to the same account`)
  const branch = up.default_branch
  if (!branch) throw new Error(`${parent} names no default branch`)
  const ref = await ask(`${parent}/git/ref/heads/${branch.split('/').map(encodeURIComponent).join('/')}`)
  if (ref.ref !== `refs/heads/${branch}` || ref.object?.type !== 'commit' || !SHA.test(ref.object.sha)) throw new Error(`${parent} did not say what ${branch} holds`)
  return { repo: parent, branch, sha: ref.object.sha, owner }
}

// Ancestry is read from the objects alone (their ids vouch for them), never from a commit-graph file.
function git(repo, args, timeout) {
  const r = spawnSync('git', ['-C', repo, '-c', 'core.commitGraph=false', ...args], { encoding: 'utf8', maxBuffer: 1 << 28, timeout, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } })
  return r.status === 0 ? r.stdout : null
}

/** A git identity "Name <address>" in lower case, split. */
function parts(who) {
  const m = /^(.*) <(.*)>$/.exec(who.toLowerCase())
  return m ? { name: m[1], address: m[2] } : { name: '', address: who.toLowerCase() }
}

/**
 * The commits of `units` ([{ commit, author, committer }]) the upstream already holds and we did
 * not write: { upstream, commits }. One signed by us stays judged even when upstream has it: we
 * are, by name or by address, whoever signs the commits upstream lacks, this repository's git
 * user, the fork's owner, and any signature `isOurs` knows. A stranger who shares a name with us
 * is judged too: that errs on the side of blocking.
 */
export async function publicCommits({ repo, pushUrl, range, units, isOurs = () => false }) {
  const upstream = await publicUpstream(pushUrl)
  if (git(repo, ['cat-file', '-e', `${upstream.sha}^{commit}`]) === null) {
    // by its id, so whatever answers can only hand over that very commit; no ref is written
    git(repo, ['-c', 'credential.helper=', 'fetch', '-q', '--no-tags', '--no-write-fetch-head', '--no-recurse-submodules', '--no-auto-maintenance', '--refmap=', `https://github.com/${upstream.repo}.git`, upstream.sha], FETCH_MS)
  }
  const list = git(repo, ['rev-list', range, `^${upstream.sha}`, '--'])
  if (list === null) throw new Error(`could not read ${upstream.repo} ${upstream.branch} here (${upstream.sha.slice(0, 10)}); fetch it, then push again`)
  const unpublished = new Set(list.split('\n').filter(Boolean))

  const owner = upstream.owner.toLowerCase()
  const mine = (key) => (git(repo, ['config', '--get', key]) ?? '').trim().toLowerCase()
  const addresses = new Set([mine('user.email')])
  const names = new Set([mine('user.name'), owner])
  for (const u of units) {
    if (!unpublished.has(u.commit)) continue
    for (const { name, address } of [parts(u.author), parts(u.committer)]) {
      if (address === 'noreply@github.com') continue // GitHub's own signature on what is merged on its site
      addresses.add(address)
      names.add(name)
    }
  }
  names.delete('')
  const signedByUs = (who) => {
    const { name, address } = parts(who)
    return isOurs(who) || addresses.has(address) || names.has(name) || address.replace(/^\d+\+/, '') === `${owner}@users.noreply.github.com`
  }
  const commits = new Set(units.filter((u) => !unpublished.has(u.commit) && !signedByUs(u.author) && !signedByUs(u.committer)).map((u) => u.commit))
  return { upstream, commits }
}
