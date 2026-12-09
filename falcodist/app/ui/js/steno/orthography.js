import { englishOrthographyRank, englishWordlistVersion } from "./english-wordlist.js";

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
].map(([pattern, replacement]) => {
  const rx = new RegExp(pattern.source, "iu");
  const split = pattern.source.split(" \\^ ");
  const suffixRx = split.length === 2 && !/\\\d|\(\?</.test(split[1]) ? new RegExp(`^${split[1]}`, "iu") : null;
  return [rx, replacement, suffixRx];
});
const ORTHOGRAPHY_ALIASES = { able: "ible", ability: "ibility" };

// Every rule is ^WORD \^ SUFFIX$. Pre-filter by suffix (and cache the small
// matching subset per suffix) so common suffixes only run 1-3 regexes.
const suffixRulesCache = new Map();
function rulesForSuffix(suffix) {
  let matched = suffixRulesCache.get(suffix);
  if (matched !== undefined) return matched;
  matched = [];
  for (let i = 0; i < ORTHOGRAPHY_RULES.length; i++) {
    const rule = ORTHOGRAPHY_RULES[i];
    if (!rule[2] || rule[2].test(suffix)) matched.push(rule);
  }
  if (suffixRulesCache.size >= 2048) suffixRulesCache.clear();
  suffixRulesCache.set(suffix, matched);
  return matched;
}

function ruleCandidates(word, suffix) {
  const joined = `${word} ^ ${suffix}`;
  // With one " ^ " in the joined string, a rule's " \^ " can only match the joint.
  const canPrefilter = !word.includes(" ^ ") && !suffix.includes(" ^ ");
  const rules = canPrefilter ? rulesForSuffix(suffix) : ORTHOGRAPHY_RULES;
  const out = [];
  for (let i = 0; i < rules.length; i++) {
    const pattern = rules[i][0];
    if (pattern.test(joined)) out.push(joined.replace(pattern, rules[i][1]));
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

const SUFFIX_CACHE_SIZE = 8192;
const suffixResultCache = new Map();
let cachedWordlistVersion = -1;

// The Book formatter supplies the English system's word prominence lookup.
// Boolean membership remains supported for explicit isolated fixtures.
export function applyStenoSuffix(word, suffix, known = englishOrthographyRank) {
  const useCache = known === englishOrthographyRank;
  let cacheKey = "";
  if (useCache) {
    const ver = englishWordlistVersion();
    if (ver !== cachedWordlistVersion) {
      suffixResultCache.clear();
      cachedWordlistVersion = ver;
    }
    cacheKey = `${word}\0${suffix}`;
    const hit = suffixResultCache.get(cacheKey);
    if (hit !== undefined) return hit;
  }
  const separator = suffix.indexOf(" ");
  const rest = separator < 0 ? "" : suffix.slice(separator);
  const head = separator < 0 ? suffix : suffix.slice(0, separator);
  let bestValue = null;
  let bestRank = Infinity;
  const add = value => {
    const rank = known(value);
    if (rank === true || typeof rank === "number" && Number.isFinite(rank)) {
      const score = rank === true ? 0 : rank;
      if (score < bestRank) { bestRank = score; bestValue = value; }
    }
  };
  const alias = ORTHOGRAPHY_ALIASES[head];
  if (alias) {
    const aliasMatches = ruleCandidates(word, alias);
    for (let i = 0; i < aliasMatches.length; i++) add(aliasMatches[i]);
  }
  const simple = word + head;
  add(simple);
  const suffixMatches = ruleCandidates(word, head);
  for (let i = 0; i < suffixMatches.length; i++) add(suffixMatches[i]);
  const result = (bestValue ?? suffixMatches[0] ?? simple) + rest;
  if (useCache) {
    if (suffixResultCache.size >= SUFFIX_CACHE_SIZE) suffixResultCache.clear();
    suffixResultCache.set(cacheKey, result);
  }
  return result;
}

export function applyCase(text, mode) {
  if (!text) return text;
  const code = text.charCodeAt(0);
  const first = code >= 0xD800 && code <= 0xDBFF ? String.fromCodePoint(text.codePointAt(0)) : text[0];
  if (mode === "cap") return first.toUpperCase() + text.slice(first.length);
  if (mode === "lower") return first.toLowerCase() + text.slice(first.length);
  if (mode === "upper") {
    const cut = text.search(/\s/);
    return cut < 0 ? text.toUpperCase() : text.slice(0, cut).toUpperCase() + text.slice(cut);
  }
  return text;
}

