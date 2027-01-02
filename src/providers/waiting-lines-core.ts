/**
 * The messages that wait in a session here, as its machine knows them: the lines written whole into the CLI running now
 * that it has not read yet ('leader-waiting-v1', `leader.control` action `waiting`). With the primary away the cloud
 * companion reads them here; the ones the primary still keeps to itself are in no record of this machine.
 *
 * Evidence, as line-fate-core.ts reads it for one line, here for all of them in one pass of the stream's tail:
 *   - the write records (`<stream>.lines`) say which lines went whole into which process;
 *   - the CLI's `command_lifecycle` frame says that it took one (or dropped it): then it waits no more;
 *   - one no frame names (a CLI that prints none, or only for a line behind a turn) was read by the turn that opened or
 *     ended after it: a `system/init`, which Claude Code prints as it takes a line for a turn and never at boot
 *     (tests/providers/mock-claude-line-at-turn-end.test.ts), or a `result`, behind its marker;
 *   - the marker (`walnut-injected`) holds its words.
 *
 * Self-contained: no imports.
 */

export interface WaitingLine { id: string; text: string; at: string }

/** What the stream's tail says, gathered piece by piece; the pieces end at line ends. */
export interface WaitingScan {
  /** By message id: its marker, and how many turns had opened or ended before it. */
  markers: Map<string, { text: string; at: string; turns: number }>
  /** The lines the CLI took or dropped, by uuid. */
  over: Set<string>
  /** The lines it said it queued, by uuid. */
  queued: Set<string>
  /** Turns opened (`system/init`) and ended (`result`), counted together. */
  turns: number
}

export const newWaitingScan = (): WaitingScan => ({ markers: new Map(), over: new Set(), queued: new Set(), turns: 0 })

export function scanWaiting(scan: WaitingScan, text: string): void {
  for (const line of text.split('\n')) {
    const frame = line.includes('"command_lifecycle"'), marker = line.includes('walnut-injected'), turn = line.includes('"type":"result"') || line.includes('"subtype":"init"')
    if (!frame && !marker && !turn) continue
    let ev: Record<string, unknown>
    try { ev = JSON.parse(line) as Record<string, unknown> } catch { continue }
    if (ev.type === 'command_lifecycle' && typeof ev.command_uuid === 'string') {
      if (ev.state === 'queued') scan.queued.add(ev.command_uuid)
      else scan.over.add(ev.command_uuid)
    } else if (ev.type === 'result' || (ev.type === 'system' && ev.subtype === 'init')) scan.turns++
    else if (ev.subtype === 'walnut-injected' && typeof ev.walnutMessageId === 'string') {
      const content = (ev.message as { content?: unknown } | undefined)?.content
      if (typeof content === 'string') scan.markers.set(ev.walnutMessageId, { text: content, at: typeof ev.timestamp === 'string' ? ev.timestamp : '', turns: scan.turns })
    }
  }
}

/** The lines process `pid` holds unread, oldest first: `records` is the tail of the write records. */
export function waitingLines(scan: WaitingScan, records: string, pid: number): WaitingLine[] {
  const out = new Map<string, WaitingLine>()
  for (const line of records.split('\n')) {
    if (!line.includes('"ids"')) continue
    let r: { pid?: unknown; uuid?: unknown; ids?: unknown }
    try { r = JSON.parse(line) as typeof r } catch { continue }
    if (r.pid !== pid || !Array.isArray(r.ids)) continue
    // Only the first line of a start made on this machine has none: it opens the turn itself and waits for nobody.
    const uuid = typeof r.uuid === 'string' ? r.uuid : ''
    if (!uuid) continue
    for (const id of r.ids) {
      const marker = typeof id === 'string' ? scan.markers.get(id) : undefined
      if (!marker) continue
      // The newest write of a message is the one that counts.
      out.delete(id as string)
      if (scan.over.has(uuid) || (!scan.queued.has(uuid) && scan.turns > marker.turns)) continue
      out.set(id as string, { id: id as string, text: marker.text, at: marker.at })
    }
  }
  return [...out.values()]
}
