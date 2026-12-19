/**
 * The words of the user's own name (config.user.name, the installer's), lowercased, for a matcher that must know
 * him by name: "Alice's rule", "Alice said". Walnut is installed by anyone, so no matcher names one person
 * (tests/core/no-maintainer-name-in-matchers.test.ts); with no name set, a matcher knows him only as "you".
 *
 * Each word is letters and digits only (any script), 2 to 30 of them: a word holds no pattern character, so it goes
 * into a regular expression as it is. At most USER_NAME_WORDS_MAX words.
 */
export const USER_NAME_WORDS_MAX = 3

export function userNameWords(name: string | null | undefined): string[] {
  if (typeof name !== 'string') return []
  const words = name.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 2 && w.length <= 30)
  return [...new Set(words)].slice(0, USER_NAME_WORDS_MAX)
}
