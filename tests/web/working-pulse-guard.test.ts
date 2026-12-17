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

// The stylesheet's parts: what reduced motion stops, and the rest.
const media = PULSE.indexOf('@media (prefers-reduced-motion: reduce)');
const MOTION = PULSE.slice(0, media);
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
  // working (2026-12-02, chat-layer-memory.ts), so the dot animates its color instead. In Blink
  // that color animation is the main thread at work on every frame, for every dot (2026-12-16,
  // working-dots-idle.spec.ts). So Blink, and only Blink, is given no animation: the dot keeps its
  // color and an image that breathes masks it, as its mask box image (a mask layer, mask or
  // -webkit-mask, is clipped to the dot's round edge a second time and draws its rim lighter; the
  // box image is not).
  // Every other engine keeps the rule it had, to the letter. A mask gives the dot a paint layer of
  // its own (in WebKit a RenderLayer: a masked box "creates a group") and makes it a stacking
  // context, and in macOS WebKit, the Mac app's engine, a paint layer that lies over a composited
  // box is composited: read 2026-12-17, each masked dot over one became a layer, and the working
  // Home's layer memory read higher under the mask in one arrangement of two (working-pulse.css
  // has the numbers). Until that is settled the mask must not reach WebKit: it sits under
  // html[data-rendering-engine='blink'] (web/src/utils/webkit-engine.ts names the engine on the
  // root before the app mounts), and nowhere else.
  describe("a task link's dot", () => {
    const sel = "a.task-link[data-user-state='working']::before";
    const BLINK = "html[data-rendering-engine='blink'] ";
    const rulesOf = (css: string, selector = sel) => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => m[1].split(',').map((x) => x.trim()).includes(selector));
    /** A rule's declarations as [property, value]; an image's address is left out (a data URI holds a ";"). */
    const declarations = (body: string): Array<[string, string]> => body.replace(/url\((?:"[^"]*"|'[^']*'|[^)]*)\)/g, 'url()').split(';').map((d) => d.trim()).filter(Boolean)
      .map((d) => [d.slice(0, d.indexOf(':')).trim(), d.slice(d.indexOf(':') + 1).trim()]);
    /** What moves a box or makes it a layer: only the value "none" passes. */
    const MOVES = /^(animation(-[a-z-]+)?|transition(-[a-z-]+)?|opacity|transform|translate|rotate|scale|filter|backdrop-filter|will-change|(-webkit-)?mask(-[a-z-]+)?)$/;
    /** A picture, which can be one that plays. */
    const PICTURE = /^(background(-image)?|content|border-image(-source)?|list-style(-image)?)$/;
    const moving = (body: string) => declarations(body).filter(([p, v]) => (MOVES.test(p) && v !== 'none') || (PICTURE.test(p) && /url\(/.test(v))).map(([p]) => p);
    /**
     * A task link's ::before or ::after, however the selector is written: by the link's class, or
     * by the state the stamper gives it with no class named (`.markdown-body a[data-user-state=
     * 'working']::before` reaches the same dot).
     */
    const DOT = /((^|[^\w-])task-link(?![\w-])|\[data-user-state\b).*::?(before|after)\b/;
    /** The mask this stylesheet gives Blink, under either of its names, longhands too. */
    const BOX_IMAGE = /^(-webkit-mask-box-image|mask-border)(-[a-z-]+)?$/;
    /**
     * Every rule that could put the mask on an engine other than Blink or move the dot another way:
     *   any rule of any stylesheet, whatever its selector, that sets a mask box image (even to
     *   none: the two rules that may are the only ones that name it), and
     *   any rule for a task link's ::before or ::after that moves it, makes it a layer or gives it a
     *   picture that could play,
     * but the two that may: the color animation in its own rule in working-pulse.css, and a rule
     * there whose every selector is the dot under the root's Blink name.
     */
    const strays = (sheets: Array<{ file: string; css: string }>): string[] => {
      const hits: string[] = [];
      for (const { file, css } of sheets) {
        for (const m of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
          const selectors = m[1].split(',').map((x) => x.trim());
          const boxImage = declarations(m[2]).some(([p]) => BOX_IMAGE.test(p));
          const what = selectors.some((x) => DOT.test(x)) ? moving(m[2]) : [];
          if (!boxImage && what.length === 0) continue;
          const here = path.basename(file) === 'working-pulse.css';
          if (here && !boxImage && selectors.length === 1 && selectors[0] === sel && what.join() === 'animation') continue;
          if (here && selectors.every((x) => x === BLINK + sel)) continue;
          hits.push(`${file}: ${m[1].trim()} { ${what.join(', ') || 'a mask box image'} }`);
        }
      }
      return hits;
    };

    it('keeps, outside Blink, the rule it had: the animation of its color, to the letter', () => {
      expect(read('web/src/styles/globals.css')).toMatch(/a\.task-link\[data-user-state\]::before/);
      const rules = rulesOf(MOTION);
      expect(rules, 'the rule every engine reads').toHaveLength(1);
      expect(rules[0][1].trim(), 'a rule of its own').toBe(sel);
      expect(declarations(rules[0][2])).toEqual([['animation', 'task-link-working-pulse 2s steps(16) infinite']]);
      expect(PULSE.split('@keyframes task-link-working-pulse'), 'one set of keyframes').toHaveLength(2);
      const frames = block(PULSE, PULSE.indexOf('@keyframes task-link-working-pulse'));
      expect(frames.replace(/\s+/g, ' ')).toBe('@keyframes task-link-working-pulse { 0%, 100% { background-color: var(--success); } 50% { background-color: color-mix(in srgb, var(--success) 55%, transparent); } }');
      // Still under reduced motion, in the list every working glyph is in.
      const still = rulesOf(REDUCED);
      expect(still).toHaveLength(1);
      expect(declarations(still[0][2])).toEqual([['animation', 'none']]);
      // No other stylesheet names the animation.
      const named = cssFiles().filter((file) => path.basename(file) !== 'working-pulse.css' && /task-link-working-pulse/.test(fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')));
      expect(named.map((file) => path.relative(ROOT, file))).toEqual([]);
    });

    it('in Blink runs no animation and breathes by its mask box image alone', () => {
      const rules = rulesOf(MOTION, BLINK + sel);
      expect(rules, 'the Blink rule').toHaveLength(1);
      expect(rules[0][1].trim(), 'a rule of its own').toBe(BLINK + sel);
      expect(declarations(rules[0][2]).map(([p, v]) => (p === 'animation' ? `${p}: ${v}` : p))).toEqual(['animation: none', '-webkit-mask-box-image']);
      // It comes after the rule it takes over and weighs more: it wins wherever it is loaded.
      expect(MOTION.indexOf(BLINK + sel)).toBeGreaterThan(MOTION.indexOf(sel));
      // Under reduced motion the mask goes too (the animation is none already), after the rule that set it.
      const still = rulesOf(REDUCED, BLINK + sel);
      expect(still).toHaveLength(1);
      expect(declarations(still[0][2])).toEqual([['-webkit-mask-box-image', 'none']]);
      expect(media).toBeGreaterThan(PULSE.indexOf(BLINK + sel));
    });

    it('the mask reaches no engine but Blink, and nothing else moves a task link\'s dot', () => {
      const sheets = cssFiles().map((file) => ({ file: path.relative(ROOT, file), css: fs.readFileSync(file, 'utf8') }));
      expect(strays(sheets), 'a task link dot moves only by the color animation working-pulse.css gives every engine and by the mask it gives Blink').toEqual([]);
      // This stylesheet's rules for the dot are the four pinned here: the animation and Blink's mask, and each one's rule under reduced motion.
      expect(rulesOf(PULSE)).toHaveLength(2);
      expect(rulesOf(PULSE, BLINK + sel)).toHaveLength(2);
      expect([...PULSE.matchAll(/-webkit-mask-box-image\s*:/g)], 'the mask is set in Blink\'s two rules alone').toHaveLength(2);
    });

    // Each of these, in a stylesheet, is a mask (or another thing that moves the dot) that reaches an
    // engine other than Blink, or a rule no test pins: the scan above refuses every one.
    const MASK = '-webkit-mask-box-image: url("data:image/png;base64,AAAA") 0 stretch;';
    it.each<[string, string, string]>([
      ['the mask with no engine named', 'web/src/styles/working-pulse.css', `${sel} { ${MASK} }`],
      ['the mask for Blink and, in the same rule, for everyone', 'web/src/styles/working-pulse.css', `${BLINK}${sel}, ${sel} { ${MASK} }`],
      ['the mask under WebKit\'s name', 'web/src/styles/working-pulse.css', `html[data-rendering-engine='webkit'] ${sel} { ${MASK} }`],
      ['the mask under Blink\'s name in another stylesheet', 'web/src/styles/globals.css', `${BLINK}${sel} { ${MASK} }`],
      ['a mask layer on the link\'s ::after', 'web/src/styles/globals.css', '.chat a.task-link::after { mask: url(x.png); }'],
      ['an opacity animation on the dot (the 2026-12-02 rule)', 'web/src/styles/working-pulse.css', `${sel} { animation: task-working-pulse 2s ease-in-out infinite; opacity: 0.9; }`],
      ['a second animation of the dot in another stylesheet', 'web/src/styles/globals.css', `.session-msg ${sel} { animation: other 1s infinite; }`],
      ['a picture that could play as the dot\'s background', 'web/src/styles/globals.css', `${sel} { background-image: url(breath.png); }`],
      // The same dot reached with no class named (the second review round, 2026-12-17).
      ['the mask on the link\'s state alone, no class named', 'web/src/styles/globals.css', `.markdown-body a[data-user-state='working']::before { ${MASK} }`],
      ['the mask under its standard name', 'web/src/styles/working-pulse.css', `${sel} { mask-border: url(x.png) 0 stretch; }`],
      ['the mask\'s image alone, by its longhand', 'web/src/styles/working-pulse.css', `${sel} { -webkit-mask-box-image-source: url(x.png); }`],
      ['a mask box image on anything else', 'web/src/styles/globals.css', `.chip::before { ${MASK} }`],
      ['a mask box image set to none in another stylesheet', 'web/src/styles/globals.css', `${BLINK}${sel} { -webkit-mask-box-image: none; }`],
      ['the mask slipped into the rule every engine reads', 'web/src/styles/working-pulse.css', `${sel} { animation: task-link-working-pulse 2s steps(16) infinite; -webkit-mask-box-image: none; }`],
      ['an animation on the state\'s ::before with no class named', 'web/src/styles/globals.css', `a[data-user-state='working']::before { animation: other 1s infinite; }`],
    ])('%s is refused', (_, file, css) => {
      expect(strays([{ file, css }])).toHaveLength(1);
    });
    it('a rule for a link\'s state that only colors its dot passes the scan', () => {
      expect(strays([{ file: 'web/src/styles/org-brief.css', css: ".org-brief-body .org-brief-now[data-user-state='working']::before { background: var(--success); } a.task-link[data-user-state]::before { content: ''; border-radius: 50%; }" }])).toEqual([]);
    });
    it('the two rules that may move the dot pass the same scan', () => {
      expect(strays([{ file: 'web/src/styles/working-pulse.css', css: `${sel} { animation: task-link-working-pulse 2s steps(16) infinite; } ${BLINK}${sel} { animation: none; ${MASK} }` }])).toEqual([]);
    });

    it('is masked in Blink by an image whose alpha is the breath: full, down to 55% in 16 steps over a second, and back, without end', () => {
      const rule = rulesOf(MOTION, BLINK + sel)[0][2];
      // No slices, stretched: the whole image is the middle piece, drawn over the whole dot.
      const uri = rule.match(/-webkit-mask-box-image:\s*url\("data:image\/png;base64,([A-Za-z0-9+/=]+)"\) 0 stretch;/);
      expect(uri, 'the image is in the stylesheet itself: no request, no frame without it').toBeTruthy();
      const bytes = Buffer.from(uri![1], 'base64');
      const image = readApng(bytes);
      expect(image.plays, 'plays without end').toBe(0);
      // 32 steps, 2 s in all, as the keyframes' steps(16) draw each half. Each frame's time is a whole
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
