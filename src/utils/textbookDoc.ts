import type {
  TextbookBoxVariant,
  TextbookConvertedBlock,
  TextbookFigureAlign,
} from '../types/talk';
import {
  classifyCalloutVariantFromText,
  isMarkdownTableSeparatorLine,
  isPipeTableRowCandidate,
  mapBoxVariantFromTag,
  parseMarkdownTableAlignments,
  splitMarkdownTableRow,
  unwrapSoftWrappedMarkdownLines,
} from './textbookLayout';
import {
  isDiagramCodeLanguage,
  matchUnfencedDiagramBlock,
} from './diagramLayout';

export type TextbookDocLineStyle =
  | 'normal'
  | 'h1'
  | 'h2'
  | 'h3'
  | 'h4'
  | 'num'
  | 'alpha_en'
  | 'alpha_fa'
  | 'bullet'
  | 'quote';

export interface TextbookDocLineNode {
  kind: 'line';
  id: string;
  style: TextbookDocLineStyle;
  indent: number;
  marker?: string;
  text: string;
  boldRanges?: Array<[number, number]>;
  boxId?: string;
  boxVariant?: TextbookBoxVariant;
}

export interface TextbookDocFigureNode {
  kind: 'figure';
  id: string;
  pageNumber: number;
  figureId?: string;
  figureCode?: string;
  caption?: string;
  align?: TextbookFigureAlign;
  widthPct?: number;
  boxId?: string;
  boxVariant?: TextbookBoxVariant;
}

export type TextbookDocNode = TextbookDocLineNode | TextbookDocFigureNode;

export interface TextbookDocSelection {
  startLineIdx: number;
  startOffset: number;
  endLineIdx: number;
  endOffset: number;
}

export type TextbookDocFormatCommand =
  | 'h1'
  | 'h2'
  | 'h3'
  | 'h4'
  | 'num'
  | 'alpha_en'
  | 'alpha_fa'
  | 'bullet'
  | 'quote'
  | 'normal'
  | 'indent'
  | 'outdent'
  | 'delete';

export interface HierarchyTierTheme {
  tierKey: string;
  label: string;
  /** Framed heading box classes (always exact 2px border, 12px radius) */
  boxClass: string;
  /** Mini marker badge classes for lists (always exact 2px border, 8px radius) */
  badgeClass: string;
  /** Exact 2px downward rail fill class matching border color */
  railClass: string;
  /** Heading typography classes */
  headingTextClass: string;
  /** Small color dot/swatch for context menu */
  swatchClass: string;
}

const MAX_INDENT = 4;

// Standard Persian alphabetical enumeration (Alefba / Abjad progression)
export const PERSIAN_LIST_LETTERS = [
  'الف',
  'ب',
  'پ',
  'ت',
  'ث',
  'ج',
  'چ',
  'ح',
  'خ',
  'د',
  'ذ',
  'ر',
  'ز',
  'ژ',
  'س',
  'ش',
  'ص',
  'ض',
  'ط',
  'ظ',
  'ع',
  'غ',
  'ف',
  'ق',
  'ک',
  'گ',
  'ل',
  'م',
  'ن',
  'و',
  'هـ',
  'ی',
] as const;

export const PERSIAN_ABJAD_LETTERS = [
  'الف',
  'ب',
  'ج',
  'د',
  'هـ',
  'و',
  'ز',
  'ح',
  'ط',
  'ی',
  'ک',
  'ل',
  'م',
  'ن',
] as const;

const PERSIAN_DIGIT_MAP: Record<string, string> = {
  '۰': '0',
  '۱': '1',
  '۲': '2',
  '۳': '3',
  '۴': '4',
  '۵': '5',
  '۶': '6',
  '۷': '7',
  '۸': '8',
  '۹': '9',
  '٠': '0',
  '١': '1',
  '٢': '2',
  '٣': '3',
  '٤': '4',
  '٥': '5',
  '٦': '6',
  '٧': '7',
  '٨': '8',
  '٩': '9',
};

export function toAsciiDigits(raw: string): string {
  return raw.replace(/[۰-۹٠-٩]/g, (d) => PERSIAN_DIGIT_MAP[d] ?? d);
}

export function normalizeOrderedSelection(
  sel: TextbookDocSelection
): TextbookDocSelection {
  if (
    sel.startLineIdx > sel.endLineIdx ||
    (sel.startLineIdx === sel.endLineIdx && sel.startOffset > sel.endOffset)
  ) {
    return {
      startLineIdx: sel.endLineIdx,
      startOffset: sel.endOffset,
      endLineIdx: sel.startLineIdx,
      endOffset: sel.startOffset,
    };
  }
  return sel;
}

export function isHeadingStyle(style: TextbookDocLineStyle): boolean {
  return style === 'h1' || style === 'h2' || style === 'h3' || style === 'h4';
}

export function getHeadingLevel(style: TextbookDocLineStyle): number {
  switch (style) {
    case 'h1':
      return 1;
    case 'h2':
      return 2;
    case 'h3':
      return 3;
    case 'h4':
      return 4;
    default:
      return 0;
  }
}

export function isListStyle(style: TextbookDocLineStyle): boolean {
  return (
    style === 'num' ||
    style === 'alpha_en' ||
    style === 'alpha_fa' ||
    style === 'bullet'
  );
}

/**
 * Returns unified 2px curved-box + 2px downward rail classes.
 * Same idea/kind & depth = exact same color; child/sub-level or different idea = distinct harmonious color.
 */
export function getHierarchyTierTheme(
  style: TextbookDocLineStyle,
  depth = 0
): HierarchyTierTheme {
  if (style === 'h1') {
    return {
      tierKey: 'h1-blue',
      label: 'Main Title',
      boxClass:
        'border-blue-500/85 dark:border-blue-400/80 bg-blue-50/65 dark:bg-blue-950/30',
      badgeClass:
        'border-blue-500/85 dark:border-blue-400/80 bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-200',
      railClass: 'bg-blue-500/80 dark:bg-blue-400/75',
      headingTextClass:
        'font-display font-bold text-[19px] sm:text-[21px] leading-[1.4] tracking-tight text-slate-950 dark:text-white',
      swatchClass: 'bg-blue-500',
    };
  }

  if (style === 'h2') {
    return {
      tierKey: 'h2-purple',
      label: 'Subtitle',
      boxClass:
        'border-purple-500/85 dark:border-purple-400/80 bg-purple-50/65 dark:bg-purple-950/30',
      badgeClass:
        'border-purple-500/85 dark:border-purple-400/80 bg-purple-50 dark:bg-purple-950/50 text-purple-700 dark:text-purple-200',
      railClass: 'bg-purple-500/80 dark:bg-purple-400/75',
      headingTextClass:
        'font-display font-semibold text-[16.5px] sm:text-[18px] leading-[1.45] tracking-tight text-slate-900 dark:text-slate-100',
      swatchClass: 'bg-purple-500',
    };
  }

  if (style === 'h3') {
    return {
      tierKey: 'h3-emerald',
      label: 'Section',
      boxClass:
        'border-emerald-500/80 dark:border-emerald-400/75 bg-emerald-50/60 dark:bg-emerald-950/25',
      badgeClass:
        'border-emerald-500/80 dark:border-emerald-400/75 bg-emerald-50 dark:bg-emerald-950/45 text-emerald-700 dark:text-emerald-200',
      railClass: 'bg-emerald-500/75 dark:bg-emerald-400/70',
      headingTextClass:
        'font-display font-semibold text-[15.5px] leading-[1.5] text-slate-900 dark:text-slate-100',
      swatchClass: 'bg-emerald-500',
    };
  }

  if (style === 'h4') {
    return {
      tierKey: 'h4-amber',
      label: 'Sub-section',
      boxClass:
        'border-amber-500/80 dark:border-amber-400/75 bg-amber-50/60 dark:bg-amber-950/25',
      badgeClass:
        'border-amber-500/80 dark:border-amber-400/75 bg-amber-50 dark:bg-amber-950/45 text-amber-800 dark:text-amber-200',
      railClass: 'bg-amber-500/75 dark:bg-amber-400/70',
      headingTextClass:
        'font-semibold text-[15px] leading-[1.5] text-slate-900 dark:text-slate-100',
      swatchClass: 'bg-amber-500',
    };
  }

  if (style === 'num') {
    if (depth === 0) {
      return {
        tierKey: 'num-sky',
        label: 'Numbered',
        boxClass: 'border-sky-500/80 dark:border-sky-400/75 bg-sky-50/50 dark:bg-sky-950/25',
        badgeClass:
          'border-sky-500/85 dark:border-sky-400/80 bg-sky-50/90 dark:bg-sky-950/60 text-sky-700 dark:text-sky-200',
        railClass: 'bg-sky-500/75 dark:bg-sky-400/70',
        headingTextClass: '',
        swatchClass: 'bg-sky-500',
      };
    }
    if (depth === 1) {
      return {
        tierKey: 'num-indigo',
        label: 'Sub-number',
        boxClass:
          'border-indigo-500/80 dark:border-indigo-400/75 bg-indigo-50/50 dark:bg-indigo-950/25',
        badgeClass:
          'border-indigo-500/85 dark:border-indigo-400/80 bg-indigo-50/90 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-200',
        railClass: 'bg-indigo-500/75 dark:bg-indigo-400/70',
        headingTextClass: '',
        swatchClass: 'bg-indigo-500',
      };
    }
    return {
      tierKey: 'num-teal',
      label: 'Sub-number',
      boxClass: 'border-teal-500/80 dark:border-teal-400/75 bg-teal-50/50 dark:bg-teal-950/25',
      badgeClass:
        'border-teal-500/85 dark:border-teal-400/80 bg-teal-50/90 dark:bg-teal-950/60 text-teal-700 dark:text-teal-200',
      railClass: 'bg-teal-500/75 dark:bg-teal-400/70',
      headingTextClass: '',
      swatchClass: 'bg-teal-500',
    };
  }

  if (style === 'alpha_en' || style === 'alpha_fa') {
    if (depth <= 1) {
      return {
        tierKey: 'alpha-rose',
        label: style === 'alpha_fa' ? 'الف، ب، ج' : 'a, b, c',
        boxClass: 'border-rose-500/80 dark:border-rose-400/75 bg-rose-50/50 dark:bg-rose-950/25',
        badgeClass:
          'border-rose-500/85 dark:border-rose-400/80 bg-rose-50/90 dark:bg-rose-950/60 text-rose-700 dark:text-rose-200',
        railClass: 'bg-rose-500/75 dark:bg-rose-400/70',
        headingTextClass: '',
        swatchClass: 'bg-rose-500',
      };
    }
    return {
      tierKey: 'alpha-orange',
      label: style === 'alpha_fa' ? 'الف، ب، ج' : 'a, b, c',
      boxClass:
        'border-orange-500/80 dark:border-orange-400/75 bg-orange-50/50 dark:bg-orange-950/25',
      badgeClass:
        'border-orange-500/85 dark:border-orange-400/80 bg-orange-50/90 dark:bg-orange-950/60 text-orange-700 dark:text-orange-200',
      railClass: 'bg-orange-500/75 dark:bg-orange-400/70',
      headingTextClass: '',
      swatchClass: 'bg-orange-500',
    };
  }

  if (style === 'bullet') {
    if (depth === 0) {
      return {
        tierKey: 'bullet-teal',
        label: 'Bullet',
        boxClass: 'border-teal-500/80 dark:border-teal-400/75 bg-teal-50/45 dark:bg-teal-950/25',
        badgeClass:
          'border-teal-500/85 dark:border-teal-400/80 bg-teal-50/90 dark:bg-teal-950/60 text-teal-700 dark:text-teal-200',
        railClass: 'bg-teal-500/75 dark:bg-teal-400/70',
        headingTextClass: '',
        swatchClass: 'bg-teal-500',
      };
    }
    if (depth === 1) {
      return {
        tierKey: 'bullet-amber',
        label: 'Sub-bullet',
        boxClass:
          'border-amber-500/80 dark:border-amber-400/75 bg-amber-50/45 dark:bg-amber-950/25',
        badgeClass:
          'border-amber-500/85 dark:border-amber-400/80 bg-amber-50/90 dark:bg-amber-950/60 text-amber-700 dark:text-amber-200',
        railClass: 'bg-amber-500/75 dark:bg-amber-400/70',
        headingTextClass: '',
        swatchClass: 'bg-amber-500',
      };
    }
    return {
      tierKey: 'bullet-fuchsia',
      label: 'Deep bullet',
      boxClass:
        'border-fuchsia-500/80 dark:border-fuchsia-400/75 bg-fuchsia-50/45 dark:bg-fuchsia-950/25',
      badgeClass:
        'border-fuchsia-500/85 dark:border-fuchsia-400/80 bg-fuchsia-50/90 dark:bg-fuchsia-950/60 text-fuchsia-700 dark:text-fuchsia-200',
      railClass: 'bg-fuchsia-500/75 dark:bg-fuchsia-400/70',
      headingTextClass: '',
      swatchClass: 'bg-fuchsia-500',
    };
  }

  if (style === 'quote') {
    return {
      tierKey: 'quote-slate',
      label: 'Note / Quote',
      boxClass:
        'border-slate-400/80 dark:border-slate-500/80 bg-slate-50/70 dark:bg-slate-800/40',
      badgeClass:
        'border-slate-400/80 dark:border-slate-500/80 bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300',
      railClass: 'bg-slate-400/75 dark:bg-slate-500/75',
      headingTextClass: '',
      swatchClass: 'bg-slate-500',
    };
  }

  return {
    tierKey: 'normal',
    label: 'Normal text',
    boxClass: 'border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900',
    badgeClass:
      'border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300',
    railClass: 'bg-slate-300/80 dark:bg-slate-600/80',
    headingTextClass: '',
    swatchClass: 'bg-slate-400',
  };
}

export interface CalloutVariantTheme {
  variant: TextbookBoxVariant;
  boxClass: string;
  railClass: string;
  textClass: string;
}

export function getCalloutTheme(variant?: TextbookBoxVariant): CalloutVariantTheme {
  switch (variant) {
    case 'goal':
      return {
        variant: 'goal',
        boxClass:
          'border-indigo-500/80 dark:border-indigo-400/75 bg-indigo-50/60 dark:bg-indigo-950/30',
        railClass: 'bg-indigo-500/75 dark:bg-indigo-400/70',
        textClass: 'text-slate-900 dark:text-slate-100',
      };
    case 'tip':
      return {
        variant: 'tip',
        boxClass:
          'border-emerald-500/80 dark:border-emerald-400/75 bg-emerald-50/60 dark:bg-emerald-950/30',
        railClass: 'bg-emerald-500/75 dark:bg-emerald-400/70',
        textClass: 'text-slate-900 dark:text-slate-100',
      };
    case 'trap':
      return {
        variant: 'trap',
        boxClass:
          'border-rose-500/80 dark:border-rose-400/75 bg-rose-50/65 dark:bg-rose-950/30',
        railClass: 'bg-rose-500/75 dark:bg-rose-400/70',
        textClass: 'text-slate-900 dark:text-slate-100',
      };
    case 'formula':
      return {
        variant: 'formula',
        boxClass:
          'border-violet-500/80 dark:border-violet-400/75 bg-violet-50/60 dark:bg-violet-950/30',
        railClass: 'bg-violet-500/75 dark:bg-violet-400/70',
        textClass: 'text-slate-900 dark:text-slate-100',
      };
    case 'summary':
      return {
        variant: 'summary',
        boxClass:
          'border-teal-500/80 dark:border-teal-400/75 bg-teal-50/60 dark:bg-teal-950/30',
        railClass: 'bg-teal-500/75 dark:bg-teal-400/70',
        textClass: 'text-slate-900 dark:text-slate-100',
      };
    case 'example':
      return {
        variant: 'example',
        boxClass:
          'border-amber-500/80 dark:border-amber-400/75 bg-amber-50/60 dark:bg-amber-950/30',
        railClass: 'bg-amber-500/75 dark:bg-amber-400/70',
        textClass: 'text-slate-900 dark:text-slate-100',
      };
    case 'vocab':
      return {
        variant: 'vocab',
        boxClass:
          'border-cyan-500/80 dark:border-cyan-400/75 bg-cyan-50/60 dark:bg-cyan-950/30',
        railClass: 'bg-cyan-500/75 dark:bg-cyan-400/70',
        textClass: 'text-slate-900 dark:text-slate-100',
      };
    case 'compare':
      return {
        variant: 'compare',
        boxClass:
          'border-fuchsia-500/80 dark:border-fuchsia-400/75 bg-fuchsia-50/55 dark:bg-fuchsia-950/30',
        railClass: 'bg-fuchsia-500/75 dark:bg-fuchsia-400/70',
        textClass: 'text-slate-900 dark:text-slate-100',
      };
    case 'process':
      return {
        variant: 'process',
        boxClass:
          'border-sky-500/80 dark:border-sky-400/75 bg-sky-50/60 dark:bg-sky-950/30',
        railClass: 'bg-sky-500/75 dark:bg-sky-400/70',
        textClass: 'text-slate-900 dark:text-slate-100',
      };
    case 'activity':
      return {
        variant: 'activity',
        boxClass:
          'border-purple-500/80 dark:border-purple-400/75 bg-purple-50/55 dark:bg-purple-950/30',
        railClass: 'bg-purple-500/75 dark:bg-purple-400/70',
        textClass: 'text-slate-900 dark:text-slate-100',
      };
    case 'key':
      return {
        variant: 'key',
        boxClass:
          'border-blue-500/80 dark:border-blue-400/75 bg-blue-50/60 dark:bg-blue-950/30',
        railClass: 'bg-blue-500/75 dark:bg-blue-400/70',
        textClass: 'text-slate-900 dark:text-slate-100',
      };
    default:
      return {
        variant: 'quote',
        boxClass:
          'border-slate-400/80 dark:border-slate-500/80 bg-slate-50/75 dark:bg-slate-800/45',
        railClass: 'bg-slate-400/75 dark:bg-slate-500/75',
        textClass: 'text-slate-800 dark:text-slate-200',
      };
  }
}

export const DOC_CALLOUT_TAG_LINE_RE =
  /^\[!(KEY|NOTE|TIP|TRAP|WARNING|CAUTION|IMPORTANT|EXAMPLE|PROCESS|STEPS|FLOW|VOCAB|TERM|ETYMOLOGY|WORDS|COMPARE|VS|CONTRAST|GOAL|OBJECTIVE|OBJECTIVES|FOCUS|FORMULA|LAW|EQUATION|SUMMARY|TAKEAWAY|ACTIVITY|EXERCISE|DISCUSSION|EXPERIMENT)\](?:\s+(.*))?$/i;

export function normalizeBoldRanges(
  ranges: Array<[number, number]> | undefined,
  maxLen: number
): Array<[number, number]> | undefined {
  if (!ranges || ranges.length === 0 || maxLen <= 0) return undefined;
  const clipped = ranges
    .map(([s, e]): [number, number] => [
      Math.max(0, Math.min(maxLen, s)),
      Math.max(0, Math.min(maxLen, e)),
    ])
    .filter(([s, e]) => e > s)
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (clipped.length === 0) return undefined;

  const merged: Array<[number, number]> = [clipped[0]];
  for (let i = 1; i < clipped.length; i++) {
    const prev = merged[merged.length - 1];
    const cur = clipped[i];
    if (cur[0] <= prev[1]) {
      prev[1] = Math.max(prev[1], cur[1]);
    } else {
      merged.push([cur[0], cur[1]]);
    }
  }
  return merged;
}

export function sliceBoldRanges(
  ranges: Array<[number, number]> | undefined,
  sliceStart: number,
  sliceEnd: number
): Array<[number, number]> | undefined {
  if (!ranges || ranges.length === 0 || sliceEnd <= sliceStart) return undefined;
  const out: Array<[number, number]> = [];
  for (const [s, e] of ranges) {
    const isectStart = Math.max(s, sliceStart);
    const isectEnd = Math.min(e, sliceEnd);
    if (isectEnd > isectStart) {
      out.push([isectStart - sliceStart, isectEnd - sliceStart]);
    }
  }
  return out.length > 0 ? out : undefined;
}

export function concatBoldRanges(
  rangesA: Array<[number, number]> | undefined,
  lenA: number,
  rangesB: Array<[number, number]> | undefined,
  lenB: number
): Array<[number, number]> | undefined {
  const combined: Array<[number, number]> = [];
  if (rangesA) combined.push(...rangesA);
  if (rangesB) {
    for (const [s, e] of rangesB) {
      combined.push([s + lenA, e + lenA]);
    }
  }
  return normalizeBoldRanges(combined, lenA + lenB);
}

const ESCAPABLE_MD_PUNCT_RE = /[!?.#*_+\->~]/;

function unescapeSafeMarkdownChars(rawText: string): string {
  if (!rawText || !rawText.includes('\\')) return rawText;
  let out = '';
  let i = 0;
  while (i < rawText.length) {
    if (rawText[i] === '`') {
      const closeTick = rawText.indexOf('`', i + 1);
      if (closeTick !== -1) {
        out += rawText.slice(i, closeTick + 1);
        i = closeTick + 1;
        continue;
      }
    }
    if (rawText[i] === '$') {
      const isDouble = rawText[i + 1] === '$';
      const delim = isDouble ? '$$' : '$';
      const closeMath = rawText.indexOf(delim, i + delim.length);
      if (closeMath !== -1) {
        out += rawText.slice(i, closeMath + delim.length);
        i = closeMath + delim.length;
        continue;
      }
    }
    if (
      rawText[i] === '\\' &&
      i + 1 < rawText.length &&
      ESCAPABLE_MD_PUNCT_RE.test(rawText[i + 1])
    ) {
      out += rawText[i + 1];
      i += 2;
      continue;
    }
    out += rawText[i];
    i++;
  }
  return out;
}

/**
 * Extracts inline **bold** segments into clean display text + exact bold character ranges
 * and cleans stray backslash punctuation escapes (`\!`, `\?`, `\.`, etc.) outside code/math,
 * so editable contentEditable lines show zero raw asterisks while preserving character offsets.
 */
export function parseInlineFormattingForDocNode(rawText: string): {
  text: string;
  boldRanges?: Array<[number, number]>;
} {
  if (!rawText || (!rawText.includes('**') && !rawText.includes('\\'))) {
    return { text: rawText };
  }

  let outText = '';
  const ranges: Array<[number, number]> = [];
  let i = 0;

  while (i < rawText.length) {
    // Preserve inline code spans verbatim
    if (rawText[i] === '`') {
      const closeTick = rawText.indexOf('`', i + 1);
      if (closeTick !== -1) {
        outText += rawText.slice(i, closeTick + 1);
        i = closeTick + 1;
        continue;
      }
    }

    // Preserve inline math spans verbatim
    if (rawText[i] === '$') {
      const isDouble = rawText[i + 1] === '$';
      const delim = isDouble ? '$$' : '$';
      const closeMath = rawText.indexOf(delim, i + delim.length);
      if (closeMath !== -1) {
        outText += rawText.slice(i, closeMath + delim.length);
        i = closeMath + delim.length;
        continue;
      }
    }

    if (
      rawText[i] === '\\' &&
      i + 1 < rawText.length &&
      ESCAPABLE_MD_PUNCT_RE.test(rawText[i + 1])
    ) {
      outText += rawText[i + 1];
      i += 2;
      continue;
    }

    if (rawText[i] === '*' && rawText[i + 1] === '*') {
      const closeBold = rawText.indexOf('**', i + 2);
      if (closeBold > i + 2) {
        const innerRaw = rawText.slice(i + 2, closeBold);
        if (!innerRaw.includes('\n')) {
          const inner = unescapeSafeMarkdownChars(innerRaw);
          const start = outText.length;
          outText += inner;
          const end = outText.length;
          if (end > start) {
            ranges.push([start, end]);
          }
          i = closeBold + 2;
          continue;
        }
      }
    }

    outText += rawText[i];
    i++;
  }

  return {
    text: outText,
    boldRanges: normalizeBoldRanges(ranges, outText.length),
  };
}

export function serializeBoldTextToMarkdown(
  text: string,
  boldRanges?: Array<[number, number]>
): string {
  const norm = normalizeBoldRanges(boldRanges, text.length);
  if (!norm || norm.length === 0) return text;
  let out = '';
  let cursor = 0;
  for (const [s, e] of norm) {
    if (s > cursor) out += text.slice(cursor, s);
    out += `**${text.slice(s, e)}**`;
    cursor = e;
  }
  if (cursor < text.length) out += text.slice(cursor);
  return out;
}

function normalizePersianLetterToken(raw: string): string {
  const cleaned = raw.trim().replace(/ـ/g, '');
  if (cleaned === 'ه') return 'هـ';
  return raw.trim();
}

export function incrementListMarker(
  style: 'num' | 'alpha_en' | 'alpha_fa' | 'bullet',
  currentMarker?: string
): string {
  if (style === 'bullet') return '•';
  if (style === 'num') {
    const digits = toAsciiDigits((currentMarker || '').replace(/[^\d۰-۹٠-٩]/g, ''));
    const parsed = parseInt(digits, 10);
    const nextNum = Number.isFinite(parsed) && parsed > 0 ? parsed + 1 : 1;
    return `${nextNum}.`;
  }
  if (style === 'alpha_en') {
    const ch = ((currentMarker || 'a').match(/[a-zA-Z]/)?.[0] || 'a').toLowerCase();
    const code = ch.charCodeAt(0);
    if (code >= 97 && code < 122) {
      return `${String.fromCharCode(code + 1)}.`;
    }
    return 'a.';
  }
  // alpha_fa
  const token = normalizePersianLetterToken((currentMarker || 'الف').replace(/[.)\-:\s]/g, ''));
  const abjadIdx = PERSIAN_ABJAD_LETTERS.findIndex(
    (item) => normalizePersianLetterToken(item) === token
  );
  if (abjadIdx !== -1 && abjadIdx + 1 < PERSIAN_ABJAD_LETTERS.length) {
    return `${PERSIAN_ABJAD_LETTERS[abjadIdx + 1]}.`;
  }
  const alefbaIdx = PERSIAN_LIST_LETTERS.findIndex(
    (item) => normalizePersianLetterToken(item) === token
  );
  if (alefbaIdx !== -1 && alefbaIdx + 1 < PERSIAN_LIST_LETTERS.length) {
    return `${PERSIAN_LIST_LETTERS[alefbaIdx + 1]}.`;
  }
  return 'الف.';
}

export function parseMarkerIndex(
  style: 'num' | 'alpha_en' | 'alpha_fa',
  marker?: string
): number {
  if (style === 'num') {
    const digits = toAsciiDigits((marker || '').replace(/[^\d۰-۹٠-٩]/g, ''));
    const n = parseInt(digits, 10);
    return Number.isFinite(n) && n >= 1 ? n : 1;
  }
  if (style === 'alpha_en') {
    const ch = ((marker || 'a').match(/[a-zA-Z]/)?.[0] || 'a').toLowerCase();
    return Math.max(1, ch.charCodeAt(0) - 96);
  }
  const token = normalizePersianLetterToken((marker || 'الف').replace(/[.)\-:\s]/g, ''));
  const idx = PERSIAN_LIST_LETTERS.findIndex(
    (item) => normalizePersianLetterToken(item) === token
  );
  return idx >= 0 ? idx + 1 : 1;
}

export function formatMarkerFromIndex(
  style: 'num' | 'alpha_en' | 'alpha_fa' | 'bullet',
  index1Based: number
): string {
  if (style === 'bullet') return '•';
  const safeIdx = Math.max(1, index1Based);
  if (style === 'num') return `${safeIdx}.`;
  if (style === 'alpha_en') {
    const letterCode = 97 + ((safeIdx - 1) % 26);
    return `${String.fromCharCode(letterCode)}.`;
  }
  const faIdx = (safeIdx - 1) % PERSIAN_ABJAD_LETTERS.length;
  return `${PERSIAN_ABJAD_LETTERS[faIdx]}.`;
}

function createIndentTracker() {
  const spaceStack: number[] = [0];
  return {
    reset() {
      spaceStack.length = 1;
      spaceStack[0] = 0;
    },
    resolve(rawLine: string): number | undefined {
      const expanded = rawLine.replace(/\r/g, '').replace(/\t/g, '    ');
      const trimmed = expanded.trimStart();
      if (!trimmed) return undefined;
      if (/^#{1,6}\s+/.test(trimmed)) {
        spaceStack.length = 1;
        spaceStack[0] = 0;
        return 0;
      }
      const match = expanded.match(/^(\s*)/);
      const spaces = match ? match[1].length : 0;
      if (spaces === 0) {
        spaceStack.length = 1;
        spaceStack[0] = 0;
        return 0;
      }
      const top = spaceStack[spaceStack.length - 1];
      if (spaces > top) {
        spaceStack.push(spaces);
      } else if (spaces < top) {
        while (spaceStack.length > 1 && spaceStack[spaceStack.length - 1] > spaces) {
          spaceStack.pop();
        }
        if (spaces !== spaceStack[spaceStack.length - 1]) {
          spaceStack.push(spaces);
        }
      }
      return Math.min(MAX_INDENT, spaceStack.length - 1);
    },
  };
}

/**
 * Parses a single raw Markdown/plain line into a structured TextbookDocLineNode.
 */
export function parseRawLineToDocNode(
  rawLine: string,
  id: string,
  extra?: { boxId?: string; boxVariant?: TextbookBoxVariant; indentOverride?: number }
): TextbookDocLineNode {
  const expanded = rawLine.replace(/\r/g, '').replace(/\t/g, '    ');
  const leadingSpacesMatch = expanded.match(/^(\s*)/);
  const leadingSpaces = leadingSpacesMatch ? leadingSpacesMatch[1].length : 0;
  const indent =
    extra?.indentOverride !== undefined
      ? Math.max(0, Math.min(MAX_INDENT, extra.indentOverride))
      : Math.min(
          MAX_INDENT,
          leadingSpaces >= 4 ? Math.floor(leadingSpaces / 4) : leadingSpaces >= 2 ? 1 : 0
        );
  const trimmed = expanded.trimStart();
  const baseProps = {
    kind: 'line' as const,
    id,
    ...(extra?.boxId ? { boxId: extra.boxId } : {}),
    ...(extra?.boxVariant ? { boxVariant: extra.boxVariant } : {}),
  };

  if (!trimmed) {
    return { ...baseProps, style: 'normal', indent: 0, text: '' };
  }

  const buildWithInline = (
    style: TextbookDocLineStyle,
    lineIndent: number,
    rawBody: string,
    marker?: string,
    variantOverride?: TextbookBoxVariant
  ): TextbookDocLineNode => {
    const parsedInline = parseInlineFormattingForDocNode(rawBody);
    return {
      ...baseProps,
      ...(variantOverride ? { boxVariant: variantOverride } : {}),
      style,
      indent: lineIndent,
      ...(marker ? { marker } : {}),
      text: parsedInline.text,
      ...(parsedInline.boldRanges ? { boldRanges: parsedInline.boldRanges } : {}),
    };
  };

  // Headings (# .. ######)
  const headingMatch = trimmed.match(/^(#{1,6})\s+(.+)$/);
  if (headingMatch) {
    const level = headingMatch[1].length;
    const style: TextbookDocLineStyle =
      level === 1 ? 'h1' : level === 2 ? 'h2' : level === 3 ? 'h3' : 'h4';
    return buildWithInline(style, 0, headingMatch[2].trimEnd());
  }

  // Blockquote / Callout (including [!GOAL], [!TIP], [!TRAP], etc.)
  const quoteMatch = trimmed.match(/^>\s?(.*)$/);
  if (quoteMatch) {
    const innerRaw = quoteMatch[1];
    const tagMatch = innerRaw.trim().match(DOC_CALLOUT_TAG_LINE_RE);
    if (tagMatch) {
      const parsedVariant = mapBoxVariantFromTag(tagMatch[1]);
      const rest = (tagMatch[2] || '').trimStart();
      return buildWithInline('quote', indent, rest, undefined, parsedVariant);
    }
    return buildWithInline('quote', indent, innerRaw);
  }

  // Numbered list: 1. / 1) / ۱. / ۱)
  const numMatch = trimmed.match(/^([0-9۰-۹٠-٩]{1,3})[.)]\s+(.+)$/);
  if (numMatch) {
    const ascii = toAsciiDigits(numMatch[1]);
    return buildWithInline('num', indent, numMatch[2], `${ascii}.`);
  }

  // Persian letter list: الف. / ب) / ج- / هـ.
  const faAlphaMatch = trimmed.match(
    /^(الف|ب|پ|ت|ث|ج|چ|ح|خ|د|ذ|ر|ز|ژ|س|ش|ص|ض|ط|ظ|ع|غ|ف|ق|ک|گ|ل|م|ن|و|هـ|ه|ی)\s*[.)\-–]\s+(.+)$/
  );
  if (faAlphaMatch) {
    return buildWithInline(
      'alpha_fa',
      indent,
      faAlphaMatch[2],
      `${normalizePersianLetterToken(faAlphaMatch[1])}.`
    );
  }

  // English single-letter list: a. / b)
  const enAlphaMatch = trimmed.match(/^([a-zA-Z])[.)]\s+(.+)$/);
  if (enAlphaMatch) {
    return buildWithInline(
      'alpha_en',
      indent,
      enAlphaMatch[2],
      `${enAlphaMatch[1].toLowerCase()}.`
    );
  }

  // Bullet list: - / * / •
  const bulletMatch = trimmed.match(/^[-*•▪◦‣]\s+(.+)$/);
  if (bulletMatch) {
    return buildWithInline('bullet', indent, bulletMatch[1], '•');
  }

  return buildWithInline('normal', indent, trimmed);
}

/**
 * Serializes a single doc line node into canonical Markdown / plain text line.
 */
export function serializeDocLineToMarkdown(line: TextbookDocLineNode): string {
  const pad = line.indent > 0 ? '    '.repeat(line.indent) : '';
  const body = serializeBoldTextToMarkdown(line.text, line.boldRanges);
  switch (line.style) {
    case 'h1':
      return `# ${body}`;
    case 'h2':
      return `## ${body}`;
    case 'h3':
      return `### ${body}`;
    case 'h4':
      return `#### ${body}`;
    case 'quote':
      return `${pad}> ${body}`;
    case 'num':
      return `${pad}${line.marker || '1.'} ${body}`;
    case 'alpha_en':
      return `${pad}${line.marker || 'a.'} ${body}`;
    case 'alpha_fa':
      return `${pad}${line.marker || 'الف.'} ${body}`;
    case 'bullet':
      return `${pad}- ${body}`;
    default:
      return `${pad}${body}`;
  }
}

/**
 * Recalculates sequential markers (`1., 2., 3.`, `a., b., c.`, `الف., ب., ج.`)
 * whenever consecutive sibling items of the same list style share the same indent scope.
 */
export function recomputeListMarkers(
  nodes: TextbookDocNode[]
): TextbookDocNode[] {
  // Active counters keyed by `${indent}:${style}`
  let activeCounters = new Map<string, number>();
  let lastDepth = 0;

  return nodes.map((node) => {
    if (node.kind === 'figure') {
      return node;
    }

    if (isHeadingStyle(node.style)) {
      activeCounters.clear();
      lastDepth = 0;
      return node;
    }

    if (node.style === 'normal' || node.style === 'quote') {
      if (!node.text.trim()) {
        // Blank line resets same-level open sequences at indent >= 0 only gently if desired;
        // actually keep counters scoped across minor blank lines only if non-empty prose resets it.
        return node;
      }
      if (node.indent === 0) {
        activeCounters.clear();
      } else {
        for (const k of Array.from(activeCounters.keys())) {
          const kIndent = Number(k.split(':')[0]);
          if (kIndent >= node.indent) activeCounters.delete(k);
        }
      }
      lastDepth = node.indent;
      return node;
    }

    if (node.style === 'bullet') {
      if (node.indent < lastDepth) {
        for (const k of Array.from(activeCounters.keys())) {
          const kIndent = Number(k.split(':')[0]);
          if (kIndent > node.indent) activeCounters.delete(k);
        }
      }
      lastDepth = node.indent;
      return node.marker === '•' ? node : { ...node, marker: '•' };
    }

    // Ordered list styles: num, alpha_en, alpha_fa
    // Clear counters strictly deeper than current indent, AND counters at current indent with DIFFERENT style
    for (const k of Array.from(activeCounters.keys())) {
      const [kIndentStr, kStyle] = k.split(':');
      const kIndent = Number(kIndentStr);
      if (kIndent > node.indent || (kIndent === node.indent && kStyle !== node.style)) {
        activeCounters.delete(k);
      }
    }

    const key = `${node.indent}:${node.style}`;
    const prevCount = activeCounters.get(key);
    let nextCount: number;
    if (prevCount === undefined) {
      nextCount =
        node.style === 'alpha_fa'
          ? 1
          : parseMarkerIndex(node.style as 'num' | 'alpha_en' | 'alpha_fa', node.marker);
    } else {
      nextCount = prevCount + 1;
    }
    activeCounters.set(key, nextCount);
    lastDepth = node.indent;

    const formatted = formatMarkerFromIndex(
      node.style as 'num' | 'alpha_en' | 'alpha_fa',
      nextCount
    );
    return node.marker === formatted ? node : { ...node, marker: formatted };
  });
}

function peekNextContinuingNumSibling(
  nodes: TextbookDocNode[],
  fromIdx: number,
  baseIndent: number,
  lastNumVal: number
): number {
  let nonListProseCount = 0;
  for (let k = fromIdx; k < nodes.length; k++) {
    const cand = nodes[k];
    if (cand.kind === 'figure') return -1;
    if (isHeadingStyle(cand.style)) return -1;
    if (cand.style === 'num' && cand.indent === baseIndent) {
      const candNum = parseMarkerIndex('num', cand.marker);
      if (candNum === 1 && lastNumVal >= 1) return -1;
      return k;
    }
    if (cand.indent < baseIndent) return -1;
    if (cand.style === 'quote' && cand.indent <= baseIndent) return -1;
    if (cand.style === 'normal') {
      const trimmed = cand.text.trim();
      if (!trimmed) continue;
      if (
        isPipeTableRowCandidate(trimmed) ||
        isMarkdownTableSeparatorLine(trimmed) ||
        /^(?:```+|~~~+)/.test(trimmed)
      ) {
        return -1;
      }
      if (cand.indent <= baseIndent) {
        nonListProseCount++;
        if (nonListProseCount > 3) return -1;
      }
    }
  }
  return -1;
}

const CLOSING_OUTRO_PROSE_RE =
  /^(?:مثل همیشه|جمع‌بندی|خلاصه(?: فصل| بخش| بحث)?|در پایان|نکته پایانی|در نتیجه|بنابراین[،,\s]+اگر)(?=$|\s|[،,.;:؟!])/;

function findNextNonBlankNodeIndex(nodes: TextbookDocNode[], fromIdx: number): number {
  for (let k = fromIdx; k < nodes.length; k++) {
    const n = nodes[k];
    if (n.kind === 'line' && n.style === 'normal' && !n.text.trim()) continue;
    return k;
  }
  return -1;
}

/**
 * Auto-nests flat sub-bullets, lettered sub-items (`- ...`, `• ...`, `a. ...`, `الف. ...`),
 * bridging colon lead-ins, and explanatory prose beneath numbered steps (`1.`, `2.`, ...) when source
 * formatting lacked 4-space indentation, so the parent number's 2px downward rail encloses its children.
 * Also keeps Persian `الف، ب، ج` scoped strictly inside numbered items during document ingestion.
 */
export function inferNestedListHierarchy(
  nodes: TextbookDocNode[]
): TextbookDocNode[] {
  const result = nodes.map((n) => (n.kind === 'line' ? { ...n } : n));

  // Pre-pass: when a colon-ending bullet (`• مأموریت روی برد: ...:`) at indent B is
  // followed by a fresh ordered sub-list starting at 1 (`1.`, `a.`, `الف.`) at the SAME indent B,
  // nest that ordered sub-list at B + 1 so the bullet owns its child items and draws a downward rail.
  for (let bIdx = 0; bIdx < result.length; bIdx++) {
    const bNode = result[bIdx];
    if (bNode.kind !== 'line' || bNode.style !== 'bullet') continue;
    if (!/[:：](?:\*{1,2}|_{1,2})?$/.test(bNode.text.trim())) continue;

    const baseBulletIndent = bNode.indent;
    const firstIdx = findNextNonBlankNodeIndex(result, bIdx + 1);
    if (firstIdx < 0) continue;
    const firstChild = result[firstIdx];
    if (
      firstChild.kind !== 'line' ||
      firstChild.indent !== baseBulletIndent ||
      (firstChild.style !== 'num' &&
        firstChild.style !== 'alpha_en' &&
        firstChild.style !== 'alpha_fa')
    ) {
      continue;
    }
    const firstVal = parseMarkerIndex(firstChild.style, firstChild.marker);
    if (firstVal !== 1) continue;

    const subStyle = firstChild.style;
    let lastSubVal = firstVal;
    let endSubIdx = firstIdx;
    let foundLaterSiblingBullet = false;

    for (let s = firstIdx + 1; s < result.length; s++) {
      const cur = result[s];
      if (cur.kind === 'figure') break;
      if (isHeadingStyle(cur.style)) break;
      if (cur.style === 'quote' && cur.indent <= baseBulletIndent) break;
      if (cur.indent < baseBulletIndent) break;

      if (cur.style === 'normal') {
        const trimmed = cur.text.trim();
        if (!trimmed) {
          const nextNonBlankIdx = findNextNonBlankNodeIndex(result, s + 1);
          const nextNonBlank = nextNonBlankIdx >= 0 ? result[nextNonBlankIdx] : undefined;
          if (!nextNonBlank || nextNonBlank.kind !== 'line') break;
          if (
            nextNonBlank.indent > baseBulletIndent ||
            (nextNonBlank.indent === baseBulletIndent &&
              nextNonBlank.style === subStyle &&
              parseMarkerIndex(subStyle, nextNonBlank.marker) > 1)
          ) {
            endSubIdx = s;
            continue;
          }
          if (nextNonBlank.indent === baseBulletIndent && nextNonBlank.style === 'bullet') {
            foundLaterSiblingBullet = true;
          }
          break;
        }
        if (cur.indent <= baseBulletIndent) break;
        endSubIdx = s;
        continue;
      }

      if (cur.indent === baseBulletIndent) {
        if (cur.style === 'bullet') {
          foundLaterSiblingBullet = true;
          break;
        }
        if (cur.style === subStyle) {
          const val = parseMarkerIndex(subStyle, cur.marker);
          if (val === 1) break;
          lastSubVal = val;
          endSubIdx = s;
          continue;
        }
        break;
      }

      // Already deeper than baseBulletIndent -> belongs inside the sub-list item
      endSubIdx = s;
    }

    const immediateFollow = firstIdx === bIdx + 1;
    const shouldNest =
      immediateFollow ||
      baseBulletIndent > 0 ||
      foundLaterSiblingBullet ||
      lastSubVal > 1;
    if (!shouldNest) continue;

    for (let s = firstIdx; s <= endSubIdx; s++) {
      const cur = result[s];
      if (cur.kind !== 'line') continue;
      if (cur.style === 'normal' && !cur.text.trim()) continue;
      cur.indent = Math.min(MAX_INDENT, cur.indent + 1);
    }
  }

  let i = 0;

  while (i < result.length) {
    const startNode = result[i];
    if (startNode.kind !== 'line' || startNode.style !== 'num') {
      i++;
      continue;
    }

    const baseIndent = startNode.indent;
    let endIdx = i;
    let lastNumVal = parseMarkerIndex('num', startNode.marker);
    let lastNonEmptyInside: TextbookDocLineNode = startNode;
    let hasAlphaFaFirstInCurrentNum = false;

    // Collect contiguous sequence belonging to this `num` scope, allowing nested sub-bullets,
    // sub-letters, colon-bridged child lists on the final numbered step, and intervening prose.
    for (let j = i + 1; j < result.length; j++) {
      const cur = result[j];
      if (cur.kind === 'figure') break;
      if (isHeadingStyle(cur.style)) break;
      if (cur.style === 'quote' && cur.indent <= baseIndent) break;

      if (cur.style === 'normal') {
        const trimmed = cur.text.trim();
        if (!trimmed) {
          const k = findNextNonBlankNodeIndex(result, j + 1);
          const nextNonBlank = k >= 0 ? result[k] : undefined;
          if (!nextNonBlank || nextNonBlank.kind !== 'line') break;

          if (isListStyle(nextNonBlank.style) && nextNonBlank.indent >= baseIndent) {
            if (
              nextNonBlank.style === 'num' &&
              nextNonBlank.indent === baseIndent &&
              parseMarkerIndex('num', nextNonBlank.marker) === 1 &&
              lastNumVal >= 1
            ) {
              break;
            }
            endIdx = j;
            continue;
          }

          if (peekNextContinuingNumSibling(result, j + 1, baseIndent, lastNumVal) !== -1) {
            endIdx = j;
            continue;
          }

          if (nextNonBlank.style === 'normal' && nextNonBlank.indent <= baseIndent) {
            const nextT = nextNonBlank.text.trim();
            if (nextT && /[:：]$/.test(nextT)) {
              const afterColonIdx = findNextNonBlankNodeIndex(result, k + 1);
              const afterColon = afterColonIdx >= 0 ? result[afterColonIdx] : undefined;
              if (
                afterColon &&
                afterColon.kind === 'line' &&
                afterColon.indent >= baseIndent &&
                (afterColon.style === 'bullet' ||
                  afterColon.style === 'alpha_en' ||
                  afterColon.style === 'alpha_fa')
              ) {
                endIdx = j;
                continue;
              }
            }
            if (
              (lastNonEmptyInside.style === 'alpha_fa' ||
                lastNonEmptyInside.style === 'alpha_en') &&
              nextT &&
              !CLOSING_OUTRO_PROSE_RE.test(nextT)
            ) {
              endIdx = j;
              continue;
            }
          }
          break;
        }

        if (
          isPipeTableRowCandidate(trimmed) ||
          isMarkdownTableSeparatorLine(trimmed) ||
          /^(?:```+|~~~+)/.test(trimmed)
        ) {
          break;
        }

        if (cur.indent <= baseIndent) {
          if (peekNextContinuingNumSibling(result, j + 1, baseIndent, lastNumVal) !== -1) {
            endIdx = j;
            lastNonEmptyInside = cur;
            continue;
          }
          // Final `num` step: colon-ending intro line immediately leading into child bullets/letters
          if (/[:：]$/.test(trimmed)) {
            const afterColonIdx = findNextNonBlankNodeIndex(result, j + 1);
            const afterColon = afterColonIdx >= 0 ? result[afterColonIdx] : undefined;
            if (
              afterColon &&
              afterColon.kind === 'line' &&
              afterColon.indent >= baseIndent &&
              (afterColon.style === 'bullet' ||
                afterColon.style === 'alpha_en' ||
                afterColon.style === 'alpha_fa')
            ) {
              endIdx = j;
              lastNonEmptyInside = cur;
              continue;
            }
          }
          // Explanatory prose immediately following an `alpha_fa` / `alpha_en` sub-item
          if (
            (lastNonEmptyInside.style === 'alpha_fa' ||
              lastNonEmptyInside.style === 'alpha_en') &&
            !CLOSING_OUTRO_PROSE_RE.test(trimmed)
          ) {
            endIdx = j;
            lastNonEmptyInside = cur;
            continue;
          }
          // Immediate colon-label explanation directly beneath the final numbered item (no blank gap)
          if (
            lastNonEmptyInside.style === 'num' &&
            result[j - 1] === lastNonEmptyInside &&
            /[:：](?:\*{1,2}|_{1,2})?$/.test(lastNonEmptyInside.text.trim()) &&
            !CLOSING_OUTRO_PROSE_RE.test(trimmed)
          ) {
            endIdx = j;
            lastNonEmptyInside = cur;
            continue;
          }
          break;
        }

        endIdx = j;
        lastNonEmptyInside = cur;
        continue;
      }

      if (cur.indent < baseIndent) break;
      if (cur.style === 'num' && cur.indent === baseIndent) {
        const curNum = parseMarkerIndex('num', cur.marker);
        if (curNum === 1 && lastNumVal >= 1) break;
        lastNumVal = curNum;
        hasAlphaFaFirstInCurrentNum = false;
      } else if (cur.style === 'alpha_fa') {
        const alphaIdx = parseMarkerIndex('alpha_fa', cur.marker);
        if (alphaIdx === 1) {
          hasAlphaFaFirstInCurrentNum = true;
        } else if (
          cur.indent <= baseIndent &&
          !hasAlphaFaFirstInCurrentNum &&
          peekNextContinuingNumSibling(result, j + 1, baseIndent, lastNumVal) === -1
        ) {
          // Do not swallow an orphan `ب.`/`ج.` after a numbered sequence when no `الف.` opened a sub-list inside this item
          break;
        }
      }
      endIdx = j;
      lastNonEmptyInside = cur;
    }

    const numCount = result
      .slice(i, endIdx + 1)
      .filter((n) => n.kind === 'line' && n.style === 'num' && n.indent === baseIndent).length;

    // Indent enclosed children (`bullet`, `alpha_en`, `alpha_fa`, AND intervening/bridging prose)
    // when part of a numbered sequence, colon-led step, or nested `alpha_fa` sub-group starting with `الف.`.
    let hasEnclosedSubContent = false;
    for (let j = i + 1; j <= endIdx; j++) {
      const cur = result[j];
      if (cur.kind !== 'line') continue;
      if (cur.indent > baseIndent) {
        hasEnclosedSubContent = true;
        break;
      }
      if (
        cur.indent === baseIndent &&
        (cur.style === 'bullet' || cur.style === 'alpha_en' || cur.style === 'alpha_fa')
      ) {
        const hasLaterNumSibling = result
          .slice(j + 1, endIdx + 1)
          .some((n) => n.kind === 'line' && n.style === 'num' && n.indent === baseIndent);
        const isFirstFaAlpha =
          cur.style === 'alpha_fa' && parseMarkerIndex('alpha_fa', cur.marker) === 1;
        if (hasLaterNumSibling || isFirstFaAlpha || numCount >= 2) {
          hasEnclosedSubContent = true;
          break;
        }
        // Single `1.` ending in `:` or preceded by a `:` prose bridge before child bullets
        const prevLine = result[j - 1];
        if (
          prevLine &&
          prevLine.kind === 'line' &&
          (prevLine.style === 'num' || prevLine.style === 'normal') &&
          /[:：](?:\*{1,2}|_{1,2})?$/.test(prevLine.text.trim())
        ) {
          hasEnclosedSubContent = true;
          break;
        }
      }
      if (cur.style === 'normal' && cur.indent === baseIndent && cur.text.trim()) {
        if (numCount >= 2) {
          hasEnclosedSubContent = true;
          break;
        }
      }
    }

    if (hasEnclosedSubContent) {
      let seenNum = false;
      let lastChildSub: TextbookDocLineNode | null = null;
      let promotedFlatChildSinceNum = false;
      for (let j = i; j <= endIdx; j++) {
        const cur = result[j];
        if (cur.kind !== 'line') continue;
        if (cur.style === 'num' && cur.indent === baseIndent) {
          seenNum = true;
          lastChildSub = null;
          promotedFlatChildSinceNum = false;
          continue;
        }
        if (!seenNum) continue;

        if (cur.indent > baseIndent) {
          if (promotedFlatChildSinceNum) {
            cur.indent = Math.min(MAX_INDENT, cur.indent + 1);
          }
          if (cur.style === 'bullet' || cur.style === 'alpha_en' || cur.style === 'alpha_fa') {
            lastChildSub = cur;
          } else if (
            cur.style === 'normal' &&
            cur.text.trim() &&
            lastChildSub &&
            (lastChildSub.style === 'alpha_fa' || lastChildSub.style === 'alpha_en')
          ) {
            if (!/[.!?؟؛]$/.test(lastChildSub.text.trim())) {
              cur.indent = Math.min(MAX_INDENT, lastChildSub.indent + 1);
            }
            lastChildSub = null;
          }
          continue;
        }

        if (
          cur.indent === baseIndent &&
          (cur.style === 'bullet' || cur.style === 'alpha_en' || cur.style === 'alpha_fa')
        ) {
          cur.indent = Math.min(MAX_INDENT, baseIndent + 1);
          lastChildSub = cur;
          promotedFlatChildSinceNum = true;
          continue;
        }

        if (cur.style === 'normal' && cur.indent === baseIndent && cur.text.trim()) {
          if (
            lastChildSub &&
            (lastChildSub.style === 'alpha_fa' || lastChildSub.style === 'alpha_en')
          ) {
            cur.indent = !/[.!?؟؛]$/.test(lastChildSub.text.trim())
              ? Math.min(MAX_INDENT, lastChildSub.indent + 1)
              : Math.min(MAX_INDENT, baseIndent + 1);
            lastChildSub = null;
            promotedFlatChildSinceNum = false;
            continue;
          }
          cur.indent = Math.min(MAX_INDENT, baseIndent + 1);
          lastChildSub = null;
          promotedFlatChildSinceNum = false;
        }
      }
    }

    i = endIdx + 1;
  }

  // Never render orphan `ب.`, `ج.`, ... without an active `الف.` starting that indent scope
  const activeAlphaFaScopes = new Set<number>();
  for (let idx = 0; idx < result.length; idx++) {
    const cur = result[idx];
    if (cur.kind !== 'line') continue;
    if (isHeadingStyle(cur.style)) {
      activeAlphaFaScopes.clear();
      continue;
    }
    if (cur.style === 'normal' || cur.style === 'quote') {
      if (!cur.text.trim()) continue;
      if (cur.indent === 0) {
        activeAlphaFaScopes.clear();
      } else {
        for (const k of Array.from(activeAlphaFaScopes)) {
          if (k >= cur.indent) activeAlphaFaScopes.delete(k);
        }
      }
      continue;
    }
    if (cur.style === 'alpha_fa') {
      for (const k of Array.from(activeAlphaFaScopes)) {
        if (k > cur.indent) activeAlphaFaScopes.delete(k);
      }
      const alphaIdx = parseMarkerIndex('alpha_fa', cur.marker);
      if (alphaIdx === 1) {
        activeAlphaFaScopes.add(cur.indent);
      } else if (!activeAlphaFaScopes.has(cur.indent)) {
        cur.style = 'bullet';
        cur.marker = '•';
      }
      continue;
    }
    for (const k of Array.from(activeAlphaFaScopes)) {
      if (k >= cur.indent) activeAlphaFaScopes.delete(k);
    }
  }

  // Persian letters (الف، ب، ج) belong strictly inside numbered items, never standalone at root level
  for (let idx = 0; idx < result.length; idx++) {
    const cur = result[idx];
    if (cur.kind === 'line' && cur.style === 'alpha_fa' && cur.indent === 0) {
      cur.style = 'num';
    }
  }

  return result;
}

/**
 * Converts persisted TextbookConvertedBlock[] into the unified always-editable node list.
 * Keeps adjacent text seamlessly connected without artificial multi-card boundaries.
 */
export function blocksToDocNodes(
  blocks: TextbookConvertedBlock[],
  makeId: () => string
): TextbookDocNode[] {
  const out: TextbookDocNode[] = [];

  for (let i = 0; i < blocks.length; i++) {
    const blk = blocks[i];
    if (blk.type === 'figure') {
      out.push({
        kind: 'figure',
        id: blk.id || makeId(),
        pageNumber: blk.pageNumber ?? 0,
        ...(blk.figureId ? { figureId: blk.figureId } : {}),
        ...(blk.figureCode ? { figureCode: blk.figureCode } : {}),
        ...(blk.caption !== undefined ? { caption: blk.caption } : {}),
        ...(blk.align ? { align: blk.align } : {}),
        ...(blk.widthPct !== undefined ? { widthPct: blk.widthPct } : {}),
        ...(blk.boxId ? { boxId: blk.boxId } : {}),
        ...(blk.boxVariant ? { boxVariant: blk.boxVariant } : {}),
      });
      continue;
    }

    const rawContent = unwrapSoftWrappedMarkdownLines(
      (blk.content || '').replace(/\r\n/g, '\n')
    );
    if (!rawContent.trim() && rawContent.length === 0) continue;

    const rawLines = rawContent.split('\n');
    let start = 0;
    let end = rawLines.length - 1;
    while (start <= end && !rawLines[start].trim()) start++;
    while (end >= start && !rawLines[end].trim()) end--;
    if (start > end) continue;

    let prevWasEmpty = false;
    let activeQuoteVariant: TextbookBoxVariant | undefined = blk.boxVariant;
    const indentTracker = createIndentTracker();

    for (let li = start; li <= end; li++) {
      const lineStr = rawLines[li];
      const isEmpty = !lineStr.trim();
      if (isEmpty) {
        activeQuoteVariant = blk.boxVariant;
        if (prevWasEmpty) continue;
        prevWasEmpty = true;
      } else {
        prevWasEmpty = false;
      }

      const indentOverride = indentTracker.resolve(lineStr);
      const parsed = parseRawLineToDocNode(
        lineStr,
        li === start && out.every((n) => n.id !== blk.id) ? blk.id : makeId(),
        {
          ...(blk.boxId ? { boxId: blk.boxId } : {}),
          ...(blk.boxVariant || activeQuoteVariant
            ? {
                boxVariant:
                  blk.boxVariant ||
                  activeQuoteVariant ||
                  classifyCalloutVariantFromText(rawContent),
              }
            : {}),
          indentOverride,
        }
      );

      if (parsed.style === 'quote') {
        if (parsed.boxVariant && parsed.boxVariant !== 'quote') {
          activeQuoteVariant = parsed.boxVariant;
        } else if (activeQuoteVariant) {
          parsed.boxVariant = activeQuoteVariant;
        } else {
          const inferred = classifyCalloutVariantFromText(parsed.text);
          if (inferred !== 'quote') {
            activeQuoteVariant = inferred;
            parsed.boxVariant = inferred;
          }
        }
        // Drop bare `[!GOAL]` header line that had no inline body text (variant propagates to following lines)
        if (!parsed.text.trim() && parsed.boxVariant && parsed.boxVariant !== 'quote') {
          continue;
        }
      } else {
        activeQuoteVariant = blk.boxVariant;
      }

      out.push(parsed);
    }
  }

  return recomputeListMarkers(inferNestedListHierarchy(out));
}

/**
 * Converts the unified always-editable node list back into canonical TextbookConvertedBlock[]
 * for persistence (local storage / Firestore) and Chat AI context memory.
 * Coalesces contiguous text lines between figures into a single text block to minimize block count.
 */
export function docNodesToBlocks(
  nodes: TextbookDocNode[],
  makeId: () => string
): TextbookConvertedBlock[] {
  const blocks: TextbookConvertedBlock[] = [];
  let pendingLines: TextbookDocLineNode[] = [];
  let pendingBoxKey = '';

  const flushLines = () => {
    if (pendingLines.length === 0) return;
    let start = 0;
    let end = pendingLines.length - 1;
    while (start <= end && pendingLines[start].style === 'normal' && !pendingLines[start].text.trim()) {
      start++;
    }
    while (end >= start && pendingLines[end].style === 'normal' && !pendingLines[end].text.trim()) {
      end--;
    }
    if (start <= end) {
      const slice = pendingLines.slice(start, end + 1);
      const mdLines = slice.map((line, idx) => {
        const md = serializeDocLineToMarkdown(line);
        const prev = idx > 0 ? slice[idx - 1] : null;
        const startsVariantCallout =
          line.style === 'quote' &&
          line.boxVariant &&
          line.boxVariant !== 'quote' &&
          (!prev || prev.style !== 'quote' || prev.boxVariant !== line.boxVariant);
        if (startsVariantCallout && md.trimStart().startsWith('>')) {
          return md.replace(
            /^(\s*>\s?)/,
            `$1[!${line.boxVariant!.toUpperCase()}] `
          );
        }
        return md;
      });
      const joined = mdLines.join('\n');
      const boxId = slice[0].boxId;
      const boxVariant = slice[0].boxVariant;
      blocks.push({
        id: slice[0].id || makeId(),
        type: 'text',
        pageNumber: 0,
        content: joined,
        ...(boxId ? { boxId } : {}),
        ...(boxVariant ? { boxVariant } : {}),
      });
    }
    pendingLines = [];
    pendingBoxKey = '';
  };

  for (const node of nodes) {
    if (node.kind === 'figure') {
      flushLines();
      blocks.push({
        id: node.id || makeId(),
        type: 'figure',
        pageNumber: node.pageNumber ?? 0,
        ...(node.figureId ? { figureId: node.figureId } : {}),
        ...(node.figureCode ? { figureCode: node.figureCode } : {}),
        ...(node.caption !== undefined ? { caption: node.caption } : {}),
        ...(node.align ? { align: node.align } : {}),
        ...(node.widthPct !== undefined ? { widthPct: node.widthPct } : {}),
        ...(node.boxId ? { boxId: node.boxId } : {}),
        ...(node.boxVariant ? { boxVariant: node.boxVariant } : {}),
      });
      continue;
    }

    const nodeBoxKey = node.boxId || '';
    if (pendingLines.length > 0 && pendingBoxKey !== nodeBoxKey) {
      flushLines();
    }
    pendingBoxKey = nodeBoxKey;
    pendingLines.push(node);
  }

  flushLines();
  return blocks;
}

/**
 * Ensures there is at least one editable line node in an empty document.
 */
export function ensureEditableDocNodes(
  nodes: TextbookDocNode[],
  makeId: () => string
): TextbookDocNode[] {
  if (nodes.some((n) => n.kind === 'line')) {
    return nodes;
  }
  return [
    ...nodes,
    {
      kind: 'line',
      id: makeId(),
      style: 'normal',
      indent: 0,
      text: '',
    },
  ];
}

/**
 * Helper to find previous / next line index in `nodes`.
 */
export function findAdjacentLineIndex(
  nodes: TextbookDocNode[],
  fromIdx: number,
  direction: -1 | 1
): number {
  for (let i = fromIdx + direction; i >= 0 && i < nodes.length; i += direction) {
    if (nodes[i].kind === 'line') return i;
  }
  return -1;
}

/**
 * Serializes either the selected range (if non-collapsed) or the whole selection
 * to clean connected plain text (preserving headings & list prefixes for Ctrl+C).
 */
export function serializeDocRangeToPlainText(
  nodes: TextbookDocNode[],
  sel?: TextbookDocSelection
): string {
  if (!sel) {
    return nodes
      .map((n) =>
        n.kind === 'line'
          ? serializeDocPlainCopyLine(n)
          : n.caption
            ? `[Image: ${n.caption}]`
            : ''
      )
      .filter((line, idx, arr) => {
        if (line !== '') return true;
        return idx > 0 && idx < arr.length - 1;
      })
      .join('\n');
  }

  const ordered = normalizeOrderedSelection(sel);
  const parts: string[] = [];

  for (let i = ordered.startLineIdx; i <= ordered.endLineIdx && i < nodes.length; i++) {
    const node = nodes[i];
    if (node.kind !== 'line') continue;

    const fullText = node.text;
    const sliceStart = i === ordered.startLineIdx ? Math.min(ordered.startOffset, fullText.length) : 0;
    const sliceEnd = i === ordered.endLineIdx ? Math.min(ordered.endOffset, fullText.length) : fullText.length;

    if (ordered.startLineIdx === ordered.endLineIdx) {
      parts.push(fullText.slice(sliceStart, sliceEnd));
    } else if (i === ordered.startLineIdx && sliceStart > 0) {
      parts.push(fullText.slice(sliceStart, sliceEnd));
    } else {
      const slicedLine: TextbookDocLineNode = {
        ...node,
        text: fullText.slice(sliceStart, sliceEnd),
      };
      parts.push(serializeDocPlainCopyLine(slicedLine));
    }
  }

  return parts.join('\n');
}

function serializeDocPlainCopyLine(line: TextbookDocLineNode): string {
  const pad = line.indent > 0 ? '    '.repeat(line.indent) : '';
  if (line.style === 'normal' && isMarkdownTableSeparatorLine(line.text)) {
    return '';
  }
  if (line.style === 'normal' && isPipeTableRowCandidate(line.text)) {
    return `${pad}${splitMarkdownTableRow(line.text).join('\t')}`;
  }
  switch (line.style) {
    case 'num':
      return `${pad}${line.marker || '1.'} ${line.text}`;
    case 'alpha_en':
      return `${pad}${line.marker || 'a.'} ${line.text}`;
    case 'alpha_fa':
      return `${pad}${line.marker || 'الف.'} ${line.text}`;
    case 'bullet':
      return `${pad}- ${line.text}`;
    default:
      return `${pad}${line.text}`;
  }
}

export interface DocEditResult {
  nodes: TextbookDocNode[];
  selection: TextbookDocSelection;
}

/**
 * Deletes whatever range is selected between (startLineIdx, startOffset) and (endLineIdx, endOffset),
 * merging the first and last line cleanly while preserving any inline figures outside the text merge.
 */
export function deleteDocSelection(
  nodes: TextbookDocNode[],
  sel: TextbookDocSelection,
  makeId: () => string
): DocEditResult {
  const ordered = normalizeOrderedSelection(sel);
  const startNode = nodes[ordered.startLineIdx];
  const endNode = nodes[ordered.endLineIdx];

  if (!startNode || startNode.kind !== 'line' || !endNode || endNode.kind !== 'line') {
    return { nodes, selection: ordered };
  }

  const safeStartOffset = Math.max(0, Math.min(startNode.text.length, ordered.startOffset));
  const safeEndOffset = Math.max(0, Math.min(endNode.text.length, ordered.endOffset));

  if (ordered.startLineIdx === ordered.endLineIdx && safeStartOffset === safeEndOffset) {
    return {
      nodes,
      selection: {
        startLineIdx: ordered.startLineIdx,
        startOffset: safeStartOffset,
        endLineIdx: ordered.startLineIdx,
        endOffset: safeStartOffset,
      },
    };
  }

  const before = startNode.text.slice(0, safeStartOffset);
  const after = endNode.text.slice(safeEndOffset);
  const beforeBold = sliceBoldRanges(startNode.boldRanges, 0, safeStartOffset);
  const afterBold = sliceBoldRanges(endNode.boldRanges, safeEndOffset, endNode.text.length);
  const mergedBold = concatBoldRanges(beforeBold, before.length, afterBold, after.length);

  const wipingToEmpty =
    before === '' && after === '' && ordered.startLineIdx !== ordered.endLineIdx;
  const mergedLine: TextbookDocLineNode = {
    ...startNode,
    style: wipingToEmpty
      ? 'normal'
      : safeStartOffset === 0 &&
          ordered.startLineIdx !== ordered.endLineIdx &&
          before === '' &&
          after !== ''
        ? endNode.style
        : startNode.style,
    indent: wipingToEmpty ? 0 : startNode.indent,
    marker: wipingToEmpty ? undefined : startNode.marker,
    text: `${before}${after}`,
    boldRanges: mergedBold,
  };

  // Preserve any figure nodes strictly between startLineIdx and endLineIdx?
  // When user Ctrl+A -> Delete or drags across a range including figures, remove only lines OR clear text?
  // Actually if startLineIdx..endLineIdx spans across figures via Ctrl+A, user wants text cleared cleanly;
  // keep standalone figures intact ONLY if selection didn't intend to wipe everything? Wait: if they dragged/Ctrl+A + Delete, removing text lines cleanly and ensuring >=1 empty line is clean. Wait: preserve figures unless whole doc empty? Better: keep figures untouched outside selected text, and even inside range, wait - if user selects text around a figure and hits Delete, keeping the figure untouched unless they explicitly delete the figure avoids accidental loss of scanned textbook diagrams!
  const preservedFiguresBetween = nodes
    .slice(ordered.startLineIdx + 1, ordered.endLineIdx)
    .filter((n): n is TextbookDocFigureNode => n.kind === 'figure');

  const nextNodesRaw = [
    ...nodes.slice(0, ordered.startLineIdx),
    mergedLine,
    ...preservedFiguresBetween,
    ...nodes.slice(ordered.endLineIdx + 1),
  ];

  const finalNodes = recomputeListMarkers(ensureEditableDocNodes(nextNodesRaw, makeId));
  const lineIdx = Math.max(
    0,
    finalNodes.findIndex((n) => n.id === mergedLine.id)
  );
  return {
    nodes: finalNodes,
    selection: {
      startLineIdx: lineIdx,
      startOffset: before.length,
      endLineIdx: lineIdx,
      endOffset: before.length,
    },
  };
}

/**
 * Handles Enter inside the unified document:
 * - Deletes any non-collapsed selection first
 * - On an empty list item (`1.`, `a.`, `الف.`, `-`): exits/unindents cleanly (double-Enter behavior)
 * - On a populated list item: creates the next auto-incremented sibling item (`2.`, `b.`, `ب.`, `•`)
 * - On a heading (`h1`..`h4`): inserts a `normal` line below with the trailing text
 * - On normal/quote text: splits cleanly to the next connected line
 */
export function applyDocEnter(
  nodes: TextbookDocNode[],
  sel: TextbookDocSelection,
  makeId: () => string,
  shiftKey = false
): DocEditResult {
  const cleared = deleteDocSelection(nodes, sel, makeId);
  const curNodes = [...cleared.nodes];
  const lineIdx = cleared.selection.startLineIdx;
  const offset = cleared.selection.startOffset;
  const line = curNodes[lineIdx];

  if (!line || line.kind !== 'line') {
    return cleared;
  }

  const before = line.text.slice(0, offset);
  const after = line.text.slice(offset);

  // Double-Enter exit on empty list or empty quote line
  if ((isListStyle(line.style) || line.style === 'quote') && line.text.trim() === '' && !shiftKey) {
    if (line.indent > 0) {
      curNodes[lineIdx] = { ...line, indent: line.indent - 1 };
    } else {
      curNodes[lineIdx] = {
        ...line,
        style: 'normal',
        indent: 0,
        marker: undefined,
      };
    }
    const recomputed = recomputeListMarkers(curNodes);
    return {
      nodes: recomputed,
      selection: {
        startLineIdx: lineIdx,
        startOffset: 0,
        endLineIdx: lineIdx,
        endOffset: 0,
      },
    };
  }

  const updatedCurrent: TextbookDocLineNode = {
    ...line,
    text: before,
    boldRanges: sliceBoldRanges(line.boldRanges, 0, offset),
  };

  let nextStyle: TextbookDocLineStyle = 'normal';
  let nextIndent = line.indent;
  let nextMarker: string | undefined = undefined;

  if (!shiftKey) {
    if (isListStyle(line.style)) {
      nextStyle = line.style;
      nextMarker = incrementListMarker(
        line.style as 'num' | 'alpha_en' | 'alpha_fa' | 'bullet',
        line.marker
      );
    } else if (line.style === 'quote') {
      nextStyle = 'quote';
    } else if (isHeadingStyle(line.style)) {
      nextStyle = 'normal';
      nextIndent = 0;
    }
  } else if (isHeadingStyle(line.style)) {
    nextStyle = 'normal';
    nextIndent = 0;
  }

  const afterBold = sliceBoldRanges(line.boldRanges, offset, line.text.length);
  const newLine: TextbookDocLineNode = {
    kind: 'line',
    id: makeId(),
    style: nextStyle,
    indent: nextIndent,
    ...(nextMarker ? { marker: nextMarker } : {}),
    text: after,
    ...(afterBold ? { boldRanges: afterBold } : {}),
    ...(line.boxId ? { boxId: line.boxId } : {}),
    ...(nextStyle === 'quote' && line.boxVariant ? { boxVariant: line.boxVariant } : {}),
  };

  curNodes.splice(lineIdx, 1, updatedCurrent, newLine);
  const recomputed = recomputeListMarkers(curNodes);
  const newIdx = recomputed.findIndex((n) => n.id === newLine.id);

  return {
    nodes: recomputed,
    selection: {
      startLineIdx: newIdx,
      startOffset: 0,
      endLineIdx: newIdx,
      endOffset: 0,
    },
  };
}

/**
 * Handles Backspace when selection is multi-line OR caret is at offset 0 of a line.
 * Returns `null` if caret is mid-line and should fall back to native character deletion.
 */
export function applyDocBackspace(
  nodes: TextbookDocNode[],
  sel: TextbookDocSelection,
  makeId: () => string
): DocEditResult | null {
  const ordered = normalizeOrderedSelection(sel);
  const isCollapsed =
    ordered.startLineIdx === ordered.endLineIdx &&
    ordered.startOffset === ordered.endOffset;

  if (!isCollapsed) {
    if (ordered.startLineIdx === ordered.endLineIdx) {
      return null; // Let native single-line range backspace handle it smoothly
    }
    return deleteDocSelection(nodes, ordered, makeId);
  }

  const lineIdx = ordered.startLineIdx;
  if (ordered.startOffset > 0) {
    return null; // Mid-line: let native browser delete character
  }

  const line = nodes[lineIdx];
  if (!line || line.kind !== 'line') return null;

  // At offset 0 of a formatted/indented line: first unformat/outdent cleanly!
  if (isListStyle(line.style) || isHeadingStyle(line.style) || line.style === 'quote') {
    const nextNodes = [...nodes];
    nextNodes[lineIdx] = {
      ...line,
      style: 'normal',
      marker: undefined,
    };
    const recomputed = recomputeListMarkers(nextNodes);
    return {
      nodes: recomputed,
      selection: {
        startLineIdx: lineIdx,
        startOffset: 0,
        endLineIdx: lineIdx,
        endOffset: 0,
      },
    };
  }

  if (line.indent > 0) {
    const nextNodes = [...nodes];
    nextNodes[lineIdx] = {
      ...line,
      indent: line.indent - 1,
    };
    const recomputed = recomputeListMarkers(nextNodes);
    return {
      nodes: recomputed,
      selection: {
        startLineIdx: lineIdx,
        startOffset: 0,
        endLineIdx: lineIdx,
        endOffset: 0,
      },
    };
  }

  // Merge with previous line node
  const prevLineIdx = findAdjacentLineIndex(nodes, lineIdx, -1);
  if (prevLineIdx === -1) {
    return {
      nodes,
      selection: ordered,
    };
  }

  const prevLine = nodes[prevLineIdx] as TextbookDocLineNode;
  const joinOffset = prevLine.text.length;
  const mergedLine: TextbookDocLineNode = {
    ...prevLine,
    text: `${prevLine.text}${line.text}`,
    boldRanges: concatBoldRanges(
      prevLine.boldRanges,
      prevLine.text.length,
      line.boldRanges,
      line.text.length
    ),
  };

  const nextNodesRaw = [
    ...nodes.slice(0, prevLineIdx),
    mergedLine,
    ...nodes.slice(prevLineIdx + 1, lineIdx),
    ...nodes.slice(lineIdx + 1),
  ];
  const recomputed = recomputeListMarkers(nextNodesRaw);
  const mergedIdx = Math.max(0, recomputed.findIndex((n) => n.id === mergedLine.id));

  return {
    nodes: recomputed,
    selection: {
      startLineIdx: mergedIdx,
      startOffset: joinOffset,
      endLineIdx: mergedIdx,
      endOffset: joinOffset,
    },
  };
}

/**
 * Handles Delete key when range spans multiple lines or caret is at the end of a line.
 * Returns `null` when inside a single line so native Delete runs without React jitter.
 */
export function applyDocForwardDelete(
  nodes: TextbookDocNode[],
  sel: TextbookDocSelection,
  makeId: () => string
): DocEditResult | null {
  const ordered = normalizeOrderedSelection(sel);
  const isCollapsed =
    ordered.startLineIdx === ordered.endLineIdx &&
    ordered.startOffset === ordered.endOffset;

  if (!isCollapsed) {
    if (ordered.startLineIdx === ordered.endLineIdx) return null;
    return deleteDocSelection(nodes, ordered, makeId);
  }

  const line = nodes[ordered.startLineIdx];
  if (!line || line.kind !== 'line') return null;
  if (ordered.startOffset < line.text.length) return null;

  const nextLineIdx = findAdjacentLineIndex(nodes, ordered.startLineIdx, 1);
  if (nextLineIdx === -1) return { nodes, selection: ordered };

  const nextLine = nodes[nextLineIdx] as TextbookDocLineNode;
  const mergedLine: TextbookDocLineNode = {
    ...line,
    text: `${line.text}${nextLine.text}`,
    boldRanges: concatBoldRanges(
      line.boldRanges,
      line.text.length,
      nextLine.boldRanges,
      nextLine.text.length
    ),
  };
  const nextNodesRaw = [
    ...nodes.slice(0, ordered.startLineIdx),
    mergedLine,
    ...nodes.slice(ordered.startLineIdx + 1, nextLineIdx),
    ...nodes.slice(nextLineIdx + 1),
  ];
  const recomputed = recomputeListMarkers(nextNodesRaw);
  const mergedIdx = Math.max(0, recomputed.findIndex((n) => n.id === mergedLine.id));

  return {
    nodes: recomputed,
    selection: {
      startLineIdx: mergedIdx,
      startOffset: ordered.startOffset,
      endLineIdx: mergedIdx,
      endOffset: ordered.startOffset,
    },
  };
}

/**
 * Handles Tab / Shift+Tab indentation across one or more selected lines.
 */
export function applyDocTab(
  nodes: TextbookDocNode[],
  sel: TextbookDocSelection,
  shiftKey: boolean
): DocEditResult {
  const ordered = normalizeOrderedSelection(sel);
  const nextNodes = nodes.map((node, idx) => {
    if (node.kind !== 'line') return node;
    if (idx < ordered.startLineIdx || idx > ordered.endLineIdx) return node;
    if (isHeadingStyle(node.style)) return node;
    const nextIndent = shiftKey
      ? Math.max(0, node.indent - 1)
      : Math.min(MAX_INDENT, node.indent + 1);
    return nextIndent === node.indent ? node : { ...node, indent: nextIndent };
  });

  return {
    nodes: recomputeListMarkers(nextNodes),
    selection: ordered,
  };
}

/**
 * Inserts pasted multi-line text cleanly as connected normal lines (not fragmented boxes),
 * splitting at \n and recognizing Markdown prefixes cleanly without breaking prose lines.
 */
export function insertPastedTextIntoDoc(
  nodes: TextbookDocNode[],
  sel: TextbookDocSelection,
  rawPlainText: string,
  makeId: () => string
): DocEditResult {
  const normalized = unwrapSoftWrappedMarkdownLines(
    rawPlainText.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  );
  const cleared = deleteDocSelection(nodes, sel, makeId);
  const curNodes = [...cleared.nodes];
  const lineIdx = cleared.selection.startLineIdx;
  const offset = cleared.selection.startOffset;
  const targetLine = curNodes[lineIdx];

  if (!targetLine || targetLine.kind !== 'line') {
    return cleared;
  }

  const rawLines = normalized.split('\n');
  if (rawLines.length === 1) {
    const pastedStr = rawLines[0];
    const before = targetLine.text.slice(0, offset);
    const after = targetLine.text.slice(offset);
    const beforeBold = sliceBoldRanges(targetLine.boldRanges, 0, offset);
    const afterBold = sliceBoldRanges(targetLine.boldRanges, offset, targetLine.text.length);
    const parsedSingle = parseInlineFormattingForDocNode(pastedStr);
    // If pasting onto an empty normal line and pasted text carries a markdown heading/list prefix, parse it cleanly
    if (targetLine.style === 'normal' && targetLine.text === '' && pastedStr.trim()) {
      const parsed = parseRawLineToDocNode(pastedStr, targetLine.id, {
        boxId: targetLine.boxId,
        boxVariant: targetLine.boxVariant,
      });
      curNodes[lineIdx] = parsed;
      const recomputed = recomputeListMarkers(inferNestedListHierarchy(curNodes));
      return {
        nodes: recomputed,
        selection: {
          startLineIdx: lineIdx,
          startOffset: parsed.text.length,
          endLineIdx: lineIdx,
          endOffset: parsed.text.length,
        },
      };
    }
    const mergedFirstBold = concatBoldRanges(
      beforeBold,
      before.length,
      parsedSingle.boldRanges,
      parsedSingle.text.length
    );
    const fullBold = concatBoldRanges(
      mergedFirstBold,
      before.length + parsedSingle.text.length,
      afterBold,
      after.length
    );
    curNodes[lineIdx] = {
      ...targetLine,
      text: `${before}${parsedSingle.text}${after}`,
      boldRanges: fullBold,
    };
    const nextOffset = before.length + parsedSingle.text.length;
    return {
      nodes: curNodes,
      selection: {
        startLineIdx: lineIdx,
        startOffset: nextOffset,
        endLineIdx: lineIdx,
        endOffset: nextOffset,
      },
    };
  }

  const before = targetLine.text.slice(0, offset);
  const after = targetLine.text.slice(offset);
  const beforeBold = sliceBoldRanges(targetLine.boldRanges, 0, offset);
  const afterBold = sliceBoldRanges(targetLine.boldRanges, offset, targetLine.text.length);

  // Filter excessive runs of multiple blank lines down to at most one blank line
  const cleanedRawLines: string[] = [];
  let prevBlank = false;
  for (let i = 0; i < rawLines.length; i++) {
    const isBlank = !rawLines[i].trim();
    if (isBlank) {
      if (i === 0 || i === rawLines.length - 1 || prevBlank) continue;
      prevBlank = true;
      cleanedRawLines.push('');
    } else {
      prevBlank = false;
      cleanedRawLines.push(rawLines[i]);
    }
  }

  if (cleanedRawLines.length === 0) {
    return cleared;
  }

  const insertedNodes: TextbookDocLineNode[] = [];
  const indentTracker = createIndentTracker();
  let activeQuoteVariant: TextbookBoxVariant | undefined = targetLine.boxVariant;

  for (let i = 0; i < cleanedRawLines.length; i++) {
    const rawLineStr = cleanedRawLines[i];
    if (!rawLineStr.trim()) {
      activeQuoteVariant = targetLine.boxVariant;
    }

    if (i === 0) {
      if (before === '' && targetLine.style === 'normal') {
        const indentOverride = indentTracker.resolve(rawLineStr);
        const parsed = parseRawLineToDocNode(rawLineStr, targetLine.id, {
          boxId: targetLine.boxId,
          boxVariant: targetLine.boxVariant,
          indentOverride,
        });
        if (parsed.style === 'quote') {
          if (parsed.boxVariant && parsed.boxVariant !== 'quote') {
            activeQuoteVariant = parsed.boxVariant;
          } else if (activeQuoteVariant) {
            parsed.boxVariant = activeQuoteVariant;
          } else {
            const inferred = classifyCalloutVariantFromText(parsed.text);
            if (inferred !== 'quote') {
              activeQuoteVariant = inferred;
              parsed.boxVariant = inferred;
            }
          }
          if (!parsed.text.trim() && parsed.boxVariant && parsed.boxVariant !== 'quote' && cleanedRawLines.length > 1) {
            continue;
          }
        } else {
          activeQuoteVariant = targetLine.boxVariant;
        }
        insertedNodes.push(parsed);
      } else {
        const parsedInlineFirst = parseInlineFormattingForDocNode(rawLineStr);
        if (targetLine.style === 'quote' && targetLine.boxVariant && targetLine.boxVariant !== 'quote') {
          activeQuoteVariant = targetLine.boxVariant;
        }
        insertedNodes.push({
          ...targetLine,
          text: `${before}${parsedInlineFirst.text}`,
          boldRanges: concatBoldRanges(
            beforeBold,
            before.length,
            parsedInlineFirst.boldRanges,
            parsedInlineFirst.text.length
          ),
        });
      }
    } else if (i === cleanedRawLines.length - 1) {
      const indentOverride = indentTracker.resolve(rawLineStr);
      const parsedLast = parseRawLineToDocNode(rawLineStr, makeId(), {
        boxId: targetLine.boxId,
        boxVariant: targetLine.boxVariant,
        indentOverride,
      });
      if (parsedLast.style === 'quote') {
        if (parsedLast.boxVariant && parsedLast.boxVariant !== 'quote') {
          activeQuoteVariant = parsedLast.boxVariant;
        } else if (activeQuoteVariant) {
          parsedLast.boxVariant = activeQuoteVariant;
        } else {
          const inferred = classifyCalloutVariantFromText(parsedLast.text);
          if (inferred !== 'quote') {
            activeQuoteVariant = inferred;
            parsedLast.boxVariant = inferred;
          }
        }
      }
      insertedNodes.push({
        ...parsedLast,
        text: `${parsedLast.text}${after}`,
        boldRanges: concatBoldRanges(
          parsedLast.boldRanges,
          parsedLast.text.length,
          afterBold,
          after.length
        ),
      });
    } else {
      const indentOverride = indentTracker.resolve(rawLineStr);
      const parsedMid = parseRawLineToDocNode(rawLineStr, makeId(), {
        boxId: targetLine.boxId,
        boxVariant: targetLine.boxVariant,
        indentOverride,
      });
      if (parsedMid.style === 'quote') {
        if (parsedMid.boxVariant && parsedMid.boxVariant !== 'quote') {
          activeQuoteVariant = parsedMid.boxVariant;
        } else if (activeQuoteVariant) {
          parsedMid.boxVariant = activeQuoteVariant;
        } else {
          const inferred = classifyCalloutVariantFromText(parsedMid.text);
          if (inferred !== 'quote') {
            activeQuoteVariant = inferred;
            parsedMid.boxVariant = inferred;
          }
        }
        if (!parsedMid.text.trim() && parsedMid.boxVariant && parsedMid.boxVariant !== 'quote') {
          continue;
        }
      } else {
        activeQuoteVariant = targetLine.boxVariant;
      }
      insertedNodes.push(parsedMid);
    }
  }

  const lastInserted = insertedNodes[insertedNodes.length - 1];
  const caretEndOffset = Math.max(0, lastInserted.text.length - after.length);

  curNodes.splice(lineIdx, 1, ...insertedNodes);
  const recomputed = recomputeListMarkers(inferNestedListHierarchy(curNodes));
  const finalLastIdx = Math.max(0, recomputed.findIndex((n) => n.id === lastInserted.id));

  return {
    nodes: recomputed,
    selection: {
      startLineIdx: finalLastIdx,
      startOffset: caretEndOffset,
      endLineIdx: finalLastIdx,
      endOffset: caretEndOffset,
    },
  };
}

/**
 * Applies a right-click context menu formatting, unformatting, indentation, or deletion action.
 * Supports:
 * - Multi-line selection (applies formatting across all selected lines + auto-sequences lists)
 * - Partial phrase selection inside a long normal line (splits out that phrase cleanly into its own formatted line!)
 * - Toggling/clearing back to 'normal' ("Normal text") cleanly
 * - Deleting a selected range or single line
 */
export function applyDocFormatCommand(
  nodes: TextbookDocNode[],
  sel: TextbookDocSelection,
  command: TextbookDocFormatCommand,
  makeId: () => string
): DocEditResult {
  const ordered = normalizeOrderedSelection(sel);

  if (command === 'delete') {
    const isCollapsed =
      ordered.startLineIdx === ordered.endLineIdx &&
      ordered.startOffset === ordered.endOffset;
    if (!isCollapsed) {
      return deleteDocSelection(nodes, ordered, makeId);
    }
    const target = nodes[ordered.startLineIdx];
    if (!target || target.kind !== 'line') return { nodes, selection: ordered };
    const remaining = [
      ...nodes.slice(0, ordered.startLineIdx),
      ...nodes.slice(ordered.startLineIdx + 1),
    ];
    const finalNodes = recomputeListMarkers(ensureEditableDocNodes(remaining, makeId));
    const nextIdx = Math.min(
      Math.max(0, ordered.startLineIdx),
      Math.max(0, finalNodes.length - 1)
    );
    return {
      nodes: finalNodes,
      selection: {
        startLineIdx: nextIdx,
        startOffset: 0,
        endLineIdx: nextIdx,
        endOffset: 0,
      },
    };
  }

  if (command === 'indent') {
    return applyDocTab(nodes, ordered, false);
  }
  if (command === 'outdent') {
    return applyDocTab(nodes, ordered, true);
  }

  // Partial substring selection within a single normal prose line -> split selected slice out cleanly!
  if (
    command !== 'normal' &&
    ordered.startLineIdx === ordered.endLineIdx &&
    ordered.startOffset < ordered.endOffset
  ) {
    const line = nodes[ordered.startLineIdx];
    if (line && line.kind === 'line' && line.style === 'normal') {
      const trimmedEnd = line.text.trimEnd().length;
      const isPartialSlice =
        ordered.startOffset > 0 || ordered.endOffset < trimmedEnd;
      if (isPartialSlice) {
        const beforeRaw = line.text.slice(0, ordered.startOffset);
        const beforeText = beforeRaw.trimEnd();
        const selRaw = line.text.slice(ordered.startOffset, ordered.endOffset);
        const selLeadTrim = selRaw.length - selRaw.trimStart().length;
        const selTrailTrim = selRaw.length - selRaw.trimEnd().length;
        const selectedText = selRaw.trim();
        const afterRaw = line.text.slice(ordered.endOffset);
        const afterLeadTrim = afterRaw.length - afterRaw.trimStart().length;
        const afterText = afterRaw.trimStart();

        if (selectedText) {
          const replacement: TextbookDocLineNode[] = [];
          if (beforeText) {
            const beforeBold = sliceBoldRanges(line.boldRanges, 0, beforeText.length);
            replacement.push({
              ...line,
              text: beforeText,
              boldRanges: beforeBold,
            });
          }
          const formattedId = beforeText ? makeId() : line.id;
          const formattedBold = sliceBoldRanges(
            line.boldRanges,
            ordered.startOffset + selLeadTrim,
            ordered.endOffset - selTrailTrim
          );
          const formattedNode: TextbookDocLineNode = {
            kind: 'line',
            id: formattedId,
            style: command,
            indent: isHeadingStyle(command) ? 0 : line.indent,
            ...(isListStyle(command)
              ? {
                  marker: formatMarkerFromIndex(
                    command as 'num' | 'alpha_en' | 'alpha_fa' | 'bullet',
                    1
                  ),
                }
              : {}),
            text: selectedText,
            ...(formattedBold ? { boldRanges: formattedBold } : {}),
            ...(line.boxId ? { boxId: line.boxId } : {}),
            ...(line.boxVariant ? { boxVariant: line.boxVariant } : {}),
          };
          replacement.push(formattedNode);
          if (afterText) {
            const afterBold = sliceBoldRanges(
              line.boldRanges,
              ordered.endOffset + afterLeadTrim,
              line.text.length
            );
            replacement.push({
              kind: 'line',
              id: makeId(),
              style: 'normal',
              indent: line.indent,
              text: afterText,
              ...(afterBold ? { boldRanges: afterBold } : {}),
              ...(line.boxId ? { boxId: line.boxId } : {}),
              ...(line.boxVariant ? { boxVariant: line.boxVariant } : {}),
            });
          }

          const nextRaw = [
            ...nodes.slice(0, ordered.startLineIdx),
            ...replacement,
            ...nodes.slice(ordered.startLineIdx + 1),
          ];
          const recomputed = recomputeListMarkers(nextRaw);
          const formattedIdx = Math.max(
            0,
            recomputed.findIndex((n) => n.id === formattedId)
          );
          return {
            nodes: recomputed,
            selection: {
              startLineIdx: formattedIdx,
              startOffset: 0,
              endLineIdx: formattedIdx,
              endOffset: formattedNode.text.length,
            },
          };
        }
      }
    }
  }

  // Whole-line(s) formatting
  let seqIndex = 1;
  const nextNodes = nodes.map((node, idx) => {
    if (node.kind !== 'line') return node;
    if (idx < ordered.startLineIdx || idx > ordered.endLineIdx) return node;

    if (command === 'normal') {
      return {
        ...node,
        style: 'normal' as const,
        indent: 0,
        marker: undefined,
        boxVariant: undefined,
        boxId: undefined,
      };
    }

    if (isHeadingStyle(command)) {
      return {
        ...node,
        style: command,
        indent: 0,
        marker: undefined,
      };
    }

    if (command === 'quote') {
      return {
        ...node,
        style: 'quote' as const,
        marker: undefined,
      };
    }

    // List styles: assign sequential marker starting from seqIndex (recomputeListMarkers refines against siblings)
    const marker = formatMarkerFromIndex(
      command as 'num' | 'alpha_en' | 'alpha_fa' | 'bullet',
      seqIndex++
    );
    return {
      ...node,
      style: command,
      marker,
    };
  });

  const recomputed = recomputeListMarkers(nextNodes);
  return {
    nodes: recomputed,
    selection: ordered,
  };
}

export interface DocTableCell {
  text: string;
  boldRanges?: Array<[number, number]>;
}

export function extractDocTableRowCells(node: TextbookDocLineNode): DocTableCell[] {
  const rawMd = serializeBoldTextToMarkdown(node.text, node.boldRanges);
  return splitMarkdownTableRow(rawMd).map((cellMd) => {
    const parsed = parseInlineFormattingForDocNode(cellMd);
    return {
      text: parsed.text,
      ...(parsed.boldRanges ? { boldRanges: parsed.boldRanges } : {}),
    };
  });
}

export function serializeTableRowCellsToLineFields(
  cells: DocTableCell[]
): { text: string; boldRanges?: Array<[number, number]> } {
  const mdCells = cells.map((c) =>
    serializeBoldTextToMarkdown(c.text.replace(/\|/g, '\\|'), c.boldRanges)
  );
  const rawLine = `| ${mdCells.join(' | ')} |`;
  const parsed = parseInlineFormattingForDocNode(rawLine);
  return {
    text: parsed.text,
    ...(parsed.boldRanges ? { boldRanges: parsed.boldRanges } : {}),
  };
}

/**
 * Recursive visual hierarchy tree builder for the unified document:
 * - Headings nest all subsequent lower headings, lists, and prose under their curved-box downward rail
 * - Lists / lines with deeper indentation (`indent > parentIndent`) nest underneath their parent item
 *   so parent number `1.` grows its own matching 2px downward rail enclosing nested sub-categories (`a.`, `b.`, `الف.`, `-`).
 * - Markdown tables (`| Header | ... |`, separator, rows) group into interactive formatted tables.
 * - Fenced or ASCII/Unicode diagrams group into monospace diagram cards.
 */
export type DocVisualTreeNode =
  | {
      kind: 'group';
      parent: TextbookDocLineNode;
      parentIndex: number;
      depth: number;
      tier: HierarchyTierTheme;
      children: DocVisualTreeNode[];
    }
  | {
      kind: 'callout';
      id: string;
      depth: number;
      boxVariant: TextbookBoxVariant;
      lines: Array<{
        node: TextbookDocLineNode;
        nodeIndex: number;
        tier: HierarchyTierTheme;
      }>;
    }
  | {
      kind: 'table';
      id: string;
      depth: number;
      tier: HierarchyTierTheme;
      headers: DocTableCell[];
      alignments: Array<'start' | 'center' | 'right'>;
      rows: Array<{
        node: TextbookDocLineNode;
        nodeIndex: number;
        cells: DocTableCell[];
      }>;
      headerNode: TextbookDocLineNode;
      headerNodeIndex: number;
      separatorNode: TextbookDocLineNode;
      separatorNodeIndex: number;
    }
  | {
      kind: 'diagram';
      id: string;
      depth: number;
      label: string;
      content: string;
      sourceNodes: Array<{
        node: TextbookDocLineNode;
        nodeIndex: number;
      }>;
    }
  | {
      kind: 'leaf';
      node: TextbookDocNode;
      nodeIndex: number;
      depth: number;
      tier: HierarchyTierTheme;
    };

function getStructuralRank(node: TextbookDocNode): number {
  if (node.kind === 'figure') return 999;
  const hLevel = getHeadingLevel(node.style);
  if (hLevel > 0) return hLevel; // 1..4
  return 10 + node.indent; // 10..14
}

export function buildDocVisualTree(nodes: TextbookDocNode[]): DocVisualTreeNode[] {
  let cursor = 0;

  const parseChildren = (parentRank: number, listDepth: number): DocVisualTreeNode[] => {
    const out: DocVisualTreeNode[] = [];

    while (cursor < nodes.length) {
      const node = nodes[cursor];
      if (
        parentRank >= 10 &&
        node.kind === 'line' &&
        node.style === 'normal' &&
        !node.text.trim()
      ) {
        const nextNonBlankIdx = findNextNonBlankNodeIndex(nodes, cursor + 1);
        if (
          nextNonBlankIdx !== -1 &&
          getStructuralRank(nodes[nextNonBlankIdx]) > parentRank
        ) {
          cursor++;
          continue;
        }
        break;
      }
      const rank = getStructuralRank(node);

      if (rank <= parentRank) {
        break;
      }

      const nodeIdx = cursor;
      cursor++;

      if (node.kind === 'figure') {
        out.push({
          kind: 'leaf',
          node,
          nodeIndex: nodeIdx,
          depth: listDepth,
          tier: getHierarchyTierTheme('normal', 0),
        });
        continue;
      }

      const isHeading = isHeadingStyle(node.style);
      if (isHeading) {
        const tier = getHierarchyTierTheme(node.style, 0);
        const children = parseChildren(rank, 0);
        if (children.length > 0) {
          out.push({
            kind: 'group',
            parent: node,
            parentIndex: nodeIdx,
            depth: 0,
            tier,
            children,
          });
        } else {
          out.push({
            kind: 'leaf',
            node,
            nodeIndex: nodeIdx,
            depth: 0,
            tier,
          });
        }
        continue;
      }

      const effectiveDepth = node.indent;
      const tier = getHierarchyTierTheme(node.style, effectiveDepth);

      // Group fenced diagram blocks (```diagram, ```mermaid, ```flowchart, etc.)
      if (node.style === 'normal') {
        const fenceOpen = node.text.trim().match(/^```([a-zA-Z0-9_-]+)\s*$/);
        if (fenceOpen && isDiagramCodeLanguage(fenceOpen[1])) {
          let closeIdx = -1;
          for (let j = cursor; j < nodes.length; j++) {
            const cand = nodes[j];
            if (cand.kind !== 'line' || cand.style !== 'normal') break;
            if (getStructuralRank(cand) <= parentRank) break;
            if (/^```\s*$/.test(cand.text.trim())) {
              closeIdx = j;
              break;
            }
          }
          if (closeIdx > cursor) {
            const sourceNodes: Array<{ node: TextbookDocLineNode; nodeIndex: number }> = [
              { node, nodeIndex: nodeIdx },
            ];
            const innerLines: string[] = [];
            for (let j = cursor; j < closeIdx; j++) {
              const cand = nodes[j] as TextbookDocLineNode;
              sourceNodes.push({ node: cand, nodeIndex: j });
              innerLines.push(cand.text);
            }
            sourceNodes.push({
              node: nodes[closeIdx] as TextbookDocLineNode,
              nodeIndex: closeIdx,
            });
            cursor = closeIdx + 1;
            out.push({
              kind: 'diagram',
              id: node.id,
              depth: effectiveDepth,
              label: fenceOpen[1],
              content: innerLines.join('\n'),
              sourceNodes,
            });
            continue;
          }
        }
      }

      // Group unfenced ASCII/Unicode box diagrams (`┌─┐`, `├──`, `+---+`)
      if (node.style === 'normal') {
        const contiguousStrings: string[] = [node.text];
        let maxRun = cursor;
        while (maxRun < nodes.length) {
          const cand = nodes[maxRun];
          if (cand.kind !== 'line' || cand.style !== 'normal') break;
          if (getStructuralRank(cand) <= parentRank) break;
          if (!cand.text.trim()) break;
          contiguousStrings.push(cand.text);
          maxRun++;
        }
        const diagRelEnd = matchUnfencedDiagramBlock(contiguousStrings, 0);
        if (diagRelEnd > 0) {
          const sourceNodes: Array<{ node: TextbookDocLineNode; nodeIndex: number }> = [
            { node, nodeIndex: nodeIdx },
          ];
          for (let offset = 1; offset < diagRelEnd; offset++) {
            const targetIdx = nodeIdx + offset;
            sourceNodes.push({
              node: nodes[targetIdx] as TextbookDocLineNode,
              nodeIndex: targetIdx,
            });
          }
          cursor = nodeIdx + diagRelEnd;
          out.push({
            kind: 'diagram',
            id: node.id,
            depth: effectiveDepth,
            label: 'Diagram',
            content: contiguousStrings.slice(0, diagRelEnd).join('\n'),
            sourceNodes,
          });
          continue;
        }
      }

      // Group Markdown pipe tables (`| Header | ... |` + separator `| :--- |` + body rows)
      if (node.style === 'normal' && isPipeTableRowCandidate(node.text)) {
        let sepProbe = cursor;
        while (
          sepProbe < nodes.length &&
          nodes[sepProbe].kind === 'line' &&
          (nodes[sepProbe] as TextbookDocLineNode).style === 'normal' &&
          !(nodes[sepProbe] as TextbookDocLineNode).text.trim()
        ) {
          sepProbe++;
        }
        const sepCand = nodes[sepProbe];
        if (
          sepCand &&
          sepCand.kind === 'line' &&
          sepCand.style === 'normal' &&
          getStructuralRank(sepCand) > parentRank &&
          isMarkdownTableSeparatorLine(sepCand.text)
        ) {
          const headers = extractDocTableRowCells(node);
          const alignments = parseMarkdownTableAlignments(sepCand.text);
          const rows: Array<{
            node: TextbookDocLineNode;
            nodeIndex: number;
            cells: DocTableCell[];
          }> = [];
          let j = sepProbe + 1;
          while (j < nodes.length) {
            const rowCand = nodes[j];
            if (rowCand.kind !== 'line' || rowCand.style !== 'normal') break;
            if (getStructuralRank(rowCand) <= parentRank) break;
            if (!rowCand.text.trim()) {
              let nextNonBlank = j + 1;
              while (
                nextNonBlank < nodes.length &&
                nodes[nextNonBlank].kind === 'line' &&
                (nodes[nextNonBlank] as TextbookDocLineNode).style === 'normal' &&
                !(nodes[nextNonBlank] as TextbookDocLineNode).text.trim()
              ) {
                nextNonBlank++;
              }
              const nextNode = nodes[nextNonBlank];
              if (
                !nextNode ||
                nextNode.kind !== 'line' ||
                nextNode.style !== 'normal' ||
                !isPipeTableRowCandidate(nextNode.text)
              ) {
                break;
              }
              let afterNext = nextNonBlank + 1;
              while (
                afterNext < nodes.length &&
                nodes[afterNext].kind === 'line' &&
                (nodes[afterNext] as TextbookDocLineNode).style === 'normal' &&
                !(nodes[afterNext] as TextbookDocLineNode).text.trim()
              ) {
                afterNext++;
              }
              const afterNode = nodes[afterNext];
              if (
                afterNode &&
                afterNode.kind === 'line' &&
                afterNode.style === 'normal' &&
                isMarkdownTableSeparatorLine(afterNode.text)
              ) {
                break;
              }
              j = nextNonBlank;
              continue;
            }
            if (!isPipeTableRowCandidate(rowCand.text)) break;
            rows.push({
              node: rowCand,
              nodeIndex: j,
              cells: extractDocTableRowCells(rowCand),
            });
            j++;
          }

          cursor = j;
          out.push({
            kind: 'table',
            id: node.id,
            depth: effectiveDepth,
            tier,
            headers,
            alignments,
            rows,
            headerNode: node,
            headerNodeIndex: nodeIdx,
            separatorNode: sepCand,
            separatorNodeIndex: sepProbe,
          });
          continue;
        }
      }

      // Look ahead: does this list/quote line have directly indented child lines?
      const nextNode = nodes[cursor];
      const nextIsDeeper =
        nextNode &&
        nextNode.kind === 'line' &&
        !isHeadingStyle(nextNode.style) &&
        nextNode.indent > node.indent &&
        (nextNode.text.trim().length > 0 || isListStyle(nextNode.style));

      if (nextIsDeeper && (isListStyle(node.style) || node.style === 'quote')) {
        const children = parseChildren(rank, listDepth + 1);
        if (children.length > 0) {
          out.push({
            kind: 'group',
            parent: node,
            parentIndex: nodeIdx,
            depth: effectiveDepth,
            tier,
            children,
          });
          continue;
        }
      }

      // Group contiguous `quote` callout lines sharing indent & variant into one cohesive 2px curved box
      if (node.style === 'quote') {
        const variant: TextbookBoxVariant = node.boxVariant || 'quote';
        const lines: Array<{
          node: TextbookDocLineNode;
          nodeIndex: number;
          tier: HierarchyTierTheme;
        }> = [{ node, nodeIndex: nodeIdx, tier }];

        while (cursor < nodes.length) {
          const cand = nodes[cursor];
          if (cand.kind !== 'line' || cand.style !== 'quote') break;
          if (cand.indent !== node.indent) break;
          if ((cand.boxVariant || 'quote') !== variant) break;
          if ((cand.boxId || '') !== (node.boxId || '')) break;
          const afterCand = nodes[cursor + 1];
          if (
            afterCand &&
            afterCand.kind === 'line' &&
            !isHeadingStyle(afterCand.style) &&
            afterCand.indent > cand.indent &&
            (afterCand.text.trim().length > 0 || isListStyle(afterCand.style))
          ) {
            break;
          }
          lines.push({
            node: cand,
            nodeIndex: cursor,
            tier: getHierarchyTierTheme('quote', effectiveDepth),
          });
          cursor++;
        }

        out.push({
          kind: 'callout',
          id: node.id,
          depth: effectiveDepth,
          boxVariant: variant,
          lines,
        });
        continue;
      }

      out.push({
        kind: 'leaf',
        node,
        nodeIndex: nodeIdx,
        depth: effectiveDepth,
        tier,
      });
    }

    return out;
  };

  return parseChildren(0, 0);
}
