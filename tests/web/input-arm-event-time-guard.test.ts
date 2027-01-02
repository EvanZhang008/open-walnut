/**
 * An arm that ignores input for a moment after something appears judges the input by when it
 * was pressed (web/src/utils/input-time.ts), and every browser spec that presses a prompt key
 * waits for the card to say it is armed.
 *
 * 2026-11-26: tests/e2e/browser/permission-prompt-keys.spec.ts failed now and then on a loaded
 * machine. The prompt card's key arm compared the time the page HANDLED a key with when the card
 * appeared, so a key pressed as the prompt arrived but handled late by a busy page landed on it
 * (the case the arm exists for); and the specs pressed keys after guessed sleeps or retries,
 * because nothing said when a card was armed.
 *
 * The members are read from source, so a new one fails here until it is decided:
 * - every `*ARM*_MS` window in web/src is classified: an input gate imports inputPressedAt; a
 *   window that is not one says why;
 * - every test in tests/e2e/browser that presses a page-level digit or Enter while a prompt card
 *   is on the page waits for `data-prompt-keys="armed"` first, or says it presses before the arm.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '../..')
const WEB_SRC = path.join(ROOT, 'web/src')
const SPECS = path.join(ROOT, 'tests/e2e/browser')

function walk(dir: string, out: string[] = []): string[] {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name)
    if (ent.isDirectory()) walk(p, out)
    else if (/\.(ts|tsx|js)$/.test(ent.name)) out.push(p)
  }
  return out
}

/** A source file with its comments left out. */
const code = (f: string) => fs.readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1')
/** One chunk per test of a spec: from each `test(` to the next. */
function testsOf(src: string): string[] {
  const starts = [...src.matchAll(/^\s*test(?:\.(?:only|fixme|skip|fail))?\(\s*['"`]/gm)].map((m) => m.index ?? 0)
  return starts.map((start, i) => src.slice(start, starts[i + 1] ?? src.length))
}
// A digit or Enter sent to the page, by press or type (a key name like Digit1 too).
const PAGE_KEY = /keyboard\.(?:press|type)\(\s*['"`](?:Digit|Numpad)?([1-9]|Enter)['"`]/

type Kind = { gate: true } | { gate: false; why: string }
const GATE: Kind = { gate: true }
const notGate = (why: string): Kind => ({ gate: false, why })

const ARM_WINDOWS: Record<string, Kind> = {
  'components/sessions/prompt-keys.ts': GATE,
  'hooks/useArmAfterAppear.ts': GATE,
  'components/approvals/ApprovalPrompts.tsx': GATE,
  'hooks/useOutsidePress.ts': notGate('attaches its listener after the opening click; judges no input by time'),
  'components/sessions/BackgroundTaskStopButton.tsx': notGate('how long a first click stays armed for its confirming second click'),
  'components/settings/inputs/InlineConfirmButton.tsx': notGate('how long a first click stays armed for its confirming second click'),
  'components/board/board-elements.frame.js': notGate('how long a first click on a message delete stays armed for its confirming second click'),
}

const ARM_CONST = /\b(?:const|let|var)\s+((?:[A-Z]+_)*ARM(?:_[A-Z]+)*_MS)\s*=/

describe('an input arm reads when the input was pressed', () => {
  const found = walk(WEB_SRC).filter((f) => ARM_CONST.test(fs.readFileSync(f, 'utf8'))).map((f) => path.relative(WEB_SRC, f)).sort()

  it('every arm window in web/src is classified', () => {
    expect(found).toEqual(Object.keys(ARM_WINDOWS).sort())
  })

  it.each(Object.entries(ARM_WINDOWS).filter(([, k]) => k.gate))('%s judges input by inputPressedAt, not by the clock at handling', (rel) => {
    const src = fs.readFileSync(path.join(WEB_SRC, rel), 'utf8')
    expect(src).toMatch(/import \{[^}]*\binputPressedAt\b[^}]*\} from '@\/utils\/input-time'/)
    expect(src).toMatch(/inputPressedAt\(/)
  })
})

// 2027-01-01: the Card view told the second of two quick numbers by when the page got to it. A page that drew the next question for
// longer than that moment took it for a later press, and answered that question.
describe('a quick second press is told by when it was pressed', () => {
  const users = walk(WEB_SRC).filter((f) => /import \{[^}]*\bCAME_MS\b/.test(code(f))).map((f) => path.relative(WEB_SRC, f))

  it('the views that read the moment of a question that came are found', () => expect(users).not.toEqual([]))
  it.each(users)('%s compares it with inputPressedAt', (rel) => {
    const uses = code(path.join(WEB_SRC, rel)).match(/[^&|;{]*<=? CAME_MS\b/g) ?? []
    expect(uses).not.toEqual([])
    for (const use of uses) expect(use).toMatch(/inputPressedAt\(/)
  })
})

describe('a spec presses a prompt key only once the card is armed', () => {
  const PROMPT_CARD = /permission-request-card|ask-user-question-card|data-prompt-pending/
  const WAITS = /data-prompt-keys|\barmed\(|prompt-keys: before arm/

  const offenders: string[] = []
  for (const file of walk(SPECS).filter((f) => f.endsWith('.spec.ts'))) {
    const src = fs.readFileSync(file, 'utf8')
    if (!PROMPT_CARD.test(src)) continue
    for (const body of testsOf(src)) {
      const press = body.search(PAGE_KEY)
      if (press < 0) continue
      // The wait comes before the first key, not after it.
      if (!WAITS.test(body.slice(0, press))) offenders.push(`${path.relative(ROOT, file)}: ${body.trim().split('\n')[0].slice(0, 120)}`)
    }
  }

  it('every such test waits for data-prompt-keys="armed" (or says it presses before the arm)', () => {
    expect(offenders).toEqual([])
  })
})

// 2026-12-02: the close motion timed his leave by a click's raw timeStamp. macOS WebKit under
// automation stamped it on another clock (about 8.2e11 ms), so every fade started in the far future
// and the grey box stayed on screen. An event's stamp is read as a time only on the page's clock.
describe('an event timeStamp is read as a time only on the page clock', () => {
  /** Every file in web/src that reads `.timeStamp` (comments left out), and how it stays on performance.now(). */
  const READERS: Record<string, string> = {
    'utils/input-time.ts': 'inputPressedAt itself: a stamp past now or not positive reads as now',
    'utils/input-latency-monitor.ts': 'kept only when handled - stamp is 0 to 60 s',
    'components/sessions/SessionPanel.tsx': 'handed to traceInteraction, which keeps it only when not past now',
    'keyboard/KeyboardCommandsHost.tsx': 'handed to traceInteraction and clientBudgets().until, which keep it only when not past now',
    'utils/focus-when-shown.ts': 'open: compares the stamp with performance.now() to skip the press already in dispatch; on another clock it cannot tell',
    'components/sessions/useReadingPlace.ts': 'open: compares the stamp with performance.now() to skip the press already in dispatch; on another clock it cannot tell',
  }
  const readers = walk(WEB_SRC).filter((f) => /\.timeStamp\b/.test(code(f))).map((f) => path.relative(WEB_SRC, f)).sort()

  it('every reader is listed with how its stamp stays on the page clock', () => {
    expect(readers, 'a new read of event.timeStamp: pass it through inputPressedAt (web/src/utils/input-time.ts), or list it here with why').toEqual(Object.keys(READERS).sort())
  })

  it('the close motion reads its presses through inputPressedAt', () => {
    // Its input readers live in leave-input.ts since the close motion's parts were split (2026-12-12).
    const src = code(path.join(WEB_SRC, 'components/org/leave-input.ts'))
    expect(src).toMatch(/import \{ inputPressedAt \} from '@\/utils\/input-time'/)
    expect(src).not.toMatch(/at: e\.timeStamp/)
  })
})

// 2026-12-16: the Threads sweep is an arm of this kind (Enter and the numbers do nothing for
// SWEEP_SETTLE_MS after the sweep lands on a card), but its window is not named an arm, so nothing
// above reached it, and its card said nothing about when its keys act. A walk of the deployed build in
// Linux WebKit pressed Enter one second after the count key, with the ring and "Enter Acknowledge" on
// screen, and nothing happened, ten times of ten; the sweep's own specs pressed by the clock too. The
// settle time ran from the second frame after the landing, and in that engine, beside a chat, a frame
// came every 1 to 2 seconds (measured: 1.6 to 3.5 s from the landing to that frame; under 0.6 s in
// Chromium on the same page), so the keys were off for seconds with the hint already there.
describe('the Threads sweep says when its keys act, and its specs wait for that', () => {
  it('a key is judged by when it was pressed, and the focused card says when its keys act', () => {
    const src = code(path.join(WEB_SRC, 'components/org/useThreadSweep.ts'))
    expect(src).toMatch(/sweepKeysArmed\(at\.shown, inputPressedAt\(e\.nativeEvent\)\)/)
    expect(src).toMatch(/saySweepKeys\(frame, 'arming'\)/)
    expect(src).toMatch(/saySweepKeys\(frame, 'armed'\)/)
    // The clock of the settle time starts only at a frame that finds the card on screen (sweepShownIn):
    // keys that came on before the jump had put the card in place met a card out of view.
    // While it is not, the card is looked at again (each frame, then when it moves) and nothing else happens.
    expect(src).toMatch(/if \(!sweepShownIn\(\+\+nth, inViewNow\(frame, [^;]*\)\)\) \{\s*if \(nth < WAIT_FRAMES\) frames = requestAnimationFrame\(drawn\);\s*return;\s*\}\s*at\.shown = t;/)
    // A card he scrolled out of the view takes no key: the press reads where the card is now.
    expect(src).toMatch(/if \(!inViewNow\(at\.frame, floor\)\) \{[\s\S]{0,200}?return;\s*\}\s*if \(at\.away\) \{ at\.back\(\); return; \}[\s\S]{0,600}?if \(!sweepKeysArmed\(at\.shown, inputPressedAt\(e\.nativeEvent\)\)\)/)
  })

  it('the one wait for the settle time in the sweep\'s specs goes on while the card says its keys are arming', () => {
    const src = code(path.join(SPECS, 'thread-sweep-helpers.ts'))
    expect(src).toMatch(/getAttribute\('data-sweep-keys'\)/)
    expect(src).toMatch(/export async function settle\([^)]*\)[^{]*\{[\s\S]*?keysSay\(p\)[\s\S]*?\.not\.toBe\('arming'\)/)
  })

  // A test of a sweep spec that presses Enter or a digit at the page waits with `settle` before its
  // first such key, or says the key is not for a swept card (`sweep-keys: ...`, a button's own Enter).
  const WAITS = /\bsettle\(|sweep-keys: /
  const offenders: string[] = []
  const specs = walk(SPECS).filter((f) => f.endsWith('.spec.ts') && /from '\.\/thread-sweep-helpers'/.test(fs.readFileSync(f, 'utf8')))
  for (const file of specs) {
    for (const body of testsOf(fs.readFileSync(file, 'utf8'))) {
      const press = body.search(PAGE_KEY)
      if (press >= 0 && !WAITS.test(body.slice(0, press))) offenders.push(`${path.relative(ROOT, file)}: ${body.trim().split('\n')[0].slice(0, 120)}`)
    }
  }

  it('finds the sweep\'s specs', () => {
    expect(specs.map((f) => path.basename(f)).sort()).toEqual(expect.arrayContaining(['thread-sweep-decisions.spec.ts', 'thread-sweep.spec.ts']))
  })

  it('every such test waits with settle first (or says the key is not for a swept card)', () => {
    expect(offenders).toEqual([])
  })
})
