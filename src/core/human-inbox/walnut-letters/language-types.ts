/**
 * The languages Walnut writes its own letters in, as plain data: how one is chosen, and how to add
 * one, is in languages.ts.
 */

export const LETTER_LANGUAGES = ['en', 'zh'] as const;
export type LetterLang = (typeof LETTER_LANGUAGES)[number];

/** One value per letter language: a kind's text table. */
export type ByLang<T> = Readonly<Record<LetterLang, T>>;
