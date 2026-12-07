import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type CSSProperties,
  type DragEvent,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  AlignLeft,
  Check,
  Copy,
  ImagePlus,
  IndentDecrease,
  IndentIncrease,
  List,
  ListOrdered,
  Quote,
  RotateCcw,
  Trash2,
  Upload,
  Workflow,
  X,
} from 'lucide-react';
import { motion } from 'motion/react';
import type {
  ChatAttachment,
  GeminiModel,
  TextbookConvertedBlock,
  TextbookData,
  TextbookFigure,
} from '../types/talk';
import { talkApi } from '../api/talkClient';
import {
  mergeContinuousTextbookBlocks,
  preparePageImageDataUrl,
  sortImageFilesNaturally,
} from '../utils/imageCrop';
import {
  ACCEPTED_TEXTBOOK_FILE_INPUT,
  chunkMarkdownForFormatFix,
  classifyFileForIngestion,
  extractDocxContent,
  isImageFile,
  isPdfFile,
  normalizeImageMimeType,
  readPlainTextDocument,
} from '../utils/docExtractor';
import { renderPdfToPageImages } from '../utils/pdfRenderer';
import {
  getNextTextbookImageCode,
  normalizeTextbookFigureCodes,
} from '../utils/textbookImages';
import {
  cleanConsistentFigureCaption,
  dedupeAdjacentFigureCaptions,
  extractStandaloneUrlsFromPaste,
  extractUrlsFromDropData,
  formatTextbookImageLabel,
  normalizeTextbookHeadingHierarchy,
  restoreTextbookPackageFromFormatFix,
  serializeTextbookPackageForFormatFix,
  unwrapSoftWrappedMarkdownLines,
} from '../utils/textbookLayout';
import {
  applyDocBackspace,
  applyDocEnter,
  applyDocFormatCommand,
  applyDocForwardDelete,
  applyDocTab,
  blocksToDocNodes,
  buildDocVisualTree,
  deleteDocSelection,
  docNodesToBlocks,
  ensureEditableDocNodes,
  getCalloutTheme,
  getHierarchyTierTheme,
  insertPastedTextIntoDoc,
  isHeadingStyle,
  isListStyle,
  normalizeBoldRanges,
  recomputeListMarkers,
  serializeDocRangeToPlainText,
  serializeTableRowCellsToLineFields,
  type DocTableCell,
  type DocVisualTreeNode,
  type TextbookDocFigureNode,
  type TextbookDocFormatCommand,
  type TextbookDocLineNode,
  type TextbookDocLineStyle,
  type TextbookDocNode,
  type TextbookDocSelection,
} from '../utils/textbookDoc';
import {
  detectDocumentDirection,
  resolveContextualDirection,
  type TextDirection,
} from '../utils/pathwayLayout';
import { clampContextMenuPosition } from '../utils/chatDeletion';
import { createId } from '../utils/formatters';
import {
  createUndoHistory,
  isRedoShortcut,
  isUndoShortcut,
  pushUndoSnapshot,
  stepRedo,
  stepUndo,
  type UndoHistory,
} from '../utils/undoHistory';

const SPRING_LAYOUT = {
  type: 'spring' as const,
  stiffness: 440,
  damping: 32,
  mass: 0.85,
};

interface DragNodeSnapTarget {
  nodeIndex: number;
  top: number;
  bottom: number;
}

interface ActiveFigureDragState {
  nodeId: string;
  figureId: string;
  src: string;
  caption: string;
  imageLabel: string;
  pageNumber: number;
  figCode?: string;
  startRect: { left: number; top: number; width: number; height: number };
  startFlowTop: number;
  startCardTopInFlow: number;
  startScrollTop: number;
  baseHeightPx: number;
  baseNodes: TextbookDocNode[];
  targets: DragNodeSnapTarget[] | null;
  targetIdx: number;
}

interface TextbookContextMenuState {
  x: number;
  y: number;
  selection: TextbookDocSelection;
  activeStyle: TextbookDocLineStyle;
  activeIndent: number;
  hasTextSelection: boolean;
}

interface TextbookTabProps {
  chatId: string;
  textbook: TextbookData;
  geminiModel?: GeminiModel;
  onSaveTextbook: (chatId: string, next: TextbookData) => Promise<void>;
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string' && reader.result) {
        resolve(reader.result);
      } else {
        reject(new Error(`Could not read ${file.name || 'image'}`));
      }
    };
    reader.onerror = () => reject(new Error(`Failed reading ${file.name || 'image'}`));
    reader.readAsDataURL(file);
  });
}

function buildTextbookImages(
  figures: TextbookFigure[],
  blocks: TextbookConvertedBlock[]
): ChatAttachment[] {
  const normalizedFigures = normalizeTextbookFigureCodes(figures);
  const activeFigureIds = new Set(
    blocks.filter((b) => b.type === 'figure' && b.figureId).map((b) => b.figureId!)
  );
  return normalizedFigures
    .filter((f) => activeFigureIds.has(f.id))
    .map((f) => f.image);
}

function hydrateUnifiedTextbook(textbook: TextbookData): {
  docNodes: TextbookDocNode[];
  figures: TextbookFigure[];
  sourcePageCount: number;
} {
  let blocks: TextbookConvertedBlock[] = [...(textbook.convertedBlocks ?? [])];
  let figures: TextbookFigure[] = normalizeTextbookFigureCodes(
    textbook.convertedFigures ?? []
  );

  if (textbook.body && textbook.body.trim()) {
    const bodyTrimmed = textbook.body.trim();
    const alreadyPresent = blocks.some(
      (b) => b.type === 'text' && (b.content || '').trim() === bodyTrimmed
    );
    if (!alreadyPresent) {
      blocks = [
        {
          id: createId('tbb'),
          type: 'text',
          pageNumber: 0,
          content: textbook.body,
        },
        ...blocks,
      ];
    }
  }

  if (blocks.length === 0 && figures.length === 0 && textbook.images?.length > 0) {
    const migratedFigures: TextbookFigure[] = [];
    const migratedBlocks: TextbookConvertedBlock[] = [];
    textbook.images
      .filter((img) => img.kind === 'image' && Boolean(img.dataUrl))
      .forEach((img) => {
        const figId = img.id || createId('tbfig');
        const code = img.textbookCode || getNextTextbookImageCode(migratedFigures);
        const caption = cleanConsistentFigureCaption(
          img.caption || cleanImageLabel(img.name)
        );
        migratedFigures.push({
          id: figId,
          code,
          pageNumber: img.pageNumber ?? 0,
          caption,
          image: {
            ...img,
            id: figId,
            textbookCode: code,
            caption,
          },
        });
        migratedBlocks.push({
          id: createId('tbb'),
          type: 'figure',
          pageNumber: img.pageNumber ?? 0,
          figureId: figId,
          figureCode: code,
          caption,
          align: 'full',
          widthPct: 100,
        });
      });
    figures = normalizeTextbookFigureCodes(migratedFigures);
    blocks = migratedBlocks;
  }

  const normalizedBlocks = dedupeAdjacentFigureCaptions(
    normalizeTextbookHeadingHierarchy(blocks)
  );
  const docNodes = ensureEditableDocNodes(
    blocksToDocNodes(normalizedBlocks, () => createId('tbb')),
    () => createId('tbb')
  );

  return {
    docNodes,
    figures,
    sourcePageCount: textbook.sourcePageCount ?? 0,
  };
}

function cleanImageLabel(fileName: string | undefined): string {
  if (!fileName) return '';
  const withoutExt = fileName
    .replace(/\.[a-z0-9]+$/i, '')
    .replace(/[_-]+/g, ' ')
    .trim();
  if (!withoutExt || /^(image|pasted[-\s]?image[-\s]?\d*)$/i.test(withoutExt)) {
    return '';
  }
  return withoutExt;
}

function extractTextbookContextHint(blocks: TextbookConvertedBlock[]): string {
  const prose = blocks
    .filter((b) => b.type === 'text' && b.content?.trim())
    .map((b) => b.content!.trim())
    .join('\n\n');
  if (!prose) return '';
  return prose.length > 1000 ? prose.slice(-1000) : prose;
}

function readSpanPlainText(el: HTMLElement | null): string {
  if (!el) return '';
  return (el.textContent || '').replace(/\r\n/g, '\n').replace(/\u200B/g, '');
}

function areBoldRangesEqual(
  a?: Array<[number, number]>,
  b?: Array<[number, number]>
): boolean {
  const lenA = a?.length ?? 0;
  const lenB = b?.length ?? 0;
  if (lenA !== lenB) return false;
  for (let i = 0; i < lenA; i++) {
    if (a![i][0] !== b![i][0] || a![i][1] !== b![i][1]) return false;
  }
  return true;
}

function readSpanBoldRanges(el: HTMLElement | null): Array<[number, number]> | undefined {
  if (!el) return undefined;
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const ranges: Array<[number, number]> = [];
  let offset = 0;
  let cur = walker.nextNode() as Text | null;
  while (cur) {
    const clean = (cur.nodeValue || '').replace(/\u200B/g, '');
    const len = clean.length;
    if (len > 0) {
      const parentTag = cur.parentElement?.closest('strong, b');
      if (parentTag && el.contains(parentTag)) {
        ranges.push([offset, offset + len]);
      }
      offset += len;
    }
    cur = walker.nextNode() as Text | null;
  }
  return normalizeBoldRanges(ranges, offset);
}

function renderTextAndBoldIntoSpan(
  el: HTMLElement,
  text: string,
  boldRanges?: Array<[number, number]>
) {
  const norm = normalizeBoldRanges(boldRanges, text.length);
  el.textContent = '';
  if (!norm || norm.length === 0) {
    el.appendChild(document.createTextNode(text));
    return;
  }
  let cursor = 0;
  for (const [start, end] of norm) {
    if (start > cursor) {
      el.appendChild(document.createTextNode(text.slice(cursor, start)));
    }
    const strong = document.createElement('strong');
    strong.className = 'font-bold text-slate-950 dark:text-white';
    strong.textContent = text.slice(start, end);
    el.appendChild(strong);
    cursor = end;
  }
  if (cursor < text.length) {
    el.appendChild(document.createTextNode(text.slice(cursor)));
  }
}

function dataUrlToFile(dataUrl: string, fallbackName: string): File | null {
  try {
    const commaIdx = dataUrl.indexOf(',');
    if (commaIdx === -1) return null;
    const header = dataUrl.slice(0, commaIdx);
    const body = dataUrl.slice(commaIdx + 1);
    const mimeMatch = header.match(/^data:([^;]+)/i);
    const mimeType = mimeMatch ? mimeMatch[1].toLowerCase() : 'image/png';
    if (!mimeType.startsWith('image/')) return null;

    let bytes: Uint8Array<ArrayBuffer>;
    if (/;base64/i.test(header)) {
      const bin = atob(body);
      bytes = new Uint8Array(new ArrayBuffer(bin.length));
      for (let i = 0; i < bin.length; i++) {
        bytes[i] = bin.charCodeAt(i);
      }
    } else {
      const decoded = decodeURIComponent(body);
      const encoded = new TextEncoder().encode(decoded);
      bytes = new Uint8Array(new ArrayBuffer(encoded.length));
      bytes.set(encoded);
    }
    const ext = mimeType.split('/')[1]?.replace(/[^a-z0-9]/gi, '') || 'png';
    return new File([bytes], `${fallbackName}.${ext}`, { type: mimeType });
  } catch {
    return null;
  }
}

function inspectClipboardImages(dt: DataTransfer | null): {
  files: File[];
  dataImageUrls: string[];
} {
  if (!dt) return { files: [], dataImageUrls: [] };
  const files: File[] = [];
  const seen = new Set<string>();
  const pushFile = (file: File | null, forceImage = false) => {
    if (!file) return;
    if (!forceImage && !isImageFile(file)) return;
    const key = `${file.name}:${file.size}:${file.type}`;
    if (seen.has(key)) return;
    seen.add(key);
    files.push(file);
  };

  for (const item of Array.from(dt.items || [])) {
    if (item.kind === 'file') {
      const itemIsImage = item.type.startsWith('image/');
      const file = item.getAsFile();
      if (file) pushFile(file, itemIsImage);
    }
  }
  for (const file of Array.from(dt.files || [])) {
    pushFile(file, false);
  }

  const dataImageUrls: string[] = [];
  if (files.length === 0) {
    const html = dt.getData('text/html') || '';
    const htmlMatch = html.match(/<img[^>]+src=["'](data:image\/[^"']+)["']/i);
    if (htmlMatch?.[1]) {
      dataImageUrls.push(htmlMatch[1]);
    } else {
      const plain = (dt.getData('text/plain') || '').trim();
      if (/^data:image\/[a-z0-9.+-]+;/i.test(plain)) {
        dataImageUrls.push(plain);
      }
    }
  }

  return { files, dataImageUrls };
}

function clipboardPayloadToImageFiles(dt: DataTransfer | null): File[] {
  const { files, dataImageUrls } = inspectClipboardImages(dt);
  if (files.length > 0) return files;
  return dataImageUrls
    .map((url, idx) => dataUrlToFile(url, `pasted-image-${idx + 1}`))
    .filter((f): f is File => f !== null);
}

function clipboardPayloadToFiles(dt: DataTransfer | null): File[] {
  if (!dt) return [];
  const files: File[] = [];
  const seen = new Set<string>();
  const pushFile = (file: File | null, forceImage = false) => {
    if (!file) return;
    const supported = forceImage || classifyFileForIngestion(file) !== 'unsupported';
    if (!supported) return;
    const key = `${file.name}:${file.size}:${file.type}`;
    if (seen.has(key)) return;
    seen.add(key);
    files.push(file);
  };

  for (const item of Array.from(dt.items || [])) {
    if (item.kind === 'file') {
      pushFile(item.getAsFile(), item.type.startsWith('image/'));
    }
  }
  for (const file of Array.from(dt.files || [])) {
    pushFile(file, false);
  }
  if (files.length > 0) return files;

  const { dataImageUrls } = inspectClipboardImages(dt);
  return dataImageUrls
    .map((url, idx) => dataUrlToFile(url, `pasted-image-${idx + 1}`))
    .filter((f): f is File => f !== null);
}

// ============================================================================
// Unified contentEditable DOM Selection Helpers
// ============================================================================

function getOffsetWithinLineSpan(
  lineEl: HTMLElement,
  container: Node,
  offset: number
): number {
  if (container === lineEl) {
    let len = 0;
    for (let i = 0; i < offset && i < lineEl.childNodes.length; i++) {
      const child = lineEl.childNodes[i];
      if (child.nodeType === Node.TEXT_NODE) {
        len += (child.nodeValue || '').replace(/\u200B/g, '').length;
      } else if (child instanceof HTMLElement && child.dataset.emptyBr !== 'true') {
        len += (child.textContent || '').replace(/\u200B/g, '').length;
      }
    }
    return len;
  }

  try {
    const r = document.createRange();
    r.selectNodeContents(lineEl);
    r.setEnd(container, offset);
    return r.toString().replace(/\u200B/g, '').length;
  } catch {
    return 0;
  }
}

function getAllLineBounds(
  nodes: TextbookDocNode[]
): { firstIdx: number; lastIdx: number; lastLen: number } | null {
  let firstIdx = -1;
  let lastIdx = -1;
  let lastLen = 0;
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    if (n.kind === 'line') {
      if (firstIdx === -1) firstIdx = i;
      lastIdx = i;
      lastLen = n.text.length;
    }
  }
  if (firstIdx === -1 || lastIdx === -1) return null;
  return { firstIdx, lastIdx, lastLen };
}

function readDomSelectionFromCanvas(
  canvasEl: HTMLElement | null,
  nodes: TextbookDocNode[],
  lineRefs: Record<string, HTMLElement | null>
): TextbookDocSelection | null {
  if (!canvasEl) return null;
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return null;
  const range = sel.getRangeAt(0);
  if (!canvasEl.contains(range.startContainer) && !canvasEl.contains(range.endContainer)) {
    return null;
  }

  const lineIndexById = new Map<string, number>();
  const orderedLineIndices: number[] = [];
  nodes.forEach((n, idx) => {
    if (n.kind === 'line') {
      lineIndexById.set(n.id, idx);
      orderedLineIndices.push(idx);
    }
  });
  if (orderedLineIndices.length === 0) return null;

  const findLineSpan = (n: Node | null): HTMLElement | null => {
    const el = n instanceof HTMLElement ? n : n?.parentElement;
    if (!el) return null;
    const found = el.closest('[data-line-id]') as HTMLElement | null;
    return found && canvasEl.contains(found) ? found : null;
  };

  const resolveBoundary = (
    container: Node,
    offset: number,
    side: 'start' | 'end'
  ): { lineIdx: number; charOffset: number } => {
    const directSpan = findLineSpan(container);
    if (directSpan) {
      const id = directSpan.dataset.lineId || '';
      const idx = lineIndexById.get(id);
      if (idx !== undefined) {
        return {
          lineIdx: idx,
          charOffset: getOffsetWithinLineSpan(directSpan, container, offset),
        };
      }
    }

    // Fallback when selection boundary sits on root/container nodes (e.g., Ctrl+A or cross-block drag)
    try {
      const pt = document.createRange();
      pt.setStart(container, offset);
      pt.collapse(true);

      if (side === 'start') {
        for (const li of orderedLineIndices) {
          const lineNode = nodes[li] as TextbookDocLineNode;
          const el = lineRefs[lineNode.id];
          if (!el) continue;
          const elRange = document.createRange();
          elRange.selectNodeContents(el);
          // point is before or inside el if point <= elEnd
          if (pt.compareBoundaryPoints(Range.START_TO_END, elRange) <= 0) {
            return { lineIdx: li, charOffset: 0 };
          }
        }
        const lastIdx = orderedLineIndices[orderedLineIndices.length - 1];
        return {
          lineIdx: lastIdx,
          charOffset: (nodes[lastIdx] as TextbookDocLineNode).text.length,
        };
      } else {
        for (let k = orderedLineIndices.length - 1; k >= 0; k--) {
          const li = orderedLineIndices[k];
          const lineNode = nodes[li] as TextbookDocLineNode;
          const el = lineRefs[lineNode.id];
          if (!el) continue;
          const elRange = document.createRange();
          elRange.selectNodeContents(el);
          // point is inside or after el if point >= elStart
          if (pt.compareBoundaryPoints(Range.START_TO_START, elRange) >= 0) {
            return { lineIdx: li, charOffset: lineNode.text.length };
          }
        }
        return { lineIdx: orderedLineIndices[0], charOffset: 0 };
      }
    } catch {
      const first = orderedLineIndices[0];
      const last = orderedLineIndices[orderedLineIndices.length - 1];
      return side === 'start'
        ? { lineIdx: first, charOffset: 0 }
        : { lineIdx: last, charOffset: (nodes[last] as TextbookDocLineNode).text.length };
    }
  };

  const start = resolveBoundary(range.startContainer, range.startOffset, 'start');
  const end = range.collapsed
    ? start
    : resolveBoundary(range.endContainer, range.endOffset, 'end');

  return {
    startLineIdx: start.lineIdx,
    startOffset: start.charOffset,
    endLineIdx: end.lineIdx,
    endOffset: end.charOffset,
  };
}

function locateCharPositionInSpan(
  el: HTMLElement,
  charOffset: number
): { node: Node; offset: number } {
  const safeTarget = Math.max(0, charOffset);
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let remaining = safeTarget;
  let lastText: Text | null = null;
  let curr = walker.nextNode() as Text | null;

  while (curr) {
    lastText = curr;
    const len = curr.nodeValue?.length ?? 0;
    if (remaining <= len) {
      return { node: curr, offset: remaining };
    }
    remaining -= len;
    curr = walker.nextNode() as Text | null;
  }

  if (lastText) {
    return { node: lastText, offset: lastText.nodeValue?.length ?? 0 };
  }
  return { node: el, offset: 0 };
}

function restoreDomSelectionInCanvas(
  canvasEl: HTMLElement | null,
  nodes: TextbookDocNode[],
  lineRefs: Record<string, HTMLElement | null>,
  sel: TextbookDocSelection
) {
  if (!canvasEl) return;
  const startNode = nodes[sel.startLineIdx];
  const endNode = nodes[sel.endLineIdx];
  if (!startNode || startNode.kind !== 'line' || !endNode || endNode.kind !== 'line') {
    return;
  }
  const startEl = lineRefs[startNode.id];
  const endEl = lineRefs[endNode.id];
  if (!startEl || !endEl) return;

  if (document.activeElement !== canvasEl && !canvasEl.contains(document.activeElement)) {
    try {
      canvasEl.focus({ preventScroll: true });
    } catch {
      canvasEl.focus();
    }
  }

  const startPos = locateCharPositionInSpan(startEl, sel.startOffset);
  const endPos = locateCharPositionInSpan(endEl, sel.endOffset);
  const range = document.createRange();
  try {
    range.setStart(startPos.node, startPos.offset);
    range.setEnd(endPos.node, endPos.offset);
    const domSel = window.getSelection();
    if (domSel) {
      domSel.removeAllRanges();
      domSel.addRange(range);
    }
  } catch {
    // Ignore edge DOM race safely
  }
}

// ============================================================================
// Memoized Leaf Line Component (Imperative DOM Text Sync = Zero Caret Jumps)
// ============================================================================

interface EditableLineTextProps {
  lineId: string;
  text: string;
  boldRanges?: Array<[number, number]>;
  dir: TextDirection;
  className: string;
  registerLineRef: (lineId: string, el: HTMLElement | null) => void;
}

const EditableLineText = memo(function EditableLineText({
  lineId,
  text,
  boldRanges,
  dir,
  className,
  registerLineRef,
}: EditableLineTextProps) {
  const spanRef = useRef<HTMLSpanElement | null>(null);

  useLayoutEffect(() => {
    const el = spanRef.current;
    if (!el) return;
    if (text === '') {
      const hasOnlyEmptyBr =
        el.childNodes.length === 1 &&
        el.firstChild instanceof HTMLBRElement &&
        el.firstChild.dataset.emptyBr === 'true';
      if (!hasOnlyEmptyBr) {
        el.innerHTML = '<br data-empty-br="true" />';
      }
      return;
    }

    // Remove stray placeholder <br> without disturbing live text nodes if content matches
    const brs = el.querySelectorAll('br[data-empty-br="true"]');
    brs.forEach((br) => br.remove());

    const norm = normalizeBoldRanges(boldRanges, text.length);
    if (
      readSpanPlainText(el) !== text ||
      !areBoldRangesEqual(readSpanBoldRanges(el), norm)
    ) {
      renderTextAndBoldIntoSpan(el, text, norm);
    }
  }, [text, boldRanges, lineId]);

  return (
    <span
      ref={(el) => {
        spanRef.current = el;
        registerLineRef(lineId, el);
      }}
      data-line-id={lineId}
      dir={dir}
      className={`textbook-editable-line bidi-isolate ${className}`}
    />
  );
});

function renderCellFormattedText(cell: DocTableCell) {
  const norm = normalizeBoldRanges(cell.boldRanges, cell.text.length);
  if (!norm || norm.length === 0) {
    return cell.text || '\u00A0';
  }
  const parts: Array<{ key: string; text: string; bold: boolean }> = [];
  let cursor = 0;
  norm.forEach(([s, e], idx) => {
    if (s > cursor) {
      parts.push({ key: `p_${idx}`, text: cell.text.slice(cursor, s), bold: false });
    }
    parts.push({ key: `b_${idx}`, text: cell.text.slice(s, e), bold: true });
    cursor = e;
  });
  if (cursor < cell.text.length) {
    parts.push({ key: 'tail', text: cell.text.slice(cursor), bold: false });
  }
  return parts.map((p) =>
    p.bold ? (
      <strong key={p.key} className="font-semibold text-slate-950 dark:text-white">
        {p.text}
      </strong>
    ) : (
      <span key={p.key}>{p.text}</span>
    )
  );
}

function EditableTableCell({
  cell,
  dir,
  isHeader,
  alignClass,
  onCommit,
}: {
  cell: DocTableCell;
  dir: TextDirection;
  isHeader: boolean;
  alignClass: string;
  onCommit: (nextText: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(cell.text);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (!editing) {
      setDraft(cell.text);
    }
  }, [cell.text, editing]);

  useLayoutEffect(() => {
    if (!editing || !textareaRef.current) return;
    const ta = textareaRef.current;
    ta.style.height = 'auto';
    ta.style.height = `${Math.max(24, ta.scrollHeight)}px`;
    ta.focus();
    const len = ta.value.length;
    ta.setSelectionRange(len, len);
  }, [editing]);

  const finishEdit = () => {
    setEditing(false);
    if (draft !== cell.text) {
      onCommit(draft);
    }
  };

  if (editing) {
    return (
      <textarea
        ref={textareaRef}
        dir={dir}
        value={draft}
        rows={1}
        onChange={(e) => {
          setDraft(e.target.value);
          e.currentTarget.style.height = 'auto';
          e.currentTarget.style.height = `${Math.max(24, e.currentTarget.scrollHeight)}px`;
        }}
        onBlur={finishEdit}
        onClick={(e) => e.stopPropagation()}
        onCopy={(e) => e.stopPropagation()}
        onCut={(e) => e.stopPropagation()}
        onPaste={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            finishEdit();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            setDraft(cell.text);
            setEditing(false);
          }
        }}
        className={`bidi-isolate w-full resize-none rounded bg-sky-50/75 dark:bg-sky-950/40 px-1.5 py-0.5 text-[13.5px] sm:text-[14px] leading-relaxed focus:outline-none ring-1 ring-sky-500/60 ${
          isHeader ? 'font-semibold text-slate-900 dark:text-slate-100' : 'text-slate-800 dark:text-slate-200'
        } ${alignClass}`}
      />
    );
  }

  return (
    <div
      dir={dir}
      onClick={(e) => {
        e.stopPropagation();
        setDraft(cell.text);
        setEditing(true);
      }}
      title="Click to edit cell"
      className={`bidi-isolate cursor-text rounded px-1 -mx-1 py-0.5 -my-0.5 hover:bg-sky-50/55 dark:hover:bg-sky-950/30 transition-colors ${alignClass}`}
    >
      {renderCellFormattedText(cell)}
    </div>
  );
}

function TextbookDiagramCard({
  label,
  content,
}: {
  label: string;
  content: string;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <div
      contentEditable={false}
      dir="ltr"
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
      className="textbook-curved-box my-2 border-slate-300/90 dark:border-slate-700/85 bg-slate-50/85 dark:bg-slate-950/75 text-slate-900 dark:text-slate-100 overflow-hidden select-text"
    >
      <div className="px-3 py-1.5 border-b border-slate-200/80 dark:border-slate-800/90 bg-white/70 dark:bg-slate-900/70 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
        <span className="font-mono font-medium inline-flex items-center gap-1.5">
          <Workflow className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400 shrink-0" />
          <span>{label}</span>
        </span>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            navigator.clipboard?.writeText(content);
            setCopied(true);
            setTimeout(() => setCopied(false), 1400);
          }}
          className="inline-flex items-center gap-1 hover:text-slate-800 dark:hover:text-slate-200 transition-colors cursor-pointer"
        >
          {copied ? (
            <Check className="w-3.5 h-3.5 text-emerald-500 dark:text-emerald-400" />
          ) : (
            <Copy className="w-3.5 h-3.5" />
          )}
          <span>{copied ? 'Copied' : 'Copy'}</span>
        </button>
      </div>
      <pre className="p-3.5 overflow-x-auto text-[12.5px] sm:text-[13px] leading-[1.3] font-mono whitespace-pre text-left">
        <code>{content}</code>
      </pre>
    </div>
  );
}

// ============================================================================
// Progress Shimmer Component
// ============================================================================

interface TextbookProgressState {
  kind: 'images' | 'website' | 'document';
  anchorIndex: number;
  current: number;
  total: number;
  stageLabel: string;
}

function WateryPredictionBlock({ progress }: { progress: TextbookProgressState }) {
  const waveHeadingStyle = { '--wave-idx': 0 } as CSSProperties;
  const lineWidths = ['w-[96%]', 'w-[89%]', 'w-[74%]', 'w-[93%]', 'w-[62%]'];

  return (
    <div
      contentEditable={false}
      role="status"
      aria-live="polite"
      data-watery-prediction={progress.kind}
      className="clear-both my-4 px-5 py-5 watery-prediction-surface select-none"
    >
      <div aria-hidden="true" className="watery-caustic-a" />
      <div aria-hidden="true" className="watery-caustic-b" />
      <div aria-hidden="true" className="watery-teleport-crest" />

      <div className="relative z-10 mb-3.5 text-xs font-medium text-sky-900/85 dark:text-sky-100/90">
        <span>{progress.stageLabel}</span>
      </div>

      <div aria-hidden="true" className="relative z-10 space-y-2.5">
        <div style={waveHeadingStyle} className="watery-predict-heading w-[54%] mb-3" />
        {lineWidths.map((widthClass, idx) => (
          <div
            key={idx}
            style={{ '--wave-idx': idx + 1 } as CSSProperties}
            className={`watery-predict-line ${widthClass}`}
          />
        ))}
      </div>
    </div>
  );
}

// ============================================================================
// Main TextbookTab Component
// ============================================================================

export function TextbookTab({
  chatId,
  textbook,
  geminiModel,
  onSaveTextbook,
}: TextbookTabProps) {
  const initial = useMemo(() => hydrateUnifiedTextbook(textbook), []);

  const [docNodes, setDocNodes] = useState<TextbookDocNode[]>(initial.docNodes);
  const [figures, setFigures] = useState<TextbookFigure[]>(initial.figures);
  const [sourcePageCount, setSourcePageCount] = useState<number>(initial.sourcePageCount);

  const [saveError, setSaveError] = useState<string | null>(null);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const [selectedFigureId, setSelectedFigureId] = useState<string | null>(null);
  const [dragOverSlotNodeId, setDragOverSlotNodeId] = useState<string | null>(null);
  const [activeFigureDrag, setActiveFigureDrag] = useState<ActiveFigureDragState | null>(
    null
  );
  const [analyzeProgress, setAnalyzeProgress] = useState<TextbookProgressState | null>(null);
  const [arrivingNodeStagger, setArrivingNodeStagger] = useState<Record<string, number>>(
    {}
  );
  const [analyzeNotice, setAnalyzeNotice] = useState<string | null>(null);
  const [contextMenu, setContextMenu] = useState<TextbookContextMenuState | null>(null);
  const [lightboxFigure, setLightboxFigure] = useState<{
    src: string;
    caption: string;
    label: string;
  } | null>(null);

  const sectionRef = useRef<HTMLElement | null>(null);
  const slotFileInputRef = useRef<HTMLInputElement | null>(null);
  const textbookFileInputRef = useRef<HTMLInputElement | null>(null);
  const pendingPickerSlotIdRef = useRef<string | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const flowRootRef = useRef<HTMLDivElement | null>(null);
  const lineRefs = useRef<Record<string, HTMLElement | null>>({});
  const nodeRefs = useRef<Record<string, HTMLElement | null>>({});
  const dragFloatingCardRef = useRef<HTMLDivElement | null>(null);
  const activeFigureDragRef = useRef<ActiveFigureDragState | null>(null);
  const restoreScrollTopRef = useRef<number | null>(null);
  const suppressFigureClickRef = useRef(false);
  const pendingSelectionRef = useRef<TextbookDocSelection | null>(null);
  const isComposingRef = useRef(false);

  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const arriveClearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingSaveRef = useRef(false);
  const chatIdRef = useRef(chatId);
  chatIdRef.current = chatId;
  const onSaveTextbookRef = useRef(onSaveTextbook);
  onSaveTextbookRef.current = onSaveTextbook;
  const geminiModelRef = useRef(geminiModel);
  geminiModelRef.current = geminiModel;
  const lastSavedUpdatedAtRef = useRef<number>(textbook.updatedAt);

  type TextbookSnapshot = {
    docNodes: TextbookDocNode[];
    figures: TextbookFigure[];
    sourcePageCount: number;
    selection?: TextbookDocSelection | null;
  };

  const cloneSnapshot = (snap: TextbookSnapshot): TextbookSnapshot => ({
    docNodes: snap.docNodes.map((n) => ({ ...n })),
    figures: snap.figures.map((f) => ({ ...f, image: { ...f.image } })),
    sourcePageCount: snap.sourcePageCount,
    selection: snap.selection ? { ...snap.selection } : null,
  });

  const areSnapshotsEqual = (a: TextbookSnapshot, b: TextbookSnapshot): boolean => {
    if (
      a.sourcePageCount !== b.sourcePageCount ||
      a.docNodes.length !== b.docNodes.length ||
      a.figures.length !== b.figures.length
    ) {
      return false;
    }
    for (let i = 0; i < a.docNodes.length; i++) {
      const na = a.docNodes[i];
      const nb = b.docNodes[i];
      if (na.id !== nb.id || na.kind !== nb.kind) return false;
      if (na.kind === 'line' && nb.kind === 'line') {
        if (
          na.style !== nb.style ||
          na.indent !== nb.indent ||
          na.marker !== nb.marker ||
          na.text !== nb.text ||
          na.boxVariant !== nb.boxVariant ||
          !areBoldRangesEqual(na.boldRanges, nb.boldRanges)
        ) {
          return false;
        }
      } else if (na.kind === 'figure' && nb.kind === 'figure') {
        if (
          na.caption !== nb.caption ||
          na.figureId !== nb.figureId ||
          na.figureCode !== nb.figureCode
        ) {
          return false;
        }
      }
    }
    for (let i = 0; i < a.figures.length; i++) {
      const fa = a.figures[i];
      const fb = b.figures[i];
      if (
        fa.id !== fb.id ||
        fa.code !== fb.code ||
        fa.caption !== fb.caption ||
        fa.image?.dataUrl !== fb.image?.dataUrl
      ) {
        return false;
      }
    }
    return true;
  };

  const latestRef = useRef<TextbookSnapshot>({
    docNodes: initial.docNodes,
    figures: initial.figures,
    sourcePageCount: initial.sourcePageCount,
    selection: null,
  });

  const historyRef = useRef<UndoHistory<TextbookSnapshot>>(createUndoHistory(80));
  const lastTypingBurstRef = useRef<{
    kind: 'insert' | 'delete';
    at: number;
  } | null>(null);

  const recordUndoCheckpoint = (
    prevSnapshot: TextbookSnapshot,
    mode: 'immediate' | 'typing',
    typingKind: 'insert' | 'delete' = 'insert'
  ) => {
    if (mode === 'immediate') {
      lastTypingBurstRef.current = null;
      historyRef.current = pushUndoSnapshot(
        historyRef.current,
        cloneSnapshot(prevSnapshot),
        areSnapshotsEqual
      );
      return;
    }
    const now = Date.now();
    const prevBurst = lastTypingBurstRef.current;
    const isSameBurst =
      Boolean(prevBurst) &&
      prevBurst!.kind === typingKind &&
      now - prevBurst!.at < 850;
    if (!isSameBurst) {
      historyRef.current = pushUndoSnapshot(
        historyRef.current,
        cloneSnapshot(prevSnapshot),
        areSnapshotsEqual
      );
    }
    lastTypingBurstRef.current = { kind: typingKind, at: now };
  };

  // Sync external updates when another tab/load changes textbook
  useEffect(() => {
    if (textbook.updatedAt === lastSavedUpdatedAtRef.current) {
      return;
    }
    const hydrated = hydrateUnifiedTextbook(textbook);
    setDocNodes(hydrated.docNodes);
    setFigures(hydrated.figures);
    setSourcePageCount(hydrated.sourcePageCount);
    setContextMenu(null);
    latestRef.current = { ...hydrated, selection: null };
    lastSavedUpdatedAtRef.current = textbook.updatedAt;
  }, [textbook]);

  useEffect(() => {
    historyRef.current = createUndoHistory(80);
    lastTypingBurstRef.current = null;
    setSelectedFigureId(null);
    setContextMenu(null);
    activeFigureDragRef.current = null;
    setActiveFigureDrag(null);
  }, [chatId]);

  // Restore exact caret/selection after structural React state transitions
  useLayoutEffect(() => {
    const targetSel = pendingSelectionRef.current;
    if (!targetSel) return;
    pendingSelectionRef.current = null;
    restoreDomSelectionInCanvas(
      flowRootRef.current,
      latestRef.current.docNodes,
      lineRefs.current,
      targetSel
    );
  });

  // Measure line snap targets on pointer-drag initiation for figures
  useLayoutEffect(() => {
    if (!activeFigureDrag) {
      restoreScrollTopRef.current = null;
      return;
    }
    if (activeFigureDrag.targets !== null) {
      if (restoreScrollTopRef.current !== null && scrollContainerRef.current) {
        scrollContainerRef.current.scrollTop = restoreScrollTopRef.current;
        restoreScrollTopRef.current = null;
      }
      return;
    }

    const flowTop =
      flowRootRef.current?.getBoundingClientRect().top ?? activeFigureDrag.startFlowTop;
    const targets: DragNodeSnapTarget[] = [];
    let lastBottom = activeFigureDrag.startCardTopInFlow;

    activeFigureDrag.baseNodes.forEach((n, idx) => {
      const el =
        n.kind === 'line'
          ? lineRefs.current[n.id] || nodeRefs.current[n.id]
          : nodeRefs.current[n.id];
      const rect = el?.getBoundingClientRect();
      const top = rect ? rect.top - flowTop : lastBottom;
      const bottom = rect ? rect.bottom - flowTop : top + 28;
      targets.push({ nodeIndex: idx, top, bottom });
      lastBottom = Math.max(lastBottom, bottom);
    });

    targets.push({
      nodeIndex: activeFigureDrag.baseNodes.length,
      top: lastBottom,
      bottom: lastBottom + 48,
    });

    let initIdx = 0;
    for (let i = 0; i < targets.length; i++) {
      if (targets[i].top <= activeFigureDrag.startCardTopInFlow + 4) {
        initIdx = i;
      } else {
        break;
      }
    }

    restoreScrollTopRef.current = activeFigureDrag.startScrollTop;
    const nextDrag: ActiveFigureDragState = {
      ...activeFigureDrag,
      targets,
      targetIdx: initIdx,
    };
    activeFigureDragRef.current = nextDrag;
    setActiveFigureDrag(nextDrag);
  }, [activeFigureDrag]);

  // Close context menu on escape, outside pointerdown, or scroll
  useEffect(() => {
    if (!contextMenu) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('[data-textbook-context-menu="true"]')) return;
      setContextMenu(null);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setContextMenu(null);
      }
    };
    const onScroll = () => setContextMenu(null);
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', onScroll);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', onScroll);
    };
  }, [contextMenu]);

  useEffect(() => {
    if (!lightboxFigure) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setLightboxFigure(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [lightboxFigure]);

  const buildTextbookPayload = (snapshot: TextbookSnapshot): TextbookData => {
    const normalizedFigures = normalizeTextbookFigureCodes(snapshot.figures);
    const convertedBlocks = docNodesToBlocks(snapshot.docNodes, () => createId('tbb'));
    const images = buildTextbookImages(normalizedFigures, convertedBlocks);
    const updatedAt = Date.now();
    lastSavedUpdatedAtRef.current = updatedAt;

    return {
      title: '',
      body: '',
      images,
      convertedBlocks,
      convertedFigures: normalizedFigures,
      sourcePageCount: snapshot.sourcePageCount,
      updatedAt,
    };
  };

  useEffect(() => {
    const mountedChatId = chatId;
    return () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      if (arriveClearTimerRef.current) {
        clearTimeout(arriveClearTimerRef.current);
        arriveClearTimerRef.current = null;
      }
      if (pendingSaveRef.current) {
        pendingSaveRef.current = false;
        const payload = buildTextbookPayload(latestRef.current);
        void onSaveTextbookRef.current(mountedChatId, payload).catch(() => {});
      }
    };
  }, [chatId]);

  const persistSnapshot = async (
    snapshot: TextbookSnapshot,
    targetChatId = chatIdRef.current
  ) => {
    pendingSaveRef.current = false;
    const payload = buildTextbookPayload(snapshot);
    await onSaveTextbookRef.current(targetChatId, payload);
    setSaveError(null);
  };

  const scheduleSave = (snapshot: TextbookSnapshot, immediate = false) => {
    latestRef.current = snapshot;
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }

    if (immediate) {
      pendingSaveRef.current = false;
      void persistSnapshot(snapshot, chatIdRef.current).catch((err) => {
        setSaveError((err as Error).message || 'Could not save textbook.');
      });
      return;
    }

    pendingSaveRef.current = true;
    const targetChatId = chatIdRef.current;
    timerRef.current = setTimeout(async () => {
      timerRef.current = null;
      try {
        await persistSnapshot(latestRef.current, targetChatId);
      } catch (err) {
        setSaveError((err as Error).message || 'Could not save textbook.');
      }
    }, 500);
  };

  const commitDocUpdate = (
    nextNodes: TextbookDocNode[],
    nextSel: TextbookDocSelection | null,
    options?: {
      undoMode?: 'immediate' | 'typing' | 'none';
      typingKind?: 'insert' | 'delete';
      immediateSave?: boolean;
      nextFigures?: TextbookFigure[];
      nextSourcePageCount?: number;
    }
  ) => {
    const cur = latestRef.current;
    const undoMode = options?.undoMode ?? 'immediate';
    if (undoMode !== 'none') {
      recordUndoCheckpoint(cur, undoMode, options?.typingKind ?? 'insert');
    }
    const cleanedNodes = ensureEditableDocNodes(nextNodes, () => createId('tbb'));
    if (nextSel) {
      pendingSelectionRef.current = nextSel;
    }
    const nextSnapshot: TextbookSnapshot = {
      docNodes: cleanedNodes,
      figures: options?.nextFigures ?? cur.figures,
      sourcePageCount: options?.nextSourcePageCount ?? cur.sourcePageCount,
      selection: nextSel,
    };
    setDocNodes(cleanedNodes);
    if (options?.nextFigures) setFigures(options.nextFigures);
    if (options?.nextSourcePageCount !== undefined) {
      setSourcePageCount(options.nextSourcePageCount);
    }
    scheduleSave(nextSnapshot, Boolean(options?.immediateSave));
  };

  const markNodesAsMaterializing = (nodeIds: string[]) => {
    if (nodeIds.length === 0) return;
    setArrivingNodeStagger((prev) => {
      const next = { ...prev };
      nodeIds.forEach((id, idx) => {
        next[id] = Math.min(idx, 18);
      });
      return next;
    });
    if (arriveClearTimerRef.current) {
      clearTimeout(arriveClearTimerRef.current);
    }
    arriveClearTimerRef.current = setTimeout(() => {
      arriveClearTimerRef.current = null;
      setArrivingNodeStagger({});
    }, 1400);
  };

  const getCurrentOrEndSelection = (): TextbookDocSelection => {
    const nodes = latestRef.current.docNodes;
    const domSel = readDomSelectionFromCanvas(
      flowRootRef.current,
      nodes,
      lineRefs.current
    );
    if (domSel) return domSel;
    const bounds = getAllLineBounds(nodes);
    if (bounds) {
      return {
        startLineIdx: bounds.lastIdx,
        startOffset: bounds.lastLen,
        endLineIdx: bounds.lastIdx,
        endOffset: bounds.lastLen,
      };
    }
    return { startLineIdx: 0, startOffset: 0, endLineIdx: 0, endOffset: 0 };
  };

  const applyHistorySnapshot = (target: TextbookSnapshot) => {
    const cloned = cloneSnapshot(target);
    lastTypingBurstRef.current = null;
    setSelectedFigureId(null);
    setContextMenu(null);
    if (cloned.selection) {
      pendingSelectionRef.current = cloned.selection;
    }
    setDocNodes(cloned.docNodes);
    setFigures(cloned.figures);
    setSourcePageCount(cloned.sourcePageCount);
    latestRef.current = cloned;
    scheduleSave(cloned, true);
  };

  const handleUndo = () => {
    if (analyzeProgress !== null) return;
    const cur = {
      ...latestRef.current,
      selection: readDomSelectionFromCanvas(
        flowRootRef.current,
        latestRef.current.docNodes,
        lineRefs.current
      ),
    };
    let res = stepUndo(historyRef.current, cloneSnapshot(cur));
    while (res && areSnapshotsEqual(res.nextState, cur)) {
      res = stepUndo(res.history, cloneSnapshot(cur));
    }
    if (!res) return;
    historyRef.current = res.history;
    applyHistorySnapshot(res.nextState);
  };

  const handleRedo = () => {
    if (analyzeProgress !== null) return;
    const cur = {
      ...latestRef.current,
      selection: readDomSelectionFromCanvas(
        flowRootRef.current,
        latestRef.current.docNodes,
        lineRefs.current
      ),
    };
    let res = stepRedo(historyRef.current, cloneSnapshot(cur));
    while (res && areSnapshotsEqual(res.nextState, cur)) {
      res = stepRedo(res.history, cloneSnapshot(cur));
    }
    if (!res) return;
    historyRef.current = res.history;
    applyHistorySnapshot(res.nextState);
  };

  const undoRef = useRef(handleUndo);
  undoRef.current = handleUndo;
  const redoRef = useRef(handleRedo);
  redoRef.current = handleRedo;

  useEffect(() => {
    const onGlobalUndoRedo = (e: KeyboardEvent) => {
      if (lightboxFigure) return;
      const undoPressed = isUndoShortcut(e);
      const redoPressed = !undoPressed && isRedoShortcut(e);
      if (!undoPressed && !redoPressed) return;

      const active = document.activeElement as HTMLElement | null;
      if (active) {
        const isOurSection = sectionRef.current?.contains(active);
        const tag = active.tagName;
        const isCaptionInput =
          tag === 'INPUT' && Boolean(active.closest('figure'));
        if (isCaptionInput) return;
        if (!isOurSection && (tag === 'INPUT' || tag === 'TEXTAREA' || active.isContentEditable)) {
          return;
        }
      }

      if (undoPressed) {
        if (historyRef.current.past.length === 0) return;
        e.preventDefault();
        undoRef.current();
      } else if (redoPressed) {
        if (historyRef.current.future.length === 0) return;
        e.preventDefault();
        redoRef.current();
      }
    };
    window.addEventListener('keydown', onGlobalUndoRedo);
    return () => window.removeEventListener('keydown', onGlobalUndoRedo);
  }, [lightboxFigure]);

  // ============================================================================
  // File, URL, & Text Ingestion (Single-Step for .docx & .txt, Page-by-Page for PDF)
  // ============================================================================

  const spliceIncomingBlocksAtSelection = (
    baseNodes: TextbookDocNode[],
    sel: TextbookDocSelection,
    incomingBlocks: TextbookConvertedBlock[],
    afterBlocksOut?: { insertedIds: string[] }
  ): TextbookDocNode[] => {
    const incomingNodes = blocksToDocNodes(incomingBlocks, () => createId('tbb'));
    if (afterBlocksOut) {
      afterBlocksOut.insertedIds = incomingNodes.map((n) => n.id);
    }

    const cleared = deleteDocSelection(baseNodes, sel, () => createId('tbb'));
    const curNodes = [...cleared.nodes];
    const lineIdx = cleared.selection.startLineIdx;
    const offset = cleared.selection.startOffset;
    const target = curNodes[lineIdx];

    if (!target || target.kind !== 'line') {
      return recomputeListMarkers([...curNodes, ...incomingNodes]);
    }

    const before = target.text.slice(0, offset).trimEnd();
    const after = target.text.slice(offset).trimStart();

    const replacement: TextbookDocNode[] = [];
    if (before) {
      replacement.push({ ...target, text: before });
    }
    replacement.push(...incomingNodes);
    if (after) {
      replacement.push({
        kind: 'line',
        id: createId('tbb'),
        style: 'normal',
        indent: target.indent,
        text: after,
      });
    }

    curNodes.splice(lineIdx, 1, ...replacement);
    return recomputeListMarkers(ensureEditableDocNodes(curNodes, () => createId('tbb')));
  };

  const runAiTextbookFormatFix = async (
    blocksToFix: TextbookConvertedBlock[],
    anchorIdx: number,
    beforeBlocksForContext: TextbookConvertedBlock[],
    options?: { singleStep?: boolean; stageLabel?: string }
  ): Promise<{ fixedBlocks: TextbookConvertedBlock[]; errorMessage?: string }> => {
    const { markdown: packageMarkdown, figureMap } =
      serializeTextbookPackageForFormatFix(blocksToFix);
    let fixedMarkdown = '';
    let formatErrorMessage: string | undefined;

    if (packageMarkdown.trim()) {
      const isSingleStep = Boolean(options?.singleStep);
      // Use reliable 14k char chunks internally even in singleStep UI mode so huge .docx/.txt files never hit Gemini output truncation
      const chunks = chunkMarkdownForFormatFix(packageMarkdown, isSingleStep ? 14000 : 18000);
      const baseContext = extractTextbookContextHint(beforeBlocksForContext);

      if (isSingleStep) {
        setAnalyzeProgress({
          kind: 'document',
          anchorIndex: anchorIdx,
          current: 1,
          total: 1,
          stageLabel: options?.stageLabel || 'scanning document',
        });

        const fixedParts = new Array<string>(chunks.length);
        const CONCURRENCY = 3;
        for (let batchStart = 0; batchStart < chunks.length; batchStart += CONCURRENCY) {
          const batch = chunks.slice(batchStart, batchStart + CONCURRENCY);
          await Promise.all(
            batch.map(async (chunkText, localIdx) => {
              const globalIdx = batchStart + localIdx;
              const chunkContext =
                globalIdx === 0
                  ? baseContext || undefined
                  : chunks[globalIdx - 1].slice(-900) || undefined;
              try {
                const fixedRes = await talkApi.fixTextbookFormat({
                  markdown: chunkText,
                  precedingContext: chunkContext,
                  model: geminiModelRef.current,
                });
                fixedParts[globalIdx] = (fixedRes.markdown || chunkText).trim();
              } catch (err) {
                formatErrorMessage =
                  formatErrorMessage ||
                  (err instanceof Error ? err.message : 'AI formatting could not complete.');
                fixedParts[globalIdx] = chunkText.trim();
              }
            })
          );
        }
        fixedMarkdown = fixedParts.filter(Boolean).join('\n\n').trim();
      } else {
        const fixedParts: string[] = [];
        let prevChunkContext = baseContext;

        for (let cIdx = 0; cIdx < chunks.length; cIdx++) {
          setAnalyzeProgress({
            kind: 'images',
            anchorIndex: anchorIdx,
            current: cIdx + 1,
            total: Math.max(1, chunks.length),
            stageLabel:
              chunks.length > 1
                ? `fixing the format ${cIdx + 1}/${chunks.length}`
                : options?.stageLabel || 'fixing the format',
          });
          try {
            const fixedRes = await talkApi.fixTextbookFormat({
              markdown: chunks[cIdx],
              precedingContext: prevChunkContext || undefined,
              model: geminiModelRef.current,
            });
            const part = (fixedRes.markdown || chunks[cIdx]).trim();
            fixedParts.push(part);
            prevChunkContext = part.slice(-1000);
          } catch (err) {
            formatErrorMessage =
              formatErrorMessage ||
              (err instanceof Error ? err.message : 'AI formatting could not complete.');
            fixedParts.push(chunks[cIdx]);
            prevChunkContext = chunks[cIdx].slice(-1000);
          }
        }
        if (!formatErrorMessage || fixedParts.length > 0) {
          fixedMarkdown = fixedParts.join('\n\n').trim();
        }
      }
    }

    return {
      fixedBlocks: restoreTextbookPackageFromFormatFix(
        fixedMarkdown,
        blocksToFix,
        figureMap,
        () => createId('tbb')
      ),
      errorMessage: formatErrorMessage,
    };
  };

  const processWebsiteUrls = async (
    urls: string[],
    selectionOverride?: TextbookDocSelection
  ) => {
    if (urls.length === 0 || analyzeProgress) return;
    setAnalyzeNotice(null);
    setContextMenu(null);

    const sel = selectionOverride ?? getCurrentOrEndSelection();
    const cur = cloneSnapshot(latestRef.current);
    recordUndoCheckpoint(cur, 'immediate');

    let runningPageCount = cur.sourcePageCount;
    const contextBlocks = docNodesToBlocks(cur.docNodes.slice(0, sel.startLineIdx + 1), () =>
      createId('tbb')
    );

    setAnalyzeProgress({
      kind: 'website',
      anchorIndex: sel.startLineIdx,
      current: 1,
      total: urls.length,
      stageLabel: urls.length > 1 ? `scanning 1/${urls.length}` : 'scanning article',
    });

    try {
      const response = await talkApi.scrapeTextbookUrls({
        urls,
        documentContext: extractTextbookContextHint(contextBlocks) || undefined,
        model: geminiModelRef.current,
      });

      const scrapedPages = Array.isArray(response.pages) ? response.pages : [];
      const incomingBlocks: TextbookConvertedBlock[] = [];

      for (const page of scrapedPages) {
        const nextPageNumber = runningPageCount + 1;
        const pageBlocks: TextbookConvertedBlock[] = [];
        const boxIdRemap = new Map<string, string>();
        const resolvePageBoxId = (rawBoxId?: string): string | undefined => {
          if (!rawBoxId) return undefined;
          let mapped = boxIdRemap.get(rawBoxId);
          if (!mapped) {
            mapped = createId('box');
            boxIdRemap.set(rawBoxId, mapped);
          }
          return mapped;
        };

        for (const rawBlock of page.blocks || []) {
          const mappedBoxId = resolvePageBoxId(rawBlock.boxId);
          if (rawBlock.type === 'figure') {
            pageBlocks.push({
              id: createId('tbb'),
              type: 'figure',
              pageNumber: nextPageNumber,
              caption: (rawBlock.caption || '').replace(/\s+/g, ' ').trim(),
              align: 'full',
              widthPct: 100,
              ...(mappedBoxId ? { boxId: mappedBoxId } : {}),
              ...(rawBlock.boxVariant ? { boxVariant: rawBlock.boxVariant } : {}),
            });
            continue;
          }
          if (rawBlock.type === 'text' && rawBlock.content?.trim()) {
            pageBlocks.push({
              id: createId('tbb'),
              type: 'text',
              pageNumber: nextPageNumber,
              content: rawBlock.content.trim(),
              ...(mappedBoxId ? { boxId: mappedBoxId } : {}),
              ...(rawBlock.boxVariant ? { boxVariant: rawBlock.boxVariant } : {}),
            });
          }
        }
        if (pageBlocks.length > 0) {
          runningPageCount = nextPageNumber;
          incomingBlocks.push(...pageBlocks);
        }
      }

      if (incomingBlocks.length > 0) {
        const { fixedBlocks } = await runAiTextbookFormatFix(
          incomingBlocks,
          sel.startLineIdx,
          contextBlocks,
          { singleStep: true, stageLabel: 'formatting article' }
        );
        const normalizedFixed = dedupeAdjacentFigureCaptions(
          normalizeTextbookHeadingHierarchy(mergeContinuousTextbookBlocks(fixedBlocks))
        );
        const outMeta = { insertedIds: [] as string[] };
        const nextNodes = spliceIncomingBlocksAtSelection(
          cur.docNodes,
          sel,
          normalizedFixed,
          outMeta
        );
        markNodesAsMaterializing(outMeta.insertedIds);
        const nextSnap: TextbookSnapshot = {
          docNodes: nextNodes,
          figures: cur.figures,
          sourcePageCount: runningPageCount,
          selection: null,
        };
        setDocNodes(nextNodes);
        setSourcePageCount(runningPageCount);
        latestRef.current = nextSnap;
        await persistSnapshot(nextSnap);
      } else {
        setAnalyzeNotice('No readable article content was found at that URL.');
      }

      if (response.failed && response.failed.length > 0) {
        setAnalyzeNotice(
          `Could not scrape ${response.failed[0].url}: ${response.failed[0].error}`
        );
      }
    } catch (err) {
      setAnalyzeNotice((err as Error).message || 'Could not scrape that website URL.');
    } finally {
      setAnalyzeProgress(null);
    }
  };

  /**
   * Unified ingestion:
   * - Plain text (.txt/.md/.rtf) & Word (.docx): SINGLE-STEP scan & connected text flow
   * - PDFs & images: page-by-page visual extraction -> holistic format -> unified connected canvas
   */
  const processDroppedFiles = async (
    fileList: FileList | File[],
    selectionOverride?: TextbookDocSelection
  ) => {
    const allFiles = Array.from(fileList);
    if (allFiles.length === 0 || analyzeProgress) return;

    const sortedAll = sortImageFilesNaturally(allFiles);
    const imageFiles: File[] = [];
    const pdfFiles: File[] = [];
    const docxFiles: File[] = [];
    const plainTextFiles: File[] = [];
    const legacyDocFiles: File[] = [];
    const unsupportedFiles: File[] = [];

    for (const file of sortedAll) {
      const kind = classifyFileForIngestion(file);
      if (kind === 'image') imageFiles.push(file);
      else if (kind === 'pdf') pdfFiles.push(file);
      else if (kind === 'docx') docxFiles.push(file);
      else if (kind === 'text') plainTextFiles.push(file);
      else if (kind === 'legacy_doc') legacyDocFiles.push(file);
      else unsupportedFiles.push(file);
    }

    const failedMessages: string[] = [];

    for (const legacyFile of legacyDocFiles) {
      let handledAsRtf = false;
      try {
        const raw = await legacyFile.text();
        if (raw.trimStart().startsWith('{\\rtf')) {
          plainTextFiles.push(legacyFile);
          handledAsRtf = true;
        }
      } catch {
        // ignore
      }
      if (!handledAsRtf) {
        failedMessages.push(
          `Legacy binary .doc ("${legacyFile.name}") is not supported — save as .docx or .pdf.`
        );
      }
    }

    if (unsupportedFiles.length > 0) {
      failedMessages.push(
        `Unsupported file "${unsupportedFiles[0].name}". Supported: images, PDF, Word (.docx), .txt, .md, and text files.`
      );
    }

    const hasVisualFiles = imageFiles.length > 0 || pdfFiles.length > 0;
    const hasDocFiles = plainTextFiles.length > 0 || docxFiles.length > 0;

    if (!hasVisualFiles && !hasDocFiles) {
      if (failedMessages.length > 0) {
        setAnalyzeNotice(failedMessages[0]);
      }
      return;
    }

    setContextMenu(null);
    setAnalyzeNotice(null);

    const sel = selectionOverride ?? getCurrentOrEndSelection();
    const cur = cloneSnapshot(latestRef.current);
    recordUndoCheckpoint(cur, 'immediate');

    let runningNodes = [...cur.docNodes];
    let existingFigures = [...cur.figures];
    let runningPageCount = cur.sourcePageCount;
    let activeSel = sel;

    const contextBefore = docNodesToBlocks(runningNodes.slice(0, sel.startLineIdx + 1), () =>
      createId('tbb')
    );

    const insertedDocBlocks: TextbookConvertedBlock[] = [];

    // 1) Continuous .docx & .txt files -> SINGLE-STEP connected extraction (no page/chunk splitting)
    if (hasDocFiles) {
      const docFilesSorted = sortImageFilesNaturally([...plainTextFiles, ...docxFiles]);
      for (const df of docFilesSorted) {
        try {
          if (classifyFileForIngestion(df) === 'docx') {
            const extracted = await extractDocxContent(df);
            if (!extracted.markdown && extracted.images.length === 0) {
              failedMessages.push(`No readable content was found in "${df.name}".`);
              continue;
            }

            const docxFigByPlaceholder = new Map<string, TextbookFigure>();
            for (let i = 0; i < extracted.images.length; i++) {
              const emb = extracted.images[i];
              try {
                const parsedMime =
                  emb.dataUrl.match(/^data:([^;]+)/i)?.[1] || 'image/png';
                const prepared = await preparePageImageDataUrl(
                  emb.dataUrl,
                  parsedMime,
                  1600
                );
                const figId = createId('tbfig');
                const code = getNextTextbookImageCode(existingFigures);
                const caption = cleanConsistentFigureCaption(emb.alt || '');
                const fig: TextbookFigure = {
                  id: figId,
                  code,
                  pageNumber: 0,
                  caption,
                  image: {
                    id: figId,
                    kind: 'image',
                    name: `${df.name}-image-${i + 1}`,
                    mimeType: prepared.mimeType,
                    dataUrl: prepared.dataUrl,
                    textbookCode: code,
                    caption,
                    pageNumber: 0,
                  },
                };
                existingFigures = normalizeTextbookFigureCodes([...existingFigures, fig]);
                docxFigByPlaceholder.set(emb.placeholder, fig);
              } catch {
                // Keep placeholder box even if image decode fails
              }
            }

            // Keep continuous prose connected — split ONLY on embedded figure markers
            const md = unwrapSoftWrappedMarkdownLines(extracted.markdown || '');
            const markerRe = /\[\[(DOCX_IMG_\d+)\]\]/g;
            let cursor = 0;
            let m: RegExpExecArray | null;
            while ((m = markerRe.exec(md)) !== null) {
              const before = md.slice(cursor, m.index).trim();
              if (before) {
                insertedDocBlocks.push({
                  id: createId('tbb'),
                  type: 'text',
                  pageNumber: 0,
                  content: before,
                });
              }
              const placeholder = `[[${m[1]}]]`;
              const fig = docxFigByPlaceholder.get(placeholder);
              const assignedCode = fig
                ? existingFigures.find((f) => f.id === fig.id)?.code || fig.code
                : undefined;
              insertedDocBlocks.push({
                id: createId('tbb'),
                type: 'figure',
                pageNumber: 0,
                ...(fig ? { figureId: fig.id, figureCode: assignedCode } : {}),
                caption: fig?.caption || '',
                align: 'full',
                widthPct: 100,
              });
              cursor = m.index + m[0].length;
            }
            const after = md.slice(cursor).trim();
            if (after) {
              insertedDocBlocks.push({
                id: createId('tbb'),
                type: 'text',
                pageNumber: 0,
                content: after,
              });
            }

            if (!md.trim() && extracted.images.length > 0) {
              for (const emb of extracted.images) {
                const fig = docxFigByPlaceholder.get(emb.placeholder);
                const assignedCode = fig
                  ? existingFigures.find((f) => f.id === fig.id)?.code || fig.code
                  : undefined;
                insertedDocBlocks.push({
                  id: createId('tbb'),
                  type: 'figure',
                  pageNumber: 0,
                  ...(fig ? { figureId: fig.id, figureCode: assignedCode } : {}),
                  caption: fig?.caption || emb.alt || '',
                  align: 'full',
                  widthPct: 100,
                });
              }
            }
          } else {
            const rawTxt = await readPlainTextDocument(df);
            const txt = unwrapSoftWrappedMarkdownLines(rawTxt);
            if (!txt.trim()) {
              failedMessages.push(`"${df.name}" is empty.`);
              continue;
            }
            insertedDocBlocks.push({
              id: createId('tbb'),
              type: 'text',
              pageNumber: 0,
              content: txt.trim(),
            });
          }
        } catch (err) {
          failedMessages.push(
            err instanceof Error
              ? `Could not read "${df.name}": ${err.message}`
              : `Could not read "${df.name}".`
          );
        }
      }
    }

    if (insertedDocBlocks.length > 0) {
      let processedDocBlocks: TextbookConvertedBlock[];
      try {
        setAnalyzeProgress({
          kind: 'document',
          anchorIndex: activeSel.startLineIdx,
          current: 1,
          total: 1,
          stageLabel: 'scanning document',
        });
        const { fixedBlocks, errorMessage } = await runAiTextbookFormatFix(
          insertedDocBlocks,
          activeSel.startLineIdx,
          contextBefore,
          { singleStep: true, stageLabel: 'scanning document' }
        );
        processedDocBlocks = fixedBlocks;
        if (errorMessage) {
          failedMessages.push(`Imported text with original layout (${errorMessage})`);
        }
      } finally {
        if (!hasVisualFiles) {
          setAnalyzeProgress(null);
        }
      }

      const normalizedDocBlocks = dedupeAdjacentFigureCaptions(
        normalizeTextbookHeadingHierarchy(mergeContinuousTextbookBlocks(processedDocBlocks))
      );
      const outMeta = { insertedIds: [] as string[] };
      runningNodes = spliceIncomingBlocksAtSelection(
        runningNodes,
        activeSel,
        normalizedDocBlocks,
        outMeta
      );

      if (!hasVisualFiles) {
        markNodesAsMaterializing(outMeta.insertedIds);
        const nextSnapshot: TextbookSnapshot = {
          docNodes: runningNodes,
          figures: existingFigures,
          sourcePageCount: runningPageCount,
          selection: null,
        };
        setDocNodes(runningNodes);
        setFigures(existingFigures);
        latestRef.current = nextSnapshot;
        try {
          await persistSnapshot(nextSnapshot);
        } catch (err) {
          setSaveError((err as Error).message || 'Could not save textbook.');
        }
        if (failedMessages.length > 0) {
          setAnalyzeNotice(failedMessages[0]);
        }
        return;
      }

      const lastIdx = Math.max(0, runningNodes.length - 1);
      const lastNode = runningNodes[lastIdx];
      activeSel = {
        startLineIdx: lastIdx,
        startOffset: lastNode?.kind === 'line' ? lastNode.text.length : 0,
        endLineIdx: lastIdx,
        endOffset: lastNode?.kind === 'line' ? lastNode.text.length : 0,
      };
      setDocNodes(runningNodes);
      setFigures(existingFigures);
    } else if (!hasVisualFiles) {
      if (failedMessages.length > 0) {
        setAnalyzeNotice(failedMessages[0]);
      }
      return;
    }

    // 2) PDFs & Images -> Page-by-page scanning pipeline
    const visualFiles = sortImageFilesNaturally([...imageFiles, ...pdfFiles]);
    const rawPackageBlocks: TextbookConvertedBlock[] = [];
    let extractedBlockCount = 0;

    type PreparedItem = {
      name: string;
      dataUrl: string;
      mimeType: string;
      assignedPageNumber: number;
      itemIndex: number;
    };

    try {
      setAnalyzeProgress({
        kind: 'images',
        anchorIndex: activeSel.startLineIdx,
        current: 1,
        total: visualFiles.length,
        stageLabel:
          pdfFiles.length > 0
            ? 'preparing PDF pages…'
            : `scanning 1/${visualFiles.length}`,
      });

      const preparedItems: PreparedItem[] = [];
      let itemCounter = 0;

      for (const file of visualFiles) {
        if (isPdfFile(file)) {
          try {
            const pages = await renderPdfToPageImages(file, {
              maxEdge: 2000,
              onPageProgress: (curPage, totalPages) => {
                setAnalyzeProgress({
                  kind: 'images',
                  anchorIndex: activeSel.startLineIdx,
                  current: curPage,
                  total: totalPages,
                  stageLabel: `rendering PDF ${curPage}/${totalPages}`,
                });
              },
            });
            if (pages.length === 0) {
              failedMessages.push(`"${file.name}" has no readable pages.`);
              continue;
            }
            for (const page of pages) {
              preparedItems.push({
                name: `${file.name} (p.${page.pageNumber})`,
                dataUrl: page.dataUrl,
                mimeType: page.mimeType,
                assignedPageNumber: runningPageCount + itemCounter + 1,
                itemIndex: itemCounter,
              });
              itemCounter++;
            }
          } catch (err) {
            failedMessages.push(
              err instanceof Error
                ? `Could not render PDF "${file.name}": ${err.message}`
                : `Could not render PDF "${file.name}".`
            );
          }
          continue;
        }

        try {
          const rawDataUrl = await readFileAsDataUrl(file);
          const normalizedMime = normalizeImageMimeType(file.type, file.name);
          const prepared = await preparePageImageDataUrl(rawDataUrl, normalizedMime);
          preparedItems.push({
            name: file.name || 'image',
            dataUrl: prepared.dataUrl,
            mimeType: prepared.mimeType,
            assignedPageNumber: runningPageCount + itemCounter + 1,
            itemIndex: itemCounter,
          });
          itemCounter++;
        } catch (err) {
          failedMessages.push(
            err instanceof Error
              ? err.message
              : `Could not prepare image "${file.name || 'image'}".`
          );
        }
      }

      if (preparedItems.length === 0) {
        if (insertedDocBlocks.length > 0) {
          await persistSnapshot({
            docNodes: runningNodes,
            figures: existingFigures,
            sourcePageCount: runningPageCount,
          });
        }
        setAnalyzeNotice(
          failedMessages[0] || 'No readable pages or images could be prepared.'
        );
        return;
      }

      type BatchPlan = Awaited<ReturnType<typeof talkApi.planTextbookBatch>>;
      type PageGuidance = NonNullable<
        Parameters<typeof talkApi.analyzeTextbookPage>[0]['batchGuidance']
      >;
      const guidanceByItemIdx = new Map<number, PageGuidance>();

      if (preparedItems.length > 1) {
        const PLAN_CHUNK = 8;
        const initialContext = extractTextbookContextHint(contextBefore);
        for (let start = 0; start < preparedItems.length; start += PLAN_CHUNK) {
          const slice = preparedItems.slice(start, start + PLAN_CHUNK);
          try {
            const plan: BatchPlan = await talkApi.planTextbookBatch({
              pages: slice.map((item) => ({
                imageDataUrl: item.dataUrl,
                mimeType: item.mimeType,
                pageNumber: item.assignedPageNumber,
              })),
              documentContext: initialContext || undefined,
              model: geminiModelRef.current,
            });
            slice.forEach((item, localIdx) => {
              const pagePlan =
                plan.pages.find((p) => p.pageIndex === localIdx) ?? plan.pages[localIdx];
              guidanceByItemIdx.set(item.itemIndex, {
                primaryLanguage: plan.primaryLanguage,
                chapterContext: plan.chapterContext,
                expectedPageKind: pagePlan?.pageKind,
                expectedSourceType: pagePlan?.sourceType,
              });
            });
          } catch {
            // Non-fatal
          }
        }
      }

      const totalItems = preparedItems.length;
      for (let idx = 0; idx < totalItems; idx++) {
        const item = preparedItems[idx];

        setAnalyzeProgress({
          kind: 'images',
          anchorIndex: activeSel.startLineIdx,
          current: idx + 1,
          total: totalItems,
          stageLabel: `scanning ${idx + 1}/${totalItems}`,
        });

        const pageBlocks: TextbookConvertedBlock[] = [];
        const nextPageNumber = runningPageCount + 1;
        const documentContext = extractTextbookContextHint([
          ...contextBefore,
          ...rawPackageBlocks,
        ]);
        const batchGuidance = guidanceByItemIdx.get(item.itemIndex);
        let analysis: Awaited<ReturnType<typeof talkApi.analyzeTextbookPage>> | null =
          null;
        let pageErr: unknown = null;

        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            analysis = await talkApi.analyzeTextbookPage({
              imageDataUrl: item.dataUrl,
              mimeType: item.mimeType,
              pageNumber: nextPageNumber,
              documentContext: documentContext || undefined,
              model: geminiModelRef.current,
              batchGuidance,
            });
            break;
          } catch (err) {
            pageErr = err;
            const msg = (err as Error)?.message || '';
            if (/GEMINI_API_KEY|not configured|401|403|400/i.test(msg)) {
              break;
            }
            if (attempt === 0) {
              await new Promise((r) => setTimeout(r, 900));
            }
          }
        }

        if (!analysis) {
          failedMessages.push(
            (pageErr as Error)?.message ||
              `Could not extract text from ${item.name || 'image'}.`
          );
        } else {
          const analyzedBlocks = Array.isArray(analysis.blocks) ? analysis.blocks : [];
          const boxIdRemap = new Map<string, string>();
          const resolvePageBoxId = (rawBoxId?: string): string | undefined => {
            if (!rawBoxId) return undefined;
            let mapped = boxIdRemap.get(rawBoxId);
            if (!mapped) {
              mapped = createId('box');
              boxIdRemap.set(rawBoxId, mapped);
            }
            return mapped;
          };
          for (const rawBlock of analyzedBlocks) {
            const mappedBoxId = resolvePageBoxId(rawBlock.boxId);
            if (rawBlock.type === 'figure') {
              pageBlocks.push({
                id: createId('tbb'),
                type: 'figure',
                pageNumber: nextPageNumber,
                caption: (rawBlock.caption || '').replace(/\s+/g, ' ').trim(),
                align: 'full',
                widthPct: 100,
                ...(mappedBoxId ? { boxId: mappedBoxId } : {}),
                ...(rawBlock.boxVariant ? { boxVariant: rawBlock.boxVariant } : {}),
              });
              continue;
            }
            if (rawBlock.type === 'text' && rawBlock.content?.trim()) {
              pageBlocks.push({
                id: createId('tbb'),
                type: 'text',
                pageNumber: nextPageNumber,
                content: rawBlock.content.trim(),
                ...(mappedBoxId ? { boxId: mappedBoxId } : {}),
                ...(rawBlock.boxVariant ? { boxVariant: rawBlock.boxVariant } : {}),
              });
            }
          }
          if (pageBlocks.length > 0) {
            extractedBlockCount += pageBlocks.length;
            runningPageCount = nextPageNumber;
            rawPackageBlocks.push(...pageBlocks);
          }
        }
      }

      if (rawPackageBlocks.length > 0) {
        const { fixedBlocks: fixedPackageBlocks } = await runAiTextbookFormatFix(
          rawPackageBlocks,
          activeSel.startLineIdx,
          contextBefore
        );
        const normalizedPackage = dedupeAdjacentFigureCaptions(
          normalizeTextbookHeadingHierarchy(
            mergeContinuousTextbookBlocks(fixedPackageBlocks)
          )
        );
        const outMeta = { insertedIds: [] as string[] };
        runningNodes = spliceIncomingBlocksAtSelection(
          runningNodes,
          activeSel,
          normalizedPackage,
          outMeta
        );
        markNodesAsMaterializing(outMeta.insertedIds);

        const finalSnapshot: TextbookSnapshot = {
          docNodes: runningNodes,
          figures: existingFigures,
          sourcePageCount: runningPageCount,
          selection: null,
        };
        setDocNodes(runningNodes);
        setFigures(existingFigures);
        setSourcePageCount(runningPageCount);
        latestRef.current = finalSnapshot;
        await persistSnapshot(finalSnapshot);
      } else if (insertedDocBlocks.length > 0) {
        await persistSnapshot({
          docNodes: runningNodes,
          figures: existingFigures,
          sourcePageCount: runningPageCount,
        });
      }

      if (failedMessages.length > 0) {
        setAnalyzeNotice(`Could not extract text: ${failedMessages[0]}`);
      } else if (extractedBlockCount === 0) {
        setAnalyzeNotice('No readable text was found in the image.');
      }
    } catch (err) {
      setAnalyzeNotice((err as Error).message || 'Failed to extract text from file.');
    } finally {
      setAnalyzeProgress(null);
    }
  };

  // ============================================================================
  // Unified Always-Editable Canvas Event Handlers
  // ============================================================================

  const handleCanvasInput = (_e: FormEvent<HTMLDivElement>) => {
    if (isComposingRef.current || analyzeProgress) return;
    const canvasEl = flowRootRef.current;
    if (!canvasEl) return;

    const cur = latestRef.current;
    const prevNodes = cur.docNodes;
    const domSel = readDomSelectionFromCanvas(canvasEl, prevNodes, lineRefs.current);

    let changed = false;
    let delta = 0;
    const nextNodes = prevNodes.map((node) => {
      if (node.kind !== 'line') return node;
      const el = lineRefs.current[node.id];
      if (!el || !canvasEl.contains(el)) return node;
      const domText = readSpanPlainText(el);
      const domBold = readSpanBoldRanges(el);
      if (
        domText !== node.text ||
        !areBoldRangesEqual(domBold, normalizeBoldRanges(node.boldRanges, node.text.length))
      ) {
        changed = true;
        delta += domText.length - node.text.length;
        return {
          ...node,
          text: domText,
          ...(domBold ? { boldRanges: domBold } : { boldRanges: undefined }),
        };
      }
      return node;
    });

    if (!changed) return;

    const isBulk = Math.abs(delta) > 1;
    commitDocUpdate(nextNodes, domSel, {
      undoMode: isBulk ? 'immediate' : 'typing',
      typingKind: delta < 0 ? 'delete' : 'insert',
      immediateSave: false,
    });
  };

  const handleCanvasKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'BUTTON')) {
      return;
    }
    if (analyzeProgress) {
      e.preventDefault();
      return;
    }

    if (e.nativeEvent.isComposing || isComposingRef.current) return;

    const canvasEl = flowRootRef.current;
    if (!canvasEl) return;

    // Ctrl+A / Cmd+A selects ENTIRE textbook text cleanly across every title/list/paragraph
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'a') {
      e.preventDefault();
      const bounds = getAllLineBounds(latestRef.current.docNodes);
      if (bounds) {
        restoreDomSelectionInCanvas(canvasEl, latestRef.current.docNodes, lineRefs.current, {
          startLineIdx: bounds.firstIdx,
          startOffset: 0,
          endLineIdx: bounds.lastIdx,
          endOffset: bounds.lastLen,
        });
      }
      return;
    }

    const curNodes = latestRef.current.docNodes;
    const sel = readDomSelectionFromCanvas(canvasEl, curNodes, lineRefs.current);
    if (!sel) return;

    // Tab / Shift+Tab indentation
    if (e.key === 'Tab') {
      e.preventDefault();
      const res = applyDocTab(curNodes, sel, e.shiftKey);
      commitDocUpdate(res.nodes, res.selection, { undoMode: 'immediate' });
      return;
    }

    // Enter
    if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      const res = applyDocEnter(curNodes, sel, () => createId('tbb'), e.shiftKey);
      commitDocUpdate(res.nodes, res.selection, { undoMode: 'immediate' });
      return;
    }

    // Backspace across lines or at offset 0 (unformat / merge with previous line)
    if (e.key === 'Backspace' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const res = applyDocBackspace(curNodes, sel, () => createId('tbb'));
      if (res) {
        e.preventDefault();
        commitDocUpdate(res.nodes, res.selection, { undoMode: 'immediate' });
      }
      return;
    }

    // Delete across lines or at end of line
    if (e.key === 'Delete' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const res = applyDocForwardDelete(curNodes, sel, () => createId('tbb'));
      if (res) {
        e.preventDefault();
        commitDocUpdate(res.nodes, res.selection, { undoMode: 'immediate' });
      }
      return;
    }

    // Printable key typed while a multi-line selection (including Ctrl+A) is active
    if (
      sel.startLineIdx !== sel.endLineIdx &&
      e.key.length === 1 &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey
    ) {
      e.preventDefault();
      const cleared = deleteDocSelection(curNodes, sel, () => createId('tbb'));
      const inserted = insertPastedTextIntoDoc(
        cleared.nodes,
        cleared.selection,
        e.key,
        () => createId('tbb')
      );
      commitDocUpdate(inserted.nodes, inserted.selection, { undoMode: 'immediate' });
    }
  };

  const handleCanvasCopy = (e: ClipboardEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) {
      return;
    }
    const sel = readDomSelectionFromCanvas(
      flowRootRef.current,
      latestRef.current.docNodes,
      lineRefs.current
    );
    if (!sel) return;
    if (sel.startLineIdx === sel.endLineIdx && sel.startOffset === sel.endOffset) {
      return;
    }
    e.preventDefault();
    const text = serializeDocRangeToPlainText(latestRef.current.docNodes, sel);
    e.clipboardData.setData('text/plain', text);
  };

  const handleCanvasCut = (e: ClipboardEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) {
      return;
    }
    const sel = readDomSelectionFromCanvas(
      flowRootRef.current,
      latestRef.current.docNodes,
      lineRefs.current
    );
    if (!sel) return;
    if (sel.startLineIdx === sel.endLineIdx && sel.startOffset === sel.endOffset) {
      return;
    }
    e.preventDefault();
    const text = serializeDocRangeToPlainText(latestRef.current.docNodes, sel);
    e.clipboardData.setData('text/plain', text);
    const res = deleteDocSelection(latestRef.current.docNodes, sel, () => createId('tbb'));
    commitDocUpdate(res.nodes, res.selection, {
      undoMode: 'immediate',
      immediateSave: true,
    });
  };

  const handleCanvasPaste = (e: ClipboardEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) {
      return;
    }
    if (analyzeProgress) {
      e.preventDefault();
      return;
    }

    const sel = getCurrentOrEndSelection();
    const pastedFiles = clipboardPayloadToFiles(e.clipboardData);
    if (pastedFiles.length > 0) {
      e.preventDefault();
      e.stopPropagation();
      void processDroppedFiles(pastedFiles, sel);
      return;
    }

    const plain = e.clipboardData?.getData('text/plain');
    if (plain && plain.length > 0) {
      const pastedUrls = extractStandaloneUrlsFromPaste(plain);
      if (pastedUrls && pastedUrls.length > 0) {
        e.preventDefault();
        e.stopPropagation();
        void processWebsiteUrls(pastedUrls, sel);
        return;
      }

      e.preventDefault();
      e.stopPropagation();
      const res = insertPastedTextIntoDoc(
        latestRef.current.docNodes,
        sel,
        plain,
        () => createId('tbb')
      );
      commitDocUpdate(res.nodes, res.selection, {
        undoMode: 'immediate',
        immediateSave: true,
      });
    }
  };

  const processFilesRef = useRef(processDroppedFiles);
  processFilesRef.current = processDroppedFiles;
  const processUrlsRef = useRef(processWebsiteUrls);
  processUrlsRef.current = processWebsiteUrls;

  useEffect(() => {
    const onWindowPaste = (e: globalThis.ClipboardEvent) => {
      if (e.defaultPrevented) return;
      const target = e.target as HTMLElement | null;
      if (target) {
        if (sectionRef.current?.contains(target)) return;
        if (
          target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable
        ) {
          return;
        }
      }
      const pastedFiles = clipboardPayloadToFiles(e.clipboardData);
      if (pastedFiles.length > 0) {
        e.preventDefault();
        void processFilesRef.current(pastedFiles);
        return;
      }
      const plain = e.clipboardData?.getData('text/plain');
      const pastedUrls = plain ? extractStandaloneUrlsFromPaste(plain) : null;
      if (pastedUrls && pastedUrls.length > 0) {
        e.preventDefault();
        void processUrlsRef.current(pastedUrls);
      }
    };
    window.addEventListener('paste', onWindowPaste);
    return () => window.removeEventListener('paste', onWindowPaste);
  }, []);

  // ============================================================================
  // Right-Click Context Menu
  // ============================================================================

  const handleCanvasContextMenu = (e: ReactMouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    if (target?.closest('figure')) return;
    if (analyzeProgress) return;

    const nodes = latestRef.current.docNodes;
    let sel = readDomSelectionFromCanvas(flowRootRef.current, nodes, lineRefs.current);

    if (!sel) {
      const clickedLineEl = target?.closest('[data-line-id]') as HTMLElement | null;
      const clickedId = clickedLineEl?.dataset.lineId;
      const clickedIdx = clickedId ? nodes.findIndex((n) => n.id === clickedId) : -1;
      const fallbackIdx =
        clickedIdx !== -1
          ? clickedIdx
          : nodes.findIndex((n) => n.kind === 'line');
      if (fallbackIdx === -1) return;
      sel = {
        startLineIdx: fallbackIdx,
        startOffset: 0,
        endLineIdx: fallbackIdx,
        endOffset: 0,
      };
    } else {
      // Check if cursor right-clicked on a DIFFERENT line when selection is collapsed
      const isCollapsed =
        sel.startLineIdx === sel.endLineIdx && sel.startOffset === sel.endOffset;
      if (isCollapsed) {
        const clickedLineEl = target?.closest('[data-line-id]') as HTMLElement | null;
        const clickedId = clickedLineEl?.dataset.lineId;
        const clickedIdx = clickedId ? nodes.findIndex((n) => n.id === clickedId) : -1;
        if (clickedIdx !== -1 && clickedIdx !== sel.startLineIdx) {
          sel = {
            startLineIdx: clickedIdx,
            startOffset: 0,
            endLineIdx: clickedIdx,
            endOffset: 0,
          };
        }
      }
    }

    e.preventDefault();
    const startNode = nodes[sel.startLineIdx];
    const activeStyle: TextbookDocLineStyle =
      startNode && startNode.kind === 'line' ? startNode.style : 'normal';
    const activeIndent =
      startNode && startNode.kind === 'line' ? startNode.indent : 0;
    const hasTextSelection =
      sel.startLineIdx !== sel.endLineIdx || sel.startOffset !== sel.endOffset;

    const pos = clampContextMenuPosition(
      e.clientX,
      e.clientY,
      236,
      460,
      window.innerWidth,
      window.innerHeight
    );

    setContextMenu({
      x: pos.left,
      y: pos.top,
      selection: sel,
      activeStyle,
      activeIndent,
      hasTextSelection,
    });
  };

  const handleRunContextFormat = (command: TextbookDocFormatCommand) => {
    if (!contextMenu) return;
    const sel = contextMenu.selection;
    setContextMenu(null);
    const res = applyDocFormatCommand(
      latestRef.current.docNodes,
      sel,
      command,
      () => createId('tbb')
    );
    commitDocUpdate(res.nodes, res.selection, {
      undoMode: 'immediate',
      immediateSave: true,
    });
  };

  const handleCopyFromContextMenu = async () => {
    if (!contextMenu) return;
    const sel = contextMenu.selection;
    setContextMenu(null);
    const text = serializeDocRangeToPlainText(latestRef.current.docNodes, sel);
    if (text && navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(text);
      } catch {
        // Ignore clipboard fallback
      }
    }
    restoreDomSelectionInCanvas(
      flowRootRef.current,
      latestRef.current.docNodes,
      lineRefs.current,
      sel
    );
  };

  // ============================================================================
  // Figure Handlers & Drag Reordering
  // ============================================================================

  const openFilePickerForSlot = (nodeId: string) => {
    pendingPickerSlotIdRef.current = nodeId;
    if (slotFileInputRef.current) {
      slotFileInputRef.current.value = '';
      slotFileInputRef.current.click();
    }
  };

  const handleUpdateTableCell = (
    rowNodeId: string,
    existingCells: DocTableCell[],
    colIdx: number,
    colCount: number,
    nextText: string
  ) => {
    const cur = latestRef.current;
    const padded = Array.from({ length: colCount }, (_, idx) =>
      existingCells[idx] ? { ...existingCells[idx] } : { text: '' }
    );
    const cleaned = nextText.replace(/\r?\n/g, ' ').trim();
    padded[colIdx] = { text: cleaned };

    const updatedFields = serializeTableRowCellsToLineFields(padded);
    const nextNodes = cur.docNodes.map((n) =>
      n.id === rowNodeId && n.kind === 'line'
        ? {
            ...n,
            text: updatedFields.text,
            ...(updatedFields.boldRanges
              ? { boldRanges: updatedFields.boldRanges }
              : { boldRanges: undefined }),
          }
        : n
    );

    commitDocUpdate(nextNodes, null, {
      undoMode: 'immediate',
      immediateSave: true,
    });
  };

  const handleUpdateFigureCaption = (nodeId: string, nextCaption: string) => {
    const cur = latestRef.current;
    const targetNode = cur.docNodes.find(
      (n): n is TextbookDocFigureNode => n.id === nodeId && n.kind === 'figure'
    );
    if (!targetNode) return;
    const prevCaption = targetNode.caption ?? '';
    const delta = nextCaption.length - prevCaption.length;
    const isBulk =
      Math.abs(delta) > 1 || (prevCaption.length > 0 && nextCaption.length === 0);

    const nextNodes = cur.docNodes.map((n) =>
      n.id === nodeId && n.kind === 'figure' ? { ...n, caption: nextCaption } : n
    );
    const nextFigures = targetNode.figureId
      ? cur.figures.map((f) =>
          f.id === targetNode.figureId
            ? {
                ...f,
                caption: nextCaption,
                image: { ...f.image, caption: nextCaption },
              }
            : f
        )
      : cur.figures;

    commitDocUpdate(nextNodes, null, {
      undoMode: isBulk ? 'immediate' : 'typing',
      typingKind: delta < 0 ? 'delete' : 'insert',
      immediateSave: false,
      nextFigures,
    });
  };

  const handleFillFigureSlot = async (nodeId: string, file: File) => {
    if (!isImageFile(file)) {
      setAnalyzeNotice('Please drop or choose an image file for that image box.');
      return;
    }

    try {
      const rawDataUrl = await readFileAsDataUrl(file);
      const normalizedMime = normalizeImageMimeType(file.type, file.name);
      const prepared = await preparePageImageDataUrl(rawDataUrl, normalizedMime, 1600);

      const cur = latestRef.current;
      const targetNode = cur.docNodes.find(
        (n): n is TextbookDocFigureNode => n.id === nodeId && n.kind === 'figure'
      );
      if (!targetNode) return;

      const existingFig = targetNode.figureId
        ? cur.figures.find((f) => f.id === targetNode.figureId)
        : undefined;
      const resolvedCaption = (
        targetNode.caption ??
        existingFig?.caption ??
        cleanImageLabel(file.name) ??
        ''
      ).trim();

      let nextFigures: TextbookFigure[];
      let figId: string;
      let code: string;

      if (existingFig) {
        figId = existingFig.id;
        code =
          existingFig.code ||
          targetNode.figureCode ||
          getNextTextbookImageCode(cur.figures);
        nextFigures = cur.figures.map((f) =>
          f.id === existingFig.id
            ? {
                ...f,
                code,
                caption: resolvedCaption,
                image: {
                  ...f.image,
                  id: figId,
                  kind: 'image',
                  name: file.name || f.image.name || `${code}.jpg`,
                  mimeType: prepared.mimeType,
                  dataUrl: prepared.dataUrl,
                  textbookCode: code,
                  caption: resolvedCaption,
                  pageNumber: targetNode.pageNumber,
                },
              }
            : f
        );
      } else {
        figId = createId('tbfig');
        code = getNextTextbookImageCode(cur.figures);
        const newFig: TextbookFigure = {
          id: figId,
          code,
          pageNumber: targetNode.pageNumber,
          caption: resolvedCaption,
          image: {
            id: figId,
            kind: 'image',
            name: file.name || `${code}.jpg`,
            mimeType: prepared.mimeType,
            dataUrl: prepared.dataUrl,
            textbookCode: code,
            caption: resolvedCaption,
            pageNumber: targetNode.pageNumber,
          },
        };
        nextFigures = normalizeTextbookFigureCodes([...cur.figures, newFig]);
      }

      const assignedCode =
        nextFigures.find((f) => f.id === figId)?.code || code;
      const nextNodes = cur.docNodes.map((n) =>
        n.id === nodeId && n.kind === 'figure'
          ? {
              ...n,
              figureId: figId,
              figureCode: assignedCode,
              caption: resolvedCaption,
            }
          : n
      );

      setAnalyzeNotice(null);
      setSelectedFigureId(nodeId);
      commitDocUpdate(nextNodes, null, {
        undoMode: 'immediate',
        immediateSave: true,
        nextFigures,
      });
    } catch (err) {
      setAnalyzeNotice(
        (err as Error).message || 'Could not load that image into the box.'
      );
    }
  };

  const handleClearFigureImage = (nodeId: string) => {
    const cur = latestRef.current;
    const targetNode = cur.docNodes.find(
      (n): n is TextbookDocFigureNode => n.id === nodeId && n.kind === 'figure'
    );
    if (!targetNode) return;
    const removedFigId = targetNode.figureId;
    const nextNodes: TextbookDocNode[] = cur.docNodes.map((n) => {
      if (n.id !== nodeId || n.kind !== 'figure') return n;
      const { figureId: _fId, figureCode: _fCode, ...rest } = n;
      return rest;
    });
    const stillUsed = removedFigId
      ? nextNodes.some((n) => n.kind === 'figure' && n.figureId === removedFigId)
      : false;
    const nextFigures =
      removedFigId && !stillUsed
        ? cur.figures.filter((f) => f.id !== removedFigId)
        : cur.figures;

    commitDocUpdate(nextNodes, null, {
      undoMode: 'immediate',
      immediateSave: true,
      nextFigures,
    });
  };

  const handleRemoveFigure = (nodeId: string) => {
    const cur = latestRef.current;
    const targetNode = cur.docNodes.find(
      (n): n is TextbookDocFigureNode => n.id === nodeId && n.kind === 'figure'
    );
    if (!targetNode) return;
    const removedFigId = targetNode.figureId;
    const nextNodes = cur.docNodes.filter((n) => n.id !== nodeId);
    const stillUsed = removedFigId
      ? nextNodes.some((n) => n.kind === 'figure' && n.figureId === removedFigId)
      : false;
    const nextFigures =
      removedFigId && !stillUsed
        ? cur.figures.filter((f) => f.id !== removedFigId)
        : cur.figures;
    setSelectedFigureId(null);
    commitDocUpdate(nextNodes, null, {
      undoMode: 'immediate',
      immediateSave: true,
      nextFigures,
    });
  };

  useEffect(() => {
    if (!selectedFigureId || lightboxFigure) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSelectedFigureId(null);
        return;
      }
      if (e.key !== 'Delete' && e.key !== 'Backspace') return;
      const active = document.activeElement as HTMLElement | null;
      if (active) {
        const tag = active.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || active.isContentEditable) {
          return;
        }
      }
      const target = latestRef.current.docNodes.find(
        (n) => n.id === selectedFigureId && n.kind === 'figure'
      );
      if (target) {
        e.preventDefault();
        handleRemoveFigure(target.id);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedFigureId, lightboxFigure]);

  const startFigurePointerDrag = (
    e: ReactPointerEvent<HTMLElement>,
    nodeId: string
  ) => {
    if (e.button !== 0) return;

    const startX = e.clientX;
    const startY = e.clientY;
    const threshold = 6;
    let dragActive = false;

    const onMove = (moveEvent: PointerEvent) => {
      if (!dragActive) {
        if (Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) < threshold) {
          return;
        }
        const curSnap = latestRef.current;
        const startIdx = curSnap.docNodes.findIndex(
          (n) => n.id === nodeId && n.kind === 'figure'
        );
        if (startIdx === -1) return;
        const dragNode = curSnap.docNodes[startIdx] as TextbookDocFigureNode;
        const fig = curSnap.figures.find((f) => f.id === dragNode.figureId);
        const figEl = nodeRefs.current[nodeId];
        if (!fig?.image.dataUrl || !figEl) return;

        const rect = figEl.getBoundingClientRect();
        const startFlowTop = flowRootRef.current?.getBoundingClientRect().top ?? 0;
        const startScrollTop = scrollContainerRef.current?.scrollTop ?? 0;
        const curFiguresBefore = curSnap.docNodes
          .slice(0, startIdx + 1)
          .filter((n) => n.kind === 'figure').length;
        const figCode = fig.code || dragNode.figureCode;
        const imageLabel = formatTextbookImageLabel(
          figCode,
          Math.max(1, curFiguresBefore)
        );
        const baseNodes = curSnap.docNodes.filter((n) => n.id !== nodeId);

        const initialDrag: ActiveFigureDragState = {
          nodeId,
          figureId: fig.id,
          src: fig.image.dataUrl,
          caption: dragNode.caption ?? fig.caption ?? '',
          imageLabel,
          pageNumber: fig.pageNumber,
          figCode,
          startRect: {
            left: rect.left,
            top: rect.top,
            width: rect.width,
            height: rect.height,
          },
          startFlowTop,
          startCardTopInFlow: rect.top - startFlowTop,
          startScrollTop,
          baseHeightPx: Math.max(88, Math.round(rect.height)),
          baseNodes,
          targets: null,
          targetIdx: 0,
        };

        dragActive = true;
        suppressFigureClickRef.current = true;
        window.getSelection()?.removeAllRanges();
        activeFigureDragRef.current = initialDrag;
        setActiveFigureDrag(initialDrag);
        setSelectedFigureId(nodeId);
      }

      const curDrag = activeFigureDragRef.current;
      if (!curDrag) return;

      const dx = moveEvent.clientX - startX;
      const dy = moveEvent.clientY - startY;
      if (dragFloatingCardRef.current) {
        dragFloatingCardRef.current.style.transform = `translate3d(${dx}px, ${dy}px, 0) scale(1.01)`;
      }

      const curFlowTop = flowRootRef.current?.getBoundingClientRect().top ?? curDrag.startFlowTop;
      const cardMidY = curDrag.startRect.top + dy - curFlowTop + curDrag.startRect.height * 0.45;
      const targets = curDrag.targets;
      if (!targets || targets.length === 0) return;

      let nextIdx = targets.length - 1;
      for (let i = 0; i < targets.length; i++) {
        const mid = (targets[i].top + targets[i].bottom) / 2;
        if (cardMidY < mid) {
          nextIdx = i;
          break;
        }
      }

      if (nextIdx !== curDrag.targetIdx) {
        const updatedDrag: ActiveFigureDragState = {
          ...curDrag,
          targetIdx: nextIdx,
        };
        activeFigureDragRef.current = updatedDrag;
        setActiveFigureDrag(updatedDrag);
      }
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      if (dragActive) {
        const dragState = activeFigureDragRef.current;
        activeFigureDragRef.current = null;
        setActiveFigureDrag(null);
        if (dragState && dragState.targets) {
          const cur = latestRef.current;
          const draggedNode = cur.docNodes.find(
            (n) => n.id === dragState.nodeId && n.kind === 'figure'
          );
          if (draggedNode) {
            const without = cur.docNodes.filter((n) => n.id !== dragState.nodeId);
            const insertAt = Math.max(
              0,
              Math.min(
                without.length,
                dragState.targets[dragState.targetIdx]?.nodeIndex ?? without.length
              )
            );
            without.splice(insertAt, 0, draggedNode);
            commitDocUpdate(recomputeListMarkers(without), null, {
              undoMode: 'immediate',
              immediateSave: true,
            });
          }
        }
        requestAnimationFrame(() => {
          suppressFigureClickRef.current = false;
        });
      }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  // ============================================================================
  // Drag & Drop Files / URLs / Plain Text into Canvas
  // ============================================================================

  const handleExternalDragOver = (e: DragEvent<HTMLElement>) => {
    if (activeFigureDrag !== null) {
      e.preventDefault();
      return;
    }
    const types = Array.from(e.dataTransfer?.types || []);
    const hasDroppable =
      types.includes('Files') || types.includes('text/plain') || types.includes('text/uri-list');
    if (!hasDroppable) return;
    e.preventDefault();
    setDragOverSlotNodeId(null);
    if (!analyzeProgress) setIsDraggingFiles(true);
  };

  const handleExternalDrop = (e: DragEvent<HTMLElement>) => {
    e.preventDefault();
    setIsDraggingFiles(false);
    setDragOverSlotNodeId(null);
    if (analyzeProgress) return;

    if (e.dataTransfer?.files?.length) {
      void processDroppedFiles(e.dataTransfer.files);
      return;
    }
    const uriList = e.dataTransfer?.getData('text/uri-list');
    const plainText = e.dataTransfer?.getData('text/plain');
    const droppedUrls = extractUrlsFromDropData(uriList, plainText);
    if (droppedUrls && droppedUrls.length > 0) {
      void processWebsiteUrls(droppedUrls);
      return;
    }
    if (plainText && plainText.trim()) {
      const sel = getCurrentOrEndSelection();
      const res = insertPastedTextIntoDoc(
        latestRef.current.docNodes,
        sel,
        plainText,
        () => createId('tbb')
      );
      commitDocUpdate(res.nodes, res.selection, {
        undoMode: 'immediate',
        immediateSave: true,
      });
    }
  };

  // ============================================================================
  // Derived Tree & Direction Metrics
  // ============================================================================

  const visibleNodes = activeFigureDrag ? activeFigureDrag.baseNodes : docNodes;
  const figureMap = new Map(figures.map((f) => [f.id, f]));
  const isAnalyzing = analyzeProgress !== null;

  const figureLabelByNodeId = new Map<string, string>();
  let figureSeq = 0;
  for (const n of visibleNodes) {
    if (n.kind !== 'figure' || !n.figureId) continue;
    const f = figureMap.get(n.figureId);
    if (!f || !f.image.dataUrl) continue;
    figureSeq++;
    figureLabelByNodeId.set(
      n.id,
      formatTextbookImageLabel(f.code || n.figureCode, figureSeq)
    );
  }

  const documentDir = useMemo<TextDirection>(() => {
    const sample = visibleNodes
      .map((n) => (n.kind === 'line' ? n.text : n.caption || ''))
      .filter(Boolean)
      .join('\n');
    if (!sample.trim()) return 'ltr';
    return detectDocumentDirection(sample);
  }, [visibleNodes]);

  const visualTree = useMemo(() => buildDocVisualTree(visibleNodes), [visibleNodes]);

  const isDocVisuallyEmpty = useMemo(
    () =>
      visibleNodes.every(
        (n) => n.kind === 'line' && n.style === 'normal' && n.text.length === 0
      ),
    [visibleNodes]
  );

  const dragTargetNodeIndex =
    activeFigureDrag && activeFigureDrag.targets
      ? activeFigureDrag.targets[activeFigureDrag.targetIdx]?.nodeIndex ?? null
      : null;

  const renderExactDragPlaceholder = () => {
    if (!activeFigureDrag) return null;
    return (
      <motion.div
        key="__drag-target-slot__"
        contentEditable={false}
        layout
        transition={SPRING_LAYOUT}
        initial={{ opacity: 0, scale: 0.98 }}
        animate={{ opacity: 1, scale: 1 }}
        aria-hidden="true"
        data-drag-placeholder="true"
        style={{ height: `${Math.max(96, activeFigureDrag.baseHeightPx)}px` }}
        className="clear-both w-full my-3 relative rounded-lg border-2 border-dashed border-sky-500 bg-sky-50/75 dark:bg-sky-950/35 flex items-center justify-center pointer-events-none select-none"
      >
        <span className="inline-flex items-center rounded-md bg-white/95 dark:bg-slate-900/95 border border-sky-200 dark:border-sky-800 px-2.5 py-1 text-xs font-medium text-sky-700 dark:text-sky-300 shadow-2xs">
          Drop image here
        </span>
      </motion.div>
    );
  };

  // ============================================================================
  // Render Helpers for 2px Curved Boxes + Downward Rails + Figures
  // ============================================================================

  const registerLineRef = (lineId: string, el: HTMLElement | null) => {
    lineRefs.current[lineId] = el;
  };

  const renderFigureNode = (node: TextbookDocFigureNode, nodeIdx: number) => {
    const fig = node.figureId ? figureMap.get(node.figureId) : undefined;
    const hasFilledImage = Boolean(fig && fig.image.dataUrl);
    const figCode = fig?.code || node.figureCode;
    const imageLabel =
      figureLabelByNodeId.get(node.id) || formatTextbookImageLabel(figCode, 1);
    const captionValue = node.caption ?? fig?.caption ?? '';
    const isSelected = selectedFigureId === node.id;
    const isSlotDropActive = dragOverSlotNodeId === node.id;
    const showPlaceholderBefore = dragTargetNodeIndex === nodeIdx;

    const handleBoxDragOver = (e: DragEvent<HTMLElement>) => {
      if (activeFigureDrag !== null) return;
      const types = Array.from(e.dataTransfer?.types || []);
      if (types.includes('Files') || types.includes('text/uri-list')) {
        e.preventDefault();
        e.stopPropagation();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
        setIsDraggingFiles(false);
        setDragOverSlotNodeId(node.id);
      }
    };

    const handleBoxDragLeave = (e: DragEvent<HTMLElement>) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node)) {
        setDragOverSlotNodeId((prev) => (prev === node.id ? null : prev));
      }
    };

    const handleBoxDrop = (e: DragEvent<HTMLElement>) => {
      e.preventDefault();
      e.stopPropagation();
      setDragOverSlotNodeId(null);
      setIsDraggingFiles(false);
      if (isAnalyzing) return;
      const droppedFiles = Array.from(e.dataTransfer?.files || []);
      const imgFile = droppedFiles.find(isImageFile) || droppedFiles[0];
      if (imgFile) {
        void handleFillFigureSlot(node.id, imgFile);
        return;
      }
      const clipboardFallback = clipboardPayloadToImageFiles(e.dataTransfer);
      if (clipboardFallback[0]) {
        void handleFillFigureSlot(node.id, clipboardFallback[0]);
      }
    };

    const handleBoxPaste = (e: ClipboardEvent<HTMLElement>) => {
      const targetEl = e.target as HTMLElement | null;
      if (targetEl?.tagName === 'INPUT' || targetEl?.tagName === 'TEXTAREA') {
        const pastedInInput = clipboardPayloadToImageFiles(e.clipboardData);
        if (pastedInInput.length === 0) return;
      }
      const pastedImages = clipboardPayloadToImageFiles(e.clipboardData);
      if (pastedImages.length > 0) {
        e.preventDefault();
        e.stopPropagation();
        void handleFillFigureSlot(node.id, pastedImages[0]);
      }
    };

    if (!hasFilledImage) {
      return (
        <div key={node.id} contentEditable={false} className="select-none">
          {showPlaceholderBefore ? renderExactDragPlaceholder() : null}
          <figure
            ref={(el) => {
              nodeRefs.current[node.id] = el;
            }}
            tabIndex={0}
            aria-selected={isSelected}
            aria-label={`Waiting image box: ${captionValue || 'Untitled figure'}`}
            data-figure-placeholder="true"
            onClick={(e) => {
              e.stopPropagation();
              setSelectedFigureId(node.id);
            }}
            onPaste={handleBoxPaste}
            onDragOver={handleBoxDragOver}
            onDragLeave={handleBoxDragLeave}
            onDrop={handleBoxDrop}
            onKeyDown={(e) => e.stopPropagation()}
            onCopy={(e) => e.stopPropagation()}
            onCut={(e) => e.stopPropagation()}
            className={`group relative my-3 rounded-[12px] border-2 transition-all focus:outline-none ${
              isSlotDropActive
                ? 'border-solid border-sky-500 bg-sky-50/90 dark:bg-sky-950/55 ring-4 ring-sky-500/20'
                : isSelected
                  ? 'border-dashed border-sky-500 bg-sky-50/35 dark:bg-sky-950/20 ring-2 ring-sky-500/20'
                  : 'border-dashed border-slate-300 dark:border-slate-700 bg-slate-50/75 dark:bg-slate-900/50 hover:border-sky-400/80'
            }`}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className={`absolute -top-2.5 right-2 z-30 flex items-center gap-0.5 rounded-md border border-slate-200 dark:border-slate-700 bg-white/95 dark:bg-slate-900/95 px-1 py-0.5 shadow-xs transition-opacity ${
                isSelected
                  ? 'opacity-100 pointer-events-auto'
                  : 'opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto'
              }`}
            >
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => handleRemoveFigure(node.id)}
                aria-label="Remove image box"
                title="Remove image box"
                className="h-5 w-5 rounded text-slate-400 hover:bg-red-50 dark:hover:bg-red-950/40 hover:text-red-600 dark:hover:text-red-400 inline-flex items-center justify-center"
              >
                <Trash2 className="w-3 h-3" />
              </button>
            </div>

            <div className="px-4 py-6 flex flex-col items-center justify-center text-center gap-2">
              <div className="w-9 h-9 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 flex items-center justify-center text-sky-600 dark:text-sky-400">
                <ImagePlus className="w-4.5 h-4.5" />
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Drop an image here, press{' '}
                <kbd className="px-1 py-0.5 rounded bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-mono text-[10px]">
                  Ctrl+V
                </kbd>
                , or{' '}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    openFilePickerForSlot(node.id);
                  }}
                  className="font-semibold text-sky-600 dark:text-sky-400 hover:underline cursor-pointer"
                >
                  choose image
                </button>
              </p>
            </div>

            <figcaption className="border-t border-slate-200/80 dark:border-slate-700/70 bg-white/75 dark:bg-slate-900/75 rounded-b-[10px] px-3 py-1.5">
              <input
                type="text"
                dir="auto"
                aria-label="Image box subtitle"
                value={captionValue}
                onClick={(e) => {
                  e.stopPropagation();
                  setSelectedFigureId(node.id);
                }}
                onKeyDown={(e) => e.stopPropagation()}
                onChange={(e) => handleUpdateFigureCaption(node.id, e.target.value)}
                placeholder="Add subtitle for this image…"
                className="bidi-plaintext w-full bg-transparent text-xs font-medium text-slate-700 dark:text-slate-200 placeholder:text-slate-400 text-center rounded px-1.5 py-0.5 focus:outline-none focus:bg-white dark:focus:bg-slate-900"
              />
            </figcaption>
          </figure>
        </div>
      );
    }

    return (
      <div key={node.id} contentEditable={false} className="select-none">
        {showPlaceholderBefore ? renderExactDragPlaceholder() : null}
        <motion.figure
          layout={!activeFigureDrag}
          transition={{ layout: SPRING_LAYOUT }}
          ref={(el) => {
            nodeRefs.current[node.id] = el;
          }}
          tabIndex={0}
          aria-selected={isSelected}
          aria-label={`${captionValue || imageLabel}`}
          data-figure-code={figCode || ''}
          data-figure-label={imageLabel}
          onClick={(e) => {
            e.stopPropagation();
            setSelectedFigureId(node.id);
          }}
          onPaste={handleBoxPaste}
          onDragOver={handleBoxDragOver}
          onDragLeave={handleBoxDragLeave}
          onDrop={handleBoxDrop}
          onKeyDown={(e) => e.stopPropagation()}
          onCopy={(e) => e.stopPropagation()}
          onCut={(e) => e.stopPropagation()}
          className={`group relative my-3 rounded-[12px] border-2 bg-white dark:bg-slate-950 overflow-visible focus:outline-none transition-all ${
            isSlotDropActive
              ? 'border-sky-500 ring-4 ring-sky-500/20'
              : isSelected
                ? 'border-sky-500 ring-2 ring-sky-500/20 shadow-sm'
                : 'border-slate-200 dark:border-slate-700/80 hover:border-slate-300 dark:hover:border-slate-600'
          }`}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className={`absolute -top-2.5 right-2 z-30 flex items-center gap-0.5 rounded-md border border-slate-200 dark:border-slate-700 bg-white/95 dark:bg-slate-900/95 px-1 py-0.5 shadow-xs transition-opacity ${
              isSelected
                ? 'opacity-100 pointer-events-auto'
                : 'opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto'
            }`}
          >
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => openFilePickerForSlot(node.id)}
              aria-label="Replace image"
              title="Replace image"
              className="h-5 px-1.5 rounded text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center gap-1"
            >
              <Upload className="w-3 h-3" />
              <span>Replace</span>
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => handleClearFigureImage(node.id)}
              aria-label="Clear image"
              title="Clear image"
              className="h-5 w-5 rounded text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center justify-center"
            >
              <RotateCcw className="w-3 h-3" />
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => handleRemoveFigure(node.id)}
              aria-label="Remove image box"
              title="Remove image box"
              className="h-5 w-5 rounded text-slate-400 hover:bg-red-50 dark:hover:bg-red-950/40 hover:text-red-600 dark:hover:text-red-400 inline-flex items-center justify-center"
            >
              <Trash2 className="w-3 h-3" />
            </button>
          </div>

          <div className="p-2.5">
            <button
              type="button"
              onPointerDown={(e) => startFigurePointerDrag(e, node.id)}
              onClick={(e) => {
                e.stopPropagation();
                if (suppressFigureClickRef.current) return;
                setSelectedFigureId(node.id);
              }}
              onDoubleClick={(e) => {
                e.stopPropagation();
                setLightboxFigure({
                  src: fig!.image.dataUrl!,
                  caption: captionValue,
                  label: imageLabel,
                });
              }}
              className="block w-full overflow-hidden rounded-md bg-slate-50/50 dark:bg-slate-950 cursor-grab active:cursor-grabbing select-none"
            >
              <img
                src={fig!.image.dataUrl}
                alt={captionValue || imageLabel}
                draggable={false}
                referrerPolicy="no-referrer"
                className="w-full max-h-[26rem] object-contain select-none pointer-events-none"
              />
            </button>

            <figcaption className="mt-1.5 flex items-center text-xs">
              <input
                type="text"
                dir="auto"
                aria-label={`Title for ${imageLabel}`}
                value={captionValue}
                onClick={(e) => {
                  e.stopPropagation();
                  setSelectedFigureId(node.id);
                }}
                onKeyDown={(e) => e.stopPropagation()}
                onChange={(e) => handleUpdateFigureCaption(node.id, e.target.value)}
                placeholder="Add subtitle under image…"
                className="bidi-plaintext w-full bg-transparent text-xs text-slate-600 dark:text-slate-300 placeholder:text-slate-400 text-center rounded px-1 py-0.5 focus:outline-none focus:bg-white dark:focus:bg-slate-900"
              />
            </figcaption>
          </div>
        </motion.figure>
      </div>
    );
  };

  const formatDisplayListBadge = (
    style: TextbookDocLineStyle,
    rawMarker?: string
  ): string => {
    if (style === 'bullet') return '•';
    const raw = rawMarker || (style === 'alpha_fa' ? 'الف' : style === 'alpha_en' ? 'a' : '1');
    return raw.replace(/[.)\-–:\s]+$/g, '') || raw;
  };

  const renderLineInner = (
    line: TextbookDocLineNode,
    lineIndex: number,
    tier: ReturnType<typeof getHierarchyTierTheme>,
    showDownwardConnectorFromBadge = false
  ) => {
    const lineDir = resolveContextualDirection(line.text || '', documentDir, {
      anchorShortLabelsToDocDir: true,
    });
    const arriveIdx = arrivingNodeStagger[line.id];
    const arriveClass = arriveIdx !== undefined ? 'watery-text-materialize' : '';
    const arriveStyle =
      arriveIdx !== undefined
        ? ({ '--arrive-idx': arriveIdx } as CSSProperties)
        : undefined;
    const showPlaceholderBefore = dragTargetNodeIndex === lineIndex;

    // 1) Framed Headings (`h1` Blue, `h2` Purple, `h3` Emerald, `h4` Amber — ALL uniform 2px curved box)
    if (isHeadingStyle(line.style)) {
      return (
        <div key={line.id} className={arriveClass} style={arriveStyle}>
          {showPlaceholderBefore ? renderExactDragPlaceholder() : null}
          <div
            ref={(el) => {
              nodeRefs.current[line.id] = el;
            }}
            dir={documentDir}
            data-heading-tier={line.style}
            className={`textbook-curved-box ${tier.boxClass} px-3.5 py-2 sm:px-4 sm:py-2.5`}
          >
            <EditableLineText
              lineId={line.id}
              text={line.text}
              boldRanges={line.boldRanges}
              dir={lineDir}
              className={tier.headingTextClass}
              registerLineRef={registerLineRef}
            />
          </div>
        </div>
      );
    }

    // 2) List Items (`1. 2. 3.`, `a. b. c.`, `الف. ب. ج.`, `•`) with 2px curved marker badge
    if (isListStyle(line.style)) {
      const markerLabel = formatDisplayListBadge(line.style, line.marker);
      const badgeDir = line.style === 'alpha_fa' ? 'rtl' : 'ltr';
      return (
        <div key={line.id} className={arriveClass} style={arriveStyle}>
          {showPlaceholderBefore ? renderExactDragPlaceholder() : null}
          <div
            ref={(el) => {
              nodeRefs.current[line.id] = el;
            }}
            dir={documentDir}
            data-list-style={line.style}
            className="relative flex items-start gap-2.5 py-0.5"
          >
            {showDownwardConnectorFromBadge ? (
              <span
                contentEditable={false}
                aria-hidden="true"
                className={`pointer-events-none select-none absolute top-[26px] bottom-0 start-[11px] w-[2px] ${tier.railClass}`}
              />
            ) : null}
            <span
              contentEditable={false}
              aria-hidden="true"
              dir={badgeDir}
              className={`textbook-list-badge relative shrink-0 mt-[2px] min-w-[24px] h-[24px] px-1.5 inline-flex items-center justify-center text-[12px] font-bold leading-none select-none ${tier.badgeClass}`}
            >
              {markerLabel}
            </span>
            <div className="min-w-0 flex-1 pt-[1px]">
              <EditableLineText
                lineId={line.id}
                text={line.text}
                boldRanges={line.boldRanges}
                dir={lineDir}
                className="text-[15.5px] leading-[1.72] text-slate-900 dark:text-slate-100"
                registerLineRef={registerLineRef}
              />
            </div>
          </div>
        </div>
      );
    }

    // 3) Quote / Semantic Callout box (exact 2px curved frame matching heading thickness & radius)
    if (line.style === 'quote') {
      const calloutTheme = getCalloutTheme(line.boxVariant);
      return (
        <div key={line.id} className={arriveClass} style={arriveStyle}>
          {showPlaceholderBefore ? renderExactDragPlaceholder() : null}
          <div
            ref={(el) => {
              nodeRefs.current[line.id] = el;
            }}
            dir={documentDir}
            className={`textbook-curved-box ${calloutTheme.boxClass} px-3.5 py-2 my-0.5`}
          >
            <EditableLineText
              lineId={line.id}
              text={line.text}
              boldRanges={line.boldRanges}
              dir={lineDir}
              className={`text-[15px] leading-[1.72] ${calloutTheme.textClass}`}
              registerLineRef={registerLineRef}
            />
          </div>
        </div>
      );
    }

    // 4) Normal Connected Text Line
    return (
      <div key={line.id} className={arriveClass} style={arriveStyle}>
        {showPlaceholderBefore ? renderExactDragPlaceholder() : null}
        <div
          ref={(el) => {
            nodeRefs.current[line.id] = el;
          }}
          dir={documentDir}
          className="py-[1px]"
        >
          <EditableLineText
            lineId={line.id}
            text={line.text}
            boldRanges={line.boldRanges}
            dir={lineDir}
            className="text-[15.5px] leading-[1.76] text-slate-900 dark:text-slate-100"
            registerLineRef={registerLineRef}
          />
        </div>
      </div>
    );
  };

  const renderVisualTreeNode = (vNode: DocVisualTreeNode) => {
    if (vNode.kind === 'callout') {
      const calloutTheme = getCalloutTheme(vNode.boxVariant);
      const firstLine = vNode.lines[0]?.node;
      const arriveIdx = firstLine ? arrivingNodeStagger[firstLine.id] : undefined;
      const arriveClass = arriveIdx !== undefined ? 'watery-text-materialize' : '';
      const arriveStyle =
        arriveIdx !== undefined
          ? ({ '--arrive-idx': arriveIdx } as CSSProperties)
          : undefined;
      const extraIndentPx = vNode.depth > 0 ? Math.min(vNode.depth, 4) * 4 : 0;

      return (
        <div
          key={`callout_${vNode.id}`}
          className={arriveClass}
          style={{
            ...arriveStyle,
            ...(extraIndentPx > 0 ? { paddingInlineStart: `${extraIndentPx}px` } : {}),
          }}
        >
          <div
            dir={documentDir}
            data-callout-variant={vNode.boxVariant}
            className={`textbook-curved-box ${calloutTheme.boxClass} px-3.5 py-2.5 my-1.5 space-y-1`}
          >
            {vNode.lines.map((item) => {
              const lineDir = resolveContextualDirection(item.node.text || '', documentDir, {
                anchorShortLabelsToDocDir: true,
              });
              const showPlaceholderBefore = dragTargetNodeIndex === item.nodeIndex;
              return (
                <div
                  key={item.node.id}
                  ref={(el) => {
                    nodeRefs.current[item.node.id] = el;
                  }}
                >
                  {showPlaceholderBefore ? renderExactDragPlaceholder() : null}
                  <EditableLineText
                    lineId={item.node.id}
                    text={item.node.text}
                    boldRanges={item.node.boldRanges}
                    dir={lineDir}
                    className={`text-[15px] leading-[1.72] ${calloutTheme.textClass}`}
                    registerLineRef={registerLineRef}
                  />
                </div>
              );
            })}
          </div>
        </div>
      );
    }

    if (vNode.kind === 'table') {
      const colCount = Math.max(
        vNode.headers.length,
        vNode.alignments.length,
        vNode.rows.reduce((m, r) => Math.max(m, r.cells.length), 0)
      );
      const paddedHeaders = Array.from({ length: colCount }, (_, idx) =>
        vNode.headers[idx] ?? { text: '' }
      );
      const colAlignClass = (cIdx: number) => {
        const align = vNode.alignments[cIdx] ?? 'start';
        if (align === 'center') return 'text-center';
        if (align === 'right') return 'text-right';
        return 'text-start';
      };
      const tableDir = resolveContextualDirection(
        paddedHeaders.map((h) => h.text).join(' '),
        documentDir,
        { anchorShortLabelsToDocDir: true }
      );
      const extraIndentPx = vNode.depth > 0 ? Math.min(vNode.depth, 4) * 4 : 0;
      const showPlaceholderBefore = dragTargetNodeIndex === vNode.headerNodeIndex;
      const tableTsvCopy = [
        paddedHeaders.map((h) => h.text).join('\t'),
        ...vNode.rows.map((r) =>
          Array.from({ length: colCount }, (_, idx) => r.cells[idx]?.text ?? '').join('\t')
        ),
      ].join('\n');

      return (
        <div
          key={`tbl_${vNode.id}`}
          contentEditable={false}
          style={extraIndentPx > 0 ? { paddingInlineStart: `${extraIndentPx}px` } : undefined}
        >
          {showPlaceholderBefore ? renderExactDragPlaceholder() : null}
          <div
            ref={(el) => {
              nodeRefs.current[vNode.headerNode.id] = el;
            }}
            dir={tableDir}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.stopPropagation()}
            className="textbook-curved-box group relative my-2 overflow-x-auto border-slate-300/90 dark:border-slate-700/85 bg-white dark:bg-slate-900/75 select-text"
          >
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                navigator.clipboard?.writeText(tableTsvCopy);
              }}
              aria-label="Copy table"
              title="Copy table"
              className="opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity absolute top-1.5 end-1.5 z-10 inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-slate-700 bg-white/95 dark:bg-slate-900/95 px-1.5 py-0.5 text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white shadow-2xs cursor-pointer"
            >
              <Copy className="w-3 h-3" />
              <span>Copy</span>
            </button>
            <table className="w-full border-collapse text-[13.5px] sm:text-[14px] tabular-nums">
              <thead>
                <tr className="bg-slate-100/90 dark:bg-slate-800/85 border-b border-slate-200 dark:border-slate-700">
                  {paddedHeaders.map((h, hIdx) => {
                    const hDir = resolveContextualDirection(h.text, tableDir, {
                      anchorShortLabelsToDocDir: true,
                    });
                    return (
                      <th
                        key={hIdx}
                        dir={hDir}
                        className={`px-3.5 py-2.5 font-semibold align-bottom text-slate-900 dark:text-slate-100 border-e border-slate-200/75 dark:border-slate-700/75 last:border-e-0 leading-relaxed ${colAlignClass(
                          hIdx
                        )}`}
                      >
                        <EditableTableCell
                          cell={h}
                          dir={hDir}
                          isHeader={true}
                          alignClass={colAlignClass(hIdx)}
                          onCommit={(nextText) =>
                            handleUpdateTableCell(
                              vNode.headerNode.id,
                              paddedHeaders,
                              hIdx,
                              colCount,
                              nextText
                            )
                          }
                        />
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/75 dark:divide-slate-800/80">
                {vNode.rows.map((row) => (
                  <tr
                    key={row.node.id}
                    className="even:bg-slate-50/55 dark:even:bg-slate-800/30 transition-colors hover:bg-sky-50/35 dark:hover:bg-sky-950/20"
                  >
                    {paddedHeaders.map((_, cIdx) => {
                      const cell = row.cells[cIdx] ?? { text: '' };
                      const cellDir = resolveContextualDirection(cell.text, tableDir, {
                        anchorShortLabelsToDocDir: true,
                      });
                      return (
                        <td
                          key={cIdx}
                          dir={cellDir}
                          className={`px-3.5 py-2.5 align-top leading-relaxed text-slate-800 dark:text-slate-200 border-e border-slate-200/60 dark:border-slate-800/75 last:border-e-0 ${colAlignClass(
                            cIdx
                          )}`}
                        >
                          <EditableTableCell
                            cell={cell}
                            dir={cellDir}
                            isHeader={false}
                            alignClass={colAlignClass(cIdx)}
                            onCommit={(nextText) =>
                              handleUpdateTableCell(
                                row.node.id,
                                row.cells,
                                cIdx,
                                colCount,
                                nextText
                              )
                            }
                          />
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      );
    }

    if (vNode.kind === 'diagram') {
      const extraIndentPx = vNode.depth > 0 ? Math.min(vNode.depth, 4) * 4 : 0;
      const firstSource = vNode.sourceNodes[0];
      const showPlaceholderBefore =
        firstSource ? dragTargetNodeIndex === firstSource.nodeIndex : false;
      return (
        <div
          key={`diag_${vNode.id}`}
          ref={(el) => {
            if (firstSource) nodeRefs.current[firstSource.node.id] = el;
          }}
          style={extraIndentPx > 0 ? { paddingInlineStart: `${extraIndentPx}px` } : undefined}
        >
          {showPlaceholderBefore ? renderExactDragPlaceholder() : null}
          <TextbookDiagramCard label={vNode.label} content={vNode.content} />
        </div>
      );
    }

    if (vNode.kind === 'leaf') {
      if (vNode.node.kind === 'figure') {
        return renderFigureNode(vNode.node, vNode.nodeIndex);
      }
      const extraIndentPx =
        !isHeadingStyle(vNode.node.style) && vNode.depth > 0 ? Math.min(vNode.depth, 4) * 4 : 0;
      const rendered = renderLineInner(vNode.node, vNode.nodeIndex, vNode.tier, false);
      if (extraIndentPx > 0) {
        return (
          <div key={vNode.node.id} style={{ paddingInlineStart: `${extraIndentPx}px` }}>
            {rendered}
          </div>
        );
      }
      return rendered;
    }

    const { parent, parentIndex, tier, children } = vNode;
    const isHeadingParent = isHeadingStyle(parent.style);

    if (isHeadingParent) {
      if (parent.style === 'h1') {
        return (
          <div
            key={`grp_${parent.id}`}
            dir={documentDir}
            className="my-1.5"
          >
            {renderLineInner(parent, parentIndex, tier, false)}
            {children.length > 0 ? (
              <div className="pt-2 space-y-1.5">{children.map(renderVisualTreeNode)}</div>
            ) : null}
          </div>
        );
      }

      return (
        <div
          key={`grp_${parent.id}`}
          dir={documentDir}
          className="my-1.5"
        >
          {renderLineInner(parent, parentIndex, tier, false)}
          {children.length > 0 ? (
            <div className="relative ps-5 sm:ps-6 pt-2 pb-1">
              <div
                contentEditable={false}
                aria-hidden="true"
                className={`pointer-events-none select-none absolute top-[-2px] bottom-1 start-[14px] w-[2px] rounded-b-full ${tier.railClass}`}
              />
              <div className="space-y-1.5">{children.map(renderVisualTreeNode)}</div>
            </div>
          ) : null}
        </div>
      );
    }

    const parentRailClass =
      parent.style === 'quote'
        ? getCalloutTheme(parent.boxVariant).railClass
        : tier.railClass;

    // List / Quote parent with nested child sub-items/sub-categories:
    // 2px vertical rail emerges directly beneath the 24px badge (centered at start-[11px])
    return (
      <div key={`grp_${parent.id}`} dir={documentDir}>
        {renderLineInner(parent, parentIndex, tier, children.length > 0)}
        {children.length > 0 ? (
          <div className="relative ps-7 pt-1 pb-0.5">
            <div
              contentEditable={false}
              aria-hidden="true"
              className={`pointer-events-none select-none absolute top-0 bottom-1 start-[11px] w-[2px] rounded-b-full ${parentRailClass}`}
            />
            <div className="space-y-1">{children.map(renderVisualTreeNode)}</div>
          </div>
        ) : null}
      </div>
    );
  };

  return (
    <>
      <input
        ref={slotFileInputRef}
        type="file"
        accept="image/*,.heic,.heif,.avif,.tiff,.tif,.bmp,.webp,.svg,.gif,.png,.jpg,.jpeg"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          const targetNodeId = pendingPickerSlotIdRef.current;
          pendingPickerSlotIdRef.current = null;
          if (file && targetNodeId) {
            void handleFillFigureSlot(targetNodeId, file);
          }
        }}
      />
      <input
        ref={textbookFileInputRef}
        type="file"
        multiple
        accept={ACCEPTED_TEXTBOOK_FILE_INPUT}
        aria-label="Upload textbook files"
        className="hidden"
        onChange={(e) => {
          if (e.target.files?.length) {
            void processDroppedFiles(e.target.files);
          }
          e.target.value = '';
        }}
      />

      <section
        ref={sectionRef}
        aria-label="Textbook"
        onDragOver={handleExternalDragOver}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node)) {
            setIsDraggingFiles(false);
            setDragOverSlotNodeId(null);
          }
        }}
        onDrop={handleExternalDrop}
        className={`@container relative flex-1 min-h-0 w-full flex flex-col bg-white dark:bg-slate-900 overflow-hidden transition-colors ${
          isDraggingFiles && !dragOverSlotNodeId ? 'ring-2 ring-inset ring-sky-500/50' : ''
        }`}
      >
        {isDraggingFiles && !isAnalyzing && !dragOverSlotNodeId ? (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute top-4 inset-x-0 z-30 flex justify-center px-4"
          >
            <div className="inline-flex items-center gap-2 rounded-lg border border-sky-300/90 dark:border-sky-700 bg-white/95 dark:bg-slate-900/95 px-3.5 py-1.5 text-xs font-medium text-sky-700 dark:text-sky-300 shadow-md backdrop-blur-xs">
              <ImagePlus className="w-3.5 h-3.5 shrink-0" />
              <span>
                Drop PDFs, images, Word (.docx), or text files to add to textbook
              </span>
            </div>
          </div>
        ) : null}

        <div
          ref={scrollContainerRef}
          onClick={(e) => {
            if (isAnalyzing) return;
            const target = e.target as HTMLElement | null;
            if (!target?.closest('figure')) {
              setSelectedFigureId(null);
            }
            // Clicking empty canvas space below lines focuses the last line so typing works anywhere
            if (e.target === e.currentTarget || e.target === flowRootRef.current) {
              const bounds = getAllLineBounds(latestRef.current.docNodes);
              if (bounds) {
                restoreDomSelectionInCanvas(
                  flowRootRef.current,
                  latestRef.current.docNodes,
                  lineRefs.current,
                  {
                    startLineIdx: bounds.lastIdx,
                    startOffset: bounds.lastLen,
                    endLineIdx: bounds.lastIdx,
                    endOffset: bounds.lastLen,
                  }
                );
              }
            }
          }}
          className={`doc-scroll relative flex-1 min-h-0 overflow-y-auto bg-white dark:bg-slate-900 px-6 sm:px-8 pt-4 pb-10 transition-colors ${
            isDraggingFiles && !dragOverSlotNodeId ? 'bg-sky-50/25 dark:bg-sky-950/15' : ''
          }`}
        >
          <div className="w-full min-h-full space-y-4">
            {saveError ? (
              <div
                role="alert"
                className="rounded-lg border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/40 px-3 py-2 flex items-center justify-between gap-2 text-xs text-red-700 dark:text-red-300"
              >
                <span>{saveError}</span>
                <button
                  type="button"
                  onClick={() => setSaveError(null)}
                  aria-label="Dismiss save error"
                  className="p-0.5 rounded hover:bg-red-100 dark:hover:bg-red-900/60"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            ) : null}

            {analyzeNotice ? (
              <div
                role="status"
                className="rounded-lg border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/40 px-3 py-2 flex items-center justify-between gap-2 text-xs text-amber-800 dark:text-amber-300"
              >
                <span>{analyzeNotice}</span>
                <button
                  type="button"
                  onClick={() => setAnalyzeNotice(null)}
                  aria-label="Dismiss message"
                  className="p-0.5 rounded hover:bg-amber-100 dark:hover:bg-amber-900/60"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            ) : null}

            <div className="relative min-h-[380px]">
              {isDocVisuallyEmpty && !activeFigureDrag && !isAnalyzing ? (
                <div
                  aria-hidden="true"
                  className="pointer-events-none select-none absolute inset-x-0 top-1 z-10 max-w-xl text-[13.5px] leading-[1.7] text-slate-400 dark:text-slate-500"
                >
                  <p className="mb-2 text-[14px] font-medium text-slate-500 dark:text-slate-400">
                    Start typing, or drop content here:
                  </p>
                  <ul className="list-disc pl-5 space-y-1.5 marker:text-slate-400/75 dark:marker:text-slate-600">
                    <li>
                      Select text and <strong>right-click</strong> to set Main Titles, Subtitles, numbering (<code className="font-mono text-[12px]">1. a. الف.</code>), or bullets
                    </li>
                    <li>
                      Drop <code className="font-mono text-[12px]">.txt</code>,{' '}
                      <code className="font-mono text-[12px]">.md</code>,{' '}
                      <code className="font-mono text-[12px]">.docx</code>, or{' '}
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          textbookFileInputRef.current?.click();
                        }}
                        className="pointer-events-auto rounded font-semibold text-sky-600 dark:text-sky-400 hover:underline cursor-pointer"
                      >
                        browse files
                      </button>
                    </li>
                    <li>Paste or drop PDFs and page photos to scan every page</li>
                    <li>Paste a URL to import an article, or press <code className="font-mono text-[12px]">Ctrl+A</code> to select &amp; copy all text</li>
                  </ul>
                </div>
              ) : null}

              {/* Single Always-Editable Document Root */}
              <div
                ref={flowRootRef}
                role="textbox"
                aria-label="Textbook document"
                aria-multiline="true"
                contentEditable={!isAnalyzing}
                suppressContentEditableWarning
                spellCheck
                dir={documentDir}
                onInput={handleCanvasInput}
                onKeyDown={handleCanvasKeyDown}
                onCopy={handleCanvasCopy}
                onCut={handleCanvasCut}
                onPaste={handleCanvasPaste}
                onContextMenu={handleCanvasContextMenu}
                onCompositionStart={() => {
                  isComposingRef.current = true;
                }}
                onCompositionEnd={() => {
                  isComposingRef.current = false;
                  const canvasEl = flowRootRef.current;
                  if (canvasEl) {
                    const synthEvent = {
                      currentTarget: canvasEl,
                    } as FormEvent<HTMLDivElement>;
                    handleCanvasInput(synthEvent);
                  }
                }}
                className="textbook-unified-canvas flow-root min-h-[380px] space-y-1.5 cursor-text"
              >
                {visualTree.map(renderVisualTreeNode)}

                {activeFigureDrag &&
                dragTargetNodeIndex !== null &&
                dragTargetNodeIndex >= visibleNodes.length
                  ? renderExactDragPlaceholder()
                  : null}

                {!activeFigureDrag && isAnalyzing && analyzeProgress ? (
                  <WateryPredictionBlock progress={analyzeProgress} />
                ) : null}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Right-Click Formatting & Unformatting Context Menu */}
      {contextMenu ? (
        <div
          data-textbook-context-menu="true"
          role="menu"
          aria-label="Textbook formatting"
          style={{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }}
          className="textbook-context-menu fixed z-70 w-[236px] rounded-[12px] border border-slate-200 dark:border-slate-700 bg-white/98 dark:bg-slate-900/98 p-1.5 shadow-xl backdrop-blur-md text-[12.5px] text-slate-700 dark:text-slate-200 select-none"
        >
          <div className="px-2 py-1 text-[10.5px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500">
            Structure &amp; Headings
          </div>
          {(
            [
              { cmd: 'h1', label: 'Main Title', hint: 'H1', swatch: 'bg-blue-500' },
              { cmd: 'h2', label: 'Subtitle', hint: 'H2', swatch: 'bg-purple-500' },
              { cmd: 'h3', label: 'Section', hint: 'H3', swatch: 'bg-emerald-500' },
              { cmd: 'h4', label: 'Sub-section', hint: 'H4', swatch: 'bg-amber-500' },
            ] as const
          ).map((item) => {
            const active = contextMenu.activeStyle === item.cmd;
            return (
              <button
                key={item.cmd}
                type="button"
                role="menuitem"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => handleRunContextFormat(item.cmd)}
                className={`w-full flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left transition-colors ${
                  active
                    ? 'bg-slate-100 dark:bg-slate-800 font-semibold text-slate-950 dark:text-white'
                    : 'hover:bg-slate-100/80 dark:hover:bg-slate-800/70'
                }`}
              >
                <span className="inline-flex items-center gap-2">
                  <span className={`w-2.5 h-2.5 rounded-[4px] ${item.swatch}`} />
                  <span>{item.label}</span>
                </span>
                <span className="font-mono text-[10.5px] text-slate-400">{item.hint}</span>
              </button>
            );
          })}

          <div className="my-1 h-px bg-slate-200/80 dark:bg-slate-700/80" />
          <div className="px-2 py-1 text-[10.5px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500">
            Lists &amp; Hierarchy
          </div>

          <button
            type="button"
            role="menuitem"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => handleRunContextFormat('num')}
            className={`w-full flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left transition-colors ${
              contextMenu.activeStyle === 'num'
                ? 'bg-slate-100 dark:bg-slate-800 font-semibold text-slate-950 dark:text-white'
                : 'hover:bg-slate-100/80 dark:hover:bg-slate-800/70'
            }`}
          >
            <span className="inline-flex items-center gap-2">
              <ListOrdered className="w-3.5 h-3.5 text-sky-500" />
              <span>Numbered (1. 2. 3.)</span>
            </span>
          </button>

          <button
            type="button"
            role="menuitem"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => handleRunContextFormat('alpha_en')}
            className={`w-full flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left transition-colors ${
              contextMenu.activeStyle === 'alpha_en'
                ? 'bg-slate-100 dark:bg-slate-800 font-semibold text-slate-950 dark:text-white'
                : 'hover:bg-slate-100/80 dark:hover:bg-slate-800/70'
            }`}
          >
            <span className="inline-flex items-center gap-2">
              <span className="w-3.5 text-center font-mono text-[11px] font-bold text-rose-500">
                a.
              </span>
              <span>Letters (a. b. c.)</span>
            </span>
          </button>

          <button
            type="button"
            role="menuitem"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => handleRunContextFormat('alpha_fa')}
            className={`w-full flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left transition-colors ${
              contextMenu.activeStyle === 'alpha_fa'
                ? 'bg-slate-100 dark:bg-slate-800 font-semibold text-slate-950 dark:text-white'
                : 'hover:bg-slate-100/80 dark:hover:bg-slate-800/70'
            }`}
          >
            <span className="inline-flex items-center gap-2">
              <span className="w-3.5 text-center text-[11px] font-bold text-rose-500">
                ب
              </span>
              <span>Persian (الف. ب. ج.)</span>
            </span>
          </button>

          <button
            type="button"
            role="menuitem"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => handleRunContextFormat('bullet')}
            className={`w-full flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left transition-colors ${
              contextMenu.activeStyle === 'bullet'
                ? 'bg-slate-100 dark:bg-slate-800 font-semibold text-slate-950 dark:text-white'
                : 'hover:bg-slate-100/80 dark:hover:bg-slate-800/70'
            }`}
          >
            <span className="inline-flex items-center gap-2">
              <List className="w-3.5 h-3.5 text-teal-500" />
              <span>Bullet point</span>
            </span>
          </button>

          <button
            type="button"
            role="menuitem"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => handleRunContextFormat('quote')}
            className={`w-full flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left transition-colors ${
              contextMenu.activeStyle === 'quote'
                ? 'bg-slate-100 dark:bg-slate-800 font-semibold text-slate-950 dark:text-white'
                : 'hover:bg-slate-100/80 dark:hover:bg-slate-800/70'
            }`}
          >
            <span className="inline-flex items-center gap-2">
              <Quote className="w-3.5 h-3.5 text-slate-500" />
              <span>Callout / Quote</span>
            </span>
          </button>

          <div className="flex items-center gap-1 px-1 py-1">
            <button
              type="button"
              role="menuitem"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => handleRunContextFormat('indent')}
              className="flex-1 flex items-center justify-center gap-1 rounded-md border border-slate-200 dark:border-slate-700 py-1 text-[11.5px] hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <IndentIncrease className="w-3.5 h-3.5" />
              <span>Sub-item</span>
            </button>
            <button
              type="button"
              role="menuitem"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => handleRunContextFormat('outdent')}
              className="flex-1 flex items-center justify-center gap-1 rounded-md border border-slate-200 dark:border-slate-700 py-1 text-[11.5px] hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <IndentDecrease className="w-3.5 h-3.5" />
              <span>Up level</span>
            </button>
          </div>

          <div className="my-1 h-px bg-slate-200/80 dark:bg-slate-700/80" />

          <button
            type="button"
            role="menuitem"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => handleRunContextFormat('normal')}
            className={`w-full flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left transition-colors ${
              contextMenu.activeStyle === 'normal' && contextMenu.activeIndent === 0
                ? 'bg-slate-100 dark:bg-slate-800 font-semibold text-slate-950 dark:text-white'
                : 'hover:bg-slate-100/80 dark:hover:bg-slate-800/70'
            }`}
          >
            <span className="inline-flex items-center gap-2">
              <AlignLeft className="w-3.5 h-3.5 text-slate-500" />
              <span>Normal text (Clear)</span>
            </span>
          </button>

          {contextMenu.hasTextSelection ? (
            <button
              type="button"
              role="menuitem"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => void handleCopyFromContextMenu()}
              className="w-full flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-slate-100/80 dark:hover:bg-slate-800/70 transition-colors"
            >
              <span className="inline-flex items-center gap-2">
                <Copy className="w-3.5 h-3.5 text-slate-500" />
                <span>Copy</span>
              </span>
              <span className="font-mono text-[10.5px] text-slate-400">Ctrl+C</span>
            </button>
          ) : null}

          <button
            type="button"
            role="menuitem"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => handleRunContextFormat('delete')}
            className="w-full flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 transition-colors"
          >
            <span className="inline-flex items-center gap-2">
              <Trash2 className="w-3.5 h-3.5" />
              <span>Delete</span>
            </span>
          </button>
        </div>
      ) : null}

      {/* Floating Figure Card during Drag */}
      {activeFigureDrag ? (
        <div
          ref={dragFloatingCardRef}
          aria-hidden="true"
          data-drag-floating-card="true"
          style={{
            left: activeFigureDrag.startRect.left,
            top: activeFigureDrag.startRect.top,
            width: activeFigureDrag.startRect.width,
            transform: 'translate3d(0px, 0px, 0) scale(1.02)',
          }}
          className="fixed z-60 pointer-events-none rounded-[12px] border-2 border-sky-500 bg-white dark:bg-slate-950 p-2.5 shadow-2xl ring-2 ring-sky-500/30 select-none"
        >
          <div className="w-full overflow-hidden rounded-md bg-slate-50/50 dark:bg-slate-950">
            <img
              src={activeFigureDrag.src}
              alt={activeFigureDrag.caption || activeFigureDrag.imageLabel}
              draggable={false}
              className="w-full max-h-[26rem] object-contain"
            />
          </div>
          {activeFigureDrag.caption ? (
            <div className="mt-1.5 px-1 py-0.5 text-xs text-slate-600 dark:text-slate-300 truncate">
              {activeFigureDrag.caption}
            </div>
          ) : null}
        </div>
      ) : null}

      {/* Lightbox */}
      {lightboxFigure ? (
        <div
          className="fixed inset-0 z-50 bg-slate-950/80 flex items-center justify-center p-6"
          onClick={() => setLightboxFigure(null)}
        >
          <div
            className="relative max-w-6xl max-h-full flex flex-col items-center gap-3"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => setLightboxFigure(null)}
              aria-label="Close figure preview"
              className="self-end h-8 w-8 rounded-full bg-white/15 hover:bg-white/25 text-white inline-flex items-center justify-center"
            >
              <X className="w-4 h-4" />
            </button>
            <img
              src={lightboxFigure.src}
              alt={lightboxFigure.caption || lightboxFigure.label}
              draggable={false}
              referrerPolicy="no-referrer"
              className="max-h-[78vh] max-w-full rounded-lg bg-white shadow-2xl object-contain select-none"
            />
            {lightboxFigure.caption && lightboxFigure.caption !== lightboxFigure.label ? (
              <p
                dir="auto"
                className="bidi-plaintext text-xs text-slate-200 text-center max-w-2xl"
              >
                {lightboxFigure.caption}
              </p>
            ) : null}
          </div>
        </div>
      ) : null}
    </>
  );
}
