/**
 * A task's link record (Task.link_record): every link the task ever had, with how it got there.
 * The task's link tags are the few that matter now (at most three, link-tags.ts), and a session's
 * list drops a merged review from them; the record keeps it, so "which task made this review" has an
 * answer long after.
 *
 *   made    a command of one of the task's sessions created it (link-made-hook.ts), or the console
 *           opened it from the session: written at that moment, never worked out later from words;
 *   linked  anything else that put it on the task (a person, a session's list, a pasted URL).
 *
 * A create Walnut cannot see (another tool than the session's shell, a session on the companion while
 * the leader is away) leaves no `made`: an answer without a maker says "no record", never "nobody".
 * `made` is a fact and stays; a `linked` entry leaves when a person takes the link off. Browser-safe
 * and pure: the writes are task-manager.ts updateTask's.
 */

import { canonicalLinkUrl, linkTagKey, linkTargetOfTag, linkTagsInText, type LinkPattern } from './link-tags.js'

export interface LinkRecord {
  /** The URL or file path, as the tag holds it. */
  target: string
  /** The link's kind, the tag's key (`cr`, `pr`, `ticket`, `plan`). */
  key: string
  how: 'made' | 'linked'
  /** ISO time: for `made`, when the command that created it ended; absent for a link that was on
   *  the task before Walnut kept a record. */
  at?: string
  /** `linked`: put there by a person or by an agent (Walnut's own reading of a session included). */
  by?: 'user' | 'agent'
}

export const LINK_RECORD_MAX = 100

/** `record` with each tag's link added; `made` is written over `linked`, never the other way, and a
 *  link already there keeps its time. The same array when nothing changed. Past the cap the oldest
 *  `linked` entries go first. */
export function recordLinks(record: readonly LinkRecord[] | undefined, tags: readonly string[], how: LinkRecord['how'], at: string | undefined, by?: LinkRecord['by']): readonly LinkRecord[] {
  const now = record ?? []
  let out: LinkRecord[] | null = null
  for (const tag of tags) {
    const target = linkTargetOfTag(tag)
    if (!target) continue
    const list: LinkRecord[] = out ?? [...now]
    const i = list.findIndex((r) => r.target === target)
    if (i >= 0 && (list[i]!.how === 'made' || how === 'linked')) continue
    const entry: LinkRecord = { target, key: linkTagKey(tag) ?? 'link', how, ...(at ? { at } : {}), ...(how === 'linked' && by ? { by } : {}) }
    if (i >= 0) list[i] = entry
    else list.push(entry)
    out = list
  }
  if (!out) return now
  while (out.length > LINK_RECORD_MAX) {
    const i = out.findIndex((r) => r.how === 'linked')
    out.splice(i < 0 ? 0 : i, 1)
  }
  return out
}

/** `record` without the `linked` entries of the targets a person took off. */
export function forgetLinks(record: readonly LinkRecord[] | undefined, targets: ReadonlySet<string>): readonly LinkRecord[] {
  return (record ?? []).filter((r) => r.how === 'made' || !targets.has(r.target))
}

/** What a search names when the whole of it is one link: its URL, or an id a person would give it.
 *  `needle`: lowercase text every such link holds, so a scan of the board skips the rest unparsed. */
export type LinkQuery = ({ url: string } | { id: string; repo?: string; commit?: true }) & { needle: string }

/** `CR-1042`, `ENG-12`: a review's or a tracker's id, a part of its page's path. */
const PATH_ID_RE = /^[a-z][a-z0-9]*-\d+$/
/** `app#57`, `acme/app#57`: a pull request or issue of a forge. */
const FORGE_ID_RE = /^((?:[\w.-]+\/)?[\w.-]+)#(\d+)$/
/** `1a2b3c4`, `app@1a2b3c4`, `acme/app@1a2b3c4`: a commit, short or whole. */
const COMMIT_ID_RE = /^(?:((?:[\w.-]+\/)?[\w.-]+)@)?([0-9a-f]{7,40})$/
/** A commit's page: what comes before its hash, and the hash. */
const COMMIT_URL_RE = /^(.*\/commits?\/)([0-9a-f]{7,40})$/
const FORGE_URL_RE = /^https?:\/\/[^/]+\/(.+?)\/(?:-\/)?(?:pull|merge_requests|issues)\/(\d+)$/
const HASH_HEAD = 7

export function linkQuery(q: string, patterns: readonly LinkPattern[]): LinkQuery | undefined {
  const text = q.trim()
  if (!text || /\s/.test(text)) return undefined
  if (/^https?:\/\//i.test(text)) {
    const tag = linkTagsInText(text, patterns)[0]
    const url = (tag ? linkTargetOfTag(tag) : canonicalLinkUrl(text))?.toLowerCase()
    if (!url) return undefined
    const commit = COMMIT_URL_RE.exec(url)
    return { url, needle: commit ? commit[1] + commit[2]!.slice(0, HASH_HEAD) : url }
  }
  const id = text.toLowerCase()
  if (PATH_ID_RE.test(id)) return { id, needle: id }
  const forge = FORGE_ID_RE.exec(id)
  if (forge) return { id: forge[2]!, repo: forge[1]!, needle: `/${forge[2]}` }
  const commit = COMMIT_ID_RE.exec(id)
  // A bare word of digits is a number, not a commit.
  if (commit && (commit[1] || /[a-f]/.test(id)) && /\d/.test(commit[2]!)) return { id: commit[2]!, ...(commit[1] ? { repo: commit[1] } : {}), commit: true, needle: `/${commit[2]!.slice(0, HASH_HEAD)}` }
  return undefined
}

/** One hash is the head of the other: git prints a push's short one, a page has the whole. */
const sameHash = (a: string, b: string) => a.startsWith(b) || b.startsWith(a)
const inRepo = (path: string, repo: string) => path === repo || path.endsWith(`/${repo}`)

/** Whether `target` is the link asked for: by its own address, never by the label a pill shows,
 *  which is cut to fit. Letter case never tells two links of a forge or tracker apart. */
export function isLinkAsked(target: string, query: LinkQuery): boolean {
  const t = target.toLowerCase()
  if (!t.includes(query.needle)) return false
  if ('url' in query) {
    if (t === query.url) return true
    const a = COMMIT_URL_RE.exec(t)
    const b = COMMIT_URL_RE.exec(query.url)
    return !!a && !!b && a[1] === b[1] && sameHash(a[2]!, b[2]!)
  }
  if (query.commit) {
    const c = COMMIT_URL_RE.exec(t)
    return !!c && sameHash(c[2]!, query.id) && (!query.repo || inRepo(c[1]!.replace(/\/(?:-\/)?commits?\/$/, ''), query.repo))
  }
  if (query.repo) {
    const f = FORGE_URL_RE.exec(t)
    return !!f && f[2] === query.id && inRepo(f[1]!, query.repo)
  }
  return /^https?:/.test(t) && t.split(/[/?]/).includes(query.id)
}

/** One task's part in a link. */
export interface LinkHolder { id: string; title: string; phase?: string; at?: string }
/** One link the search named, with who made it (null: nothing on record says) and who only holds it. */
export interface LinkFound { target: string; kind: string; made_by: LinkHolder | null; /** The open threads whose work the maker does, where it keeps them or its lead does. */ threads?: Array<{ id: string; title: string; node: string }>; also_changed_by?: LinkHolder[]; linked_on?: LinkHolder[] }

interface HolderTask { id: string; title: string; phase?: string; tags?: readonly string[]; link_record?: readonly LinkRecord[] }
const LINKS_FOUND_MAX = 5
const HOLDERS_MAX = 10

/** One commit held under its short hash by one task and its whole hash by another is one link: the
 *  longer address takes both. */
function mergeCommits(found: Map<string, { kind: string; made: LinkHolder[]; linked: LinkHolder[] }>): void {
  const all = [...found.keys()].sort((a, b) => b.length - a.length)
  for (const short of all) {
    const s = COMMIT_URL_RE.exec(short.toLowerCase())
    const whole = s && all.find((x) => x.length > short.length && found.has(x) && x.toLowerCase().startsWith(short.toLowerCase()))
    if (!whole) continue
    const from = found.get(short)!
    const into = found.get(whole)!
    into.made.push(...from.made)
    into.linked.push(...from.linked.filter((h) => !into.made.some((m) => m.id === h.id) && !into.linked.some((l) => l.id === h.id)))
    into.linked = into.linked.filter((h) => !into.made.some((m) => m.id === h.id))
    found.delete(short)
  }
}

/** Every link the tasks hold or made that `query` names. The first task that made it is its maker; a
 *  later one that did (a new revision of the same review) is listed beside it. */
export function findLinks(tasks: readonly HolderTask[], query: LinkQuery): LinkFound[] {
  const found = new Map<string, { kind: string; made: LinkHolder[]; linked: LinkHolder[] }>()
  const written = new Map<string, string>()
  for (const t of tasks) {
    const seen = new Set<string>()
    const add = (target: string, key: string, r?: LinkRecord) => {
      if (seen.has(target.toLowerCase()) || !isLinkAsked(target, query)) return
      seen.add(target.toLowerCase())
      // One link written in two letter cases is one: the first task's writing of it stands.
      const as = written.get(target.toLowerCase()) ?? target
      written.set(target.toLowerCase(), as)
      const f = found.get(as) ?? { kind: key, made: [], linked: [] }
      found.set(as, f)
      ;(r?.how === 'made' ? f.made : f.linked).push({ id: t.id, title: t.title, ...(t.phase ? { phase: t.phase } : {}), ...(r?.at ? { at: r.at } : {}) })
    }
    for (const r of t.link_record ?? []) add(r.target, r.key, r)
    // A link tagged before Walnut kept a record: on the task, with nothing said of who made it.
    for (const tag of t.tags ?? []) {
      if (!tag.toLowerCase().includes(query.needle)) continue
      const target = linkTargetOfTag(tag)
      if (target) add(target, linkTagKey(tag) ?? 'link')
    }
  }
  const byTime = (a: LinkHolder, b: LinkHolder) => (a.at ?? '').localeCompare(b.at ?? '')
  mergeCommits(found)
  return [...found].slice(0, LINKS_FOUND_MAX).map(([target, f]) => {
    const made = f.made.sort(byTime)
    return {
      target, kind: f.kind, made_by: made[0] ?? null,
      ...(made.length > 1 ? { also_changed_by: made.slice(1, HOLDERS_MAX) } : {}),
      ...(f.linked.length ? { linked_on: f.linked.sort(byTime).slice(0, HOLDERS_MAX) } : {}),
    }
  })
}
