import {
  extractRangeClipboardPayload,
  sanitizeClipboardHtml,
} from "@/components/notes/markdown/note-dom";
import {
  CUSTOM_DICTIONARY_CHANGED_EVENT,
  addCustomDictionaryWord,
  readCustomDictionary,
} from "@/lib/app-settings";
import {
  copyImageToClipboard,
  copyRichContentToClipboard,
  copyTextToClipboard,
} from "@/lib/clipboard";
import type { SpellcheckWorkerRequest, SpellcheckWorkerResponse } from "@/lib/spellcheck-worker";

const WORDS_URL = `${import.meta.env.BASE_URL}dictionaries/en/words.tsv`;
const BIGRAMS_URL = `${import.meta.env.BASE_URL}dictionaries/en/bigrams.tsv`;
const MAX_SUGGESTIONS = 5;
const MAX_CORRECT_CACHE_SIZE = 5000;
const MAX_SUGGEST_CACHE_SIZE = 500;

export const EXCLUDED_SPELLCHECK_SELECTOR =
  'code, pre, kbd, samp, var, [data-md-syntax], [data-md-url="true"], [data-note-image-block="true"], [data-md-hr-active="true"]';

const URL_OR_EMAIL_RE = /\b(?:https?:\/\/|www\.)\S+|\b[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}\b/gi;
const WORD_TOKEN_RE = /[\p{Script=Latin}\p{M}0-9'’]+/gu;
const LATIN_CHAR_RE = /\p{Script=Latin}/u;
const CAMEL_CASE_RE = /[\p{Ll}][\p{Lu}]/u;
const IDENTIFIER_CHAR_RE = /[\p{L}0-9_@/#]/u;

export interface SpellToken {
  start: number;
  end: number;
  word: string;
}

export interface SpellingCheckResult {
  isCorrect: boolean;
  suggestions: string[];
}

export interface SpellcheckTargetMatch {
  word: string;
  replaceWith: (replacement: string) => void;
  addToDictionary: () => void;
  ignoreWord: () => void;
}

export interface ContextMenuTargetAnalysis {
  imageSrc: string | null;
  isEditable: boolean;
  selectedText: string;
  hasSelection: boolean;
  wordMatch: SpellcheckTargetMatch | null;
  cut: () => Promise<void>;
  copy: () => Promise<void>;
  paste: () => Promise<boolean>;
  pastePlainText: () => Promise<boolean>;
  copyImage: () => Promise<void>;
}

export interface EditorContextHooks {
  onBeforeMutate?: () => void;
  onInsertHtml?: (html: string) => void;
  onInsertText?: (text: string) => void;
  onAfterPaste?: () => void;
  onPasteImage?: (file: File) => Promise<void>;
  onTryPasteVaultHtml?: (rawHtml: string) => Promise<boolean>;
  onCutRange?: (range: Range) => void;
}

const editorHooksMap = new WeakMap<HTMLElement, EditorContextHooks>();

export function registerEditorContextHooks(editorEl: HTMLElement, hooks: EditorContextHooks): void {
  editorHooksMap.set(editorEl, hooks);
}

let workerInstance: Worker | null = null;
let dictReady = false;
let indexReady = false;
let initPromise: Promise<boolean> | null = null;
let initResolve: ((ok: boolean) => void) | null = null;
let nextRequestId = 1;
let customListenerRegistered = false;

const pendingBatch = new Map<number, (results: Record<string, boolean>) => void>();
const pendingSuggest = new Map<number, (res: SpellingCheckResult) => void>();
const inFlightSuggest = new Map<string, Promise<SpellingCheckResult>>();

const wordCorrectCache = new Map<string, boolean>();
const suggestionsCache = new Map<string, string[]>();
const sessionIgnoredWords = new Set<string>();
let customWordSetCache: Set<string> | null = null;

const readyListeners = new Set<() => void>();
const changedListeners = new Set<() => void>();

export function supportsCssHighlights(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof CSS !== "undefined" &&
    "highlights" in CSS &&
    typeof Highlight !== "undefined"
  );
}

function getCustomWordSet(): Set<string> {
  if (!customWordSetCache) {
    customWordSetCache = new Set(readCustomDictionary().map((w) => w.toLowerCase()));
  }
  return customWordSetCache;
}

function setBoundedMapValue<K, V>(map: Map<K, V>, key: K, value: V, limit: number): void {
  if (map.has(key)) {
    map.delete(key);
  } else if (map.size >= limit) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, value);
}

function notifyReadyListeners(): void {
  for (const listener of Array.from(readyListeners)) {
    listener();
  }
}

function notifyChangedListeners(): void {
  for (const listener of Array.from(changedListeners)) {
    listener();
  }
}

function syncCustomWordsFromStorage(): void {
  const words = readCustomDictionary();
  customWordSetCache = new Set(words.map((w) => w.toLowerCase()));
  wordCorrectCache.clear();
  suggestionsCache.clear();
  if (workerInstance) {
    postToWorker({ type: "setCustomWords", words });
  }
  notifyChangedListeners();
}

function ensureCustomDictionaryListener(): void {
  if (customListenerRegistered || typeof window === "undefined") return;
  customListenerRegistered = true;
  window.addEventListener(CUSTOM_DICTIONARY_CHANGED_EVENT, syncCustomWordsFromStorage);
}

function postToWorker(msg: SpellcheckWorkerRequest): void {
  workerInstance?.postMessage(msg);
}

function handleWorkerMessage(event: MessageEvent<SpellcheckWorkerResponse>): void {
  const msg = event.data;
  if (msg.type === "dictReady") {
    dictReady = true;
    initResolve?.(true);
    initResolve = null;
    notifyReadyListeners();
    notifyChangedListeners();
    return;
  }

  if (msg.type === "indexReady") {
    indexReady = true;
    notifyReadyListeners();
    return;
  }

  if (msg.type === "initError") {
    initPromise = null;
    initResolve?.(false);
    initResolve = null;
    for (const resolve of pendingBatch.values()) resolve({});
    pendingBatch.clear();
    for (const resolve of pendingSuggest.values()) {
      resolve({ isCorrect: true, suggestions: [] });
    }
    pendingSuggest.clear();
    return;
  }

  if (msg.type === "checkBatchResult") {
    const resolve = pendingBatch.get(msg.id);
    if (resolve) {
      pendingBatch.delete(msg.id);
      for (const [w, ok] of Object.entries(msg.results)) {
        setBoundedMapValue(wordCorrectCache, w, ok, MAX_CORRECT_CACHE_SIZE);
      }
      resolve(msg.results);
    }
    return;
  }

  if (msg.type === "suggestResult") {
    const resolve = pendingSuggest.get(msg.id);
    if (resolve) {
      pendingSuggest.delete(msg.id);
      const norm = normalizeWord(msg.word);
      setBoundedMapValue(wordCorrectCache, norm, msg.isCorrect, MAX_CORRECT_CACHE_SIZE);
      setBoundedMapValue(suggestionsCache, norm, msg.suggestions, MAX_SUGGEST_CACHE_SIZE);
      resolve({ isCorrect: msg.isCorrect, suggestions: msg.suggestions });
    }
  }
}

export function subscribeSpellCheckerReady(listener: () => void): () => void {
  if (dictReady && indexReady) {
    listener();
    return () => {};
  }
  readyListeners.add(listener);
  if (dictReady) {
    listener();
  }
  return () => {
    readyListeners.delete(listener);
  };
}

export function subscribeSpellCheckerChanged(listener: () => void): () => void {
  ensureCustomDictionaryListener();
  changedListeners.add(listener);
  return () => {
    changedListeners.delete(listener);
  };
}

export function preloadSpellChecker(): Promise<boolean> {
  if (typeof window === "undefined" || typeof Worker === "undefined") {
    return Promise.resolve(false);
  }
  ensureCustomDictionaryListener();
  if (dictReady) return Promise.resolve(true);
  if (initPromise) return initPromise;

  initPromise = new Promise<boolean>((resolve) => {
    initResolve = resolve;
    if (!workerInstance) {
      workerInstance = new Worker(new URL("./spellcheck-worker.ts", import.meta.url), {
        type: "module",
      });
      workerInstance.addEventListener("message", handleWorkerMessage);
      workerInstance.addEventListener("error", () => {
        initPromise = null;
        initResolve?.(false);
        initResolve = null;
      });
    }
    const baseHref = window.location.href;
    const wordsUrl = new URL(WORDS_URL, baseHref).href;
    const bigramsUrl = new URL(BIGRAMS_URL, baseHref).href;
    postToWorker({
      type: "init",
      wordsUrl,
      bigramsUrl,
      customWords: readCustomDictionary(),
    });
  });

  return initPromise;
}

export function normalizeWord(raw: string): string {
  return raw.replace(/’/g, "'").trim();
}

export function isSkippableToken(rawWord: string): boolean {
  const word = normalizeWord(rawWord);
  if (word.length <= 1) return true;
  if (!LATIN_CHAR_RE.test(word)) return true;
  if (/\d/.test(word)) return true;
  if (CAMEL_CASE_RE.test(word)) return true;
  if (/^(?:https?:\/\/|www\.|[\w.-]+@[\w.-]+\.\w+$|0x[0-9a-f]+$)/i.test(word)) return true;
  return false;
}

/**
 * Extracts checkable Latin word tokens from a plain-text segment while skipping
 * URLs, emails, `snake_case` / path / dot identifiers, camelCase, and digits.
 */
export function extractSpellTokens(text: string): SpellToken[] {
  if (!text) return [];

  const urlSpans: Array<[number, number]> = [];
  URL_OR_EMAIL_RE.lastIndex = 0;
  let uMatch: RegExpExecArray | null;
  while ((uMatch = URL_OR_EMAIL_RE.exec(text)) !== null) {
    urlSpans.push([uMatch.index, uMatch.index + uMatch[0].length]);
  }

  const tokens: SpellToken[] = [];
  WORD_TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = WORD_TOKEN_RE.exec(text)) !== null) {
    let start = match.index;
    let end = start + match[0].length;

    while (start < end && (text[start] === "'" || text[start] === "’")) {
      start += 1;
    }
    while (end > start && (text[end - 1] === "'" || text[end - 1] === "’")) {
      end -= 1;
    }
    if (end - start <= 1) continue;

    if (urlSpans.some(([us, ue]) => start >= us && end <= ue)) continue;

    const prevCh = start > 0 ? text[start - 1]! : "";
    const nextCh = end < text.length ? text[end]! : "";
    if (
      prevCh === "_" ||
      nextCh === "_" ||
      prevCh === "/" ||
      nextCh === "/" ||
      prevCh === "@" ||
      nextCh === "@"
    ) {
      continue;
    }
    // Skip dot-joined identifiers like `foo.bar` or `index.ts`, while keeping sentence-end `teh.`
    if (prevCh === "." && start >= 2 && IDENTIFIER_CHAR_RE.test(text[start - 2]!)) {
      continue;
    }
    if (nextCh === "." && end + 1 < text.length && IDENTIFIER_CHAR_RE.test(text[end + 1]!)) {
      continue;
    }

    const word = text.slice(start, end);
    if (isSkippableToken(word)) continue;

    tokens.push({ start, end, word });
  }

  return tokens;
}

function isLocallyWhitelisted(word: string): boolean {
  const lower = word.toLowerCase();
  if (sessionIgnoredWords.has(lower) || getCustomWordSet().has(lower)) {
    return true;
  }
  if (lower.endsWith("'s") && word.length > 3) {
    const base = lower.slice(0, -2);
    if (sessionIgnoredWords.has(base) || getCustomWordSet().has(base)) return true;
  }
  if (lower.endsWith("s'") && word.length > 3) {
    const base = lower.slice(0, -1);
    if (sessionIgnoredWords.has(base) || getCustomWordSet().has(base)) return true;
  }
  return false;
}

export function checkWordSpelling(rawWord: string): SpellingCheckResult | null {
  const word = normalizeWord(rawWord);
  if (isSkippableToken(word) || isLocallyWhitelisted(word)) {
    return { isCorrect: true, suggestions: [] };
  }

  const cachedCorrect = wordCorrectCache.get(word);
  if (cachedCorrect === undefined) return null;
  if (cachedCorrect) return { isCorrect: true, suggestions: [] };

  const cachedSuggestions = suggestionsCache.get(word);
  if (cachedSuggestions !== undefined) {
    return { isCorrect: false, suggestions: cachedSuggestions };
  }
  return null;
}

export function isWordKnownCorrectSync(rawWord: string): boolean | null {
  const word = normalizeWord(rawWord);
  if (isSkippableToken(word) || isLocallyWhitelisted(word)) {
    return true;
  }
  return wordCorrectCache.get(word) ?? null;
}

export async function checkWordsBatch(rawWords: string[]): Promise<Record<string, boolean>> {
  const output: Record<string, boolean> = {};
  const toCheck: string[] = [];
  const seen = new Set<string>();

  for (const raw of rawWords) {
    const word = normalizeWord(raw);
    if (!word) continue;
    if (isSkippableToken(word) || isLocallyWhitelisted(word)) {
      output[word] = true;
      continue;
    }
    const cached = wordCorrectCache.get(word);
    if (cached !== undefined) {
      output[word] = cached;
      continue;
    }
    if (!seen.has(word)) {
      seen.add(word);
      toCheck.push(word);
    }
  }

  if (toCheck.length === 0) return output;

  const ready = await preloadSpellChecker();
  if (!ready || !workerInstance) {
    for (const w of toCheck) output[w] = true;
    return output;
  }

  const id = nextRequestId++;
  const batchRes = await new Promise<Record<string, boolean>>((resolve) => {
    pendingBatch.set(id, resolve);
    postToWorker({ type: "checkBatch", id, words: toCheck });
  });

  for (const w of toCheck) {
    output[w] = batchRes[w] ?? true;
  }
  return output;
}

export async function requestWordSpelling(rawWord: string): Promise<SpellingCheckResult> {
  const word = normalizeWord(rawWord);
  if (isSkippableToken(word) || isLocallyWhitelisted(word)) {
    return { isCorrect: true, suggestions: [] };
  }

  const cached = checkWordSpelling(word);
  if (cached) return cached;

  const existing = inFlightSuggest.get(word);
  if (existing) return existing;

  const promise = (async (): Promise<SpellingCheckResult> => {
    const ready = await preloadSpellChecker();
    if (!ready || !workerInstance) {
      return { isCorrect: true, suggestions: [] };
    }
    const id = nextRequestId++;
    return await new Promise<SpellingCheckResult>((resolve) => {
      pendingSuggest.set(id, resolve);
      postToWorker({ type: "suggest", id, word, limit: MAX_SUGGESTIONS });
    });
  })().finally(() => {
    inFlightSuggest.delete(word);
  });

  inFlightSuggest.set(word, promise);
  return promise;
}

export function addWordToDictionary(rawWord: string): void {
  const word = normalizeWord(rawWord);
  if (!word) return;
  const next = addCustomDictionaryWord(word);
  customWordSetCache = new Set(next.map((w) => w.toLowerCase()));
  wordCorrectCache.delete(word);
  suggestionsCache.delete(word);
  postToWorker({ type: "addCustomWord", word });
  notifyChangedListeners();
}

export function ignoreWordInSession(rawWord: string): void {
  const word = normalizeWord(rawWord);
  const lower = word.toLowerCase();
  if (!lower) return;
  sessionIgnoredWords.add(lower);
  wordCorrectCache.delete(word);
  suggestionsCache.delete(word);
  notifyChangedListeners();
}

function getCaretPoint(clientX: number, clientY: number): { node: Node; offset: number } | null {
  if (typeof document.caretRangeFromPoint === "function") {
    const range = document.caretRangeFromPoint(clientX, clientY);
    if (range) {
      return { node: range.startContainer, offset: range.startOffset };
    }
  }
  const docAny = document as unknown as {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
  };
  if (typeof docAny.caretPositionFromPoint === "function") {
    const pos = docAny.caretPositionFromPoint(clientX, clientY);
    if (pos) {
      return { node: pos.offsetNode, offset: pos.offset };
    }
  }
  return null;
}

function findTokenAtTextOffset(text: string, offset: number): SpellToken | null {
  if (!text) return null;
  const clamped = Math.max(0, Math.min(offset, text.length));
  const tokens = extractSpellTokens(text);
  for (const tok of tokens) {
    if (clamped >= tok.start && clamped <= tok.end) {
      return tok;
    }
  }
  return null;
}

function findTextNodeWordAtPoint(
  editableRoot: HTMLElement,
  clientX: number,
  clientY: number,
): { textNode: Text; start: number; end: number; word: string; range: Range } | null {
  const point = getCaretPoint(clientX, clientY);
  if (!point) return null;

  let textNode: Text | null = null;
  let offset = point.offset;

  if (point.node.nodeType === Node.TEXT_NODE) {
    textNode = point.node as Text;
  } else if (point.node.nodeType === Node.ELEMENT_NODE) {
    const el = point.node as Element;
    const after = el.childNodes[offset];
    const before = offset > 0 ? el.childNodes[offset - 1] : null;
    if (after?.nodeType === Node.TEXT_NODE) {
      textNode = after as Text;
      offset = 0;
    } else if (before?.nodeType === Node.TEXT_NODE) {
      textNode = before as Text;
      offset = (before.nodeValue ?? "").length;
    }
  }

  if (!textNode || !editableRoot.contains(textNode)) return null;
  const parentEl = textNode.parentElement;
  if (parentEl?.closest(EXCLUDED_SPELLCHECK_SELECTOR)) {
    return null;
  }

  const found = findTokenAtTextOffset(textNode.nodeValue ?? "", offset);
  if (!found) return null;

  const range = document.createRange();
  range.setStart(textNode, found.start);
  range.setEnd(textNode, found.end);
  const rect = range.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return null;

  // Guard against right-clicking empty margin beside a line hitting its trailing word
  if (
    clientX < rect.left - 12 ||
    clientX > rect.right + 12 ||
    clientY < rect.top - 8 ||
    clientY > rect.bottom + 8
  ) {
    return null;
  }

  return { textNode, start: found.start, end: found.end, word: found.word, range };
}

function findInputWordAtCaret(inputEl: HTMLInputElement | HTMLTextAreaElement): SpellToken | null {
  const value = inputEl.value;
  const selStart = inputEl.selectionStart ?? 0;
  const selEnd = inputEl.selectionEnd ?? selStart;
  if (!value) return null;

  if (selEnd > selStart) {
    const chunk = value.slice(selStart, selEnd).trim();
    if (chunk && !/\s/.test(chunk) && !isSkippableToken(chunk)) {
      return { start: selStart, end: selEnd, word: chunk };
    }
  }

  return findTokenAtTextOffset(value, selStart);
}

function applyContentEditableReplacement(
  editableRoot: HTMLElement,
  range: Range,
  text: string,
): void {
  editorHooksMap.get(editableRoot)?.onBeforeMutate?.();
  editableRoot.focus({ preventScroll: true });
  const sel = window.getSelection();
  if (sel) {
    sel.removeAllRanges();
    sel.addRange(range);
  }

  const applied =
    typeof document.execCommand === "function" && document.execCommand("insertText", false, text);
  if (applied) return;

  range.deleteContents();
  if (text) {
    const node = document.createTextNode(text);
    range.insertNode(node);
    if (sel) {
      const next = document.createRange();
      next.setStart(node, text.length);
      next.collapse(true);
      sel.removeAllRanges();
      sel.addRange(next);
    }
  }
  editableRoot.dispatchEvent(
    new InputEvent("input", {
      bubbles: true,
      inputType: text ? "insertReplacementText" : "deleteContentBackward",
      data: text,
    }),
  );
}

function applyContentEditableHtml(editableRoot: HTMLElement, range: Range, html: string): void {
  const hooks = editorHooksMap.get(editableRoot);
  editableRoot.focus({ preventScroll: true });
  const sel = window.getSelection();
  if (sel) {
    sel.removeAllRanges();
    sel.addRange(range);
  }
  if (hooks?.onInsertHtml) {
    hooks.onInsertHtml(html);
    return;
  }
  hooks?.onBeforeMutate?.();

  const applied =
    typeof document.execCommand === "function" && document.execCommand("insertHTML", false, html);
  if (applied) {
    hooks?.onAfterPaste?.();
    return;
  }

  range.deleteContents();
  const fragment = range.createContextualFragment(html);
  const lastInserted = fragment.lastChild;
  range.insertNode(fragment);
  if (sel && lastInserted) {
    const next = document.createRange();
    next.setStartAfter(lastInserted);
    next.collapse(true);
    sel.removeAllRanges();
    sel.addRange(next);
  }
  editableRoot.dispatchEvent(
    new InputEvent("input", {
      bubbles: true,
      inputType: "insertFromPaste",
    }),
  );
  hooks?.onAfterPaste?.();
}

async function readClipboardPlainText(): Promise<string | null> {
  if (navigator.clipboard?.readText) {
    try {
      return await navigator.clipboard.readText();
    } catch {
      // fall through to read() fallback
    }
  }
  if (navigator.clipboard?.read) {
    try {
      const items = await navigator.clipboard.read();
      for (const item of items) {
        if (item.types.includes("text/plain")) {
          const blob = await item.getType("text/plain");
          return await blob.text();
        }
      }
      return "";
    } catch {
      return null;
    }
  }
  return null;
}

function resolveEditableFallbackRange(editableRoot: HTMLElement, savedRange: Range | null): Range {
  if (savedRange) return savedRange;
  const fallback = document.createRange();
  fallback.selectNodeContents(editableRoot);
  fallback.collapse(false);
  return fallback;
}

function applyInputReplacement(
  inputEl: HTMLInputElement | HTMLTextAreaElement,
  start: number,
  end: number,
  text: string,
): void {
  inputEl.focus({ preventScroll: true });
  inputEl.setRangeText(text, start, end, "end");
  inputEl.dispatchEvent(new Event("input", { bubbles: true }));
}

function dispatchContextPlainTextPaste(
  editableRoot: HTMLElement,
  targetRange: Range,
  clipText: string,
  hooks: EditorContextHooks | undefined,
): void {
  if (hooks?.onInsertText) {
    editableRoot.focus({ preventScroll: true });
    const sel = window.getSelection();
    if (sel) {
      sel.removeAllRanges();
      sel.addRange(targetRange);
    }
    hooks.onInsertText(clipText);
    return;
  }
  applyContentEditableReplacement(editableRoot, targetRange, clipText);
  hooks?.onAfterPaste?.();
}

function isPointInsideRange(range: Range, clientX: number, clientY: number): boolean {
  const rects = Array.from(range.getClientRects());
  return rects.some(
    (r) =>
      clientX >= r.left - 8 &&
      clientX <= r.right + 8 &&
      clientY >= r.top - 6 &&
      clientY <= r.bottom + 6,
  );
}

export function findContextImageSrc(
  target: EventTarget | null,
  fallbackImageSrc?: string | null,
): string | null {
  const el = target instanceof Element ? target : null;
  if (el) {
    if (el.tagName === "IMG") {
      const img = el as HTMLImageElement;
      return img.currentSrc || img.src || fallbackImageSrc || null;
    }
    const imageBlock = el.closest('[data-note-image-block="true"]');
    const blockImg = imageBlock?.querySelector("img");
    if (blockImg) {
      return blockImg.currentSrc || blockImg.src || fallbackImageSrc || null;
    }
  }
  return fallbackImageSrc || null;
}

export function inspectAppContextTarget({
  clientX,
  clientY,
  target,
  fallbackImageSrc,
}: {
  clientX: number;
  clientY: number;
  target: EventTarget | null;
  fallbackImageSrc?: string | null | undefined;
}): ContextMenuTargetAnalysis {
  void preloadSpellChecker();

  const targetEl = target instanceof Element ? target : null;
  const imageSrc = findContextImageSrc(target, fallbackImageSrc);

  const inputEl =
    targetEl?.closest("input, textarea") instanceof HTMLInputElement ||
    targetEl?.closest("input, textarea") instanceof HTMLTextAreaElement
      ? (targetEl.closest("input, textarea") as HTMLInputElement | HTMLTextAreaElement)
      : null;

  const wrapperRoot = !inputEl
    ? ((targetEl?.closest('[data-note-scroll-wrapper="true"]') as HTMLElement | null) ??
      (targetEl?.closest('[data-editing-card="true"]') as HTMLElement | null))
    : null;

  const editableRoot = !inputEl
    ? ((targetEl?.closest('[contenteditable="true"]') as HTMLElement | null) ??
      (targetEl?.closest(".note-editor") as HTMLElement | null) ??
      (wrapperRoot?.querySelector('.note-editor[contenteditable="true"]') as HTMLElement | null))
    : null;

  const isEditable = Boolean(inputEl || editableRoot);

  if (inputEl) {
    const sStart = inputEl.selectionStart ?? 0;
    const sEnd = inputEl.selectionEnd ?? sStart;
    const selectedText = sEnd > sStart ? inputEl.value.slice(sStart, sEnd) : "";
    const caretWord = findInputWordAtCaret(inputEl);

    const wordMatch: SpellcheckTargetMatch | null = caretWord
      ? {
          word: caretWord.word,
          replaceWith: (replacement) =>
            applyInputReplacement(inputEl, caretWord.start, caretWord.end, replacement),
          addToDictionary: () => addWordToDictionary(caretWord.word),
          ignoreWord: () => ignoreWordInSession(caretWord.word),
        }
      : null;

    const pasteIntoInput = async (): Promise<boolean> => {
      if (!navigator.clipboard?.readText) return false;
      try {
        const clipText = await navigator.clipboard.readText();
        if (!clipText) return true;
        applyInputReplacement(inputEl, sStart, sEnd, clipText);
        return true;
      } catch {
        return false;
      }
    };

    return {
      imageSrc,
      isEditable: true,
      selectedText,
      hasSelection: Boolean(selectedText),
      wordMatch,
      cut: async () => {
        if (!selectedText) return;
        await copyTextToClipboard(selectedText);
        applyInputReplacement(inputEl, sStart, sEnd, "");
      },
      copy: async () => {
        if (!selectedText) return;
        await copyTextToClipboard(selectedText);
      },
      paste: pasteIntoInput,
      pastePlainText: pasteIntoInput,
      copyImage: async () => {
        if (imageSrc) await copyImageToClipboard(imageSrc);
      },
    };
  }

  let savedRange: Range | null = null;
  let selectedText = "";
  let selectedPayload: ReturnType<typeof extractRangeClipboardPayload> | null = null;
  const sel = window.getSelection();
  if (sel && sel.rangeCount > 0) {
    const active = sel.getRangeAt(0);
    if (!editableRoot || editableRoot.contains(active.commonAncestorContainer)) {
      savedRange = active.cloneRange();
      if (!active.collapsed) {
        selectedPayload = extractRangeClipboardPayload(active, sel.toString());
        selectedText = selectedPayload.plain;
      }
    }
  }

  let wordMatch: SpellcheckTargetMatch | null = null;
  if (editableRoot && !imageSrc) {
    const clickedWord = findTextNodeWordAtPoint(editableRoot, clientX, clientY);
    if (clickedWord) {
      const keepExistingSelection =
        savedRange && !savedRange.collapsed && isPointInsideRange(savedRange, clientX, clientY);
      const knownCorrect = isWordKnownCorrectSync(clickedWord.word);

      if (!keepExistingSelection && knownCorrect === false) {
        sel?.removeAllRanges();
        sel?.addRange(clickedWord.range);
        savedRange = clickedWord.range.cloneRange();
        selectedPayload = extractRangeClipboardPayload(savedRange, clickedWord.word);
        selectedText = selectedPayload.plain;
      } else if (!savedRange) {
        const point = getCaretPoint(clientX, clientY);
        if (point && editableRoot.contains(point.node)) {
          const fallbackRange = document.createRange();
          fallbackRange.setStart(point.node, point.offset);
          fallbackRange.collapse(true);
          savedRange = fallbackRange;
        }
      }

      const wordRange = clickedWord.range.cloneRange();
      wordMatch = {
        word: clickedWord.word,
        replaceWith: (replacement) => {
          applyContentEditableReplacement(editableRoot, wordRange, replacement);
        },
        addToDictionary: () => addWordToDictionary(clickedWord.word),
        ignoreWord: () => ignoreWordInSession(clickedWord.word),
      };
    } else if (!savedRange) {
      const point = getCaretPoint(clientX, clientY);
      if (point && editableRoot.contains(point.node)) {
        const fallbackRange = document.createRange();
        fallbackRange.setStart(point.node, point.offset);
        fallbackRange.collapse(true);
        savedRange = fallbackRange;
      }
    }
  }

  const hasSelection = Boolean(selectedPayload?.hasContent);

  return {
    imageSrc,
    isEditable,
    selectedText,
    hasSelection,
    wordMatch,
    cut: async () => {
      if (!editableRoot || !savedRange || savedRange.collapsed || !selectedPayload?.hasContent) {
        return;
      }
      await copyRichContentToClipboard(selectedPayload.html, selectedPayload.plain);
      const hooks = editorHooksMap.get(editableRoot);
      if (hooks?.onCutRange) {
        hooks.onCutRange(savedRange);
      } else {
        applyContentEditableReplacement(editableRoot, savedRange, "");
      }
    },
    copy: async () => {
      if (!selectedPayload?.hasContent) return;
      await copyRichContentToClipboard(selectedPayload.html, selectedPayload.plain);
    },
    paste: async () => {
      if (!editableRoot) return false;
      const hooks = editorHooksMap.get(editableRoot);
      const targetRange = resolveEditableFallbackRange(editableRoot, savedRange);

      if (navigator.clipboard?.read) {
        try {
          const items = await navigator.clipboard.read();
          const tryPasteClipboardImgItem = async (
            item: ClipboardItem,
            imgType: string,
          ): Promise<boolean> => {
            if (!hooks?.onPasteImage) return false;
            const blob = await item.getType(imgType);
            const ext = imgType.split("/")[1] || "png";
            const file = new File([blob], `pasted-image.${ext}`, { type: imgType });
            editableRoot.focus({ preventScroll: true });
            if (sel) {
              sel.removeAllRanges();
              sel.addRange(targetRange);
            }
            await hooks.onPasteImage(file);
            return true;
          };

          for (const item of items) {
            if (
              item.types.includes("image/gif") &&
              (await tryPasteClipboardImgItem(item, "image/gif"))
            ) {
              return true;
            }
          }

          let cachedHtml: string | null = null;
          if (hooks?.onTryPasteVaultHtml) {
            for (const item of items) {
              if (item.types.includes("text/html")) {
                const rawHtml = await item.getType("text/html").then((blob) => blob.text());
                cachedHtml = rawHtml;
                editableRoot.focus({ preventScroll: true });
                if (sel) {
                  sel.removeAllRanges();
                  sel.addRange(targetRange);
                }
                if (await hooks.onTryPasteVaultHtml(rawHtml)) {
                  return true;
                }
              }
            }
          }

          for (const item of items) {
            const imgType = item.types.find((t) => t.startsWith("image/"));
            if (imgType && (await tryPasteClipboardImgItem(item, imgType))) {
              return true;
            }
          }

          if (cachedHtml) {
            const cleanHtml = sanitizeClipboardHtml(cachedHtml);
            if (cleanHtml) {
              applyContentEditableHtml(editableRoot, targetRange, cleanHtml);
              return true;
            }
          } else {
            for (const item of items) {
              if (item.types.includes("text/html")) {
                const rawHtml = await item.getType("text/html").then((blob) => blob.text());
                const cleanHtml = sanitizeClipboardHtml(rawHtml);
                if (cleanHtml) {
                  applyContentEditableHtml(editableRoot, targetRange, cleanHtml);
                  return true;
                }
              }
            }
          }

          for (const item of items) {
            if (item.types.includes("text/plain")) {
              const clipText = await item.getType("text/plain").then((blob) => blob.text());
              if (clipText) {
                dispatchContextPlainTextPaste(editableRoot, targetRange, clipText, hooks);
              }
              return true;
            }
          }
        } catch {
          // Fall through to plain-text clipboard read if read() is restricted
        }
      }

      const clipText = await readClipboardPlainText();
      if (clipText === null) return false;
      if (clipText) {
        dispatchContextPlainTextPaste(editableRoot, targetRange, clipText, hooks);
      }
      return true;
    },
    pastePlainText: async () => {
      if (!editableRoot) return false;
      const hooks = editorHooksMap.get(editableRoot);
      const targetRange = resolveEditableFallbackRange(editableRoot, savedRange);
      const clipText = await readClipboardPlainText();
      if (clipText === null) return false;
      if (clipText) {
        dispatchContextPlainTextPaste(editableRoot, targetRange, clipText, hooks);
      }
      return true;
    },
    copyImage: async () => {
      if (imageSrc) await copyImageToClipboard(imageSrc);
    },
  };
}
