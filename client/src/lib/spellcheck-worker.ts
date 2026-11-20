export type SpellcheckWorkerRequest =
  | { type: "init"; wordsUrl: string; bigramsUrl: string; customWords: string[] }
  | { type: "checkBatch"; id: number; words: string[] }
  | { type: "suggest"; id: number; word: string; limit?: number }
  | { type: "setCustomWords"; words: string[] }
  | { type: "addCustomWord"; word: string };

export type SpellcheckWorkerResponse =
  | { type: "dictReady" }
  | { type: "indexReady" }
  | { type: "initError"; message: string }
  | { type: "checkBatchResult"; id: number; results: Record<string, boolean> }
  | { type: "suggestResult"; id: number; word: string; isCorrect: boolean; suggestions: string[] };

const MAX_EDIT_DISTANCE = 2;
const PREFIX_LENGTH = 6;
const CONTRACTION_SPLIT_RIGHT_BAN = new Set(["re", "ve", "ll", "t", "s", "d", "m"]);

const QWERTY_NEIGHBORS: Record<string, string> = {
  q: "wa",
  w: "qase",
  e: "wsdr",
  r: "edft",
  t: "rfgy",
  y: "tghu",
  u: "yhji",
  i: "ujko",
  o: "iklp",
  p: "ol",
  a: "qwsz",
  s: "qwedxz",
  d: "ersfcx",
  f: "rtdgvc",
  g: "tyfhbv",
  h: "yugjnb",
  j: "uihkmn",
  k: "iojlm",
  l: "opk",
  z: "asx",
  x: "zsdc",
  c: "xdfv",
  v: "cfgb",
  b: "vghn",
  n: "bhjm",
  m: "njk",
};

const words: string[] = [];
const freqs: number[] = [];
const isProperOnly: boolean[] = [];
const dict = new Map<string, number>();
const bigrams = new Map<string, number>();
const deletes = new Map<string, number | number[]>();
const apostropheStripped = new Map<string, number[]>();
const customWordsSet = new Set<string>();
const customWordsDisplay = new Map<string, string>();

let isDictReady = false;
let isIndexReady = false;
let dictReadyPromise: Promise<void> | null = null;
let resolveDictReady: (() => void) | null = null;
let initPromise: Promise<void> | null = null;

function normalizeApostrophes(raw: string): string {
  return raw.replace(/’/g, "'").trim();
}

function setCustomWords(list: string[]): void {
  customWordsSet.clear();
  customWordsDisplay.clear();
  for (const raw of list) {
    const clean = normalizeApostrophes(raw);
    if (!clean) continue;
    const lower = clean.toLowerCase();
    customWordsSet.add(lower);
    if (!customWordsDisplay.has(lower)) {
      customWordsDisplay.set(lower, clean);
    }
  }
}

function addCustomWord(raw: string): void {
  const clean = normalizeApostrophes(raw);
  if (!clean) return;
  const lower = clean.toLowerCase();
  customWordsSet.add(lower);
  if (!customWordsDisplay.has(lower)) {
    customWordsDisplay.set(lower, clean);
  }
}

function addDeleteKey(delKey: string, id: number): void {
  const existing = deletes.get(delKey);
  if (existing === undefined) {
    deletes.set(delKey, id);
  } else if (typeof existing === "number") {
    if (existing !== id) {
      deletes.set(delKey, [existing, id]);
    }
  } else if (existing[existing.length - 1] !== id) {
    existing.push(id);
  }
}

function phoneticKey(word: string): string {
  let s = word.toLowerCase().replace(/[^a-z]/g, "");
  if (!s) return "";
  s = s
    .replace(/^kn/, "n")
    .replace(/^gn/, "n")
    .replace(/^pn/, "n")
    .replace(/^wr/, "r")
    .replace(/^wh/, "w");
  s = s.replace(/tion/g, "xn").replace(/sion/g, "xn").replace(/ph/g, "f").replace(/gh/g, "");
  s = s
    .replace(/ck/g, "k")
    .replace(/qu/g, "kw")
    .replace(/q/g, "k")
    .replace(/x/g, "ks")
    .replace(/z/g, "s");
  s = s.replace(/c(?=[eiy])/g, "s").replace(/c/g, "k");
  s = s.replace(/(.)\1+/g, "$1");
  return s[0]! + s.slice(1).replace(/[aeiouy]/g, "");
}

function osaDistance(a: string, b: string, maxDist: number): number {
  const m = a.length;
  const n = b.length;
  if (Math.abs(m - n) > maxDist) return maxDist + 1;
  if (a === b) return 0;

  const stride = n + 1;
  const dp = new Int32Array((m + 1) * stride);
  for (let i = 0; i <= m; i += 1) dp[i * stride] = i;
  for (let j = 0; j <= n; j += 1) dp[j] = j;

  for (let i = 1; i <= m; i += 1) {
    let rowMin = maxDist + 1;
    const rowOff = i * stride;
    const prevOff = (i - 1) * stride;
    const prev2Off = (i - 2) * stride;
    const aPrev = a.charCodeAt(i - 1);

    for (let j = 1; j <= n; j += 1) {
      const bPrev = b.charCodeAt(j - 1);
      const cost = aPrev === bPrev ? 0 : 1;
      let val = Math.min(
        dp[prevOff + j]! + 1,
        dp[rowOff + j - 1]! + 1,
        dp[prevOff + j - 1]! + cost,
      );
      if (i > 1 && j > 1 && aPrev === b.charCodeAt(j - 2) && a.charCodeAt(i - 2) === bPrev) {
        const trans = dp[prev2Off + j - 2]! + 1;
        if (trans < val) val = trans;
      }
      dp[rowOff + j] = val;
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > maxDist) return maxDist + 1;
  }
  return dp[m * stride + n]!;
}

function isAdjacentTransposition(a: string, b: string): boolean {
  if (a.length !== b.length || a.length < 2) return false;
  let firstDiff = -1;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) {
      firstDiff = i;
      break;
    }
  }
  if (firstDiff < 0 || firstDiff + 1 >= a.length) return false;
  if (a[firstDiff] !== b[firstDiff + 1] || a[firstDiff + 1] !== b[firstDiff]) return false;
  for (let i = firstDiff + 2; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function isKeyboardSub(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diffs = 0;
  let neighborHits = 0;
  for (let i = 0; i < a.length; i += 1) {
    const chA = a[i]!;
    const chB = b[i]!;
    if (chA !== chB) {
      diffs += 1;
      if (diffs > 1) return false;
      if ((QWERTY_NEIGHBORS[chA] ?? "").includes(chB)) {
        neighborHits += 1;
      }
    }
  }
  return diffs === 1 && neighborHits === 1;
}

function isSingleWordCorrect(word: string): boolean {
  if (!word) return true;
  const lower = word.toLowerCase();
  if (customWordsSet.has(lower)) return true;

  const id = dict.get(lower);
  if (id !== undefined) {
    if (isProperOnly[id]) {
      const first = word[0] ?? "";
      return first >= "A" && first <= "Z";
    }
    return true;
  }

  // Handle possessives like "TutIn's" or "users'" cleanly against base words
  if (lower.endsWith("'s") && word.length > 3) {
    if (isSingleWordCorrect(word.slice(0, -2))) return true;
  }
  if (lower.endsWith("s'") && word.length > 3) {
    if (isSingleWordCorrect(word.slice(0, -1))) return true;
  }

  return false;
}

function isWordCorrect(rawWord: string): boolean {
  const word = normalizeApostrophes(rawWord);
  if (word.length <= 1) return true;
  if (customWordsSet.has(word.toLowerCase())) return true;
  if (word.includes("-")) {
    const parts = word.split("-").filter(Boolean);
    return parts.length > 0 && parts.every((part) => isSingleWordCorrect(part));
  }
  return isSingleWordCorrect(word);
}

function matchReplacementCase(original: string, suggestion: string): string {
  if (!original || !suggestion) return suggestion;
  const firstSug = suggestion[0] ?? "";
  // Preserve fixed proper capitalization such as "Monday" or "I'm"
  if (firstSug >= "A" && firstSug <= "Z") {
    const isAllUpper = original.length > 1 && original === original.toUpperCase();
    return isAllUpper ? suggestion.toUpperCase() : suggestion;
  }
  const firstOrig = original[0] ?? "";
  const isAllUpper = original.length > 1 && original === original.toUpperCase();
  if (isAllUpper && suggestion === suggestion.toLowerCase()) {
    return suggestion.toUpperCase();
  }
  if (firstOrig >= "A" && firstOrig <= "Z" && firstSug >= "a" && firstSug <= "z") {
    return firstSug.toUpperCase() + suggestion.slice(1);
  }
  return suggestion;
}

function suggestWord(rawWord: string, limit: number): string[] {
  const word = normalizeApostrophes(rawWord);
  const lower = word.toLowerCase();

  // Case-only proper noun correction (e.g. "monday" -> "Monday", "im" -> handled below)
  const exactId = dict.get(lower);
  if (exactId !== undefined && isProperOnly[exactId] && !isSingleWordCorrect(word)) {
    return [words[exactId]!];
  }

  const candidates = new Map<string, { candStr: string; score: number }>();
  const inputPhon = phoneticKey(lower);

  const consider = (candStr: string, dist: number, freq: number, bonus = 0) => {
    const candLow = candStr.toLowerCase();
    const effDist = dist === 1 && isAdjacentTransposition(lower, candLow) ? 0.85 : dist;
    const kb = dist === 1 && isKeyboardSub(lower, candLow) ? 1.0 : 0;
    const ph = inputPhon && inputPhon === phoneticKey(candLow) ? 0.8 : 0;
    const score = -effDist * 10 + Math.log10(Math.max(10, freq)) + kb + ph + bonus;
    const prev = candidates.get(candStr);
    if (!prev || score > prev.score) {
      candidates.set(candStr, { candStr, score });
    }
  };

  // 1. Contraction apostrophe restoration ("dont" -> "don't", "thats" -> "that's", "im" -> "I'm")
  const contrIds = apostropheStripped.get(lower);
  if (contrIds) {
    for (const id of contrIds) {
      consider(words[id]!, 0.55, freqs[id]!, 1.5);
    }
  }

  // 2. SymSpell delete-key candidate lookup (edit distance <= 2)
  const key = lower.length > PREFIX_LENGTH ? lower.slice(0, PREFIX_LENGTH) : lower;
  const inputEdits: string[] = [key];
  const seenKeys = new Set<string>([key]);
  for (let i = 0; i < key.length; i += 1) {
    const d1 = key.slice(0, i) + key.slice(i + 1);
    if (!seenKeys.has(d1)) {
      seenKeys.add(d1);
      inputEdits.push(d1);
    }
    if (d1.length > 0) {
      for (let j = i; j < d1.length; j += 1) {
        const d2 = d1.slice(0, j) + d1.slice(j + 1);
        if (!seenKeys.has(d2)) {
          seenKeys.add(d2);
          inputEdits.push(d2);
        }
      }
    }
  }

  const checkedIds = new Set<number>();
  const checkWordId = (id: number) => {
    if (checkedIds.has(id)) return;
    checkedIds.add(id);
    const cand = words[id]!;
    const candLow = cand.toLowerCase();
    if (Math.abs(candLow.length - lower.length) > MAX_EDIT_DISTANCE) return;
    const dist = osaDistance(lower, candLow, MAX_EDIT_DISTANCE);
    if (dist > 0 && dist <= MAX_EDIT_DISTANCE) {
      consider(cand, dist, freqs[id]!);
    }
  };

  for (const ek of inputEdits) {
    const directId = dict.get(ek);
    if (directId !== undefined) checkWordId(directId);

    const bucket = deletes.get(ek);
    if (bucket === undefined) continue;
    if (typeof bucket === "number") {
      checkWordId(bucket);
    } else {
      for (let k = 0; k < bucket.length; k += 1) {
        checkWordId(bucket[k]!);
      }
    }
  }

  // 3. Check custom dictionary entries (small set, fast linear OSA scan)
  for (const [customLow, customDisplay] of customWordsDisplay) {
    if (Math.abs(customLow.length - lower.length) > MAX_EDIT_DISTANCE) continue;
    const dist = osaDistance(lower, customLow, MAX_EDIT_DISTANCE);
    if (dist > 0 && dist <= MAX_EDIT_DISTANCE) {
      consider(customDisplay, dist, 50_000_000, 0.5);
    }
  }

  // 4. Compound word split ("hellothere" -> "hello there", "infront" -> "in front", "alot" -> "a lot")
  if (lower.length >= 4 && !lower.includes("'")) {
    for (let k = 1; k < lower.length; k += 1) {
      const left = lower.slice(0, k);
      const right = lower.slice(k);
      if (left.length === 1 && left !== "a" && left !== "i") continue;
      if (right.length === 1 || CONTRACTION_SPLIT_RIGHT_BAN.has(right)) continue;
      const lId = dict.get(left);
      const rId = dict.get(right);
      if (lId === undefined || rId === undefined) continue;
      if (isProperOnly[lId] || isProperOnly[rId]) continue;
      const biKey = `${left} ${right}`;
      const biFreq = bigrams.get(biKey);
      if (biFreq) {
        consider(biKey, 1.0, biFreq, 1.0);
      } else {
        const fallbackFreq = Math.min(freqs[lId]!, freqs[rId]!) * 0.05;
        if (fallbackFreq >= 100_000) {
          consider(biKey, 1.5, fallbackFreq, 0);
        }
      }
    }
  }

  const ranked = Array.from(candidates.values()).sort((a, b) => b.score - a.score);
  const out: string[] = [];
  const seenOut = new Set<string>();
  for (const item of ranked) {
    const cased = matchReplacementCase(rawWord, item.candStr);
    if (cased === word) continue;
    const dedupKey = cased.toLowerCase();
    if (seenOut.has(dedupKey)) continue;
    seenOut.add(dedupKey);
    out.push(cased);
    if (out.length >= limit) break;
  }
  return out;
}

function parseWordsTable(text: string): void {
  words.length = 0;
  freqs.length = 0;
  isProperOnly.length = 0;
  dict.clear();
  apostropheStripped.clear();
  deletes.clear();

  const lines = text.split(/\r?\n/);
  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx]!;
    if (!line) continue;
    const tab = line.indexOf("\t");
    if (tab <= 0) continue;
    const word = line.slice(0, tab);
    const freqScaled = Number.parseInt(line.slice(tab + 1), 36);
    const freq = Number.isFinite(freqScaled) && freqScaled > 0 ? freqScaled * 1000 : 300_000;
    const first = word[0] ?? "";
    const properOnly = first >= "A" && first <= "Z";
    const id = words.length;
    words.push(word);
    freqs.push(freq);
    isProperOnly.push(properOnly);
    dict.set(word.toLowerCase(), id);
  }
}

function parseBigramsTable(text: string): void {
  bigrams.clear();
  const lines = text.split(/\r?\n/);
  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx]!;
    if (!line) continue;
    const tab = line.indexOf("\t");
    if (tab <= 0) continue;
    const pair = line.slice(0, tab);
    const freqScaled = Number.parseInt(line.slice(tab + 1), 36);
    const freq = Number.isFinite(freqScaled) && freqScaled > 0 ? freqScaled * 1000 : 1_000_000;
    bigrams.set(pair, freq);
  }
}

function buildDeleteIndex(): void {
  for (let id = 0; id < words.length; id += 1) {
    const w = words[id]!.toLowerCase();
    if (w.includes("'")) {
      const stripped = w.replace(/'/g, "");
      let arr = apostropheStripped.get(stripped);
      if (!arr) {
        arr = [];
        apostropheStripped.set(stripped, arr);
      }
      arr.push(id);
    }
    const key = w.length > PREFIX_LENGTH ? w.slice(0, PREFIX_LENGTH) : w;
    if (w.length <= MAX_EDIT_DISTANCE) addDeleteKey("", id);
    for (let i = 0; i < key.length; i += 1) {
      const d1 = key.slice(0, i) + key.slice(i + 1);
      addDeleteKey(d1, id);
      if (d1.length > 1) {
        for (let j = i; j < d1.length; j += 1) {
          addDeleteKey(d1.slice(0, j) + d1.slice(j + 1), id);
        }
      }
    }
  }
}

function post(msg: SpellcheckWorkerResponse): void {
  self.postMessage(msg);
}

async function runInit(wordsUrl: string, bigramsUrl: string, customWords: string[]): Promise<void> {
  setCustomWords(customWords);
  try {
    const bigramsFetch = fetch(bigramsUrl);
    const wordsRes = await fetch(wordsUrl);
    if (!wordsRes.ok) {
      throw new Error(`Failed to fetch dictionary (${wordsRes.status})`);
    }
    const wordsText = await wordsRes.text();
    parseWordsTable(wordsText);
    isDictReady = true;
    resolveDictReady?.();
    resolveDictReady = null;
    post({ type: "dictReady" });

    const bigramsRes = await bigramsFetch;
    if (bigramsRes.ok) {
      const bigramsText = await bigramsRes.text();
      parseBigramsTable(bigramsText);
    }
    buildDeleteIndex();
    isIndexReady = true;
    post({ type: "indexReady" });
  } catch (err) {
    initPromise = null;
    dictReadyPromise = null;
    resolveDictReady?.();
    resolveDictReady = null;
    post({
      type: "initError",
      message: err instanceof Error ? err.message : "Failed to initialize spellcheck dictionary",
    });
  }
}

self.addEventListener("message", (event: MessageEvent<SpellcheckWorkerRequest>) => {
  const msg = event.data;
  if (msg.type === "init") {
    if (isIndexReady) {
      setCustomWords(msg.customWords);
      post({ type: "dictReady" });
      post({ type: "indexReady" });
      return;
    }
    if (!initPromise) {
      dictReadyPromise = new Promise<void>((resolve) => {
        resolveDictReady = resolve;
      });
      initPromise = runInit(msg.wordsUrl, msg.bigramsUrl, msg.customWords);
    }
    return;
  }

  if (msg.type === "setCustomWords") {
    setCustomWords(msg.words);
    return;
  }

  if (msg.type === "addCustomWord") {
    addCustomWord(msg.word);
    return;
  }

  if (msg.type === "checkBatch") {
    const start = async () => {
      if (!isDictReady && dictReadyPromise) await dictReadyPromise;
      const results: Record<string, boolean> = {};
      for (const w of msg.words) {
        results[w] = isDictReady ? isWordCorrect(w) : true;
      }
      post({ type: "checkBatchResult", id: msg.id, results });
    };
    void start();
    return;
  }

  if (msg.type === "suggest") {
    const start = async () => {
      if (!isIndexReady && initPromise) await initPromise;
      if (!isDictReady) {
        post({
          type: "suggestResult",
          id: msg.id,
          word: msg.word,
          isCorrect: true,
          suggestions: [],
        });
        return;
      }
      const correct = isWordCorrect(msg.word);
      const suggestions = correct ? [] : suggestWord(msg.word, msg.limit ?? 5);
      post({
        type: "suggestResult",
        id: msg.id,
        word: msg.word,
        isCorrect: correct,
        suggestions,
      });
    };
    void start();
  }
});
