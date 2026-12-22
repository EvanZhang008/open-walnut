/**
 * The turn a full sign-in letter gets when an ask names a machine it cannot hold any more
 * (credential-ask.ts LETTER_ALSO_MAX): the ask went into a letter of its own, and this one says
 * which machines and where, so nothing is dropped without a word (Walnut VP, 12-22).
 */
import { credentialScopes, type CredentialAsk } from './credential-ask.js';
import type { ByLang, LetterLang } from './walnut-letters/languages.js';

const WORDS: ByLang<(hosts: string, subject: string) => string> = {
  en: (hosts, subject) => `This letter names as many machines as one letter holds, so the sign-in of ${hosts} is in a letter of its own: "${subject}".`,
  zh: (hosts, subject) => `\u8fd9\u5c01\u4fe1\u5df2\u5199\u6ee1\u4e00\u5c01\u4fe1\u80fd\u653e\u7684\u673a\u5668\u6570\uff0c${hosts} \u7684\u767b\u5f55\u5728\u53e6\u4e00\u5c01\u4fe1\u91cc\uff1a\u300c${subject}\u300d\u3002`,
};

/**
 * What `asked` asks that the full letter `held` does not name: the ask of the letter of its own, so
 * a machine the full letter already asks for is not asked in two letters (2026-12-22 review).
 */
export function credentialAskBeyond(asked: CredentialAsk, held: CredentialAsk): CredentialAsk | undefined {
  const named = new Set(credentialScopes(held).map((s) => s.host));
  const [own, ...also] = credentialScopes(asked).filter((s) => !named.has(s.host));
  return own ? { ...own, ...(also.length ? { also } : {}) } : undefined;
}

/** What `asked` asks of the machines the full letter `held` names (they fold there), or undefined. */
export function credentialAskWithin(asked: CredentialAsk, held: CredentialAsk): CredentialAsk | undefined {
  const named = new Set(credentialScopes(held).map((s) => s.host));
  const [own, ...also] = credentialScopes(asked).filter((s) => named.has(s.host));
  return own ? { ...own, ...(also.length ? { also } : {}) } : undefined;
}

/** The turn of the full letter: the machines its letter of its own asks for, and that letter. */
export function credentialFullNote(lang: LetterLang, beyond: CredentialAsk, subject: string): string {
  return WORDS[lang](credentialScopes(beyond).map((s) => s.host).join(', '), subject.slice(0, 120));
}
