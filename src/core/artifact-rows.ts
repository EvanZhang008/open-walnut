/**
 * What a thread or a task holds (reviews, tickets, documents, links), as the rows every surface draws:
 * the thread card's head, its list, the task's list, the phone (experiment `artifacts_shown`).
 *
 * Nothing is stored here. A task's links are its link tags and its link record (link-record.ts); a
 * thread's are its own `artifacts` and those of the tasks that do its work, read when drawn, so one
 * link is kept once. Who made a link comes from the record alone; a link with none says so.
 * Browser-safe and pure: the card draws its first frame from the rows of the tasks it has loaded, and
 * the server's answer (artifacts-read.ts), made by the same function, takes its place.
 */
import { changePillState, changeSettled, type ChangeSnapshot, type ChangeTone } from './changes/model.js'
import { canonicalLinkPath, isGenericLinkKey, linkEntriesFromField, linkKindGroup, linkTagKey, linkTagNames, linkTargetOfTag, pathKind, type LinkKindGroup, type LinkPattern, type LinkRecord } from './link-tags.js'

/** The task or the person who put a link there. */
export interface ArtifactBy { id: string; title: string }

export interface ArtifactRow {
  /** The link as a tag (`cr:https://…`), what the shared pill draws. */
  tag: string
  /** Its URL or its file path. */
  target: string
  group: LinkKindGroup
  name: string
  /** The change's title, or the name given beside an id. */
  title?: string
  status?: { tone: ChangeTone; text: string }
  /** No read moves its status any more (merged, deployed, closed). */
  settled?: true
  /** `made`: on record as created by `by`. `linked`: put there by `by` (absent: by the user, or `unknown`). */
  how: 'made' | 'linked'
  by?: ArtifactBy
  /** `linked` with no `by`: the user did it, or nothing on record says who. */
  who?: 'user' | 'unknown'
  at?: string
  /** The task whose tag it is now: its change snapshot is the live one. */
  task?: string
  /** It is on the thread itself, not on one of its tasks alone. */
  own?: true
  /** It can be taken off here: it is on this thread itself, or on this task, which did not make it. */
  off?: true
}

export interface ArtifactTask {
  id: string
  title: string
  tags?: readonly string[]
  link_names?: Readonly<Record<string, string>>
  link_record?: readonly LinkRecord[]
  change_status?: Readonly<Record<string, ChangeSnapshot>>
}

/** A link kept on the thread itself (thread_update artifacts), as a tag. */
export interface OwnArtifact { tag: string; title?: string; byUser?: boolean }

/** A link as someone gave it (a URL or a file path, any file: they chose it), as the tag it is kept
 *  under, with the name they gave it. Undefined when the text is neither. */
export function artifactTag(text: string, patterns: readonly LinkPattern[]): { tag: string; name?: string } | undefined {
  const line = text.trim()
  if (!line || line.includes('\n')) return undefined
  const path = canonicalLinkPath(line)
  if (path) return { tag: `${pathKind(path)}:${path}` }
  if (!/https?:\/\//i.test(line)) return undefined
  const hit = linkEntriesFromField(line, patterns)[0]
  if (!hit || !isGenericLinkKey(linkTagKey(hit.tag) ?? '')) return hit
  // A page no pattern knows, whose address ends in an id people name it by: a review or a ticket.
  const id = /\/([A-Z][A-Z0-9]*)-\d+\/?(?:[?#].*)?$/.exec(linkTargetOfTag(hit.tag) ?? '')?.[1]
  return id ? { ...hit, tag: `${id === 'CR' ? 'cr' : 'ticket'}:${linkTargetOfTag(hit.tag)}` } : hit
}

/** What a thread keeps for itself, as tags. A `ref` that is no URL or path (a bare review id) opens
 *  nothing, so no card draws it; thread_get still answers it. */
export function ownArtifacts(kept: readonly { kind: string; ref: string; title?: string; by?: 'user' }[] | undefined, patterns: readonly LinkPattern[]): OwnArtifact[] {
  return (kept ?? []).flatMap((a) => {
    const hit = artifactTag(a.ref, patterns)
    if (!hit) return []
    const target = linkTargetOfTag(hit.tag)!
    // A review its writer named as one stays a review where no pattern knows its site.
    const tag = a.kind === 'cr' && isGenericLinkKey(linkTagKey(hit.tag) ?? '') ? `cr:${target}` : hit.tag
    return [{ tag, ...(a.title ? { title: a.title } : {}), ...(a.by === 'user' ? { byUser: true } : {}) }]
  })
}

/** What a card's head lists before "+N". */
export const ARTIFACTS_IN_HEAD = 3

const settledRow = (snap: ChangeSnapshot) => changeSettled(snap) || (snap.review?.state === 'merged' && !snap.deploy)

/** What the user acts on first: a change still moving, then a ticket, then what is over, then words to read. */
function rank(r: ArtifactRow): number {
  if (r.group === 'review') return r.settled ? 2 : 0
  if (r.group === 'ticket') return 1
  return r.group === 'doc' ? 3 : 4
}

/** The rows of `tasks` (and of the thread's `own` links), one per link: a maker's says who made it,
 *  over a task that only holds it. `makerOf`: who made a link, looked up beyond these tasks. */
export function artifactRows(tasks: readonly ArtifactTask[], own: readonly OwnArtifact[] = [], makerOf?: (target: string) => (ArtifactBy & { at?: string }) | undefined): ArtifactRow[] {
  const rows = new Map<string, ArtifactRow>()
  const put = (r: ArtifactRow) => {
    const key = r.target.toLowerCase()
    const had = rows.get(key)
    if (!had) { rows.set(key, r); return }
    const made = had.how === 'made' && (r.how !== 'made' || (had.at ?? '') <= (r.at ?? ''))
    const first = made || r.how !== 'made' ? had : r
    const other = first === had ? r : had
    // The row keeps who made it; the live status and a title come from whichever has them.
    rows.set(key, { ...first, ...(first.task || !other.task ? {} : { task: other.task }), ...(first.status || !other.status ? {} : { status: other.status, ...(other.settled ? { settled: true as const } : {}) }), ...(first.title || !other.title ? {} : { title: other.title }) })
  }
  for (const t of tasks) {
    const tags = (t.tags ?? []).filter((tag) => linkTargetOfTag(tag))
    const onTask = new Set(tags.map((tag) => linkTargetOfTag(tag)!))
    const record = t.link_record ?? []
    const byTarget = new Map(record.map((r) => [r.target, r]))
    const all = [...tags, ...record.filter((r) => !onTask.has(r.target)).map((r) => `${r.key}:${r.target}`)]
    const names = linkTagNames(all, t.link_names)
    for (const tag of all) {
      const target = linkTargetOfTag(tag)
      if (!target) continue
      const r = byTarget.get(target)
      const snap = t.change_status?.[target]
      const read = snap && (snap.checkedAt || snap.error) ? snap : undefined
      const status = read ? changePillState(read) : r?.end
      const title = read?.title ?? r?.title
      put({
        tag, target, group: linkKindGroup(linkTagKey(tag) ?? 'link'), name: names.get(tag) ?? target,
        ...(title ? { title } : {}),
        ...(status ? { status } : {}),
        ...(status && (read ? settledRow(read) : true) ? { settled: true as const } : {}),
        how: r?.how ?? 'linked',
        ...(!r || r.how === 'linked' ? (r?.by === 'user' ? { who: 'user' as const } : r?.by === 'agent' ? { by: { id: t.id, title: t.title } } : { who: 'unknown' as const }) : { by: { id: t.id, title: t.title } }),
        ...(r?.at ? { at: r.at } : {}),
        ...(onTask.has(target) ? { task: t.id } : {}),
      })
    }
  }
  for (const o of own) {
    const target = linkTargetOfTag(o.tag)
    if (!target) continue
    const names = linkTagNames([o.tag], o.title ? { [target]: o.title } : undefined)
    put({ tag: o.tag, target, group: linkKindGroup(linkTagKey(o.tag) ?? 'link'), name: names.get(o.tag) ?? target, how: 'linked', who: o.byUser ? 'user' : 'unknown', own: true, off: true })
    const r = rows.get(target.toLowerCase())!
    if (!r.own) rows.set(target.toLowerCase(), { ...r, own: true, off: true })
  }
  if (makerOf) {
    for (const [key, r] of rows) {
      // The first on record made it; a task that pushed a later revision changed it.
      const m = makerOf(r.target)
      if (!m || (r.how === 'made' && m.id === r.by?.id)) continue
      const { who: _who, ...rest } = r
      rows.set(key, { ...rest, how: 'made', by: { id: m.id, title: m.title }, ...(m.at ? { at: m.at } : {}) })
    }
  }
  return [...rows.values()].sort((a, b) => rank(a) - rank(b) || (b.at ?? '').localeCompare(a.at ?? ''))
}
