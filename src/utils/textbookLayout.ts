import type {
  TextbookBoxVariant,
  TextbookConvertedBlock,
  TextbookFigureAlign,
} from '../types/talk';
import { isBoxDrawingLine } from './diagramLayout';

export const DEFAULT_FLOAT_WIDTH_PCT = 42;
export const DEFAULT_CENTER_WIDTH_PCT = 64;
export const MIN_FIGURE_WIDTH_PCT = 24;
export const MAX_FLOAT_WIDTH_PCT = 72;

export function clampNumber(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.round(value)));
}

export function normalizeFigureAlign(raw?: string | null): TextbookFigureAlign {
  if (raw === 'left' || raw === 'center' || raw === 'right' || raw === 'full') {
    return raw;
  }
  return 'center';
}

export function normalizeFigureWidthPct(
  align: TextbookFigureAlign,
  rawWidthPct?: number
): number {
  if (align === 'full') return 100;
  if (align === 'left' || align === 'right') {
    if (typeof rawWidthPct !== 'number' || !Number.isFinite(rawWidthPct) || rawWidthPct > MAX_FLOAT_WIDTH_PCT) {
      return DEFAULT_FLOAT_WIDTH_PCT;
    }
    return clampNumber(rawWidthPct, MIN_FIGURE_WIDTH_PCT, MAX_FLOAT_WIDTH_PCT);
  }
  if (typeof rawWidthPct !== 'number' || !Number.isFinite(rawWidthPct)) {
    return DEFAULT_CENTER_WIDTH_PCT;
  }
  return clampNumber(rawWidthPct, MIN_FIGURE_WIDTH_PCT, 100);
}

/**
 * Resolves the default paper-design placement (left / center / right / full and width%)
 * for an auto-analyzed textbook figure, preferring explicit AI spatial metadata and
 * falling back to the cropped box's horizontal position on the page.
 */
export function inferFigureBoxLayout(
  box_2d?: [number, number, number, number],
  aiAlign?: string | null,
  aiWidthPct?: number
): { align: TextbookFigureAlign; widthPct: number } {
  const validAiAlign =
    aiAlign === 'left' || aiAlign === 'center' || aiAlign === 'right' || aiAlign === 'full'
      ? aiAlign
      : null;

  if (validAiAlign) {
    return {
      align: validAiAlign,
      widthPct: normalizeFigureWidthPct(validAiAlign, aiWidthPct),
    };
  }

  if (box_2d && box_2d.length === 4) {
    const rawXMin = Math.min(box_2d[1], box_2d[3]);
    const rawXMax = Math.max(box_2d[1], box_2d[3]);
    const span = Math.max(100, rawXMax - rawXMin);
    const spanPct = Math.round(span / 10);

    if (span >= 880) {
      return { align: 'full', widthPct: 100 };
    }
    if (span >= 680) {
      return {
        align: 'center',
        widthPct: clampNumber(spanPct, 45, 92),
      };
    }
    if (rawXMin <= 180 && rawXMax <= 620) {
      return {
        align: 'left',
        widthPct: clampNumber(spanPct, 28, 56),
      };
    }
    if (rawXMin >= 380 && rawXMax >= 820) {
      return {
        align: 'right',
        widthPct: clampNumber(spanPct, 28, 56),
      };
    }
    return {
      align: 'center',
      widthPct: clampNumber(spanPct, 36, 75),
    };
  }

  return {
    align: 'center',
    widthPct: normalizeFigureWidthPct('center', aiWidthPct),
  };
}

export function getBlockFigureAlign(block: TextbookConvertedBlock): TextbookFigureAlign {
  return normalizeFigureAlign(block.align);
}

export function getBlockFigureWidthPct(block: TextbookConvertedBlock): number {
  return normalizeFigureWidthPct(getBlockFigureAlign(block), block.widthPct);
}

export function updateFigureBlockLayout(
  blocks: TextbookConvertedBlock[],
  blockId: string,
  patch: { align?: TextbookFigureAlign; widthPct?: number }
): TextbookConvertedBlock[] {
  return blocks.map((block) => {
    if (block.id !== blockId || block.type !== 'figure') return block;

    const currentAlign = getBlockFigureAlign(block);
    const nextAlign = patch.align ?? currentAlign;

    let nextWidthPct: number;
    if (typeof patch.widthPct === 'number') {
      nextWidthPct = normalizeFigureWidthPct(nextAlign, patch.widthPct);
    } else if (patch.align && patch.align !== currentAlign) {
      if (nextAlign === 'full') {
        nextWidthPct = 100;
      } else if (nextAlign === 'left' || nextAlign === 'right') {
        const prevW = typeof block.widthPct === 'number' ? block.widthPct : DEFAULT_FLOAT_WIDTH_PCT;
        nextWidthPct = prevW > MAX_FLOAT_WIDTH_PCT ? DEFAULT_FLOAT_WIDTH_PCT : normalizeFigureWidthPct(nextAlign, prevW);
      } else {
        // Switching to 'center'
        const prevW = typeof block.widthPct === 'number' ? block.widthPct : DEFAULT_CENTER_WIDTH_PCT;
        nextWidthPct = prevW >= 95 ? DEFAULT_CENTER_WIDTH_PCT : normalizeFigureWidthPct('center', prevW);
      }
    } else {
      nextWidthPct = normalizeFigureWidthPct(nextAlign, block.widthPct);
    }

    return {
      ...block,
      align: nextAlign,
      widthPct: nextWidthPct,
    };
  });
}

function cleanupOrphanedBoxGroups(
  blocks: TextbookConvertedBlock[]
): TextbookConvertedBlock[] {
  const counts = new Map<string, { textCount: number; totalCount: number }>();
  for (const b of blocks) {
    if (!b.boxId) continue;
    const entry = counts.get(b.boxId) ?? { textCount: 0, totalCount: 0 };
    entry.totalCount++;
    if (b.type === 'text' && (b.content || '').trim()) {
      entry.textCount++;
    }
    counts.set(b.boxId, entry);
  }

  return blocks.map((b, idx) => {
    if (!b.boxId) return b;
    const entry = counts.get(b.boxId);
    const prevSame = idx > 0 && blocks[idx - 1].boxId === b.boxId;
    const nextSame = idx + 1 < blocks.length && blocks[idx + 1].boxId === b.boxId;
    // Strip boxId if no text block remains in this box, OR if a figure got detached from its contiguous box
    if (!entry || entry.textCount === 0 || (b.type === 'figure' && !prevSame && !nextSame)) {
      const { boxId: _removedBoxId, boxVariant: _removedVariant, ...rest } = b;
      return rest;
    }
    return b;
  });
}

export function moveTextbookBlock(
  blocks: TextbookConvertedBlock[],
  blockId: string,
  direction: 'up' | 'down'
): TextbookConvertedBlock[] {
  const idx = blocks.findIndex((b) => b.id === blockId);
  if (idx === -1) return blocks;
  const targetIdx = direction === 'up' ? idx - 1 : idx + 1;
  if (targetIdx < 0 || targetIdx >= blocks.length) return blocks;
  const copy = [...blocks];
  const [item] = copy.splice(idx, 1);
  copy.splice(targetIdx, 0, item);
  return cleanupOrphanedBoxGroups(copy);
}

export function reorderTextbookBlock(
  blocks: TextbookConvertedBlock[],
  sourceId: string,
  targetId: string
): TextbookConvertedBlock[] {
  if (sourceId === targetId) return blocks;
  const fromIdx = blocks.findIndex((b) => b.id === sourceId);
  const toIdx = blocks.findIndex((b) => b.id === targetId);
  if (fromIdx === -1 || toIdx === -1) return blocks;
  const copy = [...blocks];
  const [moved] = copy.splice(fromIdx, 1);
  copy.splice(toIdx, 0, moved);
  return cleanupOrphanedBoxGroups(copy);
}

export function splitTextBlockAtOffset(
  blocks: TextbookConvertedBlock[],
  blockId: string,
  cursorOffset: number | undefined,
  newBlockId: string
): TextbookConvertedBlock[] {
  const idx = blocks.findIndex((b) => b.id === blockId);
  if (idx === -1) return blocks;
  const target = blocks[idx];
  if (target.type !== 'text') return blocks;

  const raw = target.content ?? '';
  let splitPos =
    typeof cursorOffset === 'number' && cursorOffset > 0 && cursorOffset < raw.length
      ? cursorOffset
      : -1;

  // If cursor is at start/end or not provided, split at the nearest paragraph break (\n\n)
  if (splitPos === -1) {
    const mid = Math.floor(raw.length / 2);
    const forward = raw.indexOf('\n\n', Math.max(0, mid - Math.floor(raw.length / 3)));
    const backward = raw.lastIndexOf('\n\n', mid);
    if (forward !== -1) splitPos = forward;
    else if (backward !== -1) splitPos = backward;
  }

  if (splitPos <= 0 || splitPos >= raw.length) return blocks;

  const firstPart = raw.slice(0, splitPos).trimEnd();
  const secondPart = raw.slice(splitPos).trimStart();
  if (!firstPart || !secondPart) return blocks;

  const next = [...blocks];
  next.splice(
    idx,
    1,
    { ...target, content: firstPart },
    {
      id: newBlockId,
      type: 'text',
      pageNumber: target.pageNumber,
      content: secondPart,
      ...(target.boxId ? { boxId: target.boxId } : {}),
      ...(target.boxVariant ? { boxVariant: target.boxVariant } : {}),
    }
  );
  return next;
}

export function mergeTextBlockWithNext(
  blocks: TextbookConvertedBlock[],
  blockId: string
): TextbookConvertedBlock[] {
  const idx = blocks.findIndex((b) => b.id === blockId);
  if (idx === -1 || idx >= blocks.length - 1) return blocks;
  const curr = blocks[idx];
  const nextBlock = blocks[idx + 1];
  if (curr.type !== 'text' || nextBlock.type !== 'text') return blocks;
  if ((curr.boxId ?? '') !== (nextBlock.boxId ?? '')) return blocks;

  const combined = [curr.content?.trimEnd(), nextBlock.content?.trimStart()]
    .filter((s) => Boolean(s && s.length > 0))
    .join('\n\n');

  const copy = [...blocks];
  copy.splice(idx, 2, {
    ...curr,
    content: combined,
  });
  return copy;
}

export function insertTextBlockAdjacent(
  blocks: TextbookConvertedBlock[],
  anchorBlockId: string,
  position: 'before' | 'after',
  newBlockId: string,
  initialContent = ''
): TextbookConvertedBlock[] {
  const idx = blocks.findIndex((b) => b.id === anchorBlockId);
  if (idx === -1) {
    return [
      ...blocks,
      {
        id: newBlockId,
        type: 'text',
        pageNumber: 0,
        content: initialContent,
      },
    ];
  }
  const anchor = blocks[idx];
  const neighborIdx = position === 'before' ? idx - 1 : idx + 1;
  const neighbor = blocks[neighborIdx];
  const insideBox =
    Boolean(anchor.boxId) &&
    (anchor.type === 'text' || (neighbor && neighbor.boxId === anchor.boxId));
  const newBlock: TextbookConvertedBlock = {
    id: newBlockId,
    type: 'text',
    pageNumber: anchor.pageNumber ?? 0,
    content: initialContent,
    ...(insideBox && anchor.boxId ? { boxId: anchor.boxId } : {}),
    ...(insideBox && anchor.boxVariant ? { boxVariant: anchor.boxVariant } : {}),
  };
  const copy = [...blocks];
  const insertIdx = position === 'before' ? idx : idx + 1;
  copy.splice(insertIdx, 0, newBlock);
  return copy;
}

/**
 * Formats an internal figure code (e.g. "IMG-1") into a clean reader-facing label ("Image 1").
 */
export function formatTextbookImageLabel(code?: string | null, fallbackNumber = 1): string {
  if (code) {
    const match = code.trim().match(/^IMG[-_\s]?(\d+)$/i);
    if (match) {
      const n = Number(match[1]);
      if (Number.isFinite(n) && n > 0) return `Image ${n}`;
    }
  }
  const safeNum = Number.isFinite(fallbackNumber) && fallbackNumber > 0 ? Math.round(fallbackNumber) : 1;
  return `Image ${safeNum}`;
}

/**
 * Computes the next width percentage during a horizontal edge drag resize on a figure frame.
 */
export function computeResizedFigureWidthPct(
  align: TextbookFigureAlign,
  startWidthPct: number,
  deltaX: number,
  containerWidthPx: number,
  handleSide?: 'left' | 'right'
): number {
  if (align === 'full' || !Number.isFinite(containerWidthPx) || containerWidthPx <= 0) {
    return align === 'full' ? 100 : normalizeFigureWidthPct(align, startWidthPct);
  }
  const side = handleSide ?? (align === 'right' ? 'left' : 'right');
  const signedDelta = side === 'left' ? -deltaX : deltaX;
  const effectiveDeltaX = align === 'center' ? signedDelta * 2 : signedDelta;
  const deltaPct = (effectiveDeltaX / containerWidthPx) * 100;
  const maxPct = align === 'center' ? 100 : MAX_FLOAT_WIDTH_PCT;
  return clampNumber(startWidthPct + deltaPct, MIN_FIGURE_WIDTH_PCT, maxPct);
}

/**
 * Appends dropped plain text into the unified textbook layout cleanly:
 * - If committedBlocks already exist, flushes any pending tailText and appends a new text block.
 * - If no committedBlocks exist yet, appends to tailText seamlessly.
 */
export function appendDroppedTextToTextbook(
  committedBlocks: TextbookConvertedBlock[],
  tailText: string,
  droppedText: string,
  tailBlockId: string,
  newBlockId: string
): {
  committedBlocks: TextbookConvertedBlock[];
  tailText: string;
  addedBlockId: string | null;
} {
  const clean = droppedText.replace(/\r\n/g, '\n').trim();
  if (!clean) {
    return { committedBlocks, tailText, addedBlockId: null };
  }

  if (committedBlocks.length === 0) {
    const nextTail = tailText.trim() ? `${tailText.trimEnd()}\n\n${clean}` : clean;
    return {
      committedBlocks,
      tailText: nextTail,
      addedBlockId: null,
    };
  }

  const nextBlocks = [...committedBlocks];
  if (tailText.trim()) {
    nextBlocks.push({
      id: tailBlockId,
      type: 'text',
      pageNumber: 0,
      content: tailText.trim(),
    });
  }
  nextBlocks.push({
    id: newBlockId,
    type: 'text',
    pageNumber: 0,
    content: clean,
  });

  return {
    committedBlocks: nextBlocks,
    tailText: '',
    addedBlockId: newBlockId,
  };
}

/**
 * Moves an existing committed block to the end of the textbook flow (below all text).
 * If unsaved tailText exists, commits that paragraph before the moved block so the
 * dragged image/block cleanly lands underneath it.
 */
export function moveTextbookBlockToTail(
  committedBlocks: TextbookConvertedBlock[],
  tailText: string,
  tailBlockId: string,
  sourceId: string
): {
  committedBlocks: TextbookConvertedBlock[];
  tailText: string;
  committedTail: boolean;
} {
  const idx = committedBlocks.findIndex((b) => b.id === sourceId);
  if (idx === -1) {
    return { committedBlocks, tailText, committedTail: false };
  }

  const trimmedTail = tailText.trim();
  const withoutSource = committedBlocks.filter((b) => b.id !== sourceId);
  const movedBlock = committedBlocks[idx];

  if (trimmedTail.length > 0) {
    return {
      committedBlocks: [
        ...withoutSource,
        {
          id: tailBlockId,
          type: 'text',
          pageNumber: 0,
          content: trimmedTail,
        },
        movedBlock,
      ],
      tailText: '',
      committedTail: true,
    };
  }

  if (idx === committedBlocks.length - 1) {
    return { committedBlocks, tailText, committedTail: false };
  }

  return {
    committedBlocks: [...withoutSource, movedBlock],
    tailText,
    committedTail: false,
  };
}

/**
 * Resolves the 3 horizontal placement positions ('left' | 'center' | 'right')
 * from a normalized horizontal pointer ratio [0..1] inside the textbook flow canvas,
 * using a small hysteresis margin around 1/3 and 2/3 thresholds to avoid edge jitter.
 */
export function resolveHorizontalSnapAlign(
  relativeX: number,
  currentAlign?: TextbookFigureAlign
): 'left' | 'center' | 'right' {
  const clamped = Math.max(0, Math.min(1, Number.isFinite(relativeX) ? relativeX : 0.5));
  const leftExit = currentAlign === 'left' ? 0.37 : 0.33;
  const rightEnter = currentAlign === 'right' ? 0.63 : 0.67;

  if (clamped < leftExit) return 'left';
  if (clamped > rightEnter) return 'right';
  return 'center';
}

/**
 * Computes the updated blocks and tail text when placing a dragged figure
 * at an exact horizontal alignment ('left' | 'center' | 'right') and vertical
 * insertion slot among the remaining blocks (or below tail text).
 */
export function applyDraggedFigurePlacement(
  committedBlocks: TextbookConvertedBlock[],
  tailText: string,
  tailBlockId: string,
  dragBlockId: string,
  otherBlockInsertIndex: number,
  targetAlign: 'left' | 'center' | 'right',
  placeBelowTail = false
): {
  committedBlocks: TextbookConvertedBlock[];
  tailText: string;
  committedTail: boolean;
} {
  const dragBlock = committedBlocks.find((b) => b.id === dragBlockId && b.type === 'figure');
  if (!dragBlock) {
    return { committedBlocks, tailText, committedTail: false };
  }

  const updatedDragBlock: TextbookConvertedBlock = {
    ...dragBlock,
    align: targetAlign,
    widthPct: normalizeFigureWidthPct(targetAlign, dragBlock.widthPct),
  };

  const remaining = committedBlocks.filter((b) => b.id !== dragBlockId);
  const trimmedTail = tailText.trim();

  if (placeBelowTail && trimmedTail.length > 0) {
    return {
      committedBlocks: [
        ...remaining,
        {
          id: tailBlockId,
          type: 'text',
          pageNumber: 0,
          content: trimmedTail,
        },
        updatedDragBlock,
      ],
      tailText: '',
      committedTail: true,
    };
  }

  const clampedIdx = Math.max(0, Math.min(remaining.length, otherBlockInsertIndex));
  const nextBlocks = [...remaining];
  nextBlocks.splice(clampedIdx, 0, updatedDragBlock);

  return {
    committedBlocks: nextBlocks,
    tailText,
    committedTail: false,
  };
}

export interface DragBlockRect {
  id: string;
  type: 'text' | 'figure';
  top: number;
  bottom: number;
  height: number;
}

/**
 * Resolves Left / Center / Right placement from the dragged card's horizontal
 * visual center inside the textbook flow canvas rather than raw cursor X, with
 * mild center-offset amplification (1.38x) so wider cards snap cleanly to Left
 * or Right without needing to hit the container wall.
 */
export function resolveCardHorizontalSnapAlign(
  cardLeft: number,
  cardWidth: number,
  flowLeft: number,
  flowWidth: number,
  currentAlign: 'left' | 'center' | 'right'
): 'left' | 'center' | 'right' {
  if (!Number.isFinite(flowWidth) || flowWidth <= 0) return currentAlign;
  const cardCenterRelX = (cardLeft + cardWidth / 2 - flowLeft) / flowWidth;
  const effectiveRelX = 0.5 + (cardCenterRelX - 0.5) * 1.38;
  return resolveHorizontalSnapAlign(effectiveRelX, currentAlign);
}

/**
 * Resolves the target vertical insertion index among non-dragged blocks using
 * the dragged card's leading edge/center and drag direction so vertical moves
 * activate quickly without layout flip-flop.
 */
export function resolveDraggedFigureInsertIndex(params: {
  remainingRects: DragBlockRect[];
  currentIndex: number;
  targetAlign: 'left' | 'center' | 'right';
  cardTop: number;
  cardHeight: number;
  movingUp: boolean;
  movingDown: boolean;
  placeholderBottom?: number;
}): number {
  const {
    remainingRects,
    currentIndex,
    targetAlign,
    cardTop,
    cardHeight,
    movingUp,
    movingDown,
    placeholderBottom,
  } = params;
  const clampedIdx = Math.max(0, Math.min(remainingRects.length, currentIndex));
  const cardCenterY = cardTop + cardHeight / 2;

  if (movingUp) {
    for (let k = 0; k < clampedIdx; k++) {
      const r = remainingRects[k];
      if (cardTop < r.bottom - Math.min(18, r.height * 0.25)) {
        return k;
      }
    }
    return clampedIdx;
  }

  if (movingDown) {
    let nextIdx = clampedIdx;
    for (let k = clampedIdx; k < remainingRects.length; k++) {
      const r = remainingRects[k];
      const isSideBySideRow =
        k === clampedIdx &&
        r.type === 'text' &&
        (targetAlign === 'left' || targetAlign === 'right');

      if (isSideBySideRow) {
        const isShortParagraph =
          placeholderBottom !== undefined && r.bottom < placeholderBottom - 16;
        const passedRow = isShortParagraph
          ? cardTop > r.bottom + 8
          : cardCenterY > r.bottom - Math.min(24, r.height * 0.25);
        if (passedRow) {
          nextIdx = k + 1;
        } else {
          break;
        }
      } else {
        if (cardCenterY > r.top + Math.min(44, r.height * 0.45)) {
          nextIdx = k + 1;
        } else {
          break;
        }
      }
    }
    return nextIdx;
  }

  return clampedIdx;
}

export interface LineSnapTarget {
  /** Block index inside dragBaseBlocks (0..baseBlocks.length, where === baseBlocks.length means end of doc) */
  blockIndex: number;
  /** Character offset inside baseBlocks[blockIndex].content (0 = before block, length = after block) */
  splitOffset: number;
  /** Unsplit visual top of the target line (relative to viewport) */
  lineTop: number;
  /** Unsplit visual bottom of the target line (relative to viewport) */
  lineBottom: number;
}

/**
 * Merges consecutive text blocks cleanly so picking up or removing a figure
 * seamlessly reunites prose that had been split across a figure.
 */
export function coalesceAdjacentTextBlocks(
  blocks: TextbookConvertedBlock[]
): TextbookConvertedBlock[] {
  const merged: TextbookConvertedBlock[] = [];
  for (const block of blocks) {
    if (block.type !== 'text') {
      merged.push(block);
      continue;
    }
    const text = (block.content || '').trim();
    if (!text) continue;

    const prev = merged[merged.length - 1];
    if (prev && prev.type === 'text' && prev.content && (prev.boxId ?? '') === (block.boxId ?? '')) {
      const prevTrimmed = prev.content.trimEnd();
      const prevLastLine = (prevTrimmed.split('\n').pop() || '').trim();
      const prevCleanEnd = prevTrimmed
        .replace(/(?:==|!!|\+\+|@@|\^\^|%%|\*\*|__|~~|\*)+$/g, '')
        .trimEnd();
      const endsStructural =
        /^(#{1,6}\s|[-*•]\s|[0-9۰-۹٠-٩]+[.)]\s|[|>`])/.test(prevLastLine) ||
        isBoxDrawingLine(prevLastLine) ||
        /\$\$$/.test(prevTrimmed);
      const endsComplete =
        endsStructural ||
        /[.!?؟:»"')\]…—–-]$/.test(prevCleanEnd) ||
        /```$/.test(prevTrimmed) ||
        /\|$/.test(prevTrimmed) ||
        (!prevTrimmed.includes('\n') &&
          (/^\*[^*\n]+\*$/.test(prevTrimmed) ||
            /^\*\*[^*\n]+\*\*$/.test(prevTrimmed) ||
            /\b(?:19|20)\d{2}$/.test(prevCleanEnd)));
      const startsStructural =
        /^(#{1,6}\s|[-*•]\s|[0-9۰-۹٠-٩]+[.)]\s|[|>`])/.test(text) ||
        isBoxDrawingLine(text.split('\n')[0] || '') ||
        /\$\$/.test(text.split('\n')[0] || '') ||
        /^[A-Z0-9\u0600-\u06FF].*:\s/.test(text.split('\n')[0] || '');

      const isAdjacentTableContinuation = shouldJoinTableBlocksWithNewline(prevTrimmed, text);
      const separator = isAdjacentTableContinuation
        ? '\n'
        : !endsComplete && !startsStructural
          ? ' '
          : '\n\n';
      merged[merged.length - 1] = {
        ...prev,
        content: `${prevTrimmed}${separator}${text}`,
      };
      continue;
    }

    merged.push({ ...block, content: text });
  }
  return merged;
}

/**
 * Builds the continuous base block sequence during a figure drag:
 * removes the dragged figure, includes any uncommitted tailText, and coalesces
 * adjacent text blocks so the user can drop the figure at any visual line.
 */
export function buildDragBaseFlow(
  committedBlocks: TextbookConvertedBlock[],
  tailText: string,
  tailBlockId: string,
  dragBlockId: string
): { baseBlocks: TextbookConvertedBlock[]; hadTailText: boolean } {
  const withoutDrag = committedBlocks.filter((b) => b.id !== dragBlockId);
  const trimmedTail = tailText.trim();
  const hadTailText = trimmedTail.length > 0;
  const combined = hadTailText
    ? [
        ...withoutDrag,
        {
          id: tailBlockId,
          type: 'text' as const,
          pageNumber: 0,
          content: trimmedTail,
        },
      ]
    : withoutDrag;

  return {
    baseBlocks: coalesceAdjacentTextBlocks(combined),
    hadTailText,
  };
}

/**
 * Returns sorted [start, end] ranges in raw markdown that should never be split in the middle
 * (fenced code blocks, block/inline math, inline code, and markdown links).
 */
export function computeProtectedMarkdownSpans(text: string): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  const patterns = [
    /```[\s\S]*?```/g,
    /\$\$[\s\S]*?\$\$/g,
    /\$[^$\n]+?\$/g,
    /`[^`\n]+?`/g,
    /\[[^\]]+\]\([^)]+\)/g,
  ];

  for (const re of patterns) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      if (m[0].length > 1) {
        spans.push([m.index, m.index + m[0].length]);
      }
    }
  }

  spans.sort((a, b) => a[0] - b[0]);
  const merged: Array<[number, number]> = [];
  for (const s of spans) {
    const last = merged[merged.length - 1];
    if (last && s[0] <= last[1]) {
      last[1] = Math.max(last[1], s[1]);
    } else {
      merged.push([s[0], s[1]]);
    }
  }
  return merged;
}

function clampOutsideProtectedSpans(
  offset: number,
  spans: Array<[number, number]>,
  textLength: number
): number {
  let out = Math.max(0, Math.min(textLength, offset));
  for (const [start, end] of spans) {
    if (out > start && out < end) {
      out = out - start <= end - out ? start : end;
      break;
    }
  }
  return out;
}

/**
 * Maps ordered visual lines (from DOM Range measurements) back to clean character split
 * offsets inside `rawText`, keeping offsets monotonic and safe around markdown/math syntax.
 */
export function mapRenderedLineStartTokensToRawOffsets(
  rawText: string,
  lines: Array<{ firstWords: string[]; approxCharLength?: number }>
): number[] {
  if (!rawText || lines.length === 0) return [0];
  const spans = computeProtectedMarkdownSpans(rawText);
  const offsets: number[] = [0];
  let cursor = 0;

  for (let i = 1; i < lines.length; i++) {
    const words = lines[i].firstWords.filter((w) => w.length > 0);
    const prevApproxLen = lines[i - 1].approxCharLength ?? 0;
    const minStep =
      prevApproxLen > 0 ? Math.max(1, Math.floor(prevApproxLen * 0.55) - 6) : 1;
    const searchFrom = Math.min(rawText.length, cursor + minStep);
    let matchedIdx = -1;

    // Try matching up to 4 words down to 1 word for accurate disambiguation
    const candidates: string[] = [];
    for (let len = Math.min(4, words.length); len >= 1; len--) {
      candidates.push(words.slice(0, len).join(' '));
    }

    for (const needle of candidates) {
      const idx = rawText.indexOf(needle, searchFrom);
      if (idx !== -1) {
        matchedIdx = idx;
        break;
      }
      const lowerRest = rawText.slice(searchFrom).toLowerCase();
      const ciIdx = lowerRest.indexOf(needle.toLowerCase());
      if (ciIdx !== -1) {
        matchedIdx = searchFrom + ciIdx;
        break;
      }
    }

    if (matchedIdx !== -1) {
      // Step back over leading markdown markers on the same line (e.g. **, _, #, -, >)
      let start = matchedIdx;
      while (start > cursor && /[*_~`]/.test(rawText[start - 1])) {
        start--;
      }
      const lineBreakBefore = rawText.lastIndexOf('\n', start - 1);
      const between = rawText.slice(lineBreakBefore + 1, start);
      if (/^\s*(?:#{1,6}\s+|[-*•>]\s+|\d+[.)]\s+)$/.test(between)) {
        start = lineBreakBefore + 1;
      }
      start = clampOutsideProtectedSpans(start, spans, rawText.length);
      if (start > cursor && start < rawText.length) {
        cursor = start;
      }
    } else {
      // Fallback: advance proportionally to the next whitespace outside protected spans
      const approx = Math.round((i / lines.length) * rawText.length);
      let ws = rawText.indexOf(' ', Math.max(cursor + 1, approx));
      if (ws === -1) ws = rawText.indexOf('\n', cursor + 1);
      if (ws !== -1 && ws < rawText.length) {
        const safe = clampOutsideProtectedSpans(ws + 1, spans, rawText.length);
        if (safe > cursor && safe < rawText.length) {
          cursor = safe;
        }
      }
    }

    offsets.push(cursor);
  }

  return offsets;
}

export function resolveSplitTextParts(
  rawText: string,
  splitOffset: number
): { before: string; after: string } {
  if (splitOffset <= 0) {
    return { before: '', after: rawText.trim() };
  }
  if (splitOffset >= rawText.length) {
    return { before: rawText.trim(), after: '' };
  }
  return {
    before: rawText.slice(0, splitOffset).trimEnd(),
    after: rawText.slice(splitOffset).trimStart(),
  };
}

/**
 * Selects the target line index inside `targets` based on card vertical position
 * and drag direction, supporting smooth 1-line-at-a-time movement in Left, Center,
 * and Right placements without flip-flop.
 */
export function resolveLineDragTarget(params: {
  targets: LineSnapTarget[];
  currentTargetIdx: number;
  targetAlign: 'left' | 'center' | 'right';
  cardTop: number;
  cardHeight: number;
  placeholderHeight: number;
  movingUp: boolean;
  movingDown: boolean;
}): number {
  const {
    targets,
    currentTargetIdx,
    cardTop,
    movingUp,
    movingDown,
  } = params;
  if (targets.length === 0) return 0;
  const clampedIdx = Math.max(0, Math.min(targets.length - 1, currentTargetIdx));

  if (movingUp) {
    for (let i = 0; i < clampedIdx; i++) {
      const t = targets[i];
      const lineHeight = Math.max(16, t.lineBottom - t.lineTop);
      const enterInset =
        lineHeight > 64
          ? Math.min(28, lineHeight * 0.25)
          : Math.min(8, lineHeight * 0.3);
      if (cardTop < t.lineBottom - enterInset) {
        return i;
      }
    }
    return clampedIdx;
  }

  if (movingDown) {
    let nextIdx = clampedIdx;
    for (let i = clampedIdx; i < targets.length - 1; i++) {
      const t = targets[i];
      const lineHeight = Math.max(16, t.lineBottom - t.lineTop);
      const passThreshold =
        lineHeight > 64
          ? t.lineTop + Math.min(72, lineHeight * 0.4)
          : t.lineBottom - 2;
      if (cardTop > passThreshold) {
        nextIdx = i + 1;
      } else {
        break;
      }
    }
    return nextIdx;
  }

  return clampedIdx;
}

/**
 * Commits a line-based figure drop into `baseBlocks`, splitting any target text block
 * cleanly at `targetSplitOffset` when landing mid-paragraph.
 */
export function applyLineDraggedFigurePlacement(params: {
  committedBlocks: TextbookConvertedBlock[];
  tailText: string;
  tailBlockId: string;
  dragBlockId: string;
  targetBlockIndex: number;
  targetSplitOffset: number;
  targetAlign: 'left' | 'center' | 'right';
  createNewBlockId: () => string;
}): {
  committedBlocks: TextbookConvertedBlock[];
  tailText: string;
  committedTail: boolean;
} {
  const {
    committedBlocks,
    tailText,
    tailBlockId,
    dragBlockId,
    targetBlockIndex,
    targetSplitOffset,
    targetAlign,
    createNewBlockId,
  } = params;

  const dragBlock = committedBlocks.find(
    (b) => b.id === dragBlockId && b.type === 'figure'
  );
  if (!dragBlock) {
    return { committedBlocks, tailText, committedTail: false };
  }

  const { boxId: _oldBoxId, boxVariant: _oldBoxVariant, ...figureBase } = dragBlock;
  const updatedFigure: TextbookConvertedBlock = {
    ...figureBase,
    align: targetAlign,
    widthPct: normalizeFigureWidthPct(targetAlign, dragBlock.widthPct),
  };

  const { baseBlocks, hadTailText } = buildDragBaseFlow(
    committedBlocks,
    tailText,
    tailBlockId,
    dragBlockId
  );

  if (baseBlocks.length === 0 || targetBlockIndex >= baseBlocks.length) {
    return {
      committedBlocks: cleanupOrphanedBoxGroups([...baseBlocks, updatedFigure]),
      tailText: '',
      committedTail: hadTailText,
    };
  }

  const safeIdx = Math.max(0, targetBlockIndex);
  const targetBlock = baseBlocks[safeIdx];

  if (targetBlock.type !== 'text' || targetSplitOffset <= 0) {
    const prevBlock = safeIdx > 0 ? baseBlocks[safeIdx - 1] : undefined;
    const inheritBox =
      Boolean(targetBlock.boxId) && Boolean(prevBlock && prevBlock.boxId === targetBlock.boxId);
    const placedFigure: TextbookConvertedBlock = inheritBox
      ? {
          ...updatedFigure,
          boxId: targetBlock.boxId,
          ...(targetBlock.boxVariant ? { boxVariant: targetBlock.boxVariant } : {}),
        }
      : updatedFigure;
    const next = [...baseBlocks];
    next.splice(safeIdx, 0, placedFigure);
    return {
      committedBlocks: cleanupOrphanedBoxGroups(next),
      tailText: '',
      committedTail: hadTailText,
    };
  }

  const raw = targetBlock.content || '';
  if (targetSplitOffset >= raw.length) {
    const nextNeighbor = safeIdx + 1 < baseBlocks.length ? baseBlocks[safeIdx + 1] : undefined;
    const inheritBox =
      Boolean(targetBlock.boxId) &&
      Boolean(nextNeighbor && nextNeighbor.boxId === targetBlock.boxId);
    const placedFigure: TextbookConvertedBlock = inheritBox
      ? {
          ...updatedFigure,
          boxId: targetBlock.boxId,
          ...(targetBlock.boxVariant ? { boxVariant: targetBlock.boxVariant } : {}),
        }
      : updatedFigure;
    const next = [...baseBlocks];
    next.splice(safeIdx + 1, 0, placedFigure);
    return {
      committedBlocks: cleanupOrphanedBoxGroups(next),
      tailText: '',
      committedTail: hadTailText,
    };
  }

  const { before, after } = resolveSplitTextParts(raw, targetSplitOffset);
  const next = [...baseBlocks];

  if (!before) {
    next.splice(safeIdx, 0, updatedFigure);
  } else if (!after) {
    next.splice(safeIdx + 1, 0, updatedFigure);
  } else {
    const insideBoxFigure: TextbookConvertedBlock = targetBlock.boxId
      ? {
          ...updatedFigure,
          boxId: targetBlock.boxId,
          ...(targetBlock.boxVariant ? { boxVariant: targetBlock.boxVariant } : {}),
        }
      : updatedFigure;
    next.splice(
      safeIdx,
      1,
      { ...targetBlock, content: before },
      insideBoxFigure,
      {
        id: createNewBlockId(),
        type: 'text',
        pageNumber: targetBlock.pageNumber,
        content: after,
        ...(targetBlock.boxId ? { boxId: targetBlock.boxId } : {}),
        ...(targetBlock.boxVariant ? { boxVariant: targetBlock.boxVariant } : {}),
      }
    );
  }

  return {
    committedBlocks: cleanupOrphanedBoxGroups(next),
    tailText: '',
    committedTail: hadTailText,
  };
}

/**
 * Splits a Markdown/LaTeX string into discrete paragraph-level chunks at blank lines
 * (and before headings) while keeping fenced code blocks, display math blocks ($$...$$),
 * tables, and single-spaced lists intact.
 */
export function splitMarkdownIntoParagraphs(raw: string): string[] {
  const normalized = normalizeMarkdownTables(
    unifySplitMarkdownCallouts(raw.replace(/\r\n/g, '\n'))
  );
  const lines = normalized.split('\n');
  const chunks: string[] = [];
  let buf: string[] = [];
  let inCodeFence = false;
  let codeFenceMarker = '';
  let inDisplayMath = false;

  const flushBuf = () => {
    const rawJoined = buf.join('\n').replace(/^(?:[ \t]*\n)+|(?:\n[ \t]*)+$/g, '');
    if (!rawJoined.trim()) {
      buf = [];
      return;
    }
    const containsDiagram = buf.some((l) => isBoxDrawingLine(l));
    const startsWithSubtextIndent = /^(?: {4,}|\t)/.test(buf[0] || '');
    const joined =
      containsDiagram || startsWithSubtextIndent ? rawJoined.trimEnd() : rawJoined.trim();
    if (joined) {
      chunks.push(joined);
    }
    buf = [];
  };

  for (const line of lines) {
    const trimmed = line.trim();

    if (!inDisplayMath) {
      const fenceMatch = trimmed.match(/^(```+|~~~+)/);
      if (fenceMatch) {
        const marker = fenceMatch[1][0];
        if (!inCodeFence) {
          inCodeFence = true;
          codeFenceMarker = marker;
        } else if (codeFenceMarker === marker) {
          inCodeFence = false;
          codeFenceMarker = '';
        }
        buf.push(line);
        continue;
      }
    }

    if (inCodeFence) {
      buf.push(line);
      continue;
    }

    // Toggle multi-line $$ ... $$ math blocks (ignore single-line $$ ... $$)
    if (trimmed.startsWith('$$')) {
      const isSingleLineDisplayMath = trimmed.length > 2 && trimmed.endsWith('$$');
      if (!isSingleLineDisplayMath) {
        inDisplayMath = !inDisplayMath;
      }
      buf.push(line);
      continue;
    }

    if (inDisplayMath) {
      buf.push(line);
      continue;
    }

    if (trimmed === '') {
      flushBuf();
      continue;
    }

    // Keep contiguous blockquote/callout blocks (> ...) grouped together as one unit,
    // and separate them from adjacent non-quote prose lines
    const isQuoteLine = trimmed.startsWith('>');
    const bufIsQuote = buf.length > 0 && buf[0].trim().startsWith('>');
    if (isQuoteLine && buf.length > 0 && !bufIsQuote) {
      flushBuf();
    } else if (!isQuoteLine && bufIsQuote) {
      flushBuf();
    }

    // Treat Markdown headings as standalone blocks even if separated by a single newline
    if (!isQuoteLine && /^#{1,6}\s+/.test(trimmed)) {
      if (buf.length > 0) {
        flushBuf();
      }
      chunks.push(trimmed);
      continue;
    }

    buf.push(line);
  }

  flushBuf();
  return chunks;
}

/**
 * Expands multi-paragraph text blocks into individual paragraph blocks and optionally
 * normalizes figure blocks to full-width layout.
 */
export function normalizeBlocksToParagraphs(
  blocks: TextbookConvertedBlock[],
  createNewBlockId: () => string,
  forceFullWidthFigures = false
): TextbookConvertedBlock[] {
  const out: TextbookConvertedBlock[] = [];
  for (const block of blocks) {
    if (block.type === 'figure') {
      out.push(
        forceFullWidthFigures
          ? { ...block, align: 'full', widthPct: 100 }
          : block
      );
      continue;
    }
    const raw = block.content ?? '';
    if (!raw.trim()) continue;
    const parts = splitMarkdownIntoParagraphs(raw);
    if (parts.length === 0) continue;
    parts.forEach((part, idx) => {
      out.push({
        ...block,
        id: idx === 0 ? block.id : createNewBlockId(),
        content: part,
      });
    });
  }
  return out;
}

const GENERIC_CAPTION_ONLY_RE =
  /^(?:figure|fig\.?|image|img|diagram|chart|graph|photo|picture|illustration|table|شکل|تصویر|نمودار|جدول)\s*[0-9۰-۹٠-٩]*(?:[./\-–—][0-9۰-۹٠-٩]+)*\s*[-–—ـ:.]?\s*(?:\((?:page|p\.?|صفحه)\s*[0-9۰-۹٠-٩]+\))?$/i;

const LEADING_FIGURE_PREFIX_RE =
  /^(?:figure|fig\.?|image|img|diagram|chart|graph|photo|picture|illustration|شکل|تصویر|نمودار)\s*[0-9۰-۹٠-٩]+(?:[./\-–—][0-9۰-۹٠-٩]+)*\s*[-–—ـ:.]\s*/i;

const TRAILING_PAGE_PARENS_RE =
  /\s*\((?:page|p\.?|صفحه)\s*[0-9۰-۹٠-٩]+\)\s*$/i;

export function isGenericOrEmptyFigureCaption(caption: string | undefined | null): boolean {
  const trimmed = (caption ?? '').trim();
  if (!trimmed) return true;
  return GENERIC_CAPTION_ONLY_RE.test(trimmed);
}

/**
 * Produces a consistent, clean descriptive title under every figure:
 * - Removes generic placeholders ("Figure 1 (Page 4)", "شکل ۱", etc.)
 * - Strips leading numbering prefixes ("شکل ۱ـ ", "Figure 4.2: ", "Fig. 1 - ") when followed by an actual title
 * - Strips trailing "(Page N)" suffixes
 */
export function cleanConsistentFigureCaption(caption: string | undefined | null): string {
  const trimmed = (caption ?? '').replace(/\s+/g, ' ').trim();
  if (!trimmed || GENERIC_CAPTION_ONLY_RE.test(trimmed)) {
    return '';
  }
  const withoutTrailingPage = trimmed.replace(TRAILING_PAGE_PARENS_RE, '').trim();
  const withoutPrefix = withoutTrailingPage.replace(LEADING_FIGURE_PREFIX_RE, '').trim();
  const candidate = withoutPrefix || withoutTrailingPage;
  if (!candidate || GENERIC_CAPTION_ONLY_RE.test(candidate)) {
    return '';
  }
  return candidate;
}

export interface AnalyzedMarkdownBlock {
  type: 'text' | 'figure';
  content?: string;
  caption?: string;
  boxId?: string;
  boxVariant?: TextbookConvertedBlock['boxVariant'];
}

function normalizeCaptionTextForDedupe(raw: string): string {
  return (raw || '')
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/^>\s*/gm, '')
    .replace(/(?:==|@@|\+\+|!!|\^\^|%%|\*\*|__|~~|`)/g, '')
    .replace(TRAILING_PAGE_PARENS_RE, '')
    .replace(/[\u200c\u200e\u200f\u0640]/g, ' ')
    .replace(/[\-–—ـ:.,،؛;()\[\]«»"']/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function doesLineDuplicateFigureCaption(candidateLine: string, figureCaption: string): boolean {
  const capTrimmed = (figureCaption || '').trim();
  if (!capTrimmed) return false;
  const lineTrimmed = candidateLine.replace(/^>\s*/, '').trim();
  if (!lineTrimmed || /^#{1,6}\s+/.test(lineTrimmed)) return false;
  if (lineTrimmed.length > Math.max(120, capTrimmed.length + 28)) return false;

  const normLine = normalizeCaptionTextForDedupe(lineTrimmed);
  const normCap = normalizeCaptionTextForDedupe(capTrimmed);
  if (!normLine || !normCap) return false;
  if (normLine === normCap) return true;
  if (normLine.replace(/\s+/g, '') === normCap.replace(/\s+/g, '')) return true;

  const cleanCap = cleanConsistentFigureCaption(capTrimmed);
  const cleanLine = cleanConsistentFigureCaption(lineTrimmed);
  if (cleanCap) {
    const normCleanCap = normalizeCaptionTextForDedupe(cleanCap);
    const normCleanLine = normalizeCaptionTextForDedupe(cleanLine || lineTrimmed);
    if (normCleanCap.length >= 4 && normCleanLine === normCleanCap) return true;
    if (
      normCleanCap.length >= 4 &&
      normCleanLine.replace(/\s+/g, '') === normCleanCap.replace(/\s+/g, '')
    ) {
      return true;
    }
  }

  return false;
}

/**
 * Strips standalone figure captions repeated immediately before or after a figure block
 * (e.g. `شکل ۴ـ دریچه‌های قلب` rendered as plain text right beneath the `شکل ۴ـ دریچه‌های قلب` image box).
 */
export function dedupeAdjacentFigureCaptions<
  T extends { type: 'text' | 'figure'; content?: string; caption?: string }
>(blocks: T[]): T[] {
  const work = blocks.map((b) => ({ ...b }));

  const stripLeadingCaptionLine = (block: T, figCaption: string): boolean => {
    if (block.type !== 'text' || !block.content) return false;
    const lines = block.content.split('\n');
    let firstIdx = lines.findIndex((l) => l.replace(/^>\s*/, '').trim().length > 0);
    if (firstIdx === -1) return false;
    if (!doesLineDuplicateFigureCaption(lines[firstIdx], figCaption)) return false;
    lines.splice(firstIdx, 1);
    while (firstIdx < lines.length && lines[firstIdx].replace(/^>\s*/, '').trim() === '') {
      lines.splice(firstIdx, 1);
    }
    block.content = lines.join('\n').trim();
    return true;
  };

  const stripTrailingCaptionLine = (block: T, figCaption: string): boolean => {
    if (block.type !== 'text' || !block.content) return false;
    const lines = block.content.split('\n');
    let lastIdx = -1;
    for (let k = lines.length - 1; k >= 0; k--) {
      if (lines[k].replace(/^>\s*/, '').trim().length > 0) {
        lastIdx = k;
        break;
      }
    }
    if (lastIdx === -1) return false;
    if (!doesLineDuplicateFigureCaption(lines[lastIdx], figCaption)) return false;
    lines.splice(lastIdx, 1);
    while (lines.length > 0 && lines[lines.length - 1].replace(/^>\s*/, '').trim() === '') {
      lines.pop();
    }
    block.content = lines.join('\n').trim();
    return true;
  };

  for (let i = 0; i < work.length; i++) {
    const fig = work[i];
    if (fig.type !== 'figure' || !fig.caption?.trim()) continue;

    for (let j = i - 1; j >= 0; j--) {
      if (work[j].type !== 'text') break;
      if (!work[j].content?.trim()) continue;
      stripTrailingCaptionLine(work[j], fig.caption);
      if (work[j].content?.trim()) break;
    }

    for (let j = i + 1; j < work.length; j++) {
      if (work[j].type !== 'text') break;
      if (!work[j].content?.trim()) continue;
      stripLeadingCaptionLine(work[j], fig.caption);
      if (work[j].content?.trim()) break;
    }
  }

  return work.filter((b) => b.type === 'figure' || Boolean(b.content?.trim()));
}

export type SemanticBoxVariant = TextbookBoxVariant;

export type HeadingVariant =
  | 'hero'
  | 'section'
  | 'summary'
  | 'quiz'
  | 'pillar'
  | 'aside'
  | 'topic'
  | 'minor';

export function classifyHeadingVariant(level: number, rawText: string): HeadingVariant {
  if (level <= 1) return 'hero';
  const cleaned = (rawText || '')
    .trim()
    .replace(/^\*{1,2}([^*]+)\*{1,2}$/, '$1')
    .trim();
  const parsed = splitHeadingLabelAndTitle(cleaned);
  const combined = `${parsed.label || ''} ${parsed.title || cleaned}`.trim();

  if (level === 2) {
    if (
      /(?:جمع[‌\s]*بندی|خلاصه(?:\s+(?:فصل|درس|بخش))?|مرور\s*کلی|summary|key\s*takeaways?|wrap[- ]?up|chapter\s+review)/i.test(
        combined
      )
    ) {
      return 'summary';
    }
    if (
      /(?:خودآزمایی|خود\s*را\s*بیازمایید|ایستگاه\s*گفت[‌\s]*و[‌\s]*گو|پرسش(?:‌ها|های)?|تمرین(?:‌ها|های)?|آزمون|ارزشیابی|self[- ]?test|quiz|check\s+yourself|practice\s+questions|review\s+questions|discussion\s+station)/i.test(
        combined
      )
    ) {
      return 'quiz';
    }
    return 'section';
  }

  if (level === 3) {
    if (
      /^(?:[0-9۰-۹٠-٩]+[.)]\s+\S|(?:گام|مرحله|اصل|مفهوم|بخش|قدم|step|part|pillar|concept)\s*[0-9۰-۹٠-٩]+)/i.test(
        cleaned
      )
    ) {
      return 'pillar';
    }
    if (
      /^(?:یک\s+(?:نکته|اشاره|ظرافت|تذکر)|نکته(?:\s|$|[:\-–—ـ])|توجه(?:\s|$|[:\-–—ـ])|بیشتر\s*بدانید|note\s*[:\-–—]|quick\s*tip|aside|tip\s*[:\-–—]|pro\s*tip|why\s+does|چرا\s)/i.test(
        cleaned
      )
    ) {
      return 'aside';
    }
    return 'topic';
  }

  return 'minor';
}

export function mapBoxVariantFromTag(rawTag: string): SemanticBoxVariant {
  const upper = (rawTag || '').toUpperCase();
  if (upper === 'TIP') return 'tip';
  if (upper === 'GOAL' || upper === 'OBJECTIVE' || upper === 'OBJECTIVES' || upper === 'FOCUS') {
    return 'goal';
  }
  if (upper === 'FORMULA' || upper === 'LAW' || upper === 'EQUATION') return 'formula';
  if (upper === 'SUMMARY' || upper === 'TAKEAWAY') return 'summary';
  if (
    upper === 'ACTIVITY' ||
    upper === 'EXERCISE' ||
    upper === 'DISCUSSION' ||
    upper === 'EXPERIMENT'
  ) {
    return 'activity';
  }
  if (upper === 'VOCAB' || upper === 'TERM' || upper === 'ETYMOLOGY' || upper === 'WORDS') {
    return 'vocab';
  }
  if (upper === 'TRAP' || upper === 'WARNING' || upper === 'CAUTION' || upper === 'IMPORTANT') {
    return 'trap';
  }
  if (upper === 'EXAMPLE') return 'example';
  if (upper === 'PROCESS' || upper === 'STEPS' || upper === 'FLOW') return 'process';
  if (upper === 'COMPARE' || upper === 'VS' || upper === 'CONTRAST') return 'compare';
  return 'key';
}

export function classifyCalloutVariantFromText(
  rawText: string,
  explicitTag?: string
): SemanticBoxVariant {
  if (explicitTag) {
    return mapBoxVariantFromTag(explicitTag);
  }
  const normalized = (rawText || '')
    .replace(/\r\n/g, '\n')
    .replace(/^>\s?/gm, '')
    .trim();
  if (!normalized) return 'quote';

  const nonEmptyLines = normalized
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  if (nonEmptyLines.length === 0) return 'quote';

  const firstPlain = nonEmptyLines[0]
    .replace(/^#{1,6}\s+/, '')
    .replace(/^\*{1,2}([^*]+)\*{1,2}/, '$1')
    .replace(/^__([^_]+)__/, '$1')
    .trim();
  const leadSample = `${firstPlain} ${nonEmptyLines[1] || ''}`;

  if (
    /^(?:هدف(?:\s+(?:این\s+)?فصل|\s+درس|\s+کلی)?|اهداف(?:\s+یادگیری)?|chapter\s+goal|learning\s+objectives?|objectives?|goal)(?:\s|$|[:\-–—ـ])/i.test(
      firstPlain
    )
  ) {
    return 'goal';
  }

  if (
    /^(?:نکته\s+(?:طلایی(?:\s+تعمیرکار(?:ان)?)?|کاربردی|تکنیکی|فنی|تجربی|کوچک|تست|کنکوری|آموزشی)|یک\s+نکته[^\n:]{0,45}|ترفند|pro\s*tip|golden\s*tip|study\s*tip|quick\s*tip|tech\s*tip|rule\s*of\s*thumb|trick)(?:\s|$|[:\-–—ـ])/i.test(
      firstPlain
    )
  ) {
    return 'tip';
  }

  if (
    /^(?:تذکر|هشدار|توجه|احتیاط|خطر|مراقب\s+باشید|اشتباه\s+رایج|warning|caution|watch\s*out|common\s*trap|pitfall|danger|important)(?:\s|$|[:\-–—ـ])/i.test(
      firstPlain
    )
  ) {
    return 'trap';
  }

  if (
    /^(?:واژه[‌\s]*شناسی|ترمینولوژی|ریشه[‌\s]*شناسی|لغت[‌\s]*نامه|terminology|glossary|etymology|vocabulary|key\s*terms?)(?:\s|$|[:\-–—ـ])/i.test(
      firstPlain
    )
  ) {
    return 'vocab';
  }

  if (
    /^(?:جمع[‌\s]*بندی|خلاصه(?:\s+(?:فصل|درس|طلایی))?|summary|key\s*takeaway|takeaway)(?:\s|$|[:\-–—ـ])/i.test(
      firstPlain
    )
  ) {
    return 'summary';
  }

  if (
    /^(?:فعالیت|آزمایش(?:\s*کنید)?|فکر\s*کنید|گفت[‌\s]*و[‌\s]*گو\s*کنید|جمع[‌\s]*آوری\s*اطلاعات|خود\s*را\s*بیازمایید|کار\s*در\s*کلاس|تمرین|activity|experiment|think\s+about\s+it|discussion|exercise|self[- ]?test)(?:\s|$|[:\-–—ـ]|[0-9۰-۹])/i.test(
      firstPlain
    )
  ) {
    return 'activity';
  }

  if (
    /^(?:مثال(?:\s+کاربردی|\s+عددی|\s+واقعی)?|نمونه|example|worked\s+example|case\s+study)(?:\s|$|[:\-–—ـ]|[0-9۰-۹])/i.test(
      firstPlain
    )
  ) {
    return 'example';
  }

  if (
    nonEmptyLines.some((l) => l.includes('||')) ||
    /^(?:مقایسه|تفاوت|comparison|contrast|vs\.?)(?:\s|$|[:\-–—ـ])/i.test(firstPlain)
  ) {
    return 'compare';
  }

  if (
    /^(?:مراحل|فرایند|ترتیب|گام[‌\s]*ها|sequence|process|workflow|steps)(?:\s|$|[:\-–—ـ])/i.test(
      firstPlain
    )
  ) {
    return 'process';
  }

  const hasDisplayMath =
    /\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]/.test(normalized) ||
    nonEmptyLines.some((l) => /^[A-Za-z]\s*=\s*[^=]/.test(l));
  if (
    hasDisplayMath &&
    (nonEmptyLines.length <= 4 ||
      /^(?:فرمول|قانون|رابطه|معادله|formula|law|equation)/i.test(leadSample))
  ) {
    return 'formula';
  }

  if (
    /^(?:نکته(?:\s+مهم|\s+کلیدی|\s+اساسی)?|بیشتر\s*بدانید|یادآوری|پیشنهاد|key\s*point|remember|learn\s*more|note)(?:\s|$|[:\-–—ـ])/i.test(
      firstPlain
    )
  ) {
    return 'key';
  }

  return 'quote';
}

export function classifyBoxGroupVariant(
  texts: string[],
  storedVariant?: SemanticBoxVariant
): SemanticBoxVariant {
  if (storedVariant && storedVariant !== 'quote') {
    return storedVariant;
  }
  const inferred = classifyCalloutVariantFromText(texts.join('\n'));
  return inferred !== 'quote' ? inferred : storedVariant || 'quote';
}

export function defaultBoxTitleForVariant(
  variant: SemanticBoxVariant,
  isPersian: boolean
): string {
  switch (variant) {
    case 'vocab':
      return isPersian ? 'واژه‌شناسی' : 'Terminology';
    case 'tip':
      return isPersian ? 'نکته طلایی' : 'Pro Tip';
    case 'goal':
      return isPersian ? 'هدف فصل' : 'Chapter Goal';
    case 'formula':
      return isPersian ? 'فرمول و قانون' : 'Key Formula';
    case 'summary':
      return isPersian ? 'جمع‌بندی' : 'Summary';
    case 'activity':
      return isPersian ? 'فعالیت' : 'Activity';
    case 'trap':
      return isPersian ? 'توجه و هشدار' : 'Common Trap';
    case 'example':
      return isPersian ? 'مثال' : 'Example';
    case 'process':
      return isPersian ? 'فرایند' : 'Sequence';
    case 'compare':
      return isPersian ? 'مقایسه' : 'Comparison';
    case 'quote':
      return isPersian ? 'نقل‌قول' : 'Quote';
    case 'key':
    default:
      return isPersian ? 'نکته کلیدی' : 'Key Point';
  }
}

function stripOneQuotePrefix(line: string): string {
  return line.replace(/^\s*>\s?/, '');
}

/**
 * Splits extracted book-page Markdown into ordered text and image-placeholder blocks
 * whenever `[[IMAGE_BOX: <subtitle>]]` (or `[[IMAGE_SLOT: <subtitle>]]`) markers appear.
 * If markers sit inside a `>` callout/activity blockquote, keeps surrounding box sections and figures
 * linked via a shared `boxId` & `boxVariant`, and strips duplicate adjacent captions.
 */
export function parseAnalyzedMarkdownWithImageBoxes(rawMarkdown: string): AnalyzedMarkdownBlock[] {
  const normalized = normalizeMarkdownTables(
    unifySplitMarkdownCallouts((rawMarkdown || '').replace(/\r\n/g, '\n'))
  ).trim();
  if (!normalized) return [];

  const blocks: AnalyzedMarkdownBlock[] = [];
  let textLines: string[] = [];
  let inCodeFence = false;
  let codeFenceMarker = '';
  let inDisplayMath = false;
  let boxSeq = 0;

  const isLonePageNumberLine = (trimmedLine: string): boolean => {
    if (!trimmedLine) return false;
    return /^(?:(?:[-–—•·]\s*)?[0-9۰-۹٠-٩]{1,4}(?:\s*[-–—•·])?|(?:صفحه|ص\.?|page|p\.?)\s*[0-9۰-۹٠-٩]{1,4})$/i.test(
      trimmedLine
    );
  };

  const flushText = () => {
    const joined = textLines.join('\n').trim();
    textLines = [];
    if (joined) {
      blocks.push({ type: 'text', content: joined });
    }
  };

  const markerRegex = /\[\[\s*(?:IMAGE_BOX|IMAGE_SLOT)(?:\s*:\s*([^\]]*?))?\s*\]\]/gi;
  const allLines = normalized.split('\n');

  const emitBoxedQuoteRun = (quoteRawLines: string[]) => {
    const strippedLines = quoteRawLines.map(stripOneQuotePrefix);
    let boxVariant: NonNullable<TextbookConvertedBlock['boxVariant']> = 'quote';
    const joinedInnerRaw = strippedLines.join('\n');
    const isPersian = /[\u0600-\u06FF]/.test(joinedInnerRaw);

    const firstNonEmptyIdx = strippedLines.findIndex((l) => l.trim().length > 0);
    if (firstNonEmptyIdx !== -1) {
      const tagMatch = strippedLines[firstNonEmptyIdx]
        .trim()
        .match(CALLOUT_TAG_LINE_RE);
      if (tagMatch) {
        boxVariant = mapBoxVariantFromTag(tagMatch[1]);
        const rest = (tagMatch[2] || '').trim();
        const defaultLabel = defaultBoxTitleForVariant(boxVariant, isPersian);
        if (!rest) {
          const nextIdx = strippedLines.findIndex(
            (l, idx) => idx > firstNonEmptyIdx && l.trim().length > 0
          );
          const nextLine = nextIdx !== -1 ? strippedLines[nextIdx].trim() : '';
          if (
            /^#{1,6}\s+/.test(nextLine) ||
            BARE_TIER3_ACTIVITY_RE.test(cleanHeadingDecoration(nextLine))
          ) {
            strippedLines.splice(firstNonEmptyIdx, 1);
          } else {
            strippedLines[firstNonEmptyIdx] = `### ${defaultLabel}`;
          }
        } else if (/^#{1,6}\s+/.test(rest)) {
          strippedLines[firstNonEmptyIdx] = rest;
        } else if (BARE_TIER3_ACTIVITY_RE.test(cleanHeadingDecoration(rest))) {
          strippedLines[firstNonEmptyIdx] = `### ${normalizeBoxLabelLanguage(
            cleanHeadingDecoration(rest),
            joinedInnerRaw
          )}`;
        } else {
          strippedLines[firstNonEmptyIdx] = `### ${defaultLabel} — ${cleanHeadingDecoration(rest)}`;
        }
      } else {
        boxVariant = classifyCalloutVariantFromText(joinedInnerRaw);
      }
    }

    const normalizedInner = normalizeMarkdownHeadingHierarchy(strippedLines.join('\n'));
    const boxId = `box_${++boxSeq}`;
    let innerBuf: string[] = [];

    const flushInnerText = () => {
      const joined = innerBuf.join('\n').trim();
      innerBuf = [];
      if (joined) {
        blocks.push({ type: 'text', content: joined, boxId, boxVariant });
      }
    };

    for (const innerLine of normalizedInner.split('\n')) {
      if (isLonePageNumberLine(innerLine.trim())) continue;
      markerRegex.lastIndex = 0;
      if (!markerRegex.test(innerLine)) {
        innerBuf.push(innerLine);
        continue;
      }
      markerRegex.lastIndex = 0;
      let cursor = 0;
      let m: RegExpExecArray | null;
      while ((m = markerRegex.exec(innerLine)) !== null) {
        const before = innerLine.slice(cursor, m.index).trim();
        if (before) innerBuf.push(before);
        flushInnerText();
        const subtitle = (m[1] ?? '').replace(/\s+/g, ' ').trim();
        blocks.push({
          type: 'figure',
          caption: subtitle,
          boxId,
          boxVariant,
        });
        cursor = m.index + m[0].length;
      }
      const after = innerLine.slice(cursor).trim();
      if (after) innerBuf.push(after);
    }

    flushInnerText();
  };

  for (let lineIdx = 0; lineIdx < allLines.length; lineIdx++) {
    const line = allLines[lineIdx];
    const trimmed = line.trim();

    if (!inDisplayMath) {
      const fenceMatch = trimmed.match(/^(```+|~~~+)/);
      if (fenceMatch) {
        const marker = fenceMatch[1][0];
        if (!inCodeFence) {
          inCodeFence = true;
          codeFenceMarker = marker;
        } else if (codeFenceMarker === marker) {
          inCodeFence = false;
          codeFenceMarker = '';
        }
        textLines.push(line);
        continue;
      }
    }

    if (inCodeFence) {
      textLines.push(line);
      continue;
    }

    if (trimmed.startsWith('$$')) {
      const isSingleLineDisplayMath = trimmed.length > 2 && trimmed.endsWith('$$');
      if (!isSingleLineDisplayMath) {
        inDisplayMath = !inDisplayMath;
      }
      textLines.push(line);
      continue;
    }

    if (inDisplayMath) {
      textLines.push(line);
      continue;
    }

    if (isLonePageNumberLine(trimmed)) {
      continue;
    }

    // Group contiguous `>` blockquote runs so any [[IMAGE_BOX: ...]] inside them stays enclosed in the box
    if (trimmed.startsWith('>')) {
      const quoteRun: string[] = [line];
      let scan = lineIdx + 1;
      while (scan < allLines.length && allLines[scan].trim().startsWith('>')) {
        quoteRun.push(allLines[scan]);
        scan++;
      }
      const hasEmbeddedMarker = quoteRun.some((ql) => {
        markerRegex.lastIndex = 0;
        return markerRegex.test(ql);
      });
      if (hasEmbeddedMarker) {
        flushText();
        emitBoxedQuoteRun(quoteRun);
        lineIdx = scan - 1;
        continue;
      }
      textLines.push(...quoteRun);
      lineIdx = scan - 1;
      continue;
    }

    markerRegex.lastIndex = 0;
    if (!markerRegex.test(line)) {
      textLines.push(line);
      continue;
    }

    // Handle one or more top-level [[IMAGE_BOX: ...]] markers on this line
    markerRegex.lastIndex = 0;
    let cursor = 0;
    let match: RegExpExecArray | null;
    while ((match = markerRegex.exec(line)) !== null) {
      const before = line.slice(cursor, match.index).replace(/^>\s*/, '').trim();
      if (before) {
        textLines.push(before);
      }
      flushText();
      const subtitle = (match[1] ?? '').replace(/\s+/g, ' ').trim();
      blocks.push({
        type: 'figure',
        caption: subtitle,
      });
      cursor = match.index + match[0].length;
    }

    const after = line.slice(cursor).replace(/^>\s*/, '').trim();
    if (after) {
      textLines.push(after);
    }
  }

  flushText();
  return dedupeAdjacentFigureCaptions(blocks);
}

const MAX_SCRAPE_URLS_PER_PASTE = 5;

function parseHttpUrlToken(rawToken: string): string | null {
  const token = rawToken.trim().replace(/^<+|>+$/g, '');
  if (!token || !/^https?:\/\//i.test(token)) return null;
  try {
    const parsed = new URL(token);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (!parsed.hostname || (!parsed.hostname.includes('.') && parsed.hostname !== 'localhost')) {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
}

/**
 * Detects when clipboard plain text consists exclusively of one or more standalone
 * http(s) website URLs (rather than normal prose containing an inline link).
 */
export function extractStandaloneUrlsFromPaste(rawText: string): string[] | null {
  const trimmed = (rawText || '').trim();
  if (!trimmed) return null;

  const tokens = trimmed.split(/\s+/).filter(Boolean);
  if (tokens.length === 0 || tokens.length > MAX_SCRAPE_URLS_PER_PASTE) {
    return null;
  }

  const urls: string[] = [];
  const seen = new Set<string>();
  for (const token of tokens) {
    const normalized = parseHttpUrlToken(token);
    if (!normalized) return null;
    if (!seen.has(normalized)) {
      seen.add(normalized);
      urls.push(normalized);
    }
  }

  return urls.length > 0 ? urls : null;
}

/**
 * Extracts standalone URLs from drag-and-drop DataTransfer text/uri-list or text/plain.
 */
export function extractUrlsFromDropData(
  uriList: string | undefined | null,
  plainText: string | undefined | null
): string[] | null {
  if (uriList && uriList.trim()) {
    const cleaned = uriList
      .replace(/\r\n/g, '\n')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith('#'))
      .join('\n');
    const fromUriList = extractStandaloneUrlsFromPaste(cleaned);
    if (fromUriList) return fromUriList;
  }
  return extractStandaloneUrlsFromPaste(plainText || '');
}

const NOISE_IMAGE_ALT_OR_URL_RE =
  /\b(?:avatar|logo|icon|badge|sponsor|sponsored|advert(?:isement)?|banner|promo|share|twitter|facebook|instagram|linkedin|whatsapp|telegram|youtube|pinterest|reddit|cookie|subscribe|newsletter|1x1|pixel|tracking|favicon|masthead)\b/i;

/**
 * Deterministic fallback cleaner for scraped webpage Markdown:
 * converts meaningful inline Markdown images into `[[IMAGE_BOX: caption]]`
 * while skipping UI/ad/avatar icons and preserving fenced code blocks.
 */
export function convertMarkdownImagesToImageBoxes(rawMarkdown: string): string {
  const normalized = (rawMarkdown || '').replace(/\r\n/g, '\n').trim();
  if (!normalized) return '';

  const lines = normalized.split('\n');
  const out: string[] = [];
  let inCodeFence = false;
  let codeFenceMarker = '';

  for (const line of lines) {
    const trimmed = line.trim();
    const fenceMatch = trimmed.match(/^(```+|~~~+)/);
    if (fenceMatch) {
      const marker = fenceMatch[1][0];
      if (!inCodeFence) {
        inCodeFence = true;
        codeFenceMarker = marker;
      } else if (codeFenceMarker === marker) {
        inCodeFence = false;
        codeFenceMarker = '';
      }
      out.push(line);
      continue;
    }

    if (inCodeFence) {
      out.push(line);
      continue;
    }

    // Handle clickable markdown image [![alt](imgUrl)](linkUrl) or plain ![alt](imgUrl)
    let nextLine = line.replace(
      /\[!\[([^\]]*)\]\(([^)\s]+(?:\s+"[^"]*")?)\)\]\(([^)]+)\)/g,
      (_full, rawAlt: string, rawSrc: string) => {
        const alt = rawAlt.replace(/\s+/g, ' ').trim();
        if (!alt || NOISE_IMAGE_ALT_OR_URL_RE.test(alt) || NOISE_IMAGE_ALT_OR_URL_RE.test(rawSrc)) {
          return '';
        }
        return `\n\n[[IMAGE_BOX: ${alt}]]\n\n`;
      }
    );

    nextLine = nextLine.replace(
      /!\[([^\]]*)\]\(([^)\s]+(?:\s+"[^"]*")?)\)/g,
      (_full, rawAlt: string, rawSrc: string) => {
        const alt = rawAlt.replace(/\s+/g, ' ').trim();
        if (!alt || NOISE_IMAGE_ALT_OR_URL_RE.test(alt) || NOISE_IMAGE_ALT_OR_URL_RE.test(rawSrc)) {
          return '';
        }
        return `\n\n[[IMAGE_BOX: ${alt}]]\n\n`;
      }
    );

    if (nextLine.trim() || line === '') {
      out.push(nextLine);
    }
  }

  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

const WEBPAGE_CHROME_LINE_RE = new RegExp(
  [
    '^\\s*(?:\\[(?:skip to (?:main content|navigation|content|footer|search)|jump to (?:content|navigation)|back to top)\\]\\([^)]*\\)\\s*)+$',
    '^\\s*(?:skip to (?:main content|navigation|content|footer|search)|jump to (?:content|navigation)|back to top)\\s*$',
    '^\\s*(?:close dialog(?:ue)?|next image|previous image|toggle caption|view image in fullscreen)(?:\\s+\\d+\\/\\d+|\\s+(?:close dialog(?:ue)?|next image|previous image|toggle caption))*\\s*$',
    '^\\s*(?:#{1,6}\\s+|\\*{1,2})?support the guardian\\b.*$',
    '^\\s*(?:available for everyone,? funded by readers|fund independent journalism with|support once from just \\$|please contribute if you can \\$[\\d,]+ of \\$[\\d,]+ goal|the guardian has something us newsrooms don[\'’]t|can you spare \\d+ seconds to support our year-end fundraiser)\\b.*$',
    '^\\s*(?:[-*•]\\s+)?(?:far fewer asks for support|ad-free reading on all your devices|we welcome support of any size,? any time|collapse banner|black friday offer\\b.*|support another way\\b.*)$',
    '^\\s*now live:\\s*our critical year-end fundraiser\\b.*$',
    '^\\s*©\\s*\\d{4}\\s+.*all rights reserved.*$',
    '^\\s*(?:advertisement|sponsored|cookie policy|manage cookies|accept all cookies|reject all|sign in|create account|subscribe now|follow us|share this article|copy link|print this page|continue|make a year-end gift|support us)\\s*$',
  ].join('|'),
  'i'
);

const WEBPAGE_FOOTER_START_RE = new RegExp(
  [
    '^\\s*(?:#{1,6}\\s+)?(?:explore more on these topics|more on this story|most viewed|most popular|related stories|recommended for you)\\s*$',
    '^\\s*(?:#{1,6}\\s+)?now live:\\s*our critical year-end fundraiser\\b',
    '^\\s*©\\s*\\d{4}\\s+.*all rights reserved',
    '^\\s*(?:\\[?back to top\\]?(?:\\([^)]*\\))?)\\s*$',
  ].join('|'),
  'i'
);

function isPureMarkdownLinkLine(trimmed: string): boolean {
  const cleaned = trimmed.replace(/^[-*•]\s+/, '').trim();
  return /^\[[^\]\n]+\]\(https?:\/\/[^)\s]+(?:\s+"[^"]*")?\)$/.test(cleaned);
}

/**
 * Deterministically strips webpage navigation chrome, skip links, lightbox controls,
 * donation/fundraiser banners, tracking URLs, and footer link blocks while preserving
 * fenced code blocks and editorial image tags.
 */
export function precleanWebpageMarkdown(rawMarkdown: string): string {
  const normalized = (rawMarkdown || '').replace(/\r\n/g, '\n').trim();
  if (!normalized) return '';

  const rawLines = normalized.split('\n');

  // Pass 1: Drop runs of >= 4 pure navigation link lines (navbars / footer menus) outside code fences
  const withoutNavRuns: string[] = [];
  let inCodeFence = false;
  let codeFenceMarker = '';
  let rIdx = 0;

  while (rIdx < rawLines.length) {
    const line = rawLines[rIdx];
    const trimmed = line.trim();
    const fenceMatch = trimmed.match(/^(```+|~~~+)/);
    if (fenceMatch) {
      const marker = fenceMatch[1][0];
      if (!inCodeFence) {
        inCodeFence = true;
        codeFenceMarker = marker;
      } else if (codeFenceMarker === marker) {
        inCodeFence = false;
        codeFenceMarker = '';
      }
      withoutNavRuns.push(line);
      rIdx++;
      continue;
    }

    if (!inCodeFence && isPureMarkdownLinkLine(trimmed)) {
      let end = rIdx;
      let linkCount = 0;
      while (end < rawLines.length) {
        const cand = rawLines[end].trim();
        if (cand === '') {
          end++;
          continue;
        }
        if (isPureMarkdownLinkLine(cand)) {
          linkCount++;
          end++;
          continue;
        }
        break;
      }
      if (linkCount >= 4) {
        rIdx = end;
        continue;
      }
    }

    withoutNavRuns.push(line);
    rIdx++;
  }

  // Pass 2: Protect code fences, drop trailing footer blocks & chrome lines, unwrap clickable images & links
  const out: string[] = [];
  inCodeFence = false;
  codeFenceMarker = '';
  let proseCharsSeen = 0;

  for (let i = 0; i < withoutNavRuns.length; i++) {
    const line = withoutNavRuns[i];
    const trimmed = line.trim();
    const fenceMatch = trimmed.match(/^(```+|~~~+)/);
    if (fenceMatch) {
      const marker = fenceMatch[1][0];
      if (!inCodeFence) {
        inCodeFence = true;
        codeFenceMarker = marker;
      } else if (codeFenceMarker === marker) {
        inCodeFence = false;
        codeFenceMarker = '';
      }
      out.push(line);
      continue;
    }

    if (inCodeFence) {
      out.push(line);
      continue;
    }

    if (
      proseCharsSeen >= 500 &&
      i >= Math.floor(withoutNavRuns.length * 0.45) &&
      WEBPAGE_FOOTER_START_RE.test(trimmed)
    ) {
      break;
    }

    if (WEBPAGE_CHROME_LINE_RE.test(trimmed)) {
      continue;
    }

    // Preserve clickable editorial images as plain Markdown images so image boxes survive
    let cleanedLine = line.replace(
      /\[!\[([^\]]*)\]\(([^)\s]+(?:\s+"[^"]*")?)\)\]\(([^)]+)\)/g,
      '![$1]($2)'
    );

    // Strip tracking-heavy inline markdown links to readable anchor text (never raw URLs)
    cleanedLine = cleanedLine.replace(
      /(?<!!)\[([^\]\n]+)\]\(https?:\/\/[^)\s]+(?:\s+"[^"]*")?\)/g,
      '$1'
    );

    const cleanedTrimmed = cleanedLine.trim();
    if (cleanedTrimmed && WEBPAGE_CHROME_LINE_RE.test(cleanedTrimmed)) {
      continue;
    }

    if (cleanedTrimmed.length > 0) {
      proseCharsSeen += cleanedTrimmed.length;
    }
    out.push(cleanedLine);
  }

  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Deterministic reader-mode fallback when Gemini webpage structuring is unavailable.
 */
export function cleanScrapedWebpageFallback(rawMarkdown: string): string {
  const precleaned = precleanWebpageMarkdown(rawMarkdown);
  return convertMarkdownImagesToImageBoxes(precleaned);
}

export function decodeHtmlEntities(input: string): string {
  return (input || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;|&rsquo;|&lsquo;/gi, "'")
    .replace(/&ldquo;|&rdquo;/gi, '"')
    .replace(/&ndash;/gi, '–')
    .replace(/&mdash;/gi, '—')
    .replace(/&#(\d+);/g, (_m, code) => {
      const n = Number(code);
      return Number.isFinite(n) && n > 0 ? String.fromCodePoint(n) : '';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => {
      const n = Number.parseInt(hex, 16);
      return Number.isFinite(n) && n > 0 ? String.fromCodePoint(n) : '';
    });
}

export interface WebpageHtmlMetadata {
  title?: string;
  author?: string;
  publishedDate?: string;
  heroImageAlt?: string;
  heroImageUrl?: string;
}

function getHtmlMetaTagContent(html: string, attrVal: string): string {
  const escaped = attrVal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const tagRe = new RegExp(`<meta\\b[^>]*?(?:property|name)\\s*=\\s*["']${escaped}["'][^>]*>`, 'gi');
  const altOrderRe = new RegExp(`<meta\\b[^>]*?content\\s*=\\s*["']([^"']*)["'][^>]*?(?:property|name)\\s*=\\s*["']${escaped}["'][^>]*>`, 'i');

  let match: RegExpExecArray | null;
  while ((match = tagRe.exec(html)) !== null) {
    const tag = match[0];
    const contentMatch = tag.match(/\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    const val = (contentMatch?.[1] ?? contentMatch?.[2] ?? '').trim();
    if (val) return decodeHtmlEntities(val).replace(/\s+/g, ' ').trim();
  }

  const altMatch = html.match(altOrderRe);
  if (altMatch?.[1]) {
    return decodeHtmlEntities(altMatch[1]).replace(/\s+/g, ' ').trim();
  }
  return '';
}

function stripSiteNameFromPageTitle(rawTitle: string, siteName: string, pageUrl: string): string {
  let cleaned = rawTitle.replace(/\s+/g, ' ').trim();
  if (!cleaned) return '';

  let hostBrand = '';
  try {
    hostBrand = new URL(pageUrl).hostname.replace(/^www\./i, '').split('.')[0] || '';
  } catch {
    hostBrand = '';
  }

  const sepSplit = cleaned.split(/\s+(?:\||—|–|·|::|»|-)\s+/);
  if (sepSplit.length >= 2) {
    const lastPart = sepSplit[sepSplit.length - 1].trim().toLowerCase();
    const siteLower = siteName.trim().toLowerCase();
    const matchesSite =
      (siteLower && (lastPart === siteLower || siteLower.includes(lastPart) || lastPart.includes(siteLower))) ||
      (hostBrand && hostBrand.length >= 3 && lastPart.replace(/[^a-z0-9]/g, '').includes(hostBrand.toLowerCase()));
    if (matchesSite || (sepSplit.length === 2 && lastPart.length <= 28 && sepSplit[0].trim().length >= 16)) {
      cleaned = sepSplit.slice(0, -1).join(' — ').trim();
    }
  }
  return cleaned;
}

function isLikelyChromeHeading(text: string, siteName: string, pageUrl: string): boolean {
  const lower = text.trim().toLowerCase();
  if (!lower || lower.length < 4 || lower.length > 260) return true;
  if (/^(?:menu|navigation|search|subscribe|sign in|log in|cookie|table of contents|related|skip to)/i.test(lower)) {
    return true;
  }
  if (siteName && lower === siteName.trim().toLowerCase()) return true;
  try {
    const host = new URL(pageUrl).hostname.replace(/^www\./i, '').toLowerCase();
    const root = host.split('.')[0];
    if (lower === host || (root.length >= 3 && lower === root)) return true;
  } catch {
    // ignore URL parse error
  }
  return false;
}

function extractJsonLdArticleMetadata(html: string): {
  headline?: string;
  author?: string;
  datePublished?: string;
  imageUrl?: string;
  imageCaption?: string;
} {
  const scriptRe = /<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m: RegExpExecArray | null;
  const articleTypes = /Article|NewsArticle|BlogPosting|TechArticle|ReportageNewsArticle/i;

  const inspectNode = (node: unknown): ReturnType<typeof extractJsonLdArticleMetadata> | null => {
    if (!node || typeof node !== 'object') return null;
    if (Array.isArray(node)) {
      for (const item of node) {
        const res = inspectNode(item);
        if (res) return res;
      }
      return null;
    }
    const obj = node as Record<string, unknown>;
    if (Array.isArray(obj['@graph'])) {
      const fromGraph = inspectNode(obj['@graph']);
      if (fromGraph) return fromGraph;
    }
    const rawType = Array.isArray(obj['@type']) ? obj['@type'].join(' ') : String(obj['@type'] || '');
    if (articleTypes.test(rawType) || (typeof obj.headline === 'string' && obj.headline.trim().length > 8)) {
      const headline = typeof obj.headline === 'string' ? decodeHtmlEntities(obj.headline).replace(/\s+/g, ' ').trim() : undefined;
      let author: string | undefined;
      const rawAuthor = obj.author;
      if (typeof rawAuthor === 'string') {
        author = decodeHtmlEntities(rawAuthor).trim();
      } else if (Array.isArray(rawAuthor) && rawAuthor[0] && typeof rawAuthor[0] === 'object') {
        const name = (rawAuthor[0] as Record<string, unknown>).name;
        if (typeof name === 'string') author = decodeHtmlEntities(name).trim();
      } else if (rawAuthor && typeof rawAuthor === 'object') {
        const name = (rawAuthor as Record<string, unknown>).name;
        if (typeof name === 'string') author = decodeHtmlEntities(name).trim();
      }
      const datePublished =
        typeof obj.datePublished === 'string' ? obj.datePublished.trim() : undefined;

      let imageUrl: string | undefined;
      let imageCaption: string | undefined;
      const rawImg = obj.image;
      if (typeof rawImg === 'string') {
        imageUrl = rawImg.trim();
      } else if (Array.isArray(rawImg) && rawImg.length > 0) {
        const first = rawImg[0];
        if (typeof first === 'string') imageUrl = first.trim();
        else if (first && typeof first === 'object') {
          const imgObj = first as Record<string, unknown>;
          if (typeof imgObj.url === 'string') imageUrl = imgObj.url.trim();
          if (typeof imgObj.caption === 'string') imageCaption = decodeHtmlEntities(imgObj.caption).trim();
        }
      } else if (rawImg && typeof rawImg === 'object') {
        const imgObj = rawImg as Record<string, unknown>;
        if (typeof imgObj.url === 'string') imageUrl = imgObj.url.trim();
        if (typeof imgObj.caption === 'string') imageCaption = decodeHtmlEntities(imgObj.caption).trim();
      }

      return { headline, author, datePublished, imageUrl, imageCaption };
    }
    return null;
  };

  while ((m = scriptRe.exec(html)) !== null) {
    const rawJson = (m[1] || '').trim();
    if (!rawJson) continue;
    try {
      const parsed = JSON.parse(rawJson);
      const hit = inspectNode(parsed);
      if (hit) return hit;
    } catch {
      // Ignore malformed JSON-LD blocks
    }
  }
  return {};
}

function formatReadablePublishedDate(rawDate: string | undefined): string | undefined {
  const trimmed = (rawDate || '').trim();
  if (!trimmed) return undefined;
  // Already human-formatted like "26th November 2026"
  if (/[A-Za-z]{3,}/.test(trimmed) && !/^\d{4}-\d{2}-\d{2}T/.test(trimmed)) {
    return trimmed;
  }
  const parsed = Date.parse(trimmed);
  if (!Number.isFinite(parsed)) return trimmed;
  try {
    return new Intl.DateTimeFormat('en-US', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      timeZone: 'UTC',
    }).format(new Date(parsed));
  } catch {
    return trimmed;
  }
}

/**
 * Extracts clean editorial metadata (headline, author, date, hero image) from raw HTML
 * when article scrapers omit top-of-page headers situated outside the inner prose container.
 */
export function extractWebpageMetadataFromHtml(
  html: string,
  pageUrl: string
): WebpageHtmlMetadata {
  if (!html || typeof html !== 'string') return {};

  const siteName = getHtmlMetaTagContent(html, 'og:site_name');
  const ogTitleRaw =
    getHtmlMetaTagContent(html, 'og:title') ||
    getHtmlMetaTagContent(html, 'twitter:title');
  const titleTagMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const docTitleRaw = titleTagMatch?.[1]
    ? decodeHtmlEntities(titleTagMatch[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim())
    : '';
  const jsonLd = extractJsonLdArticleMetadata(html);

  const ogTitle = stripSiteNameFromPageTitle(ogTitleRaw, siteName, pageUrl);
  const docTitle = stripSiteNameFromPageTitle(docTitleRaw, siteName, pageUrl);

  // Strip scripts, styles, and navbars before scanning on-page <h1> tags
  const strippedForH1 = html
    .replace(/<(script|style|noscript|svg|nav)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ');
  const h1Matches: string[] = [];
  const h1Re = /<h1\b[^>]*>([\s\S]*?)<\/h1>/gi;
  let h1Match: RegExpExecArray | null;
  while ((h1Match = h1Re.exec(strippedForH1)) !== null) {
    const plain = decodeHtmlEntities(h1Match[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
    if (plain && !isLikelyChromeHeading(plain, siteName, pageUrl)) {
      h1Matches.push(plain);
    }
  }

  let bestH1 = h1Matches[0] || '';
  if (h1Matches.length > 1) {
    const targetRef = (ogTitle || docTitle || jsonLd.headline || '').toLowerCase();
    const matchingH1 = h1Matches.find((h) => {
      const hl = h.toLowerCase();
      return targetRef && (targetRef.includes(hl) || hl.includes(targetRef));
    });
    if (matchingH1) bestH1 = matchingH1;
  }

  const title = bestH1 || jsonLd.headline || ogTitle || docTitle || undefined;

  const metaAuthor =
    getHtmlMetaTagContent(html, 'author') ||
    getHtmlMetaTagContent(html, 'article:author');
  const author =
    (metaAuthor && !/^https?:\/\//i.test(metaAuthor) ? metaAuthor : undefined) ||
    jsonLd.author;

  // Prefer visible <time> text if concise; otherwise format published_time / JSON-LD datePublished
  const timeMatch = strippedForH1.match(/<time\b[^>]*>([\s\S]*?)<\/time>/i);
  const visibleTime = timeMatch?.[1]
    ? decodeHtmlEntities(timeMatch[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim())
    : '';
  const metaPubTime =
    getHtmlMetaTagContent(html, 'article:published_time') ||
    getHtmlMetaTagContent(html, 'og:published_time') ||
    jsonLd.datePublished;
  const publishedDate =
    (visibleTime && visibleTime.length >= 6 && visibleTime.length <= 42 ? visibleTime : undefined) ||
    formatReadablePublishedDate(metaPubTime);

  const ogImageUrl =
    getHtmlMetaTagContent(html, 'og:image') ||
    getHtmlMetaTagContent(html, 'twitter:image') ||
    jsonLd.imageUrl;
  const ogImageAlt =
    getHtmlMetaTagContent(html, 'og:image:alt') ||
    getHtmlMetaTagContent(html, 'twitter:image:alt') ||
    jsonLd.imageCaption;

  let heroImageUrl: string | undefined =
    ogImageUrl && !NOISE_IMAGE_ALT_OR_URL_RE.test(ogImageUrl) ? ogImageUrl : undefined;
  let heroImageAlt: string | undefined =
    ogImageAlt && !NOISE_IMAGE_ALT_OR_URL_RE.test(ogImageAlt) ? ogImageAlt : undefined;

  // Look for a matching <figure>/<img alt> or <figcaption> in the main HTML if alt is missing
  if (!heroImageAlt) {
    const scope =
      html.match(/<article\b[\s\S]*?<\/article>/i)?.[0] ||
      html.match(/<main\b[\s\S]*?<\/main>/i)?.[0] ||
      html;
    const figureMatch = scope.match(
      /<figure\b[^>]*>([\s\S]{0,1800}?)<\/figure>/i
    );
    if (figureMatch) {
      const figInner = figureMatch[1];
      const capMatch = figInner.match(/<figcaption[^>]*>([\s\S]*?)<\/figcaption>/i);
      const figCap = capMatch?.[1]
        ? decodeHtmlEntities(capMatch[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim())
        : '';
      const imgMatch = figInner.match(/<img\b[^>]*>/i);
      const imgAltMatch = imgMatch?.[0]?.match(/\balt\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
      const imgAlt = decodeHtmlEntities((imgAltMatch?.[1] || imgAltMatch?.[2] || '').trim());
      const imgSrcMatch = imgMatch?.[0]?.match(/\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
      const imgSrc = (imgSrcMatch?.[1] || imgSrcMatch?.[2] || '').trim();
      if (imgSrc && !NOISE_IMAGE_ALT_OR_URL_RE.test(imgSrc)) {
        if (!heroImageUrl) heroImageUrl = imgSrc;
        const picked = figCap || imgAlt;
        if (picked && !NOISE_IMAGE_ALT_OR_URL_RE.test(picked)) {
          heroImageAlt = picked;
        }
      }
    }
  }

  return {
    ...(title ? { title } : {}),
    ...(author ? { author } : {}),
    ...(publishedDate ? { publishedDate } : {}),
    ...(heroImageUrl ? { heroImageUrl } : {}),
    ...(heroImageAlt ? { heroImageAlt } : {}),
  };
}

function normalizeComparableTitle(input: string): string {
  return (input || '')
    .toLowerCase()
    .replace(/[#*_`~]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

export function markdownStartsWithArticleTitle(markdown: string): boolean {
  const topLines = (markdown || '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 3);
  return topLines.some((line) => /^#\s+\S/.test(line));
}

/**
 * Guarantees a scraped webpage document begins with a clear top-level `# <Title>` heading
 * when a genuine article headline was discovered, upgrading an initial `## Title` or plain
 * duplicate title line instead of skipping or duplicating it.
 */
export function ensureWebpageMarkdownHasTitle(
  markdown: string,
  resolvedTitle?: string
): string {
  const trimmedMd = (markdown || '').replace(/\r\n/g, '\n').trim();
  const cleanTitle = (resolvedTitle || '').replace(/\s+/g, ' ').trim();
  if (!trimmedMd) {
    return cleanTitle ? `# ${cleanTitle}` : '';
  }

  if (markdownStartsWithArticleTitle(trimmedMd)) {
    return trimmedMd;
  }

  if (!cleanTitle) {
    return trimmedMd;
  }

  const lines = trimmedMd.split('\n');
  const firstNonEmptyIdx = lines.findIndex((l) => l.trim().length > 0);
  if (firstNonEmptyIdx !== -1) {
    const firstLine = lines[firstNonEmptyIdx].trim();
    const firstStripped = firstLine.replace(/^#{1,3}\s+/, '').trim();
    if (normalizeComparableTitle(firstStripped) === normalizeComparableTitle(cleanTitle)) {
      lines[firstNonEmptyIdx] = `# ${firstStripped}`;
      return lines.join('\n').trim();
    }
  }

  return `# ${cleanTitle}\n\n${trimmedMd}`;
}

const ORDINAL_OR_NUM_TOKEN =
  '(?:[0-9۰-۹٠-٩]+|[IVXLCDM]+|یکم?|دوم?|سوم?|چهارم?|پنجم?|ششم?|هفتم?|هشتم?|نهم?|دهم?|یازدهم?|دوازدهم?|اول|آغازین|نخست|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|one|two|three|four|five|six|seven|eight|nine|ten)';

const TIER1_KEYWORD =
  '(?:فصل|بخش|باب|جلد|کتاب|chapter|ch\\.?|unit|part|module|book|volume|vol\\.?)';
const TIER2_KEYWORD =
  '(?:گفتار|درس|مبحث|جلسه|پودمان|موضوع|lesson|lecture|section|sec\\.?|topic|session|subunit)';
const TIER3_ACTIVITY_KEYWORD =
  '(?:فعالیت|فکر\\s*کنید|بیشتر\\s*بدانید|گفت[‌\\s]*و[‌\\s]*گو\\s*کنید|جمع[‌\\s]*آوری\\s*اطلاعات|خود\\s*را\\s*بیازمایید|آزمایش(?:\\s*کنید)?|کار\\s*در\\s*کلاس|واژه[‌\\s]*شناسی|ترمینولوژی|terminology|glossary|activity|experiment|lab(?:oratory)?|think\\s+about\\s+it|learn\\s+more|discussion|exercise)';
const TIER3_STRUCTURAL_KEYWORD =
  '(?:لایه|مرحله|گام|پله|بخش\\s+فرعی|layer|stage|step|phase)';

const BARE_TIER1_RE = new RegExp(
  `^(${TIER1_KEYWORD}\\s+${ORDINAL_OR_NUM_TOKEN})\\s*[:\\-–—ـ.]?\\s*$`,
  'i'
);
const PREFIXED_TIER1_RE = new RegExp(
  `^(${TIER1_KEYWORD}\\s+${ORDINAL_OR_NUM_TOKEN})\\s*(?:[:\\-–—ـ]+\\s*|\\s+[-–—ـ]\\s*|\\s+)(.+)$`,
  'i'
);

const BARE_TIER2_RE = new RegExp(
  `^(${TIER2_KEYWORD}\\s+${ORDINAL_OR_NUM_TOKEN}|[-–—]?\\s*[0-9۰-۹٠-٩]+[-.][0-9۰-۹٠-٩]+)\\s*[:\\-–—ـ.]?\\s*$`,
  'i'
);
const PREFIXED_TIER2_RE = new RegExp(
  `^(${TIER2_KEYWORD}\\s+${ORDINAL_OR_NUM_TOKEN}|[-–—]?\\s*[0-9۰-۹٠-٩]+[-.][0-9۰-۹٠-٩]+)\\s*(?:[:\\-–—ـ.]+\\s*|\\s+[-–—ـ]\\s*|\\s+)(.+)$`,
  'i'
);

const BARE_TIER3_ACTIVITY_RE = new RegExp(
  `^(${TIER3_ACTIVITY_KEYWORD}(?:\\s+${ORDINAL_OR_NUM_TOKEN})?)\\s*[:\\-–—ـ.]?\\s*$`,
  'i'
);
const PREFIXED_TIER3_ACTIVITY_RE = new RegExp(
  `^(${TIER3_ACTIVITY_KEYWORD}(?:\\s+${ORDINAL_OR_NUM_TOKEN})?)\\s*(?:[:\\-–—ـ]+\\s*|\\s+[-–—ـ]\\s*|\\s+)(.+)$`,
  'i'
);
const BARE_TIER3_STRUCTURAL_RE = new RegExp(
  `^(${TIER3_STRUCTURAL_KEYWORD}\\s+${ORDINAL_OR_NUM_TOKEN})\\s*[:\\-–—ـ.]?\\s*$`,
  'i'
);
const PREFIXED_TIER3_STRUCTURAL_RE = new RegExp(
  `^(${TIER3_STRUCTURAL_KEYWORD}\\s+${ORDINAL_OR_NUM_TOKEN})\\s*(?:[:\\-–—ـ]+\\s*|\\s+[-–—ـ]\\s*)(.+)$`,
  'i'
);
const DECIMAL_TIER3_RE = /^[0-9۰-۹٠-٩]+[-.][0-9۰-۹٠-٩]+[-.][0-9۰-۹٠-٩]+(?:\s|$|[:\-–—ـ.])/;

const NON_MERGEABLE_NEXT_HEADING_RE = new RegExp(
  `^(?:${TIER1_KEYWORD}\\s+${ORDINAL_OR_NUM_TOKEN}|${TIER2_KEYWORD}\\s+${ORDINAL_OR_NUM_TOKEN}|${TIER3_ACTIVITY_KEYWORD}|${TIER3_STRUCTURAL_KEYWORD}\\s+${ORDINAL_OR_NUM_TOKEN}|شکل\\s*[0-9۰-۹٠-٩]|جدول\\s*[0-9۰-۹٠-٩]|figure\\s*[0-9]|fig\\.?\\s*[0-9]|table\\s*[0-9])(?:\\b|\\s|$|[:\\-–—ـ.])`,
  'i'
);

export function normalizeBoxLabelLanguage(rawLabel: string, contextText = ''): string {
  const trimmed = rawLabel.trim();
  if (/^ترمینولوژی(?:\s|$)/i.test(trimmed)) {
    return trimmed.replace(/^ترمینولوژی/i, 'واژه‌شناسی');
  }
  if (/^terminology$/i.test(trimmed)) {
    return /[\u0600-\u06FF]/.test(contextText) ? 'واژه‌شناسی' : 'Terminology';
  }
  return trimmed;
}

function cleanHeadingDecoration(raw: string): string {
  return raw
    .trim()
    .replace(/^\*{1,2}([^*]+)\*{1,2}$/, '$1')
    .trim();
}

export interface ParsedHeadingParts {
  label: string | null;
  title: string;
  tierHint: 1 | 2 | 3 | null;
}

function normalizeNumericSectionLabel(raw: string): string {
  const cleaned = raw.trim().replace(/^[-–—]\s*/, '');
  if (/^[0-9۰-۹٠-٩]+(?:[-–—][0-9۰-۹٠-٩]+)+$/.test(cleaned)) {
    return cleaned.replace(/[-–—]/g, '.');
  }
  return cleaned;
}

/**
 * Splits a combined heading like "فصل ۴ — گردش مواد در بدن" or "گفتار ۱: قلب"
 * or "Chapter 4 — Circulation" or "4.1 Heart Anatomy" into its structural label
 * and title while keeping non-structural headings intact.
 */
export function splitHeadingLabelAndTitle(headingText: string): ParsedHeadingParts {
  const cleaned = cleanHeadingDecoration(headingText);
  if (!cleaned) {
    return { label: null, title: '', tierHint: null };
  }

  const bare1 = cleaned.match(BARE_TIER1_RE);
  if (bare1) {
    return { label: null, title: bare1[1].trim(), tierHint: 1 };
  }
  const pref1 = cleaned.match(PREFIXED_TIER1_RE);
  if (pref1 && pref1[2].trim()) {
    return { label: pref1[1].trim(), title: pref1[2].trim(), tierHint: 1 };
  }

  const bare2 = cleaned.match(BARE_TIER2_RE);
  if (bare2) {
    return { label: null, title: normalizeNumericSectionLabel(bare2[1]), tierHint: 2 };
  }
  const pref2 = cleaned.match(PREFIXED_TIER2_RE);
  if (pref2 && pref2[2].trim()) {
    return {
      label: normalizeNumericSectionLabel(pref2[1]),
      title: pref2[2].trim(),
      tierHint: 2,
    };
  }

  const bare3 = cleaned.match(BARE_TIER3_ACTIVITY_RE);
  if (bare3) {
    return {
      label: null,
      title: normalizeBoxLabelLanguage(bare3[1].trim(), cleaned),
      tierHint: 3,
    };
  }
  const pref3 = cleaned.match(PREFIXED_TIER3_ACTIVITY_RE);
  if (pref3 && pref3[2].trim()) {
    const label = normalizeBoxLabelLanguage(pref3[1].trim(), cleaned);
    // Strip accidental duplicated "واژه‌شناسی" / "Terminology" / "ترمینولوژی" inside title
    let title = pref3[2].trim();
    if (/^(?:واژه‌شناسی|ترمینولوژی|terminology)$/i.test(label)) {
      title = title
        .replace(/^(?:واژه[‌\s]*شناسی|ترمینولوژی|terminology)\s*[:\-–—ـ.]?\s*/i, '')
        .trim();
    }
    if (!title) {
      return { label: null, title: label, tierHint: 3 };
    }
    return { label, title, tierHint: 3 };
  }

  const bareStruct3 = cleaned.match(BARE_TIER3_STRUCTURAL_RE);
  if (bareStruct3) {
    return {
      label: null,
      title: bareStruct3[1].trim(),
      tierHint: 3,
    };
  }
  const prefStruct3 = cleaned.match(PREFIXED_TIER3_STRUCTURAL_RE);
  if (prefStruct3 && prefStruct3[2].trim()) {
    return {
      label: prefStruct3[1].trim(),
      title: prefStruct3[2].trim(),
      tierHint: 3,
    };
  }

  if (DECIMAL_TIER3_RE.test(cleaned)) {
    const dotted = cleaned.replace(
      /^([0-9۰-۹٠-٩]+(?:[-–—][0-9۰-۹٠-٩]+){2,})/,
      (m) => m.replace(/[-–—]/g, '.')
    );
    return { label: null, title: dotted, tierHint: 3 };
  }

  return { label: null, title: cleaned, tierHint: null };
}

/**
 * Resolves the universal heading depth (1..4) for structural book divisions:
 * - Level 1: Chapter / Unit / Part / فصل / بخش / باب
 * - Level 2: Lesson / Lecture / Section / گفتار / درس / 4.1
 * - Level 3: Printed book activities (فعالیت / بیشتر بدانید / ...) or 4.1.2
 */
export function inferUniversalHeadingLevel(headingText: string, originalLevel: number): number {
  const { tierHint } = splitHeadingLabelAndTitle(headingText);
  if (tierHint === 1) return 1;
  if (tierHint === 2) return 2;
  if (tierHint === 3) return Math.max(originalLevel, 3);
  return Math.max(1, Math.min(6, originalLevel));
}

function getBareMergeableLabel(
  headingText: string,
  contextText = ''
): { label: string; tier: 1 | 2 | 3 } | null {
  const cleaned = cleanHeadingDecoration(headingText);
  const m1 = cleaned.match(BARE_TIER1_RE);
  if (m1) return { label: m1[1].trim(), tier: 1 };
  const m2 = cleaned.match(BARE_TIER2_RE);
  if (m2) return { label: m2[1].trim(), tier: 2 };
  const m3 = cleaned.match(BARE_TIER3_ACTIVITY_RE);
  if (m3) return { label: normalizeBoxLabelLanguage(m3[1].trim(), contextText), tier: 3 };
  return null;
}

function isMergeableNextHeading(headingText: string, bareTier: 1 | 2 | 3): boolean {
  const cleaned = cleanHeadingDecoration(headingText);
  if (!cleaned) return false;
  if (NON_MERGEABLE_NEXT_HEADING_RE.test(cleaned)) return false;
  if (cleaned.length > 110) return false;
  if (bareTier === 3 && DECIMAL_TIER3_RE.test(cleaned)) return false;
  return true;
}

function extractStandaloneBoldTitle(rawLineContent: string): string | null {
  const trimmed = rawLineContent.trim();
  const m = trimmed.match(/^(?:\*\*([^*\n]+)\*\*|__([^_\n]+)__)$/);
  if (!m) return null;
  const candidate = (m[1] || m[2] || '').trim();
  if (!candidate || candidate.length > 95) return null;
  // Never absorb bolded step/sentence prose or colon lead-ins like "**وسایل و مواد لازم:**"
  if (/[.!?؟؛;:]$/.test(candidate)) return null;
  if (NON_MERGEABLE_NEXT_HEADING_RE.test(candidate)) return null;
  return candidate;
}

const CALLOUT_TAG_LINE_RE =
  /^\[!(KEY|NOTE|TIP|TRAP|WARNING|CAUTION|IMPORTANT|EXAMPLE|PROCESS|STEPS|FLOW|VOCAB|TERM|ETYMOLOGY|WORDS|COMPARE|VS|CONTRAST|GOAL|OBJECTIVE|OBJECTIVES|FOCUS|FORMULA|LAW|EQUATION|SUMMARY|TAKEAWAY|ACTIVITY|EXERCISE|DISCUSSION|EXPERIMENT)\](?:\s+(.*))?$/i;

const CALLOUT_KEYWORD_LINE_RE =
  /^(?:نکته(?:\s+(?:طلایی|مهم|کاربردی|کلیدی|کوچک|تکمیلی|تست|کنکوری|آموزشی|فنی|تعمیرکار(?:ان|ی)?|اصلی|حیاتی|نجات[‌\s]*بخش|[^\n:]{0,40}))*|هدف(?:\s+(?:این\s+)?فصل|\s+درس)?|اهداف(?:\s+یادگیری)?|فرمول|قانون\b|تذکر|هشدار|توجه|بیشتر\s*بدانید|فعالیت|آزمایش(?:\s*کنید)?|فکر\s*کنید|گفت[‌\s]*و[‌\s]*گو\s*کنید|جمع[‌\s]*آوری\s*اطلاعات|خود\s*را\s*بیازمایید|کار\s*در\s*کلاس|واژه[‌\s]*شناسی|ترمینولوژی|جمع[‌\s]*بندی|یادآوری|پیشنهاد|یک\s+نکته[^\n:]{0,50}|pro\s*tip|golden\s*tip|study\s*tip|quick\s*tip|tip|chapter\s+goal|learning\s+objectives?|goal|formula|key\s*point|key\s*takeaway|summary|important(?:\s+note)?|note|warning|caution|trap|common\s*trap|watch\s*out|remember|trick|rule\s*of\s*thumb|example|activity|experiment|learn\s*more|terminology|glossary)(?:\s|$|[:\-–—ـ])/i;

function getNonEmptyTrimmedLines(lines: string[]): string[] {
  return lines.map((l) => l.trim()).filter(Boolean);
}

function stripTitleEmphasis(raw: string): string {
  return raw
    .trim()
    .replace(/^\*{1,3}([^*\n]+)\*{1,3}$/, '$1')
    .replace(/^__([^_\n]+)__$/, '$1')
    .trim();
}

function isSingleCalloutHeaderLine(rawLine: string, requireExplicitCallout = false): boolean {
  const trimmed = rawLine.trim();
  if (!trimmed) return false;
  if (CALLOUT_TAG_LINE_RE.test(trimmed)) return true;

  const isMarkdownHeading = /^#{1,6}\s+/.test(trimmed);
  const withoutHashes = trimmed.replace(/^#{1,6}\s+/, '').trim();
  const isWrappedBold = /^(?:\*\*[^*\n]+\*\*|__[^_\n]+__)$/.test(withoutHashes);
  const plain = stripTitleEmphasis(withoutHashes);
  if (!plain || plain.length > 130) return false;
  if (/^\[\[\s*(?:TB_FIG_\d+|IMAGE_BOX|IMAGE_SLOT|DOCX_IMG_\d+)/i.test(plain)) return false;

  const endsWithColon = /[:：]$/.test(plain);
  const endsWithSentencePunct = /[.!?؟؛]$/.test(plain);
  const hasCalloutKeyword = CALLOUT_KEYWORD_LINE_RE.test(plain);

  if (requireExplicitCallout) {
    return (
      !endsWithSentencePunct &&
      (hasCalloutKeyword || endsWithColon || (isMarkdownHeading && hasCalloutKeyword))
    );
  }

  return (
    isMarkdownHeading ||
    endsWithColon ||
    (isWrappedBold && !endsWithSentencePunct) ||
    (hasCalloutKeyword && !endsWithSentencePunct)
  );
}

function isCalloutHeaderOnlyLines(strippedLines: string[], requireExplicitCallout = false): boolean {
  const nonEmpty = getNonEmptyTrimmedLines(strippedLines);
  if (nonEmpty.length === 0 || nonEmpty.length > 2) return false;

  if (nonEmpty.length === 1) {
    return isSingleCalloutHeaderLine(nonEmpty[0], requireExplicitCallout);
  }

  const firstTag = nonEmpty[0].match(CALLOUT_TAG_LINE_RE);
  if (firstTag && !(firstTag[2] || '').trim()) {
    return isSingleCalloutHeaderLine(nonEmpty[1], requireExplicitCallout);
  }

  // e.g. `> ### بیشتر بدانید` + `> **عنوان بخش**`
  if (
    BARE_TIER3_ACTIVITY_RE.test(cleanHeadingDecoration(nonEmpty[0].replace(/^#{1,6}\s+/, ''))) &&
    isSingleCalloutHeaderLine(nonEmpty[1], false)
  ) {
    return true;
  }

  return false;
}

function quoteBlockHasCalloutHeader(strippedLines: string[]): boolean {
  const nonEmpty = getNonEmptyTrimmedLines(strippedLines);
  if (nonEmpty.length === 0) return false;
  return isSingleCalloutHeaderLine(nonEmpty[0], true);
}

function quoteBlockStartsIndependentCard(strippedLines: string[]): boolean {
  const nonEmpty = getNonEmptyTrimmedLines(strippedLines);
  if (nonEmpty.length === 0) return true;
  const first = nonEmpty[0];
  if (CALLOUT_TAG_LINE_RE.test(first)) return true;
  if (/^#{1,6}\s+/.test(first)) return true;
  if (/^(?:[-—–]\s*\S|ـ\s*\S)/.test(first) && nonEmpty.length === 1) return true;
  const plain = stripTitleEmphasis(first);
  if (CALLOUT_KEYWORD_LINE_RE.test(plain) && (/[:：]$/.test(plain) || /^(?:\*\*|__)/.test(first))) {
    return true;
  }
  return false;
}

const GOAL_HEADER_LINE_RE =
  /^(?:\[!GOAL\]|\[!OBJECTIVES?\]|\[!FOCUS\]|(?:هدف(?:\s+(?:این\s+)?فصل|\s+درس)?|اهداف(?:\s+یادگیری)?)(?=$|\s|[:：\-–—])|chapter\s+goal\b|learning\s+objectives?\b)/i;

function isGoalQuoteRun(strippedLines: string[]): boolean {
  const first = getNonEmptyTrimmedLines(strippedLines)[0] || '';
  if (!first) return false;
  const plain = stripTitleEmphasis(first.replace(/^#{1,6}\s+/, ''));
  return GOAL_HEADER_LINE_RE.test(plain);
}

function isMergeableProseContinuationRun(lines: string[]): boolean {
  const nonEmpty = getNonEmptyTrimmedLines(lines);
  if (nonEmpty.length === 0) return false;
  const first = nonEmpty[0];
  if (/^#{1,6}\s+/.test(first)) return false;
  if (/^(?:```+|~~~+|\$\$|\\\[|---+|\*\*\*+|___+)$/.test(first)) return false;
  if (/^\[\[\s*(?:TB_FIG_\d+|IMAGE_BOX|IMAGE_SLOT|DOCX_IMG_\d+)/i.test(first)) return false;
  if (STANDALONE_LIST_LINE_RE.test(first)) return false;
  if (isPipeTableRowCandidate(first) || isMarkdownTableSeparatorLine(first)) return false;
  if (CALLOUT_KEYWORD_LINE_RE.test(stripTitleEmphasis(first))) return false;
  if (splitHeadingLabelAndTitle(first).tierHint !== null) return false;
  if (isBoxDrawingLine(lines[0] || '')) return false;
  return true;
}

/**
 * Reunites callout/tip/activity blockquote headers that were separated from their body
 * across blank lines without `>` prefixes (e.g. `> **نکته طلایی تعمیرکار:**\n\n> متن...`
 * or `> **نکته طلایی تعمیرکار:**\n\nمتن...`) into a single continuous `>` card.
 */
export function unifySplitMarkdownCallouts(rawMarkdown: string): string {
  const normalized = (rawMarkdown || '').replace(/\r\n/g, '\n');
  if (!normalized.includes('>')) return normalized;

  type Run =
    | { kind: 'quote'; lines: string[] }
    | { kind: 'blank'; lines: string[] }
    | { kind: 'other'; lines: string[] }
    | { kind: 'atomic'; lines: string[] };

  const allLines = normalized.split('\n');
  const runs: Run[] = [];
  let i = 0;

  while (i < allLines.length) {
    const line = allLines[i];
    const trimmed = line.trim();

    if (/^(```+|~~~+)/.test(trimmed)) {
      const marker = trimmed.match(/^(```+|~~~+)/)![1][0];
      const atomicLines = [line];
      i++;
      while (i < allLines.length) {
        atomicLines.push(allLines[i]);
        const endMatch = allLines[i].trim().match(/^(```+|~~~+)/);
        if (endMatch && endMatch[1][0] === marker) {
          i++;
          break;
        }
        i++;
      }
      runs.push({ kind: 'atomic', lines: atomicLines });
      continue;
    }

    if (trimmed.startsWith('$$') && !(trimmed.length > 2 && trimmed.endsWith('$$'))) {
      const atomicLines = [line];
      i++;
      while (i < allLines.length) {
        atomicLines.push(allLines[i]);
        if (allLines[i].trim().endsWith('$$')) {
          i++;
          break;
        }
        i++;
      }
      runs.push({ kind: 'atomic', lines: atomicLines });
      continue;
    }

    if (trimmed === '') {
      const blankLines: string[] = [];
      while (i < allLines.length && allLines[i].trim() === '') {
        blankLines.push(allLines[i]);
        i++;
      }
      runs.push({ kind: 'blank', lines: blankLines });
      continue;
    }

    if (trimmed.startsWith('>')) {
      const qLines: string[] = [];
      while (i < allLines.length && allLines[i].trim().startsWith('>')) {
        qLines.push(allLines[i]);
        i++;
      }
      runs.push({ kind: 'quote', lines: qLines });
      continue;
    }

    if (
      /^#{1,6}\s+/.test(trimmed) ||
      /^(?:---+|\*\*\*+|___+)$/.test(trimmed) ||
      /^\[\[\s*(?:TB_FIG_\d+|IMAGE_BOX|IMAGE_SLOT|DOCX_IMG_\d+)/i.test(trimmed)
    ) {
      runs.push({ kind: 'atomic', lines: [line] });
      i++;
      continue;
    }

    const otherLines: string[] = [];
    while (i < allLines.length) {
      const curT = allLines[i].trim();
      if (
        curT === '' ||
        curT.startsWith('>') ||
        /^(```+|~~~+)/.test(curT) ||
        curT.startsWith('$$') ||
        /^#{1,6}\s+/.test(curT) ||
        /^(?:---+|\*\*\*+|___+)$/.test(curT) ||
        /^\[\[\s*(?:TB_FIG_\d+|IMAGE_BOX|IMAGE_SLOT|DOCX_IMG_\d+)/i.test(curT)
      ) {
        break;
      }
      otherLines.push(allLines[i]);
      i++;
    }
    runs.push({ kind: 'other', lines: otherLines });
  }

  const outRuns: Run[] = [];
  let r = 0;
  while (r < runs.length) {
    const curRun = runs[r];
    if (curRun.kind !== 'quote') {
      outRuns.push(curRun);
      r++;
      continue;
    }

    let accQuoteLines = [...curRun.lines];
    let scan = r + 1;

    while (scan < runs.length) {
      const maybeBlank = runs[scan];
      const nextIdx = maybeBlank.kind === 'blank' ? scan + 1 : scan;
      if (nextIdx >= runs.length) break;

      const candidate = runs[nextIdx];
      const accStripped = accQuoteLines.map(stripOneQuotePrefix);
      const headerOnly = isCalloutHeaderOnlyLines(accStripped, false);

      if (candidate.kind === 'quote') {
        const candStripped = candidate.lines.map(stripOneQuotePrefix);
        const candFirst = getNonEmptyTrimmedLines(candStripped)[0] || '';
        const candHasTag = CALLOUT_TAG_LINE_RE.test(candFirst);
        const canJoinQuote =
          (headerOnly && !candHasTag) ||
          (quoteBlockHasCalloutHeader(accStripped) && !quoteBlockStartsIndependentCard(candStripped));

        if (canJoinQuote) {
          const lastNonEmptyAcc = accQuoteLines[accQuoteLines.length - 1]?.trim() === '>';
          if (maybeBlank.kind === 'blank' && !lastNonEmptyAcc) {
            accQuoteLines.push('>');
          }
          accQuoteLines.push(...candidate.lines);
          scan = nextIdx + 1;
          continue;
        }
        break;
      }

      if (
        candidate.kind === 'other' &&
        (isCalloutHeaderOnlyLines(accStripped, true) ||
          (isGoalQuoteRun(accStripped) && accQuoteLines.length <= 24)) &&
        isMergeableProseContinuationRun(candidate.lines)
      ) {
        const lastNonEmptyAcc = accQuoteLines[accQuoteLines.length - 1]?.trim() === '>';
        if (maybeBlank.kind === 'blank' && !lastNonEmptyAcc) {
          accQuoteLines.push('>');
        }
        for (const ol of candidate.lines) {
          accQuoteLines.push(ol.trim() ? `> ${ol.trimStart()}` : '>');
        }
        scan = nextIdx + 1;
        continue;
      }

      // If an image marker inside a split > box immediately follows a header-only > callout, pull it in if followed by >
      break;
    }

    outRuns.push({ kind: 'quote', lines: accQuoteLines });
    r = scan;
  }

  return outRuns.map((run) => run.lines.join('\n')).join('\n');
}

function hasUnescapedTablePipe(line: string): boolean {
  const trimmed = (line || '').trim();
  if (!trimmed.includes('|')) return false;
  let inBacktick = false;
  let inMath = false;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === '\\') {
      i++;
      continue;
    }
    if (ch === '`') {
      inBacktick = !inBacktick;
      continue;
    }
    if (!inBacktick && ch === '$') {
      if (trimmed[i + 1] === '$') {
        i++;
        continue;
      }
      inMath = !inMath;
      continue;
    }
    if (!inBacktick && !inMath && ch === '|') {
      return true;
    }
  }
  return false;
}

/**
 * Splits a Markdown table row into trimmed cell strings while respecting
 * escaped pipes (`\|`), inline code spans (`` `...` ``), and inline math (`$...$`).
 */
export function splitMarkdownTableRow(line: string): string[] {
  const trimmed = (line || '').trim();
  if (!trimmed) return [];

  const pipeIndices: number[] = [];
  let inBacktick = false;
  let inMath = false;

  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === '\\') {
      i++;
      continue;
    }
    if (ch === '`') {
      inBacktick = !inBacktick;
      continue;
    }
    if (!inBacktick && ch === '$') {
      if (trimmed[i + 1] === '$') {
        i++;
        continue;
      }
      inMath = !inMath;
      continue;
    }
    if (!inBacktick && !inMath && ch === '|') {
      pipeIndices.push(i);
    }
  }

  if (pipeIndices.length === 0) {
    return [trimmed.replace(/\\\|/g, '|')];
  }

  let start = 0;
  let end = trimmed.length;
  let activePipes = pipeIndices;

  if (activePipes[0] === 0) {
    start = 1;
    activePipes = activePipes.slice(1);
  }
  if (activePipes.length > 0 && activePipes[activePipes.length - 1] === end - 1) {
    end = end - 1;
    activePipes = activePipes.slice(0, -1);
  }

  const cells: string[] = [];
  let cursor = start;
  for (const pIdx of activePipes) {
    cells.push(trimmed.slice(cursor, pIdx).trim().replace(/\\\|/g, '|'));
    cursor = pIdx + 1;
  }
  cells.push(trimmed.slice(cursor, end).trim().replace(/\\\|/g, '|'));
  return cells;
}

/**
 * Returns true if a Markdown line is a GFM table separator row (e.g. `| :--- | :--- |`,
 * `|---|---|`, `--- | ---`, or smart-dash autocorrects like `| :— | :— |`).
 */
export function isMarkdownTableSeparatorLine(line: string): boolean {
  const trimmed = (line || '').trim();
  if (!hasUnescapedTablePipe(trimmed)) return false;
  if (!/[-–—]/.test(trimmed)) return false;
  const cells = splitMarkdownTableRow(trimmed);
  if (cells.length === 0) return false;
  let hasMultiDashCell = false;
  for (const cell of cells) {
    const normalized = cell.replace(/[–—]/g, '-').trim();
    if (!/^:?-{1,}:?$/.test(normalized)) return false;
    if (/-{2,}/.test(normalized)) hasMultiDashCell = true;
  }
  return hasMultiDashCell || (cells.length >= 2 && trimmed.startsWith('|'));
}

/**
 * Parses column alignment hints from a Markdown separator row.
 * `:---` and `---` map to `'start'` so RTL Persian columns remain naturally right-aligned.
 */
export function parseMarkdownTableAlignments(
  separatorLine: string
): Array<'start' | 'center' | 'right'> {
  return splitMarkdownTableRow(separatorLine).map((cell) => {
    const trimmed = cell.replace(/[–—]/g, '-').trim();
    const startsColon = trimmed.startsWith(':');
    const endsColon = trimmed.endsWith(':');
    if (startsColon && endsColon) return 'center';
    if (!startsColon && endsColon) return 'right';
    return 'start';
  });
}

export function isPipeTableRowCandidate(line: string): boolean {
  const trimmed = (line || '').trim();
  if (!trimmed) return false;
  if (isMarkdownTableSeparatorLine(trimmed)) return false;
  if (/^(?:```+|~~~+|#{1,6}\s+|>|\$\$|\\\[|\[\[)/.test(trimmed)) return false;
  if (/^(?:[-*•]\s+|[0-9۰-۹٠-٩]+[.)]\s+)/.test(trimmed)) return false;
  if (isBoxDrawingLine(line)) return false;
  return hasUnescapedTablePipe(trimmed);
}

function isPipeTableRowCompatibleAcrossBlank(line: string, expectedCols: number): boolean {
  if (!isPipeTableRowCandidate(line)) return false;
  const trimmed = line.trim();
  if (trimmed.startsWith('|') || trimmed.endsWith('|')) return true;
  return expectedCols >= 2 && splitMarkdownTableRow(trimmed).length === expectedCols;
}

function findNextNonBlankLineIndex(lines: string[], fromIdx: number): number {
  let idx = fromIdx;
  while (idx < lines.length && lines[idx].trim() === '') {
    idx++;
  }
  return idx;
}

function blockEndsWithActiveTable(content: string): boolean {
  const nonEmpty = content
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  if (nonEmpty.length === 0) return false;
  let lastSepIdx = -1;
  for (let i = nonEmpty.length - 1; i >= 0; i--) {
    if (isMarkdownTableSeparatorLine(nonEmpty[i])) {
      lastSepIdx = i;
      break;
    }
  }
  if (lastSepIdx === -1) return false;
  for (let k = lastSepIdx + 1; k < nonEmpty.length; k++) {
    if (!isPipeTableRowCandidate(nonEmpty[k])) return false;
  }
  return true;
}

function isWholeBlockTableRowContinuation(content: string): boolean {
  const nonEmpty = content
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  if (nonEmpty.length === 0) return false;
  return nonEmpty.every((l) => isPipeTableRowCandidate(l));
}

export function shouldJoinTableBlocksWithNewline(
  prevContent: string,
  nextContent: string
): boolean {
  const prevNonEmpty = prevContent
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const nextNonEmpty = nextContent
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  if (prevNonEmpty.length === 0 || nextNonEmpty.length === 0) return false;

  const prevLast = prevNonEmpty[prevNonEmpty.length - 1];
  const nextFirst = nextNonEmpty[0];

  if (isPipeTableRowCandidate(prevLast) && isMarkdownTableSeparatorLine(nextFirst)) {
    return true;
  }
  if (blockEndsWithActiveTable(prevContent) && isWholeBlockTableRowContinuation(nextContent)) {
    return true;
  }
  return false;
}

function normalizeFlatMarkdownTableLines(lines: string[]): string[] {
  const out: string[] = [];
  let inCodeFence = false;
  let codeFenceMarker = '';
  let inDisplayMath = false;
  let inTable = false;
  let expectedCols = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!inDisplayMath) {
      const fenceMatch = trimmed.match(/^(```+|~~~+)/);
      if (fenceMatch) {
        inTable = false;
        expectedCols = 0;
        const marker = fenceMatch[1][0];
        if (!inCodeFence) {
          inCodeFence = true;
          codeFenceMarker = marker;
        } else if (codeFenceMarker === marker) {
          inCodeFence = false;
          codeFenceMarker = '';
        }
        out.push(line);
        continue;
      }
    }

    if (inCodeFence) {
      out.push(line);
      continue;
    }

    if (trimmed.startsWith('$$')) {
      inTable = false;
      expectedCols = 0;
      const isSingleLineDisplayMath = trimmed.length > 2 && trimmed.endsWith('$$');
      if (!isSingleLineDisplayMath) {
        inDisplayMath = !inDisplayMath;
      }
      out.push(line);
      continue;
    }

    if (inDisplayMath) {
      out.push(line);
      continue;
    }

    if (trimmed.startsWith('>')) {
      inTable = false;
      expectedCols = 0;
      const quoteRun: string[] = [line];
      let scan = i + 1;
      while (scan < lines.length && lines[scan].trim().startsWith('>')) {
        quoteRun.push(lines[scan]);
        scan++;
      }
      const stripped = quoteRun.map(stripOneQuotePrefix);
      const normalizedInner = normalizeFlatMarkdownTableLines(stripped);
      for (const inner of normalizedInner) {
        out.push(inner.trim().length === 0 ? '>' : `> ${inner}`);
      }
      i = scan - 1;
      continue;
    }

    if (trimmed === '') {
      const nextIdx = findNextNonBlankLineIndex(lines, i + 1);
      if (nextIdx < lines.length) {
        const nextLine = lines[nextIdx];
        // Case 1: Header row separated from its separator row by blank lines
        if (
          !inTable &&
          out.length > 0 &&
          isPipeTableRowCandidate(out[out.length - 1]) &&
          isMarkdownTableSeparatorLine(nextLine)
        ) {
          i = nextIdx - 1;
          continue;
        }
        // Case 2: Blank line(s) between separator/body row and next body row of the same table
        if (inTable && isPipeTableRowCompatibleAcrossBlank(nextLine, expectedCols)) {
          const afterNextIdx = findNextNonBlankLineIndex(lines, nextIdx + 1);
          const nextStartsNewTable =
            afterNextIdx < lines.length && isMarkdownTableSeparatorLine(lines[afterNextIdx]);
          if (!nextStartsNewTable) {
            i = nextIdx - 1;
            continue;
          }
        }
      }

      inTable = false;
      expectedCols = 0;
      out.push(line);
      continue;
    }

    if (isMarkdownTableSeparatorLine(trimmed)) {
      inTable = true;
      expectedCols = splitMarkdownTableRow(trimmed).length;
      out.push(line);
      continue;
    }

    if (inTable) {
      const nextIdx = findNextNonBlankLineIndex(lines, i + 1);
      const nextIsSeparator = nextIdx < lines.length && isMarkdownTableSeparatorLine(lines[nextIdx]);
      if (isPipeTableRowCandidate(trimmed) && !nextIsSeparator) {
        out.push(line);
      } else {
        inTable = false;
        expectedCols = 0;
        out.push(line);
      }
      continue;
    }

    out.push(line);
  }

  return out;
}

/**
 * Collapses stray blank lines inside Markdown pipe tables (including inside `>` callout cards)
 * while preserving separation between distinct consecutive tables and leaving code/math fences untouched.
 */
export function normalizeMarkdownTables(rawMarkdown: string): string {
  const normalized = (rawMarkdown || '').replace(/\r\n/g, '\n');
  if (!normalized.includes('|')) return normalized;
  return normalizeFlatMarkdownTableLines(normalized.split('\n')).join('\n');
}

export function mergeSplitTableBlocks(blocks: TextbookConvertedBlock[]): TextbookConvertedBlock[] {
  const merged: TextbookConvertedBlock[] = [];
  let i = 0;
  while (i < blocks.length) {
    const cur = blocks[i];
    if (cur.type !== 'text' || !cur.content?.trim()) {
      merged.push(cur);
      i++;
      continue;
    }

    const curContent = cur.content.trim();
    const curLines = curContent
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    const curLast = curLines[curLines.length - 1] || '';

    const next = i + 1 < blocks.length ? blocks[i + 1] : undefined;
    const sameBoxWithNext =
      Boolean(next && next.type === 'text' && next.content?.trim()) &&
      (cur.boxId ?? '') === (next?.boxId ?? '');

    const nextFirst = sameBoxWithNext
      ? (next!.content!
          .trim()
          .split('\n')
          .map((l) => l.trim())
          .find(Boolean) ?? '')
      : '';

    const startsSplitHeaderAndSep =
      sameBoxWithNext &&
      isPipeTableRowCandidate(curLast) &&
      isMarkdownTableSeparatorLine(nextFirst);

    const continuesActiveTable = blockEndsWithActiveTable(curContent);

    if (!startsSplitHeaderAndSep && !continuesActiveTable) {
      merged.push(cur);
      i++;
      continue;
    }

    const parts: string[] = [curContent];
    let scan = i + 1;

    if (startsSplitHeaderAndSep && next && next.content) {
      parts.push(next.content.trim());
      scan = i + 2;
    }

    while (scan < blocks.length) {
      const cand = blocks[scan];
      if (
        cand.type !== 'text' ||
        !cand.content?.trim() ||
        (cand.boxId ?? '') !== (cur.boxId ?? '')
      ) {
        break;
      }
      const candTrimmed = cand.content.trim();
      if (!isWholeBlockTableRowContinuation(candTrimmed)) {
        break;
      }
      // Do not absorb a block that is actually the header row of a brand-new table right below
      const afterCand = scan + 1 < blocks.length ? blocks[scan + 1] : undefined;
      if (
        afterCand &&
        afterCand.type === 'text' &&
        afterCand.content?.trim() &&
        (afterCand.boxId ?? '') === (cur.boxId ?? '')
      ) {
        const afterFirst =
          afterCand.content
            .trim()
            .split('\n')
            .map((l) => l.trim())
            .find(Boolean) ?? '';
        if (isMarkdownTableSeparatorLine(afterFirst)) {
          break;
        }
      }
      parts.push(candTrimmed);
      scan++;
    }

    if (scan > i + 1) {
      merged.push({
        ...cur,
        content: normalizeMarkdownTables(parts.join('\n')),
      });
      i = scan;
      continue;
    }

    merged.push(cur);
    i++;
  }
  return merged;
}

const STANDALONE_SECTION_TITLE_TRAILING_VERB_RE =
  /(?:^|\s)(?:است|نیست|هست|هستند|بود|بودند|شد|شدند|می‌شود|می‌شوند|می‌شد|دارد|دارند|داشت|می‌کند|می‌کنند|کرد|کردند|کنید|بزنید|بگردید|ببینید|می‌رویم|می‌گوییم|می‌بینید|می‌خوانیم|بخوانید|is|are|was|were|have|has|had|can|will|must|should)$/i;

const STANDALONE_LIST_LINE_RE =
  /^(?:[-*•▪◦‣]\s+|[0-9۰-۹٠-٩]{1,3}[.)]\s+|[a-zA-Z][.)]\s+|(?:الف|ب|پ|ت|ث|ج|چ|ح|خ|د|ذ|ر|ز|ژ|س|ش|ص|ض|ط|ظ|ع|غ|ف|ق|ک|گ|ل|م|ن|و|هـ|ه|ی)\s*[.)\-–]\s+)/;

const UNWRAPPABLE_START_RE =
  /^(?:#{1,6}\s+|>|```|~~~|\$\$|\\\[|\[\[|\||---+|\*\*\*+|___+|[-*•▪◦‣]\s+|[0-9۰-۹٠-٩]{1,3}[.)]\s+|[a-zA-Z][.)]\s+|(?:الف|ب|پ|ت|ث|ج|چ|ح|خ|د|ذ|ر|ز|ژ|س|ش|ص|ض|ط|ظ|ع|غ|ف|ق|ک|گ|ل|م|ن|و|هـ|ه|ی)\s*[.)\-–]\s+)/;

function hasUnclosedInlinePair(text: string): boolean {
  const openParens = (text.match(/\(/g) || []).length;
  const closeParens = (text.match(/\)/g) || []).length;
  if (openParens > closeParens) return true;
  const openGuillemets = (text.match(/«/g) || []).length;
  const closeGuillemets = (text.match(/»/g) || []).length;
  if (openGuillemets > closeGuillemets) return true;
  const openBrackets = (text.match(/\[/g) || []).length;
  const closeBrackets = (text.match(/\]/g) || []).length;
  if (openBrackets > closeBrackets) return true;
  return false;
}

const SOFT_WRAP_EXPLICIT_CONTINUATION_START_RE =
  /^(?:[,،;؛)»\]]|(?:و|یا|که|به|در|از|با|تا|بر|را|برای|روی|زیر|توسط|هنگام|هم|است|نیست|هست|هستند|بود|شد|می‌شود|می‌شوند|می‌کند|می‌کنند|دارد|دارند|کرد|کردند|گیر)(?=$|\s|[،,.;:؟!])|(?:and|or|but|to|of|in|on|with|for|the|that|which|from|by|as|at|is|are|was|were)\b)/;

const SOFT_WRAP_CONTINUATION_START_RE =
  /^(?:[a-z]|[,،;؛)»\]]|(?:و|یا|که|به|در|از|با|تا|بر|را|برای|روی|زیر|توسط|هنگام|هم|است|نیست|هست|هستند|بود|شد|می‌شود|می‌شوند|می‌کند|می‌کنند|دارد|دارند|کرد|کردند|گیر)(?=$|\s|[،,.;:؟!])|(?:and|or|but|to|of|in|on|with|for|the|that|which|from|by|as|at)\b)/;

const SOFT_WRAP_TRAILING_INCOMPLETE_RE =
  /(?:^|\s)(?:و|یا|که|به|در|از|با|تا|بر|را|برای|روی|زیر|کدام|چه|چند|هر|این|آن|یک|دو|سه|چهار|استفاده|نشان|می‌دهد|می‌شود|می‌کند|دارد|ندارد|a|an|the|to|of|in|on|with|for|and|or|but|that|which|is|are)[»"')\]*_]*$/i;

function isSoftWrapJoinCandidate(lineA: string, lineB: string): boolean {
  const aTrim = lineA.trimEnd();
  const bTrim = lineB.trim();
  if (!aTrim.trim() || !bTrim) return false;
  if (isBoxDrawingLine(lineA) || isBoxDrawingLine(lineB)) return false;
  if (/^(?:#{1,6}\s+|>|```|~~~|\$\$|\\\[|\[\[|\||---+|\*\*\*+|___+)/.test(aTrim.trimStart())) {
    return false;
  }
  if (/^(?:\*\*[^*\n]+\*\*|__[^_\n]+__)$/.test(aTrim.trim())) return false;
  if (UNWRAPPABLE_START_RE.test(bTrim)) return false;
  // Never join across a real structural heading or callout header line
  const aPlain = cleanHeadingDecoration(aTrim.trim());
  const splitA = splitHeadingLabelAndTitle(aPlain);
  if (splitA.tierHint === 1 || splitA.tierHint === 2 || splitA.tierHint === 3) {
    return false;
  }
  if (splitHeadingLabelAndTitle(bTrim).tierHint !== null) return false;

  const isListItemA = STANDALONE_LIST_LINE_RE.test(aTrim.trimStart());
  const itemBody = isListItemA ? aTrim.trimStart().replace(STANDALONE_LIST_LINE_RE, '').trim() : '';
  const hasUnclosed = hasUnclosedInlinePair(aTrim) || (isListItemA && hasUnclosedInlinePair(itemBody));

  // Inside an unclosed parenthetical/guillemet/bracket `(مثل ...؛\nمثال: ...).`,
  // allow joining semicolons and leading `مثال:` continuations instead of splitting the parenthetical out.
  if (!hasUnclosed && CALLOUT_KEYWORD_LINE_RE.test(bTrim)) return false;

  // Never join if previous line ends with true sentence or structural terminating punctuation
  // (closing delimiters like `)` or `»` only stop wrapping when preceded by sentence punctuation;
  // inside an unclosed pair, allow semicolons `;` / `؛` or `:` to continue until closed)
  const stopPunctRe = hasUnclosed
    ? /(?:[.!?؟…۔][»"')\]*_]*)$/
    : /(?:[.!?؟؛:…۔][»"')\]*_]*)$/;
  if (stopPunctRe.test(aTrim)) return false;

  if (isListItemA) {
    if (
      hasUnclosed ||
      /[،,]$/.test(itemBody) ||
      SOFT_WRAP_CONTINUATION_START_RE.test(bTrim) ||
      SOFT_WRAP_TRAILING_INCOMPLETE_RE.test(itemBody)
    ) {
      return true;
    }
    // Colon + substantial mid-sentence prose already started on the same line (e.g. `3. Title: همان رنگ...`)
    const colonIdx = Math.max(itemBody.indexOf(':'), itemBody.indexOf('：'));
    if (colonIdx !== -1 && itemBody.slice(colonIdx + 1).trim().length >= 15) {
      return !/[)»\]]$/.test(aTrim) || SOFT_WRAP_CONTINUATION_START_RE.test(bTrim);
    }
    return false;
  }

  // Unwrap lines with unclosed inline delimiters `(`, `«`, `[`, explicit continuation starts/endings, or wrapped prose
  return (
    aTrim.trim().length >= 28 ||
    /[،,]$/.test(aTrim) ||
    hasUnclosed ||
    SOFT_WRAP_EXPLICIT_CONTINUATION_START_RE.test(bTrim) ||
    SOFT_WRAP_TRAILING_INCOMPLETE_RE.test(aTrim)
  );
}

function isQuoteCalloutHeaderBody(bodyTrimmed: string): boolean {
  if (!bodyTrimmed) return true;
  if (CALLOUT_TAG_LINE_RE.test(bodyTrimmed)) return true;
  return isSingleCalloutHeaderLine(bodyTrimmed);
}

function isStrongMidSentenceBridgeAcrossBlank(prevLine: string): boolean {
  const trimmed = prevLine.trimEnd();
  if (!trimmed.trim()) return false;
  if (isSingleCalloutHeaderLine(trimmed.trim())) return false;
  return (
    hasUnclosedInlinePair(trimmed) ||
    /[،,]$/.test(trimmed) ||
    SOFT_WRAP_TRAILING_INCOMPLETE_RE.test(trimmed)
  );
}

/**
 * Joins mid-sentence hard line wraps (`همان رنگ سبز، آبی\nیا مشکی روی برد`) inside
 * imported .txt / .docx / pasted prose, callout quotes, & list items without collapsing real line breaks,
 * headings, lists, blockquotes, tables, code fences, or diagrams.
 */
export function unwrapSoftWrappedMarkdownLines(rawText: string): string {
  const normalized = (rawText || '').replace(/\r\n/g, '\n');
  if (!normalized.includes('\n')) return normalized;

  const lines = normalized.split('\n');
  const out: string[] = [];
  let inCodeFence = false;
  let codeFenceMarker = '';
  let inDisplayMath = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!inDisplayMath) {
      const fenceMatch = trimmed.match(/^(```+|~~~+)/);
      if (fenceMatch) {
        const marker = fenceMatch[1][0];
        if (!inCodeFence) {
          inCodeFence = true;
          codeFenceMarker = marker;
        } else if (codeFenceMarker === marker) {
          inCodeFence = false;
          codeFenceMarker = '';
        }
        out.push(line);
        continue;
      }
    }

    if (inCodeFence) {
      out.push(line);
      continue;
    }

    if (trimmed.startsWith('$$')) {
      const isSingle = trimmed.length > 2 && trimmed.endsWith('$$');
      if (!isSingle) inDisplayMath = !inDisplayMath;
      out.push(line);
      continue;
    }

    if (inDisplayMath) {
      out.push(line);
      continue;
    }

    // Bridge accidental single blank lines mid-sentence (e.g. `...به کدام\n\nقطعات...` or `...را\n\nبرای مقایسه...`)
    if (!trimmed && out.length > 0 && i + 1 < lines.length && lines[i + 1].trim()) {
      const prevOut = out[out.length - 1];
      const nextLine = lines[i + 1];
      const prevQuote = prevOut.match(/^(\s*>\s?)(.*)$/);
      const nextQuote = nextLine.match(/^(\s*>\s?)(.*)$/);
      if (prevQuote && nextQuote) {
        const aBody = prevQuote[2];
        const bBody = nextQuote[2];
        if (
          aBody.trim() &&
          bBody.trim() &&
          !isQuoteCalloutHeaderBody(aBody.trim()) &&
          isStrongMidSentenceBridgeAcrossBlank(aBody) &&
          isSoftWrapJoinCandidate(aBody, bBody)
        ) {
          out[out.length - 1] = `${prevQuote[1]}${aBody.trimEnd()} ${bBody.trim()}`;
          i++;
          continue;
        }
      } else if (!prevQuote && !nextQuote) {
        if (isStrongMidSentenceBridgeAcrossBlank(prevOut) && isSoftWrapJoinCandidate(prevOut, nextLine)) {
          out[out.length - 1] = `${prevOut.trimEnd()} ${nextLine.trim()}`;
          i++;
          continue;
        }
      }
    }

    if (out.length > 0) {
      const prevOut = out[out.length - 1];
      const prevQuote = prevOut.match(/^(\s*>\s?)(.*)$/);
      const curQuote = line.match(/^(\s*>\s?)(.*)$/);
      if (prevQuote && curQuote) {
        const aBody = prevQuote[2];
        const bBody = curQuote[2];
        if (
          aBody.trim() &&
          bBody.trim() &&
          !isQuoteCalloutHeaderBody(aBody.trim()) &&
          isSoftWrapJoinCandidate(aBody, bBody)
        ) {
          out[out.length - 1] = `${prevQuote[1]}${aBody.trimEnd()} ${bBody.trim()}`;
          continue;
        }
      } else if (isSoftWrapJoinCandidate(prevOut, line)) {
        out[out.length - 1] = `${prevOut.trimEnd()} ${trimmed}`;
        continue;
      }
    }

    out.push(line);
  }

  return out.join('\n');
}

function mapBoxVariantToBracketTag(variant: SemanticBoxVariant): string {
  switch (variant) {
    case 'goal':
      return '[!GOAL]';
    case 'tip':
      return '[!TIP]';
    case 'trap':
      return '[!TRAP]';
    case 'example':
      return '[!EXAMPLE]';
    case 'formula':
      return '[!FORMULA]';
    case 'vocab':
      return '[!VOCAB]';
    case 'compare':
      return '[!COMPARE]';
    case 'process':
      return '[!PROCESS]';
    case 'summary':
      return '[!SUMMARY]';
    case 'key':
      return '[!KEY]';
    default:
      return '[!NOTE]';
  }
}

function tryPromoteUnprefixedLine(
  rawLine: string,
  nextNonEmptyTrimmed: string
): { kind: 'heading'; level: number; text: string } | { kind: 'callout'; tag: string; text: string } | null {
  const trimmed = rawLine.trim();
  if (!trimmed || trimmed.length > 1500) return null;
  if (/^[ \t]{2,}/.test(rawLine)) return null;
  if (
    UNWRAPPABLE_START_RE.test(trimmed) ||
    isBoxDrawingLine(rawLine) ||
    hasUnescapedTablePipe(trimmed)
  ) {
    return null;
  }

  // 1) Explicit unprefixed callout lead-in (e.g. "هدف این فصل: ...", "نکته طلایی: ...", "تذکر: ...")
  const cleanFirstLead = stripTitleEmphasis(trimmed);
  if (CALLOUT_KEYWORD_LINE_RE.test(cleanFirstLead)) {
    const colonMatch = cleanFirstLead.match(/^([^:：\n]{2,65}[:：])\s*(.*)$/);
    if (colonMatch) {
      const variant = classifyCalloutVariantFromText(cleanFirstLead);
      if (variant !== 'quote') {
        return {
          kind: 'callout',
          tag: mapBoxVariantToBracketTag(variant),
          text: trimmed,
        };
      }
    }
  }

  // 2) Structural heading lines without `#` (Chapters, Sections like `۴-۱.`, `گفتار ۱`, `4.1`)
  if (trimmed.length <= 135 && !/[.!?؟؛]\s*[»"')\]*_]*$/.test(trimmed)) {
    const split = splitHeadingLabelAndTitle(trimmed);
    if (split.tierHint === 1) {
      return { kind: 'heading', level: 1, text: trimmed };
    }
    if (split.tierHint === 2 && split.title) {
      const isNumericLabel = Boolean(
        split.label && /^[0-9۰-۹٠-٩]+[-.][0-9۰-۹٠-٩]+$/.test(split.label)
      );
      const startsWithUnitOrRange =
        /^(?:تا|و|یا|to|V|A|mA|W|Hz|MHz|GHz|Ω|ولت|آمپر|وات|اهم|هرتز)\b/i.test(split.title);
      if (!isNumericLabel || !startsWithUnitOrRange) {
        return { kind: 'heading', level: 2, text: trimmed };
      }
    }
    if (
      split.tierHint === 3 &&
      trimmed.length <= 120 &&
      !STANDALONE_SECTION_TITLE_TRAILING_VERB_RE.test(trimmed)
    ) {
      return { kind: 'heading', level: 3, text: trimmed };
    }

    // 3) Concise standalone noun-phrase title immediately introducing a numbered/bulleted list
    // (e.g. "اجزای ساختاری یک مادربرد موبایل" directly above "1. لایه‌های مسی و عایق...")
    // Never promote parenthetical notes `(مفهوم ...)`, broken fragments ending in `)`/`؟)`, or continuation clauses
    const openParenCount = (trimmed.match(/\(/g) || []).length;
    const closeParenCount = (trimmed.match(/\)/g) || []).length;
    const isParentheticalOrFragment =
      /^[(\[«»\])]/.test(trimmed) ||
      /\)$/.test(trimmed) ||
      openParenCount !== closeParenCount ||
      /[.!?؟؛]/.test(trimmed) ||
      /^(?:و|یا|که|اما|ولی|زیرا|چون|اگر|تا|بلکه)\s+/.test(trimmed);

    if (
      !isParentheticalOrFragment &&
      trimmed.length <= 85 &&
      !/[:：]$/.test(trimmed) &&
      trimmed.split(/\s+/).length >= 2 &&
      !STANDALONE_SECTION_TITLE_TRAILING_VERB_RE.test(trimmed) &&
      !CALLOUT_KEYWORD_LINE_RE.test(trimmed) &&
      STANDALONE_LIST_LINE_RE.test(nextNonEmptyTrimmed)
    ) {
      return { kind: 'heading', level: 3, text: trimmed };
    }
  }

  return null;
}

/**
 * Normalizes markdown lines within a single text block:
 * - Unwraps mid-sentence / mid-parenthesis line breaks BEFORE line promotion
 * - Unifies split callout headers, multi-paragraph [!GOAL] boxes, and bodies into continuous `>` cards
 * - Collapses stray blank lines inside Markdown tables
 * - Combines separated bare structural labels (`# فصل ۴` + `## گردش مواد در بدن`,
 *   or `> ## بیشتر بدانید` + `> **عنوان**`) into one unified heading
 * - Enforces universal heading hierarchy (`#` for Chapter/Unit, `##` for Lesson/گفتار, `###` for Activity/Subsection)
 * - Auto-promotes clear unprefixed structural headings (`فصل ۴: ...`, `۴-۱. ...`) & callout lead-ins (`هدف این فصل: ...`)
 * - Normalizes `ترمینولوژی` -> `واژه‌شناسی` when Persian content is present
 */
export function normalizeMarkdownHeadingHierarchy(rawMarkdown: string): string {
  const normalized = normalizeMarkdownTables(
    unifySplitMarkdownCallouts(
      unwrapSoftWrappedMarkdownLines((rawMarkdown || '').replace(/\r\n/g, '\n'))
    )
  );
  if (!normalized.trim()) return normalized;

  const lines = normalized.split('\n');
  const out: string[] = [];
  let inCodeFence = false;
  let codeFenceMarker = '';

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    const fenceMatch = trimmed.match(/^(```+|~~~+)/);
    if (fenceMatch) {
      const marker = fenceMatch[1][0];
      if (!inCodeFence) {
        inCodeFence = true;
        codeFenceMarker = marker;
      } else if (codeFenceMarker === marker) {
        inCodeFence = false;
        codeFenceMarker = '';
      }
      out.push(line);
      continue;
    }

    if (inCodeFence) {
      out.push(line);
      continue;
    }

    let headingMatch = line.match(/^((?:>\s*)*)(#{1,6})\s+(.+)$/);

    // Also upgrade bare box labels inside `>` blockquotes (e.g. `> بیشتر بدانید` or `> **واژه‌شناسی**`)
    if (!headingMatch) {
      const bareQuoteMatch = line.match(/^((?:>\s*)+)(.+)$/);
      if (bareQuoteMatch) {
        const qp = bareQuoteMatch[1];
        const innerRaw = bareQuoteMatch[2].trim();
        const bareQuoteLabel = getBareMergeableLabel(innerRaw, normalized);
        if (bareQuoteLabel && bareQuoteLabel.tier === 3) {
          headingMatch = [line, qp, '###', bareQuoteLabel.label] as unknown as RegExpMatchArray;
        }
      }
    }

    if (!headingMatch) {
      let nextNonEmptyTrimmed = '';
      for (let k = i + 1; k < lines.length; k++) {
        if (lines[k].trim()) {
          nextNonEmptyTrimmed = lines[k].trim();
          break;
        }
      }
      const promoted = tryPromoteUnprefixedLine(line, nextNonEmptyTrimmed);
      if (promoted?.kind === 'callout') {
        out.push(`> ${promoted.tag} ${promoted.text}`);
        continue;
      }
      if (promoted?.kind === 'heading') {
        headingMatch = [
          line,
          '',
          '#'.repeat(promoted.level),
          promoted.text,
        ] as unknown as RegExpMatchArray;
      }
    }

    if (!headingMatch) {
      out.push(line);
      continue;
    }

    const quotePrefix = headingMatch[1] || '';
    const origLevel = headingMatch[2].length;
    const rawHeadingText = normalizeBoxLabelLanguage(headingMatch[3].trim(), normalized);
    const bare = getBareMergeableLabel(rawHeadingText, normalized);

    if (bare) {
      let lookIdx = i + 1;
      let skippedTooFar = false;
      while (lookIdx < lines.length) {
        const candidate = lines[lookIdx].trim();
        if (!candidate || (quotePrefix && candidate === '>')) {
          lookIdx++;
          continue;
        }
        break;
      }
      if (lookIdx - i > 3) {
        skippedTooFar = true;
      }

      if (!skippedTooFar && lookIdx < lines.length) {
        const nextHeadingMatch = lines[lookIdx].match(/^((?:>\s*)*)(#{1,6})\s+(.+)$/);
        if (nextHeadingMatch) {
          const nextQuotePrefix = nextHeadingMatch[1] || '';
          const nextTitle = cleanHeadingDecoration(nextHeadingMatch[3]);
          if (
            Boolean(quotePrefix) === Boolean(nextQuotePrefix) &&
            isMergeableNextHeading(nextTitle, bare.tier)
          ) {
            const targetLevel = inferUniversalHeadingLevel(
              `${bare.label} — ${nextTitle}`,
              Math.min(origLevel, bare.tier)
            );
            out.push(`${quotePrefix}${'#'.repeat(targetLevel)} ${bare.label} — ${nextTitle}`);
            i = lookIdx;
            continue;
          }
        } else if (bare.tier === 3) {
          const nextBoldMatch = lines[lookIdx].match(/^((?:>\s*)*)(.+)$/);
          if (nextBoldMatch) {
            const nextQuotePrefix = nextBoldMatch[1] || '';
            const nextBoldTitle = extractStandaloneBoldTitle(nextBoldMatch[2]);
            if (
              Boolean(quotePrefix) === Boolean(nextQuotePrefix) &&
              nextBoldTitle &&
              isMergeableNextHeading(nextBoldTitle, 3)
            ) {
              out.push(`${quotePrefix}### ${bare.label} — ${nextBoldTitle}`);
              i = lookIdx;
              continue;
            }
          }
        }
      }
    }

    // Deduplicate doubled terminology prefix like `### واژه‌شناسی — ترمینولوژی: تاجی`
    const splitParts = splitHeadingLabelAndTitle(rawHeadingText);
    const rebuiltText =
      splitParts.label && splitParts.title
        ? `${splitParts.label} — ${splitParts.title}`
        : splitParts.title || rawHeadingText;
    const fixedLevel = inferUniversalHeadingLevel(rebuiltText, origLevel);
    out.push(`${quotePrefix}${'#'.repeat(fixedLevel)} ${rebuiltText}`);
  }

  return unifySplitMarkdownCallouts(out.join('\n'));
}

/**
 * Normalizes heading hierarchy across extracted AnalyzedMarkdownBlock[] before storage/display.
 */
export function normalizeAnalyzedBlocksHeadingHierarchy(
  blocks: AnalyzedMarkdownBlock[]
): AnalyzedMarkdownBlock[] {
  const internalBlocks: TextbookConvertedBlock[] = blocks.map((b, idx) => ({
    id: `ana_${idx}`,
    type: b.type,
    pageNumber: 1,
    content: b.content,
    caption: b.caption,
    ...(b.boxId ? { boxId: b.boxId } : {}),
    ...(b.boxVariant ? { boxVariant: b.boxVariant } : {}),
  }));
  const normalized = dedupeAdjacentFigureCaptions(
    normalizeTextbookHeadingHierarchy(internalBlocks)
  );
  return normalized.map((b) =>
    b.type === 'figure'
      ? {
          type: 'figure',
          caption: b.caption ?? '',
          ...(b.boxId ? { boxId: b.boxId } : {}),
          ...(b.boxVariant ? { boxVariant: b.boxVariant } : {}),
        }
      : {
          type: 'text',
          content: b.content ?? '',
          ...(b.boxId ? { boxId: b.boxId } : {}),
          ...(b.boxVariant ? { boxVariant: b.boxVariant } : {}),
        }
  );
}

/**
 * Normalizes universal book heading hierarchy across block boundaries as well as within blocks:
 * - Merges consecutive standalone label + title heading blocks (e.g., `# فصل ۴` followed by `## گردش مواد در بدن`,
 *   or `# گفتار ۱` followed by `## قلب`) into a single unified heading block.
 * - Enforces universal heading levels (`#` for Chapter/Unit, `##` for Lesson/گفتار, `###` for Activity/Subsections).
 */
export function normalizeTextbookHeadingHierarchy(
  blocks: TextbookConvertedBlock[]
): TextbookConvertedBlock[] {
  const step1 = mergeSplitTableBlocks(
    blocks.map((b) =>
      b.type === 'text' && b.content
        ? { ...b, content: normalizeMarkdownHeadingHierarchy(b.content) }
        : b
    )
  );

  const out: TextbookConvertedBlock[] = [];
  for (let i = 0; i < step1.length; i++) {
    const cur = step1[i];
    if (cur.type !== 'text' || !cur.content) {
      out.push(cur);
      continue;
    }

    const curTrimmed = cur.content.trim();
    const curHeading = !curTrimmed.includes('\n')
      ? curTrimmed.match(/^(#{1,6})\s+(.+)$/)
      : null;

    if (curHeading) {
      const bare = getBareMergeableLabel(curHeading[2], curTrimmed);
      const next = step1[i + 1];
      if (
        bare &&
        next &&
        next.type === 'text' &&
        next.content &&
        (cur.boxId ?? '') === (next.boxId ?? '')
      ) {
        const nextTrimmed = next.content.trim();
        const nextHeading = !nextTrimmed.includes('\n')
          ? nextTrimmed.match(/^(#{1,6})\s+(.+)$/)
          : null;
        if (nextHeading) {
          const nextTitle = cleanHeadingDecoration(nextHeading[2]);
          if (isMergeableNextHeading(nextTitle, bare.tier)) {
            const targetLevel = inferUniversalHeadingLevel(
              `${bare.label} — ${nextTitle}`,
              Math.min(curHeading[1].length, bare.tier)
            );
            out.push({
              ...cur,
              content: `${'#'.repeat(targetLevel)} ${bare.label} — ${nextTitle}`,
            });
            i++;
            continue;
          }
        } else if (bare.tier === 3 && !nextTrimmed.includes('\n')) {
          const nextBoldTitle = extractStandaloneBoldTitle(nextTrimmed);
          if (nextBoldTitle && isMergeableNextHeading(nextBoldTitle, 3)) {
            out.push({
              ...cur,
              content: `### ${bare.label} — ${nextBoldTitle}`,
            });
            i++;
            continue;
          }
        }
      }
    }

    if (!cur.boxId) {
      const curLines = curTrimmed.split('\n');
      const curIsQuote = curLines.every((l) => l.trim().startsWith('>'));
      if (curIsQuote) {
        let accContent = curTrimmed;
        let scan = i + 1;
        while (scan < step1.length) {
          const cand = step1[scan];
          if (cand.type !== 'text' || !cand.content?.trim() || cand.boxId) break;
          const accStripped = accContent.split('\n').map(stripOneQuotePrefix);
          const candTrimmed = cand.content.trim();
          const candLines = candTrimmed.split('\n');
          const candIsQuote = candLines.every((l) => l.trim().startsWith('>'));

          if (candIsQuote) {
            const candStripped = candLines.map(stripOneQuotePrefix);
            const candFirst = getNonEmptyTrimmedLines(candStripped)[0] || '';
            const candHasTag = CALLOUT_TAG_LINE_RE.test(candFirst);
            const canJoinQuote =
              (isCalloutHeaderOnlyLines(accStripped, false) && !candHasTag) ||
              (quoteBlockHasCalloutHeader(accStripped) && !quoteBlockStartsIndependentCard(candStripped));
            if (canJoinQuote) {
              accContent = normalizeMarkdownHeadingHierarchy(`${accContent}\n>\n${candTrimmed}`);
              scan++;
              continue;
            }
            break;
          }

          if (
            isCalloutHeaderOnlyLines(accStripped, true) &&
            isMergeableProseContinuationRun(candLines)
          ) {
            accContent = normalizeMarkdownHeadingHierarchy(
              `${accContent}\n>\n${prefixLinesWithQuote(candTrimmed)}`
            );
            scan++;
            continue;
          }
          break;
        }

        if (scan > i + 1) {
          out.push({
            ...cur,
            content: accContent,
          });
          i = scan - 1;
          continue;
        }
      }
    }

    out.push(cur);
  }

  return out;
}

const PACKAGE_FIGURE_MARKER_RE = /\[\[\s*(TB_FIG_\d+)\s*\]\]/g;

function measureNormalizedProseLength(texts: string[]): number {
  const joined = texts
    .join('\n')
    .replace(/\[\[\s*TB_FIG_\d+\s*\]\]/g, '')
    .replace(
      /\[!(?:KEY|NOTE|TIP|TRAP|WARNING|CAUTION|IMPORTANT|EXAMPLE|PROCESS|STEPS|FLOW|VOCAB|TERM|ETYMOLOGY|WORDS|COMPARE|VS|CONTRAST|GOAL|OBJECTIVE|OBJECTIVES|FOCUS|FORMULA|LAW|EQUATION|SUMMARY|TAKEAWAY|ACTIVITY|EXERCISE|DISCUSSION|EXPERIMENT)\]/gi,
      ''
    )
    .replace(/^\s*```(?:diagram|mermaid|ascii|flowchart)?\s*$/gm, '')
    .replace(/^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*(?::?-{3,}:?\s*\|?)?\s*$/gm, '')
    .replace(/^\s*(?:>+\s*|#{1,6}\s+|[-*•▪◦‣●]\s+|\d+[.)]\s+)/gm, '')
    .replace(/(?:==|@@|\+\+|!!|\^\^|%%|\*\*|__|~~|`|\$)/g, '')
    .replace(/\s+/g, '');
  return joined.length;
}

function prefixLinesWithQuote(text: string): string {
  return text
    .split('\n')
    .map((line) => (line.trim().length === 0 ? '>' : `> ${line}`))
    .join('\n');
}

/**
 * Serializes a scanned multi-page textbook package into a single Markdown string
 * while keeping every `figure` block safely represented by a lossless `[[TB_FIG_N]]` token
 * and keeping blocks grouped by `boxId` inside continuous `> ...` blockquotes.
 */
export function serializeTextbookPackageForFormatFix(
  blocks: TextbookConvertedBlock[]
): { markdown: string; figureMap: Record<string, TextbookConvertedBlock> } {
  const figureMap: Record<string, TextbookConvertedBlock> = {};
  const parts: string[] = [];
  let figCounter = 0;

  let i = 0;
  while (i < blocks.length) {
    const block = blocks[i];
    if (block.boxId) {
      const groupId = block.boxId;
      const groupVariant = block.boxVariant || 'quote';
      const innerParts: string[] = [];
      while (i < blocks.length && blocks[i].boxId === groupId) {
        const b = blocks[i];
        if (b.type === 'figure') {
          const key = `TB_FIG_${figCounter++}`;
          figureMap[key] = b;
          innerParts.push(`> [[${key}]]`);
        } else {
          const text = (b.content || '').trim();
          if (text) {
            innerParts.push(prefixLinesWithQuote(text));
          }
        }
        i++;
      }
      if (innerParts.length > 0) {
        if (
          groupVariant !== 'quote' &&
          !/^\s*>\s*\[!/i.test(innerParts[0])
        ) {
          innerParts[0] = innerParts[0].replace(
            /^>\s*/,
            `> [!${groupVariant.toUpperCase()}] `
          );
        }
        parts.push(innerParts.join('\n>\n'));
      }
      continue;
    }

    if (block.type === 'figure') {
      const key = `TB_FIG_${figCounter++}`;
      figureMap[key] = block;
      parts.push(`[[${key}]]`);
      i++;
      continue;
    }
    const text = (block.content || '').trim();
    if (text) {
      parts.push(text);
    }
    i++;
  }

  return {
    markdown: parts.join('\n\n'),
    figureMap,
  };
}

/**
 * Restores formatted whole-package Markdown back into structured `TextbookConvertedBlock[]`,
 * validating that every original figure marker is preserved 1:1 and no prose was dropped or truncated.
 * Preserves figures embedded inside `>` activity/experiment/callout boxes via shared `boxId` & `boxVariant`,
 * and strips duplicate adjacent captions.
 */
export function restoreTextbookPackageFromFormatFix(
  formattedMarkdown: string,
  originalBlocks: TextbookConvertedBlock[],
  figureMap: Record<string, TextbookConvertedBlock>,
  createNewBlockId: () => string
): TextbookConvertedBlock[] {
  const buildFallback = () =>
    dedupeAdjacentFigureCaptions(
      normalizeTextbookHeadingHierarchy(
        normalizeBlocksToParagraphs(
          coalesceAdjacentTextBlocks(originalBlocks),
          createNewBlockId,
          true
        )
      )
    );

  const normalizedMd = normalizeMarkdownTables(
    unifySplitMarkdownCallouts((formattedMarkdown || '').replace(/\r\n/g, '\n'))
  ).trim();
  if (!normalizedMd) {
    return buildFallback();
  }

  const defaultPageNumber =
    originalBlocks.find((b) => b.type === 'text' && b.pageNumber > 0)?.pageNumber ??
    originalBlocks[0]?.pageNumber ??
    1;

  const restoredBlocks: TextbookConvertedBlock[] = [];
  let textLines: string[] = [];
  let inCodeFence = false;
  let codeFenceMarker = '';
  let inDisplayMath = false;
  const seenFigureKeys = new Set<string>();
  let figureIntegrityFailed = false;
  let boxSeq = 0;

  const flushText = () => {
    const joined = textLines.join('\n').trim();
    textLines = [];
    if (joined) {
      restoredBlocks.push({
        id: createNewBlockId(),
        type: 'text',
        pageNumber: defaultPageNumber,
        content: joined,
      });
    }
  };

  const restoreBoxedQuoteRun = (quoteRawLines: string[]) => {
    const strippedLines = quoteRawLines.map(stripOneQuotePrefix);
    let boxVariant: NonNullable<TextbookConvertedBlock['boxVariant']> = 'quote';
    const joinedInnerRaw = strippedLines.join('\n');
    const isPersian = /[\u0600-\u06FF]/.test(joinedInnerRaw);

    const firstNonEmptyIdx = strippedLines.findIndex((l) => l.trim().length > 0);
    if (firstNonEmptyIdx !== -1) {
      const tagMatch = strippedLines[firstNonEmptyIdx]
        .trim()
        .match(CALLOUT_TAG_LINE_RE);
      if (tagMatch) {
        boxVariant = mapBoxVariantFromTag(tagMatch[1]);
        const rest = (tagMatch[2] || '').trim();
        const defaultLabel = defaultBoxTitleForVariant(boxVariant, isPersian);
        if (!rest) {
          const nextIdx = strippedLines.findIndex(
            (l, idx) => idx > firstNonEmptyIdx && l.trim().length > 0
          );
          const nextLine = nextIdx !== -1 ? strippedLines[nextIdx].trim() : '';
          if (
            /^#{1,6}\s+/.test(nextLine) ||
            BARE_TIER3_ACTIVITY_RE.test(cleanHeadingDecoration(nextLine))
          ) {
            strippedLines.splice(firstNonEmptyIdx, 1);
          } else {
            strippedLines[firstNonEmptyIdx] = `### ${defaultLabel}`;
          }
        } else if (/^#{1,6}\s+/.test(rest)) {
          strippedLines[firstNonEmptyIdx] = rest;
        } else if (BARE_TIER3_ACTIVITY_RE.test(cleanHeadingDecoration(rest))) {
          strippedLines[firstNonEmptyIdx] = `### ${normalizeBoxLabelLanguage(
            cleanHeadingDecoration(rest),
            joinedInnerRaw
          )}`;
        } else {
          strippedLines[firstNonEmptyIdx] = `### ${defaultLabel} — ${cleanHeadingDecoration(rest)}`;
        }
      } else {
        boxVariant = classifyCalloutVariantFromText(joinedInnerRaw);
      }
    }

    const normalizedInner = normalizeMarkdownHeadingHierarchy(strippedLines.join('\n'));
    const boxId = `box_${createNewBlockId()}_${++boxSeq}`;
    let innerBuf: string[] = [];

    const flushInnerText = () => {
      const joined = innerBuf.join('\n').trim();
      innerBuf = [];
      if (joined) {
        restoredBlocks.push({
          id: createNewBlockId(),
          type: 'text',
          pageNumber: defaultPageNumber,
          content: joined,
          boxId,
          boxVariant,
        });
      }
    };

    for (const innerLine of normalizedInner.split('\n')) {
      PACKAGE_FIGURE_MARKER_RE.lastIndex = 0;
      if (!PACKAGE_FIGURE_MARKER_RE.test(innerLine)) {
        innerBuf.push(innerLine);
        continue;
      }

      PACKAGE_FIGURE_MARKER_RE.lastIndex = 0;
      let cursor = 0;
      let m: RegExpExecArray | null;
      while ((m = PACKAGE_FIGURE_MARKER_RE.exec(innerLine)) !== null) {
        const before = innerLine.slice(cursor, m.index).trim();
        if (before) innerBuf.push(before);
        flushInnerText();

        const key = m[1];
        const origFig = figureMap[key];
        if (!origFig || seenFigureKeys.has(key)) {
          figureIntegrityFailed = true;
        } else {
          seenFigureKeys.add(key);
          restoredBlocks.push({
            ...origFig,
            align: 'full',
            widthPct: 100,
            boxId,
            boxVariant,
          });
        }
        cursor = m.index + m[0].length;
      }

      const after = innerLine.slice(cursor).trim();
      if (after) innerBuf.push(after);
    }

    flushInnerText();
  };

  const allLines = normalizedMd.split('\n');
  for (let lineIdx = 0; lineIdx < allLines.length; lineIdx++) {
    const line = allLines[lineIdx];
    const trimmed = line.trim();

    if (!inDisplayMath) {
      const fenceMatch = trimmed.match(/^(```+|~~~+)/);
      if (fenceMatch) {
        const marker = fenceMatch[1][0];
        if (!inCodeFence) {
          inCodeFence = true;
          codeFenceMarker = marker;
        } else if (codeFenceMarker === marker) {
          inCodeFence = false;
          codeFenceMarker = '';
        }
        textLines.push(line);
        continue;
      }
    }

    if (inCodeFence) {
      textLines.push(line);
      continue;
    }

    if (trimmed.startsWith('$$')) {
      const isSingleLineDisplayMath = trimmed.length > 2 && trimmed.endsWith('$$');
      if (!isSingleLineDisplayMath) {
        inDisplayMath = !inDisplayMath;
      }
      textLines.push(line);
      continue;
    }

    if (inDisplayMath) {
      textLines.push(line);
      continue;
    }

    if (trimmed.startsWith('>')) {
      const quoteRun: string[] = [line];
      let scan = lineIdx + 1;
      while (scan < allLines.length && allLines[scan].trim().startsWith('>')) {
        quoteRun.push(allLines[scan]);
        scan++;
      }
      const hasEmbeddedFigure = quoteRun.some((ql) => {
        PACKAGE_FIGURE_MARKER_RE.lastIndex = 0;
        return PACKAGE_FIGURE_MARKER_RE.test(ql);
      });
      if (hasEmbeddedFigure) {
        flushText();
        restoreBoxedQuoteRun(quoteRun);
        lineIdx = scan - 1;
        continue;
      }
      textLines.push(...quoteRun);
      lineIdx = scan - 1;
      continue;
    }

    PACKAGE_FIGURE_MARKER_RE.lastIndex = 0;
    if (!PACKAGE_FIGURE_MARKER_RE.test(line)) {
      textLines.push(line);
      continue;
    }

    PACKAGE_FIGURE_MARKER_RE.lastIndex = 0;
    let cursor = 0;
    let match: RegExpExecArray | null;
    while ((match = PACKAGE_FIGURE_MARKER_RE.exec(line)) !== null) {
      const before = line.slice(cursor, match.index).replace(/^>\s*/, '').trim();
      if (before) {
        textLines.push(before);
      }
      flushText();

      const key = match[1];
      const origFig = figureMap[key];
      if (!origFig || seenFigureKeys.has(key)) {
        figureIntegrityFailed = true;
      } else {
        seenFigureKeys.add(key);
        const { boxId: _oldBoxId, boxVariant: _oldVariant, ...figWithoutBox } = origFig;
        restoredBlocks.push({
          ...figWithoutBox,
          align: 'full',
          widthPct: 100,
        });
      }

      cursor = match.index + match[0].length;
    }

    const after = line.slice(cursor).replace(/^>\s*/, '').trim();
    if (after) {
      textLines.push(after);
    }
  }

  flushText();

  const expectedKeys = Object.keys(figureMap);
  if (figureIntegrityFailed || seenFigureKeys.size !== expectedKeys.length) {
    return buildFallback();
  }

  const origTextLen = measureNormalizedProseLength(
    originalBlocks
      .filter((b) => b.type === 'text' && Boolean(b.content?.trim()))
      .map((b) => b.content!)
  );
  const restoredTextLen = measureNormalizedProseLength(
    restoredBlocks
      .filter((b) => b.type === 'text' && Boolean(b.content?.trim()))
      .map((b) => b.content!)
  );

  if (origTextLen > 40) {
    const ratio = restoredTextLen / origTextLen;
    if (ratio < 0.78 || ratio > 1.35) {
      return buildFallback();
    }
  }

  return cleanupOrphanedBoxGroups(
    dedupeAdjacentFigureCaptions(
      normalizeTextbookHeadingHierarchy(
        normalizeBlocksToParagraphs(restoredBlocks, createNewBlockId, true)
      )
    )
  );
}

export type HierarchyRailTier = 'h2' | 'h3' | 'h4';

export interface TextbookBlockHierarchyScope {
  activeTiers: HierarchyRailTier[];
  isQuizSection: boolean;
}

export function detectStandaloneBlockHeading(
  rawContent: string
): { level: number; text: string } | null {
  const trimmed = (rawContent || '').trim();
  if (!trimmed || trimmed.includes('\n')) return null;
  const explicit = trimmed.match(/^(#{1,6})\s+(.+)$/);
  if (explicit) {
    return { level: explicit[1].length, text: explicit[2].trim() };
  }
  if (
    trimmed.length <= 130 &&
    !/[.!?؟؛:]$/.test(trimmed) &&
    !trimmed.startsWith('>') &&
    !/^(?:[-*•]\s|[0-9۰-۹٠-٩]+[.)]\s)/.test(trimmed)
  ) {
    const parsed = splitHeadingLabelAndTitle(trimmed);
    if (parsed.tierHint === 1 && parsed.label && parsed.title) {
      return { level: 1, text: trimmed };
    }
    if (parsed.tierHint === 2 && parsed.label && parsed.title) {
      const isNumericLabel = /^[0-9۰-۹٠-٩]+[-.][0-9۰-۹٠-٩]+$/.test(parsed.label);
      const startsWithUnitOrRange =
        /^(?:تا|و|یا|to|V|A|mA|W|Hz|MHz|GHz|Ω|ولت|آمپر|وات|اهم|هرتز)\b/i.test(
          parsed.title
        );
      if (!isNumericLabel || !startsWithUnitOrRange) {
        return { level: 2, text: trimmed };
      }
    }
  }
  return null;
}

export interface HeadingHierarchyMeta {
  level: 1 | 2 | 3 | 4;
  variant: HeadingVariant;
}

export function classifyTextBlockHeadingMeta(rawContent: string): HeadingHierarchyMeta | null {
  const heading = detectStandaloneBlockHeading(rawContent);
  if (!heading) return null;
  const clampedLevel = (
    heading.level <= 1 ? 1 : heading.level === 2 ? 2 : heading.level === 3 ? 3 : 4
  ) as 1 | 2 | 3 | 4;
  return {
    level: clampedLevel,
    variant: classifyHeadingVariant(heading.level, heading.text),
  };
}

export type HierarchyTreeNode<T> =
  | {
      kind: 'leaf';
      item: T;
      index: number;
    }
  | {
      kind: 'group';
      level: 2 | 3 | 4;
      headingVariant: HeadingVariant;
      headingItem: T;
      headingIndex: number;
      children: HierarchyTreeNode<T>[];
    };

/**
 * Organizes sequential blocks or segments into a true nested section/subsection tree
 * (`##` -> `###` -> `####`) so vertical hierarchy lines are rendered as continuous,
 * unbroken stems emerging directly from each heading's anchor shape.
 */
export function buildHierarchyTree<T>(
  items: T[],
  getHeadingMeta: (item: T) => HeadingHierarchyMeta | null
): HierarchyTreeNode<T>[] {
  const roots: HierarchyTreeNode<T>[] = [];
  let h2Group: Extract<HierarchyTreeNode<T>, { kind: 'group' }> | null = null;
  let h3Group: Extract<HierarchyTreeNode<T>, { kind: 'group' }> | null = null;
  let h4Group: Extract<HierarchyTreeNode<T>, { kind: 'group' }> | null = null;

  const appendNode = (node: HierarchyTreeNode<T>) => {
    const parent = h4Group ?? h3Group ?? h2Group;
    if (parent) {
      parent.children.push(node);
    } else {
      roots.push(node);
    }
  };

  for (let idx = 0; idx < items.length; idx++) {
    const item = items[idx];
    const meta = getHeadingMeta(item);
    if (!meta) {
      appendNode({ kind: 'leaf', item, index: idx });
      continue;
    }

    if (meta.level === 1) {
      h4Group = null;
      h3Group = null;
      h2Group = null;
      roots.push({ kind: 'leaf', item, index: idx });
      continue;
    }

    if (meta.level === 2) {
      h4Group = null;
      h3Group = null;
      h2Group = {
        kind: 'group',
        level: 2,
        headingVariant: meta.variant,
        headingItem: item,
        headingIndex: idx,
        children: [],
      };
      roots.push(h2Group);
      continue;
    }

    if (meta.level === 3) {
      h4Group = null;
      h3Group = null;
      const nextH3: Extract<HierarchyTreeNode<T>, { kind: 'group' }> = {
        kind: 'group',
        level: 3,
        headingVariant: meta.variant,
        headingItem: item,
        headingIndex: idx,
        children: [],
      };
      appendNode(nextH3);
      h3Group = nextH3;
      continue;
    }

    // meta.level === 4
    h4Group = null;
    const nextH4: Extract<HierarchyTreeNode<T>, { kind: 'group' }> = {
      kind: 'group',
      level: 4,
      headingVariant: meta.variant,
      headingItem: item,
      headingIndex: idx,
      children: [],
    };
    appendNode(nextH4);
    h4Group = nextH4;
  }

  return roots;
}

/**
 * Tracks active chapter/section/subsection hierarchy across committed textbook blocks
 * so vertical coding-style indent guide rails align consistently along the document edge
 * (right edge for RTL Persian, left edge for LTR English).
 */
export function computeTextbookBlockHierarchy(
  blocks: TextbookConvertedBlock[]
): TextbookBlockHierarchyScope[] {
  const scopes: TextbookBlockHierarchyScope[] = [];
  let hasH2 = false;
  let hasH3 = false;
  let hasH4 = false;
  let isQuizSection = false;

  for (const block of blocks) {
    if (block.type === 'text' && !block.boxId) {
      const heading = detectStandaloneBlockHeading(block.content || '');
      if (heading) {
        if (heading.level === 1) {
          hasH2 = false;
          hasH3 = false;
          hasH4 = false;
          isQuizSection = false;
          scopes.push({ activeTiers: [], isQuizSection: false });
          continue;
        }
        if (heading.level === 2) {
          hasH2 = true;
          hasH3 = false;
          hasH4 = false;
          isQuizSection = classifyHeadingVariant(2, heading.text) === 'quiz';
          scopes.push({ activeTiers: [], isQuizSection });
          continue;
        }
        if (heading.level === 3) {
          hasH3 = true;
          hasH4 = false;
          scopes.push({
            activeTiers: hasH2 ? ['h2'] : [],
            isQuizSection,
          });
          continue;
        }
        hasH4 = true;
        const tiersForH4: HierarchyRailTier[] = [];
        if (hasH2) tiersForH4.push('h2');
        if (hasH3) tiersForH4.push('h3');
        scopes.push({ activeTiers: tiersForH4, isQuizSection });
        continue;
      }

      // Multi-line block containing a heading resets or updates trailing scope cleanly
      const lines = (block.content || '').split('\n');
      let firstNonEmptyHeading: { level: number; text: string } | null = null;
      for (const l of lines) {
        const hm = l.trim().match(/^(#{1,6})\s+(.+)$/);
        if (hm) {
          firstNonEmptyHeading = { level: hm[1].length, text: hm[2].trim() };
          break;
        }
        if (l.trim()) break;
      }

      const activeTiers: HierarchyRailTier[] = [];
      if (!firstNonEmptyHeading) {
        if (hasH2) activeTiers.push('h2');
        if (hasH3) activeTiers.push('h3');
        if (hasH4) activeTiers.push('h4');
      } else if (firstNonEmptyHeading.level === 2) {
        isQuizSection = classifyHeadingVariant(2, firstNonEmptyHeading.text) === 'quiz';
      } else if (firstNonEmptyHeading.level === 3 && hasH2) {
        activeTiers.push('h2');
      } else if (firstNonEmptyHeading.level >= 4) {
        if (hasH2) activeTiers.push('h2');
        if (hasH3) activeTiers.push('h3');
      }

      scopes.push({ activeTiers, isQuizSection });

      for (const l of lines) {
        const hm = l.trim().match(/^(#{1,6})\s+(.+)$/);
        if (!hm) continue;
        const lvl = hm[1].length;
        if (lvl === 1) {
          hasH2 = false;
          hasH3 = false;
          hasH4 = false;
          isQuizSection = false;
        } else if (lvl === 2) {
          hasH2 = true;
          hasH3 = false;
          hasH4 = false;
          isQuizSection = classifyHeadingVariant(2, hm[2].trim()) === 'quiz';
        } else if (lvl === 3) {
          hasH3 = true;
          hasH4 = false;
        } else {
          hasH4 = true;
        }
      }
      continue;
    }

    const activeTiers: HierarchyRailTier[] = [];
    if (hasH2) activeTiers.push('h2');
    if (hasH3) activeTiers.push('h3');
    if (hasH4) activeTiers.push('h4');
    scopes.push({ activeTiers, isQuizSection });
  }

  return scopes;
}

export interface KeyboardEditTransform {
  value: string;
  selectionStart: number;
  selectionEnd: number;
}

const INDENT_UNIT = '    ';

function incrementListMarker(rawMarker: string): string {
  const persianDigits = '۰۱۲۳۴۵۶۷۸۹';
  const arabicDigits = '٠١٢٣٤٥٦٧٨٩';
  const asciiStr = rawMarker
    .replace(/[۰-۹]/g, (d) => String(persianDigits.indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String(arabicDigits.indexOf(d)));
  const num = Number.parseInt(asciiStr, 10);
  if (!Number.isFinite(num)) return rawMarker;
  const nextAscii = String(num + 1);
  if (/[۰-۹]/.test(rawMarker)) {
    return nextAscii.replace(/\d/g, (d) => persianDigits[Number(d)]);
  }
  if (/[٠-٩]/.test(rawMarker)) {
    return nextAscii.replace(/\d/g, (d) => arabicDigits[Number(d)]);
  }
  return nextAscii;
}

/**
 * Handles Tab / Shift+Tab inside textbook editors:
 * - On Markdown heading lines (# .. ####), Tab steps deeper (# -> ## -> ### -> ####)
 *   and Shift+Tab promotes back toward #.
 * - On sub-text, list items, blockquotes, or blank lines, Tab indents 4 spaces into the
 *   next hierarchical child tier in order, and Shift+Tab outdents one tier.
 */
export function applyHierarchyTabKey(
  text: string,
  selStart: number,
  selEnd: number,
  shiftKey: boolean
): KeyboardEditTransform {
  const lineStart = text.lastIndexOf('\n', Math.max(0, selStart - 1)) + 1;
  const lineEndRaw = text.indexOf('\n', selEnd);
  const lineEnd = lineEndRaw === -1 ? text.length : lineEndRaw;
  const segment = text.slice(lineStart, lineEnd);
  const lines = segment.split('\n');

  if (lines.length === 1) {
    const line = lines[0];
    const headingMatch = line.match(/^(#{1,6})(\s+.*)$/);
    if (headingMatch) {
      const curHashes = headingMatch[1];
      if (!shiftKey && curHashes.length < 4) {
        const nextLine = `#${curHashes}${headingMatch[2]}`;
        return {
          value: text.slice(0, lineStart) + nextLine + text.slice(lineEnd),
          selectionStart: selStart + 1,
          selectionEnd: selEnd + 1,
        };
      }
      if (shiftKey && curHashes.length > 1) {
        const nextLine = `${curHashes.slice(1)}${headingMatch[2]}`;
        return {
          value: text.slice(0, lineStart) + nextLine + text.slice(lineEnd),
          selectionStart: Math.max(lineStart, selStart - 1),
          selectionEnd: Math.max(lineStart, selEnd - 1),
        };
      }
    }
  }

  let nextSelStart = selStart;
  let nextSelEnd = selEnd;
  let offset = lineStart;
  const nextLines = lines.map((line, idx) => {
    const curLineStart = offset;
    offset += line.length + 1;
    if (!shiftKey) {
      if (idx === 0) {
        nextSelStart = selStart + INDENT_UNIT.length;
      }
      nextSelEnd += INDENT_UNIT.length;
      return `${INDENT_UNIT}${line}`;
    }

    const removableMatch = line.match(/^(?:\t| {1,4})/);
    const removeLen = removableMatch ? removableMatch[0].length : 0;
    if (removeLen === 0) return line;
    if (idx === 0) {
      const distFromStart = Math.max(0, selStart - curLineStart);
      nextSelStart = curLineStart + Math.max(0, distFromStart - removeLen);
    }
    nextSelEnd = Math.max(nextSelStart, nextSelEnd - removeLen);
    return line.slice(removeLen);
  });

  const replaced = nextLines.join('\n');
  return {
    value: text.slice(0, lineStart) + replaced + text.slice(lineEnd),
    selectionStart: nextSelStart,
    selectionEnd: nextSelEnd,
  };
}

/**
 * Handles Enter / Double-Enter hierarchy navigation in textbook editors:
 * - First Enter inside an indented sub-text line, list item, or blockquote continues
 *   that same hierarchy level smoothly.
 * - Pressing Enter again on an empty indented/list/quote continuation line ("double enter")
 *   breaks out of the previous hierarchy tier cleanly back toward parent/root level.
 */
export function applyHierarchyEnterKey(
  text: string,
  selStart: number,
  selEnd: number
): KeyboardEditTransform | null {
  if (selStart !== selEnd) return null;

  const lineStart = text.lastIndexOf('\n', Math.max(0, selStart - 1)) + 1;
  const lineEndRaw = text.indexOf('\n', selEnd);
  const lineEnd = lineEndRaw === -1 ? text.length : lineEndRaw;
  const fullLine = text.slice(lineStart, lineEnd);
  const beforeCursorOnLine = text.slice(lineStart, selStart);

  // Empty continuation line + cursor at end -> DOUBLE ENTER breaks out of previous hierarchy
  if (selStart === lineEnd) {
    // Empty blockquote line `>` or `> `
    if (/^\s*>\s*$/.test(fullLine)) {
      const prevHasBreak = lineStart === 0 || (lineStart >= 2 && text.slice(lineStart - 2, lineStart) === '\n\n');
      const replacement = prevHasBreak ? '' : '\n';
      const nextVal = text.slice(0, lineStart) + replacement + text.slice(lineEnd);
      const nextCaret = lineStart + replacement.length;
      return { value: nextVal, selectionStart: nextCaret, selectionEnd: nextCaret };
    }

    // Empty list item marker `- `, `* `, `• `, `1. `, `۱) ` (possibly indented)
    const emptyListMatch = fullLine.match(/^([ \t]*)(?:[-*•]|[0-9۰-۹٠-٩]+[.)])\s*$/);
    if (emptyListMatch) {
      const indent = emptyListMatch[1].replace(/\t/g, INDENT_UNIT);
      if (indent.length >= 4) {
        const reducedIndent = indent.slice(0, Math.max(0, indent.length - 4));
        const nextVal = text.slice(0, lineStart) + reducedIndent + text.slice(lineEnd);
        const nextCaret = lineStart + reducedIndent.length;
        return { value: nextVal, selectionStart: nextCaret, selectionEnd: nextCaret };
      }
      const prevHasBreak = lineStart === 0 || (lineStart >= 2 && text.slice(lineStart - 2, lineStart) === '\n\n');
      const replacement = prevHasBreak ? '' : '\n';
      const nextVal = text.slice(0, lineStart) + replacement + text.slice(lineEnd);
      const nextCaret = lineStart + replacement.length;
      return { value: nextVal, selectionStart: nextCaret, selectionEnd: nextCaret };
    }

    // Empty whitespace-only indented sub-text line (`    ` or `        `)
    const emptyIndentMatch = fullLine.match(/^([ \t]+)$/);
    if (emptyIndentMatch) {
      const normalizedIndent = emptyIndentMatch[1].replace(/\t/g, INDENT_UNIT);
      if (normalizedIndent.length > 4) {
        const nextIndent = normalizedIndent.slice(0, normalizedIndent.length - 4);
        const nextVal = text.slice(0, lineStart) + nextIndent + text.slice(lineEnd);
        const nextCaret = lineStart + nextIndent.length;
        return { value: nextVal, selectionStart: nextCaret, selectionEnd: nextCaret };
      }
      const prevHasBreak = lineStart === 0 || (lineStart >= 2 && text.slice(lineStart - 2, lineStart) === '\n\n');
      const replacement = prevHasBreak ? '' : '\n';
      const nextVal = text.slice(0, lineStart) + replacement + text.slice(lineEnd);
      const nextCaret = lineStart + replacement.length;
      return { value: nextVal, selectionStart: nextCaret, selectionEnd: nextCaret };
    }
  }

  // Non-empty line: continue current hierarchy prefix cleanly
  const afterCursorOnLine = text.slice(selStart, lineEnd);

  const quoteMatch = beforeCursorOnLine.match(/^(\s*>\s?)(.+)$/);
  if (quoteMatch) {
    const prefix = quoteMatch[1];
    const insert = `\n${prefix}`;
    const nextVal = text.slice(0, selStart) + insert + text.slice(selEnd);
    const nextCaret = selStart + insert.length;
    return { value: nextVal, selectionStart: nextCaret, selectionEnd: nextCaret };
  }

  const orderedListMatch = beforeCursorOnLine.match(/^([ \t]*)([0-9۰-۹٠-٩]+)([.)])(\s+)(.+)$/);
  if (orderedListMatch && !afterCursorOnLine.includes('\n')) {
    const [, indent, rawNum, punct, gap] = orderedListMatch;
    const nextNum = incrementListMarker(rawNum);
    const insert = `\n${indent}${nextNum}${punct}${gap}`;
    const nextVal = text.slice(0, selStart) + insert + text.slice(selEnd);
    const nextCaret = selStart + insert.length;
    return { value: nextVal, selectionStart: nextCaret, selectionEnd: nextCaret };
  }

  const unorderedListMatch = beforeCursorOnLine.match(/^([ \t]*)([-*•])(\s+)(.+)$/);
  if (unorderedListMatch && !afterCursorOnLine.includes('\n')) {
    const [, indent, bullet, gap] = unorderedListMatch;
    const insert = `\n${indent}${bullet}${gap}`;
    const nextVal = text.slice(0, selStart) + insert + text.slice(selEnd);
    const nextCaret = selStart + insert.length;
    return { value: nextVal, selectionStart: nextCaret, selectionEnd: nextCaret };
  }

  const indentedSubtextMatch = beforeCursorOnLine.match(/^((?: {2,}|\t)+)\S/);
  if (indentedSubtextMatch) {
    const indent = indentedSubtextMatch[1];
    const insert = `\n${indent}`;
    const nextVal = text.slice(0, selStart) + insert + text.slice(selEnd);
    const nextCaret = selStart + insert.length;
    return { value: nextVal, selectionStart: nextCaret, selectionEnd: nextCaret };
  }

  return null;
}




