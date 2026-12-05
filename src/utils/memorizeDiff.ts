/**
 * Text algorithms for Oxide Deck Memorize Game Mode:
 * - Tokenization (words, punctuation, whitespace)
 * - Vanishing cloze mask generation (Level 1..5)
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

export type VanishingLevel = 1 | 2 | 3 | 4 | 5;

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
 * Level 1: 100% visible
 * Level 2: 25% hidden (high salience words)
 * Level 3: 50% hidden (alternating words)
 * Level 4: First-letter mnemonic mode (all words show first letter only)
 * Level 5: 100% hidden (ghost mode)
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
      // 100% hidden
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
