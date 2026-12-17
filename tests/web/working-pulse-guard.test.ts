/**
 * A Working task's status glyph breathes, and stops under reduced motion (2026-11-21, the user: a
 * working task should blink). One stylesheet, web/src/styles/working-pulse.css, owns the motion for
 * every working glyph; no other stylesheet animates one of them on its own.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { breathApng } from '../../scripts/task-link-breath-apng.mjs';

const ROOT = path.resolve(__dirname, '../..');
const WEB = path.join(ROOT, 'web/src');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const PULSE = read('web/src/styles/working-pulse.css').replace(/\/\*[\s\S]*?\*\//g, '');

/** The working glyphs and the source that gives each its class or attribute. */
const GLYPHS: Array<{ selector: string; source: string; mark: RegExp }> = [
  { selector: '.task-phase-icon-btn.task-circle-running', source: 'web/src/utils/session-status.ts', mark: /'task-circle-running'/ },
  { selector: '.task-quick-phase-btn.task-circle-running', source: 'web/src/components/sessions/TaskQuickActions.tsx', mark: /task-quick-phase-btn \$\{taskCircleClass/ },
  { selector: '.ask-walnut-drawer-dot.task-circle-running', source: 'web/src/components/chat/AskWalnutDrawerItem.tsx', mark: /running: 'task-circle-running'/ },
  { selector: '.org-state-dot.org-state-working', source: 'web/src/components/org/OrgAvatar.tsx', mark: /org-state-/ },
  { selector: '.session-taskbar-card[data-running] .session-taskbar-dot', source: 'web/src/components/sessions/SessionTaskbar.tsx', mark: /data-running/ },
  { selector: '.task-working-pulse', source: 'web/src/components/org/ThreadTaskChips.tsx', mark: /task-working-pulse/ },
];

/** Every stylesheet of the web app. */
function cssFiles(dir: string = WEB): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    return e.isDirectory() ? cssFiles(full) : e.name.endsWith('.css') ? [full] : [];
  });
}

function block(css: string, start: number): string {
  let depth = 0;
  for (let i = css.indexOf('{', start); i < css.length; i++) {
    if (css[i] === '{') depth++;
    else if (css[i] === '}' && --depth === 0) return css.slice(start, i + 1);
  }
  throw new Error('unbalanced braces');
}

// The test's own checksum, not the script's: a wrong table in the script is seen here.
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (buf: Buffer) => { let c = 0xffffffff; for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };

interface ApngFrame { ms: number; width: number; height: number; grays: number[]; alphas: number[] }
interface Apng { width: number; height: number; plays: number; frames: ApngFrame[] }

/**
 * An animated PNG read chunk by chunk, as a decoder has to find it, or it shows the first frame
 * alone or nothing: every chunk's checksum, the frame count its header promises, the frames'
 * sequence numbers in order, each frame over the whole image and replacing the one before, one data
 * chunk a frame, and nothing after the end. Returns each frame's time and the distinct gray and
 * alpha values it holds (8 bit gray with alpha). Throws on the first thing that is wrong.
 */
function readApng(png: Buffer): Apng {
  const out: Apng = { width: 0, height: 0, plays: -1, frames: [] };
  const pixels = (data: Buffer, frame: ApngFrame) => {
    const raw = zlib.inflateSync(data);
    const row = 1 + 2 * frame.width;
    expect(raw.length, 'gray and alpha, one byte each').toBe(row * frame.height);
    const grays = new Set<number>();
    const alphas = new Set<number>();
    for (let i = 0; i < raw.length; i++) {
      const x = i % row;
      if (x === 0) expect(raw[i], 'no row filter').toBe(0);
      else (x % 2 === 1 ? grays : alphas).add(raw[i]);
    }
    frame.grays = [...grays];
    frame.alphas = [...alphas];
  };
  expect(png.subarray(0, 8).toString('hex'), 'the PNG signature').toBe('89504e470d0a1a0a');
  const types: string[] = [];
  let promised = -1;
  let sequence = 0;
  for (let at = 8; at < png.length;) {
    expect(at + 12, 'a whole chunk is left').toBeLessThanOrEqual(png.length);
    const length = png.readUInt32BE(at);
    const type = png.toString('ascii', at + 4, at + 8);
    expect(at + 12 + length, `chunk ${types.length} (${type}) ends inside the image`).toBeLessThanOrEqual(png.length);
    const data = png.subarray(at + 8, at + 8 + length);
    expect(png.readUInt32BE(at + 8 + length), `the checksum of chunk ${types.length} (${type})`).toBe(crc32(png.subarray(at + 4, at + 8 + length)));
    if (type === 'IHDR') {
      out.width = data.readUInt32BE(0);
      out.height = data.readUInt32BE(4);
      expect([data[8], data[9]], '8 bit gray with alpha').toEqual([8, 4]);
    } else if (type === 'acTL') {
      promised = data.readUInt32BE(0);
      out.plays = data.readUInt32BE(4);
    } else if (type === 'fcTL') {
      expect(data.readUInt32BE(0), `the sequence number of frame ${out.frames.length}`).toBe(sequence++);
      const frame: ApngFrame = { ms: data.readUInt16BE(20) * 1000 / data.readUInt16BE(22), width: data.readUInt32BE(4), height: data.readUInt32BE(8), grays: [], alphas: [] };
      expect([frame.width, frame.height, data.readUInt32BE(12), data.readUInt32BE(16)], `frame ${out.frames.length} covers the whole image, from its corner`).toEqual([out.width, out.height, 0, 0]);
      expect([data[24], data[25]], `frame ${out.frames.length} replaces the one before (dispose: none, blend: source)`).toEqual([0, 0]);
      out.frames.push(frame);
    } else if (type === 'IDAT') {
      pixels(data, out.frames[out.frames.length - 1]);
    } else if (type === 'fdAT') {
      expect(data.readUInt32BE(0), `the sequence number of frame ${out.frames.length - 1}'s data`).toBe(sequence++);
      pixels(data.subarray(4), out.frames[out.frames.length - 1]);
    } else if (type === 'IEND') {
      expect(length, 'the end chunk is empty').toBe(0);
    } else {
      throw new Error(`a chunk this image has no use for: ${type}`);
    }
    types.push(type);
    at += 12 + length;
  }
  // The header, the animation's header, then each frame's header and its one data chunk (the first frame is the image itself), then the end.
  expect(types).toEqual(['IHDR', 'acTL', ...out.frames.flatMap((_, i) => ['fcTL', i === 0 ? 'IDAT' : 'fdAT']), 'IEND']);
  expect(promised, 'the frame count the header promises').toBe(out.frames.length);
  return out;
}

/** `png` with the data of its `n`th chunk of `type` changed by `edit`, and that chunk's checksum made right again unless `fixChecksum` is false. */
function withChunk(png: Buffer, type: string, n: number, edit: (data: Buffer) => void, fixChecksum = true): Buffer {
  const out = Buffer.from(png);
  let seen = 0;
  for (let at = 8; at < out.length;) {
    const length = out.readUInt32BE(at);
    if (out.toString('ascii', at + 4, at + 8) === type && seen++ === n) {
      edit(out.subarray(at + 8, at + 8 + length));
      if (fixChecksum) out.writeUInt32BE(crc32(out.subarray(at + 4, at + 8 + length)), at + 8 + length);
      return out;
    }
    at += 12 + length;
  }
  throw new Error(`no chunk ${type} #${n}`);
}

// The stylesheet's parts: what an engine without a mask box image runs instead (the fallback), what
// reduced motion stops, and the rest.
const SUPPORTS = '@supports not (-webkit-mask-box-image: none)';
const FALLBACK = block(PULSE, PULSE.indexOf(SUPPORTS));
const media = PULSE.indexOf('@media (prefers-reduced-motion: reduce)');
const MOTION = PULSE.slice(0, media).replace(FALLBACK, '');
const REDUCED = block(PULSE, media);

describe('a Working task glyph breathes', () => {
  it.each(GLYPHS)('$selector pulses its opacity', ({ selector }) => {
    const rule = MOTION.match(/([^{}]+)\{([^{}]*animation:[^{}]*)\}/);
    expect(rule, 'the working rule').toBeTruthy();
    expect(rule![1].split(',').map((s) => s.trim())).toContain(selector);
    const name = rule![2].match(/animation:\s*([\w-]+)[^;]*infinite/)?.[1];
    expect(name).toBe('task-working-pulse');
    const frames = block(PULSE, PULSE.indexOf(`@keyframes ${name}`));
    const props = [...frames.matchAll(/([a-z-]+)\s*:/g)].map((m) => m[1]);
    expect(new Set(props)).toEqual(new Set(['opacity']));
  });

  // A task link's dot sits in a message's text. An opacity animation there is a macOS WebKit layer
  // that the message's code blocks overlap, made and dropped each time the task starts or stops
  // working (2026-12-02, chat-layer-memory.ts); an animation of its color is the main thread at
  // work for every step of every dot (2026-12-16, working-dots-idle.spec.ts). So no animation at
  // all: the dot keeps its color and an image that breathes masks it, as its mask box image. A
  // mask layer (mask, -webkit-mask) is clipped to the dot's round edge a second time in both
  // engines and draws its rim lighter; the box image is not.
  // A mask of either kind gives the dot a paint layer of its own (in WebKit a RenderLayer: a masked
  // box "creates a group") and makes it a stacking context. That is not a composited layer. In
  // Linux WebKit, on a long chat of code blocks and tables, no dot became one in five arrangements
  // (in every message, right after code blocks and tables, in a table, with those boxes made
  // layers, over a composited box), and the page kept and made the same layers as under the color
  // animation (2026-12-17). macOS WebKit composites a scroller by itself and Linux WebKit does
  // not: its layers are for tests/e2e/browser/chat-layer-memory.ts's report to read, not this test.
  describe("a task link's dot", () => {
    const sel = "a.task-link[data-user-state='working']::before";
    const rulesOf = (css: string) => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => m[1].split(',').map((x) => x.trim()).includes(sel));
    /** A rule's declarations as [property, value]; an image's address is left out (a data URI holds a ";"). */
    const declarations = (body: string): Array<[string, string]> => body.replace(/url\((?:"[^"]*"|'[^']*'|[^)]*)\)/g, 'url()').split(';').map((d) => d.trim()).filter(Boolean)
      .map((d) => [d.slice(0, d.indexOf(':')).trim(), d.slice(d.indexOf(':') + 1).trim()]);
    /** What moves a box or makes it a layer: only the value "none" passes. */
    const MOVES = /^(animation(-[a-z-]+)?|transition(-[a-z-]+)?|opacity|transform|translate|rotate|scale|filter|backdrop-filter|will-change|(-webkit-)?mask(-[a-z-]+)?)$/;
    /** A picture, which can be one that plays. */
    const PICTURE = /^(background(-image)?|content|border-image(-source)?|list-style(-image)?)$/;
    const moving = (body: string) => declarations(body).filter(([p, v]) => (MOVES.test(p) && v !== 'none') || (PICTURE.test(p) && /url\(/.test(v))).map(([p]) => p);
    /** A task link's ::before or ::after, however the selector is written. */
    const DOT = /(^|[^\w-])task-link(?![\w-]).*::?(before|after)\b/;

    it('breathes by its mask box image alone: no animation, no transition, nothing else that moves it', () => {
      expect(read('web/src/styles/globals.css')).toMatch(/a\.task-link\[data-user-state\]::before/);
      const rules = rulesOf(MOTION);
      expect(rules, 'the task link dot rule').toHaveLength(1);
      expect(declarations(rules[0][2]).map(([p]) => p)).toEqual(['-webkit-mask-box-image']);
      // This stylesheet's rules for the dot are the three this describe pins (the mask, the fallback, reduced motion).
      expect(rulesOf(PULSE)).toHaveLength(3);
      // And no other rule, here or in another stylesheet, moves a task link's ::before or ::after.
      const hits: string[] = [];
      for (const file of cssFiles()) {
        const css = fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
        for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
          const selectors = m[1].split(',').map((x) => x.trim());
          if (!selectors.some((x) => DOT.test(x))) continue;
          if (path.basename(file) === 'working-pulse.css' && selectors.length === 1 && selectors[0] === sel) continue;
          const what = moving(m[2]);
          if (what.length) hits.push(`${path.relative(ROOT, file)}: ${m[1].trim()} { ${what.join(', ')} }`);
        }
      }
      expect(hits, 'a task link dot moves only by the mask box image working-pulse.css gives it').toEqual([]);
    });

    it('is masked by an image whose alpha is the breath: full, down to 55% in 16 steps over a second, and back, without end', () => {
      const rule = rulesOf(MOTION)[0][2];
      // No slices, stretched: the whole image is the middle piece, drawn over the whole dot.
      const uri = rule.match(/-webkit-mask-box-image:\s*url\("data:image\/png;base64,([A-Za-z0-9+/=]+)"\) 0 stretch;/);
      expect(uri, 'the image is in the stylesheet itself: no request, no frame without it').toBeTruthy();
      const bytes = Buffer.from(uri![1], 'base64');
      const image = readApng(bytes);
      expect(image.plays, 'plays without end').toBe(0);
      // 32 steps, 2 s in all, as the keyframes' steps(16) drew each half. Each frame's time is a whole
      // number of milliseconds (63 and 62 in turn): Chromium reads a PNG frame's time in whole
      // milliseconds, so frames of 62.5 ms played as 62 and the breath took 1.984 s.
      const ms = image.frames.map((fr) => fr.ms);
      expect(ms).toEqual(Array.from({ length: 32 }, (_, i) => (i % 2 ? 62 : 63)));
      expect(ms.reduce((a, b) => a + b, 0), 'a breath takes 2 s').toBe(2000);
      const down = Array.from({ length: 16 }, (_, k) => Math.round((1 - 0.45 * k / 16) * 255));
      const up = Array.from({ length: 16 }, (_, k) => Math.round((0.55 + 0.45 * k / 16) * 255));
      expect(image.frames.map((fr) => fr.alphas)).toEqual([...down, ...up].map((alpha) => [alpha]));
      // White in every frame: the dot's color is its stylesheet's, never the image's.
      for (const fr of image.frames) expect(fr.grays).toEqual([255]);
      // The script that prints it (scripts/task-link-breath-apng.mjs) prints this image: frame for
      // frame (the difference a person can read), then byte for byte.
      expect(readApng(breathApng())).toEqual(image);
      expect(bytes.equals(breathApng()), 'the stylesheet holds what the script prints, byte for byte: run it and paste its output').toBe(true);
    });

    // An image a decoder refuses plays its first frame alone, or nothing: the dot stands still or is
    // gone. Each of these is one field of the script's image changed (its chunk's checksum made
    // right again, but for the checksum case): the reader above refuses every one.
    it.each<[string, (png: Buffer) => Buffer]>([
      ['a frame count in its header that its frames do not match', (png) => withChunk(png, 'acTL', 0, (d) => d.writeUInt32BE(5, 0))],
      ['a chunk whose checksum is wrong', (png) => withChunk(png, 'fdAT', 3, (d) => { d[d.length - 1] ^= 0xff; }, false)],
      ['a frame header out of sequence', (png) => withChunk(png, 'fcTL', 5, (d) => d.writeUInt32BE(99, 0))],
      ['frame data out of sequence', (png) => withChunk(png, 'fdAT', 3, (d) => d.writeUInt32BE(99, 0))],
      ['a frame that keeps the one before (dispose: previous)', (png) => withChunk(png, 'fcTL', 5, (d) => { d[24] = 2; })],
      ['a frame blended over the one before', (png) => withChunk(png, 'fcTL', 5, (d) => { d[25] = 1; })],
      ['a frame that starts outside the image', (png) => withChunk(png, 'fcTL', 5, (d) => d.writeUInt32BE(3, 12))],
      ['bytes after its end', (png) => Buffer.concat([png, Buffer.from([0, 0, 0, 0])])],
      ['its end cut off', (png) => png.subarray(0, png.length - 12)],
    ])('an image with %s is refused', (_, broken) => {
      const png = breathApng() as Buffer;
      expect(() => readApng(png), 'the script\'s image as it is').not.toThrow();
      const bad = broken(png);
      expect(bad.equals(png), 'the image was changed').toBe(false);
      expect(() => readApng(bad)).toThrow();
    });

    // Firefox has no mask box image (neither -webkit-mask-box-image nor mask-border): with the mask
    // alone its dot would stand still. There, and only there, the dot keeps the animation of its
    // color that the other engines lost.
    it('keeps the color animation only for an engine with no mask box image', () => {
      expect(PULSE.split(SUPPORTS), 'one fallback block').toHaveLength(2);
      const rules = rulesOf(FALLBACK);
      expect(rules).toHaveLength(1);
      expect(declarations(rules[0][2])).toEqual([['animation', 'task-link-working-pulse 2s steps(16) infinite']]);
      const frames = block(FALLBACK, FALLBACK.indexOf('@keyframes task-link-working-pulse'));
      expect(new Set([...frames.matchAll(/([a-z-]+)\s*:/g)].map((m) => m[1]))).toEqual(new Set(['background-color']));
      // Outside that block nothing names the animation, in this stylesheet or another.
      expect(PULSE.replace(FALLBACK, '')).not.toMatch(/task-link-working-pulse/);
      const named = cssFiles().filter((file) => path.basename(file) !== 'working-pulse.css' && /task-link-working-pulse/.test(fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')));
      expect(named.map((file) => path.relative(ROOT, file))).toEqual([]);
    });

    it('holds still under reduced motion', () => {
      const rules = rulesOf(REDUCED);
      expect(rules).toHaveLength(1);
      expect(declarations(rules[0][2])).toEqual([['-webkit-mask-box-image', 'none'], ['animation', 'none']]);
      // After the mask and the fallback, at the same weight: it wins over both.
      expect(media).toBeGreaterThan(PULSE.indexOf(SUPPORTS));
      expect(PULSE.indexOf(SUPPORTS)).toBeGreaterThan(PULSE.indexOf(sel));
    });
  });

  it.each(GLYPHS)('$selector is still under reduced motion', ({ selector }) => {
    const rule = REDUCED.match(/\{\s*([^{}]+)\{\s*animation:\s*none;?\s*\}/);
    expect(rule, 'the reduced-motion rule').toBeTruthy();
    expect(rule![1].split(',').map((s) => s.trim())).toContain(selector);
  });

  it.each(GLYPHS)('$selector is a class the app really draws', ({ source, mark }) => {
    expect(read(source)).toMatch(mark);
  });

  it('is loaded with the global styles', () => {
    expect(read('web/src/styles/global-styles.ts')).toMatch(/import '\.\/working-pulse\.css'/);
  });

  it('iOS breathes the same glyphs and holds still under Reduce Motion', () => {
    const pulse = read('ios-native/Walnut/Views/Shared/WorkingPulse.swift');
    expect(pulse).toMatch(/accessibilityReduceMotion/);
    expect(pulse).toMatch(/active && !reduceMotion/);
    expect(read('ios-native/Walnut/Views/Tasks/TeamStatusViews.swift').match(/\.workingPulse\(/g)).toHaveLength(2);
    expect(read('ios-native/Walnut/Views/Tasks/TaskRow.swift')).toMatch(/circle\.lefthalf\.filled"\)\s*\.foregroundStyle\(Theme\.tint\)\s*\.workingPulse\(true\)/);
  });

  it('no other stylesheet animates a working glyph on its own', () => {
    const others = cssFiles().filter((file) => path.basename(file) !== 'working-pulse.css');
    const hits: string[] = [];
    for (const f of others) {
      const css = fs.readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
      for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        if (!/animation(?:-name)?\s*:\s*(?!none)/.test(m[2])) continue;
        if (/task-circle-running|org-state-working|session-taskbar-dot|task-working-pulse/.test(m[1])) {
          hits.push(`${path.relative(ROOT, f)}: ${m[1].trim()}`);
        }
      }
    }
    expect(hits, 'animate a working glyph only in working-pulse.css').toEqual([]);
  });
});
