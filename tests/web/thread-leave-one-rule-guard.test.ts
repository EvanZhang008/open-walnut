/**
 * One way for a thread card or box to leave, on every surface that draws thread cards (2026-12-07: a
 * card the node moved left as a solid grey box with diagonal stripes, looking acknowledged; the user
 * asked why it was still there). Read from the source of the web, comments left out:
 *  - the striped grey box is retired: no file draws it (its class, its builder, its striped ground),
 *    and the leave's plan has no grey phase and no still hold (close-motion.ts): the card fades where
 *    it stands, then the cards below glide; the motion's report names no grey phase;
 *  - every file that runs the leave motion on a root (`useLeaveMotion(`) is in SURFACES, which says
 *    how his Acknowledge stays there (the greyed stay of useAckStay, in the file or the one that draws
 *    it) or why it has none; the lists with groups also keep a card the node moved in place, saying
 *    where it went (leave-motion-stay.ts), in place of the old "Moved to" line.
 * A new surface fails here until it is classed.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { blankComments } from '../helpers/source-literals'
import * as motion from '../../web/src/components/org/close-motion'

const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const p = path.join(dir, e.name).split(path.sep).join('/')
  return e.isDirectory() ? files(p) : /\.(tsx?|css)$/.test(e.name) && !/\.test\./.test(e.name) ? [p] : []
})
const WEB = files('web/src')
const code = (f: string) => blankComments(fs.readFileSync(f, 'utf8'))

/** Every surface that runs the leave motion, and how his Acknowledge stays there. */
const SURFACES: Record<string, { stay: string; via?: string; went?: true }> = {
  'web/src/components/org/OrgThreads.tsx': { stay: 'the Threads lists: greyed in place, one timer per list; a card the node moved stays saying where it went', went: true },
  'web/src/components/org/TopThread.tsx': { stay: 'the card above a chat: greyed in place through its strip\'s stay', via: 'web/src/components/actions/SessionActionStrip.tsx' },
  // 2026-12-10 UI review 2: the new screen's old cards leave as the old list's do, a card the node took saying where it went (it draws no move line: that is the old list's groups).
  'web/src/components/org/request-view-old-cards.tsx': { stay: 'the new Threads screen\'s old cards: greyed in place by the section\'s own stay; a card the node moved stays saying which request group it went to' },
  'web/src/components/org/ThreadAskCard.tsx': { stay: 'a task row\'s held ask: it is answered, never acknowledged, and goes with the row\'s ask: the plain fade' },
}

describe('the striped grey box is retired', () => {
  it('no file draws it', () => {
    expect(fs.existsSync('web/src/components/org/ack-box.ts')).toBe(false)
    for (const f of WEB) {
      const src = code(f)
      expect(src, f).not.toMatch(/thread-leaving-fill|thread-leaving-label|\backBox\(|ACK_BOX_CLASS/)
    }
  })

  it('the plan has no grey phase and no still hold: a plain fade, then the glide', () => {
    expect('GREY_MS' in motion).toBe(false)
    expect('HOLD_MS' in motion).toBe(false)
    expect('releasePlan' in motion).toBe(false)
    const full = motion.closePlan(200, 'full')!
    expect(full.fadeAtMs).toBe(0)
    expect(full).not.toHaveProperty('grey')
    expect(full).not.toHaveProperty('holdMs')
    expect(motion.closeFrames(full)).toEqual([{ opacity: 1 }, { opacity: 0 }])
    expect(motion.closePlan(200, 'reduced')!.glideMs).toBe(0)
    expect(motion.closePlan(200, 'off')).toBeNull()
  })

  it('the motion\'s report names no grey phase', () => {
    expect(code('web/src/components/org/leave-motion-report.ts')).not.toMatch(/'grey'|greyEnd/)
    expect(code('web/src/components/org/leave-motion-run.ts')).not.toMatch(/greyEnd|plan\.grey|holdMs: Math\.round\(g\.plan/)
  })
})

describe('every surface leaves by the one rule', () => {
  const runners = WEB.filter((f) => /\.tsx?$/.test(f) && f !== 'web/src/components/org/useLeaveMotion.ts' && /\buseLeaveMotion\(/.test(code(f)))
  it('every surface that runs the leave motion is classed', () => {
    expect(runners.sort()).toEqual(Object.keys(SURFACES).sort())
  })
  for (const [f, s] of Object.entries(SURFACES)) {
    it(`${f}: ${s.stay}`, () => {
      if (s.via) {
        const via = code(s.via)
        expect(via, `${s.via} keeps no stay`).toMatch(/\buseAckStay\(/)
        expect(via).toMatch(/\bprovide\(<TopThread\b/)
      } else if (/greyed/.test(s.stay)) expect(code(f)).toMatch(/\buseAckStay\(/)
      else expect(code(f)).not.toMatch(/\buseAckStay\(/)
      // A list with groups says where the node took a card: its motion is given where it went.
      if (s.went) {
        expect(code(f)).toMatch(/useLeaveMotion\([^)]*,\s*went\)/)
        expect(code(f)).toMatch(/movesStay=\{/)
      }
    })
  }
})
