import { BLOCK_TAG_SET } from "@/components/notes/markdown/note-dom";
import {
  EXCLUDED_SPELLCHECK_SELECTOR,
  checkWordsBatch,
  extractSpellTokens,
  isWordKnownCorrectSync,
  preloadSpellChecker,
  subscribeSpellCheckerChanged,
  supportsCssHighlights,
} from "@/lib/spellcheck";

const HIGHLIGHT_NAME = "tutin-spelling-error";
const SCAN_DEBOUNCE_MS = 120;

interface TextSegment {
  node: Text;
  start: number;
  end: number;
}

interface ExtractedEditorToken {
  word: string;
  startNode: Text;
  startOffset: number;
  endNode: Text;
  endOffset: number;
}

const editorRangesMap = new Map<HTMLElement, Range[]>();

function syncGlobalHighlightRegistry(): void {
  if (!supportsCssHighlights()) return;
  const allRanges: Range[] = [];
  for (const [el, ranges] of Array.from(editorRangesMap.entries())) {
    if (!el.isConnected) {
      editorRangesMap.delete(el);
      continue;
    }
    for (const range of ranges) {
      allRanges.push(range);
    }
  }
  if (allRanges.length === 0) {
    CSS.highlights.delete(HIGHLIGHT_NAME);
  } else {
    CSS.highlights.set(HIGHLIGHT_NAME, new Highlight(...allRanges));
  }
}

function getCollapsedCaretPoint(editorEl: HTMLElement): { node: Node; offset: number } | null {
  const active = document.activeElement;
  if (active !== editorEl && (!active || !editorEl.contains(active))) return null;
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || !sel.isCollapsed) return null;
  const range = sel.getRangeAt(0);
  if (!editorEl.contains(range.startContainer)) return null;
  return { node: range.startContainer, offset: range.startOffset };
}

function getCaretTokenKey(caret: { node: Node; offset: number } | null): string | null {
  if (!caret || caret.node.nodeType !== Node.TEXT_NODE) return null;
  const textNode = caret.node as Text;
  const text = textNode.nodeValue ?? "";
  const tokens = extractSpellTokens(text);
  for (const tok of tokens) {
    if (caret.offset >= tok.start && caret.offset <= tok.end) {
      return `${tok.start}:${tok.end}:${tok.word}`;
    }
  }
  return null;
}

function resolveSegmentOffset(
  segments: TextSegment[],
  charOffset: number,
  isEnd: boolean,
): { node: Text; offset: number } | null {
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i]!;
    if (isEnd ? charOffset <= seg.end : charOffset < seg.end) {
      return { node: seg.node, offset: Math.max(0, charOffset - seg.start) };
    }
  }
  const last = segments[segments.length - 1];
  return last ? { node: last.node, offset: last.end - last.start } : null;
}

function collectRunTokens(
  segments: TextSegment[],
  runText: string,
  caret: { node: Node; offset: number } | null,
  out: ExtractedEditorToken[],
): void {
  if (segments.length === 0 || !runText) return;

  let caretRunOffset: number | null = null;
  if (caret) {
    for (const seg of segments) {
      if (caret.node === seg.node) {
        caretRunOffset = seg.start + caret.offset;
        break;
      }
    }
  }

  const tokens = extractSpellTokens(runText);
  for (const tok of tokens) {
    if (caretRunOffset !== null && caretRunOffset >= tok.start && caretRunOffset <= tok.end) {
      continue;
    }
    const startPos = resolveSegmentOffset(segments, tok.start, false);
    const endPos = resolveSegmentOffset(segments, tok.end, true);
    if (!startPos || !endPos) continue;
    out.push({
      word: tok.word,
      startNode: startPos.node,
      startOffset: startPos.offset,
      endNode: endPos.node,
      endOffset: endPos.offset,
    });
  }
}

function extractTokensFromEditor(
  editorEl: HTMLElement,
  caret: { node: Node; offset: number } | null,
): ExtractedEditorToken[] {
  const tokens: ExtractedEditorToken[] = [];
  let segments: TextSegment[] = [];
  let runParts: string[] = [];
  let runLen = 0;

  const flushRun = () => {
    if (segments.length > 0) {
      collectRunTokens(segments, runParts.join(""), caret, tokens);
    }
    segments = [];
    runParts = [];
    runLen = 0;
  };

  const walk = (node: Node) => {
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (child.nodeType === Node.TEXT_NODE) {
        const textNode = child as Text;
        const val = textNode.nodeValue ?? "";
        if (!val) continue;
        segments.push({ node: textNode, start: runLen, end: runLen + val.length });
        runParts.push(val);
        runLen += val.length;
        continue;
      }
      if (child.nodeType !== Node.ELEMENT_NODE) continue;
      const el = child as HTMLElement;
      const tag = el.tagName.toLowerCase();
      if (el.matches(EXCLUDED_SPELLCHECK_SELECTOR) || tag === "input" || tag === "textarea") {
        flushRun();
        continue;
      }
      if (tag === "br" || BLOCK_TAG_SET.has(tag)) {
        flushRun();
        walk(el);
        flushRun();
        continue;
      }
      walk(el);
    }
  };

  walk(editorEl);
  flushRun();
  return tokens;
}

function buildRangesForTokens(
  tokens: ExtractedEditorToken[],
  resultsMap?: Record<string, boolean>,
): Range[] {
  const ranges: Range[] = [];
  for (const tok of tokens) {
    const isCorrect = resultsMap
      ? (resultsMap[tok.word] ?? true)
      : isWordKnownCorrectSync(tok.word);
    if (isCorrect !== false) continue;
    try {
      const range = document.createRange();
      range.setStart(tok.startNode, tok.startOffset);
      range.setEnd(tok.endNode, tok.endOffset);
      ranges.push(range);
    } catch {
      // ignore detached text nodes during concurrent edits
    }
  }
  return ranges;
}

export interface SpellcheckSurfaceController {
  scheduleScan: (immediate?: boolean) => void;
  handleSelectionChange: () => void;
  dispose: () => void;
}

/**
 * Registers a `contentEditable` note surface with TutIn's CSS Custom Highlight
 * spellchecker, keeping red underlines 100% unified with right-click suggestions.
 */
export function registerSpellcheckSurface(editorEl: HTMLElement): SpellcheckSurfaceController {
  if (!supportsCssHighlights()) {
    return {
      scheduleScan: () => {},
      handleSelectionChange: () => {},
      dispose: () => {},
    };
  }

  void preloadSpellChecker();

  let disposed = false;
  let timerId: number | null = null;
  let scanSeq = 0;
  let lastCaretNode: Node | null = null;
  let lastCaretTokenKey: string | null = null;

  const runScan = async () => {
    timerId = null;
    if (disposed || !editorEl.isConnected) return;

    const currentSeq = ++scanSeq;
    const caret = getCollapsedCaretPoint(editorEl);
    lastCaretNode = caret?.node ?? null;
    lastCaretTokenKey = getCaretTokenKey(caret);
    const tokens = extractTokensFromEditor(editorEl, caret);

    if (tokens.length === 0) {
      editorRangesMap.set(editorEl, []);
      syncGlobalHighlightRegistry();
      return;
    }

    const uniqueMissing: string[] = [];
    const seen = new Set<string>();
    for (const tok of tokens) {
      if (isWordKnownCorrectSync(tok.word) === null && !seen.has(tok.word)) {
        seen.add(tok.word);
        uniqueMissing.push(tok.word);
      }
    }

    if (uniqueMissing.length === 0) {
      editorRangesMap.set(editorEl, buildRangesForTokens(tokens));
      syncGlobalHighlightRegistry();
      return;
    }

    const resolved = await checkWordsBatch(uniqueMissing);
    if (disposed || !editorEl.isConnected || currentSeq !== scanSeq) return;

    // Re-resolve against current live cache in case custom words changed mid-flight
    const mergedResults: Record<string, boolean> = {};
    for (const tok of tokens) {
      const syncCheck = isWordKnownCorrectSync(tok.word);
      mergedResults[tok.word] = syncCheck ?? resolved[tok.word] ?? true;
    }
    editorRangesMap.set(editorEl, buildRangesForTokens(tokens, mergedResults));
    syncGlobalHighlightRegistry();
  };

  const scheduleScan = (immediate = false) => {
    if (disposed) return;
    if (timerId !== null) {
      window.clearTimeout(timerId);
      timerId = null;
    }
    if (immediate) {
      void runScan();
      return;
    }
    timerId = window.setTimeout(() => {
      void runScan();
    }, SCAN_DEBOUNCE_MS);
  };

  const handleSelectionChange = () => {
    if (disposed || !editorEl.isConnected) return;
    const caret = getCollapsedCaretPoint(editorEl);
    const nextNode = caret?.node ?? null;
    const nextKey = getCaretTokenKey(caret);
    if (nextNode !== lastCaretNode || nextKey !== lastCaretTokenKey) {
      scheduleScan(true);
    }
  };

  const unsubscribeChanged = subscribeSpellCheckerChanged(() => {
    scheduleScan(true);
  });

  scheduleScan(true);

  return {
    scheduleScan,
    handleSelectionChange,
    dispose: () => {
      disposed = true;
      scanSeq += 1;
      if (timerId !== null) {
        window.clearTimeout(timerId);
        timerId = null;
      }
      unsubscribeChanged();
      editorRangesMap.delete(editorEl);
      syncGlobalHighlightRegistry();
    },
  };
}
