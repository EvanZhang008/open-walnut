/**
 * Qwen3-ASR's own words for languages, shared by the engines that run it
 * (engine-mlx.ts through mlx-audio, engine-llama.ts through llama-server).
 *
 * The model writes `language <Name><asr_text><text>`. Left to itself it picks
 * the name; given `language <Name><asr_text>` as the start of its answer it
 * writes the text in that language.
 */

const NAMES: Record<string, string> = {
  zh: 'Chinese', en: 'English', ja: 'Japanese', ko: 'Korean',
  es: 'Spanish', fr: 'French', de: 'German', it: 'Italian',
  pt: 'Portuguese', ru: 'Russian', ar: 'Arabic', hi: 'Hindi',
  id: 'Indonesian', vi: 'Vietnamese', th: 'Thai', tr: 'Turkish',
  nl: 'Dutch', pl: 'Polish', uk: 'Ukrainian',
};

/**
 * Map an ISO 639-1 hint to the language name Qwen3-ASR expects.
 * Unknown/empty hints are omitted → the model auto-detects.
 */
export function qwenLanguageName(iso?: string): string | undefined {
  return iso ? NAMES[iso.toLowerCase()] : undefined;
}

/** The start of the model's answer that makes it write in `name`. */
export function qwenLanguagePrefill(name: string): string {
  return `language ${name}<asr_text>`;
}

/**
 * The language the model says it read in, as it names it ("English", "Cantonese").
 * `None` is its word for a sound it found no speech in: no language is reported then.
 */
export function qwenHeardLanguage(name: unknown): string | undefined {
  if (typeof name !== 'string') return undefined;
  const said = name.trim();
  return said && said.toLowerCase() !== 'none' ? said : undefined;
}

/** The model's answer taken apart: the text after the `language X<asr_text>` header, and the language the header names. */
export function readAsrReply(raw: string): { text: string; language?: string } {
  const i = raw.indexOf('<asr_text>');
  const header = i >= 0 ? /^\s*language\s+(.+?)\s*$/i.exec(raw.slice(0, i)) : /^language\s+(\S+)\s*/i.exec(raw);
  const rest = i >= 0 ? raw.slice(i + '<asr_text>'.length) : header ? raw.slice(header[0].length) : raw;
  const language = qwenHeardLanguage(header?.[1]);
  return { text: rest.replace(/<\/?asr_text>/g, '').trim(), ...(language ? { language } : {}) };
}
