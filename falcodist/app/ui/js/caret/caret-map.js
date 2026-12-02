// Where the caret stands after each stroke of a known outline for a word: the
// best split of the word's letters across the strokes, found by dynamic
// programming over a per-stroke score (the stroke's own dictionary text, then
// briefs, affixes and the theory's sound tables). Adapted from the steno caret
// mapper (lapwing-for-beginners caret/src/caret-mapper.js). Pure: no DOM,
// settings or dictionaries; callers pass each stroke's own text.
import { handParts } from "../steno/stroke-geometry.js";
import { normalizeOutline } from "../steno/keys.js";
import { LAPWING_THEORY } from "./theory-lapwing.js";
import { PLOVER_THEORY } from "./theory-plover.js";

// One chord as the scorer reads it: raw (normalized), left, vowels (with *), right,
// and the letters its own dictionary entry writes, if any.
function parseStroke(stroke, text = "") {
  const raw = normalizeOutline(String(stroke || "").trim());
  const { number, left, vowel, right } = handParts(raw);
  return { raw, isNumber: number, hasAsterisk: vowel.includes("*"), left, vowels: vowel, right,
    text: String(text || "").toLowerCase().replace(/[^\p{L}]/gu, "") };
}
function parseOutline(outline, texts = []) {
  const parts = Array.isArray(outline) ? outline : String(outline || "").split("/").filter(Boolean);
  return parts.map((part, i) => parseStroke(part, texts[i]));
}

export class CaretMap {
  constructor(theory = "lapwing") {
    this.theory = String(theory || "lapwing").toLowerCase();
    // Null-prototype copies: a stroke named like an Object property ("constructor")
    // must find nothing, not an inherited function.
    const own = table => Object.assign(Object.create(null), table);
    const base = this.theory === "plover" ? PLOVER_THEORY : LAPWING_THEORY;
    this.profile = Object.freeze({ ...base, initialMap: own(base.initialMap), vowelMap: own(base.vowelMap), finalMap: own(base.finalMap),
      prefixes: own(base.prefixes), suffixes: own(base.suffixes), stems: own(base.stems), fingerspelling: own(base.fingerspelling) });
    this.customStems = Object.create(null);
  }

  /**
   * Score how well a candidate substring segment matches a parsed steno stroke.
   */
  scoreSegment(parsedStroke, segment, strokeIndex, totalStrokes, isLastStroke, fullWord, prevSlice = '') {
    // When K > N, some strokes may legitimately map to empty string
    if (segment === '') {
      return -5; // Small penalty, but allowed when strokes exceed letters
    }

    const seg = segment.toLowerCase();
    const raw = parsedStroke.raw;
    let score = 0;

    const stems = this.profile.stems;
    const prefixes = this.profile.prefixes;
    const suffixes = this.profile.suffixes;
    const initialMap = this.profile.initialMap;
    const vowelMap = this.profile.vowelMap;
    const finalMap = this.profile.finalMap;
    const fingerspelling = this.profile.fingerspelling;

    // 00. The stroke's own dictionary text (TER is "ter", OR is "or"): when the
    // target spells it here, that is where the stroke writes. A text the target
    // doesn't spell here ("chew" for "tu") says nothing; the sound tables decide.
    const own = parsedStroke.text;
    if (own) {
      if (seg === own) return 400 + seg.length * 10;
      if (own.length >= 3 && seg.length >= 3 && (own.startsWith(seg) || seg.startsWith(own))) return 260 + Math.min(seg.length, own.length) * 8;
    }

    // 0. Direct Fingerspelling match (Chapter 18 & Learn Plover)
    if (fingerspelling && fingerspelling[raw] !== undefined) {
      const targetChar = fingerspelling[raw].toLowerCase();
      if (targetChar === '') {
        // Formatting/flag stroke (e.g. KPA* capitalization flag)
        return seg === '' ? 250 : -20;
      }
      if (seg === targetChar) {
        return 320;
      }
    }

    // 1. Direct Known Compound Stem / Brief match (any position)
    const stem = this.customStems[raw] || stems[raw];
    if (stem) {
      const cleanStem = stem.toLowerCase();
      if (seg === cleanStem) {
        return 290 + seg.length * 10;
      }
      if (cleanStem.length >= 3 && seg.startsWith(cleanStem)) {
        return 220 + cleanStem.length * 8;
      }
      if (cleanStem.startsWith(seg) && seg.length >= 3) {
        return 230 + seg.length * 8;
      }
    }

    // 2. Direct Known Prefix match (first stroke)
    if (strokeIndex === 0 && prefixes[raw]) {
      const pref = prefixes[raw];
      if (seg === pref) {
        return 240 + seg.length * 10;
      }
      if (pref.length >= 3 && seg.startsWith(pref)) {
        const extra = seg.slice(pref.length);
        const rCandidates = (finalMap[parsedStroke.right] || []).join('');
        const extraConsonants = extra.replace(/[aeiou]/g, '');
        if (extraConsonants.length > 0 && !extraConsonants.split('').every(c => rCandidates.includes(c))) {
          return -30;
        }
        return 200 + pref.length * 8;
      }
    }

    // 3. Known Suffix match (any non-initial stroke)
    if (strokeIndex > 0) {
      if (raw === '-BLT' || raw === 'BLT') {
        if (seg === 'bility' || seg === 'ability' || seg === 'ibility' || seg === 'ubility') return 320 + seg.length * 10;
      }
      if (raw === '-BL' || raw === 'BL' || raw === 'ABL' || raw === 'EBL') {
        if (seg === 'able' || seg === 'ible' || seg === 'ble' || seg === 'dable' || seg === 'uble') return 320 + seg.length * 10;
      }
      if (raw === '-RBL' || raw === 'RBL') {
        if (seg === 'tial' || seg === 'cial' || seg === 'shal' || seg === 'xious') return 320 + seg.length * 10;
      }
      if (raw === '-RBS' || raw === 'RBS') {
        if (seg === 'scious' || seg === 'tious' || seg === 'cious' || seg === 'shus' || seg === 'ious' || seg === 'ous') return 320 + seg.length * 10;
      }
      if (raw === '-PL' && seg === 'm') return 300;
      if (raw === '-P' && seg === 'p') return 300;
      if (raw === '*T' && (seg === 't' || seg === 'th')) return 300;
      if (raw === '*F' && (seg === 'f' || seg === 'v')) return 300;
      if (raw === '*S' && seg === 'st') return 300;
      if (raw === '-L' || raw === 'L') {
        if (seg === 'le' || seg === 'al' || seg === 'el' || seg === 'l' || seg === 'dle') return 300;
      }

      const expectedSuffix = suffixes[raw];
      if (expectedSuffix && seg === expectedSuffix) {
        return (isLastStroke ? 250 : 230) + seg.length * 10;
      }

      // Inflections: -D, -Z, -S, -G
      if (raw === '-D' || raw === 'D') {
        if (seg === 'd') {
          return prevSlice.endsWith('e') ? 240 : 210;
        }
        if (seg === 'ed') {
          return (!prevSlice.endsWith('e')) ? 240 : 190;
        }
      }

      if (raw === '-S' || raw === '-Z' || raw === 'S' || raw === 'Z') {
        if (seg === 's' || seg === 'es') return 230;
      }

      if (raw === '-G' || raw === 'G') {
        if (seg === 'ing' || seg === 'g') return 230;
      }

      // -LOUS and -OUS suffix handling
      if (raw === 'US' || raw === 'OUS' || raw === 'AOUS') {
        if (seg === 'ous') return 250 + seg.length * 10;
        if (seg === 'uous' || seg === 'eous' || seg === 'ious') return 230 + seg.length * 10;
        if (/^[bcdfghjklmnpqrstvwxyz]/.test(seg)) return -30;
      }
      if (raw === 'HRUS' || raw === 'HROUS' || raw === 'HRAOUS') {
        if (seg === 'lous') return 250 + seg.length * 10;
        if (seg === 'ulous' || seg === 'ilous' || seg === 'alous') return 230 + seg.length * 10;
      }
      if (raw === 'HRULS') {
        if (seg === 'lously') return 250 + seg.length * 10;
        if (seg === 'ulously' || seg === 'alously') return 230 + seg.length * 10;
      }
      if (raw === 'SHREU') {
        if (seg === 'ously' || seg === 'ly') return 240 + seg.length * 10;
      }
      if (raw === 'KWRUS' || raw === 'KWROUS' || raw === 'KWRAOUS') {
        if (seg === 'ious' || seg === 'ous' || seg === 'uous' || seg === 'eous') return 250 + seg.length * 10;
        if (/^[bcdfghklmnpqrstvwxz]/.test(seg)) return -30;
      }
      if (raw === 'RUS' || raw === 'ROUS') {
        if (seg === 'rous' || seg === 'orous' || seg === 'erous') return 240 + seg.length * 10;
      }
      if (raw === 'TPHUS' || raw === 'TPHOUS') {
        if (seg === 'nous' || seg === 'inous' || seg === 'enous') return 240 + seg.length * 10;
      }
      if (raw === 'PHUS' || raw === 'PHOUS') {
        if (seg === 'mous' || seg === 'amous' || seg === 'imous') return 240 + seg.length * 10;
      }
      if (raw === 'SHUS' || raw === 'SHAUS') {
        if (seg === 'cious' || seg === 'tious' || seg === 'xious' || seg === 'shus') return 240 + seg.length * 10;
      }
      if (raw === 'SKWRUS' || raw === 'SKWROUS') {
        if (seg === 'geous' || seg === 'gious' || seg === 'dgeous') return 240 + seg.length * 10;
      }

      // WAEUGS / WAEUT / AEUGS / EUGS variants
      if (raw === 'WAEUGS') {
        if (seg === 'ation' || seg === 'uation') return 240 + seg.length * 10;
        if (seg === 'tion') return 220 + seg.length * 10;
        if (seg === 'ations' || seg === 'uations') return 240 + seg.length * 10;
      }
      if (raw === 'WAEUT') {
        if (seg === 'uate' || seg === 'ate') return 240 + seg.length * 10;
      }
      if (raw === 'AEUGS') {
        if (seg === 'ation' || seg === 'tion') return 230 + seg.length * 10;
      }
      if (raw === 'EUGS') {
        if (seg === 'ition' || seg === 'tion' || seg === 'sion') return 230 + seg.length * 10;
      }
      if (raw === 'KWRAL' || raw === 'A*L' || raw === 'AL') {
        if (seg === 'al') return 230 + seg.length * 10;
      }
      if (raw === 'ALT' || raw === 'TPHALT') {
        if (seg === 'ality' || seg === 'nality') return 240 + seg.length * 10;
      }
      if (raw === 'TPHAEL') {
        if (seg === 'nally') return 240 + seg.length * 10;
      }
      if (raw === 'A*LZ' || raw === 'ALZ') {
        if (seg === 'als') return 230 + seg.length * 10;
      }
      if (raw === 'A*T') {
        if (seg === 'ate' || seg === 'at') return 230 + seg.length * 10;
      }
      if (raw === 'KHAEUGS') {
        if (seg === 'uation' || seg === 'tion') return 230 + seg.length * 10;
      }
      if (raw === 'KHAEUT') {
        if (seg === 'uate' || seg === 'te') return 230 + seg.length * 10;
      }
      if (raw === '-FL' || raw === 'TPHUL') {
        if (seg === 'ful' || seg === 'fully') return 230 + seg.length * 10;
      }
      if (raw === '-LS' || raw === 'HREUS') {
        if (seg === 'less' || seg === 'lessly') return 230 + seg.length * 10;
      }
      if (raw === '*PLT' || raw === '-PLT' || raw === 'PH-PB' || raw === 'PHEUPBT') {
        if (seg === 'ment' || seg === 'ments') return 230 + seg.length * 10;
      }
      if (raw === 'SHEUP' || raw === 'SH-P') {
        if (seg === 'ship' || seg === 'ships') return 230 + seg.length * 10;
      }
      if (raw === 'HAOD' || raw === 'HO*D') {
        if (seg === 'hood' || seg === 'hoods') return 230 + seg.length * 10;
      }
      if (raw === 'TPHES' || raw === 'TPH-S') {
        if (seg === 'ness' || seg === 'nesses') return 230 + seg.length * 10;
      }
      if (raw === 'KHRE' || raw === 'KHREU') {
        if (seg === 'cally' || seg === 'ically' || seg === 'ly') return 230 + seg.length * 10;
      }
      if (raw === 'KAEUGS') {
        if (seg === 'cation' || seg === 'cations') return 230 + seg.length * 10;
      }
      if (raw === 'RAEUGS') {
        if (seg === 'ration' || seg === 'rations') return 230 + seg.length * 10;
      }
      if (raw === 'LAEUGS') {
        if (seg === 'lation' || seg === 'lations') return 230 + seg.length * 10;
      }
      if (raw === 'TAEUGS') {
        if (seg === 'tation' || seg === 'tations') return 230 + seg.length * 10;
      }
      if (raw === 'SAEUGS') {
        if (seg === 'sation' || seg === 'zation') return 230 + seg.length * 10;
      }
      if (raw === 'PAEUGS') {
        if (seg === 'pation' || seg === 'pations') return 230 + seg.length * 10;
      }
      if (raw === 'OLG' || raw === 'KOLG') {
        if (seg === 'ology' || seg === 'logy') return 230 + seg.length * 10;
      }
      if (raw === 'KWREU') {
        if (seg === 'y' || seg === 'ly' || seg === 'i' || seg === 'ey') return 230 + seg.length * 10;
      }
      if (raw === 'TEU' || raw === 'TAOEU') {
        if (seg === 'ty' || seg === 'ity') return 230 + seg.length * 10;
      }
      if (raw === 'HREU' || raw === 'HRE') {
        if (seg === 'ly' || seg === 'y') return 230 + seg.length * 10;
      }
      if (raw === '-L' || raw === 'L') {
        if (seg === 'le' || seg === 'al' || seg === 'el' || seg === 'l' || seg === 'dle') return 300;
      }
      if (raw === '-F' && (seg === 'of' || seg === ' of')) {
        return 210;
      }
      if (raw === '-T' && (seg === 'the' || seg === ' the')) {
        return 210;
      }
    }

    // 4. KWR as silent linker or standalone vowel in middle strokes
    if (parsedStroke.left === 'KWR') {
      if (parsedStroke.vowels === 'EU' && parsedStroke.right === '') {
        if (seg === 'i' || seg === 'y') return 160;
      }
      if (parsedStroke.vowels === 'A' && parsedStroke.right === '') {
        if (seg === 'a') return 160;
      }
      if (parsedStroke.vowels === 'E' && parsedStroke.right === '') {
        if (seg === 'e') return 160;
      }
      if (parsedStroke.vowels === 'O' && parsedStroke.right === '') {
        if (seg === 'o') return 160;
      }
      if (parsedStroke.vowels === 'U' && parsedStroke.right === '') {
        if (seg === 'u') return 160;
      }
      if (parsedStroke.vowels === 'AEU' && parsedStroke.right === '') {
        if (seg === 'ia' || seg === 'a') return 160;
      }
      if (parsedStroke.vowels === 'OE' && parsedStroke.right === '') {
        if (seg === 'eo' || seg === 'o') return 160;
      }
    }

    // 5. Syllable components matching: left, vowels, right
    const leftCandidates = initialMap[parsedStroke.left] || [];
    let vowelCandidates = vowelMap[parsedStroke.vowels];
    if (!vowelCandidates && parsedStroke.vowels && parsedStroke.vowels.includes('*')) {
      const strippedVowels = parsedStroke.vowels.replace(/\*/g, '');
      vowelCandidates = strippedVowels ? vowelMap[strippedVowels] : vowelMap['*'];
    }
    if (!vowelCandidates) vowelCandidates = [];

    let rightCandidates = finalMap[parsedStroke.right] || [];
    if (parsedStroke.hasAsterisk && finalMap['*' + parsedStroke.right]) {
      rightCandidates = [...rightCandidates, ...finalMap['*' + parsedStroke.right]];
    }

    let bestCompScore = -100;

    for (const lCand of leftCandidates) {
      if (lCand !== '' && !seg.startsWith(lCand)) continue;

      const afterLeft = seg.slice(lCand.length);

      // Onset boundary constraint:
      // If the stroke has no left-hand consonant chord (left === '') and has vowels,
      // the segment must start with a valid vowel (it cannot start with an unchorded consonant
      // or an unrelated vowel that belongs to the preceding stroke).
      if (parsedStroke.left === '' && parsedStroke.vowels !== '' && strokeIndex > 0) {
        if (/^[bcdfghjklmnpqrstvwxyz]/i.test(afterLeft)) continue;
        if (vowelCandidates.length > 0 && !vowelCandidates.some(v => v !== '' && afterLeft.startsWith(v))) {
          continue;
        }
      }

      for (const rCand of rightCandidates) {
        if (rCand !== '' && !afterLeft.endsWith(rCand)) continue;

        const mid = afterLeft.slice(0, afterLeft.length - rCand.length);

        let vMatch = false;
        if (mid === '' && parsedStroke.vowels === '') {
          vMatch = true;
        } else {
          for (const vCand of vowelCandidates) {
            if (vCand === mid || (vCand !== '' && mid.includes(vCand)) || (mid === '' && vCand === '')) {
              vMatch = true;
              break;
            }
          }
        }

        if (vMatch) {
          let compScore = 70;
          if (lCand !== '') compScore += 30 + lCand.length * 4;
          if (rCand !== '') compScore += 30 + rCand.length * 4;
          if (mid !== '') compScore += 30 + mid.length * 4;

          // Extra bonus if stroke matches full segment exactly
          for (const vCand of vowelCandidates) {
            if (vCand === mid && lCand + vCand + rCand === seg) {
              compScore += 35;
              break;
            }
          }
          if (lCand + mid + rCand === seg) compScore += 25;

          if (compScore > bestCompScore) {
            bestCompScore = compScore;
          }
        }
      }
    }

    if (bestCompScore > 0) {
      score += bestCompScore;
    } else {
      // Partial component match: onset + vowel match (e.g. coda shared with next stroke)
      let onsetVowelMatch = false;
      for (const lCand of leftCandidates) {
        if (lCand !== '' && seg.startsWith(lCand)) {
          const rem = seg.slice(lCand.length);
          for (const vCand of vowelCandidates) {
            if (vCand === rem || (vCand !== '' && rem.startsWith(vCand))) {
              onsetVowelMatch = true;
              break;
            }
          }
        }
        if (onsetVowelMatch) break;
      }

      if (onsetVowelMatch) {
        score += 130 + seg.length * 5;
      } else {
        // Heuristic fallback matching character overlaps
        score -= 50;
        // Severe penalty if stroke specified an onset consonant that is not present in seg
        if (parsedStroke.left !== '' && !leftCandidates.some(l => l !== '' && seg.startsWith(l))) {
          score -= 80;
        }
        const lowerRaw = raw.toLowerCase();
        let matchedChars = 0;
        for (const ch of seg) {
          if (lowerRaw.includes(ch)) {
            matchedChars++;
            score += 10;
          }
        }
        // Vowel match bonus even if consonants don't align
        for (const vCand of vowelCandidates) {
          if (vCand && seg.includes(vCand)) score += 15;
        }
      }
    }

    // Length sanity penalty: avoid 1-letter strokes absorbing huge chunks, or vice versa
    const expectedLen = Math.max(1, 
      (parsedStroke.left ? (parsedStroke.left.length > 2 ? 2 : 1) : 0) +
      (parsedStroke.vowels ? 1 : 0) +
      (parsedStroke.right ? (parsedStroke.right.length > 2 ? 2 : 1) : 0)
    );
    const lenDiff = Math.abs(seg.length - expectedLen);
    score -= lenDiff * 5;

    return score;
  }

  /**
   * Main API: Maps steno outline strokes to exact caret positions in targetWord.
   * 
   * @param {string|string[]} outline - e.g. "OR/KWREU/SKWREU/TPHAL" or ["OR", "KWREU", "SKWREU", "TPHAL"]
   * @param {string} targetWord - e.g. "original"
   * @returns {Object} Mapping result with caret positions, slices, and visual representations
   */
  map(outline, targetWord, { texts = [] } = {}) {
    if (!targetWord || typeof targetWord !== 'string') {
      return { word: '', strokes: [], mapping: [], visual: '', visualSteps: [] };
    }

    const cleanWord = targetWord.trim();
    const strokes = parseOutline(outline, texts);
    const K = strokes.length;
    const N = cleanWord.length;

    if (K === 0) {
      return {
        word: cleanWord,
        strokes: [],
        mapping: [],
        visual: cleanWord,
        visualSteps: []
      };
    }

    // 1-stroke word: Caret is simply at the end of the word
    if (K === 1) {
      const strokeRaw = strokes[0].raw;
      return {
        word: cleanWord,
        strokes: [strokeRaw],
        mapping: [{
          stroke: strokeRaw,
          caret: N,
          slice: cleanWord,
          cumulative: cleanWord
        }],
        carets: [N],
        slices: [cleanWord],
        visual: `${cleanWord} |`,
        visualSteps: [`${cleanWord}|`]
      };
    }

    // Multi-stroke alignment via Dynamic Programming
    // Allows K > N when fingerspelling strokes exceed letters
    const dp = Array.from({ length: K + 1 }, () => Array(N + 1).fill(-Infinity));
    const parent = Array.from({ length: K + 1 }, () => Array(N + 1).fill(-1));

    dp[0][0] = 0;

    const allowEmpty = (K >= N);

    for (let i = 1; i <= K; i++) {
      const stroke = strokes[i - 1];
      const isLast = (i === K);

      // When K < N: each stroke gets at least 1 character
      // When K >= N: allow empty slices so every stroke has a position
      const minJ = allowEmpty ? 0 : i;
      const maxJ = isLast ? N : (allowEmpty ? N : N - (K - i));

      for (let j = minJ; j <= maxJ; j++) {
        const minP = allowEmpty ? 0 : i - 1;
        const maxP = allowEmpty ? j : j - 1;

        for (let p = minP; p <= maxP; p++) {
          if (dp[i - 1][p] === -Infinity) continue;

          const seg = cleanWord.slice(p, j);
          const prevSlice = (i >= 2 && parent[i - 1][p] !== -1) ? cleanWord.slice(parent[i - 1][p], p) : '';
          const s = this.scoreSegment(stroke, seg, i - 1, K, isLast, cleanWord, prevSlice);

          const totalScore = dp[i - 1][p] + s;
          if (totalScore > dp[i][j]) {
            dp[i][j] = totalScore;
            parent[i][j] = p;
          }
        }
      }
    }

    // Fallback if no path found
    let cuts = [];
    if (dp[K][N] === -Infinity) {
      cuts = this.fallbackProportionalCuts(strokes, cleanWord);
    } else {
      let curr = N;
      for (let i = K; i >= 1; i--) {
        cuts[i] = curr;
        curr = parent[i][curr];
      }
      cuts[0] = 0;
    }

    // Build mapping result and step-by-step visual caret strings
    const mapping = [];
    const visualParts = [];
    const visualSteps = [];

    for (let i = 0; i < K; i++) {
      const start = cuts[i];
      const end = cuts[i + 1];
      const slice = cleanWord.slice(start, end);
      const cumulative = cleanWord.slice(0, end);
      const caret = end;

      mapping.push({
        stroke: strokes[i].raw,
        caret,
        slice,
        cumulative
      });

      visualParts.push(slice.length > 0 ? slice : 'Ø');

      // Visual step: e.g. "or|iginal", "ori|ginal", "origi|nal", "original|"
      const stepStr = cleanWord.slice(0, caret) + '|' + cleanWord.slice(caret);
      visualSteps.push(stepStr);
    }

    return {
      word: cleanWord,
      strokes: strokes.map(s => s.raw),
      mapping,
      carets: mapping.map(m => m.caret),
      slices: mapping.map(m => m.slice),
      visual: visualParts.join(' | ') + ' |',
      visualSteps
    };
  }

  /**
   * Fallback proportional split if steno outline does not match word phonetically at all.
   */
  fallbackProportionalCuts(strokes, word) {
    const K = strokes.length;
    const N = word.length;
    const cuts = [0];
    for (let i = 1; i < K; i++) {
      const pos = Math.max(0, Math.min(N, Math.round((i * N) / K)));
      cuts.push(pos);
    }
    cuts.push(N);
    return cuts;
  }
}
