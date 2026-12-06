import {
  BLOCK_TAG_SET,
  INLINE_MARK_TAGS,
  MD_ACTIVE_ATTR,
  MD_SYNTAX_ATTR,
  ensureElementHasBreakIfEmpty,
  getClosestBlock,
  getCollapsedSelectionRange,
  getLastDescendantTextNode,
  getLogicalCaretOffsetInNode,
  getLogicalTextLength,
  getTextWithoutArtifacts,
  hasOwnInlineContent,
  hasVisibleContent,
  isBlockVisuallyRtl,
  isInsideMarkdownSyntax,
  isInsideTag,
  placeCaret,
  placeCaretAtEnd,
  placeCaretAtLogicalOffset,
  placeCaretAtStart,
  restoreCaretBookmark,
  sanitizeHttpUrl,
  getCaretBookmark,
  stripZeroWidth,
} from "./note-dom";
import {
  CLOSING_PLAIN_PAIR_CHARS,
  COLLAPSED_PLAIN_PAIRS,
  INLINE_LIVE_RULES,
  SELECTION_WRAP_DELIMITERS,
  createSyntaxSpan,
  getBlockSyntaxSpec,
  getDirectSyntaxChild,
} from "./note-specs";
import {
  activateInlineElement,
  deactivateElement,
  reconcileActiveMarkdownSyntax,
  syncLiveMarkdownSyntax,
} from "./note-live-preview";

interface InlineRegexMatch {
  startIdx: number;
  endIdx: number;
  createEl: () => HTMLElement;
}

function matchInlineMarkdownBeforeCaret(before: string): InlineRegexMatch | null {
  // 1. Markdown Link `[label](https://url)`
  const linkMatch = /\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)$/.exec(before);
  if (linkMatch) {
    const safeHref = sanitizeHttpUrl(linkMatch[2]!);
    if (safeHref) {
      const label = linkMatch[1]!;
      return {
        startIdx: linkMatch.index,
        endIdx: linkMatch.index + linkMatch[0].length,
        createEl: () => {
          const a = document.createElement("a");
          a.href = safeHref;
          a.target = "_blank";
          a.rel = "noopener noreferrer";
          a.textContent = label;
          return a;
        },
      };
    }
  }

  // 2. Inline code `` `code` ``
  const codeMatch = /`([^`\n]+)`$/.exec(before);
  if (codeMatch && stripZeroWidth(codeMatch[1]!).length > 0) {
    const content = codeMatch[1]!;
    return {
      startIdx: codeMatch.index,
      endIdx: codeMatch.index + codeMatch[0].length,
      createEl: () => {
        const el = document.createElement("code");
        el.textContent = content;
        return el;
      },
    };
  }

  // 3. Highlight `==text==`
  const markMatch = /==([^=\n]*\S[^=\n]*)==$/.exec(before);
  if (markMatch) {
    const content = markMatch[1]!;
    return {
      startIdx: markMatch.index,
      endIdx: markMatch.index + markMatch[0].length,
      createEl: () => {
        const el = document.createElement("mark");
        el.textContent = content;
        return el;
      },
    };
  }

  // 4. Bold `**text**` or `__text__`
  const boldStar = /\*\*([^* \n](?:[^*\n]*?[^* \n])?)\*\*$/.exec(before);
  const boldUnder = /__([^_ \n](?:[^_\n]*?[^_ \n])?)__$/.exec(before);
  const boldMatch = boldStar || boldUnder;
  if (boldMatch) {
    const content = boldMatch[1]!;
    return {
      startIdx: boldMatch.index,
      endIdx: boldMatch.index + boldMatch[0].length,
      createEl: () => {
        const el = document.createElement("strong");
        el.textContent = content;
        return el;
      },
    };
  }

  // 5. Strikethrough `~~text~~`
  const strikeMatch = /~~([^~ \n](?:[^~\n]*?[^~ \n])?)~~$/.exec(before);
  if (strikeMatch) {
    const content = strikeMatch[1]!;
    return {
      startIdx: strikeMatch.index,
      endIdx: strikeMatch.index + strikeMatch[0].length,
      createEl: () => {
        const el = document.createElement("s");
        el.textContent = content;
        return el;
      },
    };
  }

  // 6. Italic `*text*` or `_text_` (boundary-safe against `**bold*` and `snake_case`)
  const italicStar = /(?:^|([^*]))\*([^\s*](?:[^*\n]*?[^\s*])?)\*$/.exec(before);
  if (italicStar) {
    const prefixLen = italicStar[1] ? italicStar[1].length : 0;
    const content = italicStar[2]!;
    return {
      startIdx: italicStar.index + prefixLen,
      endIdx: italicStar.index + italicStar[0].length,
      createEl: () => {
        const el = document.createElement("em");
        el.textContent = content;
        return el;
      },
    };
  }

  const italicUnder = /(?:^|([^\w_]))_([^\s_](?:[^_\n]*?[^\s_])?)_$/.exec(before);
  if (italicUnder) {
    const prefixLen = italicUnder[1] ? italicUnder[1].length : 0;
    const content = italicUnder[2]!;
    return {
      startIdx: italicUnder.index + prefixLen,
      endIdx: italicUnder.index + italicUnder[0].length,
      createEl: () => {
        const el = document.createElement("em");
        el.textContent = content;
        return el;
      },
    };
  }

  return null;
}

export function applyInlineMarkdownAtCaret(editor: HTMLElement): boolean {
  const range = getCollapsedSelectionRange(editor);
  if (!range) return false;

  const node = range.startContainer;
  if (node.nodeType !== Node.TEXT_NODE) return false;
  if (isInsideTag(node, editor, ["pre", "code", "a"])) return false;
  if (isInsideMarkdownSyntax(node, editor)) return false;

  const textNode = node as Text;
  const val = textNode.nodeValue || "";
  const offset = range.startOffset;
  const before = val.slice(0, offset);
  const after = val.slice(offset);

  const matched = matchInlineMarkdownBeforeCaret(before);
  if (!matched) return false;

  const beforeText = val.slice(0, matched.startIdx);
  const inlineEl = matched.createEl();
  const parent = textNode.parentNode;
  if (!parent) return false;

  if (beforeText) {
    parent.insertBefore(document.createTextNode(beforeText), textNode);
  }
  parent.insertBefore(inlineEl, textNode);

  if (after) {
    const afterNode = document.createTextNode(after);
    parent.insertBefore(afterNode, textNode);
    parent.removeChild(textNode);
    placeCaret(afterNode, 0);
  } else {
    const anchor = document.createTextNode("\u200B");
    parent.insertBefore(anchor, textNode);
    parent.removeChild(textNode);
    placeCaret(anchor, 1);
  }
  return true;
}

function isDelimiterOpenAllowed(beforeText: string): boolean {
  if (beforeText.endsWith("\\")) return false;
  if (beforeText.length === 0) return true;
  const ch = beforeText.slice(-1);
  return /[\s([\]{}"'`>–—\-/]/.test(ch);
}

function countUnpairedToken(before: string, token: string): number {
  let count = 0;
  for (let i = 0; i <= before.length - token.length; i += 1) {
    if (before[i] === "\\") {
      i += 1;
      continue;
    }
    if (before.slice(i, i + token.length) === token) {
      count += 1;
      i += token.length - 1;
    }
  }
  return count;
}

function getInlineAtCaretForOvertype(
  editor: HTMLElement,
  range: Range,
): { inlineEl: HTMLElement; closeSpan: HTMLSpanElement; charIndexInClose: number } | null {
  const inSyntax = isInsideMarkdownSyntax(range.startContainer, editor);
  if (inSyntax && inSyntax.getAttribute(MD_SYNTAX_ATTR) === "close") {
    const parent = inSyntax.parentElement;
    if (parent && INLINE_MARK_TAGS.has(parent.tagName.toLowerCase())) {
      const charIdx = range.startContainer.nodeType === Node.TEXT_NODE ? range.startOffset : 0;
      return { inlineEl: parent, closeSpan: inSyntax, charIndexInClose: charIdx };
    }
  }

  let curr: Node | null = range.startContainer;
  let innerEl: HTMLElement | null = null;
  while (curr && curr !== editor) {
    if (curr.nodeType === Node.ELEMENT_NODE) {
      const el = curr as HTMLElement;
      const tag = el.tagName.toLowerCase();
      if (BLOCK_TAG_SET.has(tag)) break;
      if (INLINE_MARK_TAGS.has(tag)) {
        innerEl = el;
        break;
      }
    }
    curr = curr.parentNode;
  }
  if (!innerEl) return null;

  const closeSpan = getDirectSyntaxChild(innerEl, "close");
  if (!closeSpan) return null;

  const probe = document.createRange();
  probe.setStart(range.startContainer, range.startOffset);
  probe.setEndBefore(closeSpan);
  if (
    stripZeroWidth(probe.toString()).length === 0 &&
    !probe.cloneContents().querySelector("img, br")
  ) {
    return { inlineEl: innerEl, closeSpan, charIndexInClose: 0 };
  }
  return null;
}

function stepOutAfterInline(editor: HTMLElement, inlineEl: HTMLElement): void {
  if (moveCaretAfterInline(inlineEl)) {
    syncLiveMarkdownSyntax(editor);
  }
}

function insertActiveInlinePair(
  editor: HTMLElement,
  range: Range,
  tag: "code" | "strong" | "em" | "s" | "mark",
  delimiter: string,
): boolean {
  const el = document.createElement(tag);
  el.setAttribute(MD_ACTIVE_ATTR, "true");
  const openSpan = createSyntaxSpan("open", delimiter);
  const anchor = document.createTextNode("\u200B");
  const closeSpan = createSyntaxSpan("close", delimiter);
  el.appendChild(openSpan);
  el.appendChild(anchor);
  el.appendChild(closeSpan);

  range.deleteContents();
  range.insertNode(el);
  placeCaret(anchor, 1);
  syncLiveMarkdownSyntax(editor);
  return true;
}

function upgradeInlineElementTag(
  inlineEl: HTMLElement,
  nextTag: "strong" | "em",
  nextDelimiter: string,
): HTMLElement {
  const replacement = document.createElement(nextTag);
  replacement.setAttribute(MD_ACTIVE_ATTR, "true");
  while (inlineEl.firstChild) {
    replacement.appendChild(inlineEl.firstChild);
  }
  const openSpan = getDirectSyntaxChild(replacement, "open");
  const closeSpan = getDirectSyntaxChild(replacement, "close");
  if (openSpan) openSpan.textContent = nextDelimiter;
  if (closeSpan) closeSpan.textContent = nextDelimiter;
  inlineEl.replaceWith(replacement);
  return replacement;
}

function getEnclosingFullSelectionInline(range: Range, editor: HTMLElement): HTMLElement | null {
  let curr: Node | null = range.commonAncestorContainer;
  let inlineEl: HTMLElement | null = null;
  while (curr && curr !== editor) {
    if (curr.nodeType === Node.ELEMENT_NODE) {
      const el = curr as HTMLElement;
      const tag = el.tagName.toLowerCase();
      if (BLOCK_TAG_SET.has(tag)) break;
      if (INLINE_MARK_TAGS.has(tag)) {
        inlineEl = el;
        break;
      }
    }
    curr = curr.parentNode;
  }
  if (!inlineEl) return null;

  const openSpan = getDirectSyntaxChild(inlineEl, "open");
  const closeSpan = getDirectSyntaxChild(inlineEl, "close");

  const beforeProbe = document.createRange();
  if (openSpan) {
    beforeProbe.setStartAfter(openSpan);
  } else {
    beforeProbe.setStart(inlineEl, 0);
  }
  beforeProbe.setEnd(range.startContainer, range.startOffset);
  if (stripZeroWidth(beforeProbe.toString()).length > 0) return null;

  const afterProbe = document.createRange();
  afterProbe.setStart(range.endContainer, range.endOffset);
  if (closeSpan) {
    afterProbe.setEndBefore(closeSpan);
  } else {
    afterProbe.setEnd(inlineEl, inlineEl.childNodes.length);
  }
  if (stripZeroWidth(afterProbe.toString()).length > 0) return null;

  return inlineEl;
}

function selectInlineContent(sel: Selection, inlineEl: HTMLElement): void {
  const openSpan = getDirectSyntaxChild(inlineEl, "open");
  const closeSpan = getDirectSyntaxChild(inlineEl, "close");
  const nextRange = document.createRange();
  if (openSpan && openSpan.nextSibling) {
    nextRange.setStartBefore(openSpan.nextSibling);
  } else {
    nextRange.setStart(inlineEl, 0);
  }
  if (closeSpan && closeSpan.previousSibling) {
    nextRange.setEndAfter(closeSpan.previousSibling);
  } else {
    nextRange.setEnd(inlineEl, inlineEl.childNodes.length);
  }
  sel.removeAllRanges();
  sel.addRange(nextRange);
}

export function wrapSelectionWithDelimiter(editor: HTMLElement, key: string): boolean {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return false;
  let range = sel.getRangeAt(0);
  if (range.collapsed || !editor.contains(range.commonAncestorContainer)) return false;
  if (isInsideTag(range.commonAncestorContainer, editor, ["pre", "code"])) return false;

  // Never collapse multi-block selections into a single inline element.
  const startBlock = getClosestBlock(range.startContainer, editor);
  const endBlock = getClosestBlock(range.endContainer, editor);
  if (startBlock !== endBlock) return false;

  const selectedText = getTextWithoutArtifacts(range.cloneContents());
  if (!selectedText) return false;

  // 1. Pressing `*` or `_` a second time (`**` / `__`) on a selection already inside `<em>`
  //    upgrades `<em>` in-place to `<strong>` (Bold), and a 3rd press (`***`) adds inner `<em>` (Bold+Italic).
  if (key === "*" || key === "_") {
    const enclosingInline = getEnclosingFullSelectionInline(range, editor);
    if (enclosingInline) {
      const enclosingTag = enclosingInline.tagName.toLowerCase();
      if (enclosingTag === "em" || enclosingTag === "i") {
        const parentTag = enclosingInline.parentElement?.tagName.toLowerCase();
        if (parentTag === "strong" || parentTag === "b") {
          // Already `***text***` (`<strong><em>text</em></strong>`)
          return true;
        }
        const openSpan = getDirectSyntaxChild(enclosingInline, "open");
        const existingChar = openSpan?.textContent?.[0] || "*";
        if (existingChar === key) {
          const upgraded = upgradeInlineElementTag(enclosingInline, "strong", `${key}${key}`);
          selectInlineContent(sel, upgraded);
          syncLiveMarkdownSyntax(editor);
          return true;
        }
      }
    }
  }

  // 2. Pressing `~` or `=` a second time (`~~` / `==`) on a selection already wrapped in `~...~` or `=...=`
  //    upgrades it into `<s data-md-active="true">` or `<mark data-md-active="true">`.
  if (
    (key === "~" || key === "=") &&
    range.startContainer === range.endContainer &&
    range.startContainer.nodeType === Node.TEXT_NODE
  ) {
    const tn = range.startContainer as Text;
    const val = tn.nodeValue || "";
    const startOff = range.startOffset;
    const endOff = range.endOffset;
    if (startOff > 0 && endOff < val.length && val[startOff - 1] === key && val[endOff] === key) {
      const tag = key === "~" ? "s" : "mark";
      const delimiter = `${key}${key}`;
      const el = document.createElement(tag);
      el.setAttribute(MD_ACTIVE_ATTR, "true");
      const openSpan = createSyntaxSpan("open", delimiter);
      const contentNode = document.createTextNode(selectedText);
      const closeSpan = createSyntaxSpan("close", delimiter);
      el.appendChild(openSpan);
      el.appendChild(contentNode);
      el.appendChild(closeSpan);

      const replaceRange = document.createRange();
      replaceRange.setStart(tn, startOff - 1);
      replaceRange.setEnd(tn, endOff + 1);
      replaceRange.deleteContents();
      replaceRange.insertNode(el);

      const nextRange = document.createRange();
      nextRange.selectNodeContents(contentNode);
      sel.removeAllRanges();
      sel.addRange(nextRange);
      syncLiveMarkdownSyntax(editor);
      return true;
    }
  }

  // Strip active live syntax before wrapping so `[data-md-syntax]` spans are never baked into content.
  stripSyntaxBeforeExecCommand(editor);
  if (sel.rangeCount === 0) return false;
  range = sel.getRangeAt(0);
  if (range.collapsed) return false;
  const cleanText = getTextWithoutArtifacts(range.cloneContents());
  if (!cleanText) return false;

  // 3. Single-char live inline wrappers (`` ` ``, `*`, `_`).
  if (key === "`" || key === "*" || key === "_") {
    const tag = key === "`" ? "code" : "em";
    const delimiter = key;
    const el = document.createElement(tag);
    el.setAttribute(MD_ACTIVE_ATTR, "true");
    const openSpan = createSyntaxSpan("open", delimiter);
    const closeSpan = createSyntaxSpan("close", delimiter);
    el.appendChild(openSpan);
    if (tag === "code") {
      const contentNode = document.createTextNode(cleanText);
      el.appendChild(contentNode);
      el.appendChild(closeSpan);
      range.deleteContents();
      range.insertNode(el);
      const nextRange = document.createRange();
      nextRange.selectNodeContents(contentNode);
      sel.removeAllRanges();
      sel.addRange(nextRange);
    } else {
      const extracted = range.extractContents();
      el.appendChild(extracted);
      el.appendChild(closeSpan);
      range.insertNode(el);
      selectInlineContent(sel, el);
    }
    syncLiveMarkdownSyntax(editor);
    return true;
  }

  // 4. Plain pair wrappers (`(`, `[`, `"`, first `~`, first `=`).
  const pair = SELECTION_WRAP_DELIMITERS[key];
  if (!pair) return false;

  const wrappedNode = document.createTextNode(`${pair[0]}${cleanText}${pair[1]}`);
  range.deleteContents();
  range.insertNode(wrappedNode);
  const nextRange = document.createRange();
  nextRange.setStart(wrappedNode, pair[0].length);
  nextRange.setEnd(wrappedNode, pair[0].length + cleanText.length);
  sel.removeAllRanges();
  sel.addRange(nextRange);
  return true;
}

function isOnEmptyLineForBlockTrigger(inlineEl: HTMLElement, editor: HTMLElement): boolean {
  const container = getClosestBlock(inlineEl, editor) || editor;
  if (container !== editor && !["p", "div"].includes(container.tagName.toLowerCase())) {
    return false;
  }
  const hasVisibleLineSibling = (start: Node | null, dir: "prev" | "next"): boolean => {
    let sib = start;
    while (sib) {
      if (sib.nodeType === Node.ELEMENT_NODE) {
        const el = sib as HTMLElement;
        if (el.tagName === "BR") return false;
        if (BLOCK_TAG_SET.has(el.tagName.toLowerCase())) return false;
        if (el.tagName === "IMG" || getTextWithoutArtifacts(el).length > 0) return true;
      } else if (sib.nodeType === Node.TEXT_NODE) {
        if (stripZeroWidth(sib.nodeValue || "").length > 0) return true;
      }
      sib = dir === "prev" ? sib.previousSibling : sib.nextSibling;
    }
    return false;
  };
  return (
    !hasVisibleLineSibling(inlineEl.previousSibling, "prev") &&
    !hasVisibleLineSibling(inlineEl.nextSibling, "next")
  );
}

/**
 * Handles Obsidian-style auto-pairing, overtyping closing delimiters, and selection wrapping
 * for `` ` ``, `*`, `_`, `~`, `=`, `(`, `)`, `[`, `]`, and `"`.
 */
export function handleMarkdownDelimiterKeyDown(editor: HTMLElement, key: string): boolean {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return false;
  const range = sel.getRangeAt(0);
  if (!editor.contains(range.startContainer)) return false;

  if (!range.collapsed) {
    if (["(", "[", '"', "`", "*", "_", "~", "="].includes(key)) {
      return wrapSelectionWithDelimiter(editor, key);
    }
    return false;
  }

  if (isInsideTag(range.startContainer, editor, ["pre"])) return false;

  // 1. Overtyping closing bracket/quote characters (`)`, `]`, `"`) outside inline `<code>` and syntax spans.
  if (
    CLOSING_PLAIN_PAIR_CHARS.has(key) &&
    range.startContainer.nodeType === Node.TEXT_NODE &&
    !isInsideTag(range.startContainer, editor, ["code"]) &&
    !isInsideMarkdownSyntax(range.startContainer, editor)
  ) {
    const tn = range.startContainer as Text;
    const val = tn.nodeValue || "";
    const off = range.startOffset;
    if (val[off] === key) {
      placeCaret(tn, off + 1);
      if (key === ")") {
        applyInlineMarkdownAtCaret(editor);
      }
      syncLiveMarkdownSyntax(editor);
      return true;
    }
  }

  // 2. Check if caret sits at the closing delimiter of an active inline mark.
  const overtype = getInlineAtCaretForOvertype(editor, range);
  if (overtype) {
    const { inlineEl, closeSpan, charIndexInClose } = overtype;
    const tag = inlineEl.tagName.toLowerCase();
    const rule = INLINE_LIVE_RULES[tag];
    const openSpan = getDirectSyntaxChild(inlineEl, "open");
    const activeDelimChar = openSpan?.textContent?.[0] || rule?.delimiter[0];
    if (rule && activeDelimChar === key) {
      const innerEmpty = getTextWithoutArtifacts(inlineEl).length === 0;

      if ((tag === "em" || tag === "i") && (key === "*" || key === "_") && innerEmpty) {
        const upgraded = upgradeInlineElementTag(inlineEl, "strong", `${key}${key}`);
        const anchor = Array.from(upgraded.childNodes).find(
          (n) => n.nodeType === Node.TEXT_NODE,
        ) as Text | undefined;
        if (anchor) {
          placeCaret(anchor, anchor.nodeValue?.length ?? 0);
        }
        syncLiveMarkdownSyntax(editor);
        return true;
      }

      if ((tag === "strong" || tag === "b") && (key === "*" || key === "_") && innerEmpty) {
        if (isOnEmptyLineForBlockTrigger(inlineEl, editor)) {
          const tn = document.createTextNode(`${key}${key}${key}`);
          inlineEl.replaceWith(tn);
          placeCaret(tn, 3);
          syncLiveMarkdownSyntax(editor);
          return true;
        }
      }

      if (tag === "code" && key === "`" && innerEmpty) {
        if (isOnEmptyLineForBlockTrigger(inlineEl, editor)) {
          const tn = document.createTextNode("``");
          inlineEl.replaceWith(tn);
          placeCaret(tn, 2);
          syncLiveMarkdownSyntax(editor);
          return true;
        }
      }

      if (charIndexInClose + 1 < rule.delimiter.length) {
        const closeTextNode = closeSpan.firstChild;
        if (closeTextNode) {
          placeCaret(closeTextNode, charIndexInClose + 1);
          return true;
        }
      }

      if (innerEmpty) {
        const parent = inlineEl.parentNode;
        const next = inlineEl.nextSibling;
        inlineEl.remove();
        if (parent) {
          if (next && next.nodeType === Node.TEXT_NODE) {
            placeCaret(next, 0);
          } else {
            const pBlock = parent instanceof HTMLElement ? parent : null;
            if (pBlock && !hasVisibleContent(pBlock)) {
              ensureElementHasBreakIfEmpty(pBlock);
              placeCaretAtStart(pBlock);
            } else {
              const fallback = document.createTextNode("\u200B");
              parent.insertBefore(fallback, next);
              placeCaret(fallback, 1);
            }
          }
        }
        syncLiveMarkdownSyntax(editor);
        return true;
      }

      stepOutAfterInline(editor, inlineEl);
      return true;
    }
  }

  if (isInsideTag(range.startContainer, editor, ["code"])) return false;
  if (isInsideMarkdownSyntax(range.startContainer, editor)) return false;

  const beforeInNode =
    range.startContainer.nodeType === Node.TEXT_NODE
      ? stripZeroWidth((range.startContainer.nodeValue || "").slice(0, range.startOffset))
      : "";

  // 3. Auto-pair `` ` `` -> `` `|` `` (skip 3rd backtick for fenced blocks & odd backtick closes).
  if (key === "`") {
    if (beforeInNode.endsWith("\\") || beforeInNode.endsWith("``")) return false;
    if (countUnpairedToken(beforeInNode, "`") % 2 === 1) {
      return false;
    }
    return insertActiveInlinePair(editor, range, "code", "`");
  }

  // 4. Auto-pair `*` -> `*|*`
  if (key === "*") {
    if (!isDelimiterOpenAllowed(beforeInNode)) return false;
    const starCount = countUnpairedToken(beforeInNode.replace(/\*\*/g, ""), "*");
    if (starCount % 2 === 1) return false;
    return insertActiveInlinePair(editor, range, "em", "*");
  }

  // 5. Auto-pair `~~` and `==` on the 2nd consecutive char when opening
  if ((key === "~" || key === "=") && range.startContainer.nodeType === Node.TEXT_NODE) {
    if (beforeInNode.endsWith(key)) {
      const prefixBeforeFirst = beforeInNode.slice(0, -1);
      if (prefixBeforeFirst.endsWith(key)) return false;
      if (!isDelimiterOpenAllowed(prefixBeforeFirst)) return false;

      const tn = range.startContainer as Text;
      const off = range.startOffset;
      const val = tn.nodeValue || "";
      let firstKeyIdx = off - 1;
      while (firstKeyIdx >= 0 && val[firstKeyIdx] === "\u200B") {
        firstKeyIdx -= 1;
      }
      if (firstKeyIdx < 0 || val[firstKeyIdx] !== key) return false;

      const tag = key === "~" ? "s" : "mark";
      const delim = `${key}${key}`;

      tn.nodeValue = val.slice(0, firstKeyIdx) + val.slice(off);
      const nextR = document.createRange();
      nextR.setStart(tn, firstKeyIdx);
      nextR.collapse(true);
      sel.removeAllRanges();
      sel.addRange(nextR);
      return insertActiveInlinePair(editor, nextR, tag, delim);
    }
    return false;
  }

  // 6. Auto-pair plain brackets/quotes `(`, `[`, `"`.
  const plainPair = COLLAPSED_PLAIN_PAIRS[key];
  if (plainPair) {
    if (key === '"') {
      if (!isDelimiterOpenAllowed(beforeInNode)) return false;
      if (countUnpairedToken(beforeInNode, '"') % 2 === 1) return false;
    } else if (key === "(" || key === "[") {
      const prevCh = beforeInNode.slice(-1);
      const allowParenAfterLinkLabel = key === "(" && prevCh === "]";
      if (!allowParenAfterLinkLabel && !isDelimiterOpenAllowed(beforeInNode)) return false;
    }

    const pairNode = document.createTextNode(`${plainPair[0]}${plainPair[1]}`);
    range.deleteContents();
    range.insertNode(pairNode);
    placeCaret(pairNode, 1);
    return true;
  }

  return false;
}

/**
 * Unwraps an empty auto-paired inline element (`*|*`, `**|**`, `~~|~~`, `==|==`) back into
 * plain delimiter text when Space is pressed immediately inside it.
 */
export function unwrapEmptyInlinePairOnSpace(editor: HTMLElement): boolean {
  const range = getCollapsedSelectionRange(editor);
  if (!range) return false;

  const overtype = getInlineAtCaretForOvertype(editor, range);
  if (!overtype) return false;

  const tag = overtype.inlineEl.tagName.toLowerCase();
  if (!["em", "strong", "s", "mark"].includes(tag)) return false;
  if (getTextWithoutArtifacts(overtype.inlineEl).length > 0) return false;

  const rule = INLINE_LIVE_RULES[tag];
  if (!rule) return false;

  const openText = getDirectSyntaxChild(overtype.inlineEl, "open")?.textContent || rule.delimiter;
  const tn = document.createTextNode(openText);
  overtype.inlineEl.replaceWith(tn);
  placeCaret(tn, openText.length);
  return true;
}

/**
 * Handles Backspace inside auto-paired plain delimiters (`()`, `[]`, `""`) and immediately after
 * an opening block/inline syntax marker (`### `, `> `, `- `, `**`, `` ` ``, etc.).
 */
export function handleMarkdownDelimiterBackspace(editor: HTMLElement): boolean {
  const range = getCollapsedSelectionRange(editor);
  if (!range) return false;
  if (isInsideTag(range.startContainer, editor, ["pre"])) return false;

  // 1. Inside an empty plain pair `(|)`, `[|]`, `"|"` -> delete both!
  if (range.startContainer.nodeType === Node.TEXT_NODE) {
    const tn = range.startContainer as Text;
    const val = tn.nodeValue || "";
    const off = range.startOffset;
    if (off > 0 && off < val.length) {
      const prevCh = val[off - 1];
      const nextCh = val[off];
      if (
        (prevCh === "(" && nextCh === ")") ||
        (prevCh === "[" && nextCh === "]") ||
        (prevCh === '"' && nextCh === '"')
      ) {
        tn.nodeValue = val.slice(0, off - 1) + val.slice(off + 1);
        placeCaret(tn, off - 1);
        return true;
      }
    }
  }

  // 2. Caret immediately after an inline mark (either in a `\u200B` exit anchor or at offset 0 of normal text) -> step into closing delimiter.
  if (range.startContainer.nodeType === Node.TEXT_NODE) {
    const tn = range.startContainer as Text;
    const val = tn.nodeValue || "";
    const off = range.startOffset;
    if (stripZeroWidth(val.slice(0, off)) === "") {
      const prev = getAdjacentContentSibling(tn, "prev", true);
      if (
        prev &&
        prev.nodeType === Node.ELEMENT_NODE &&
        INLINE_MARK_TAGS.has((prev as HTMLElement).tagName.toLowerCase())
      ) {
        const prevInline = prev as HTMLElement;
        if (stripZeroWidth(val) === "") {
          tn.remove();
        } else if (off > 0) {
          tn.nodeValue = val.slice(off);
        }
        activateInlineElement(prevInline, null);
        const closeSpan = getDirectSyntaxChild(prevInline, "close");
        const lastText = closeSpan ? getLastDescendantTextNode(closeSpan) : null;
        if (lastText && (lastText.nodeValue || "").length > 0) {
          const closeVal = lastText.nodeValue || "";
          lastText.nodeValue = closeVal.slice(0, -1);
          placeCaret(lastText, lastText.nodeValue.length);
          reconcileActiveMarkdownSyntax(editor);
          syncLiveMarkdownSyntax(editor);
          return true;
        }
        placeCaretAtEnd(prevInline);
        syncLiveMarkdownSyntax(editor);
        return false;
      }
    }
  }

  // 3. Inside an active inline mark.
  let activeInline: HTMLElement | null = null;
  let curr: Node | null = range.startContainer;
  while (curr && curr !== editor) {
    if (curr.nodeType === Node.ELEMENT_NODE) {
      const el = curr as HTMLElement;
      const tag = el.tagName.toLowerCase();
      if (BLOCK_TAG_SET.has(tag)) break;
      if (INLINE_MARK_TAGS.has(tag) && el.hasAttribute(MD_ACTIVE_ATTR)) {
        activeInline = el;
        break;
      }
    }
    curr = curr.parentNode;
  }

  if (activeInline) {
    const openSpan = getDirectSyntaxChild(activeInline, "open");
    const closeSpan = getDirectSyntaxChild(activeInline, "close");

    if (
      getTextWithoutArtifacts(activeInline).length === 0 &&
      !activeInline.querySelector("img") &&
      (!openSpan || !openSpan.contains(range.startContainer))
    ) {
      const parent = activeInline.parentNode;
      const prevSib = activeInline.previousSibling;
      const nextSib = activeInline.nextSibling;
      activeInline.remove();
      if (prevSib && prevSib.nodeType === Node.TEXT_NODE) {
        placeCaret(prevSib, prevSib.nodeValue?.length ?? 0);
      } else if (nextSib && nextSib.nodeType === Node.TEXT_NODE) {
        placeCaret(nextSib, 0);
      } else if (parent instanceof HTMLElement) {
        ensureElementHasBreakIfEmpty(parent);
        placeCaretAtStart(parent);
      }
      syncLiveMarkdownSyntax(editor);
      return true;
    }

    if (
      openSpan &&
      !openSpan.contains(range.startContainer) &&
      !closeSpan?.contains(range.startContainer)
    ) {
      const probe = document.createRange();
      probe.setStartAfter(openSpan);
      probe.setEnd(range.startContainer, range.startOffset);
      if (
        stripZeroWidth(probe.toString()).length === 0 &&
        !probe.cloneContents().querySelector("img, br")
      ) {
        const openTxt = openSpan.textContent || "";
        if (openTxt.length > 0) {
          openSpan.textContent = openTxt.slice(0, -1);
          reconcileActiveMarkdownSyntax(editor);
          syncLiveMarkdownSyntax(editor);
          return true;
        }
      }
    }
  }

  // 4. Block syntax prefix (`heading`, `blockquote`, non-empty `list`):
  //    caret immediately after `[data-md-syntax]` -> delete trailing space & unwrap to `<p>`.
  //    (Empty list items fall through to `applyMarkdownOnBackspace` for clean list exit/outdent.)
  const block = getClosestBlock(range.startContainer, editor);
  if (block && block.hasAttribute(MD_ACTIVE_ATTR)) {
    const spec = getBlockSyntaxSpec(block);
    if (spec && spec.kind !== "code") {
      if (spec.kind === "list" && !hasOwnInlineContent(block)) {
        return false;
      }
      const blockSpan = getDirectSyntaxChild(block, spec.kind);
      if (blockSpan && !blockSpan.contains(range.startContainer)) {
        const probe = document.createRange();
        probe.setStartAfter(blockSpan);
        probe.setEnd(range.startContainer, range.startOffset);
        if (
          stripZeroWidth(probe.toString()).length === 0 &&
          !probe.cloneContents().querySelector("img, br")
        ) {
          const spanText = (blockSpan.textContent || "").replace(/\u00A0/g, " ");
          if (spanText.endsWith(" ")) {
            blockSpan.textContent = spanText.slice(0, -1);
            if (blockSpan.firstChild) {
              placeCaret(blockSpan.firstChild, blockSpan.textContent.length);
            }
            reconcileActiveMarkdownSyntax(editor);
            syncLiveMarkdownSyntax(editor);
            return true;
          }
        }
      }
    }
  }

  // 5. Remove invisible standalone `\u200B` anchors (e.g. from `moveCaretBeforeInline`) at any offset
  //    (0 or 1) so Backspace acts directly on the preceding `<br>` or block boundary in one keypress.
  if (range.startContainer.nodeType === Node.TEXT_NODE) {
    const tn = range.startContainer as Text;
    const val = tn.nodeValue || "";
    const prevNode = tn.previousSibling;
    const isAfterSyntax = prevNode instanceof HTMLElement && prevNode.hasAttribute(MD_SYNTAX_ATTR);
    if (val.length > 0 && stripZeroWidth(val) === "" && !isAfterSyntax) {
      const parent = tn.parentNode;
      if (parent) {
        const idx = Array.prototype.indexOf.call(parent.childNodes, tn);
        tn.remove();
        if (prevNode && prevNode.nodeType === Node.TEXT_NODE) {
          placeCaret(prevNode, prevNode.nodeValue?.length ?? 0);
        } else {
          placeCaret(parent, Math.max(0, idx));
        }
      }
    }
  }

  return false;
}

export function toggleInlineWrapperCommand(
  editor: HTMLElement,
  tagName: "code" | "mark" | "s",
): boolean {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return false;
  let range = sel.getRangeAt(0);
  if (!editor.contains(range.commonAncestorContainer)) return false;
  if (isInsideTag(range.commonAncestorContainer, editor, ["pre"])) return false;

  if (tagName === "s") {
    stripSyntaxBeforeExecCommand(editor);
    document.execCommand("strikeThrough", false);
    syncLiveMarkdownSyntax(editor);
    return true;
  }

  const existing = isInsideTag(range.commonAncestorContainer, editor, [tagName]);
  if (existing && existing.parentNode) {
    existing.querySelectorAll(`:scope > [${MD_SYNTAX_ATTR}]`).forEach((s) => s.remove());
    const parent = existing.parentNode;
    const movedNodes = Array.from(existing.childNodes);
    for (const child of movedNodes) {
      parent.insertBefore(child, existing);
    }
    existing.remove();
    if (movedNodes.length > 0) {
      const nextRange = document.createRange();
      nextRange.setStartBefore(movedNodes[0]!);
      nextRange.setEndAfter(movedNodes[movedNodes.length - 1]!);
      sel.removeAllRanges();
      sel.addRange(nextRange);
    }
    syncLiveMarkdownSyntax(editor);
    return true;
  }

  if (range.collapsed) return false;
  if (
    getClosestBlock(range.startContainer, editor) !== getClosestBlock(range.endContainer, editor)
  ) {
    return false;
  }

  stripSyntaxBeforeExecCommand(editor);
  if (sel.rangeCount === 0) return false;
  range = sel.getRangeAt(0);
  if (range.collapsed) return false;

  const cleanText = getTextWithoutArtifacts(range.cloneContents());
  if (!cleanText) return false;

  const el = document.createElement(tagName);
  if (tagName === "code") {
    el.textContent = cleanText;
    range.deleteContents();
    range.insertNode(el);
  } else {
    el.appendChild(range.extractContents());
    range.insertNode(el);
  }
  const nextRange = document.createRange();
  nextRange.selectNodeContents(el);
  sel.removeAllRanges();
  sel.addRange(nextRange);
  syncLiveMarkdownSyntax(editor);
  return true;
}

/**
 * Cleans live syntax markers right before calling `document.execCommand` (toolbar Bold/Italic/etc.)
 * so browser commands wrap content without cloning or styling syntax delimiter spans.
 */
export function stripSyntaxBeforeExecCommand(editor: HTMLElement): void {
  const bookmark = getCaretBookmark(editor);
  const actives = Array.from(
    editor.querySelectorAll(`[${MD_ACTIVE_ATTR}="true"]`),
  ) as HTMLElement[];
  for (let i = actives.length - 1; i >= 0; i -= 1) {
    deactivateElement(editor, actives[i]!);
  }
  if (bookmark) {
    restoreCaretBookmark(editor, bookmark);
  }
}

export function wrapSelectionAsLink(editor: HTMLElement, rawUrl: string): boolean {
  const safeHref = sanitizeHttpUrl(rawUrl);
  if (!safeHref) return false;
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return false;
  let range = sel.getRangeAt(0);
  if (range.collapsed || !editor.contains(range.commonAncestorContainer)) return false;
  if (isInsideTag(range.commonAncestorContainer, editor, ["pre"])) return false;
  if (
    getClosestBlock(range.startContainer, editor) !== getClosestBlock(range.endContainer, editor)
  ) {
    return false;
  }

  stripSyntaxBeforeExecCommand(editor);
  if (sel.rangeCount === 0) return false;
  range = sel.getRangeAt(0);
  if (range.collapsed) return false;

  const label = getTextWithoutArtifacts(range.cloneContents()).trim();
  if (!label) return false;

  const a = document.createElement("a");
  a.href = safeHref;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  a.textContent = label;

  range.deleteContents();
  range.insertNode(a);
  const anchor = document.createTextNode("\u200B");
  a.parentNode?.insertBefore(anchor, a.nextSibling);
  placeCaret(anchor, 1);
  syncLiveMarkdownSyntax(editor);
  return true;
}

function isInlineContentEdge(
  inlineEl: HTMLElement,
  range: Range,
  edge: "start" | "end",
  options?: { allowBeforeClose?: boolean },
): boolean {
  const openSpan = getDirectSyntaxChild(inlineEl, "open");
  const closeSpan = getDirectSyntaxChild(inlineEl, "close");

  if (edge === "end") {
    if (closeSpan?.contains(range.startContainer)) {
      const tailProbe = document.createRange();
      tailProbe.setStart(range.startContainer, range.startOffset);
      tailProbe.setEnd(closeSpan, closeSpan.childNodes.length);
      return stripZeroWidth(tailProbe.toString()).length === 0;
    }
    if (closeSpan && !options?.allowBeforeClose) {
      return false;
    }
    const probe = document.createRange();
    probe.setStart(range.startContainer, range.startOffset);
    if (closeSpan) {
      probe.setEndBefore(closeSpan);
    } else {
      probe.setEnd(inlineEl, inlineEl.childNodes.length);
    }
    if (stripZeroWidth(probe.toString()).length > 0) return false;
    return !probe.cloneContents().querySelector("img, br");
  }

  if (openSpan?.contains(range.startContainer)) {
    const headProbe = document.createRange();
    headProbe.setStart(openSpan, 0);
    headProbe.setEnd(range.startContainer, range.startOffset);
    return stripZeroWidth(headProbe.toString()).length === 0;
  }
  if (openSpan && !options?.allowBeforeClose) {
    return false;
  }

  const probe = document.createRange();
  if (openSpan) {
    probe.setStartAfter(openSpan);
  } else {
    probe.setStart(inlineEl, 0);
  }
  probe.setEnd(range.startContainer, range.startOffset);
  if (stripZeroWidth(probe.toString()).length > 0) return false;
  return !probe.cloneContents().querySelector("img, br");
}

function findOuterInlineAtEdge(
  editor: HTMLElement,
  range: Range,
  edge: "start" | "end",
  options?: { allowBeforeClose?: boolean },
): HTMLElement | null {
  if (isInsideTag(range.startContainer, editor, ["pre"])) return null;

  let outer: HTMLElement | null = null;
  let curr: Node | null = range.startContainer;
  while (curr && curr !== editor) {
    if (curr.nodeType === Node.ELEMENT_NODE) {
      const el = curr as HTMLElement;
      const tag = el.tagName.toLowerCase();
      if (BLOCK_TAG_SET.has(tag)) break;
      if (INLINE_MARK_TAGS.has(tag)) {
        if (!isInlineContentEdge(el, range, edge, options)) break;
        outer = el;
      }
    }
    curr = curr.parentNode;
  }
  return outer;
}

function getAdjacentContentSibling(
  node: Node,
  direction: "prev" | "next",
  skipZeroWidth = false,
): Node | null {
  let curr = direction === "next" ? node.nextSibling : node.previousSibling;
  while (curr && curr.nodeType === Node.TEXT_NODE) {
    const val = curr.nodeValue || "";
    const empty = skipZeroWidth ? stripZeroWidth(val).length === 0 : val.length === 0;
    if (!empty) break;
    curr = direction === "next" ? curr.nextSibling : curr.previousSibling;
  }
  return curr;
}

function stepByVisibleChar(text: string, start: number, direction: "left" | "right"): number {
  let idx = start;
  if (direction === "right") {
    while (idx < text.length && text[idx] === "\u200B") idx += 1;
    if (idx < text.length) idx += 1;
    while (idx < text.length && text[idx] === "\u200B") idx += 1;
    return idx;
  }
  while (idx > 0 && text[idx - 1] === "\u200B") idx -= 1;
  if (idx > 0) idx -= 1;
  while (idx > 0 && text[idx - 1] === "\u200B") idx -= 1;
  return idx;
}

function moveCaretAfterInline(inlineEl: HTMLElement): boolean {
  const parent = inlineEl.parentNode;
  if (!parent) return false;
  const next = getAdjacentContentSibling(inlineEl, "next");
  if (next && next.nodeType === Node.TEXT_NODE) {
    const tn = next as Text;
    const val = tn.nodeValue || "";
    if (val.startsWith("\u200B")) {
      placeCaret(tn, 1);
      return true;
    }
    if (val.length > 0) {
      placeCaret(tn, 0);
      return true;
    }
  }
  if (
    next &&
    next.nodeType === Node.ELEMENT_NODE &&
    (next as HTMLElement).getAttribute(MD_SYNTAX_ATTR) === "close" &&
    placeCaretAtLogicalOffset(next, 0)
  ) {
    return true;
  }
  const anchor = document.createTextNode("\u200B");
  parent.insertBefore(anchor, inlineEl.nextSibling);
  placeCaret(anchor, 1);
  return true;
}

function moveCaretBeforeInline(inlineEl: HTMLElement): boolean {
  const parent = inlineEl.parentNode;
  if (!parent) return false;
  const prev = getAdjacentContentSibling(inlineEl, "prev");

  if (prev && prev.nodeType === Node.TEXT_NODE) {
    const tn = prev as Text;
    const val = tn.nodeValue || "";
    if (val.endsWith("\u200B")) {
      placeCaret(tn, val.length - 1);
      return true;
    }
    if (val.length > 0) {
      placeCaret(tn, val.length);
      return true;
    }
  }
  if (
    prev &&
    prev.nodeType === Node.ELEMENT_NODE &&
    (prev as HTMLElement).getAttribute(MD_SYNTAX_ATTR) === "open" &&
    placeCaretAtLogicalOffset(prev, getLogicalTextLength(prev))
  ) {
    return true;
  }

  const anchor = document.createTextNode("\u200B");
  parent.insertBefore(anchor, inlineEl);
  placeCaret(anchor, 0);
  return true;
}

function placeCaretAtContentStartAfterOpen(
  inlineEl: HTMLElement,
  openSpan: HTMLElement | null,
): void {
  const firstContent = openSpan ? getAdjacentContentSibling(openSpan, "next") : inlineEl.firstChild;
  if (
    firstContent &&
    firstContent.nodeType === Node.ELEMENT_NODE &&
    INLINE_MARK_TAGS.has((firstContent as HTMLElement).tagName.toLowerCase()) &&
    openSpan &&
    placeCaretAtLogicalOffset(openSpan, getLogicalTextLength(openSpan))
  ) {
    return;
  }
  placeCaretAtStart(inlineEl);
}

function placeCaretAtContentEndBeforeClose(
  inlineEl: HTMLElement,
  closeSpan: HTMLElement | null,
): void {
  const prevContent = closeSpan ? getAdjacentContentSibling(closeSpan, "prev") : inlineEl.lastChild;
  const openSpan = getDirectSyntaxChild(inlineEl, "open");
  if (
    closeSpan &&
    (!prevContent ||
      prevContent === openSpan ||
      (prevContent.nodeType === Node.ELEMENT_NODE &&
        INLINE_MARK_TAGS.has((prevContent as HTMLElement).tagName.toLowerCase()))) &&
    placeCaretAtLogicalOffset(closeSpan, 0)
  ) {
    return;
  }
  placeCaretAtEnd(inlineEl);
}

function stepThroughEdgeAndExit(
  editor: HTMLElement,
  inlineEl: HTMLElement,
  side: "left" | "right",
  span: HTMLElement | null,
): void {
  const spanLen = span ? getLogicalTextLength(span) : 0;
  if (span && spanLen > 1) {
    placeCaretAtLogicalOffset(span, side === "right" ? 1 : spanLen - 1);
    return;
  }
  if (side === "right") {
    moveCaretAfterInline(inlineEl);
  } else {
    moveCaretBeforeInline(inlineEl);
  }
  syncLiveMarkdownSyntax(editor);
}

function enterInlineAtEdge(
  editor: HTMLElement,
  inlineEl: HTMLElement,
  side: "left" | "right",
): void {
  activateInlineElement(inlineEl, null);
  if (side === "left") {
    const openSpan = getDirectSyntaxChild(inlineEl, "open");
    const openLen = openSpan ? getLogicalTextLength(openSpan) : 0;
    if (openSpan && openLen > 1) {
      placeCaretAtLogicalOffset(openSpan, 1);
    } else {
      placeCaretAtContentStartAfterOpen(inlineEl, openSpan);
    }
  } else {
    const closeSpan = getDirectSyntaxChild(inlineEl, "close");
    const closeLen = closeSpan ? getLogicalTextLength(closeSpan) : 0;
    if (closeSpan && closeLen > 1) {
      placeCaretAtLogicalOffset(closeSpan, closeLen - 1);
    } else {
      placeCaretAtContentEndBeforeClose(inlineEl, closeSpan);
    }
  }
  syncLiveMarkdownSyntax(editor);
}

function stepAcrossSyntaxEdgeToContent(
  editor: HTMLElement,
  inlineEl: HTMLElement,
  span: HTMLElement,
  fallbackSpan: HTMLElement | null,
  direction: "left" | "right",
): boolean {
  const sibling = getAdjacentContentSibling(span, direction === "right" ? "next" : "prev");
  if (
    sibling &&
    sibling.nodeType === Node.ELEMENT_NODE &&
    INLINE_MARK_TAGS.has((sibling as HTMLElement).tagName.toLowerCase())
  ) {
    enterInlineAtEdge(editor, sibling as HTMLElement, direction === "right" ? "left" : "right");
    return true;
  }
  if (sibling && sibling.nodeType === Node.TEXT_NODE) {
    const tv = sibling.nodeValue || "";
    if (stripZeroWidth(tv).length > 0) {
      const targetOffset =
        direction === "right"
          ? stepByVisibleChar(tv, 0, "right")
          : stepByVisibleChar(tv, tv.length, "left");
      placeCaret(sibling, targetOffset);
      return true;
    }
  }
  stepThroughEdgeAndExit(editor, inlineEl, direction, fallbackSpan);
  return true;
}

function resolveArrowInsideInline(
  editor: HTMLElement,
  range: Range,
  logicalForward: boolean,
): boolean {
  let curr: Node | null = range.startContainer;
  while (curr && curr !== editor) {
    if (curr.nodeType !== Node.ELEMENT_NODE) {
      curr = curr.parentNode;
      continue;
    }
    const el = curr as HTMLElement;
    const tag = el.tagName.toLowerCase();
    if (BLOCK_TAG_SET.has(tag)) break;
    if (!INLINE_MARK_TAGS.has(tag)) {
      curr = curr.parentNode;
      continue;
    }

    const openSpan = getDirectSyntaxChild(el, "open");
    const closeSpan = getDirectSyntaxChild(el, "close");

    if (logicalForward) {
      if (closeSpan?.contains(range.startContainer)) {
        const closeLen = getLogicalTextLength(closeSpan);
        const pos = getLogicalCaretOffsetInNode(closeSpan, range.startContainer, range.startOffset);
        if (pos + 1 < closeLen) {
          placeCaretAtLogicalOffset(closeSpan, pos + 1);
          return true;
        }
        moveCaretAfterInline(el);
        syncLiveMarkdownSyntax(editor);
        return true;
      }

      if (openSpan?.contains(range.startContainer)) {
        const openLen = getLogicalTextLength(openSpan);
        const pos = getLogicalCaretOffsetInNode(openSpan, range.startContainer, range.startOffset);
        if (pos + 1 < openLen) {
          placeCaretAtLogicalOffset(openSpan, pos + 1);
          return true;
        }
        if (pos < openLen) {
          placeCaretAtContentStartAfterOpen(el, openSpan);
          return true;
        }
        return stepAcrossSyntaxEdgeToContent(editor, el, openSpan, closeSpan, "right");
      }

      if (isInlineContentEdge(el, range, "end", { allowBeforeClose: true })) {
        stepThroughEdgeAndExit(editor, el, "right", closeSpan);
        return true;
      }
      return false;
    }

    if (openSpan?.contains(range.startContainer)) {
      const pos = getLogicalCaretOffsetInNode(openSpan, range.startContainer, range.startOffset);
      if (pos > 1) {
        placeCaretAtLogicalOffset(openSpan, pos - 1);
        return true;
      }
      moveCaretBeforeInline(el);
      syncLiveMarkdownSyntax(editor);
      return true;
    }

    if (closeSpan?.contains(range.startContainer)) {
      const pos = getLogicalCaretOffsetInNode(closeSpan, range.startContainer, range.startOffset);
      if (pos > 1) {
        placeCaretAtLogicalOffset(closeSpan, pos - 1);
        return true;
      }
      if (pos === 1) {
        placeCaretAtContentEndBeforeClose(el, closeSpan);
        return true;
      }
      return stepAcrossSyntaxEdgeToContent(editor, el, closeSpan, openSpan, "left");
    }

    if (isInlineContentEdge(el, range, "start", { allowBeforeClose: true })) {
      stepThroughEdgeAndExit(editor, el, "left", openSpan);
      return true;
    }
    return false;
  }
  return false;
}

/**
 * Obsidian-style inline formatting navigation:
 * - ArrowRight / ArrowLeft steps character-by-character through revealed syntax delimiters (`==`, `**`, `*`, `~~`, `` ` ``, `[text](url)`), hiding markers immediately once exited.
 * - Respects RTL block direction (swapping visual left/right to logical forward/backward while keeping isolated LTR `<code>` intuitive).
 */
export function resolveInlineBoundaryOnArrow(
  editor: HTMLElement,
  key: "ArrowLeft" | "ArrowRight",
): boolean {
  const range = getCollapsedSelectionRange(editor);
  if (!range) return false;
  if (isInsideTag(range.startContainer, editor, ["pre"])) return false;

  const block = getClosestBlock(range.startContainer, editor);
  const insideInlineCode = Boolean(isInsideTag(range.startContainer, editor, ["code"]));
  const isRtl = !insideInlineCode && isBlockVisuallyRtl(block, editor);
  const isRight = isRtl ? key === "ArrowLeft" : key === "ArrowRight";

  if (resolveArrowInsideInline(editor, range, isRight)) {
    return true;
  }

  const node = range.startContainer;
  const offset = range.startOffset;

  if (node.nodeType === Node.TEXT_NODE) {
    const tn = node as Text;
    const val = tn.nodeValue || "";
    let scan = offset;
    if (isRight) {
      while (scan < val.length && val[scan] === "\u200B") scan += 1;
      if (scan === val.length) {
        const next = getAdjacentContentSibling(tn, "next", true);
        if (
          next &&
          next.nodeType === Node.ELEMENT_NODE &&
          INLINE_MARK_TAGS.has((next as HTMLElement).tagName.toLowerCase())
        ) {
          enterInlineAtEdge(editor, next as HTMLElement, "left");
          return true;
        }
        if (scan > offset && next && next.nodeType === Node.TEXT_NODE) {
          const nextVal = next.nodeValue || "";
          if (stripZeroWidth(nextVal).length > 0) {
            placeCaret(next, stepByVisibleChar(nextVal, 0, "right"));
            return true;
          }
        }
        return false;
      }
      if (scan > offset) {
        placeCaret(tn, stepByVisibleChar(val, scan, "right"));
        return true;
      }
      return false;
    }

    while (scan > 0 && val[scan - 1] === "\u200B") scan -= 1;
    if (scan === 0) {
      const prev = getAdjacentContentSibling(tn, "prev", true);
      if (
        prev &&
        prev.nodeType === Node.ELEMENT_NODE &&
        INLINE_MARK_TAGS.has((prev as HTMLElement).tagName.toLowerCase())
      ) {
        enterInlineAtEdge(editor, prev as HTMLElement, "right");
        return true;
      }
      if (scan < offset && prev && prev.nodeType === Node.TEXT_NODE) {
        const prevVal = prev.nodeValue || "";
        if (stripZeroWidth(prevVal).length > 0) {
          placeCaret(prev, stepByVisibleChar(prevVal, prevVal.length, "left"));
          return true;
        }
      }
      return false;
    }
    if (scan < offset) {
      placeCaret(tn, stepByVisibleChar(val, scan, "left"));
      return true;
    }
    return false;
  }

  if (node.nodeType === Node.ELEMENT_NODE) {
    const step = isRight ? 1 : -1;
    for (
      let idx = isRight ? offset : offset - 1;
      idx >= 0 && idx < node.childNodes.length;
      idx += step
    ) {
      const child = node.childNodes[idx];
      if (
        child &&
        child.nodeType === Node.TEXT_NODE &&
        stripZeroWidth(child.nodeValue || "") === ""
      ) {
        continue;
      }
      if (
        child &&
        child.nodeType === Node.ELEMENT_NODE &&
        INLINE_MARK_TAGS.has((child as HTMLElement).tagName.toLowerCase())
      ) {
        enterInlineAtEdge(editor, child as HTMLElement, isRight ? "left" : "right");
        return true;
      }
      break;
    }
  }

  return false;
}

export function exitInlineMarkOnClick(editor: HTMLElement, clientX: number): boolean {
  const range = getCollapsedSelectionRange(editor);
  if (!range) return false;
  if (isInsideTag(range.startContainer, editor, ["pre"])) return false;

  const outerLeft = findOuterInlineAtEdge(editor, range, "start", { allowBeforeClose: true });
  if (outerLeft) {
    const block = getClosestBlock(outerLeft, editor);
    let atLineStart = !block;
    if (block) {
      let lastBrBefore: HTMLBRElement | null = null;
      const beforeInline = document.createRange();
      beforeInline.setStartBefore(outerLeft);
      beforeInline.collapse(true);
      for (const br of Array.from(block.querySelectorAll("br"))) {
        const afterBr = document.createRange();
        afterBr.setStartAfter(br);
        afterBr.collapse(true);
        try {
          if (afterBr.compareBoundaryPoints(Range.START_TO_START, beforeInline) <= 0) {
            lastBrBefore = br;
          }
        } catch {
          // ignore cross-tree boundary comparison
        }
      }
      const lineHeadRange = document.createRange();
      if (lastBrBefore) {
        lineHeadRange.setStartAfter(lastBrBefore);
      } else {
        lineHeadRange.setStart(block, 0);
      }
      lineHeadRange.setEndBefore(outerLeft);
      atLineStart =
        stripZeroWidth(lineHeadRange.toString()).length === 0 &&
        !lineHeadRange.cloneContents().querySelector("img");
    }
    if (atLineStart) {
      const rect = outerLeft.getBoundingClientRect();
      const isRtl = isBlockVisuallyRtl(block, editor);
      const outsideStart = rect.width > 0 && (isRtl ? clientX >= rect.right : clientX <= rect.left);
      if (outsideStart) {
        const moved = moveCaretBeforeInline(outerLeft);
        if (moved) syncLiveMarkdownSyntax(editor);
        return moved;
      }
    }
  }

  const outerRight = findOuterInlineAtEdge(editor, range, "end", { allowBeforeClose: true });
  if (!outerRight) return false;

  const block = getClosestBlock(outerRight, editor);
  if (block) {
    const tailRange = document.createRange();
    tailRange.setStartAfter(outerRight);
    tailRange.setEnd(block, block.childNodes.length);
    if (stripZeroWidth(tailRange.toString()).length > 0) {
      return false;
    }
  }

  const rect = outerRight.getBoundingClientRect();
  const isRtl = isBlockVisuallyRtl(block, editor);
  const outsideEnd = rect.width > 0 && (isRtl ? clientX < rect.left - 1 : clientX > rect.right + 1);
  if (outsideEnd) {
    const moved = moveCaretAfterInline(outerRight);
    if (moved) syncLiveMarkdownSyntax(editor);
    return moved;
  }
  return false;
}
