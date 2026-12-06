export {
  type CaretBookmark,
  MD_SYNTAX_ATTR,
  NOTE_IMAGE_BLOCK_ATTR,
  NOTE_IMAGE_TAIL_ATTR,
  clampTripleClickSelection,
  extractRangeClipboardPayload,
  getCaretBookmark,
  getClosestBlock,
  getEditableScope,
  getTopLevelBlock,
  hasOwnInlineContent,
  hasVisibleContent,
  isCaretAtBlockBoundaryEnd,
  isCaretAtBlockBoundaryStart,
  isCaretAtEndOfScope,
  isCaretAtStartOfScope,
  isInsideTag,
  normalizeEmptyBreak,
  normalizeEmptyEditorOnMount,
  normalizeListStructure,
  normalizePasteSelectionRange,
  placeCaret,
  placeCaretAtEnd,
  placeCaretAtStart,
  resolveFocusTarget,
  restoreCaretBookmark,
  sanitizeClipboardHtml,
  sanitizeHttpUrl,
  sanitizeStoredNoteHtml,
  stripChromiumInlineArtifacts,
  stripZeroWidth,
  syncCodeBlockEol,
  unwrapParagraphsInListItems,
} from "./markdown/note-dom";

export {
  mergeListWithAdjacentSiblings,
  splitListAroundItem,
  toggleTaskCheckboxElement,
} from "./markdown/note-specs";

export {
  applyMarkdownOnBackspace,
  applyMarkdownOnDelete,
  applyMarkdownOnEnter,
  applyMarkdownOnSpace,
  applyMarkdownOnTab,
  toggleTaskListCommand,
} from "./markdown/note-blocks";

export {
  applyInlineMarkdownAtCaret,
  exitInlineMarkOnClick,
  handleMarkdownDelimiterBackspace,
  handleMarkdownDelimiterKeyDown,
  resolveInlineBoundaryOnArrow,
  stripSyntaxBeforeExecCommand,
  toggleInlineWrapperCommand,
  unwrapEmptyInlinePairOnSpace,
  wrapSelectionAsLink,
} from "./markdown/note-inline";

export {
  activateHorizontalRuleAtClient,
  clearAllLiveMarkdownSyntax,
  findHorizontalRuleAtClientY,
  findPrefixBlockInGutter,
  reconcileActiveMarkdownSyntax,
  resolveArrowIntoHorizontalRule,
  resolveArrowOutOfCodeBlock,
  resolveBlockPrefixOnArrow,
  syncLiveMarkdownSyntax,
} from "./markdown/note-live-preview";

export {
  applyImageBlockAlignment,
  inferImageAlignmentFromContext,
  isImageBlockElement,
  moveCaretOutOfImageBlock,
  normalizeEditorImageBlocks,
  placeCaretInEditableBlockAtY,
  resolveArrowIntoImageBlock,
  resolveImageBoundaryBeforeBackspace,
  resolveImageBoundaryBeforeDelete,
  splitListBlockForImage,
  syncImageBlockAlignments,
  syncImageTailParagraphs,
} from "./markdown/note-images";

export { noteHtmlToMarkdown } from "./markdown/note-export";
