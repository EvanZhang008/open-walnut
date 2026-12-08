/**
 * A test that makes a real clip with ffmpeg makes a short one: a fraction of a second.
 *
 * tests/setup/proof-video.test.ts encoded a 1 s 1280x720 clip three times (VP8, then x264 twice,
 * the last at preset medium) to check the proof video CLI. That took 5 to 7 s alone on a dev host
 * and went past the quick tier's 15 s limit when a land ran it beside its other guard tests
 * (2026-12-08, twice on one commit that changed no video code). The checks read the size, the
 * codec, the rate control and the frame rate, which a few frames hold as well as 25 do.
 *
 * Every lavfi source in a test file (`testsrc2=...:duration=X`, `color=...:d=X`, `sine=...`) runs
 * for at most MAX_SECONDS.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

const ROOT = path.resolve(__dirname, '..', '..')
const MAX_SECONDS = 0.25
/** This file: its examples name long clips on purpose. */
const SELF = 'tests/setup/test-media-clip-length-guard.test.ts'

/** The lavfi source lengths (seconds) a file's text names, with their line. */
export function clipLengths(src: string): { line: number; seconds: number }[] {
  const out: { line: number; seconds: number }[] = []
  src.split('\n').forEach((l, i) => {
    if (!/\b(?:testsrc2?|color|smptebars|sine|anoisesrc|mandelbrot)=/.test(l)) return
    for (const m of l.matchAll(/[:=](?:duration|d)=([0-9.]+)/g)) out.push({ line: i + 1, seconds: Number(m[1]) })
  })
  return out
}

describe('a test that makes a clip with ffmpeg keeps it short', () => {
  it('reads the length of each lavfi source on a line', () => {
    expect(clipLengths("gen(['-i', 'testsrc2=size=1280x720:rate=25:duration=1', '-c:v', 'libvpx'])")).toEqual([{ line: 1, seconds: 1 }])
    expect(clipLengths('ffmpeg -f lavfi -i "color=c=darkslateblue:s=160x90:d=0.5:r=12"').map((x) => x.seconds)).toEqual([0.5])
    expect(clipLengths("const d = { duration: 3 }")).toEqual([])
  })

  it('no test file makes a clip longer than a fraction of a second', () => {
    const files = execFileSync('git', ['ls-files', 'tests/**/*.test.ts'], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter((f) => f && f !== SELF)
    expect(files.length).toBeGreaterThan(100)
    const long = files.flatMap((f) =>
      clipLengths(fs.readFileSync(path.join(ROOT, f), 'utf8'))
        .filter((c) => c.seconds > MAX_SECONDS)
        .map((c) => `${f}:${c.line}: ${c.seconds} s`),
    )
    expect(long, `make the clip at most ${MAX_SECONDS} s: what a test reads from it (size, codec, rate) holds in a few frames`).toEqual([])
  })
})
