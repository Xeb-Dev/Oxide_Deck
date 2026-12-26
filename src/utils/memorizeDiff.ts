/**
 * Text algorithms for Oxide Deck Memorize Game Mode:
 * - Tokenization (words, punctuation, whitespace)
 * - Vanishing Ladder cloze mask generation (Level 1..6)
 * - First-letter mnemonic transformation
 * - Keyword salience detection
 * - Verbatim diff comparison (Levenshtein distance, sequence alignment)
 * - Diacritic normalization
 */

export interface TextToken {
  id: string;
  original: string;
  cleanWord: string;
  isWord: boolean;
  prefix: string;
  suffix: string;
  firstLetter: string;
  isKeyword?: boolean;
  hasPeriod?: boolean;
  isFollowedByNewline?: boolean;
}

export type VanishingLevel = 1 | 2 | 3 | 4 | 5 | 6;

export const VANISHING_LADDER_LEVELS: readonly VanishingLevel[] = [1, 2, 3, 4, 5, 6];

export const VANISHING_LADDER_LABELS: Record<VanishingLevel, string> = {
  1: "1. Full Read",
  2: "2. 25% Vanished",
  3: "3. 50% Vanished",
  4: "4. First-Letter",
  5: "5. Ghost",
  6: "6. Blind Ghost",
};

export const VANISHING_LADDER_DESCRIPTIONS: Record<VanishingLevel, string> = {
  1: "All words visible for guided reading and typing",
  2: "25% of key words hidden with exact letter-count blanks",
  3: "50% of words hidden with exact letter-count blanks",
  4: "Every word reduced to its first letter and letter-count blanks",
  5: "Ghost: 100% of words hidden with exact letter-count blanks",
  6: "Blind Ghost: 100% of words and word lengths hidden",
};

const COMMON_STOP_WORDS = new Set([
  "a", "an", "the", "and", "or", "but", "if", "then", "else", "when", "at",
  "from", "by", "for", "with", "about", "against", "between", "into", "through",
  "during", "before", "after", "above", "below", "to", "of", "in", "on", "is",
  "are", "was", "were", "be", "been", "being", "have", "has", "had", "do",
  "does", "did", "can", "could", "shall", "should", "will", "would", "may",
  "might", "must", "it", "its", "this", "that", "these", "those", "i", "you",
  "he", "she", "we", "they", "me", "him", "her", "us", "them", "my", "your",
  "his", "our", "their"
]);

export interface WordMatchOptions {
  caseSensitive?: boolean;
  ignorePunctuation?: boolean;
  forgivingAccents?: boolean;
}

/**
 * Strips diacritics, accents, and normalizes typographic punctuation (quotes, apostrophes, dashes)
 * for robust, forgiving comparisons (e.g., 'café' -> 'cafe', 'don’t' -> 'don't', '“text”' -> '"text"')
 */
export function normalizeDiacritics(text: string): string {
  return normalizeTypographicChars(text)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

export function normalizeTypographicChars(text: string): string {
  return text
    .replace(/[’‘ʻʼʽ‵`]/g, "'") // Normalize all typographic single quotes and apostrophes to standard '
    .replace(/[“”„«»]/g, '"')   // Normalize all typographic double quotes to standard "
    .replace(/[—–−]/g, "-")     // Normalize all typographic dashes to standard -
    .replace(/…/g, "...");       // Normalize typographic ellipsis
}

/**
 * Strips apostrophes, hyphens, and surrounding punctuation for forgiving matching
 * (e.g., "don't" -> "dont", "users'" -> "users", "well-known" -> "wellknown")
 */
export function stripPunctuation(text: string): string {
  return normalizeDiacritics(text).replace(/['"_\-.,;:!?()[\]{}¿¡]/g, "");
}

/**
 * Normalizes text according to explicit memorization strictness options.
 */
export function normalizeTextForMatch(text: string, opts: WordMatchOptions = {}): string {
  const {
    caseSensitive = false,
    ignorePunctuation = true,
    forgivingAccents = true,
  } = opts;

  let out = normalizeTypographicChars(text).trim();
  out = forgivingAccents
    ? out.normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    : out.normalize("NFC");

  if (!caseSensitive) {
    out = out.toLowerCase();
  }

  if (ignorePunctuation) {
    out = out.replace(/['"_\-.,;:!?()[\]{}¿¡/\\]/g, "");
  }

  return out.replace(/\s+/g, " ").trim();
}

export interface TokenMatchResult {
  isMatch: boolean;
  needsPunctuation: string | null;
}

/**
 * Checks whether a typed word matches an expected TextToken under active strictness settings.
 */
export function checkTokenMatch(
  typed: string,
  token: Pick<TextToken, "cleanWord" | "prefix" | "suffix" | "hasPeriod">,
  opts: WordMatchOptions = {}
): TokenMatchResult {
  const { ignorePunctuation = true } = opts;
  const typedTrim = typed.trim();
  if (!typedTrim) return { isMatch: false, needsPunctuation: null };

  const strictOpts: WordMatchOptions = { ...opts, ignorePunctuation: false };
  const strippedOpts: WordMatchOptions = { ...opts, ignorePunctuation: true };

  const normTypedStrict = normalizeTextForMatch(typedTrim, strictOpts);
  const normExpectedFull = normalizeTextForMatch(`${token.cleanWord}${token.suffix}`, strictOpts);
  const normExpectedWithPrefix = normalizeTextForMatch(`${token.prefix}${token.cleanWord}${token.suffix}`, strictOpts);
  const normExpectedBase = normalizeTextForMatch(token.cleanWord, strictOpts);
  const normExpectedPeriod = token.hasPeriod
    ? normalizeTextForMatch(`${token.cleanWord}.`, strictOpts)
    : null;

  if (ignorePunctuation) {
    const strippedTyped = normalizeTextForMatch(typedTrim, strippedOpts);
    const strippedExpected = normalizeTextForMatch(token.cleanWord, strippedOpts);
    const isMatch =
      normTypedStrict === normExpectedFull ||
      normTypedStrict === normExpectedWithPrefix ||
      (strippedTyped.length > 0 && strippedTyped === strippedExpected);
    return { isMatch, needsPunctuation: null };
  }

  // Strict punctuation mode: require exact prefix/suffix punctuation when present
  const expectedPunctMatches = token.suffix
    ? normTypedStrict === normExpectedFull ||
      normTypedStrict === normExpectedWithPrefix ||
      (normExpectedPeriod !== null && normTypedStrict === normExpectedPeriod)
    : normTypedStrict === normExpectedBase || normTypedStrict === normExpectedWithPrefix;

  if (expectedPunctMatches) {
    return { isMatch: true, needsPunctuation: null };
  }

  // Check if the base word itself is right and only punctuation is missing
  const strippedTyped = normalizeTextForMatch(typedTrim, strippedOpts);
  const strippedExpected = normalizeTextForMatch(token.cleanWord, strippedOpts);
  if (strippedTyped.length > 0 && strippedTyped === strippedExpected && token.suffix) {
    return {
      isMatch: false,
      needsPunctuation: token.hasPeriod ? "." : token.suffix,
    };
  }

  return { isMatch: false, needsPunctuation: null };
}

/**
 * Tokenizes arbitrary text into discrete word and non-word structures.
 * Accurately separates leading/trailing punctuation (quotes, brackets, periods) into prefix/suffix
 * while preserving internal contractions (e.g. "don't") and hyphens (e.g. "state-of-the-art").
 */
export function tokenizeText(text: string): TextToken[] {
  if (!text) return [];

  const tokens: TextToken[] = [];
  let tokenCounter = 0;

  // Split on whitespace while preserving whitespace chunks
  const parts = text.split(/(\s+)/);

  for (const part of parts) {
    if (!part) continue;
    if (/^\s+$/.test(part)) {
      tokens.push({
        id: `ws-${tokenCounter++}`,
        original: part,
        cleanWord: "",
        isWord: false,
        prefix: "",
        suffix: "",
        firstLetter: "",
      });
      continue;
    }

    // Locate the first and last Unicode letter or digit
    const firstWordCharIdx = part.search(/[\p{L}\p{N}]/u);
    if (firstWordCharIdx === -1) {
      // Entire token is pure punctuation (e.g. "---", "...", "***")
      tokens.push({
        id: `p-${tokenCounter++}`,
        original: part,
        cleanWord: "",
        isWord: false,
        prefix: part,
        suffix: "",
        firstLetter: "",
      });
      continue;
    }

    // Scan backwards from end of token to find last Unicode letter or digit
    let lastWordCharIdx = part.length - 1;
    while (lastWordCharIdx >= firstWordCharIdx) {
      if (/[\p{L}\p{N}]/u.test(part[lastWordCharIdx])) {
        break;
      }
      lastWordCharIdx--;
    }

    const prefix = part.slice(0, firstWordCharIdx);
    const cleanWord = part.slice(firstWordCharIdx, lastWordCharIdx + 1);
    const suffix = part.slice(lastWordCharIdx + 1);

    tokens.push({
      id: `w-${tokenCounter++}`,
      original: part,
      cleanWord,
      isWord: true,
      prefix,
      suffix,
      firstLetter: cleanWord.charAt(0),
      isKeyword: !COMMON_STOP_WORDS.has(cleanWord.toLowerCase()) && cleanWord.length > 2,
      hasPeriod: suffix.includes("."),
    });
  }

  // Second pass: detect if word is followed by a newline in whitespace
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].isWord) {
      if (i + 1 < tokens.length && !tokens[i + 1].isWord && tokens[i + 1].original.includes("\n")) {
        tokens[i].isFollowedByNewline = true;
      }
    }
  }

  return tokens;
}

/**
 * Chunks long passages into natural breath units/paragraphs for manageable stepped memorization.
 * Preserves verse lines, sentences, and full stops within stanzas.
 */
export function chunkPassage(text: string): string[] {
  if (!text) return [];

  // Split primarily on explicit paragraph/stanza breaks (double newlines)
  const paragraphChunks = text
    .split(/\n\s*\n+/)
    .map((c) => c.trim())
    .filter(Boolean);

  if (paragraphChunks.length > 1) {
    return paragraphChunks;
  }

  // If text is moderate length (<= 60 words), keep as 1 chunk to preserve line breaks and sentence flow
  const words = text.split(/\s+/);
  if (words.length <= 60) {
    return [text.trim()];
  }

  // For very long unbroken text, group on sentence boundaries (. ! ?) around ~35-45 words
  const sentences = text.split(/(?<=[.!?])\s+/).filter(Boolean);
  const chunks: string[] = [];
  let currentChunk: string[] = [];
  let currentWordCount = 0;

  for (const s of sentences) {
    const sWords = s.split(/\s+/).length;
    if (currentWordCount + sWords > 40 && currentChunk.length > 0) {
      chunks.push(currentChunk.join(" "));
      currentChunk = [s];
      currentWordCount = sWords;
    } else {
      currentChunk.push(s);
      currentWordCount += sWords;
    }
  }

  if (currentChunk.length > 0) {
    chunks.push(currentChunk.join(" "));
  }

  return chunks.length > 0 ? chunks : [text.trim()];
}

/**
 * Determines whether a word token should be hidden given a VanishingLevel.
 * Level 1: 100% visible (Full Read)
 * Level 2: 25% hidden (high salience words)
 * Level 3: 50% hidden (alternating words)
 * Level 4: First-letter mnemonic mode (all words show first letter only)
 * Level 5: 100% hidden with character-length underscores (Ghost)
 * Level 6: 100% hidden with uniform length-obscured placeholders (Blind Ghost)
 */
export function isTokenHiddenAtLevel(
  token: TextToken,
  wordIndex: number,
  level: VanishingLevel,
  revealedTokenIds: Set<string>
): boolean {
  if (!token.isWord) return false;
  if (revealedTokenIds.has(token.id)) return false;

  switch (level) {
    case 1:
      return false;
    case 2:
      // Hide ~25% of words (keywords first)
      return token.isKeyword ? wordIndex % 3 === 0 : false;
    case 3:
      // Hide ~50% of words (alternating)
      return wordIndex % 2 === 1;
    case 4:
      // First-letter mode: structurally hidden, but first letter will be rendered
      return true;
    case 5:
    case 6:
      // 100% hidden (Ghost & Blind Ghost)
      return true;
    default:
      return false;
  }
}

/**
 * Formats a hidden word placeholder with matching length underscores or blanks,
 * preserving internal contraction apostrophes and hyphens for clear mental scaffolding.
 * When `hideLength` is true (e.g. Blind Ghost mode), returns a fixed-length indicator so word length is hidden.
 */
export function formatPlaceholder(
  word: string,
  showFirstLetter: boolean = false,
  hideLength: boolean = false
): string {
  if (!word) return "";
  if (hideLength) {
    return showFirstLetter ? `${word.charAt(0)}···` : "···";
  }
  return word
    .split("")
    .map((char, idx) => {
      if (idx === 0 && showFirstLetter) return char;
      if (/['’\-_]/.test(char)) return char; // Preserve internal apostrophes and hyphens
      return "_";
    })
    .join("");
}

/**
 * Computes Levenshtein edit distance between two strings
 */
export function levenshteinDistance(a: string, b: string, caseSensitive: boolean = false): number {
  const s1 = caseSensitive ? a : a.toLowerCase();
  const s2 = caseSensitive ? b : b.toLowerCase();
  const m = s1.length;
  const n = s2.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => Array(n + 1).fill(0));

  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;

  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      if (s1[i - 1] === s2[j - 1]) {
        dp[i][j] = dp[i - 1][j - 1];
      } else {
        dp[i][j] = 1 + Math.min(dp[i - 1][j], dp[i][j - 1], dp[i - 1][j - 1]);
      }
    }
  }
  return dp[m][n];
}

export interface DiffResultToken {
  type: "exact" | "typo" | "missing" | "extra";
  text: string;
  expected?: string;
  isKeyword?: boolean;
}

export interface VerbatimDiffAnalysis {
  tokens: DiffResultToken[];
  accuracyPct: number;
  keywordAccuracyPct: number;
  isPerfect: boolean;
  totalWords: number;
  matchedWords: number;
}

/**
 * Compares user typed answer word-for-word against the target text using DP sequence alignment,
 * producing token-by-token diff with accurate handling of skipped/extra words, typos,
 * diacritics, case sensitivity, and punctuation rules.
 */
export function analyzeVerbatimDiff(
  targetText: string,
  userText: string,
  optionsOrForgiving: boolean | WordMatchOptions = true
): VerbatimDiffAnalysis {
  const opts: WordMatchOptions =
    typeof optionsOrForgiving === "boolean"
      ? { forgivingAccents: optionsOrForgiving, ignorePunctuation: true, caseSensitive: false }
      : {
          forgivingAccents: optionsOrForgiving.forgivingAccents ?? true,
          ignorePunctuation: optionsOrForgiving.ignorePunctuation ?? true,
          caseSensitive: optionsOrForgiving.caseSensitive ?? false,
        };

  const targetWords = tokenizeText(targetText).filter((t) => t.isWord);
  const userWords = tokenizeText(userText).filter((t) => t.isWord);

  const normalizeWord = (token: TextToken) => {
    const source = opts.ignorePunctuation === false ? token.original : token.cleanWord;
    return normalizeTextForMatch(source, opts);
  };

  const m = targetWords.length;
  const n = userWords.length;

  const tNorm = targetWords.map(normalizeWord);
  const uNorm = userWords.map(normalizeWord);
  const tLoose = targetWords.map((w) => normalizeDiacritics(w.cleanWord));
  const uLoose = userWords.map((w) => normalizeDiacritics(w.cleanWord));

  const dp: number[][] = Array.from({ length: m + 1 }, () => Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;

  const isMinorTypo = (i: number, j: number): boolean => {
    const tw = tNorm[i];
    const uw = uNorm[j];
    if (tw === uw) return false;
    // Accent/case/punctuation-only variance when strict mode is active
    if (tLoose[i] === uLoose[j] && tLoose[i].length > 0) return true;
    const dist = levenshteinDistance(tLoose[i], uLoose[j], false);
    return (tLoose[i].length > 3 && dist <= 2) || (tLoose[i].length === 3 && dist <= 1);
  };

  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      let best = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1);
      if (tNorm[i - 1] === uNorm[j - 1]) {
        best = Math.min(best, dp[i - 1][j - 1]);
      } else if (isMinorTypo(i - 1, j - 1)) {
        best = Math.min(best, dp[i - 1][j - 1] + 0.5);
      }
      dp[i][j] = best;
    }
  }

  // Backtrack optimal alignment
  const alignedRev: DiffResultToken[] = [];
  let i = m;
  let j = n;
  let matchedCount = 0;
  let matchedKeywordCount = 0;
  const targetKeywordCount = targetWords.filter((tw) => tw.isKeyword).length;

  const EPS = 1e-6;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && tNorm[i - 1] === uNorm[j - 1] && Math.abs(dp[i][j] - dp[i - 1][j - 1]) < EPS) {
      const tw = targetWords[i - 1];
      const uw = userWords[j - 1];
      alignedRev.push({
        type: "exact",
        text: opts.ignorePunctuation === false ? uw.original : uw.cleanWord,
        expected: opts.ignorePunctuation === false ? tw.original : tw.cleanWord,
        isKeyword: tw.isKeyword,
      });
      matchedCount += 1;
      if (tw.isKeyword) matchedKeywordCount += 1;
      i--;
      j--;
    } else if (i > 0 && j > 0 && isMinorTypo(i - 1, j - 1) && Math.abs(dp[i][j] - (dp[i - 1][j - 1] + 0.5)) < EPS) {
      const tw = targetWords[i - 1];
      const uw = userWords[j - 1];
      alignedRev.push({
        type: "typo",
        text: opts.ignorePunctuation === false ? uw.original : uw.cleanWord,
        expected: opts.ignorePunctuation === false ? tw.original : tw.cleanWord,
        isKeyword: tw.isKeyword,
      });
      matchedCount += 0.75;
      if (tw.isKeyword) matchedKeywordCount += 0.75;
      i--;
      j--;
    } else if (i > 0 && Math.abs(dp[i][j] - (dp[i - 1][j] + 1)) < EPS) {
      const tw = targetWords[i - 1];
      alignedRev.push({
        type: "missing",
        text: opts.ignorePunctuation === false ? tw.original : tw.cleanWord,
        expected: opts.ignorePunctuation === false ? tw.original : tw.cleanWord,
        isKeyword: tw.isKeyword,
      });
      i--;
    } else {
      const uw = userWords[j - 1];
      alignedRev.push({
        type: "extra",
        text: opts.ignorePunctuation === false ? uw.original : uw.cleanWord,
      });
      j--;
    }
  }

  const resultTokens = alignedRev.reverse();
  const totalWords = Math.max(1, targetWords.length);
  const accuracyPct = Math.round(Math.min(100, Math.max(0, (matchedCount / totalWords) * 100)));
  const keywordAccuracyPct =
    targetKeywordCount > 0
      ? Math.round(Math.min(100, Math.max(0, (matchedKeywordCount / targetKeywordCount) * 100)))
      : accuracyPct;

  return {
    tokens: resultTokens,
    accuracyPct,
    keywordAccuracyPct,
    isPerfect: resultTokens.every((t) => t.type === "exact") && targetWords.length > 0,
    totalWords: targetWords.length,
    matchedWords: Math.round(matchedCount),
  };
}

export interface ExtremeSimilarityAnalysis {
  /** Blended 0..100 similarity score combining sequence recall, unordered concept recall, keyword overlap, and fuzzy character similarity */
  similarityPct: number;
  /** Ordered sequence alignment accuracy (0..100) from analyzeVerbatimDiff */
  verbatimPct: number;
  /** Salient keyword recall accuracy (0..100) — ignores stop words & allows paraphrased word order */
  keywordRecallPct: number;
  /** Unordered bag-of-words F1 concept overlap (0..100) with fuzzy typo matching */
  conceptOverlapPct: number;
  /** Character-level Sørensen–Dice bigram similarity (0..100) */
  charSimilarityPct: number;
  /** True when similarityPct >= thresholdPct */
  passed: boolean;
  /** Effective passing threshold (e.g. 80) */
  thresholdPct: number;
  /** Salient keywords the user successfully included */
  matchedKeywords: string[];
  /** Salient keywords from the target definition that were missed */
  missingKeywords: string[];
  /** Full token-by-token alignment against the target definition */
  diff: VerbatimDiffAnalysis;
}

function computeBigramDiceSimilarity(a: string, b: string): number {
  const s1 = a.replace(/\s+/g, " ").trim();
  const s2 = b.replace(/\s+/g, " ").trim();
  if (!s1 && !s2) return 100;
  if (!s1 || !s2) return 0;
  if (s1 === s2) return 100;
  if (s1.length < 2 || s2.length < 2) {
    return s1 === s2 ? 100 : 0;
  }

  const bigrams1 = new Map<string, number>();
  for (let i = 0; i < s1.length - 1; i++) {
    const bg = s1.slice(i, i + 2);
    bigrams1.set(bg, (bigrams1.get(bg) || 0) + 1);
  }

  let intersection = 0;
  for (let i = 0; i < s2.length - 1; i++) {
    const bg = s2.slice(i, i + 2);
    const count = bigrams1.get(bg) || 0;
    if (count > 0) {
      intersection++;
      bigrams1.set(bg, count - 1);
    }
  }

  const totalBigrams = s1.length - 1 + (s2.length - 1);
  return Math.round(Math.min(100, Math.max(0, ((2 * intersection) / totalBigrams) * 100)));
}

function areWordsFuzzyEqual(expectedNorm: string, candidateNorm: string): boolean {
  if (!expectedNorm || !candidateNorm) return false;
  if (expectedNorm === candidateNorm) return true;
  // Stem / morphological prefix tolerance for longer terms (e.g. "oxidize" vs "oxidized", "diffusion" vs "diffuses")
  if (expectedNorm.length >= 6 && candidateNorm.length >= 6) {
    const minLen = Math.min(expectedNorm.length, candidateNorm.length);
    const maxLen = Math.max(expectedNorm.length, candidateNorm.length);
    if (maxLen - minLen <= 3 && expectedNorm.slice(0, minLen - 1) === candidateNorm.slice(0, minLen - 1)) {
      return true;
    }
  }
  const dist = levenshteinDistance(expectedNorm, candidateNorm, true);
  if (expectedNorm.length >= 6 && dist <= 2) return true;
  if (expectedNorm.length >= 3 && dist <= 1) return true;
  return false;
}

/**
 * Evaluates freehand no-help definition recall ("Extreme Mode").
 * Combines ordered sequence diff, unordered salient-keyword coverage, bag-of-words F1 overlap,
 * and character bigram Dice similarity so both verbatim definitions and close re-orderings/typos
 * receive an accurate, transparent 0..100% similarity score.
 */
export function evaluateExtremeRecallSimilarity(
  targetText: string,
  userText: string,
  options: WordMatchOptions = { forgivingAccents: true, ignorePunctuation: true, caseSensitive: false },
  thresholdPct: number = 80
): ExtremeSimilarityAnalysis {
  const opts: WordMatchOptions = {
    forgivingAccents: options.forgivingAccents ?? true,
    ignorePunctuation: options.ignorePunctuation ?? true,
    caseSensitive: options.caseSensitive ?? false,
  };

  const diff = analyzeVerbatimDiff(targetText, userText, opts);
  const targetWordTokens = tokenizeText(targetText).filter((t) => t.isWord);
  const userWordTokens = tokenizeText(userText).filter((t) => t.isWord);

  if (userWordTokens.length === 0 || targetWordTokens.length === 0) {
    const missingKw = Array.from(
      new Set(targetWordTokens.filter((t) => t.isKeyword).map((t) => t.cleanWord))
    );
    return {
      similarityPct: 0,
      verbatimPct: 0,
      keywordRecallPct: 0,
      conceptOverlapPct: 0,
      charSimilarityPct: 0,
      passed: false,
      thresholdPct,
      matchedKeywords: [],
      missingKeywords: missingKw,
      diff,
    };
  }

  const normToken = (t: TextToken) =>
    normalizeTextForMatch(opts.ignorePunctuation === false ? t.original : t.cleanWord, opts);

  const targetNorms = targetWordTokens.map(normToken);
  const userNorms = userWordTokens.map(normToken);

  // 1. Unordered bag-of-words fuzzy recall & precision (F1)
  const usedUserIndices = new Set<number>();
  let unorderedMatched = 0;

  for (let i = 0; i < targetNorms.length; i++) {
    const tn = targetNorms[i];
    // Prefer exact match first
    let matchIdx = userNorms.findIndex((un, idx) => !usedUserIndices.has(idx) && un === tn);
    if (matchIdx === -1) {
      matchIdx = userNorms.findIndex(
        (un, idx) => !usedUserIndices.has(idx) && areWordsFuzzyEqual(tn, un)
      );
    }
    if (matchIdx !== -1) {
      usedUserIndices.add(matchIdx);
      unorderedMatched += userNorms[matchIdx] === tn ? 1 : 0.85;
    }
  }

  const unorderedRecall = unorderedMatched / Math.max(1, targetNorms.length);
  const unorderedPrecision = unorderedMatched / Math.max(1, userNorms.length);
  const unorderedF1 =
    unorderedRecall + unorderedPrecision > 0
      ? (2 * unorderedRecall * unorderedPrecision) / (unorderedRecall + unorderedPrecision)
      : 0;
  const conceptOverlapPct = Math.round(Math.min(100, Math.max(0, unorderedF1 * 100)));

  // 2. Unordered Salient Keyword Recall (key concepts present even if sentence structure shifted)
  const targetKeywords = targetWordTokens.filter((t) => t.isKeyword);
  const matchedKeywordsSet = new Set<string>();
  const missingKeywordsSet = new Set<string>();
  let matchedKwScore = 0;

  if (targetKeywords.length > 0) {
    const usedKwUserIdx = new Set<number>();
    for (const kw of targetKeywords) {
      const kwNorm = normToken(kw);
      let idx = userNorms.findIndex((un, uIdx) => !usedKwUserIdx.has(uIdx) && un === kwNorm);
      let weight = 1;
      if (idx === -1) {
        idx = userNorms.findIndex(
          (un, uIdx) => !usedKwUserIdx.has(uIdx) && areWordsFuzzyEqual(kwNorm, un)
        );
        weight = 0.85;
      }
      if (idx !== -1) {
        usedKwUserIdx.add(idx);
        matchedKwScore += weight;
        matchedKeywordsSet.add(kw.cleanWord);
      } else if (!matchedKeywordsSet.has(kw.cleanWord)) {
        missingKeywordsSet.add(kw.cleanWord);
      }
    }
  }

  const keywordRecallPct =
    targetKeywords.length > 0
      ? Math.round(Math.min(100, Math.max(0, (matchedKwScore / targetKeywords.length) * 100)))
      : conceptOverlapPct;

  // 3. Normalized character bigram Sørensen–Dice similarity
  const charSimilarityPct = computeBigramDiceSimilarity(
    targetNorms.join(" "),
    userNorms.join(" ")
  );

  // 4. Composite Extreme Recall Similarity Score:
  // Rewards exact verbatim alignment highest, while giving fair credit when all key concepts are
  // recalled accurately in slightly transposed order or with minor morphological variation.
  const compositeRaw =
    diff.accuracyPct * 0.35 +
    keywordRecallPct * 0.30 +
    conceptOverlapPct * 0.20 +
    charSimilarityPct * 0.15;

  const similarityPct = diff.isPerfect
    ? 100
    : Math.round(Math.min(100, Math.max(diff.accuracyPct, compositeRaw)));

  return {
    similarityPct,
    verbatimPct: diff.accuracyPct,
    keywordRecallPct,
    conceptOverlapPct,
    charSimilarityPct,
    passed: similarityPct >= thresholdPct,
    thresholdPct,
    matchedKeywords: Array.from(matchedKeywordsSet),
    missingKeywords: Array.from(missingKeywordsSet),
    diff,
  };
}

