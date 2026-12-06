import {
  BLOCK_TAG_SET,
  HEADING_TAG_SET,
  HR_LINE_REGEX,
  MD_ACTIVE_ATTR,
  MD_HR_SYNTAX_ATTR,
  MD_SYNTAX_ATTR,
  MD_URL_ATTR,
  cleanTrailingEmptyNodes,
  ensureElementHasBreakIfEmpty,
  getCaretBookmark,
  getClosestBlock,
  getCollapsedSelectionRange,
  getEditableScope,
  getFirstEditableTarget,
  getLogicalCaretOffsetInNode,
  getTaskContentSpan,
  getTextWithoutArtifacts,
  hasOwnInlineContent,
  hasVisibleContent,
  isCaretAtBlockBoundaryEnd,
  isCaretAtBlockBoundaryStart,
  isCaretAtEndOfScope,
  isCaretAtStartOfScope,
  isEmptyTextBlockElement,
  isInsideMarkdownSyntax,
  isInsideTag,
  normalizeEmptyBreak,
  placeCaret,
  placeCaretAtEnd,
  placeCaretAtLogicalOffset,
  placeCaretAtStart,
  resolveFocusTarget,
  restoreCaretBookmark,
  sanitizeHttpUrl,
  stripZeroWidth,
  syncCodeBlockEol,
} from "./note-dom";
import { syncLiveMarkdownSyntax, unwrapBlockSyntaxToParagraph } from "./note-live-preview";
import {
  applyLiMarkerAttrs,
  createListItemWithContent,
  createTaskListItem,
  getDirectSyntaxChild,
  getLiBulletMarker,
  getLiDelimMarker,
  mergeListWithAdjacentSiblings,
  splitListAroundItem,
  toggleTaskCheckboxElement,
} from "./note-specs";

function getPreviousBrBeforeCaret(container: HTMLElement, caretRange: Range): HTMLElement | null {
  const brs = Array.from(container.querySelectorAll("br"));
  let lastBrBefore: HTMLElement | null = null;
  for (const br of brs) {
    if (br.closest("pre")) continue;
    const brRange = document.createRange();
    brRange.setStartAfter(br);
    brRange.collapse(true);
    try {
      if (brRange.compareBoundaryPoints(Range.START_TO_START, caretRange) <= 0) {
        lastBrBefore = br;
      }
    } catch {
      // ignore cross-tree comparison errors
    }
  }
  return lastBrBefore;
}

function isDirectInlineNode(node: Node): boolean {
  return (
    node.nodeType === Node.TEXT_NODE ||
    (node.nodeType === Node.ELEMENT_NODE &&
      !BLOCK_TAG_SET.has((node as HTMLElement).tagName.toLowerCase()) &&
      !["ul", "ol", "hr", "table"].includes((node as HTMLElement).tagName.toLowerCase()))
  );
}

function wrapInlineRunAroundNode(
  editor: HTMLElement,
  seed: Node,
): { p: HTMLParagraphElement; nodes: Node[] } | null {
  if (!isDirectInlineNode(seed)) return null;

  const inlineRun: Node[] = [seed];
  let prev = seed.previousSibling;
  while (prev && isDirectInlineNode(prev)) {
    inlineRun.unshift(prev);
    prev = prev.previousSibling;
  }
  let next = seed.nextSibling;
  while (next && isDirectInlineNode(next)) {
    inlineRun.push(next);
    next = next.nextSibling;
  }

  const p = document.createElement("p");
  editor.insertBefore(p, inlineRun[0]!);
  for (const node of inlineRun) {
    p.appendChild(node);
  }
  return { p, nodes: inlineRun };
}

function findBlockOrWrapInlineRun(editor: HTMLElement, range: Range): HTMLElement | null {
  const block = getClosestBlock(range.startContainer, editor);
  if (block && editor.contains(block)) {
    return block;
  }

  const container = range.startContainer;
  const offset = range.startOffset;

  if (container === editor) {
    const childAtBefore = offset > 0 ? editor.childNodes[offset - 1] : editor.childNodes[0];
    if (childAtBefore) {
      if (childAtBefore.nodeType === Node.ELEMENT_NODE) {
        const el = childAtBefore as HTMLElement;
        if (BLOCK_TAG_SET.has(el.tagName.toLowerCase())) {
          placeCaretAtEnd(el);
          return el;
        }
      }
      const wrapped = wrapInlineRunAroundNode(editor, childAtBefore);
      if (wrapped) {
        const caretChildIdx =
          offset === 0 ? 0 : Math.max(0, wrapped.nodes.indexOf(childAtBefore) + 1);
        placeCaret(wrapped.p, caretChildIdx);
        return wrapped.p;
      }
    }
    return null;
  }

  let directChild: Node | null = container;
  while (directChild && directChild.parentNode !== editor) {
    directChild = directChild.parentNode;
  }
  if (!directChild || directChild === editor) return null;

  const wrapped = wrapInlineRunAroundNode(editor, directChild);
  if (!wrapped) return null;
  placeCaret(container, offset);
  return wrapped.p;
}

interface LineBlockContext {
  block: HTMLElement;
  editableScope: HTMLElement;
  prevBr: HTMLElement | null;
  lineBeforeText: string;
  extractTriggerAndSplitLine: () => DocumentFragment;
}

function getLineContextAtCaret(editor: HTMLElement, initialRange: Range): LineBlockContext | null {
  const block = findBlockOrWrapInlineRun(editor, initialRange);
  if (!block || !editor.contains(block)) return null;

  const sel = window.getSelection();
  const range =
    sel && sel.rangeCount > 0 && editor.contains(sel.getRangeAt(0).startContainer)
      ? sel.getRangeAt(0)
      : initialRange;

  const editableScope = getEditableScope(block);

  if (!editableScope.contains(range.startContainer)) return null;

  const prevBr = getPreviousBrBeforeCaret(editableScope, range);
  const prefixRange = document.createRange();
  if (prevBr && editableScope.contains(prevBr)) {
    prefixRange.setStartAfter(prevBr);
  } else {
    prefixRange.setStart(editableScope, 0);
  }
  prefixRange.setEnd(range.startContainer, range.startOffset);

  const rawFragment = prefixRange.cloneContents();
  const lineBeforeText = getTextWithoutArtifacts(rawFragment);

  const extractTriggerAndSplitLine = (): DocumentFragment => {
    prefixRange.deleteContents();

    const afterRange = document.createRange();
    if (prevBr && editableScope.contains(prevBr)) {
      afterRange.setStartAfter(prevBr);
    } else {
      afterRange.setStart(editableScope, 0);
    }
    const nextBr = Array.from(editableScope.querySelectorAll("br")).find((br) => {
      if (br === prevBr) return false;
      const r = document.createRange();
      r.setStartBefore(br);
      r.collapse(true);
      try {
        return afterRange.compareBoundaryPoints(Range.START_TO_START, r) <= 0;
      } catch {
        return false;
      }
    });

    if (prevBr && editableScope.contains(prevBr)) {
      const tailFromPrevRange = document.createRange();
      tailFromPrevRange.setStartAfter(prevBr);
      tailFromPrevRange.setEnd(editableScope, editableScope.childNodes.length);
      const restOfBlockFrag = tailFromPrevRange.extractContents();
      prevBr.remove();

      const tempContainer = document.createElement("div");
      tempContainer.appendChild(restOfBlockFrag);

      const secondBr = tempContainer.querySelector("br");
      let currentLineFrag: DocumentFragment;
      if (secondBr) {
        const currentRange = document.createRange();
        currentRange.setStart(tempContainer, 0);
        currentRange.setEndBefore(secondBr);
        currentLineFrag = currentRange.extractContents();
        secondBr.remove();

        const hasTailNodes = Array.from(tempContainer.childNodes).some(
          (n) => n.nodeType !== Node.TEXT_NODE || (n.nodeValue || "").trim().length > 0,
        );
        if (hasTailNodes) {
          const tailBlock = document.createElement("p");
          while (tempContainer.firstChild) {
            tailBlock.appendChild(tempContainer.firstChild);
          }
          ensureElementHasBreakIfEmpty(tailBlock);
          block.parentNode?.insertBefore(tailBlock, block.nextSibling);
        }
      } else {
        currentLineFrag = document.createDocumentFragment();
        while (tempContainer.firstChild) {
          currentLineFrag.appendChild(tempContainer.firstChild);
        }
      }

      const splitBlock = document.createElement("p");
      splitBlock.appendChild(currentLineFrag);
      block.parentNode?.insertBefore(splitBlock, block.nextSibling);
      ensureElementHasBreakIfEmpty(block);

      splitBlock.setAttribute("data-split-target", "true");
      const frag = document.createDocumentFragment();
      while (splitBlock.firstChild) {
        frag.appendChild(splitBlock.firstChild);
      }
      return frag;
    }

    if (nextBr) {
      const restRange = document.createRange();
      restRange.setStartAfter(nextBr);
      restRange.setEnd(editableScope, editableScope.childNodes.length);
      const afterLines = restRange.extractContents();
      const hadMoreNodes = Array.from(afterLines.childNodes).some(
        (n) => n.nodeType !== Node.TEXT_NODE || (n.nodeValue || "").trim().length > 0,
      );
      if (hadMoreNodes) {
        nextBr.remove();
        const tailBlock = document.createElement("p");
        tailBlock.appendChild(afterLines);
        ensureElementHasBreakIfEmpty(tailBlock);
        block.parentNode?.insertBefore(tailBlock, block.nextSibling);
      }
    }

    const frag = document.createDocumentFragment();
    while (editableScope.firstChild) {
      frag.appendChild(editableScope.firstChild);
    }
    return frag;
  };

  return {
    block,
    editableScope,
    prevBr,
    lineBeforeText,
    extractTriggerAndSplitLine,
  };
}

function resolveReplacementTarget(editor: HTMLElement, originalBlock: HTMLElement): HTMLElement {
  const splitTarget = editor.querySelector('[data-split-target="true"]') as HTMLElement | null;
  if (splitTarget) {
    splitTarget.removeAttribute("data-split-target");
    return splitTarget;
  }
  return originalBlock;
}

function insertBlockReplacement(
  editor: HTMLElement,
  target: HTMLElement,
  replacement: HTMLElement,
  focusTarget?: HTMLElement,
): void {
  const parent = target.parentNode || editor;
  if (parent.contains(target)) {
    parent.replaceChild(replacement, target);
  } else {
    editor.appendChild(replacement);
  }
  if (replacement.tagName === "UL" || replacement.tagName === "OL") {
    mergeListWithAdjacentSiblings(replacement as HTMLUListElement | HTMLOListElement);
  }
  placeCaretAtStart(focusTarget || replacement);
  syncLiveMarkdownSyntax(editor);
}

function tryAutoLinkBareUrlBeforeCaret(range: Range, insertSpaceAfter: boolean): boolean {
  const node = range.startContainer;
  if (node.nodeType !== Node.TEXT_NODE) return false;
  const textNode = node as Text;
  const val = textNode.nodeValue || "";
  const offset = range.startOffset;
  const before = val.slice(0, offset);
  const after = val.slice(offset);

  const match = /(?:^|(\s))(https?:\/\/[^\s<>"'`]+)$/.exec(before);
  if (!match) return false;

  const leadingWs = match[1] || "";
  let rawUrl = match[2]!;
  let trailingPunct = "";
  while (/[.,;!?:]$/.test(rawUrl)) {
    trailingPunct = rawUrl.slice(-1) + trailingPunct;
    rawUrl = rawUrl.slice(0, -1);
  }
  while (rawUrl.endsWith(")")) {
    const opens = (rawUrl.match(/\(/g) || []).length;
    const closes = (rawUrl.match(/\)/g) || []).length;
    if (closes > opens) {
      trailingPunct = ")" + trailingPunct;
      rawUrl = rawUrl.slice(0, -1);
    } else {
      break;
    }
  }

  const safeHref = sanitizeHttpUrl(rawUrl);
  if (!safeHref) return false;

  const urlStart = match.index + leadingWs.length;
  const beforeText = val.slice(0, urlStart);

  const a = document.createElement("a");
  a.href = safeHref;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  a.textContent = rawUrl;

  const parent = textNode.parentNode;
  if (!parent) return false;

  if (beforeText) {
    parent.insertBefore(document.createTextNode(beforeText), textNode);
  }
  parent.insertBefore(a, textNode);

  if (insertSpaceAfter) {
    const afterStr = `${trailingPunct} ${after}`;
    const afterNode = document.createTextNode(afterStr);
    parent.insertBefore(afterNode, textNode);
    parent.removeChild(textNode);
    placeCaret(afterNode, trailingPunct.length + 1);
    return true;
  }

  if (trailingPunct || after) {
    const afterNode = document.createTextNode(`${trailingPunct}${after}`);
    parent.insertBefore(afterNode, textNode);
    parent.removeChild(textNode);
    placeCaret(afterNode, trailingPunct.length);
  } else {
    const anchor = document.createTextNode("\u200B");
    parent.insertBefore(anchor, textNode);
    parent.removeChild(textNode);
    placeCaret(anchor, 1);
  }
  return true;
}

function replaceWithHorizontalRule(
  editor: HTMLElement,
  target: HTMLElement,
  trailingFrag: DocumentFragment,
  syntaxText = "---",
): void {
  const hr = document.createElement("hr");
  if (HR_LINE_REGEX.test(syntaxText)) {
    hr.setAttribute(MD_HR_SYNTAX_ATTR, syntaxText);
  }
  const pAfter = document.createElement("p");
  pAfter.appendChild(trailingFrag);
  normalizeEmptyBreak(pAfter);
  const parent = target.parentNode || editor;
  parent.insertBefore(hr, target);
  parent.replaceChild(pAfter, target);
  placeCaretAtStart(pAfter);
  syncLiveMarkdownSyntax(editor);
}

function replaceWithCodeBlock(
  editor: HTMLElement,
  target: HTMLElement,
  lang: string,
  trailingFrag: DocumentFragment,
): void {
  const pre = document.createElement("pre");
  const code = document.createElement("code");
  if (lang) code.setAttribute("data-lang", lang);
  const trailingText = stripZeroWidth(trailingFrag.textContent || "");
  if (trailingText) {
    code.textContent = trailingText;
  }
  syncCodeBlockEol(code);
  pre.appendChild(code);
  insertBlockReplacement(editor, target, pre, code);
}

export function applyMarkdownOnSpace(editor: HTMLElement): boolean {
  const range = getCollapsedSelectionRange(editor);
  if (!range) return false;

  if (isInsideTag(range.startContainer, editor, ["pre", "code"])) return false;

  const ctx = getLineContextAtCaret(editor, range);
  if (!ctx) return false;

  const trimmedStart = ctx.lineBeforeText.replace(/^\s+/, "");
  const leadingSpaces = ctx.lineBeforeText.length - trimmedStart.length;
  const tag = ctx.block.tagName.toLowerCase();

  // 1. Task checkbox inside an existing bullet `<li>`
  if (tag === "li" && !ctx.block.hasAttribute("data-task")) {
    const taskInLiMatch = /^\[([ xX]?)\]$/.exec(trimmedStart);
    if (taskInLiMatch) {
      const checked = taskInLiMatch[1]?.toLowerCase() === "x";
      const bullet = getLiBulletMarker(ctx.block);
      const trailingFrag = ctx.extractTriggerAndSplitLine();
      const target = resolveReplacementTarget(editor, ctx.block);
      const taskLi = createTaskListItem(checked, trailingFrag, bullet);
      const parentList = target.parentElement;

      if (parentList && parentList.tagName.toLowerCase() === "ul") {
        if (parentList.children.length === 1) {
          parentList.setAttribute("data-task-list", "true");
          parentList.replaceChild(taskLi, target);
          mergeListWithAdjacentSiblings(parentList as HTMLUListElement);
        } else {
          const taskUl = document.createElement("ul");
          taskUl.setAttribute("data-task-list", "true");
          taskUl.appendChild(taskLi);
          splitListAroundItem(parentList, target, taskUl);
          mergeListWithAdjacentSiblings(taskUl);
        }
      } else {
        const taskUl = document.createElement("ul");
        taskUl.setAttribute("data-task-list", "true");
        taskUl.appendChild(taskLi);
        target.parentNode?.replaceChild(taskUl, target);
        mergeListWithAdjacentSiblings(taskUl);
      }
      placeCaretAtStart(taskLi);
      syncLiveMarkdownSyntax(editor);
      return true;
    }
  }

  if (tag !== "li") {
    // 2. Direct Task checkbox
    const taskMatch = /^(?:([-*+])\s+)?\[([ xX]?)\]$/.exec(trimmedStart);
    if (taskMatch) {
      const bullet = (taskMatch[1] as "-" | "*" | "+" | undefined) ?? "-";
      const checked = taskMatch[2]?.toLowerCase() === "x";
      const trailingFrag = ctx.extractTriggerAndSplitLine();
      const target = resolveReplacementTarget(editor, ctx.block);
      const taskUl = document.createElement("ul");
      taskUl.setAttribute("data-task-list", "true");
      const taskLi = createTaskListItem(checked, trailingFrag, bullet);
      taskUl.appendChild(taskLi);
      insertBlockReplacement(editor, target, taskUl, taskLi);
      return true;
    }

    // 3. Horizontal rule
    if (HR_LINE_REGEX.test(trimmedStart)) {
      const trailingFrag = ctx.extractTriggerAndSplitLine();
      const target = resolveReplacementTarget(editor, ctx.block);
      replaceWithHorizontalRule(editor, target, trailingFrag, trimmedStart);
      return true;
    }

    // 4. Fenced code block
    const codeBlockMatch = /^```([a-zA-Z0-9_+#.-]*)$/.exec(trimmedStart);
    if (codeBlockMatch) {
      const trailingFrag = ctx.extractTriggerAndSplitLine();
      const target = resolveReplacementTarget(editor, ctx.block);
      replaceWithCodeBlock(editor, target, codeBlockMatch[1] || "", trailingFrag);
      return true;
    }

    // 5. Headings # .. ######
    const headingMatch = /^(#{1,6})$/.exec(trimmedStart);
    if (headingMatch) {
      const level = headingMatch[1]!.length;
      const nextHeadingTag = `h${level}`;
      if (tag !== nextHeadingTag || ctx.prevBr) {
        const trailingFrag = ctx.extractTriggerAndSplitLine();
        const target = resolveReplacementTarget(editor, ctx.block);
        const heading = document.createElement(nextHeadingTag);
        heading.appendChild(trailingFrag);
        normalizeEmptyBreak(heading);
        insertBlockReplacement(editor, target, heading);
        return true;
      }
    }

    // 6. Blockquote >
    if (trimmedStart === ">" && (tag !== "blockquote" || ctx.prevBr)) {
      const trailingFrag = ctx.extractTriggerAndSplitLine();
      const target = resolveReplacementTarget(editor, ctx.block);
      const bq = document.createElement("blockquote");
      bq.appendChild(trailingFrag);
      normalizeEmptyBreak(bq);
      insertBlockReplacement(editor, target, bq);
      return true;
    }

    // 7. Unordered bullet list
    if (/^[-*+]$/.test(trimmedStart)) {
      const bullet = trimmedStart as "-" | "*" | "+";
      const trailingFrag = ctx.extractTriggerAndSplitLine();
      const target = resolveReplacementTarget(editor, ctx.block);
      const prevEl = target.previousElementSibling;

      if (leadingSpaces >= 2 && prevEl && prevEl.tagName === "UL" && prevEl.lastElementChild) {
        const parentLi = prevEl.lastElementChild as HTMLElement;
        let subUl = parentLi.querySelector(":scope > ul") as HTMLUListElement | null;
        if (!subUl) {
          subUl = document.createElement("ul");
          parentLi.appendChild(subUl);
        }
        const li = createListItemWithContent(trailingFrag, { bullet });
        subUl.appendChild(li);
        target.remove();
        placeCaretAtStart(li);
        syncLiveMarkdownSyntax(editor);
        return true;
      }

      const ul = document.createElement("ul");
      const li = createListItemWithContent(trailingFrag, { bullet });
      ul.appendChild(li);
      insertBlockReplacement(editor, target, ul, li);
      return true;
    }

    // 8. Ordered list
    const orderedMatch = /^(\d{1,4})([.)])$/.exec(trimmedStart);
    if (orderedMatch) {
      const startNum = Number.parseInt(orderedMatch[1]!, 10);
      const delim = orderedMatch[2]! as "." | ")";
      const trailingFrag = ctx.extractTriggerAndSplitLine();
      const target = resolveReplacementTarget(editor, ctx.block);
      const ol = document.createElement("ol");
      if (Number.isFinite(startNum) && startNum !== 1) {
        ol.setAttribute("start", String(startNum));
      }
      const li = createListItemWithContent(trailingFrag, { delim });
      ol.appendChild(li);
      insertBlockReplacement(editor, target, ol, li);
      return true;
    }
  }

  // 9. Auto-link bare URL
  if (!isInsideTag(range.startContainer, editor, ["a", "code", "pre"])) {
    if (tryAutoLinkBareUrlBeforeCaret(range, true)) {
      return true;
    }
  }

  return false;
}

function exitBlockToParagraph(block: HTMLElement): HTMLElement {
  const p = document.createElement("p");
  p.appendChild(document.createElement("br"));
  block.parentNode?.insertBefore(p, block.nextSibling);
  placeCaretAtStart(p);
  return p;
}

function handleEnterInsideCodeBlock(editor: HTMLElement, pre: HTMLElement, range: Range): boolean {
  const code = (pre.querySelector(":scope > code") || pre) as HTMLElement;

  const startSyntax = isInsideMarkdownSyntax(range.startContainer, pre);
  const endSyntax = isInsideMarkdownSyntax(range.endContainer, pre);
  if (startSyntax && startSyntax === endSyntax) {
    const kind = startSyntax.getAttribute(MD_SYNTAX_ATTR);
    if (kind === "code-open") {
      if (range.collapsed && isCaretAtStartOfScope(startSyntax, range)) {
        const p = document.createElement("p");
        p.appendChild(document.createElement("br"));
        pre.parentNode?.insertBefore(p, pre);
        if (startSyntax.firstChild) {
          placeCaret(startSyntax.firstChild, 0);
        }
        syncLiveMarkdownSyntax(editor);
        return true;
      }
      placeCaretAtStart(code);
      syncLiveMarkdownSyntax(editor);
      return true;
    }
    if (kind === "code-close") {
      exitBlockToParagraph(pre);
      syncLiveMarkdownSyntax(editor);
      return true;
    }
  }

  // Clamp selection that straddles fence syntax spans into the editable `<code>` body.
  const workRange = range.cloneRange();
  if (!code.contains(workRange.startContainer)) {
    const first = getFirstEditableTarget(code);
    workRange.setStart(first.node, first.offset);
  }
  if (!code.contains(workRange.endContainer)) {
    workRange.setEnd(code, code.childNodes.length);
  }

  // Obsidian behavior: both Enter and Shift+Enter always insert a physical `\n` inside code blocks.
  const nlNode = document.createTextNode("\n");
  workRange.deleteContents();
  workRange.insertNode(nlNode);
  syncCodeBlockEol(code);
  placeCaret(nlNode, 1);
  return true;
}

function outdentListItem(editor: HTMLElement, li: HTMLElement): boolean {
  const list = li.parentElement;
  if (!list) return false;
  const scope = getEditableScope(li);
  const bookmark = getCaretBookmark(scope);
  li.querySelectorAll(`:scope > [${MD_SYNTAX_ATTR}]`).forEach((s) => s.remove());
  const parentLi = list.parentElement;

  if (!parentLi || parentLi.tagName.toLowerCase() !== "li" || !parentLi.parentElement) {
    const isTask = li.hasAttribute("data-task");
    const nestedLists: HTMLElement[] = [];
    const p = document.createElement("p");
    if (isTask) {
      const span = getTaskContentSpan(li);
      if (span) {
        while (span.firstChild) p.appendChild(span.firstChild);
      }
      Array.from(li.children).forEach((child) => {
        const cTag = child.tagName.toLowerCase();
        if (cTag === "ul" || cTag === "ol") nestedLists.push(child as HTMLElement);
      });
    } else {
      Array.from(li.childNodes).forEach((child) => {
        if (
          child.nodeType === Node.ELEMENT_NODE &&
          ["ul", "ol"].includes((child as HTMLElement).tagName.toLowerCase())
        ) {
          nestedLists.push(child as HTMLElement);
          return;
        }
        p.appendChild(child);
      });
    }
    nestedLists.forEach((nl) => nl.remove());
    normalizeEmptyBreak(p);
    splitListAroundItem(list, li, [p, ...nestedLists]);
    nestedLists.forEach((nl) => {
      if (nl.isConnected) mergeListWithAdjacentSiblings(nl as HTMLUListElement | HTMLOListElement);
    });
    if (!bookmark || !restoreCaretBookmark(p, bookmark)) {
      placeCaretAtStart(p);
    }
    syncLiveMarkdownSyntax(editor);
    return true;
  }

  const grandList = parentLi.parentElement;
  const siblingsAfter: HTMLElement[] = [];
  let next = li.nextElementSibling as HTMLElement | null;
  while (next) {
    siblingsAfter.push(next);
    next = next.nextElementSibling as HTMLElement | null;
  }

  if (siblingsAfter.length > 0) {
    let childSub = li.querySelector(":scope > ul, :scope > ol") as HTMLElement | null;
    if (!childSub) {
      childSub = list.cloneNode(false) as HTMLElement;
      li.appendChild(childSub);
    }
    siblingsAfter.forEach((sib) => childSub!.appendChild(sib));
  }

  grandList.insertBefore(li, parentLi.nextSibling);
  if (list.children.length === 0) {
    list.remove();
  }
  if (!bookmark || !restoreCaretBookmark(getEditableScope(li), bookmark)) {
    placeCaretAtStart(li);
  }
  syncLiveMarkdownSyntax(editor);
  return true;
}

function indentListItem(editor: HTMLElement, li: HTMLElement): boolean {
  const prevLi = li.previousElementSibling as HTMLElement | null;
  const list = li.parentElement;
  if (!prevLi || !list || prevLi.tagName.toLowerCase() !== "li") return true;

  const scope = getEditableScope(li);
  const bookmark = getCaretBookmark(scope);
  li.querySelectorAll(`:scope > [${MD_SYNTAX_ATTR}]`).forEach((s) => s.remove());

  const isTask = li.hasAttribute("data-task");
  const listTag = list.tagName.toLowerCase();
  let subList = Array.from(prevLi.children).find(
    (c) => c.tagName.toLowerCase() === listTag && c.hasAttribute("data-task-list") === isTask,
  ) as HTMLElement | undefined;

  if (!subList) {
    subList = document.createElement(listTag);
    if (isTask) subList.setAttribute("data-task-list", "true");
    prevLi.appendChild(subList);
  }
  subList.appendChild(li);
  if (!bookmark || !restoreCaretBookmark(getEditableScope(li), bookmark)) {
    placeCaretAtStart(li);
  }
  syncLiveMarkdownSyntax(editor);
  return true;
}

const ENTER_INLINE_MARK_TAGS = new Set([
  "a",
  "code",
  "strong",
  "b",
  "em",
  "i",
  "s",
  "del",
  "strike",
  "mark",
]);

function stripDirectInlineSyntax(el: HTMLElement): void {
  el.querySelectorAll(`:scope > [${MD_SYNTAX_ATTR}]`).forEach((s) => s.remove());
  el.removeAttribute(MD_ACTIVE_ATTR);
  el.removeAttribute(MD_URL_ATTR);
}

/**
 * Prevents Enter / Shift+Enter from splitting active `[data-md-syntax]` spans across lines
 * (which would cause live-preview reconciliation to unwrap both halves into raw delimiters).
 */
function prepareInlineMarksForEnter(
  block: HTMLElement,
  range: Range,
): "none" | "exited-end" | "exited-start" | "stripped-middle" {
  const chain: HTMLElement[] = [];
  let curr: Node | null = range.startContainer;
  while (curr && curr !== block) {
    if (curr.nodeType === Node.ELEMENT_NODE) {
      const el = curr as HTMLElement;
      if (ENTER_INLINE_MARK_TAGS.has(el.tagName.toLowerCase())) {
        chain.push(el);
      }
    }
    curr = curr.parentNode;
  }
  if (chain.length === 0) return "none";

  const outermost = chain[chain.length - 1]!;
  const syntaxSpan = isInsideMarkdownSyntax(range.startContainer, outermost);
  const syntaxKind = syntaxSpan?.getAttribute(MD_SYNTAX_ATTR);

  // Empty auto-pair shell: remove cleanly and leave caret where it stood.
  if (getTextWithoutArtifacts(outermost).length === 0 && !outermost.querySelector("img, br")) {
    const parent = outermost.parentNode;
    if (parent) {
      const idx = Array.prototype.indexOf.call(parent.childNodes, outermost);
      outermost.remove();
      placeCaret(parent, Math.max(0, idx));
    }
    return "exited-end";
  }

  let atEnd = syntaxKind === "close";
  if (!atEnd && syntaxKind !== "open") {
    const afterRange = document.createRange();
    afterRange.setStart(range.startContainer, range.startOffset);
    afterRange.setEnd(outermost, outermost.childNodes.length);
    const afterFrag = afterRange.cloneContents();
    atEnd = getTextWithoutArtifacts(afterFrag).length === 0 && !afterFrag.querySelector("img, br");
  }

  let atStart = !atEnd && syntaxKind === "open";
  if (!atStart && !atEnd) {
    const beforeRange = document.createRange();
    beforeRange.setStart(outermost, 0);
    beforeRange.setEnd(range.startContainer, range.startOffset);
    const beforeFrag = beforeRange.cloneContents();
    atStart =
      getTextWithoutArtifacts(beforeFrag).length === 0 && !beforeFrag.querySelector("img, br");
  }

  for (const el of chain) {
    stripDirectInlineSyntax(el);
  }

  if (atEnd && outermost.parentNode) {
    const nextRange = document.createRange();
    nextRange.setStartAfter(outermost);
    nextRange.collapse(true);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(nextRange);
    return "exited-end";
  }

  if (atStart && outermost.parentNode) {
    const nextRange = document.createRange();
    nextRange.setStartBefore(outermost);
    nextRange.collapse(true);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(nextRange);
    return "exited-start";
  }

  return "stripped-middle";
}

export function applyMarkdownOnEnter(editor: HTMLElement, shiftKey: boolean): boolean {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return false;
  const initialRange = sel.getRangeAt(0);
  if (
    !editor.contains(initialRange.startContainer) ||
    !editor.contains(initialRange.endContainer)
  ) {
    return false;
  }

  const startPre = isInsideTag(initialRange.startContainer, editor, ["pre"]);
  const endPre = isInsideTag(initialRange.endContainer, editor, ["pre"]);
  if (startPre && startPre === endPre) {
    return handleEnterInsideCodeBlock(editor, startPre, initialRange);
  }

  if (!initialRange.collapsed) {
    const startBlock = getClosestBlock(initialRange.startContainer, editor);
    const endBlock = getClosestBlock(initialRange.endContainer, editor);
    // Strip transient live syntax before deleting/splitting a non-collapsed range so spans aren't baked into text.
    const bookmark = getCaretBookmark(editor);
    editor.querySelectorAll(`[${MD_SYNTAX_ATTR}]`).forEach((s) => s.remove());
    editor
      .querySelectorAll(`[${MD_ACTIVE_ATTR}]`)
      .forEach((el) => el.removeAttribute(MD_ACTIVE_ATTR));
    editor.querySelectorAll(`[${MD_URL_ATTR}]`).forEach((el) => el.removeAttribute(MD_URL_ATTR));
    if (bookmark) restoreCaretBookmark(editor, bookmark);

    if (!startBlock || startBlock !== endBlock || shiftKey) {
      return false;
    }
    const cleanRange = sel.rangeCount > 0 ? sel.getRangeAt(0) : initialRange;
    cleanRange.deleteContents();
    cleanRange.collapse(true);
    sel.removeAllRanges();
    sel.addRange(cleanRange);
  }

  let range = getCollapsedSelectionRange(editor);
  if (!range) return false;

  const pre = isInsideTag(range.startContainer, editor, ["pre"]);
  if (pre) {
    return handleEnterInsideCodeBlock(editor, pre, range);
  }

  const activeBlockForShift = getClosestBlock(range.startContainer, editor);
  if (shiftKey) {
    if (activeBlockForShift) {
      prepareInlineMarksForEnter(activeBlockForShift, range);
    }
    return false;
  }

  const ctx = getLineContextAtCaret(editor, range);
  if (!ctx) return false;

  const tag = ctx.block.tagName.toLowerCase();
  const trimmed = ctx.lineBeforeText.trim();

  if (tag !== "li" && !isInsideTag(range.startContainer, editor, ["code"])) {
    if (HR_LINE_REGEX.test(trimmed)) {
      const trailingFrag = ctx.extractTriggerAndSplitLine();
      const target = resolveReplacementTarget(editor, ctx.block);
      replaceWithHorizontalRule(editor, target, trailingFrag, trimmed);
      return true;
    }

    const codeMatch = /^```([a-zA-Z0-9_+#.-]*)$/.exec(trimmed);
    if (codeMatch) {
      const trailingFrag = ctx.extractTriggerAndSplitLine();
      const target = resolveReplacementTarget(editor, ctx.block);
      replaceWithCodeBlock(editor, target, codeMatch[1] || "", trailingFrag);
      return true;
    }
  }

  const inlinePrep = prepareInlineMarksForEnter(ctx.block, range);
  range = getCollapsedSelectionRange(editor) || range;

  if (tag === "blockquote" || HEADING_TAG_SET.has(tag)) {
    const syntaxSpan = ctx.block.querySelector(":scope > [data-md-syntax]");
    if (syntaxSpan && syntaxSpan.contains(range.startContainer)) {
      const atPrefixStart = isCaretAtStartOfScope(ctx.block, range);
      const p = document.createElement("p");
      p.appendChild(document.createElement("br"));
      ctx.block.parentNode?.insertBefore(p, ctx.block);
      if (atPrefixStart && syntaxSpan.firstChild) {
        placeCaret(syntaxSpan.firstChild, 0);
      } else {
        const firstTextTarget = getFirstEditableTarget(ctx.block);
        placeCaret(firstTextTarget.node, firstTextTarget.offset);
      }
      syncLiveMarkdownSyntax(editor);
      return true;
    }
  }

  if (tag === "li") {
    const bullet = getLiBulletMarker(ctx.block);
    const delim = getLiDelimMarker(ctx.block);
    const syntaxSpan = ctx.block.querySelector(":scope > [data-md-syntax]");
    if (syntaxSpan && syntaxSpan.contains(range.startContainer)) {
      const atPrefixStart = isCaretAtStartOfScope(ctx.block, range);
      if (atPrefixStart) {
        const emptySibling = ctx.block.hasAttribute("data-task")
          ? createTaskListItem(false, undefined, bullet)
          : createListItemWithContent(document.createDocumentFragment(), { bullet, delim });
        ctx.block.parentNode?.insertBefore(emptySibling, ctx.block);
        syncLiveMarkdownSyntax(editor);
        return true;
      }
      placeCaretAtStart(ctx.block);
      syncLiveMarkdownSyntax(editor);
      return true;
    }

    const hasNestedLists = Boolean(ctx.block.querySelector(":scope > ul, :scope > ol"));
    if (!hasOwnInlineContent(ctx.block) && !hasNestedLists) {
      return outdentListItem(editor, ctx.block);
    }

    if (ctx.block.hasAttribute("data-task")) {
      const scope = ctx.editableScope;
      const afterRange = document.createRange();
      afterRange.setStart(range.startContainer, range.startOffset);
      afterRange.setEnd(scope, scope.childNodes.length);
      const afterFrag = afterRange.extractContents();
      normalizeEmptyBreak(scope);

      const newTaskLi = createTaskListItem(false, afterFrag, bullet);
      ctx.block.parentNode?.insertBefore(newTaskLi, ctx.block.nextSibling);
      placeCaretAtStart(newTaskLi);
      syncLiveMarkdownSyntax(editor);
      return true;
    }

    const firstNested = ctx.block.querySelector(":scope > ul, :scope > ol");
    const afterRange = document.createRange();
    afterRange.setStart(range.startContainer, range.startOffset);
    if (firstNested) {
      afterRange.setEndBefore(firstNested);
    } else {
      afterRange.setEnd(ctx.block, ctx.block.childNodes.length);
    }
    const afterFrag = afterRange.extractContents();
    ctx.block.querySelectorAll(`:scope > [${MD_SYNTAX_ATTR}]`).forEach((s) => s.remove());
    if (!hasOwnInlineContent(ctx.block)) {
      if (!ctx.block.querySelector(":scope > br")) {
        ctx.block.insertBefore(document.createElement("br"), firstNested);
      }
    } else {
      const lastOwn = firstNested ? firstNested.previousSibling : ctx.block.lastChild;
      if (
        lastOwn &&
        lastOwn.nodeType === Node.ELEMENT_NODE &&
        (lastOwn as HTMLElement).tagName === "BR"
      ) {
        lastOwn.parentNode?.removeChild(lastOwn);
      }
    }

    const newLi = createListItemWithContent(afterFrag, { bullet, delim });
    ctx.block.parentNode?.insertBefore(newLi, ctx.block.nextSibling);
    placeCaretAtStart(newLi);
    syncLiveMarkdownSyntax(editor);
    return true;
  }

  if (tag === "blockquote") {
    const afterRange = document.createRange();
    afterRange.setStart(range.startContainer, range.startOffset);
    afterRange.setEnd(ctx.block, ctx.block.childNodes.length);
    const afterText = getTextWithoutArtifacts(afterRange.cloneContents()).trim();

    if (trimmed === "" && afterText === "") {
      if (ctx.prevBr) {
        const tailRange = document.createRange();
        tailRange.setStartBefore(ctx.prevBr);
        tailRange.setEnd(ctx.block, ctx.block.childNodes.length);
        tailRange.deleteContents();
      }
      if (!hasVisibleContent(ctx.block)) {
        const p = document.createElement("p");
        p.appendChild(document.createElement("br"));
        ctx.block.parentNode?.replaceChild(p, ctx.block);
        placeCaretAtStart(p);
      } else {
        exitBlockToParagraph(ctx.block);
      }
      syncLiveMarkdownSyntax(editor);
      return true;
    }

    const br = document.createElement("br");
    range.deleteContents();
    range.insertNode(br);
    let hasFollowingContent = false;
    for (let sib = br.nextSibling; sib; sib = sib.nextSibling) {
      if (sib.nodeType === Node.TEXT_NODE) {
        if (stripZeroWidth(sib.nodeValue || "").length > 0) {
          hasFollowingContent = true;
          break;
        }
      } else {
        hasFollowingContent = true;
        break;
      }
    }
    if (afterText === "" && !hasFollowingContent) {
      const sentinel = document.createElement("br");
      br.parentNode?.insertBefore(sentinel, br.nextSibling);
    }
    const r = document.createRange();
    r.setStartAfter(br);
    r.collapse(true);
    sel.removeAllRanges();
    sel.addRange(r);
    return true;
  }

  if (HEADING_TAG_SET.has(tag)) {
    const afterRange = document.createRange();
    afterRange.setStart(range.startContainer, range.startOffset);
    afterRange.setEnd(ctx.block, ctx.block.childNodes.length);
    const afterFrag = afterRange.extractContents();
    ensureElementHasBreakIfEmpty(ctx.block);

    const p = document.createElement("p");
    p.appendChild(afterFrag);
    normalizeEmptyBreak(p);
    ctx.block.parentNode?.insertBefore(p, ctx.block.nextSibling);
    placeCaretAtStart(p);
    syncLiveMarkdownSyntax(editor);
    return true;
  }

  // Deterministic paragraph exit when pressing Enter at the edge of an inline mark
  // prevents Chromium from cloning `<code>`/`<strong>` onto the new line.
  if (inlinePrep === "exited-end" && isCaretAtEndOfScope(ctx.block, range)) {
    exitBlockToParagraph(ctx.block);
    syncLiveMarkdownSyntax(editor);
    return true;
  }
  if (inlinePrep === "exited-start" && isCaretAtStartOfScope(ctx.block, range)) {
    const p = document.createElement("p");
    p.appendChild(document.createElement("br"));
    ctx.block.parentNode?.insertBefore(p, ctx.block);
    const first = getFirstEditableTarget(ctx.block);
    placeCaret(first.node, first.offset);
    syncLiveMarkdownSyntax(editor);
    return true;
  }

  if (!isInsideTag(range.startContainer, editor, ["a", "code", "pre"])) {
    tryAutoLinkBareUrlBeforeCaret(range, false);
  }

  return false;
}

function removePrecedingDividerOrEmptyBlock(block: HTMLElement, editor: HTMLElement): boolean {
  if (block.parentElement !== editor) return false;
  const prev = block.previousElementSibling as HTMLElement | null;
  if (!prev) return false;
  const prevTag = prev.tagName.toLowerCase();
  if (prevTag !== "hr" && !isEmptyTextBlockElement(prev)) return false;
  prev.remove();
  return true;
}

function getAdjacentBrAtCaret(
  scope: HTMLElement,
  range: Range,
  direction: "prev" | "next",
): HTMLBRElement | null {
  const directBrs = Array.from(scope.children).filter(
    (c): c is HTMLBRElement => c.tagName.toLowerCase() === "br",
  );
  if (directBrs.length === 0) return null;

  if (direction === "prev") {
    let lastBr: HTMLBRElement | null = null;
    for (const br of directBrs) {
      const brRange = document.createRange();
      brRange.setStartAfter(br);
      brRange.collapse(true);
      try {
        if (brRange.compareBoundaryPoints(Range.START_TO_START, range) <= 0) {
          lastBr = br;
        }
      } catch {
        // ignore cross-tree boundary comparison
      }
    }
    if (!lastBr) return null;
    if (!lastBr.previousSibling && !hasVisibleContent(scope)) return null;
    const probe = document.createRange();
    probe.setStartAfter(lastBr);
    probe.setEnd(range.startContainer, range.startOffset);
    if (stripZeroWidth(probe.toString()).length > 0) return null;
    if (probe.cloneContents().querySelector("img, br, ul, ol")) return null;
    return lastBr;
  }

  for (const br of directBrs) {
    if (br.nextSibling === null) continue;
    const brRange = document.createRange();
    brRange.setStartBefore(br);
    brRange.collapse(true);
    try {
      if (brRange.compareBoundaryPoints(Range.START_TO_START, range) < 0) continue;
    } catch {
      continue;
    }
    const probe = document.createRange();
    probe.setStart(range.startContainer, range.startOffset);
    probe.setEndBefore(br);
    if (stripZeroWidth(probe.toString()).length > 0) return null;
    if (probe.cloneContents().querySelector("img, br, ul, ol")) return null;
    return br;
  }
  return null;
}

function placeCaretAtJoinSeam(
  scope: HTMLElement,
  prevNode: Node | null,
  prevLen: number,
  nextNode: Node | null,
): void {
  if (
    prevNode &&
    nextNode &&
    prevNode.nodeType === Node.TEXT_NODE &&
    nextNode.nodeType === Node.TEXT_NODE &&
    prevNode.parentNode === scope &&
    nextNode.parentNode === scope
  ) {
    const mergedText = `${prevNode.nodeValue || ""}${nextNode.nodeValue || ""}`;
    (prevNode as Text).nodeValue = mergedText;
    nextNode.parentNode?.removeChild(nextNode);
    placeCaret(prevNode, prevLen);
    return;
  }
  if (prevNode && prevNode.nodeType === Node.TEXT_NODE && prevNode.parentNode === scope) {
    placeCaret(prevNode, prevNode.nodeValue?.length ?? 0);
    return;
  }
  if (nextNode && nextNode.nodeType === Node.TEXT_NODE && nextNode.parentNode === scope) {
    placeCaret(nextNode, 0);
    return;
  }
  if (nextNode && nextNode.parentNode === scope) {
    const idx = Array.prototype.indexOf.call(scope.childNodes, nextNode);
    placeCaret(scope, Math.max(0, idx));
    return;
  }
  if (prevNode && prevNode.parentNode === scope) {
    const idx = Array.prototype.indexOf.call(scope.childNodes, prevNode);
    placeCaret(scope, idx + 1);
    return;
  }
  placeCaretAtEnd(scope);
}

function removeSoftBreakAtCaret(
  editor: HTMLElement,
  scope: HTMLElement,
  range: Range,
  direction: "prev" | "next",
): boolean {
  const br = getAdjacentBrAtCaret(scope, range, direction);
  if (!br) return false;

  const isZeroWidthText = (n: Node | null): n is Text =>
    Boolean(n && n.nodeType === Node.TEXT_NODE && stripZeroWidth(n.nodeValue || "") === "");

  let prev = br.previousSibling;
  while (isZeroWidthText(prev)) {
    const toRemove = prev;
    prev = prev.previousSibling;
    toRemove.remove();
  }
  let next = br.nextSibling;
  while (isZeroWidthText(next)) {
    const toRemove = next;
    next = next.nextSibling;
    toRemove.remove();
  }

  br.remove();
  const prevLen = prev && prev.nodeType === Node.TEXT_NODE ? (prev.nodeValue?.length ?? 0) : 0;
  ensureElementHasBreakIfEmpty(scope);
  placeCaretAtJoinSeam(scope, prev, prevLen, next);
  syncLiveMarkdownSyntax(editor);
  return true;
}

/**
 * Programmatically merges `sourceBlock` into the end of `targetBlock` (or removes `sourceBlock`
 * if empty) without delegating to Chromium's native `MergeParagraphs`, preventing Blink from
 * cloning inline `<span>` styles or corrupting `<code>` / inline markdown elements on join.
 */
function mergeEditableBlockInto(
  editor: HTMLElement,
  targetBlock: HTMLElement,
  sourceBlock: HTMLElement,
): boolean {
  const targetTag = targetBlock.tagName.toLowerCase();
  if (
    targetTag === "hr" ||
    targetTag === "pre" ||
    targetBlock.hasAttribute("data-note-image-block")
  ) {
    if (!hasVisibleContent(sourceBlock)) {
      sourceBlock.remove();
      if (targetTag === "pre") {
        placeCaretAtEnd(getEditableScope(targetBlock));
        syncLiveMarkdownSyntax(editor);
      }
      return true;
    }
    // Never let Chromium's native Backspace merge a non-empty paragraph into `<pre>` or an image block.
    if (targetTag === "pre") {
      const closeSpan = getDirectSyntaxChild(targetBlock, "code-close");
      placeCaretAtEnd(closeSpan || getEditableScope(targetBlock));
      syncLiveMarkdownSyntax(editor);
      return true;
    }
    return targetBlock.hasAttribute("data-note-image-block");
  }

  const resolvedTarget =
    targetTag === "ul" || targetTag === "ol"
      ? resolveFocusTarget(targetBlock, "end")
      : getEditableScope(targetBlock);
  const resolvedTargetLi = resolvedTarget.closest("li");
  const insertBeforeNode =
    resolvedTarget === resolvedTargetLi
      ? resolvedTarget.querySelector(":scope > ul, :scope > ol")
      : null;

  if (!hasVisibleContent(sourceBlock)) {
    sourceBlock.remove();
    placeCaretAtEnd(resolvedTarget);
    syncLiveMarkdownSyntax(editor);
    return true;
  }

  // Drop empty sentinel `<br>` and edge `\u200B` anchors on both sides of the seam.
  if (!hasVisibleContent(resolvedTarget)) {
    for (const child of Array.from(resolvedTarget.childNodes)) {
      if (child !== insertBeforeNode && !isInsideMarkdownSyntax(child, resolvedTarget)) {
        const isTrailingBr =
          child.nodeType === Node.ELEMENT_NODE && (child as HTMLElement).tagName === "BR";
        const isZeroWidth =
          child.nodeType === Node.TEXT_NODE && stripZeroWidth(child.nodeValue || "") === "";
        if (isTrailingBr || isZeroWidth) {
          child.parentNode?.removeChild(child);
        }
      }
    }
  } else {
    let tail = insertBeforeNode ? insertBeforeNode.previousSibling : resolvedTarget.lastChild;
    while (
      tail &&
      tail.nodeType === Node.TEXT_NODE &&
      stripZeroWidth(tail.nodeValue || "") === ""
    ) {
      const toRemove = tail;
      tail = tail.previousSibling;
      toRemove.remove();
    }
  }

  sourceBlock.querySelectorAll(`:scope > [${MD_SYNTAX_ATTR}]`).forEach((s) => s.remove());
  cleanTrailingEmptyNodes(sourceBlock);

  while (
    sourceBlock.firstChild &&
    sourceBlock.firstChild.nodeType === Node.TEXT_NODE &&
    stripZeroWidth(sourceBlock.firstChild.nodeValue || "") === ""
  ) {
    sourceBlock.firstChild.remove();
  }
  if (
    sourceBlock.lastChild &&
    sourceBlock.lastChild.nodeType === Node.ELEMENT_NODE &&
    (sourceBlock.lastChild as HTMLElement).tagName === "BR" &&
    sourceBlock.childNodes.length > 1
  ) {
    sourceBlock.lastChild.remove();
  }

  const prevNode = insertBeforeNode ? insertBeforeNode.previousSibling : resolvedTarget.lastChild;
  const prevLen =
    prevNode && prevNode.nodeType === Node.TEXT_NODE ? (prevNode.nodeValue?.length ?? 0) : 0;

  const movedNodes = Array.from(sourceBlock.childNodes);
  const firstMoved = movedNodes[0] ?? null;
  for (const node of movedNodes) {
    resolvedTarget.insertBefore(node, insertBeforeNode);
  }
  sourceBlock.remove();

  normalizeEmptyBreak(resolvedTarget);
  placeCaretAtJoinSeam(resolvedTarget, prevNode, prevLen, firstMoved);
  syncLiveMarkdownSyntax(editor);
  return true;
}

export function applyMarkdownOnBackspace(editor: HTMLElement): boolean {
  const range = getCollapsedSelectionRange(editor);
  if (!range) return false;

  const block = getClosestBlock(range.startContainer, editor);
  if (!block) return false;
  const tag = block.tagName.toLowerCase();

  if (tag === "li" && block.hasAttribute("data-task")) {
    const scope = getEditableScope(block);
    if (isCaretAtStartOfScope(scope, range)) {
      const list = block.parentElement;
      if (!hasVisibleContent(scope)) {
        return outdentListItem(editor, block);
      }
      const plainLi = document.createElement("li");
      applyLiMarkerAttrs(plainLi, { bullet: getLiBulletMarker(block) });
      while (scope.firstChild) plainLi.appendChild(scope.firstChild);
      Array.from(block.children).forEach((child) => {
        if (
          child !== scope &&
          !child.hasAttribute("data-task-checkbox") &&
          !child.hasAttribute(MD_SYNTAX_ATTR)
        ) {
          plainLi.appendChild(child);
        }
      });
      ensureElementHasBreakIfEmpty(plainLi);
      if (list && list.children.length === 1) {
        list.removeAttribute("data-task-list");
        list.replaceChild(plainLi, block);
        mergeListWithAdjacentSiblings(list as HTMLUListElement);
      } else if (list) {
        const plainUl = document.createElement("ul");
        plainUl.appendChild(plainLi);
        splitListAroundItem(list, block, plainUl);
        mergeListWithAdjacentSiblings(plainUl);
      }
      placeCaretAtStart(plainLi);
      syncLiveMarkdownSyntax(editor);
      return true;
    }
  }

  if (tag === "li" && isCaretAtBlockBoundaryStart(block, range)) {
    return outdentListItem(editor, block);
  }

  if (tag === "pre") {
    const openSpan = getDirectSyntaxChild(block, "code-open");
    const closeSpan = getDirectSyntaxChild(block, "code-close");
    const codeEl = getEditableScope(block);

    if (closeSpan?.contains(range.startContainer) && isCaretAtStartOfScope(closeSpan, range)) {
      placeCaretAtEnd(codeEl);
      syncLiveMarkdownSyntax(editor);
      return true;
    }

    if (openSpan?.contains(range.startContainer)) {
      if (isCaretAtStartOfScope(openSpan, range)) {
        if (removePrecedingDividerOrEmptyBlock(block, editor)) {
          return true;
        }
        // Absorb Backspace at offset 0 of `code-open` so native merge doesn't corrupt `<pre>`.
        return true;
      }
      return false;
    }

    if (codeEl.contains(range.startContainer) && isCaretAtStartOfScope(codeEl, range)) {
      if (!hasVisibleContent(codeEl)) {
        const p = document.createElement("p");
        p.appendChild(document.createElement("br"));
        block.parentNode?.replaceChild(p, block);
        placeCaretAtStart(p);
        syncLiveMarkdownSyntax(editor);
        return true;
      }
      if (openSpan) {
        placeCaretAtEnd(openSpan);
        syncLiveMarkdownSyntax(editor);
        return true;
      }
      return true;
    }

    return false;
  }

  const scope = getEditableScope(block);
  if (removeSoftBreakAtCaret(editor, scope, range, "prev")) {
    return true;
  }

  if (!isCaretAtStartOfScope(block, range)) return false;

  const prev = block.previousElementSibling as HTMLElement | null;

  if (block.parentElement?.tagName.toLowerCase() === "li") {
    if (!prev) {
      return outdentListItem(editor, block.parentElement);
    }
    return false;
  }

  // Deleting an empty line or divider directly above a block preserves headings, quotes, and inline marks.
  if (removePrecedingDividerOrEmptyBlock(block, editor)) {
    const syntaxSpan = block.querySelector(":scope > [data-md-syntax]");
    if (syntaxSpan?.firstChild && range.startContainer === block) {
      placeCaret(syntaxSpan.firstChild, 0);
    }
    syncLiveMarkdownSyntax(editor);
    return true;
  }

  if (HEADING_TAG_SET.has(tag) || tag === "blockquote") {
    if (block.querySelector(":scope > [data-md-syntax]")) {
      if (!prev) {
        return true;
      }
      unwrapBlockSyntaxToParagraph(block, false);
      return false;
    }
    const p = document.createElement("p");
    while (block.firstChild) {
      p.appendChild(block.firstChild);
    }
    normalizeEmptyBreak(p);
    block.parentNode?.replaceChild(p, block);
    placeCaretAtStart(p);
    syncLiveMarkdownSyntax(editor);
    return true;
  }

  if ((tag === "p" || tag === "div") && block.parentElement === editor && prev) {
    return mergeEditableBlockInto(editor, prev, block);
  }

  return false;
}

export function applyMarkdownOnDelete(editor: HTMLElement): boolean {
  const range = getCollapsedSelectionRange(editor);
  if (!range) return false;

  const block = getClosestBlock(range.startContainer, editor);
  if (!block) return false;
  const tag = block.tagName.toLowerCase();

  if (tag === "pre") {
    const openSpan = getDirectSyntaxChild(block, "code-open");
    const closeSpan = getDirectSyntaxChild(block, "code-close");
    const codeEl = getEditableScope(block);
    if (openSpan?.contains(range.startContainer) && isCaretAtEndOfScope(openSpan, range)) {
      placeCaretAtStart(codeEl);
      syncLiveMarkdownSyntax(editor);
      return true;
    }
    if (codeEl.contains(range.startContainer) && isCaretAtEndOfScope(codeEl, range) && closeSpan) {
      placeCaretAtStart(closeSpan);
      syncLiveMarkdownSyntax(editor);
      return true;
    }
    if (closeSpan?.contains(range.startContainer) && isCaretAtEndOfScope(closeSpan, range)) {
      const next = block.nextElementSibling as HTMLElement | null;
      if (next && (next.tagName.toLowerCase() === "hr" || isEmptyTextBlockElement(next))) {
        next.remove();
      }
      // Never let native Delete pull the next block into the closing fence span.
      return true;
    }
    return false;
  }

  const scope = getEditableScope(block);
  if (removeSoftBreakAtCaret(editor, scope, range, "next")) {
    return true;
  }

  if (!isCaretAtBlockBoundaryEnd(block, range)) return false;

  if (tag === "li") {
    const nextLi = block.nextElementSibling as HTMLElement | null;
    if (nextLi && nextLi.tagName.toLowerCase() === "li") {
      nextLi.querySelectorAll(`:scope > [${MD_SYNTAX_ATTR}]`).forEach((s) => s.remove());
      const nextNestedLists = Array.from(nextLi.children).filter((child) => {
        const cTag = child.tagName.toLowerCase();
        return cTag === "ul" || cTag === "ol";
      }) as HTMLElement[];
      const donor = document.createElement("p");
      const nextScope = getEditableScope(nextLi);
      while (nextScope.firstChild) {
        const child = nextScope.firstChild;
        if (
          child.nodeType === Node.ELEMENT_NODE &&
          ((child as HTMLElement).hasAttribute("data-task-checkbox") ||
            (child as HTMLElement).hasAttribute(MD_SYNTAX_ATTR) ||
            ["ul", "ol"].includes((child as HTMLElement).tagName.toLowerCase()))
        ) {
          child.remove();
          continue;
        }
        donor.appendChild(child);
      }
      nextNestedLists.forEach((nl) => block.appendChild(nl));
      nextLi.remove();
      return mergeEditableBlockInto(editor, block, donor);
    }
    const parentList = block.parentElement;
    if (parentList && parentList.parentElement === editor) {
      const nextAfterList = parentList.nextElementSibling as HTMLElement | null;
      if (!nextAfterList) return false;
      const nextAfterTag = nextAfterList.tagName.toLowerCase();
      if (nextAfterTag === "hr") {
        nextAfterList.remove();
        return true;
      }
      if (
        (nextAfterTag === "p" || nextAfterTag === "div") &&
        !nextAfterList.hasAttribute("data-note-image-block")
      ) {
        return mergeEditableBlockInto(editor, block, nextAfterList);
      }
    }
    return false;
  }

  if (block.parentElement !== editor) return false;

  const next = block.nextElementSibling as HTMLElement | null;
  if (!next) return false;

  const nextTag = next.tagName.toLowerCase();
  if (nextTag === "hr") {
    next.remove();
    return true;
  }

  // Forward-deleting an empty plain line above a styled block removes only the blank line.
  if ((tag === "p" || tag === "div") && !hasVisibleContent(block)) {
    if (BLOCK_TAG_SET.has(nextTag) || nextTag === "ul" || nextTag === "ol") {
      block.remove();
      placeCaretAtStart(resolveFocusTarget(next, "start"));
      syncLiveMarkdownSyntax(editor);
      return true;
    }
  }

  if (
    (nextTag === "p" || nextTag === "div") &&
    !next.hasAttribute("data-note-image-block") &&
    (tag === "p" || tag === "div" || HEADING_TAG_SET.has(tag) || tag === "blockquote")
  ) {
    return mergeEditableBlockInto(editor, block, next);
  }

  return false;
}

function setCodeLogicalSelection(codeEl: HTMLElement, startOff: number, endOff: number): void {
  if (startOff === endOff) {
    if (!placeCaretAtLogicalOffset(codeEl, startOff)) {
      placeCaretAtStart(codeEl);
    }
    return;
  }
  const textNode = codeEl.firstChild;
  if (textNode && textNode.nodeType === Node.TEXT_NODE) {
    const maxLen = textNode.nodeValue?.length ?? 0;
    const sel = window.getSelection();
    if (sel) {
      const next = document.createRange();
      next.setStart(textNode, Math.max(0, Math.min(startOff, maxLen)));
      next.setEnd(textNode, Math.max(0, Math.min(endOff, maxLen)));
      sel.removeAllRanges();
      sel.addRange(next);
      return;
    }
  }
  placeCaretAtLogicalOffset(codeEl, endOff);
}

export function applyMarkdownOnTab(editor: HTMLElement, shiftKey: boolean): boolean {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return false;
  const range = sel.getRangeAt(0);
  if (!editor.contains(range.startContainer) || !editor.contains(range.endContainer)) {
    return false;
  }

  const pre = isInsideTag(range.startContainer, editor, ["pre"]);
  if (pre && pre === isInsideTag(range.endContainer, editor, ["pre"])) {
    if (
      isInsideMarkdownSyntax(range.startContainer, pre) ||
      isInsideMarkdownSyntax(range.endContainer, pre)
    ) {
      return true;
    }
    const codeEl = (pre.querySelector(":scope > code") || pre) as HTMLElement;
    syncCodeBlockEol(codeEl);
    const text = stripZeroWidth(codeEl.textContent || "");
    const startOff = getLogicalCaretOffsetInNode(codeEl, range.startContainer, range.startOffset);
    const endOff = range.collapsed
      ? startOff
      : getLogicalCaretOffsetInNode(codeEl, range.endContainer, range.endOffset);

    if (range.collapsed && !shiftKey) {
      codeEl.textContent = text.slice(0, startOff) + "  " + text.slice(startOff);
      syncCodeBlockEol(codeEl);
      placeCaretAtLogicalOffset(codeEl, startOff + 2);
      return true;
    }

    if (range.collapsed && shiftKey) {
      const lineStart = startOff === 0 ? 0 : text.lastIndexOf("\n", startOff - 1) + 1;
      let removed = 0;
      if (text.startsWith("  ", lineStart)) removed = 2;
      else if (text.startsWith(" ", lineStart) || text.startsWith("\t", lineStart)) removed = 1;
      if (removed > 0) {
        codeEl.textContent = text.slice(0, lineStart) + text.slice(lineStart + removed);
        syncCodeBlockEol(codeEl);
        placeCaretAtLogicalOffset(codeEl, Math.max(lineStart, startOff - removed));
      }
      return true;
    }

    // Multi-line or inline selection indent/outdent inside `<pre>`
    const blockStart = startOff === 0 ? 0 : text.lastIndexOf("\n", startOff - 1) + 1;
    const effectiveEnd = endOff > startOff && text[endOff - 1] === "\n" ? endOff - 1 : endOff;
    const lineEndIdx = text.indexOf("\n", effectiveEnd);
    const blockEnd = lineEndIdx === -1 ? text.length : lineEndIdx;
    const lines = text.slice(blockStart, blockEnd).split("\n");

    let newStart = startOff;
    let newEnd = endOff;
    let updatedSlice: string;

    if (!shiftKey) {
      updatedSlice = lines.map((line) => `  ${line}`).join("\n");
      newStart = startOff + 2;
      newEnd = endOff + 2 * lines.length;
    } else {
      let removedFirst = 0;
      let totalRemoved = 0;
      updatedSlice = lines
        .map((line, idx) => {
          let r = 0;
          if (line.startsWith("  ")) r = 2;
          else if (line.startsWith(" ") || line.startsWith("\t")) r = 1;
          if (idx === 0) removedFirst = r;
          totalRemoved += r;
          return line.slice(r);
        })
        .join("\n");
      newStart = Math.max(blockStart, startOff - removedFirst);
      newEnd = Math.max(newStart, endOff - totalRemoved);
    }

    codeEl.textContent = text.slice(0, blockStart) + updatedSlice + text.slice(blockEnd);
    syncCodeBlockEol(codeEl);
    setCodeLogicalSelection(codeEl, newStart, newEnd);
    return true;
  }

  const startBlock = getClosestBlock(range.startContainer, editor);
  const endBlock = getClosestBlock(range.endContainer, editor);
  if (startBlock && startBlock === endBlock && startBlock.tagName.toLowerCase() === "li") {
    return shiftKey ? outdentListItem(editor, startBlock) : indentListItem(editor, startBlock);
  }

  return false;
}

export function toggleTaskListCommand(editor: HTMLElement): boolean {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || !editor.contains(sel.getRangeAt(0).startContainer)) {
    return false;
  }
  const range = sel.getRangeAt(0);
  const block = findBlockOrWrapInlineRun(editor, range);
  if (!block) return false;

  const tag = block.tagName.toLowerCase();
  if (tag === "li" && block.hasAttribute("data-task")) {
    const input = block.querySelector(':scope > input[type="checkbox"]') as HTMLInputElement | null;
    if (input) {
      input.checked = !input.checked;
      toggleTaskCheckboxElement(input);
      syncLiveMarkdownSyntax(editor);
      return true;
    }
  }

  if (tag === "li") {
    const bullet = getLiBulletMarker(block);
    const nestedLists: HTMLElement[] = [];
    const frag = document.createDocumentFragment();
    Array.from(block.childNodes).forEach((child) => {
      if (child.nodeType === Node.ELEMENT_NODE) {
        const el = child as HTMLElement;
        if (el.hasAttribute(MD_SYNTAX_ATTR)) return;
        if (el.tagName === "UL" || el.tagName === "OL") {
          nestedLists.push(el);
          return;
        }
      }
      frag.appendChild(child);
    });
    const taskLi = createTaskListItem(false, frag, bullet);
    nestedLists.forEach((nl) => taskLi.appendChild(nl));
    const parentList = block.parentElement;
    if (parentList && parentList.tagName === "UL" && parentList.children.length === 1) {
      parentList.setAttribute("data-task-list", "true");
      parentList.replaceChild(taskLi, block);
      mergeListWithAdjacentSiblings(parentList as HTMLUListElement);
    } else if (parentList) {
      const taskUl = document.createElement("ul");
      taskUl.setAttribute("data-task-list", "true");
      taskUl.appendChild(taskLi);
      splitListAroundItem(parentList, block, taskUl);
      mergeListWithAdjacentSiblings(taskUl);
    }
    placeCaretAtEnd(taskLi);
    syncLiveMarkdownSyntax(editor);
    return true;
  }

  const frag = document.createDocumentFragment();
  block.querySelectorAll(`:scope > [${MD_SYNTAX_ATTR}]`).forEach((s) => s.remove());
  while (block.firstChild) {
    frag.appendChild(block.firstChild);
  }
  const taskUl = document.createElement("ul");
  taskUl.setAttribute("data-task-list", "true");
  const taskLi = createTaskListItem(false, frag);
  taskUl.appendChild(taskLi);
  block.parentNode?.replaceChild(taskUl, block);
  mergeListWithAdjacentSiblings(taskUl);
  placeCaretAtEnd(taskLi);
  syncLiveMarkdownSyntax(editor);
  return true;
}
