/** The refused-since mark: how long a host's commands were refused over a swap of its Walnut server. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { REFUSED_SINCE_KEEP_MS, REFUSED_SINCE_NAME, clearRefusedSince, noteRefusedSince, takeRefusedMs } from '../../src/providers/daemon-swap-gap.js'
import { endUnfitHandover } from '../../src/binary/service-entry.js'
import { HANDOVER_FAILED_EXIT } from '../../src/providers/service-launcher-script.js'

let dir: string
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swap-gap-')) })
afterEach(() => { vi.restoreAllMocks(); fs.rmSync(dir, { recursive: true, force: true }) })

describe('the refused-since mark', () => {
  it('spans from the first refusal to the next open door, and is read once', () => {
    const noted: Array<[string, number]> = []
    noteRefusedSince(dir, (file, bytes) => noted.push([path.basename(file), bytes]), 1_000_000)
    noteRefusedSince(dir, undefined, 1_000_400) // the stop after the drain: the drain's time stands
    expect(noted).toEqual([[REFUSED_SINCE_NAME, 7]])
    expect(takeRefusedMs(dir, 1_002_500)).toBe(2_500)
    expect(takeRefusedMs(dir, 1_003_000)).toBeNull()
  })

  it('a swap that did not happen, a mark of long ago and an unreadable one give no span', () => {
    noteRefusedSince(dir, undefined, 1_000_000)
    clearRefusedSince(dir)
    expect(takeRefusedMs(dir, 1_000_100)).toBeNull()
    noteRefusedSince(dir, undefined, 1_000_000)
    expect(takeRefusedMs(dir, 1_000_000 + REFUSED_SINCE_KEEP_MS)).toBeNull()
    fs.writeFileSync(path.join(dir, REFUSED_SINCE_NAME), 'junk')
    expect(takeRefusedMs(dir, 1_000_000)).toBeNull()
  })
})

describe('a start beside the running service that is not the follower\'s', () => {
  it('ends as a handover that could not happen, so no version is blamed; the others go on', async () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never)
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    await endUnfitHandover('serve', { WALNUT_HANDOVER_FROM: '4242' })
    await endUnfitHandover('daemon', {})
    expect(exit).not.toHaveBeenCalled()
    await endUnfitHandover('daemon', { WALNUT_HANDOVER_FROM: '4242' })
    expect(exit).toHaveBeenCalledWith(HANDOVER_FAILED_EXIT)
  })
})
