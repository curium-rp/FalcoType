import { englishOrthographyRank } from "./english-wordlist.js";

const ORTHOGRAPHY_RULES = [
  [/^(.*[aeiou]c) \^ ly$/, "$1ally"],
  [/^(.+[aeioubmnp])le \^ ly$/, "$1ly"],
  [/^(.*t)e \^ (ry|ary)$/, "$1ory"],
  [/^(.+)m \^ tor(y|ily)$/, "$1mator$2"],
  [/^(.+)se \^ ar(y|ies)$/, "$1sor$2"],
  [/^(.*[naeiou])te? \^ cy$/, "$1cy"],
  [/^(.*(?:s|sh|x|z|zh)) \^ s$/, "$1es"],
  [/^(.*(?:oa|ea|i|ee|oo|au|ou|l|n|(?<![gin]a)r|t)ch) \^ s$/, "$1es"],
  [/^(.+[bcdfghjklmnpqrstvwxz])y \^ s$/, "$1ies"],
  [/^(.+)ie \^ ing$/, "$1ying"],
  [/^(.+[cdfghlmnpr])y \^ ist$/, "$1ist"],
  [/^(.+[bcdfghjklmnpqrstvwxz])y \^ ([a-hj-xz].*)$/, "$1i$2"],
  [/^(.+)te \^ en$/, "$1tten"],
  [/^(.+[ae]) \^ e(n|ns)$/, "$1$2"],
  [/^(.+)y \^ (ial|ially)$/, "$1$2"],
  [/^(.+i) \^ if(y|ying|ied|ies|ication|ications)$/, "$1f$2"],
  [/^(.*[^aeiou])y \^ if(y|ying|ied|ies|ication|ications)$/, "$1if$2"],
  [/^(.+)ic \^ (ical|ically)$/, "$1$2"],
  [/^(.+)ology \^ ic(al|ally)$/, "$1ologic$2"],
  [/^(.*)ry \^ ica(l|lly|lity)$/, "$1rica$2"],
  [/^(.*[l]) \^ is(t|ts)$/, "$1is$2"],
  [/^(.*)ry \^ ity$/, "$1rity"],
  [/^(.*)l \^ ity$/, "$1lity"],
  [/^(.+)rm \^ tiv(e|ity|ities)$/, "$1rmativ$2"],
  [/^(.+)e \^ tiv(e|ity|ities)$/, "$1ativ$2"],
  [/^(.+)y \^ iz(e|es|ing|ed|er|ers|ation|ations|able|ability)$/, "$1iz$2"],
  [/^(.+)y \^ is(e|es|ing|ed|er|ers|ation|ations|able|ability)$/, "$1is$2"],
  [/^(.+)al \^ iz(e|ed|es|ing|er|ers|ation|ations|m|ms|able|ability|abilities)$/, "$1aliz$2"],
  [/^(.+)al \^ is(e|ed|es|ing|er|ers|ation|ations|m|ms|able|ability|abilities)$/, "$1alis$2"],
  [/^(.+)ar \^ iz(e|ed|es|ing|er|ers|ation|ations|m|ms)$/, "$1ariz$2"],
  [/^(.+)ar \^ is(e|ed|es|ing|er|ers|ation|ations|m|ms)$/, "$1aris$2"],
  [/^(.*[lmnty]) \^ iz(e|es|ing|ed|er|ers|ation|ations|m|ms|able|ability|abilities)$/, "$1iz$2"],
  [/^(.*[lmnty]) \^ is(e|es|ing|ed|er|ers|ation|ations|m|ms|able|ability|abilities)$/, "$1is$2"],
  [/^(.+)al \^ olog(y|ist|ists|ical|ically)$/, "$1olog$2"],
  [/^(.+)(ar|er|or) \^ ish$/, "$1$2ish"],
  [/^(.+e)e \^ (e.+)$/, "$1$2"],
  [/^(.+[bcdfghjklmnpqrstuvwxz])e \^ ([aeiouy].*)$/, "$1$2"],
  [/^(.*(?:[bcdfghjklmnprstvwxyz]|qu)[aeiou])([bcdfgklmnprtvz]) \^ ([aeiouy].*)$/, "$1$2$2$3"],
].map(([pattern, replacement]) => [new RegExp(pattern.source, "iu"), replacement]);
const ORTHOGRAPHY_ALIASES = { able: "ible", ability: "ibility" };

function ruleCandidates(word, suffix) {
  const joined = `${word} ^ ${suffix}`;
  const out = [];
  for (const [pattern, replacement] of ORTHOGRAPHY_RULES) {
    if (pattern.test(joined)) out.push(joined.replace(pattern, replacement));
  }
  return out;
}

// What the rules alone make of word + suffix, before the word list picks one
// (or the plain join) by prominence. Empty when no rule applies. hop + ed is
// "hopped" here; the word list then picks the plain "hoped".
export function stenoSuffixRuleSpellings(word, suffix) {
  const alias = ORTHOGRAPHY_ALIASES[suffix];
  return [...(alias ? ruleCandidates(word, alias) : []), ...ruleCandidates(word, suffix)];
}

// The Book formatter supplies the English system's word prominence lookup.
// Boolean membership remains supported for explicit isolated fixtures.
export function applyStenoSuffix(word, suffix, known = englishOrthographyRank) {
  const separator = suffix.indexOf(" ");
  const rest = separator < 0 ? "" : suffix.slice(separator);
  if (separator >= 0) suffix = suffix.slice(0, separator);
  const candidates = [];
  const add = value => {
    const rank = known(value);
    if (rank === true || typeof rank === "number" && Number.isFinite(rank))
      candidates.push({ value, rank: rank === true ? 0 : rank });
  };
  const alias = ORTHOGRAPHY_ALIASES[suffix];
  if (alias) ruleCandidates(word, alias).forEach(add);
  const simple = word + suffix;
  add(simple);
  ruleCandidates(word, suffix).forEach(add);
  candidates.sort((a, b) => a.rank - b.rank);
  return (candidates[0]?.value ?? ruleCandidates(word, suffix)[0] ?? simple) + rest;
}

export function applyCase(text, mode) {
  if (!text) return text;
  const first = String.fromCodePoint(text.codePointAt(0));
  if (mode === "cap") return first.toUpperCase() + text.slice(first.length);
  if (mode === "lower") return first.toLowerCase() + text.slice(first.length);
  if (mode === "upper") {
    const cut = text.search(/\s/);
    return cut < 0 ? text.toUpperCase() : text.slice(0, cut).toUpperCase() + text.slice(cut);
  }
  return text;
}

